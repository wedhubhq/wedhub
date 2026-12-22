// Runs the REAL migration 036 (review MVP additive schema) against a throw-away local Postgres 17.
// Never touches any live database.
//   cd tests/pg && npm test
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
const migrationFile = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612220036'));
const PORT = 55000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-pg-'));

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const USER_A_OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const USER_A_EDITOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USER_B_OWNER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const CLIENT_A = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const CLIENT_B = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const COUPLE_A = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const PORTAL_A = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const PORTAL_DEL = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';

let server;
let pool;

const SETUP = `
  do $$ begin
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  exception when duplicate_object then null; end $$;

  create schema if not exists auth;
  create table auth.users (
    id uuid primary key,
    email text unique not null
  );
  create or replace function auth.uid() returns uuid
  language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;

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
    pin_hash text not null default ''
  );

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
  grant select on public.workspaces, public.profiles, public.clients, public.couples, public.couple_portals to authenticated;

  insert into auth.users (id, email) values
    ('${USER_A_OWNER}', 'owner-a@test.local'),
    ('${USER_A_EDITOR}', 'editor-a@test.local'),
    ('${USER_B_OWNER}', 'owner-b@test.local');

  insert into public.workspaces (id, name, owner_id) values
    ('${WS_A}', 'Studio A', '${USER_A_OWNER}'),
    ('${WS_B}', 'Studio B', '${USER_B_OWNER}');

  insert into public.profiles (id, email, role, workspace_id) values
    ('${USER_A_OWNER}', 'owner-a@test.local', 'studio_admin', '${WS_A}'),
    ('${USER_A_EDITOR}', 'editor-a@test.local', 'studio_editor', '${WS_A}'),
    ('${USER_B_OWNER}', 'owner-b@test.local', 'studio_admin', '${WS_B}');

  insert into public.clients (id, workspace_id, name) values
    ('${CLIENT_A}', '${WS_A}', 'Client A'),
    ('${CLIENT_B}', '${WS_B}', 'Client B');

  insert into public.couples (id, client_id, workspace_id, names) values
    ('${COUPLE_A}', '${CLIENT_A}', '${WS_A}', 'Asha & Dev');

  insert into public.couple_portals (id, workspace_id, client_id, couple_id, slug, pin, pin_salt, pin_hash) values
    ('${PORTAL_A}', '${WS_A}', '${CLIENT_A}', '${COUPLE_A}', 'client-a/asha-dev/2026', '6420', 'psalt1', encode(sha256(convert_to('psalt1:6420', 'UTF8')), 'hex')),
    ('${PORTAL_DEL}', '${WS_A}', '${CLIENT_A}', '${COUPLE_A}', 'client-a/del-portal/2026', '9191', 'psalt2', encode(sha256(convert_to('psalt2:9191', 'UTF8')), 'hex'));
`;

const verify = async (slug, pin, visitor) =>
  (await pool.query('select public.verify_review_project_pin($1,$2,$3) as r', [slug, pin, visitor])).rows[0].r;

async function asAuthenticated(userId, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('set local role authenticated');
    await client.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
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
  assert.ok(migrationFile, 'Migration 202612220036 must exist');
  server = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'pw', port: PORT, persistent: false });
  await server.initialise();
  await server.start();
  await server.createDatabase('wedhub_review_test');
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'wedhub_review_test', max: 40 });
  await pool.query(SETUP);
  await pool.query(fs.readFileSync(path.join(migrationDir, migrationFile), 'utf8'));
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('all 4 tables, indexes, and privilege boundaries exist', async () => {
  const tables = (
    await pool.query(
      "select tablename from pg_tables where schemaname = 'public' and tablename like 'review_%' order by tablename"
    )
  ).rows.map((r) => r.tablename);
  assert.deepEqual(tables, ['review_comments', 'review_pin_attempts', 'review_projects', 'review_versions']);

  const idxNames = new Set(
    (await pool.query("select indexname from pg_indexes where schemaname = 'public' and tablename like 'review_%'")).rows.map(
      (r) => r.indexname
    )
  );
  for (const name of [
    'idx_review_projects_workspace_id',
    'idx_review_projects_workspace_updated',
    'idx_review_projects_client_id',
    'idx_review_projects_couple_id',
    'idx_review_projects_owner_id',
    'idx_review_projects_couple_portal_id',
    'idx_review_versions_project_version',
    'idx_review_versions_workspace_id',
    'idx_review_versions_uploaded_by',
    'idx_review_comments_version_tc',
    'idx_review_comments_project_id',
    'idx_review_comments_workspace_id',
    'idx_review_comments_parent_id',
    'idx_review_comments_author_user_id',
    'idx_review_comments_resolved_by',
    'idx_review_pin_attempts_updated_at'
  ]) {
    assert.ok(idxNames.has(name), `missing index ${name}`);
  }

  const hasTblPriv = async (role, tbl, priv) =>
    (await pool.query('select has_table_privilege($1, $2, $3) as ok', [role, tbl, priv])).rows[0].ok;

  for (const tbl of ['public.review_projects', 'public.review_versions', 'public.review_comments', 'public.review_pin_attempts']) {
    assert.equal(await hasTblPriv('anon', tbl, 'select'), false, `anon select on ${tbl}`);
    assert.equal(await hasTblPriv('anon', tbl, 'insert'), false, `anon insert on ${tbl}`);
  }
  assert.equal(await hasTblPriv('authenticated', 'public.review_pin_attempts', 'select'), false);
  assert.equal(await hasTblPriv('authenticated', 'public.review_pin_attempts', 'insert'), false);

  const canFn = async (role, sig) =>
    (await pool.query('select has_function_privilege($1, $2, $3) as ok', [role, sig, 'execute'])).rows[0].ok;
  assert.equal(await canFn('anon', 'public.verify_review_project_pin(text,text,text)'), false);
  assert.equal(await canFn('authenticated', 'public.verify_review_project_pin(text,text,text)'), false);
  assert.equal(await canFn('service_role', 'public.verify_review_project_pin(text,text,text)'), true);
  assert.equal(await canFn('anon', 'public.get_workspace_review_projects()'), false);
  assert.equal(await canFn('authenticated', 'public.get_workspace_review_projects()'), true);
  assert.equal(await canFn('anon', 'public.review_project_in_workspace(uuid,uuid)'), false);
  assert.equal(await canFn('authenticated', 'public.review_project_in_workspace(uuid,uuid)'), true);
  assert.equal(await canFn('anon', 'public.review_comment_in_version(uuid,uuid,uuid)'), false);
  assert.equal(await canFn('authenticated', 'public.review_comment_in_version(uuid,uuid,uuid)'), true);
});

test('trg_hash_review_project_pin handles custom, auto-generated, **** preservation, none, and couple_portal modes', async () => {
  const custom = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, couple_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, $4, 'Highlight Film', 'proj-custom', 'custom', '4821')
       returning id, pin, pin_salt, pin_hash`,
      [WS_A, CLIENT_A, COUPLE_A, USER_A_OWNER]
    )
  ).rows[0];
  assert.equal(custom.pin, '4821');
  assert.ok(custom.pin_salt.length >= 16);
  assert.equal(custom.pin_hash.length, 64);

  // Blank/'****' update preserves existing 4-digit PIN and hash
  const preserved = (
    await pool.query(
      `update public.review_projects set pin = '****', title = 'Highlight Film v2' where id = $1
       returning pin, pin_salt, pin_hash`,
      [custom.id]
    )
  ).rows[0];
  assert.equal(preserved.pin, '4821');
  assert.equal(preserved.pin_salt, custom.pin_salt);
  assert.equal(preserved.pin_hash, custom.pin_hash);

  // Auto-generates random 4-digit PIN when omitted/blank in custom mode
  const autoPin = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, 'Teaser', 'proj-auto-pin', 'custom', '')
       returning pin, pin_hash`,
      [WS_A, CLIENT_A, USER_A_OWNER]
    )
  ).rows[0];
  assert.match(autoPin.pin, /^\d{4}$/);
  assert.equal(autoPin.pin_hash.length, 64);

  // 'none' blanks pin fields even if caller passed a PIN
  const noneRow = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, 'Public Teaser', 'proj-none', 'none', '1234')
       returning pin, pin_salt, pin_hash`,
      [WS_A, CLIENT_A, USER_A_OWNER]
    )
  ).rows[0];
  assert.equal(noneRow.pin, '');
  assert.equal(noneRow.pin_salt, '');
  assert.equal(noneRow.pin_hash, '');

  // 'couple_portal' blanks local pin fields even if caller passed a PIN
  const portalRow = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, couple_id, owner_id, title, slug, pin_mode, couple_portal_id, pin)
       values ($1, $2, $3, $4, 'Portal Film', 'proj-portal', 'couple_portal', $5, '9999')
       returning pin, pin_salt, pin_hash`,
      [WS_A, CLIENT_A, COUPLE_A, USER_A_OWNER, PORTAL_A]
    )
  ).rows[0];
  assert.equal(portalRow.pin, '');
  assert.equal(portalRow.pin_salt, '');
  assert.equal(portalRow.pin_hash, '');
});

test('verify_review_project_pin supports none, custom, couple_portal, deleted portal fail-closed, and rate limits', async () => {
  // none mode unlocks without PIN
  const rNone = await verify('proj-none', '', 'v1');
  assert.equal(rNone.ok, true);
  assert.equal(rNone.pin_mode, 'none');

  // custom mode
  assert.equal((await verify('proj-custom', '4821', 'v1')).ok, true);
  const bad = await verify('proj-custom', '1111', 'v1');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'Incorrect PIN.');
  assert.equal(bad.attempts_left, 4);
  assert.equal((await verify('missing-slug', '1234', 'v1')).error, 'Project not found');
  assert.equal((await verify('proj-custom', '', 'v1')).ok, false);

  // couple_portal mode reuses linked couple_portals hash (6420)
  assert.equal((await verify('proj-portal', '6420', 'v1')).ok, true);
  assert.equal((await verify('proj-portal', '4821', 'v1')).ok, false);

  // Deleting linked couple_portals row succeeds (ON DELETE SET NULL, no CHECK violation) and fails closed
  await pool.query(
    `insert into public.review_projects (workspace_id, client_id, couple_id, owner_id, title, slug, pin_mode, couple_portal_id)
     values ($1, $2, $3, $4, 'Del Portal Film', 'proj-portal-del', 'couple_portal', $5)`,
    [WS_A, CLIENT_A, COUPLE_A, USER_A_OWNER, PORTAL_DEL]
  );
  await pool.query(`delete from public.couple_portals where id = $1`, [PORTAL_DEL]);
  const failClosed = await verify('proj-portal-del', '9191', 'v1');
  assert.equal(failClosed.ok, false);
  assert.equal(failClosed.error, 'Linked Couple Portal PIN is unavailable.');

  // Visitor lockout (5 attempts) does not lock out another visitor
  await pool.query(
    `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
     values ($1, $2, $3, 'Lock Test', 'proj-lock', 'custom', '7310')`,
    [WS_A, CLIENT_A, USER_A_OWNER]
  );
  let last;
  for (let i = 0; i < 5; i++) last = await verify('proj-lock', '0000', 'stranger');
  assert.equal(last.locked, true);
  assert.equal(last.scope, 'visitor');
  assert.equal((await verify('proj-lock', '7310', 'stranger')).locked, true);
  assert.equal((await verify('proj-lock', '7310', 'couple-device')).ok, true);

  // Parallel burst (60 guesses from 1 visitor -> 4 wrong + 56 locked, failed_count = 5)
  await pool.query(
    `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
     values ($1, $2, $3, 'Race1', 'proj-race1', 'custom', '5555')`,
    [WS_A, CLIENT_A, USER_A_OWNER]
  );
  const race1 = await Promise.all(Array.from({ length: 60 }, () => verify('proj-race1', '0001', 'attacker')));
  assert.equal(race1.filter((r) => !r.locked && r.error === 'Incorrect PIN.').length, 4);
  assert.equal(race1.filter((r) => r.locked && r.scope === 'visitor').length, 56);
  const row1 = (
    await pool.query("select failed_count from public.review_pin_attempts where project_slug = 'proj-race1' and ip_hash = 'v:attacker'")
  ).rows[0];
  assert.equal(row1.failed_count, 5);

  // Project-wide lockout (60 distinct visitors -> 30 wrong + 30 locked scope 'project')
  await pool.query(
    `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
     values ($1, $2, $3, 'Race2', 'proj-race2', 'custom', '9090')`,
    [WS_A, CLIENT_A, USER_A_OWNER]
  );
  const race2 = await Promise.all(
    Array.from({ length: 60 }, (_, i) => verify('proj-race2', String(1000 + i), `v${i}`))
  );
  assert.equal(race2.filter((r) => r.error === 'Incorrect PIN.').length, 30);
  assert.equal(race2.filter((r) => r.locked && r.scope === 'project').length, 30);
  const blockedRight = await verify('proj-race2', '9090', 'brand-new-visitor');
  assert.equal(blockedRight.locked, true);
  assert.equal(blockedRight.scope, 'project');
});

test('review_versions & review_comments constraints and updated_at triggers work', async () => {
  const proj = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode)
       values ($1, $2, $3, 'Version Test', 'proj-versions', 'none')
       returning id, updated_at`,
      [WS_A, CLIENT_A, USER_A_OWNER]
    )
  ).rows[0];

  // stream_link requires source_url
  await assert.rejects(
    pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 1, 'v1', 'stream_link', 'vimeo', '')`,
      [proj.id, WS_A]
    )
  );
  // direct_upload requires storage_key
  await assert.rejects(
    pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, storage_key)
       values ($1, $2, 1, 'v1', 'direct_upload', 'cloudflare_r2', '')`,
      [proj.id, WS_A]
    )
  );

  const v1 = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 1, 'v1', 'stream_link', 'vimeo', 'https://vimeo.com/123456')
       returning id, updated_at`,
      [proj.id, WS_A]
    )
  ).rows[0];
  const v2 = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, storage_key)
       values ($1, $2, 2, 'Final', 'direct_upload', 'cloudflare_r2', 'ws-a/proj-versions/final.mp4')
       returning id`,
      [proj.id, WS_A]
    )
  ).rows[0];
  assert.ok(v2.id);

  // Duplicate version_number and version_label rejected
  await assert.rejects(
    pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_url)
       values ($1, $2, 1, 'dup-num', 'stream_link', 'https://vimeo.com/1')`,
      [proj.id, WS_A]
    )
  );
  await assert.rejects(
    pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_url)
       values ($1, $2, 3, 'v1', 'stream_link', 'https://vimeo.com/1')`,
      [proj.id, WS_A]
    )
  );

  // Timecoded comment + threaded reply + negative timecode rejected + self-parent rejected
  await assert.rejects(
    pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, timecode_seconds, author_name, body)
       values ($1, $2, $3, -0.5, 'Asha', 'Nope')`,
      [v1.id, proj.id, WS_A]
    )
  );
  const c1 = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, timecode_seconds, author_name, author_role, body)
       values ($1, $2, $3, 123.456, 'Asha', 'couple', 'Love this shot!')
       returning id, timecode_seconds, updated_at`,
      [v1.id, proj.id, WS_A]
    )
  ).rows[0];
  assert.equal(c1.timecode_seconds, '123.456');

  await assert.rejects(pool.query(`update public.review_comments set parent_id = id where id = $1`, [c1.id]));

  const cReply = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, parent_id, author_user_id, author_name, author_role, body)
       values ($1, $2, $3, $4, $5, 'Editor', 'studio_editor', 'Keeping it!')
       returning id`,
      [v1.id, proj.id, WS_A, c1.id, USER_A_EDITOR]
    )
  ).rows[0];
  assert.ok(cReply.id);

  // updated_at advances on update for all 3 content tables
  const pUpd = (await pool.query(`update public.review_projects set description = 'upd' where id = $1 returning updated_at`, [proj.id])).rows[0];
  const vUpd = (await pool.query(`update public.review_versions set status = 'approved' where id = $1 returning updated_at`, [v1.id])).rows[0];
  const cUpd = (await pool.query(`update public.review_comments set resolved = true where id = $1 returning updated_at`, [c1.id])).rows[0];
  assert.ok(new Date(pUpd.updated_at) >= new Date(proj.updated_at));
  assert.ok(new Date(vUpd.updated_at) >= new Date(v1.updated_at));
  assert.ok(new Date(cUpd.updated_at) >= new Date(c1.updated_at));

  // Deleting parent comment cascades to reply
  await pool.query(`delete from public.review_comments where id = $1`, [c1.id]);
  const rem = (await pool.query(`select count(*)::int as n from public.review_comments where id = $1`, [cReply.id])).rows[0].n;
  assert.equal(rem, 0);
});

test('RLS isolates workspaces and masks custom PINs for studio_editor', async () => {
  const projB = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, 'WS B Film', 'proj-ws-b', 'custom', '2222')
       returning id`,
      [WS_B, CLIENT_B, USER_B_OWNER]
    )
  ).rows[0];

  // Owner A sees unmasked custom PINs in WS A and zero rows from WS B
  const ownerRows = await asAuthenticated(USER_A_OWNER, async (c) => {
    const direct = (await c.query(`select slug, pin_mode, pin from public.review_projects`)).rows;
    const rpc = (await c.query(`select slug, pin_mode, pin from public.get_workspace_review_projects()`)).rows;
    return { direct, rpc };
  });
  assert.ok(ownerRows.direct.length > 0);
  assert.equal(ownerRows.direct.some((r) => r.slug === 'proj-ws-b'), false);
  assert.equal(ownerRows.direct.find((r) => r.slug === 'proj-custom').pin, '4821');
  assert.equal(ownerRows.rpc.find((r) => r.slug === 'proj-custom').pin, '4821');
  assert.equal(ownerRows.rpc.find((r) => r.slug === 'proj-none').pin, '');
  assert.equal(ownerRows.rpc.find((r) => r.slug === 'proj-portal').pin, '');

  // studio_editor gets 0 rows on direct SELECT from review_projects, masked '****' from RPC
  const editorRows = await asAuthenticated(USER_A_EDITOR, async (c) => {
    const direct = (await c.query(`select slug, pin from public.review_projects`)).rows;
    const rpc = (await c.query(`select id, slug, pin_mode, pin from public.get_workspace_review_projects()`)).rows;
    return { direct, rpc };
  });
  assert.equal(editorRows.direct.length, 0);
  assert.equal(editorRows.rpc.some((r) => r.slug === 'proj-ws-b'), false);
  assert.equal(editorRows.rpc.find((r) => r.slug === 'proj-custom').pin, '****');
  assert.equal(editorRows.rpc.find((r) => r.slug === 'proj-none').pin, '');
  assert.equal(editorRows.rpc.find((r) => r.slug === 'proj-portal').pin, '');

  // studio_editor CAN insert review_versions & review_comments in WS A, and is BLOCKED from WS B
  const projACustomId = editorRows.rpc.find((r) => r.slug === 'proj-custom').id;
  await asAuthenticated(USER_A_EDITOR, async (c) => {
    const v = (
      await c.query(
        `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
         values ($1, $2, 1, 'v1', 'stream_link', 'youtube', 'https://youtu.be/abc123')
         returning id`,
        [projACustomId, WS_A]
      )
    ).rows[0];
    const cm = (
      await c.query(
        `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, timecode_seconds, body)
         values ($1, $2, $3, $4, 'Editor A', 'studio_editor', 42.250, 'Trim intro')
         returning id`,
        [v.id, projACustomId, WS_A, USER_A_EDITOR]
      )
    ).rows[0];
    assert.ok(cm.id);

    // Threaded reply works without RLS recursion
    const reply = (
      await c.query(
        `insert into public.review_comments (version_id, project_id, workspace_id, parent_id, author_user_id, author_name, author_role, body)
         values ($1, $2, $3, $4, $5, 'Editor A', 'studio_editor', 'Confirmed trimmed')
         returning id`,
        [v.id, projACustomId, WS_A, cm.id, USER_A_EDITOR]
      )
    ).rows[0];
    assert.ok(reply.id);
  });

  // Separate transactions so each RLS denial is asserted for 42501 (not 25P02 aborted txn)
  await assert.rejects(
    asAuthenticated(USER_A_EDITOR, (c) =>
      c.query(
        `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_url)
         values ($1, $2, 1, 'v1', 'stream_link', 'https://youtu.be/evil')`,
        [projB.id, WS_B]
      )
    ),
    (err) => err.code === '42501'
  );
  await assert.rejects(
    asAuthenticated(USER_A_EDITOR, (c) =>
      c.query(
        `insert into public.review_projects (workspace_id, client_id, title, slug, pin_mode)
         values ($1, $2, 'Unauthorized', 'proj-unauth', 'none')`,
        [WS_A, CLIENT_A]
      )
    ),
    (err) => err.code === '42501'
  );

  // RLS enforces pin_mode = 'couple_portal' requires couple_portal_id on INSERT
  await assert.rejects(
    asAuthenticated(USER_A_OWNER, (c) =>
      c.query(
        `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, couple_portal_id)
         values ($1, $2, $3, 'Bad Portal Mode', 'proj-bad-portal', 'couple_portal', null)`,
        [WS_A, CLIENT_A, USER_A_OWNER]
      )
    ),
    (err) => err.code === '42501'
  );
});
