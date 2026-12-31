// Runs migrations 036..056 against a throw-away local Postgres 17.
// Covers:
//   * 056 idempotency (running twice succeeds cleanly)
//   * two members of the same workspace_id see each other's deliverables & versions
//   * 4 default role presets seeded automatically & owner assigned Studio Owner
//   * anon blocked on review_roles, review_member_roles, review_activity_log
//   * review_activity_log rejects UPDATE and DELETE (append-only)
//   * new review_versions approval snapshot & couple sign-off columns exist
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
  '202612310055'
].map((p) => fs.readdirSync(migrationDir).find((f) => f.startsWith(p)));
const mig056 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612310056'));

const PORT = 55000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-056-pg-'));

const U_OWNER = '00000000-0000-4000-8000-0000000000a1';
const U_EDITOR = '00000000-0000-4000-8000-0000000000a2';
const U_OTHER_WS = '00000000-0000-4000-8000-0000000000b1';
const WS_1 = '00000000-0000-4000-8000-0000000000c1';
const WS_2 = '00000000-0000-4000-8000-0000000000c2';
const CLI_1 = '00000000-0000-4000-8000-0000000000d1';
const PROJ_1 = '00000000-0000-4000-8000-0000000000e1';
const VER_1 = '00000000-0000-4000-8000-0000000000f1';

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
    `insert into auth.users (id, email, email_confirmed_at) values
       ($1, 'owner@studio.test', now()),
       ($2, 'editor@studio.test', now()),
       ($3, 'other@studio.test', now())`,
    [U_OWNER, U_EDITOR, U_OTHER_WS]
  );
  await pool.query(
    `insert into public.workspaces (id, name, owner_id, plan, billing_cycle) values
       ($1, 'M-Studios', $2, 'studio_paid', 'monthly'),
       ($3, 'Other Studio', $4, 'individual_free', 'free')`,
    [WS_1, U_OWNER, WS_2, U_OTHER_WS]
  );
  await pool.query(
    `insert into public.profiles (id, email, name, role, workspace_id) values
       ($1, 'owner@studio.test', 'Owner', 'studio_admin', $4),
       ($2, 'editor@studio.test', 'Editor', 'studio_editor', $4),
       ($3, 'other@studio.test', 'Other', 'individual_editor', $5)`,
    [U_OWNER, U_EDITOR, U_OTHER_WS, WS_1, WS_2]
  );
  await pool.query(`insert into public.clients (id, workspace_id, name) values ($1, $2, 'Client A')`, [CLI_1, WS_1]);
  await pool.query(
    `insert into public.review_projects (id, workspace_id, client_id, owner_id, slug, title) values ($1, $2, $3, $4, 'cli-a/cpl/2026/film', 'Main Film')`,
    [PROJ_1, WS_1, CLI_1, U_OWNER]
  );
  await pool.query(
    `insert into public.review_versions (id, project_id, workspace_id, uploaded_by, version_number, version_label, source_type, source_provider, source_url)
     values ($1, $2, $3, $4, 1, 'v1', 'stream_link', 'vimeo', 'https://vimeo.com/123456')`,
    [VER_1, PROJ_1, WS_1, U_OWNER]
  );

  // Idempotency: run 056 twice
  const sql056 = fs.readFileSync(path.join(migrationDir, mig056), 'utf8');
  await pool.query(sql056);
  await pool.query(sql056);
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('056: 4 default role presets seeded, owner assigned, anon blocked', async () => {
  const roles = (
    await pool.query(`select name, slug, is_system_owner from public.review_roles where workspace_id = $1 order by name`, [WS_1])
  ).rows;
  assert.equal(roles.length, 4);
  assert.deepEqual(
    roles.map((r) => r.slug).sort(),
    ['creative_director', 'editor', 'owner', 'project_manager']
  );

  const ownerAssign = (
    await pool.query(
      `select r.is_system_owner from public.review_member_roles m join public.review_roles r on r.id = m.role_id where m.workspace_id = $1 and m.user_id = $2`,
      [WS_1, U_OWNER]
    )
  ).rows;
  assert.equal(ownerAssign.length, 1);
  assert.equal(ownerAssign[0].is_system_owner, true);

  for (const tbl of ['public.review_roles', 'public.review_member_roles', 'public.review_activity_log']) {
    for (const priv of ['select', 'insert', 'update', 'delete']) {
      const ok = (await pool.query(`select has_table_privilege('anon', $1, $2) as ok`, [tbl, priv])).rows[0].ok;
      assert.equal(ok, false, `anon must not have ${priv} on ${tbl}`);
    }
  }
});

test('056: workspace members see each other deliverables (masked RPC for editor) & versions; outsiders see 0', async () => {
  const editorProjs = await asRole('authenticated', U_EDITOR, (c) => c.query(`select id, pin from public.get_workspace_review_projects()`));
  const editorVers = await asRole('authenticated', U_EDITOR, (c) => c.query(`select id from public.review_versions`));
  assert.equal(editorProjs.rows.length, 1);
  assert.equal(editorProjs.rows[0].pin, '****');
  assert.equal(editorVers.rows.length, 1);

  // Direct SELECT on review_projects remains restricted for studio_editor to protect raw custom PINs
  const editorDirect = await asRole('authenticated', U_EDITOR, (c) => c.query(`select id from public.review_projects`));
  assert.equal(editorDirect.rows.length, 0);

  const outsiderProjs = await asRole('authenticated', U_OTHER_WS, (c) => c.query(`select id from public.get_workspace_review_projects()`));
  const outsiderVers = await asRole('authenticated', U_OTHER_WS, (c) => c.query(`select id from public.review_versions`));
  assert.equal(outsiderProjs.rows.length, 0);
  assert.equal(outsiderVers.rows.length, 0);
});

test('056: review_activity_log is strictly append-only (rejects UPDATE & DELETE) and versions have approval columns', async () => {
  const logRow = (
    await pool.query(
      `insert into public.review_activity_log (workspace_id, project_id, version_id, event_type, actor_type, actor_id, actor_name, actor_role)
       values ($1, $2, $3, 'promoted_to_couple_draft', 'studio_member', $4, 'Owner', 'Studio Owner') returning id`,
      [WS_1, PROJ_1, VER_1, U_OWNER]
    )
  ).rows[0];

  // Even owner cannot UPDATE or DELETE activity log
  await assert.rejects(
    () => pool.query(`update public.review_activity_log set actor_name = 'Tampered' where id = $1`, [logRow.id]),
    /append-only/i
  );
  await assert.rejects(
    () => pool.query(`delete from public.review_activity_log where id = $1`, [logRow.id]),
    /append-only/i
  );
  assert.equal((await pool.query(`select has_table_privilege('authenticated', 'public.review_activity_log', 'update') as ok`)).rows[0].ok, false);
  assert.equal((await pool.query(`select has_table_privilege('authenticated', 'public.review_activity_log', 'delete') as ok`)).rows[0].ok, false);

  // Authenticated workspace member can SELECT
  const seen = await asRole('authenticated', U_EDITOR, (c) => c.query(`select id from public.review_activity_log`));
  assert.equal(seen.rows.length, 1);

  // Additive approval snapshot columns exist
  const cols = (
    await pool.query(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'review_versions'
         and column_name in ('approved_for_couple_by','approved_for_couple_by_name','approved_for_couple_by_role','approved_for_couple_at','couple_signed_off_by_name','couple_signed_off_at')`
    )
  ).rows;
  assert.equal(cols.length, 6);
});
