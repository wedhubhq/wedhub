// Runs migrations 036..060 against a throw-away local Postgres 17.
// Covers:
//   * 060 idempotency (running twice succeeds cleanly)
//   * Deleting a review_versions row linked to review_storage_objects,
//     review_comments, and review_activity_log SUCCEEDS (no FK/trigger collision)
//   * review_activity_log row survives with version_id = NULL
//   * review_storage_objects row survives with version_id = NULL
//   * review_comments row cascades deleted
//   * 'version_deleted' event_type accepted in review_activity_log
//   * Manual UPDATE of metadata and DELETE on review_activity_log STILL blocked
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
  '202612310057',
  '202612310058',
  '202612310059'
].map((p) => fs.readdirSync(migrationDir).find((f) => f.startsWith(p)));
const mig060 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612310060'));

const PORT = 57000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-060-pg-'));

const U_OWNER = '00000000-0000-4000-8000-0000000006a1';
const WS_1 = '00000000-0000-4000-8000-0000000006c1';
const CL_1 = '00000000-0000-4000-8000-0000000006d1';
const CP_1 = '00000000-0000-4000-8000-0000000006e1';
const PRJ_1 = '00000000-0000-4000-8000-0000000006f1';
const VER_1 = '00000000-0000-4000-8000-0000000006f2';
const VER_2 = '00000000-0000-4000-8000-0000000006f3';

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
let logId;
let objId;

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

  // Idempotency: run 060 twice
  const sql060 = fs.readFileSync(path.join(migrationDir, mig060), 'utf8');
  await pool.query(sql060);
  await pool.query(sql060);

  await pool.query(`insert into auth.users (id, email, email_confirmed_at) values ($1, 'owner@test.local', now())`, [U_OWNER]);
  await pool.query(`insert into public.workspaces (id, name, owner_id, plan) values ($1, 'Studio One', $2, 'studio_paid')`, [WS_1, U_OWNER]);
  await pool.query(`insert into public.profiles (id, email, name, role, workspace_id) values ($1, 'owner@test.local', 'Owner', 'studio_admin', $2)`, [U_OWNER, WS_1]);
  await pool.query(`insert into public.clients (id, workspace_id, name) values ($1, $2, 'M-Studios')`, [CL_1, WS_1]);
  await pool.query(`insert into public.couples (id, client_id, workspace_id, names) values ($1, $2, $3, 'A & B')`, [CP_1, CL_1, WS_1]);
  await pool.query(
    `insert into public.review_projects (id, workspace_id, client_id, couple_id, owner_id, title, slug, pin_mode)
     values ($1, $2, $3, $4, $5, 'A & B - Reel', 'm-studios/a-b/2026/reel', 'none')`,
    [PRJ_1, WS_1, CL_1, CP_1, U_OWNER]
  );
  await pool.query(
    `insert into public.review_versions (id, project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
     values ($1, $2, $3, 1, 'Draft-01v1', 'stream_link', 'youtube', 'https://youtu.be/dQw4w9WgXcQ'),
            ($4, $2, $3, 2, 'Draft-01v2', 'stream_link', 'youtube', 'https://youtu.be/dQw4w9WgXcQ')`,
    [VER_1, PRJ_1, WS_1, VER_2]
  );
  await pool.query(
    `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, author_type, timecode_seconds, body)
     values ($1, $2, $3, $4, 'Owner', 'studio_admin', 'team', 10, 'Will cascade delete')`,
    [VER_1, PRJ_1, WS_1, U_OWNER]
  );
  objId = (
    await pool.query(
      `insert into public.review_storage_objects (workspace_id, project_id, version_id, object_key, asset_kind, mime_type, size_bytes, status)
       values ($1, $2, $3, 'workspaces/w/v1.mp4', 'video', 'video/mp4', 12345, 'ready') returning id`,
      [WS_1, PRJ_1, VER_1]
    )
  ).rows[0].id;
  logId = (
    await pool.query(
      `insert into public.review_activity_log (workspace_id, project_id, version_id, event_type, actor_type, actor_id, actor_name, metadata)
       values ($1, $2, $3, 'version_uploaded', 'studio_member', $4, 'Owner', '{"versionLabel":"Draft-01v1"}'::jsonb)
       returning id`,
      [WS_1, PRJ_1, VER_1, U_OWNER]
    )
  ).rows[0].id;
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('060: deleting review_versions succeeds with linked activity log, storage object, and comment', async () => {
  await pool.query(`delete from public.review_versions where id = $1`, [VER_1]);

  const verRows = await pool.query(`select id from public.review_versions where id = $1`, [VER_1]);
  assert.equal(verRows.rows.length, 0);

  const cmtRows = await pool.query(`select id from public.review_comments where version_id = $1`, [VER_1]);
  assert.equal(cmtRows.rows.length, 0);

  const objRow = (await pool.query(`select version_id from public.review_storage_objects where id = $1`, [objId])).rows[0];
  assert.equal(objRow.version_id, null);

  const logRow = (await pool.query(`select version_id, event_type, metadata from public.review_activity_log where id = $1`, [logId])).rows[0];
  assert.equal(logRow.version_id, null);
  assert.equal(logRow.event_type, 'version_uploaded');
  assert.equal(logRow.metadata.versionLabel, 'Draft-01v1');
});

test('060: version_deleted event_type is accepted and tampering with activity log stays blocked', async () => {
  const ins = await pool.query(
    `insert into public.review_activity_log (workspace_id, project_id, version_id, event_type, actor_type, actor_id, actor_name, metadata)
     values ($1, $2, null, 'version_deleted', 'studio_member', $3, 'Owner', '{"versionLabel":"Draft-01v1"}'::jsonb)
     returning event_type`,
    [WS_1, PRJ_1, U_OWNER]
  );
  assert.equal(ins.rows[0].event_type, 'version_deleted');

  await assert.rejects(
    pool.query(`update public.review_activity_log set metadata = '{"hacked":true}'::jsonb where id = $1`, [logId]),
    /append-only/i
  );
  await assert.rejects(
    pool.query(`delete from public.review_activity_log where id = $1`, [logId]),
    /append-only/i
  );
});
