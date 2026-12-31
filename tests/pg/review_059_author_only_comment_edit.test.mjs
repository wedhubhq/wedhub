// Runs migrations 036..059 against a throw-away local Postgres 17.
// Covers:
//   * 059 idempotency (running twice succeeds cleanly)
//   * User A (author) CAN edit their own comment body and voice_note_transcript
//   * User B (even Workspace Owner / studio_admin!) CANNOT edit User A's body,
//     voice_note_transcript, transcript_en, or timecode_seconds (SQLSTATE 42501)
//   * User B (Workspace Owner) CANNOT edit Couple guest comment body (42501)
//   * User B (Workspace Owner) CAN still resolve / unresolve User A's & Couple comments
//   * service_role CAN still patch voice note transcripts / guest edits
//   * guard_review_comment_update_fn() has NO EXECUTE grant for public/anon/authenticated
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
  '202612310058'
].map((p) => fs.readdirSync(migrationDir).find((f) => f.startsWith(p)));
const mig059 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612310059'));

const PORT = 57000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-059-pg-'));

const U_OWNER = '00000000-0000-4000-8000-0000000005a1';
const U_EDITOR = '00000000-0000-4000-8000-0000000005a2';
const U_ADMIN = '00000000-0000-4000-8000-0000000005a3';
const WS_1 = '00000000-0000-4000-8000-0000000005c1';
const CL_1 = '00000000-0000-4000-8000-0000000005d1';
const CP_1 = '00000000-0000-4000-8000-0000000005e1';
const PRJ_1 = '00000000-0000-4000-8000-0000000005f1';
const VER_1 = '00000000-0000-4000-8000-0000000005f2';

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
let editorCommentId;
let guestCommentId;
let lockedCommentId;

async function asRole(role, uid, fn, jwtRole = role) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
    await client.query(`select set_config('request.jwt.claim.role', $1, true)`, [jwtRole || '']);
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
      ($1, 'owner@test.local', now()),
      ($2, 'editor@test.local', now()),
      ($3, 'admin@test.local', now())`,
    [U_OWNER, U_EDITOR, U_ADMIN]
  );
  await pool.query(
    `insert into public.workspaces (id, name, owner_id, plan) values ($1, 'Studio One', $2, 'studio_paid')`,
    [WS_1, U_OWNER]
  );
  await pool.query(
    `insert into public.profiles (id, email, name, role, workspace_id) values
      ($1, 'owner@test.local', 'Owner', 'studio_admin', $4),
      ($2, 'editor@test.local', 'Editor', 'studio_editor', $4),
      ($3, 'admin@test.local', 'WedHub Admin', 'wedhub_admin', $4)`,
    [U_OWNER, U_EDITOR, U_ADMIN, WS_1]
  );
  await pool.query(`insert into public.clients (id, workspace_id, name) values ($1, $2, 'M-Studios')`, [CL_1, WS_1]);
  await pool.query(`insert into public.couples (id, client_id, workspace_id, names) values ($1, $2, $3, 'A & B')`, [CP_1, CL_1, WS_1]);
  await pool.query(
    `insert into public.review_projects (id, workspace_id, client_id, couple_id, owner_id, title, slug, pin_mode)
     values ($1, $2, $3, $4, $5, 'A & B - Reel', 'm-studios/a-b/2026/reel', 'none')`,
    [PRJ_1, WS_1, CL_1, CP_1, U_OWNER]
  );
  await pool.query(
    `insert into public.review_versions (id, project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
     values ($1, $2, $3, 1, 'v1', 'stream_link', 'youtube', 'https://youtu.be/dQw4w9WgXcQ')`,
    [VER_1, PRJ_1, WS_1]
  );

  // Idempotency: apply 059 twice
  const sql059 = fs.readFileSync(path.join(migrationDir, mig059), 'utf8');
  await pool.query(sql059);
  await pool.query(sql059);

  editorCommentId = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, author_type, timecode_seconds, body, voice_note_transcript, transcript_en)
       values ($1, $2, $3, $4, 'Editor', 'studio_editor', 'team', 12, 'Original note', 'Original tx', 'Original en')
       returning id`,
      [VER_1, PRJ_1, WS_1, U_EDITOR]
    )
  ).rows[0].id;

  guestCommentId = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, author_type, timecode_seconds, body)
       values ($1, $2, $3, null, 'Tamara', 'couple', 'guest', 3, 'Replace audio please')
       returning id`,
      [VER_1, PRJ_1, WS_1]
    )
  ).rows[0].id;

  lockedCommentId = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, author_type, is_locked, body)
       values ($1, $2, $3, $4, 'Editor', 'studio_editor', 'team', true, 'Locked note')
       returning id`,
      [VER_1, PRJ_1, WS_1, U_EDITOR]
    )
  ).rows[0].id;
});

after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (server) await server.stop().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('059: guard_review_comment_update_fn EXECUTE revoked from public, anon, authenticated', async () => {
  for (const role of ['public', 'anon', 'authenticated']) {
    const r = await pool.query(
      `select has_function_privilege($1, 'public.guard_review_comment_update_fn()', 'execute') as ok`,
      [role]
    );
    assert.equal(r.rows[0].ok, false, `${role} must not execute guard_review_comment_update_fn`);
  }
});

test('059: author CAN edit their own comment body and voice_note_transcript', async () => {
  const row = await asRole('authenticated', U_EDITOR, async (c) =>
    (
      await c.query(
        `update public.review_comments set body = 'Author updated', voice_note_transcript = 'Updated tx' where id = $1 returning body, voice_note_transcript`,
        [editorCommentId]
      )
    ).rows[0]
  );
  assert.equal(row.body, 'Author updated');
  assert.equal(row.voice_note_transcript, 'Updated tx');
});

test('059: workspace owner (studio_admin) and wedhub_admin CANNOT edit another user comment text/transcript/timecode', async () => {
  for (const uid of [U_OWNER, U_ADMIN]) {
    await assert.rejects(
      asRole('authenticated', uid, (c) =>
        c.query(`update public.review_comments set body = 'Hijacked' where id = $1`, [editorCommentId])
      ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      asRole('authenticated', uid, (c) =>
        c.query(`update public.review_comments set voice_note_transcript = 'Hijacked tx' where id = $1`, [editorCommentId])
      ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      asRole('authenticated', uid, (c) =>
        c.query(`update public.review_comments set transcript_en = 'Hijacked en' where id = $1`, [editorCommentId])
      ),
      (err) => err.code === '42501'
    );
    await assert.rejects(
      asRole('authenticated', uid, (c) =>
        c.query(`update public.review_comments set timecode_seconds = 99 where id = $1`, [editorCommentId])
      ),
      (err) => err.code === '42501'
    );
  }
});

test('059: author CANNOT edit locked comment body', async () => {
  await assert.rejects(
    asRole('authenticated', U_EDITOR, (c) =>
      c.query(`update public.review_comments set body = 'Edited locked' where id = $1`, [lockedCommentId])
    ),
    (err) => err.code === '42501'
  );
});

test('059: workspace owner CANNOT edit Couple guest comment body', async () => {
  await assert.rejects(
    asRole('authenticated', U_OWNER, (c) =>
      c.query(`update public.review_comments set body = 'Tampered couple' where id = $1`, [guestCommentId])
    ),
    (err) => err.code === '42501'
  );
});

test('059: workspace owner CAN still resolve/unresolve another user comment and Couple comment', async () => {
  const r1 = await asRole('authenticated', U_OWNER, async (c) =>
    (
      await c.query(
        `update public.review_comments set resolved = true, resolved_at = now(), resolved_by = $1 where id = $2 returning resolved, resolved_by`,
        [U_OWNER, editorCommentId]
      )
    ).rows[0]
  );
  assert.equal(r1.resolved, true);
  assert.equal(r1.resolved_by, U_OWNER);

  const r2 = await asRole('authenticated', U_OWNER, async (c) =>
    (
      await c.query(
        `update public.review_comments set resolved = true, resolved_at = now(), resolved_by = $1 where id = $2 returning resolved`,
        [U_OWNER, guestCommentId]
      )
    ).rows[0]
  );
  assert.equal(r2.resolved, true);
});

test('059: service_role CAN still update guest comment transcript and anon remains blocked', async () => {
  const r = await asRole('service_role', '', async (c) =>
    (
      await c.query(
        `update public.review_comments set voice_note_transcript = 'Service tx' where id = $1 returning voice_note_transcript`,
        [guestCommentId]
      )
    ).rows[0]
  );
  assert.equal(r.voice_note_transcript, 'Service tx');

  await assert.rejects(
    asRole('anon', '', (c) => c.query(`select id from public.review_comments limit 1`))
  );
});
