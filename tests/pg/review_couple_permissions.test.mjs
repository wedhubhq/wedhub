// Runs migrations 036 + 038 + 039 + 041 + 051 + 052 against a throw-away local Postgres 17.
// Covers:
//   * 052 idempotency (running twice succeeds cleanly)
//   * guest_token column on public.review_comments (immutable for non-service callers)
//   * Studio owner/admin/editor CANNOT edit body/timecode or delete couple/guest comments
//   * Studio members CAN toggle resolved on couple/guest comments
//   * Studio members CAN still edit/delete their own team comments
//   * anon remains blocked on public.review_comments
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
const mig036 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612220036'));
const mig038 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612220038'));
const mig039 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612230039'));
const mig041 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612260041'));
const mig051 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612290051'));
const mig052 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612310052'));
const PORT = 55000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-052-pg-'));

const WS_A = '11111111-1111-4111-8111-111111111111';
const USER_A_OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const USER_A_ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USER_A_EDITOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const CLIENT_A = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const COUPLE_A = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';

let server;
let pool;
let projId;
let verId;
let coupleCommentId;
let teamCommentId;

const SETUP = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

  create schema if not exists auth;
  create table auth.users (
    id uuid primary key,
    email text unique not null,
    email_confirmed_at timestamptz
  );
  create or replace function auth.uid() returns uuid
  language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;

  create schema if not exists storage;
  create table storage.buckets (
    id text primary key,
    name text not null,
    public boolean not null default false,
    file_size_limit bigint,
    allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text not null references storage.buckets(id),
    name text not null,
    owner uuid,
    created_at timestamptz not null default now()
  );
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role;
  grant select, insert, delete on storage.objects to authenticated;
  grant all on storage.buckets, storage.objects to service_role;

  create table public.workspaces (
    id uuid primary key,
    name text not null,
    owner_id uuid references auth.users(id) on delete set null
  );
  create table public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    email text unique not null,
    role text not null,
    workspace_id uuid references public.workspaces(id) on delete set null
  );
  create table public.clients (
    id uuid primary key,
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    name text not null
  );
  create table public.couples (
    id uuid primary key,
    client_id uuid not null references public.clients(id) on delete cascade,
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    names text not null
  );
  create table public.couple_portals (
    id uuid primary key,
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    client_id uuid not null references public.clients(id) on delete cascade,
    couple_id uuid not null references public.couples(id) on delete cascade,
    slug text unique not null,
    pin text not null default '',
    pin_salt text not null default '',
    pin_hash text not null default '',
    created_at timestamptz not null default now()
  );

  create or replace function public.my_workspace_id() returns uuid
  language sql stable security definer set search_path = '' as $$
    select workspace_id from public.profiles where id = auth.uid();
  $$;
  create or replace function public.my_role() returns text
  language sql stable security definer set search_path = '' as $$
    select role from public.profiles where id = auth.uid();
  $$;
  create or replace function public.is_workspace_owner(p_ws uuid) returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.workspaces where id = p_ws and owner_id = auth.uid());
  $$;
  create or replace function public.is_wedhub_admin() returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'wedhub_admin');
  $$;
  grant execute on function public.my_workspace_id(), public.my_role(), public.is_workspace_owner(uuid), public.is_wedhub_admin() to authenticated, anon, service_role;
`;

async function asRole(role, uid, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local role ${role}`);
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
    await client.query(`select set_config('request.jwt.claim.role', $1, true)`, [role]);
    const res = await fn(client);
    await client.query('commit');
    return res;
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
  for (const mig of [mig036, mig038, mig039, mig041, mig051, mig052]) {
    assert.ok(mig, `Missing migration ${mig}`);
    await pool.query(fs.readFileSync(path.join(migrationDir, mig), 'utf8'));
  }
  // Idempotency: running 052 a second time must succeed cleanly
  await pool.query(fs.readFileSync(path.join(migrationDir, mig052), 'utf8'));

  await pool.query(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${USER_A_OWNER}', 'owner@a.test', now()),
      ('${USER_A_ADMIN}', 'admin@a.test', now()),
      ('${USER_A_EDITOR}', 'editor@a.test', now());
    insert into public.workspaces (id, name, owner_id) values ('${WS_A}', 'Studio A', '${USER_A_OWNER}');
    insert into public.profiles (id, email, role, workspace_id) values
      ('${USER_A_OWNER}', 'owner@a.test', 'studio_admin', '${WS_A}'),
      ('${USER_A_ADMIN}', 'admin@a.test', 'studio_admin', '${WS_A}'),
      ('${USER_A_EDITOR}', 'editor@a.test', 'studio_editor', '${WS_A}');
    insert into public.clients (id, workspace_id, name) values ('${CLIENT_A}', '${WS_A}', 'Client A');
    insert into public.couples (id, client_id, workspace_id, names) values ('${COUPLE_A}', '${CLIENT_A}', '${WS_A}', 'Tanay & Srishty');
  `);

  projId = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, couple_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, $4, 'Highlight', 'client-a/tanay-srishty/2026/highlight', 'custom', '4821') returning id`,
      [WS_A, CLIENT_A, COUPLE_A, USER_A_OWNER]
    )
  ).rows[0].id;

  verId = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, draft_number, version_number, version_label, source_type, source_provider, source_url, approved_for_client_at)
       values ($1, $2, 1, 1, 'Draft-01v1', 'stream_link', 'google_drive', 'https://drive.google.com/file/d/1234567890abc/view', now()) returning id`,
      [projId, WS_A]
    )
  ).rows[0].id;

  coupleCommentId = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, author_type, guest_token, visibility, timecode_seconds, body)
       values ($1, $2, $3, null, 'Tanay', 'couple', 'guest', 'tok_browser_abc123', 'public', 12, 'Please keep this shot') returning id`,
      [verId, projId, WS_A]
    )
  ).rows[0].id;

  teamCommentId = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, author_type, visibility, timecode_seconds, body)
       values ($1, $2, $3, $4, 'Editor', 'studio_editor', 'team', 'team_only', 25, 'Internal LUT note') returning id`,
      [verId, projId, WS_A, USER_A_EDITOR]
    )
  ).rows[0].id;
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('052 adds guest_token column and keeps it immutable for studio users', async () => {
  const col = (
    await pool.query(
      `select data_type, is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'review_comments' and column_name = 'guest_token'`
    )
  ).rows[0];
  assert.equal(col?.data_type, 'text');
  assert.equal(col?.is_nullable, 'YES');

  await assert.rejects(
    asRole('authenticated', USER_A_OWNER, (c) =>
      c.query(`update public.review_comments set guest_token = 'spoofed' where id = $1`, [coupleCommentId])
    ),
    (err) => err.code === '42501'
  );
});

test('052 blocks studio owner/admin/editor from editing or deleting couple comments, allows resolve & own team edits', async () => {
  for (const uid of [USER_A_OWNER, USER_A_ADMIN, USER_A_EDITOR]) {
    // Cannot edit couple comment text
    await assert.rejects(
      asRole('authenticated', uid, (c) =>
        c.query(`update public.review_comments set body = 'Tampered' where id = $1`, [coupleCommentId])
      ),
      (err) => err.code === '42501' && /couple/i.test(err.message)
    );

    // Cannot delete couple comment (0 rows deleted via RLS)
    const delCount = await asRole('authenticated', uid, async (c) =>
      (await c.query(`delete from public.review_comments where id = $1`, [coupleCommentId])).rowCount
    );
    assert.equal(delCount, 0);

    // CAN resolve / reopen couple comment
    const resolved = await asRole('authenticated', uid, async (c) =>
      (await c.query(`update public.review_comments set resolved = true where id = $1 returning resolved`, [coupleCommentId])).rows[0]?.resolved
    );
    assert.equal(resolved, true);
  }

  // Editor CAN still edit and delete their own team comment
  const editedTeam = await asRole('authenticated', USER_A_EDITOR, async (c) =>
    (await c.query(`update public.review_comments set body = 'Updated LUT note' where id = $1 returning body`, [teamCommentId])).rows[0]?.body
  );
  assert.equal(editedTeam, 'Updated LUT note');

  const delTeam = await asRole('authenticated', USER_A_EDITOR, async (c) =>
    (await c.query(`delete from public.review_comments where id = $1`, [teamCommentId])).rowCount
  );
  assert.equal(delTeam, 1);

  // anon remains blocked
  await assert.rejects(
    asRole('anon', null, (c) => c.query(`select * from public.review_comments`)),
    (err) => err.code === '42501'
  );
});
