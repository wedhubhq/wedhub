// Runs the REAL single-active-session migration against a throw-away local Postgres 17.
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
const mig042 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612260042'));
const PORT = 57000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-single-session-pg-'));

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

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
  grant usage on schema public to anon, authenticated, service_role;

  insert into auth.users (id, email) values
    ('${USER_A}', 'usera@studio.test'),
    ('${USER_B}', 'userb@studio.test');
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
  assert.ok(mig042, 'Migration 202612260042 must exist');
  server = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'pw',
    port: PORT,
    persistent: false
  });
  await server.initialise();
  await server.start();
  await server.createDatabase('wedhub_single_session_test');
  pool = new pg.Pool({
    host: '127.0.0.1',
    port: PORT,
    user: 'postgres',
    password: 'pw',
    database: 'wedhub_single_session_test'
  });
  await pool.query(SETUP);
  await pool.query(fs.readFileSync(path.join(migrationDir, mig042), 'utf8'));
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('Device A login claims active session and same-browser Tab 2 stays active', async () => {
  const claimed = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.claim_active_session('sess-a', 'Chrome · macOS') as ok")).rows[0].ok
  );
  assert.equal(claimed, true);

  // Device A + Tab 2 share 'sess-a'
  const activeTab1 = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.is_active_session('sess-a') as active")).rows[0].active
  );
  const activeTab2 = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.is_active_session('sess-a') as active")).rows[0].active
  );
  assert.equal(activeTab1, true);
  assert.equal(activeTab2, true);

  // User A can SELECT their own row
  const ownRows = await asRole('authenticated', USER_A, async (c) =>
    (await c.query('select user_id, session_id, device_hint from public.user_active_sessions')).rows
  );
  assert.equal(ownRows.length, 1);
  assert.equal(ownRows[0].user_id, USER_A);
  assert.equal(ownRows[0].session_id, 'sess-a');
  assert.equal(ownRows[0].device_hint, 'Chrome · macOS');
});

test('Device B login with same account supersedes Device A', async () => {
  const claimedB = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.claim_active_session('sess-b', 'Safari · iOS') as ok")).rows[0].ok
  );
  assert.equal(claimedB, true);

  const checkA = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.is_active_session('sess-a') as active")).rows[0].active
  );
  const checkB = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.is_active_session('sess-b') as active")).rows[0].active
  );
  const checkBlank = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.is_active_session('') as active")).rows[0].active
  );
  assert.equal(checkA, false);
  assert.equal(checkB, true);
  assert.equal(checkBlank, false);
});

test('RLS blocks User B from reading or mutating User A row, and blocks direct writes by owner', async () => {
  // User B gets 0 rows when reading user_active_sessions
  const rowsForB = await asRole('authenticated', USER_B, async (c) =>
    (await c.query('select * from public.user_active_sessions where user_id = $1', [USER_A])).rows
  );
  assert.equal(rowsForB.length, 0);

  // User B cannot direct INSERT / UPDATE / DELETE User A's row
  await assert.rejects(
    () =>
      asRole('authenticated', USER_B, (c) =>
        c.query(
          "insert into public.user_active_sessions (user_id, session_id) values ($1, 'hijack')",
          [USER_A]
        )
      ),
    (err) => err.code === '42501'
  );
  await assert.rejects(
    () =>
      asRole('authenticated', USER_B, (c) =>
        c.query("update public.user_active_sessions set session_id = 'hijack' where user_id = $1", [
          USER_A
        ])
      ),
    (err) => err.code === '42501'
  );
  await assert.rejects(
    () =>
      asRole('authenticated', USER_B, (c) =>
        c.query('delete from public.user_active_sessions where user_id = $1', [USER_A])
      ),
    (err) => err.code === '42501'
  );

  // User A also cannot bypass RPC with direct INSERT / UPDATE / DELETE
  await assert.rejects(
    () =>
      asRole('authenticated', USER_A, (c) =>
        c.query("update public.user_active_sessions set allow_multi_session = true where user_id = $1", [
          USER_A
        ])
      ),
    (err) => err.code === '42501'
  );
  await assert.rejects(
    () =>
      asRole('authenticated', USER_A, (c) =>
        c.query('delete from public.user_active_sessions where user_id = $1', [USER_A])
      ),
    (err) => err.code === '42501'
  );
});

test('anon cannot read user_active_sessions or execute session RPCs', async () => {
  await assert.rejects(
    () => asRole('anon', null, (c) => c.query('select * from public.user_active_sessions')),
    (err) => err.code === '42501'
  );
  await assert.rejects(
    () =>
      asRole('anon', null, (c) =>
        c.query("select public.claim_active_session('anon-sess', 'Bot')")
      ),
    (err) => err.code === '42501'
  );
  await assert.rejects(
    () => asRole('anon', null, (c) => c.query("select public.is_active_session('anon-sess')")),
    (err) => err.code === '42501'
  );
});

test('allow_multi_session bypass via service_role is preserved across claims', async () => {
  await pool.query(
    'update public.user_active_sessions set allow_multi_session = true where user_id = $1',
    [USER_A]
  );

  await asRole('authenticated', USER_A, (c) =>
    c.query("select public.claim_active_session('sess-c', 'Testing')")
  );

  const row = (
    await pool.query(
      'select session_id, allow_multi_session from public.user_active_sessions where user_id = $1',
      [USER_A]
    )
  ).rows[0];
  assert.equal(row.session_id, 'sess-c');
  assert.equal(row.allow_multi_session, true);

  const oldStillAllowed = await asRole('authenticated', USER_A, async (c) =>
    (await c.query("select public.is_active_session('sess-a') as active")).rows[0].active
  );
  assert.equal(oldStillAllowed, true);
});
