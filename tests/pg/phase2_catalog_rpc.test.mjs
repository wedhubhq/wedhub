// Runs migrations 034 + 047 (Phase 2 anti-scraping catalog RPCs & RLS) against throw-away local Postgres 17.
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
const mig047 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612270047'));
const mig051 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612300051'));
const PORT = 57000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-phase2-pg-'));

const WS_FREE = 'aaaa0000-0000-4000-8000-000000000001';
const WS_PAID = 'bbbb0000-0000-4000-8000-000000000002';
const WS_EXP = 'cccc0000-0000-4000-8000-000000000003';
const FREE_USER = '11111111-1111-4111-8111-111111111111';
const PAID_USER = '22222222-2222-4222-8222-222222222222';
const EXP_USER = '33333333-3333-4333-8333-333333333333';
const CURATOR = '44444444-4444-4444-8444-444444444444';

const T_WEST = '10000000-0000-4000-8000-000000000001';
const T_IND = '10000000-0000-4000-8000-000000000002';
const T_OLD = '10000000-0000-4000-8000-000000000003';
const T_SFX = '10000000-0000-4000-8000-000000000004';
const PL_1 = '20000000-0000-4000-8000-000000000001';

const FORBIDDEN_TRACK_KEYS = [
  'hidden_tags', 'notes', 'events', 'feels', 'genre', 'culture', 'video_types',
  'custom_filters', 'created_by', 'release_year_source', 'year_status',
  'spotify_year', 'spotify_album_type', 'musicbrainz_year', 'itunes_year',
  'gemini_suggested_year', 'gemini_source_url', 'gemini_reason'
];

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

  create table public.workspaces (
    id uuid primary key,
    name text not null,
    plan text not null default 'individual_free',
    plan_expires_at timestamptz,
    trial_ends_at timestamptz
  );
  create table public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    email text unique not null,
    role text not null,
    plan text not null default 'individual_free',
    plan_expires_at timestamptz,
    workspace_id uuid references public.workspaces(id) on delete set null
  );
  create table public.tracks (
    id uuid primary key,
    title text not null,
    artist text not null default '',
    source text default 'YouTube',
    duration text default '3:30',
    length_bucket text default '',
    url text default '',
    spotify_url text default '',
    soundcloud_url text default '',
    youtube_url text default '',
    language text[] default array[]::text[],
    genre text default '',
    culture text default '',
    pace text default '',
    vocal_type text default '',
    era text default '',
    events text[] default array[]::text[],
    feels text[] default array[]::text[],
    video_types text[] default array[]::text[],
    notes text default '',
    trending boolean default true,
    created_by uuid,
    created_at timestamptz not null default now(),
    catalog_style text default 'both',
    hidden_tags text[] default array[]::text[],
    content_type text default 'music',
    sfx_category text,
    custom_filters jsonb default '{}'::jsonb,
    release_year integer,
    release_year_source text,
    year_status text,
    spotify_year integer,
    spotify_album_type text,
    musicbrainz_year integer,
    itunes_year integer,
    gemini_suggested_year integer,
    gemini_source_url text,
    gemini_reason text
  );
  create table public.prebuilt_playlists (
    id uuid primary key,
    title text not null,
    tag text not null,
    thumbnail text,
    track_ids uuid[] default array[]::uuid[],
    created_at timestamptz not null default now(),
    catalog_style text default 'both'
  );
  create table public.liked_tracks (
    user_id uuid not null,
    track_id uuid not null,
    primary key (user_id, track_id)
  );
  create table public.filter_sections (
    id uuid primary key default gen_random_uuid(),
    key text not null,
    label text not null,
    content_type text not null,
    options text[] default array[]::text[]
  );
  create table public.app_config (
    id text primary key,
    site_config jsonb not null default '{}'::jsonb,
    taxonomies jsonb not null default '{}'::jsonb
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

  alter table public.tracks enable row level security;
  alter table public.prebuilt_playlists enable row level security;
  alter table public.filter_sections enable row level security;
  alter table public.app_config enable row level security;

  grant usage on schema public to anon, authenticated, service_role;
  grant select on table public.tracks, public.prebuilt_playlists, public.filter_sections, public.app_config to anon, authenticated;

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
  grant execute on function public.is_wedhub_admin(), public.is_wedhub_curator() to anon, authenticated, service_role;

  insert into public.workspaces (id, name, plan, plan_expires_at) values
    ('${WS_FREE}', 'Free WS', 'individual_free', null),
    ('${WS_PAID}', 'Paid WS', 'studio_paid', now() + interval '30 days'),
    ('${WS_EXP}', 'Expired WS', 'studio_paid', now() - interval '1 day');
  insert into auth.users (id, email) values
    ('${FREE_USER}', 'free@test.com'),
    ('${PAID_USER}', 'paid@test.com'),
    ('${EXP_USER}', 'exp@test.com'),
    ('${CURATOR}', 'curator@wedhub.test');
  insert into public.profiles (id, email, role, plan, plan_expires_at, workspace_id) values
    ('${FREE_USER}', 'free@test.com', 'individual_editor', 'individual_free', null, '${WS_FREE}'),
    ('${PAID_USER}', 'paid@test.com', 'studio_admin', 'studio_paid', now() + interval '30 days', '${WS_PAID}'),
    ('${EXP_USER}', 'exp@test.com', 'studio_admin', 'studio_paid', now() - interval '1 day', '${WS_EXP}'),
    ('${CURATOR}', 'curator@wedhub.test', 'wedhub_admin', 'studio_paid', null, '${WS_PAID}');

  insert into public.app_config (id, site_config, taxonomies) values
    ('global', '{"tagline":"curated wedding music","internalSecret":"do-not-expose"}'::jsonb, '{"events":[{"id":"Sangeet"}]}'::jsonb);
  insert into public.filter_sections (key, label, content_type, options) values
    ('event', 'Event', 'music', ARRAY['Sangeet','First Dance']);

  insert into public.tracks (
    id, title, artist, duration, language, genre, pace, vocal_type, events, feels, notes,
    catalog_style, hidden_tags, content_type, sfx_category, custom_filters, release_year,
    release_year_source, year_status, spotify_year, gemini_reason, youtube_url
  ) values
    ('${T_WEST}', 'Golden Hour', 'JVKE', '3:29', ARRAY['English'], 'Pop', 'Medium', 'With Lyrics', ARRAY['First Dance'], ARRAY['Romantic'], 'curator note', 'western', ARRAY['sunset, first look'], 'music', null, '{"custom_vocal_gender":"Male"}'::jsonb, 2025, 'spotify', 'verified', 2025, 'ai reason', 'https://youtu.be/w1'),
    ('${T_IND}', 'Kesariya', 'Arijit Singh', '4:28', ARRAY['Hindi'], 'Bollywood', 'Medium', 'With Lyrics', ARRAY['Sangeet'], ARRAY['Romantic'], 'secret note', 'south_asian', ARRAY['slow dance, secretkeyword'], 'music', null, '{"custom_vocal_gender":"Male"}'::jsonb, 2022, 'spotify', 'verified', 2022, 'ai reason 2', 'https://youtu.be/i1'),
    ('${T_OLD}', 'Classic Waltz', 'Vintage Strings', '2:45', ARRAY['English'], 'Classical / Sufi', 'Slow', 'Instrumental', ARRAY['Ceremony'], ARRAY['Dreamy / Ethereal'], 'old note', 'both', ARRAY['aisle'], 'music', null, '{"custom_vocal_gender":"Male"}'::jsonb, 1998, 'musicbrainz', 'verified', 1998, null, 'https://youtu.be/o1'),
    ('${T_SFX}', 'Firework Boom', 'FX Lab', '0:12', ARRAY[]::text[], '', '', '', ARRAY[]::text[], ARRAY[]::text[], 'sfx note', 'both', ARRAY['pyro'], 'sfx', 'Risers & Impacts', '{}'::jsonb, null, null, null, null, null, 'https://youtu.be/s1');

  insert into public.prebuilt_playlists (id, title, tag, thumbnail, track_ids, catalog_style) values
    ('${PL_1}', 'Sangeet Hits', 'SANGEET', '/assets/x.jpg', ARRAY['${T_IND}'::uuid], 'south_asian');
  insert into public.liked_tracks (user_id, track_id) values ('${PAID_USER}', '${T_WEST}');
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
  assert.ok(mig034 && mig047 && mig051, 'Migrations 034, 047, and 051 must exist');
  server = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'pw', port: PORT, persistent: false });
  await server.initialise();
  await server.start();
  await server.createDatabase('wedhub_phase2_test');
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'wedhub_phase2_test' });
  await pool.query(SETUP);
  await pool.query(fs.readFileSync(path.join(migrationDir, mig034), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig047), 'utf8'));
  await pool.query(fs.readFileSync(path.join(migrationDir, mig051), 'utf8'));
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('direct SELECT on tracks and prebuilt_playlists returns 0 rows for non-curators, full rows for curators', async () => {
  for (const uid of [FREE_USER, PAID_USER, EXP_USER]) {
    const tr = await asRole('authenticated', uid, (c) => c.query('select * from public.tracks'));
    assert.equal(tr.rows.length, 0, 'Non-curator must see 0 rows on direct tracks select');
    const pl = await asRole('authenticated', uid, (c) => c.query('select * from public.prebuilt_playlists'));
    assert.equal(pl.rows.length, 0, 'Non-curator must see 0 rows on direct prebuilt_playlists select');
  }
  const curTr = await asRole('authenticated', CURATOR, (c) => c.query('select * from public.tracks'));
  assert.equal(curTr.rows.length, 4);
  const curPl = await asRole('authenticated', CURATOR, (c) => c.query('select * from public.prebuilt_playlists'));
  assert.equal(curPl.rows.length, 1);
});

test('anon is blocked from filter_sections, app_config, and catalog RPCs; get_public_site_branding returns branding only', async () => {
  for (const q of [
    'select * from public.filter_sections',
    'select * from public.app_config',
    "select public.search_catalog_tracks('', 'music', 'both', '{}'::jsonb, false, 20, 0, '', 'seeded')",
    `select public.get_tracks_by_ids(ARRAY['${T_WEST}'::uuid])`,
    'select public.get_prebuilt_playlists_for_user()'
  ]) {
    await assert.rejects(() => asRole('anon', null, (c) => c.query(q)), (err) => err.code === '42501', q);
  }
  const brand = await asRole('anon', null, async (c) =>
    (await c.query('select public.get_public_site_branding() as r')).rows[0].r
  );
  assert.equal(brand.tagline, 'curated wedding music');
  assert.equal('internalSecret' in brand, false);
  assert.equal('taxonomies' in brand, false);
});

test('FREE_USER cannot bypass title/artist search, filters, column projection, or pagination caps', async () => {
  // Filter param is ignored server-side for Free
  const res = await asRole('authenticated', FREE_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('', 'music', 'both', '{\"event\":\"Sangeet\"}'::jsonb, false, 100, 9999, 'seed1', 'seeded') as r")).rows[0].r
  );
  assert.equal(res.ok, true);
  assert.equal(res.tier, 'free');
  assert.equal(res.limit, 25, 'limit must clamp to 25');
  assert.equal(res.offset, 500, 'offset must clamp to 500');
  assert.equal(res.total, 3, 'Free filter bypass attempt must return all 3 music tracks');

  // Cannot search hidden_tags as Free
  const secretSearch = await asRole('authenticated', FREE_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('secretkeyword', 'music', 'both', '{}'::jsonb, false, 20, 0, '', 'seeded') as r")).rows[0].r
  );
  assert.equal(secretSearch.tracks.length, 0);

  // Can search title/artist as Free, with strict column projection
  const titleSearch = await asRole('authenticated', FREE_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('Kesariya', 'music', 'both', '{}'::jsonb, false, 20, 0, '', 'seeded') as r")).rows[0].r
  );
  assert.equal(titleSearch.tracks.length, 1);
  assert.equal(titleSearch.tracks[0].title, 'Kesariya');
  assert.equal(titleSearch.tracks[0].vocals, 'Male');
  assert.equal(titleSearch.tracks[0].is_dance_event, true, 'Sangeet track must expose is_dance_event=true');
  for (const key of FORBIDDEN_TRACK_KEYS) {
    assert.equal(key in titleSearch.tracks[0], false, `must not leak ${key}`);
  }

  // Non-dance tracks & SFX must return is_dance_event=false
  const allForFree = await asRole('authenticated', FREE_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('', 'all', 'both', '{}'::jsonb, false, 20, 0, '', 'seeded') as r")).rows[0].r
  );
  const byId = new Map(allForFree.tracks.map((t) => [t.id, t]));
  assert.equal(byId.get(T_IND)?.is_dance_event, true);
  assert.equal(byId.get(T_WEST)?.is_dance_event, false);
  assert.equal(byId.get(T_OLD)?.is_dance_event, false);
  assert.equal(byId.get(T_SFX)?.is_dance_event, false);
});

test('EXPIRED_PAID_USER is enforced as free tier server-side', async () => {
  const res = await asRole('authenticated', EXP_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('secretkeyword', 'music', 'both', '{}'::jsonb, false, 20, 0, '', 'seeded') as r")).rows[0].r
  );
  assert.equal(res.tier, 'free');
  assert.equal(res.tracks.length, 0);
});

test('PAID_USER gets server-side filters, exact comma-tag matching, likedOnly, and still zero forbidden columns', async () => {
  // Exact tag matching: "slow dance" matches T_IND; "dance" must NOT match "slow dance"
  const slowDance = await asRole('authenticated', PAID_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('slow dance', 'music', 'both', '{}'::jsonb, false, 20, 0, '', 'seeded') as r")).rows[0].r
  );
  assert.deepEqual(slowDance.tracks.map((t) => t.id), [T_IND]);
  const danceOnly = await asRole('authenticated', PAID_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('dance', 'music', 'both', '{}'::jsonb, false, 20, 0, '', 'seeded') as r")).rows[0].r
  );
  assert.equal(danceOnly.tracks.some((t) => t.id === T_IND), false);

  // Filter by event + language + releaseYear bucket + lengthBucket + likedOnly
  const byEvent = await asRole('authenticated', PAID_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('', 'music', 'both', '{\"event\":\"Sangeet\",\"language\":[\"Hindi\"]}'::jsonb, false, 20, 0, '', 'seeded') as r")).rows[0].r
  );
  assert.deepEqual(byEvent.tracks.map((t) => t.id), [T_IND]);
  for (const key of FORBIDDEN_TRACK_KEYS) {
    assert.equal(key in byEvent.tracks[0], false, `must not leak ${key}`);
  }

  const byLiked = await asRole('authenticated', PAID_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('', 'music', 'both', '{}'::jsonb, true, 20, 0, '', 'seeded') as r")).rows[0].r
  );
  assert.deepEqual(byLiked.tracks.map((t) => t.id), [T_WEST]);

  // Instrumental track must NOT leak custom_vocal_gender
  const byOld = await asRole('authenticated', PAID_USER, async (c) =>
    (await c.query("select public.search_catalog_tracks('', 'music', 'both', '{\"releaseYear\":\"pre_2010\",\"lengthBucket\":\"Under 3:00\"}'::jsonb, false, 20, 0, '', 'seeded') as r")).rows[0].r
  );
  assert.deepEqual(byOld.tracks.map((t) => t.id), [T_OLD]);
  assert.equal(byOld.tracks[0].vocals, null);
});

test('get_tracks_by_ids enforces 50-ID cap and minimal projection; get_prebuilt_playlists_for_user gates track_ids for Free', async () => {
  const tooMany = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  const rej = await asRole('authenticated', PAID_USER, async (c) =>
    (await c.query('select public.get_tracks_by_ids($1::uuid[]) as r', [tooMany])).rows[0].r
  );
  assert.equal(rej.ok, false);

  const ok = await asRole('authenticated', FREE_USER, async (c) =>
    (await c.query('select public.get_tracks_by_ids($1::uuid[]) as r', [[T_WEST]])).rows[0].r
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.tracks.length, 1);
  for (const key of FORBIDDEN_TRACK_KEYS) {
    assert.equal(key in ok.tracks[0], false);
  }

  const freePl = await asRole('authenticated', FREE_USER, async (c) =>
    (await c.query('select public.get_prebuilt_playlists_for_user() as r')).rows[0].r
  );
  assert.equal(freePl.playlists[0].locked, true);
  assert.equal(freePl.playlists[0].track_count, 1);
  assert.deepEqual(freePl.playlists[0].track_ids, []);

  const paidPl = await asRole('authenticated', PAID_USER, async (c) =>
    (await c.query('select public.get_prebuilt_playlists_for_user() as r')).rows[0].r
  );
  assert.equal(paidPl.playlists[0].locked, false);
  assert.deepEqual(paidPl.playlists[0].track_ids, [T_IND]);
});

test('search_catalog_tracks enforces 30/min burst limit for non-curators while exempting curators', async () => {
  // PAID_USER already ran 5 calls earlier in the suite; run until blocked
  let blocked = null;
  for (let i = 0; i < 35; i++) {
    const r = await asRole('authenticated', PAID_USER, async (c) =>
      (await c.query("select public.search_catalog_tracks('', 'music', 'both', '{}'::jsonb, false, 10, 0, '', 'seeded') as r")).rows[0].r
    );
    if (r.rate_limited) {
      blocked = r;
      break;
    }
  }
  assert.ok(blocked, 'non-curator must hit 30/min rate limit');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.rate_limited, true);

  // Curator is exempt even after 35 calls
  let curBlocked = false;
  for (let i = 0; i < 35; i++) {
    const r = await asRole('authenticated', CURATOR, async (c) =>
      (await c.query("select public.search_catalog_tracks('', 'music', 'both', '{}'::jsonb, false, 10, 0, '', 'seeded') as r")).rows[0].r
    );
    if (r.rate_limited) curBlocked = true;
  }
  assert.equal(curBlocked, false, 'curator must be exempt from rate limit');
});
