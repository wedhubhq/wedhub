// Runs migrations 036 + 038 + 039 + 041 + 051 against a throw-away local Postgres 17.
// Covers:
//   * Draft-XXvY columns, backfill, unique(project_id, draft_number, version_number), approved_for_client_at index
//   * review_comments.end_time_seconds range check + author/studio_admin UPDATE & DELETE RLS (studio_editor still blocked on others)
//   * review_projects feedback controls (comments_enabled, feedback_closed_at) + get_workspace_review_projects()
//   * review_collaborators normalized email, strict single-project RLS isolation, storage scope, zero access to other projects/clients/couples/billing
//   * verify_couple_gallery_pin (prefers couple_portals PIN, falls back to first review_project custom PIN, enforces lockouts)
//   * Idempotency (running 051 twice succeeds cleanly)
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
const mig038 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612220038'));
const mig039 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612230039'));
const mig041 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612260041'));
const mig051 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612290051'));
const PORT = 55000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-review-pass2-pg-'));

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const USER_A_OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const USER_A_ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USER_A_EDITOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const USER_COLLAB = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const USER_COLLAB_UNCONFIRMED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';
const USER_OUTSIDER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3';
const USER_B_OWNER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const CLIENT_A = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const CLIENT_B = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const COUPLE_PORTAL = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const COUPLE_REVIEW_ONLY = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';

let server;
let pool;
let projA1;
let projA2;
let verA1D1V1;
let verA1D1V2;
let verA1D2V1;
let verA2D1V1;
let ownerCommentId;
let editorCommentId;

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
  alter table public.clients enable row level security;
  create policy clients_ws_select on public.clients for select to authenticated
    using (workspace_id = (select workspace_id from public.profiles where id = auth.uid()));

  create table public.couples (
    id uuid primary key,
    client_id uuid not null references public.clients(id) on delete cascade,
    workspace_id uuid not null references public.workspaces(id) on delete cascade,
    names text not null
  );
  alter table public.couples enable row level security;
  create policy couples_ws_select on public.couples for select to authenticated
    using (workspace_id = (select workspace_id from public.profiles where id = auth.uid()));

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
  alter table public.couple_portals enable row level security;

  create table public.billing_events (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    workspace_id uuid references public.workspaces(id) on delete set null,
    amount_inr numeric(12,2)
  );
  alter table public.billing_events enable row level security;
  create policy billing_events_own_select on public.billing_events for select to authenticated
    using (user_id = auth.uid());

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
  grant select on public.workspaces, public.profiles, public.clients, public.couples, public.couple_portals, public.billing_events to authenticated;

  insert into auth.users (id, email, email_confirmed_at) values
    ('${USER_A_OWNER}', 'owner-a@test.local', now()),
    ('${USER_A_ADMIN}', 'admin-a@test.local', now()),
    ('${USER_A_EDITOR}', 'editor-a@test.local', now()),
    ('${USER_COLLAB}', 'freelancer@ext.local', now()),
    ('${USER_COLLAB_UNCONFIRMED}', 'unconfirmed@ext.local', null),
    ('${USER_OUTSIDER}', 'outsider@ext.local', now()),
    ('${USER_B_OWNER}', 'owner-b@test.local', now());

  insert into public.workspaces (id, name, owner_id) values
    ('${WS_A}', 'Studio A', '${USER_A_OWNER}'),
    ('${WS_B}', 'Studio B', '${USER_B_OWNER}');

  insert into public.profiles (id, email, role, workspace_id) values
    ('${USER_A_OWNER}', 'owner-a@test.local', 'studio_admin', '${WS_A}'),
    ('${USER_A_ADMIN}', 'admin-a@test.local', 'studio_admin', '${WS_A}'),
    ('${USER_A_EDITOR}', 'editor-a@test.local', 'studio_editor', '${WS_A}'),
    ('${USER_B_OWNER}', 'owner-b@test.local', 'studio_admin', '${WS_B}');

  insert into public.clients (id, workspace_id, name) values
    ('${CLIENT_A}', '${WS_A}', 'Ishan Wadke'),
    ('${CLIENT_B}', '${WS_B}', 'Other Studio');

  insert into public.couples (id, client_id, workspace_id, names) values
    ('${COUPLE_PORTAL}', '${CLIENT_A}', '${WS_A}', 'Arjun & Ananya'),
    ('${COUPLE_REVIEW_ONLY}', '${CLIENT_A}', '${WS_A}', 'Rhea & Kabir');

  insert into public.couple_portals (id, workspace_id, client_id, couple_id, slug, pin, pin_salt, pin_hash) values (
    'ffffffff-ffff-4fff-8fff-fffffffffff1',
    '${WS_A}',
    '${CLIENT_A}',
    '${COUPLE_PORTAL}',
    'arjun-ananya-portal',
    '7788',
    'salt123',
    encode(sha256(convert_to('salt123:7788', 'UTF8')), 'hex')
  );

  insert into public.billing_events (user_id, workspace_id, amount_inr) values
    ('${USER_A_OWNER}', '${WS_A}', 4999.00);
`;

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
  assert.ok(mig036 && mig038 && mig039 && mig041 && mig051, 'Migrations 036, 038, 039, 041, and 051 must exist');
  server = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'pw', port: PORT, persistent: false });
  await server.initialise();
  await server.start();
  await server.createDatabase('wedhub_review_pass2_test');
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'wedhub_review_pass2_test', max: 20 });
  await pool.query(SETUP);
  await pool.query(fs.readFileSync(path.join(migrationDir, mig036), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig038), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig039), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig041), 'utf8'));

  // Insert pre-existing deliverable + version before 051 to test backfill cleanly
  projA1 = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, couple_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, $4, 'Arjun & Ananya — Highlight Film', 'ishan-wadke/arjun-ananya/2026/highlightfilm', 'custom', '4455')
       returning id`,
      [WS_A, CLIENT_A, COUPLE_PORTAL, USER_A_OWNER]
    )
  ).rows[0].id;
  projA2 = (
    await pool.query(
      `insert into public.review_projects (workspace_id, client_id, couple_id, owner_id, title, slug, pin_mode, pin)
       values ($1, $2, $3, $4, 'Rhea & Kabir — Teaser', 'ishan-wadke/rhea-kabir/2026/teaser', 'custom', '9911')
       returning id`,
      [WS_A, CLIENT_A, COUPLE_REVIEW_ONLY, USER_A_OWNER]
    )
  ).rows[0].id;
  verA1D1V1 = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 1, 'v1', 'stream_link', 'vimeo', 'https://vimeo.com/100001')
       returning id`,
      [projA1, WS_A]
    )
  ).rows[0].id;

  // Apply 051 twice to verify idempotency!
  const sql051 = fs.readFileSync(path.join(migrationDir, mig051), 'utf8');
  await pool.query(sql051);
  await pool.query(sql051);
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('051 backfills Draft-XXvY, allows Draft 02 v1 alongside Draft 01 v1, and indexes approved cuts', async () => {
  const legacyVer = (
    await pool.query(`select draft_number, version_number, approved_for_client_at from public.review_versions where id = $1`, [verA1D1V1])
  ).rows[0];
  assert.equal(legacyVer.draft_number, 1);
  assert.equal(legacyVer.version_number, 1);
  assert.equal(legacyVer.approved_for_client_at, null);

  verA1D1V2 = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, draft_number, version_number, version_label, source_type, source_provider, source_url, approved_for_client_at)
       values ($1, $2, 1, 2, 'Draft-01v2', 'stream_link', 'vimeo', 'https://vimeo.com/100002', now() - interval '2 days')
       returning id`,
      [projA1, WS_A]
    )
  ).rows[0].id;

  verA1D2V1 = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, draft_number, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 2, 1, 'Draft-02v1', 'stream_link', 'vimeo', 'https://vimeo.com/100003')
       returning id`,
      [projA1, WS_A]
    )
  ).rows[0].id;

  verA2D1V1 = (
    await pool.query(
      `insert into public.review_versions (project_id, workspace_id, draft_number, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 1, 1, 'Draft-01v1', 'stream_link', 'dropbox', 'https://www.dropbox.com/scl/fi/x/y.mp4?raw=1')
       returning id`,
      [projA2, WS_A]
    )
  ).rows[0].id;

  // Duplicate (project_id, draft_number, version_number) must fail
  await assert.rejects(
    pool.query(
      `insert into public.review_versions (project_id, workspace_id, draft_number, version_number, version_label, source_type, source_provider, source_url)
       values ($1, $2, 2, 1, 'Draft-02v1-dup', 'stream_link', 'vimeo', 'https://vimeo.com/100004')`,
      [projA1, WS_A]
    ),
    (err) => err.code === '23505'
  );

  // Approved-only query returns only verA1D1V2
  const approved = (
    await pool.query(
      `select id, draft_number, version_number from public.review_versions where project_id = $1 and approved_for_client_at is not null`,
      [projA1]
    )
  ).rows;
  assert.equal(approved.length, 1);
  assert.equal(approved[0].id, verA1D1V2);

  // get_workspace_review_projects() returns comments_enabled + feedback_closed_at
  const rpcRows = await asRole('authenticated', USER_A_OWNER, async (c) =>
    (await c.query(`select id, comments_enabled, feedback_closed_at from public.get_workspace_review_projects()`)).rows
  );
  const p1 = rpcRows.find((r) => r.id === projA1);
  assert.equal(p1.comments_enabled, true);
  assert.equal(p1.feedback_closed_at, null);
});

test('051 review_comments.end_time_seconds constraint + author/admin UPDATE & DELETE RLS', async () => {
  ownerCommentId = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, author_type, timecode_seconds, end_time_seconds, body)
       values ($1, $2, $3, $4, 'Owner', 'studio_admin', 'team', 12.0, 20, 'Trim intro')
       returning id`,
      [verA1D1V2, projA1, WS_A, USER_A_OWNER]
    )
  ).rows[0].id;

  editorCommentId = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, author_type, timecode_seconds, body)
       values ($1, $2, $3, $4, 'Editor', 'studio_editor', 'team', 30.0, 'Grade note')
       returning id`,
      [verA1D1V2, projA1, WS_A, USER_A_EDITOR]
    )
  ).rows[0].id;

  // Reject end_time_seconds < timecode_seconds
  await assert.rejects(
    pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, timecode_seconds, end_time_seconds, body)
       values ($1, $2, $3, $4, 'Owner', 25.0, 20, 'Invalid range')`,
      [verA1D1V2, projA1, WS_A, USER_A_OWNER]
    ),
    (err) => err.code === '23514'
  );

  // Reject end_time_seconds on a General comment (null timecode_seconds)
  await assert.rejects(
    pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, timecode_seconds, end_time_seconds, body)
       values ($1, $2, $3, $4, 'Owner', null, 10, 'Invalid general range')`,
      [verA1D1V2, projA1, WS_A, USER_A_OWNER]
    ),
    (err) => err.code === '23514'
  );

  // studio_editor CANNOT edit Owner's comment body
  await assert.rejects(
    asRole('authenticated', USER_A_EDITOR, (c) =>
      c.query(`update public.review_comments set body = 'Tampered' where id = $1`, [ownerCommentId])
    ),
    (err) => err.code === '42501'
  );

  // studio_editor CAN edit their own comment body
  const edSelf = await asRole('authenticated', USER_A_EDITOR, async (c) =>
    (await c.query(`update public.review_comments set body = 'Grade note v2' where id = $1 returning body`, [editorCommentId])).rows[0]
  );
  assert.equal(edSelf.body, 'Grade note v2');

  // studio_admin (workspace peer admin) CAN edit Editor's unlocked comment text
  const adminEdit = await asRole('authenticated', USER_A_ADMIN, async (c) =>
    (await c.query(`update public.review_comments set body = 'Admin updated' where id = $1 returning body`, [editorCommentId])).rows[0]
  );
  assert.equal(adminEdit.body, 'Admin updated');

  // studio_admin CAN delete a comment on their workspace project; anon has zero access
  const tempId = (
    await pool.query(
      `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_type, body)
       values ($1, $2, $3, $4, 'Editor', 'team', 'To delete') returning id`,
      [verA1D1V2, projA1, WS_A, USER_A_EDITOR]
    )
  ).rows[0].id;
  await asRole('authenticated', USER_A_ADMIN, async (c) => {
    const del = await c.query(`delete from public.review_comments where id = $1`, [tempId]);
    assert.equal(del.rowCount, 1);
  });

  await assert.rejects(
    asRole('anon', null, (c) => c.query(`select * from public.review_comments`)),
    (err) => err.code === '42501'
  );
});

test('051 review_collaborators strict single-project email-locked RLS isolation', async () => {
  // Studio admin invites freelancer with mixed-case/padded email -> normalized automatically
  await asRole('authenticated', USER_A_OWNER, async (c) => {
    const ins = (
      await c.query(
        `insert into public.review_collaborators (project_id, email, role)
         values ($1, '  Freelancer@EXT.local  ', 'freelancer')
         returning email, role`,
        [projA1]
      )
    ).rows[0];
    assert.equal(ins.email, 'freelancer@ext.local');
    assert.equal(ins.role, 'freelancer');
  });

  // Duplicate case-insensitive email on same project rejected
  await assert.rejects(
    asRole('authenticated', USER_A_OWNER, (c) =>
      c.query(
        `insert into public.review_collaborators (project_id, email, role)
         values ($1, 'FREELANCER@ext.local', 'senior_reviewer')`,
        [projA1]
      )
    ),
    (err) => err.code === '23505'
  );

  // Unconfirmed email invited -> MUST get zero access
  await asRole('authenticated', USER_A_OWNER, async (c) => {
    await c.query(
      `insert into public.review_collaborators (project_id, email, role)
       values ($1, 'unconfirmed@ext.local', 'freelancer')`,
      [projA1]
    );
  });

  // Invited confirmed freelancer:
  await asRole('authenticated', USER_COLLAB, async (c) => {
    // 1. Sees ONLY projA1 via safe RPC (no pin/billing/workspace_id exposed)
    const collabProjects = (await c.query(`select * from public.get_my_collaborator_review_projects()`)).rows;
    assert.equal(collabProjects.length, 1);
    assert.equal(collabProjects[0].id, projA1);
    assert.equal(collabProjects[0].collaborator_role, 'freelancer');
    assert.equal('pin' in collabProjects[0], false);

    // 2. Direct SELECT on review_projects returns 0 rows (raw PINs never leaked)
    assert.equal((await c.query(`select id from public.review_projects`)).rows.length, 0);

    // 3. Zero access to studio clients, couples, couple_portals, billing_events, or projA2
    assert.equal((await c.query(`select id from public.clients`)).rows.length, 0);
    assert.equal((await c.query(`select id from public.couples`)).rows.length, 0);
    assert.equal((await c.query(`select id from public.couple_portals`)).rows.length, 0);
    assert.equal((await c.query(`select id from public.billing_events`)).rows.length, 0);

    // 4. Sees ONLY versions/comments for projA1 (zero rows for projA2)
    const versions = (await c.query(`select id, project_id from public.review_versions`)).rows;
    assert.ok(versions.length >= 3);
    assert.ok(versions.every((v) => v.project_id === projA1));

    const comments = (await c.query(`select id, project_id from public.review_comments`)).rows;
    assert.ok(comments.length >= 2);
    assert.ok(comments.every((cm) => cm.project_id === projA1));

    // 5. Can post, edit, and delete OWN comment on projA1
    const own = (
      await c.query(
        `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_role, author_type, timecode_seconds, body)
         values ($1, $2, $3, $4, 'Freelancer', 'studio_editor', 'team', 5.0, 'Audio dip here')
         returning id, short_code`,
        [verA1D2V1, projA1, WS_A, USER_COLLAB]
      )
    ).rows[0];
    assert.ok(own.short_code);

    const edited = (
      await c.query(`update public.review_comments set body = 'Audio dip fixed' where id = $1 returning body`, [own.id])
    ).rows[0];
    assert.equal(edited.body, 'Audio dip fixed');

    // Cannot edit or delete Owner's comment
    const ownerUpd = await c.query(`update public.review_comments set body = 'Hack' where id = $1`, [ownerCommentId]);
    assert.equal(ownerUpd.rowCount, 0);
    const ownerDel = await c.query(`delete from public.review_comments where id = $1`, [ownerCommentId]);
    assert.equal(ownerDel.rowCount, 0);

    // Cannot insert comment on projA2 (use SAVEPOINT so transaction stays healthy)
    await c.query('savepoint sp_proj_a2');
    await assert.rejects(
      c.query(
        `insert into public.review_comments (version_id, project_id, workspace_id, author_user_id, author_name, author_type, body)
         values ($1, $2, $3, $4, 'Freelancer', 'team', 'Sneak on projA2')`,
        [verA2D1V1, projA2, WS_A, USER_COLLAB]
      ),
      (err) => err.code === '42501'
    );
    await c.query('rollback to savepoint sp_proj_a2');
    await c.query('release savepoint sp_proj_a2');

    // Storage: can write to projA1 folder, blocked from projA2 folder
    await c.query(`insert into storage.objects (bucket_id, name) values ('review-voice-notes', $1)`, [`${WS_A}/${projA1}/collab.webm`]);
    await c.query('savepoint sp_storage_a2');
    await assert.rejects(
      c.query(`insert into storage.objects (bucket_id, name) values ('review-voice-notes', $1)`, [`${WS_A}/${projA2}/steal.webm`]),
      (err) => err.code === '42501'
    );
    await c.query('rollback to savepoint sp_storage_a2');
    await c.query('release savepoint sp_storage_a2');

    // Can delete own comment on projA1
    assert.equal((await c.query(`delete from public.review_comments where id = $1`, [own.id])).rowCount, 1);
  });

  // Unconfirmed collaborator email & outsider get 0 rows everywhere
  for (const uid of [USER_COLLAB_UNCONFIRMED, USER_OUTSIDER]) {
    await asRole('authenticated', uid, async (c) => {
      assert.equal((await c.query(`select * from public.get_my_collaborator_review_projects()`)).rows.length, 0);
      assert.equal((await c.query(`select id from public.review_versions`)).rows.length, 0);
      assert.equal((await c.query(`select id from public.review_comments`)).rows.length, 0);
    });
  }

  // Other studio owner (WS_B) cannot manage WS_A collaborators
  await assert.rejects(
    asRole('authenticated', USER_B_OWNER, (c) =>
      c.query(`insert into public.review_collaborators (project_id, email, role) values ($1, 'bad@ext.local', 'freelancer')`, [projA1])
    ),
    (err) => err.code === '42501'
  );

  // anon has zero privilege on review_collaborators or helper RPCs
  await assert.rejects(
    asRole('anon', null, (c) => c.query(`select * from public.review_collaborators`)),
    (err) => err.code === '42501'
  );
  assert.equal(
    (await pool.query(`select has_function_privilege('anon', 'public.verify_couple_gallery_pin(uuid,text,text)', 'execute') as ok`)).rows[0].ok,
    false
  );
  assert.equal(
    (await pool.query(`select has_function_privilege('authenticated', 'public.verify_couple_gallery_pin(uuid,text,text)', 'execute') as ok`)).rows[0].ok,
    false
  );
});

test('051 verify_couple_gallery_pin prefers couple_portals PIN, falls back to first review deliverable, enforces lockouts', async () => {
  // Couple with couple_portals row MUST accept portal PIN '7788' and reject deliverable custom PIN '4455'
  const okPortal = (
    await pool.query(`select public.verify_couple_gallery_pin($1, '7788', 'vis-1') as r`, [COUPLE_PORTAL])
  ).rows[0].r;
  assert.equal(okPortal.ok, true);
  assert.equal(okPortal.pin_source, 'couple_portal');

  const wrongPortal = (
    await pool.query(`select public.verify_couple_gallery_pin($1, '4455', 'vis-2') as r`, [COUPLE_PORTAL])
  ).rows[0].r;
  assert.equal(wrongPortal.ok, false);

  // Couple WITHOUT couple_portals falls back to first review_project custom PIN '9911'
  const okReview = (
    await pool.query(`select public.verify_couple_gallery_pin($1, '9911', 'vis-3') as r`, [COUPLE_REVIEW_ONLY])
  ).rows[0].r;
  assert.equal(okReview.ok, true);
  assert.equal(okReview.pin_source, 'review_project');

  // Lockout after 5 wrong tries for same visitor
  let last;
  for (let i = 0; i < 5; i++) {
    last = (await pool.query(`select public.verify_couple_gallery_pin($1, '0000', 'brute-vis') as r`, [COUPLE_REVIEW_ONLY])).rows[0].r;
  }
  assert.equal(last.ok, false);
  assert.equal(last.locked, true);
  assert.equal(last.scope, 'visitor');
});
