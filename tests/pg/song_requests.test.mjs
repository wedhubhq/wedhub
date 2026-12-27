// Runs migrations 034 + 043 (song_requests) against a throw-away local Postgres 17.
// Never touches production.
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
const mig034 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612170034'));
const mig043 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612270043'));
const mig044 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612270044'));
const PORT = 58000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-song-requests-pg-'));

const WS_A = 'aaaa0000-0000-4000-8000-000000000001';
const WS_B = 'bbbb0000-0000-4000-8000-000000000002';
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const CURATOR = '33333333-3333-4333-8333-333333333333';

let server;
let pool;

const SETUP = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

  create schema if not exists auth;
  create table auth.users (id uuid primary key, email text unique not null);
  create or replace function auth.uid() returns uuid
  language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;

  create table public.workspaces (id uuid primary key, name text not null);
  create table public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    email text unique not null,
    role text not null,
    workspace_id uuid references public.workspaces(id) on delete set null
  );

  create table public.couple_portals (
    id uuid primary key default gen_random_uuid(),
    slug text unique not null,
    pin_salt text default '',
    pin_hash text default ''
  );
  create table public.couple_portal_attempts (
    id bigint generated always as identity primary key,
    portal_slug text not null,
    ip_hash text not null,
    failed_count integer not null default 0,
    locked_until timestamptz,
    updated_at timestamptz not null default now(),
    unique (portal_slug, ip_hash)
  );

  create or replace function public.my_workspace_id() returns uuid
  language sql stable security definer set search_path = '' as $$
    select workspace_id from public.profiles where id = auth.uid();
  $$;
  create or replace function public.is_wedhub_admin() returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'wedhub_admin');
  $$;
  create or replace function public.is_wedhub_curator() returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role in ('wedhub_admin', 'wedhub_team'));
  $$;
  create or replace function public.fetch_couple_portal_catalog(p_slug text, p_pin text) returns jsonb
  language sql stable as $$ select '{}'::jsonb; $$;

  grant usage on schema public to anon, authenticated, service_role;
  grant execute on function public.my_workspace_id(), public.is_wedhub_admin(), public.is_wedhub_curator() to authenticated, service_role;

  insert into public.workspaces (id, name) values
    ('${WS_A}', 'Studio A'),
    ('${WS_B}', 'Studio B');
  insert into auth.users (id, email) values
    ('${USER_A}', 'a@studio.test'),
    ('${USER_B}', 'b@studio.test'),
    ('${CURATOR}', 'curator@wedhub.test');
  insert into public.profiles (id, email, role, workspace_id) values
    ('${USER_A}', 'a@studio.test', 'studio_admin', '${WS_A}'),
    ('${USER_B}', 'b@studio.test', 'studio_admin', '${WS_B}'),
    ('${CURATOR}', 'curator@wedhub.test', 'wedhub_team', '${WS_A}');
`;

async function asRole(role, userId, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local role ${role}`);
    if (userId) await client.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    const res = await fn(client);
    await client.query('commit');
    return res;
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
}

before(async () => {
  assert.ok(mig034 && mig043 && mig044, 'Migrations 034, 043, and 044 must exist');
  server = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'pw',
    port: PORT,
    persistent: false
  });
  await server.initialise();
  await server.start();
  await server.createDatabase('wedhub_song_requests_test');
  pool = new pg.Pool({
    host: '127.0.0.1',
    port: PORT,
    user: 'postgres',
    password: 'pw',
    database: 'wedhub_song_requests_test'
  });
  await pool.query(SETUP);
  await pool.query(fs.readFileSync(path.join(migrationDir, mig034), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig043), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig044), 'utf8'));
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('submit_song_request validates fields, trims input, and stores row with pending status', async () => {
  const blank = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.submit_song_request('   ') as r")).rows[0].r
  );
  assert.equal(blank.ok, false);

  const badUrl = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.submit_song_request('Test Song', 'Artist', 'javascript:alert(1)') as r")).rows[0].r
  );
  assert.equal(badUrl.ok, false);

  const ok = await asRole('authenticated', USER_A, async (c) =>
    (
      await c.query(
        "select public.submit_song_request('  Ranjha  ', '  B Praak  ', 'https://youtu.be/abc123', '  Punjabi Vidaai  ', '  ranjha  ') as r"
      )
    ).rows[0].r
  );
  assert.equal(ok.ok, true);
  assert.ok(ok.id);

  const rowsA = await asRole('authenticated', USER_A, async (c) =>
    (await c.query('select title, artist, reference_url, notes, search_query, status, workspace_id from public.song_requests')).rows
  );
  assert.equal(rowsA.length, 1);
  assert.equal(rowsA[0].title, 'Ranjha');
  assert.equal(rowsA[0].artist, 'B Praak');
  assert.equal(rowsA[0].reference_url, 'https://youtu.be/abc123');
  assert.equal(rowsA[0].notes, 'Punjabi Vidaai');
  assert.equal(rowsA[0].search_query, 'ranjha');
  assert.equal(rowsA[0].status, 'pending');
  assert.equal(rowsA[0].workspace_id, WS_A);
});

test('RLS isolates user requests, allows curator review/update, and blocks anon', async () => {
  // User B cannot see User A's request
  const rowsB = await asRole('authenticated', USER_B, async (c) =>
    (await c.query('select * from public.song_requests')).rows
  );
  assert.equal(rowsB.length, 0);

  // User A cannot update their own request status (curator/admin only)
  const updA = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("update public.song_requests set status = 'approved' returning id")).rows
  );
  assert.equal(updA.length, 0);

  // Curator can see all requests and update status
  const rowsCur = await asRole('authenticated', CURATOR, async (c) =>
    (await c.query('select id from public.song_requests')).rows
  );
  assert.equal(rowsCur.length, 1);

  const updCur = await asRole('authenticated', CURATOR, async (c) =>
    (await c.query("update public.song_requests set status = 'approved' where id = $1 returning status", [rowsCur[0].id])).rows
  );
  assert.equal(updCur[0].status, 'approved');

  // anon is blocked from table and RPC
  await assert.rejects(
    () => asRole('anon', null, (c) => c.query('select * from public.song_requests')),
    (err) => err.code === '42501'
  );
  await assert.rejects(
    () => asRole('anon', null, (c) => c.query("select public.submit_song_request('Anon Song')")),
    (err) => err.code === '42501'
  );
});

test('submit_song_request enforces 10 requests / 10 min rate limit per user', async () => {
  // USER_A already used 1 successful request in the first test; next 9 succeed, 11th is rate-limited
  for (let i = 0; i < 9; i++) {
    const res = await asRole('authenticated', USER_A, async (c) =>
      (await c.query('select public.submit_song_request($1) as r', [`Song ${i}`])).rows[0].r
    );
    assert.equal(res.ok, true, `Request #${i + 2} should succeed`);
  }
  const blocked = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.submit_song_request('Song 11') as r")).rows[0].r
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.rate_limited, true);
});

test('migration 044 allows rejected/added/pending statuses and curator-only delete', async () => {
  const inserted = await asRole('authenticated', USER_B, async (c) =>
    (await c.query("select public.submit_song_request('Delete Target', 'Artist X') as r")).rows[0].r
  );
  assert.equal(inserted.ok, true);
  const reqId = inserted.id;

  // Curator can transition status to added, rejected, and back to pending
  for (const nextStatus of ['added', 'rejected', 'pending']) {
    const updated = await asRole('authenticated', CURATOR, async (c) =>
      (await c.query('update public.song_requests set status = $1 where id = $2 returning status', [nextStatus, reqId])).rows
    );
    assert.equal(updated.length, 1);
    assert.equal(updated[0].status, nextStatus);
  }

  // Non-curators cannot delete any row (even their own)
  const delByOwner = await asRole('authenticated', USER_B, async (c) =>
    (await c.query('delete from public.song_requests where id = $1 returning id', [reqId])).rows
  );
  assert.equal(delByOwner.length, 0);

  const delByOther = await asRole('authenticated', USER_A, async (c) =>
    (await c.query('delete from public.song_requests where id = $1 returning id', [reqId])).rows
  );
  assert.equal(delByOther.length, 0);

  // anon is blocked from deleting
  await assert.rejects(
    () => asRole('anon', null, (c) => c.query('delete from public.song_requests where id = $1', [reqId])),
    (err) => err.code === '42501'
  );

  // Curator can delete the row and it is actually removed
  const delByCurator = await asRole('authenticated', CURATOR, async (c) =>
    (await c.query('delete from public.song_requests where id = $1 returning id', [reqId])).rows
  );
  assert.equal(delByCurator.length, 1);
  assert.equal(delByCurator[0].id, reqId);

  const remaining = await asRole('authenticated', CURATOR, async (c) =>
    (await c.query('select id from public.song_requests where id = $1', [reqId])).rows
  );
  assert.equal(remaining.length, 0);
});
