// Runs migrations 036 + 038 + 039 against a throw-away local Postgres 17.
// Includes a mock storage.buckets / storage.objects schema so private bucket guards and RLS are tested directly.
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
const mig036 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612220036'));
const mig038 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612220038'));
const mig039 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612230039'));
const mig041 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612260041'));
const PORT = 55000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-v1-pg-'));

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const USER_A_OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const USER_A_EDITOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USER_B_OWNER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const CLIENT_A = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const CLIENT_B = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const COUPLE_A = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';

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

  -- Mock Supabase storage schema so 039's guarded bucket & RLS policies execute and are verified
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
`;

const verify = async (slug, pin, visitor) =>
  (await pool.query('select public.verify_review_project_pin($1,$2,$3) as r', [slug, pin, visitor])).rows[0].r;

async function asRole(role, userId, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local role ${role}`);
    if (userId) {
      await client.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    }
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
  assert.ok(mig036 && mig038 && mig039 && mig041, 'Migrations 036, 038, 039, and 041 must exist');
  server = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'pw', port: PORT, persistent: false });
  await server.initialise();
  await server.start();
  await server.createDatabase('wedhub_review_v1_test');
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'wedhub_review_v1_test', max: 40 });
  await pool.query(SETUP);
  await pool.query(fs.readFileSync(path.join(migrationDir, mig036), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig038), 'utf8'));

  // Insert pre-existing comment before 039 to verify backfill of short_code & next_comment_seq
  const preProj = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, 'Legacy Project', 'legacy-proj', 'custom', '4321')
       returning id`,
      [WS_A, CLIENT_A, USER_A_OWNER]
    )
  ).rows[0];
  const preVer = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 1, 'v1', 'stream_link', 'vimeo', 'https://vimeo.com/111111')
       returning id`,
      [preProj.id, WS_A]
    )
  ).rows[0];
  await pool.query(
    `insert into public.review_comments (version_id, project_id, workspace_id, timecode_seconds, author_name, body, created_at)
     values
       ($1, $2, $3, 10, 'Legacy Guest', 'Old note 1', '2026-12-01T10:00:00Z'),
       ($1, $2, $3, 20, 'Legacy Guest', 'Old note 2', '2026-12-01T10:05:00Z')`,
    [preVer.id, preProj.id, WS_A]
  );

  // Apply 039 + 041 on top of existing data
  await pool.query(fs.readFileSync(path.join(migrationDir, mig039), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig041), 'utf8'));
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('039 backfills legacy short_code, adds indexes, and locks SECURITY DEFINER trigger functions', async () => {
  const legacyCodes = (
    await pool.query(
      `select short_code from public.review_comments rc
       join public.review_projects rp on rp.id = rc.project_id
       where rp.slug = 'legacy-proj'
       order by rc.timecode_seconds asc`
    )
  ).rows.map((r) => r.short_code);
  assert.deepEqual(legacyCodes, ['c1', 'c2']);

  const legacySeq = (await pool.query(`select next_comment_seq from public.review_projects where slug = 'legacy-proj'`)).rows[0].next_comment_seq;
  assert.equal(legacySeq, 3);

  const idxNames = new Set(
    (await pool.query("select indexname from pg_indexes where schemaname = 'public' and tablename like 'review_%'")).rows.map((r) => r.indexname)
  );
  assert.ok(idxNames.has('idx_review_projects_expires_at'));
  assert.ok(idxNames.has('idx_review_comments_version_vis'));

  const canFn = async (role, sig) =>
    (await pool.query('select has_function_privilege($1, $2, $3) as ok', [role, sig, 'execute'])).rows[0].ok;

  for (const fn of ['public.hash_review_project_pin_fn()', 'public.assign_review_comment_short_code_fn()']) {
    assert.equal(await canFn('anon', fn), false, `anon must not execute ${fn}`);
    assert.equal(await canFn('authenticated', fn), false, `authenticated must not execute ${fn}`);
  }
  assert.equal(await canFn('anon', 'public.verify_review_project_pin(text,text,text)'), false);
  assert.equal(await canFn('authenticated', 'public.verify_review_project_pin(text,text,text)'), false);
  assert.equal(await canFn('service_role', 'public.verify_review_project_pin(text,text,text)'), true);
});

test('4-6 digit custom PINs work, preserve on ****, and reject invalid lengths/chars', async () => {
  for (const [slug, pin] of [
    ['pin-4', '4821'],
    ['pin-5', '58219'],
    ['pin-6', '682190']
  ]) {
    const row = (
      await pool.query(
        `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
         values ($1, $2, $3, $4, $4, 'custom', $5)
         returning id, pin, pin_salt, pin_hash`,
        [WS_A, CLIENT_A, USER_A_OWNER, slug, pin]
      )
    ).rows[0];
    assert.equal(row.pin, pin);

    const preserved = (
      await pool.query(`update public.review_projects set pin = '****' where id = $1 returning pin, pin_salt, pin_hash`, [row.id])
    ).rows[0];
    assert.equal(preserved.pin, pin);
    assert.equal(preserved.pin_salt, row.pin_salt);
    assert.equal(preserved.pin_hash, row.pin_hash);

    const ok = await verify(slug, pin, 'visitor-1');
    assert.equal(ok.ok, true);
    assert.equal(ok.share_role, 'client_view');
  }

  for (const badPin of ['123', '1234567', 'abcd', '12a4']) {
    await assert.rejects(
      pool.query(
        `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
         values ($1, $2, $3, 'Bad Pin', $4, 'custom', $5)`,
        [WS_A, CLIENT_A, USER_A_OWNER, `bad-${badPin}`, badPin]
      ),
      (err) => err.code === '22023'
    );
  }
});

test('expires_at rejects expired links (even pin_mode=none) and returns share_role on active links', async () => {
  await pool.query(
    `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, share_role, expires_at)
     values ($1, $2, $3, 'Expired Link', 'expired-none', 'none', 'team_view', now() - interval '1 hour')`,
    [WS_A, CLIENT_A, USER_A_OWNER]
  );
  const expRes = await verify('expired-none', '', 'v1');
  assert.equal(expRes.ok, false);
  assert.equal(expRes.expired, true);

  await pool.query(
    `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, share_role, expires_at)
     values ($1, $2, $3, 'Team Link', 'active-team', 'none', 'team_view', now() + interval '30 days')`,
    [WS_A, CLIENT_A, USER_A_OWNER]
  );
  const okRes = await verify('active-team', '', 'v1');
  assert.equal(okRes.ok, true);
  assert.equal(okRes.share_role, 'team_view');
});

test('dropbox and direct_mp4 providers, video_label, default_fps, and timeline_start_tc constraints', async () => {
  const proj = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, 'Providers', 'proj-providers', 'custom', '12345')
       returning id`,
      [WS_A, CLIENT_A, USER_A_OWNER]
    )
  ).rows[0];

  const v1 = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, video_label, default_fps, timeline_start_tc, source_type, source_provider, source_url)
       values ($1, $2, 1, 'v1', 'Teaser', 25, '00:00:00:00', 'stream_link', 'dropbox', 'https://www.dropbox.com/scl/fi/abc/film.mp4?rlkey=xyz&raw=1')
       returning source_provider, video_label, default_fps, timeline_start_tc`,
      [proj.id, WS_A]
    )
  ).rows[0];
  assert.equal(v1.source_provider, 'dropbox');
  assert.equal(v1.video_label, 'Teaser');
  assert.equal(Number(v1.default_fps), 25);
  assert.equal(v1.timeline_start_tc, '00:00:00:00');

  const v2 = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 2, 'v2', 'stream_link', 'direct_mp4', 'https://cdn.example.com/film.mp4')
       returning source_provider, video_label, default_fps, timeline_start_tc`,
      [proj.id, WS_A]
    )
  ).rows[0];
  assert.equal(v2.source_provider, 'direct_mp4');
  assert.equal(v2.video_label, 'Highlight');
  assert.equal(Number(v2.default_fps), 23.976);
  assert.equal(v2.timeline_start_tc, '01:00:00:00');

  await assert.rejects(
    pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, default_fps, source_type, source_provider, source_url)
       values ($1, $2, 3, 'v3', 15, 'stream_link', 'dropbox', 'https://www.dropbox.com/x?raw=1')`,
      [proj.id, WS_A]
    )
  );
  await assert.rejects(
    pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, timeline_start_tc, source_type, source_provider, source_url)
       values ($1, $2, 4, 'v4', '1:00:00', 'stream_link', 'dropbox', 'https://www.dropbox.com/x?raw=1')`,
      [proj.id, WS_A]
    )
  );
});

test('short_code concurrency (25 parallel inserts), pin integrity, voice-only & general comments', async () => {
  const proj = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, 'Concurrency', 'proj-conc', 'custom', '543210')
       returning id, pin, pin_salt, pin_hash`,
      [WS_A, CLIENT_A, USER_A_OWNER]
    )
  ).rows[0];
  const ver = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 1, 'v1', 'stream_link', 'dropbox', 'https://www.dropbox.com/scl/fi/a/b.mp4?raw=1')
       returning id`,
      [proj.id, WS_A]
    )
  ).rows[0];

  const inserted = await Promise.all(
    Array.from({ length: 25 }, (_, i) =>
      pool.query(
        `insert into public.review_comments (version_id, project_id, workspace_id, timecode_seconds, author_name, author_type, visibility, guest_email, body)
         values ($1, $2, $3, $4, $5, 'guest', $6, $7, $8)
         returning short_code`,
        [ver.id, proj.id, WS_A, i, `Guest ${i}`, i % 2 === 0 ? 'public' : 'team_only', `g${i}@example.com`, `Parallel note ${i}`]
      )
    )
  );
  const codes = inserted.map((r) => r.rows[0].short_code);
  const codeSet = new Set(codes);
  assert.equal(codeSet.size, 25);
  for (let i = 1; i <= 25; i++) {
    assert.ok(codeSet.has(`c${i}`), `missing c${i}`);
  }

  // Confirm comment sequence UPDATE on review_projects did NOT rotate pin_salt or pin_hash
  const projAfter = (await pool.query(`select pin, pin_salt, pin_hash, next_comment_seq from public.review_projects where id = $1`, [proj.id])).rows[0];
  assert.equal(projAfter.pin, proj.pin);
  assert.equal(projAfter.pin_salt, proj.pin_salt);
  assert.equal(projAfter.pin_hash, proj.pin_hash);
  assert.equal(projAfter.next_comment_seq, 26);

  // General comment (null timecode) + voice-only comment accepted
  const gen = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, timecode_seconds, author_name, body, voice_note_url, voice_note_duration_sec, voice_note_transcript)
       values ($1, $2, $3, null, 'Editor', '', $4, 18.5, 'Thoda slow pan rakho')
       returning short_code, timecode_seconds, voice_note_duration_sec`,
      [ver.id, proj.id, WS_A, `${WS_A}/${proj.id}/note.webm`]
    )
  ).rows[0];
  assert.equal(gen.short_code, 'c26');
  assert.equal(gen.timecode_seconds, null);
  assert.equal(Number(gen.voice_note_duration_sec), 18.5);

  // Empty body AND empty voice_note_url rejected
  await assert.rejects(
    pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_name, body, voice_note_url)
       values ($1, $2, $3, 'Editor', '   ', '   ')`,
      [ver.id, proj.id, WS_A]
    )
  );
  // Voice duration > 300s rejected
  await assert.rejects(
    pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_name, body, voice_note_url, voice_note_duration_sec)
       values ($1, $2, $3, 'Editor', 'too long', $4, 301)`,
      [ver.id, proj.id, WS_A, `${WS_A}/${proj.id}/too-long.webm`]
    )
  );
});

test('get_workspace_review_projects() returns V1 fields and masks PIN for studio_editor', async () => {
  const editorRows = await asRole('authenticated', USER_A_EDITOR, async (c) =>
    (await c.query(`select slug, pin, plan_tier, expires_at, max_voice_note_seconds, share_role from public.get_workspace_review_projects()`)).rows
  );
  const conc = editorRows.find((r) => r.slug === 'proj-conc');
  assert.ok(conc);
  assert.equal(conc.pin, '****');
  assert.equal(conc.plan_tier, 'free');
  assert.equal(conc.max_voice_note_seconds, 60);
  assert.equal(conc.share_role, 'client_view');
  assert.ok(conc.expires_at);

  const ownerRows = await asRole('authenticated', USER_A_OWNER, async (c) =>
    (await c.query(`select slug, pin, share_role from public.get_workspace_review_projects()`)).rows
  );
  assert.equal(ownerRows.find((r) => r.slug === 'proj-conc').pin, '543210');
});

test('team_only visibility and cross-workspace RLS remain intact', async () => {
  const projB = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode)
       values ($1, $2, $3, 'WS B', 'proj-ws-b-v1', 'none') returning id`,
      [WS_B, CLIENT_B, USER_B_OWNER]
    )
  ).rows[0];
  const verB = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 1, 'v1', 'stream_link', 'dropbox', 'https://www.dropbox.com/scl/fi/b/c.mp4?raw=1') returning id`,
      [projB.id, WS_B]
    )
  ).rows[0];

  const pubCount = (
    await pool.query(
      `select count(*)::int as n from public.review_comments rc
       join public.review_projects rp on rp.id = rc.project_id
       where rp.slug = 'proj-conc' and rc.visibility = 'public'`
    )
  ).rows[0].n;
  const teamCount = (
    await pool.query(
      `select count(*)::int as n from public.review_comments rc
       join public.review_projects rp on rp.id = rc.project_id
       where rp.slug = 'proj-conc' and rc.visibility = 'team_only'`
    )
  ).rows[0].n;
  assert.equal(pubCount, 14); // 13 even parallel + 1 default general/voice
  assert.equal(teamCount, 12);

  await assert.rejects(
    asRole('authenticated', USER_A_OWNER, (c) =>
      c.query(
        `insert into public.review_comments (version_id, project_id, workspace_id, author_name, body, visibility)
         values ($1, $2, $3, 'Evil', 'Cross WS', 'team_only')`,
        [verB.id, projB.id, WS_B]
      )
    ),
    (err) => err.code === '42501'
  );
});

test('private review-voice-notes bucket config and workspace-scoped storage.objects RLS', async () => {
  const bucket = (await pool.query(`select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'review-voice-notes'`)).rows[0];
  assert.ok(bucket);
  assert.equal(bucket.public, false);
  assert.equal(Number(bucket.file_size_limit), 5242880);
  assert.ok(bucket.allowed_mime_types.includes('audio/webm'));

  // WS A user CAN insert/select under their own workspace prefix
  await asRole('authenticated', USER_A_OWNER, async (c) => {
    await c.query(`insert into storage.objects (bucket_id, name) values ('review-voice-notes', $1)`, [`${WS_A}/proj-1/note.webm`]);
    const rows = (await c.query(`select name from storage.objects where bucket_id = 'review-voice-notes'`)).rows;
    assert.equal(rows.length, 1);
  });

  // WS A user CANNOT insert under WS B prefix
  await assert.rejects(
    asRole('authenticated', USER_A_OWNER, (c) =>
      c.query(`insert into storage.objects (bucket_id, name) values ('review-voice-notes', $1)`, [`${WS_B}/proj-1/note.webm`])
    ),
    (err) => err.code === '42501'
  );

  // WS A user CANNOT traverse with '..'
  await assert.rejects(
    asRole('authenticated', USER_A_OWNER, (c) =>
      c.query(`insert into storage.objects (bucket_id, name) values ('review-voice-notes', $1)`, [`${WS_A}/../${WS_B}/note.webm`])
    ),
    (err) => err.code === '42501'
  );

  // WS B user sees 0 objects belonging to WS A
  const wsBRows = await asRole('authenticated', USER_B_OWNER, async (c) =>
    (await c.query(`select name from storage.objects where bucket_id = 'review-voice-notes'`)).rows
  );
  assert.equal(wsBRows.length, 0);

  // anon has zero access to storage.objects
  await assert.rejects(
    asRole('anon', null, (c) => c.query(`select name from storage.objects where bucket_id = 'review-voice-notes'`)),
    (err) => err.code === '42501'
  );
});

test('041 REV-01 & REV-04: voice_note_url scope CHECK constraint and comment update guard trigger', async () => {
  const OTHER_PROJ = '99999999-9999-4999-8999-999999999999';
  const proj = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, owner_id, title, slug, pin_mode)
       values ($1, $2, $3, 'Guard Project', 'proj-guard-041', 'none') returning id`,
      [WS_A, CLIENT_A, USER_A_OWNER]
    )
  ).rows[0];
  const ver = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 1, 'v1', 'stream_link', 'vimeo', 'https://vimeo.com/222222') returning id`,
      [proj.id, WS_A]
    )
  ).rows[0];

  // Valid author comment (unlocked), guest comment, and locked comment
  const authorCmt = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_type, body, voice_note_url)
       values ($1, $2, $3, $4, 'Owner A', 'team', 'Original text', $5) returning id`,
      [ver.id, proj.id, WS_A, USER_A_OWNER, `${WS_A}/${proj.id}/valid.webm`]
    )
  ).rows[0];
  const guestCmt = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_type, body)
       values ($1, $2, $3, null, 'Guest', 'guest', 'Guest text') returning id`,
      [ver.id, proj.id, WS_A]
    )
  ).rows[0];
  const lockedCmt = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_type, is_locked, body)
       values ($1, $2, $3, $4, 'Owner A', 'editor_import', true, 'Locked text') returning id`,
      [ver.id, proj.id, WS_A, USER_A_OWNER]
    )
  ).rows[0];

  // REV-01: reject cross-workspace, cross-project, and traversal voice_note_url on INSERT & UPDATE
  for (const badPath of [
    `${WS_B}/${proj.id}/steal.webm`,
    `${WS_A}/${OTHER_PROJ}/steal.webm`,
    `${WS_A}/${proj.id}/../${OTHER_PROJ}/steal.webm`
  ]) {
    await assert.rejects(
      pool.query(
        `insert into public.review_comments (version_id, project_id, workspace_id, author_name, body, voice_note_url)
         values ($1, $2, $3, 'Bad', 'Bad path', $4)`,
        [ver.id, proj.id, WS_A, badPath]
      ),
      (err) => err.code === '23514'
    );
    await assert.rejects(
      pool.query(`update public.review_comments set voice_note_url = $1 where id = $2`, [badPath, guestCmt.id]),
      (err) => err.code === '42501' || err.code === '23514'
    );
  }

  // REV-04: guard_review_comment_update_fn revoked from public/anon/authenticated
  for (const role of ['anon', 'authenticated']) {
    const canExec = (
      await pool.query(`select has_function_privilege($1, 'public.guard_review_comment_update_fn()', 'execute') as ok`, [role])
    ).rows[0].ok;
    assert.equal(canExec, false, `${role} must not execute guard_review_comment_update_fn`);
  }

  // Studio editor CANNOT edit Owner A's body, Guest's body, or identity columns
  await assert.rejects(
    asRole('authenticated', USER_A_EDITOR, (c) =>
      c.query(`update public.review_comments set body = 'Tampered' where id = $1`, [authorCmt.id])
    ),
    (err) => err.code === '42501'
  );
  await assert.rejects(
    asRole('authenticated', USER_A_EDITOR, (c) =>
      c.query(`update public.review_comments set body = 'Tampered guest' where id = $1`, [guestCmt.id])
    ),
    (err) => err.code === '42501'
  );
  for (const [col, val] of [
    ['short_code', 'c999'],
    ['author_type', 'guest'],
    ['author_user_id', USER_A_EDITOR],
    ['voice_note_url', `${WS_A}/${proj.id}/swapped.webm`]
  ]) {
    await assert.rejects(
      asRole('authenticated', USER_A_OWNER, (c) =>
        c.query(`update public.review_comments set ${col} = $1 where id = $2`, [val, authorCmt.id])
      ),
      (err) => err.code === '42501',
      `must block modifying ${col}`
    );
  }

  // Owner A CANNOT edit body of a locked comment
  await assert.rejects(
    asRole('authenticated', USER_A_OWNER, (c) =>
      c.query(`update public.review_comments set body = 'Edit locked' where id = $1`, [lockedCmt.id])
    ),
    (err) => err.code === '42501'
  );

  // Owner A CAN edit body of their own unlocked comment
  const edited = await asRole('authenticated', USER_A_OWNER, async (c) =>
    (
      await c.query(`update public.review_comments set body = 'Edited by author' where id = $1 returning body`, [authorCmt.id])
    ).rows[0]
  );
  assert.equal(edited.body, 'Edited by author');

  // Studio editor CAN toggle resolved / resolved_at / resolved_by on any workspace comment (even locked)
  const resolved = await asRole('authenticated', USER_A_EDITOR, async (c) =>
    (
      await c.query(
        `update public.review_comments set resolved = true, resolved_at = now(), resolved_by = $1 where id = $2 returning resolved, resolved_by`,
        [USER_A_EDITOR, lockedCmt.id]
      )
    ).rows[0]
  );
  assert.equal(resolved.resolved, true);
  assert.equal(resolved.resolved_by, USER_A_EDITOR);
});
