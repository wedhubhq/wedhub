// Runs migrations 036..057 against a throw-away local Postgres 17.
// Covers:
//   * 057 idempotency (running twice succeeds cleanly)
//   * deliverable_created & recalled_from_couple accepted by review_activity_log check constraint
//   * direct authenticated UPDATE to review_versions approval/status columns is blocked
//   * direct authenticated UPDATE to non-approval columns (notes) still works
//   * service_role UPDATE to review_versions approval/status columns succeeds
//   * guard_review_versions_approval_columns_fn() execute revoked from anon & authenticated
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
  '202612310056'
].map((p) => fs.readdirSync(migrationDir).find((f) => f.startsWith(p)));
const mig057 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612310057'));

const PORT = 56000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-057-pg-'));

const U_OWNER = '00000000-0000-4000-8000-0000000001a1';
const U_EDITOR = '00000000-0000-4000-8000-0000000001a2';
const WS_1 = '00000000-0000-4000-8000-0000000001c1';
const CLI_1 = '00000000-0000-4000-8000-0000000001d1';
const PROJ_1 = '00000000-0000-4000-8000-0000000001e1';
const VER_1 = '00000000-0000-4000-8000-0000000001f1';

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
       ($2, 'editor@studio.test', now())`,
    [U_OWNER, U_EDITOR]
  );
  await pool.query(
    `insert into public.workspaces (id, name, owner_id, plan, billing_cycle) values ($1, 'M-Studios', $2, 'studio_paid', 'monthly')`,
    [WS_1, U_OWNER]
  );
  await pool.query(
    `insert into public.profiles (id, email, name, role, workspace_id) values
       ($1, 'owner@studio.test', 'Owner', 'studio_admin', $3),
       ($2, 'editor@studio.test', 'Editor', 'studio_editor', $3)`,
    [U_OWNER, U_EDITOR, WS_1]
  );
  await pool.query(`insert into public.clients (id, workspace_id, name) values ($1, $2, 'Client A')`, [CLI_1, WS_1]);
  await pool.query(
    `insert into public.review_projects (id, workspace_id, client_id, owner_id, slug, title) values ($1, $2, $3, $4, 'cli-a/cpl/2026/film', 'Main Film')`,
    [PROJ_1, WS_1, CLI_1, U_OWNER]
  );
  await pool.query(
    `insert into public.review_versions (id, project_id, workspace_id, uploaded_by, version_number, version_label, source_type, source_provider, source_url)
     values ($1, $2, $3, $4, 1, 'Draft-01v1', 'stream_link', 'vimeo', 'https://vimeo.com/123456')`,
    [VER_1, PROJ_1, WS_1, U_OWNER]
  );

  // Idempotency: run 057 twice
  const sql057 = fs.readFileSync(path.join(migrationDir, mig057), 'utf8');
  await pool.query(sql057);
  await pool.query(sql057);
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('057: deliverable_created and recalled_from_couple accepted in review_activity_log', async () => {
  await pool.query(
    `insert into public.review_activity_log (workspace_id, project_id, event_type, actor_type, actor_id, actor_name, actor_role, metadata)
     values ($1, $2, 'deliverable_created', 'studio_member', $3, 'Owner', 'Studio Owner', '{"title":"Main Film"}'::jsonb)`,
    [WS_1, PROJ_1, U_OWNER]
  );
  await pool.query(
    `insert into public.review_activity_log (workspace_id, project_id, version_id, event_type, actor_type, actor_id, actor_name, actor_role, metadata)
     values ($1, $2, $3, 'recalled_from_couple', 'studio_member', $4, 'Owner', 'Studio Owner', '{"reason":"Audio sync"}'::jsonb)`,
    [WS_1, PROJ_1, VER_1, U_OWNER]
  );
  const count = (await pool.query(`select count(*)::int as n from public.review_activity_log where project_id = $1`, [PROJ_1])).rows[0].n;
  assert.equal(count, 2);
});

test('057: authenticated direct UPDATE on review_versions approval/status columns is blocked; service_role allowed', async () => {
  await assert.rejects(
    () =>
      asRole('authenticated', U_EDITOR, (c) =>
        c.query(`update public.review_versions set status = 'approved' where id = $1`, [VER_1])
      ),
    /server API/i
  );

  await assert.rejects(
    () =>
      asRole('authenticated', U_EDITOR, (c) =>
        c.query(`update public.review_versions set approved_for_client_at = now() where id = $1`, [VER_1])
      ),
    /server API/i
  );

  await assert.rejects(
    () =>
      asRole('authenticated', U_EDITOR, (c) =>
        c.query(`update public.review_versions set approved_for_couple_by_name = 'Sneaky' where id = $1`, [VER_1])
      ),
    /server API/i
  );

  // Non-approval column update still works for authenticated
  const noteRes = await asRole('authenticated', U_EDITOR, (c) =>
    c.query(`update public.review_versions set notes = 'Color grade WIP' where id = $1 returning notes`, [VER_1])
  );
  assert.equal(noteRes.rows[0].notes, 'Color grade WIP');

  // service_role can freely approve and recall
  const srApprove = await asRole('service_role', '', (c) =>
    c.query(
      `update public.review_versions set status = 'approved', approved_for_client_at = now(), approved_for_couple_by_name = 'Owner' where id = $1 returning status`,
      [VER_1]
    )
  );
  assert.equal(srApprove.rows[0].status, 'approved');

  const srRecall = await asRole('service_role', '', (c) =>
    c.query(
      `update public.review_versions set status = 'pending', approved_for_client_at = null, approved_for_couple_by_name = null where id = $1 returning status`,
      [VER_1]
    )
  );
  assert.equal(srRecall.rows[0].status, 'pending');

  // Trigger function execute revoked from anon & authenticated
  for (const r of ['anon', 'authenticated']) {
    const ok = (
      await pool.query(`select has_function_privilege($1, 'public.guard_review_versions_approval_columns_fn()', 'execute') as ok`, [r])
    ).rows[0].ok;
    assert.equal(ok, false, `${r} must not execute guard_review_versions_approval_columns_fn`);
  }
});
