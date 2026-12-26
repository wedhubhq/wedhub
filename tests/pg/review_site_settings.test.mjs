// Runs migrations 036 + 037 (review_site_settings) against a throw-away local Postgres 17.
// Never touches any live database.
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
const mig037 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612220037'));
const PORT = 56000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-settings-pg-'));

const U_ADMIN_OK = '11111111-1111-4111-8111-111111111111';
const U_ADMIN_NOT_LISTED = '11111111-1111-4111-8111-111111111112';
const U_LISTED_NOT_ADMIN = '11111111-1111-4111-8111-111111111113';
const U_EDITOR = '11111111-1111-4111-8111-111111111114';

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

  create table public.workspaces (id uuid primary key, name text not null, owner_id uuid references auth.users(id) on delete set null);
  create table public.profiles (id uuid primary key references auth.users(id) on delete cascade, email text unique not null, role text not null, workspace_id uuid references public.workspaces(id) on delete set null);
  create table public.clients (id uuid primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade, name text not null);
  create table public.couples (id uuid primary key, client_id uuid not null references public.clients(id) on delete cascade, workspace_id uuid not null references public.workspaces(id) on delete cascade, names text not null);
  create table public.couple_portals (id uuid primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade, client_id uuid not null references public.clients(id) on delete cascade, couple_id uuid not null references public.couples(id) on delete cascade, slug text unique not null, pin text default '', pin_salt text default '', pin_hash text default '');

  create or replace function public.my_workspace_id() returns uuid
  language sql stable security definer set search_path = '' as $$
    select workspace_id from public.profiles where id = auth.uid();
  $$;
  create or replace function public.my_role() returns text
  language sql stable security definer set search_path = '' as $$
    select role from public.profiles where id = auth.uid();
  $$;
  create or replace function public.is_workspace_owner(p_ws_id uuid) returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.workspaces w where w.id = p_ws_id and w.owner_id = auth.uid());
  $$;
  create or replace function public.is_wedhub_admin() returns boolean
  language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'wedhub_admin');
  $$;

  grant usage on schema public to anon, authenticated, service_role;
  grant execute on function public.my_workspace_id(), public.my_role(), public.is_workspace_owner(uuid), public.is_wedhub_admin() to authenticated, service_role;

  insert into auth.users (id, email) values
    ('${U_ADMIN_OK}', 'wedhubhq@gmail.com'),
    ('${U_ADMIN_NOT_LISTED}', 'other-admin@test.local'),
    ('${U_LISTED_NOT_ADMIN}', 'paritosh@wedhub.in'),
    ('${U_EDITOR}', 'editor@test.local');

  insert into public.profiles (id, email, role) values
    ('${U_ADMIN_OK}', 'wedhubhq@gmail.com', 'wedhub_admin'),
    ('${U_ADMIN_NOT_LISTED}', 'other-admin@test.local', 'wedhub_admin'),
    ('${U_LISTED_NOT_ADMIN}', 'paritosh@wedhub.in', 'studio_editor'),
    ('${U_EDITOR}', 'editor@test.local', 'studio_editor');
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
  assert.ok(mig036 && mig037, 'Migrations 036 and 037 must exist');
  server = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'pw', port: PORT, persistent: false });
  await server.initialise();
  await server.start();
  await server.createDatabase('wedhub_review_settings_test');
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'wedhub_review_settings_test' });
  await pool.query(SETUP);
  await pool.query(fs.readFileSync(path.join(migrationDir, mig036), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig037), 'utf8'));
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('default global row exists and public RPC hides admin_allowlist_emails', async () => {
  const pub = await asRole('anon', null, async (c) =>
    (await c.query('select public.get_public_review_site_settings() as s')).rows[0].s
  );
  assert.equal(pub.site_title, 'WedHub Review');
  assert.equal('admin_allowlist_emails' in pub, false, 'public RPC must never expose allowlist');
  assert.ok(Array.isArray(pub.nav_links));
  assert.equal(JSON.stringify(pub.nav_links).includes('music.wedhubhq.com'), false, 'default nav_links must not leak music.wedhubhq.com');
  assert.ok(pub.visibility_toggles);
  assert.ok(pub.feature_flags);

  // anon cannot query the table directly
  await assert.rejects(
    asRole('anon', null, (c) => c.query('select * from public.review_site_settings')),
    (err) => err.code === '42501'
  );
});

test('RLS blocks non-admin, allowlisted non-admin, and non-allowlisted admin with 42501', async () => {
  for (const uid of [U_EDITOR, U_LISTED_NOT_ADMIN, U_ADMIN_NOT_LISTED]) {
    const sel = await asRole('authenticated', uid, (c) => c.query('select * from public.review_site_settings'));
    assert.equal(sel.rows.length, 0, `user ${uid} must see 0 rows`);

    await assert.rejects(
      asRole('authenticated', uid, (c) =>
        c.query("insert into public.review_site_settings (id, site_title) values ('global', 'Hack')")
      ),
      (err) => err.code === '42501'
    );
  }
});

test('allowlisted wedhub_admin can read and update review_site_settings and updated_at advances', async () => {
  const beforeRow = await asRole('authenticated', U_ADMIN_OK, async (c) =>
    (await c.query("select site_title, updated_at from public.review_site_settings where id = 'global'")).rows[0]
  );
  assert.equal(beforeRow.site_title, 'WedHub Review');

  const updated = await asRole('authenticated', U_ADMIN_OK, async (c) =>
    (
      await c.query(
        "update public.review_site_settings set tagline = 'Updated tagline', manually_edited = true where id = 'global' returning tagline, manually_edited, updated_at"
      )
    ).rows[0]
  );
  assert.equal(updated.tagline, 'Updated tagline');
  assert.equal(updated.manually_edited, true);
  assert.ok(new Date(updated.updated_at) >= new Date(beforeRow.updated_at));
});
