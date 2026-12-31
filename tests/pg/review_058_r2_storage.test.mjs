// Runs migrations 036..058 against a throw-away local Postgres 17.
// Covers:
//   * 058 idempotency (running twice succeeds cleanly)
//   * review_storage_objects RLS (anon blocked, authenticated SELECT isolated, no direct writes)
//   * additive R2 columns on review_versions & review_comments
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
  '202612220037',
  '202612220038',
  '202612230039',
  '202612260041',
  '202612290051',
  '202612310052',
  '202612310053',
  '202612310054',
  '202612310055',
  '202612310056',
  '202612310057'
].map((p) => fs.readdirSync(migrationDir).find((f) => f.startsWith(p)));
const mig058 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612310058'));

const PORT = 57000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-058-pg-'));

const U_1 = '00000000-0000-4000-8000-0000000002a1';
const U_2 = '00000000-0000-4000-8000-0000000002a2';
const WS_1 = '00000000-0000-4000-8000-0000000002c1';
const WS_2 = '00000000-0000-4000-8000-0000000002c2';

const SETUP = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

  create schema if not exists auth;
  create table auth.users (id uuid primary key, email text unique not null, email_confirmed_at timestamptz, created_at timestamptz not null default now());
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

  create table public.workspaces (
    id uuid primary key,
    name text not null,
    owner_id uuid references auth.users(id) on delete set null,
    plan text not null default 'individual_free',
    billing_cycle text not null default 'free'
  );
  create table public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    email text unique not null,
    name text,
    role text not null,
    workspace_id uuid references public.workspaces(id) on delete set null,
    plan text not null default 'individual_free',
    billing_cycle text not null default 'free'
  );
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

async function asRole(role, uid, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
    await client.query(`set local role ${role}`);
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

before(async () => {
  server = new EmbeddedPostgres({ databaseDir: dataDir, port: PORT, user: 'postgres', password: 'pw', persistent: false });
  await server.initialise();
  await server.start();
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'postgres' });
  await pool.query(SETUP);
  for (const mig of migs) {
    assert.ok(mig, 'Missing base migration');
    await pool.query(fs.readFileSync(path.join(migrationDir, mig), 'utf8'));
  }

  await pool.query(
    `insert into auth.users (id, email, email_confirmed_at) values ($1, 'u1@test.local', now()), ($2, 'u2@test.local', now())`,
    [U_1, U_2]
  );
  await pool.query(
    `insert into public.workspaces (id, name, owner_id, plan) values ($1, 'WS One', $3, 'studio_paid'), ($2, 'WS Two', $4, 'individual_free')`,
    [WS_1, WS_2, U_1, U_2]
  );
  await pool.query(
    `insert into public.profiles (id, email, name, role, workspace_id) values ($1, 'u1@test.local', 'One', 'studio_admin', $3), ($2, 'u2@test.local', 'Two', 'individual_editor', $4)`,
    [U_1, U_2, WS_1, WS_2]
  );

  // Idempotency: run 058 twice
  const sql058 = fs.readFileSync(path.join(migrationDir, mig058), 'utf8');
  await pool.query(sql058);
  await pool.query(sql058);
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('058: review_storage_objects RLS & privileges + additive columns', async () => {
  for (const priv of ['select', 'insert', 'update', 'delete']) {
    const anonOk = (await pool.query(`select has_table_privilege('anon', 'public.review_storage_objects', $1) as ok`, [priv])).rows[0].ok;
    assert.equal(anonOk, false, `anon must not have ${priv}`);
  }
  for (const priv of ['insert', 'update', 'delete']) {
    const authOk = (await pool.query(`select has_table_privilege('authenticated', 'public.review_storage_objects', $1) as ok`, [priv])).rows[0].ok;
    assert.equal(authOk, false, `authenticated must not have ${priv}`);
  }

  await pool.query(
    `insert into public.review_storage_objects (workspace_id, object_key, asset_kind, mime_type, size_bytes, status)
     values ($1, 'workspaces/ws1/video1.mp4', 'video', 'video/mp4', 1024, 'ready'),
            ($2, 'workspaces/ws2/video2.mp4', 'video', 'video/mp4', 2048, 'ready')`,
    [WS_1, WS_2]
  );

  const ws1Rows = await asRole('authenticated', U_1, (c) => c.query(`select object_key from public.review_storage_objects`));
  assert.deepEqual(ws1Rows.rows.map((r) => r.object_key), ['workspaces/ws1/video1.mp4']);

  const verCols = (
    await pool.query(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'review_versions'
         and column_name in ('storage_provider','r2_object_key','file_size_bytes','expires_at')
       order by column_name`
    )
  ).rows.map((r) => r.column_name);
  assert.deepEqual(verCols, ['expires_at', 'file_size_bytes', 'r2_object_key', 'storage_provider']);

  const cmtCols = (
    await pool.query(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'review_comments'
         and column_name in ('voice_r2_key','voice_size_bytes')
       order by column_name`
    )
  ).rows.map((r) => r.column_name);
  assert.deepEqual(cmtCols, ['voice_r2_key', 'voice_size_bytes']);
});
