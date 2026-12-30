// Runs migrations 036 + 038 + 039 + 041 + 051 + 052 + 053 against a throw-away local Postgres 17.
// Covers:
//   * 053 idempotency (running twice succeeds cleanly)
//   * review_comments.transcript_en nullable text column
//   * review_versions.source_start_tc (text) and source_fps (numeric) nullable columns
//   * anon remains blocked on review_comments and review_versions
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationDir = path.join(here, '../../supabase/migrations');
const migs = [
  '202612220036',
  '202612220038',
  '202612230039',
  '202612260041',
  '202612290051',
  '202612310052',
  '202612310053'
].map((p) => fs.readdirSync(migrationDir).find((f) => f.startsWith(p)));

const PORT = 55000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-053-pg-'));

const SETUP = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

  create schema if not exists auth;
  create table auth.users (id uuid primary key, email text unique not null, email_confirmed_at timestamptz);
  create or replace function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;

  create schema if not exists storage;
  create table storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text not null references storage.buckets(id), name text not null, owner uuid, created_at timestamptz not null default now());
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role;
  grant select, insert, delete on storage.objects to authenticated;
  grant all on storage.buckets, storage.objects to service_role;

  create table public.workspaces (id uuid primary key, name text not null, owner_id uuid references auth.users(id) on delete set null);
  create table public.profiles (id uuid primary key references auth.users(id) on delete cascade, email text unique not null, role text not null, workspace_id uuid references public.workspaces(id) on delete set null);
  create table public.clients (id uuid primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade, name text not null);
  create table public.couples (id uuid primary key, client_id uuid not null references public.clients(id) on delete cascade, workspace_id uuid not null references public.workspaces(id) on delete cascade, names text not null);
  create table public.couple_portals (id uuid primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade, client_id uuid not null references public.clients(id) on delete cascade, couple_id uuid not null references public.couples(id) on delete cascade, slug text unique not null, pin text not null default '', pin_salt text not null default '', pin_hash text not null default '', created_at timestamptz not null default now());

  create or replace function public.my_workspace_id() returns uuid language sql stable security definer set search_path = '' as $$
    select workspace_id from public.profiles where id = auth.uid();
  $$;
  create or replace function public.my_role() returns text language sql stable security definer set search_path = '' as $$
    select role from public.profiles where id = auth.uid();
  $$;
  create or replace function public.is_workspace_owner(p_ws uuid) returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.workspaces where id = p_ws and owner_id = auth.uid());
  $$;
  create or replace function public.is_wedhub_admin() returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'wedhub_admin');
  $$;
  grant execute on function public.my_workspace_id(), public.my_role(), public.is_workspace_owner(uuid), public.is_wedhub_admin() to authenticated, anon, service_role;
`;

let server;
let pool;

before(async () => {
  server = new EmbeddedPostgres({ databaseDir: dataDir, port: PORT, user: 'postgres', password: 'pw', persistent: false });
  await server.initialise();
  await server.start();
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'postgres' });
  await pool.query(SETUP);
  for (const mig of migs) {
    assert.ok(mig, `Missing migration`);
    await pool.query(fs.readFileSync(path.join(migrationDir, mig), 'utf8'));
  }
  // Idempotency: run 053 a second time
  await pool.query(fs.readFileSync(path.join(migrationDir, migs[migs.length - 1]), 'utf8'));
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('053 adds nullable transcript_en, source_start_tc, and source_fps columns and keeps anon blocked', async () => {
  const cols = (
    await pool.query(
      `select table_name, column_name, data_type, is_nullable
       from information_schema.columns
       where table_schema = 'public'
         and (
           (table_name = 'review_comments' and column_name = 'transcript_en')
           or (table_name = 'review_versions' and column_name in ('source_start_tc', 'source_fps'))
         )
       order by table_name, column_name`
    )
  ).rows;
  assert.equal(cols.length, 3);
  assert.deepEqual(cols, [
    { table_name: 'review_comments', column_name: 'transcript_en', data_type: 'text', is_nullable: 'YES' },
    { table_name: 'review_versions', column_name: 'source_fps', data_type: 'numeric', is_nullable: 'YES' },
    { table_name: 'review_versions', column_name: 'source_start_tc', data_type: 'text', is_nullable: 'YES' }
  ]);

  assert.equal((await pool.query(`select has_table_privilege('anon', 'public.review_comments', 'select') as ok`)).rows[0].ok, false);
  assert.equal((await pool.query(`select has_table_privilege('anon', 'public.review_versions', 'select') as ok`)).rows[0].ok, false);
});
