// Runs the REAL migration 034 against a throw-away local Postgres (never touches production).
//   cd tests/pg && npm install && npm test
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
const migrationFile = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612170034'));
const mig045 = fs.readdirSync(migrationDir).find((f) => f.startsWith('202612270045'));
const PORT = 54000 + Math.floor(Math.random() * 900);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wedhub-pg-'));

let server;
let pool;

const SETUP = `
  do $$ begin
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
  exception when duplicate_object then null; end $$;
  create table public.couple_portals (
    id uuid primary key default gen_random_uuid(),
    slug text unique not null,
    pin_salt text not null default '',
    pin_hash text not null default ''
  );
  create table public.couple_portal_attempts (
    id uuid primary key default gen_random_uuid(),
    portal_slug text not null,
    ip_hash text not null,
    failed_count integer not null default 0,
    locked_until timestamptz,
    updated_at timestamptz not null default now(),
    unique (portal_slug, ip_hash)
  );
  -- stand-ins for the old functions that production has
  create function public.fetch_couple_portal_catalog(p_slug text, p_pin text) returns jsonb language sql as $$ select '{}'::jsonb $$;
  grant execute on function public.fetch_couple_portal_catalog(text, text) to anon, authenticated;
  create function public.unlock_couple_portal(p_slug text, p_pin text) returns jsonb language sql as $$ select '{}'::jsonb $$;
  create function public.couple_portal_mutate(a text, b text, c text, d jsonb) returns jsonb language sql as $$ select '{}'::jsonb $$;
  create function public.get_couple_portal_header(a text) returns jsonb language sql as $$ select '{}'::jsonb $$;
`;

async function addPortal(slug, pin) {
  const salt = 'salt' + slug;
  await pool.query(
    `insert into public.couple_portals (slug, pin_salt, pin_hash)
     values ($1, $2, encode(sha256(convert_to($2 || ':' || $3, 'utf8')), 'hex'))`,
    [slug, salt, pin]
  );
}
const verify = async (slug, pin, visitor) =>
  (await pool.query('select public.verify_couple_portal_pin($1,$2,$3) as r', [slug, pin, visitor])).rows[0].r;

before(async () => {
  server = new EmbeddedPostgres({ databaseDir: dataDir, user: 'postgres', password: 'pw', port: PORT, persistent: false });
  await server.initialise();
  await server.start();
  await server.createDatabase('wedhub_test');
  pool = new pg.Pool({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'pw', database: 'wedhub_test', max: 40 });
  await pool.query(SETUP);
  await pool.query(fs.readFileSync(path.join(migrationDir, migrationFile), 'utf8'));
});

after(async () => {
  await pool?.end();
  await server?.stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('correct PIN works, wrong PIN is refused, unknown portal is reported', async () => {
  await addPortal('basic', '4821');
  assert.equal((await verify('basic', '4821', 'A')).ok, true);
  const bad = await verify('basic', '1111', 'A');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'Incorrect PIN.');
  assert.equal((await verify('nope', '1234', 'A')).error, 'Portal not found');
  assert.equal((await verify('basic', '', 'A')).ok, false, 'empty PIN must never pass');
});

test('a stranger who fails 5 times is paused, but the couple (other visitor) can still get in', async () => {
  await addPortal('lockout', '7310');
  let last;
  for (let i = 0; i < 5; i++) last = await verify('lockout', '0000', 'stranger');
  assert.equal(last.locked, true);
  assert.equal(last.scope, 'visitor');
  // even the right PIN is refused for the paused stranger
  assert.equal((await verify('lockout', '7310', 'stranger')).locked, true);
  // the couple, from their own device, is NOT locked out
  assert.equal((await verify('lockout', '7310', 'couple-device')).ok, true);
});

test('parallel guesses cannot beat the per-visitor limit (60 at once -> only 5 are ever counted)', async () => {
  await addPortal('race1', '5555');
  const results = await Promise.all(Array.from({ length: 60 }, () => verify('race1', '0001', 'attacker')));
  const answeredIncorrect = results.filter((r) => !r.locked && r.error === 'Incorrect PIN.').length;
  const locked = results.filter((r) => r.locked).length;
  assert.equal(answeredIncorrect, 4, 'exactly 4 plain wrong answers, the 5th triggers the pause');
  assert.equal(locked, 56);
  const row = (await pool.query(
    "select failed_count from public.couple_portal_attempts where portal_slug='race1' and ip_hash='v:attacker'")).rows[0];
  assert.equal(row.failed_count, 5);
});

test('guesses spread over many visitors are capped per portal (60 visitors at once -> 30 tries, then the portal pauses)', async () => {
  await addPortal('race2', '9090');
  const results = await Promise.all(
    Array.from({ length: 60 }, (_, i) => verify('race2', String(1000 + i), `v${i}`)));
  const tried = results.filter((r) => r.error === 'Incorrect PIN.').length;
  const paused = results.filter((r) => r.locked && r.scope === 'portal').length;
  assert.equal(tried, 30, 'exactly 30 guesses get answered, then the portal pauses');
  assert.equal(paused, 30);
  // while paused, even the right PIN waits (otherwise the pause would be pointless)
  const right = await verify('race2', '9090', 'new-visitor');
  assert.equal(right.locked, true);
  assert.equal(right.scope, 'portal');
});

test('pauses end by themselves: counters restart after the window', async () => {
  await addPortal('expiry', '2468');
  for (let i = 0; i < 5; i++) await verify('expiry', '0000', 'x');
  assert.equal((await verify('expiry', '2468', 'x')).locked, true);
  await pool.query(
    `update public.couple_portal_attempts
        set locked_until = now() - interval '1 minute', window_started_at = now() - interval '20 minutes'
      where portal_slug = 'expiry'`);
  assert.equal((await verify('expiry', '2468', 'x')).ok, true, 'visitor works again after the pause');
  // a fresh wrong guess starts from 1, not from the old 5
  await pool.query("update public.couple_portal_attempts set locked_until=null where portal_slug='expiry'");
  const r = await verify('expiry', '0000', 'y');
  assert.equal(r.attempts_left, 4);
});

test('old PIN doors are closed', async () => {
  const can = async (role, sig) =>
    (await pool.query('select has_function_privilege($1, $2, $3) as ok', [role, sig, 'execute'])).rows[0].ok;
  const gone = async (name) =>
    (await pool.query('select count(*)::int as n from pg_proc where proname = $1', [name])).rows[0].n === 0;

  assert.equal(await can('anon', 'public.fetch_couple_portal_catalog(text,text)'), false);
  assert.equal(await can('authenticated', 'public.fetch_couple_portal_catalog(text,text)'), false);
  assert.ok(await gone('unlock_couple_portal'));
  assert.ok(await gone('couple_portal_mutate'));
  assert.ok(await gone('get_couple_portal_header'));
  for (const sig of ['public.verify_couple_portal_pin(text,text,text)', 'public.api_rate_limit_hit(text,integer,integer)']) {
    assert.equal(await can('anon', sig), false, sig);
    assert.equal(await can('authenticated', sig), false, sig);
    assert.equal(await can('service_role', sig), true, sig);
  }
});

test('API rate-limit counter is exact under parallel calls', async () => {
  const hit = async (key, limit, secs) =>
    (await pool.query('select public.api_rate_limit_hit($1,$2,$3) as r', [key, limit, secs])).rows[0].r;
  const results = await Promise.all(Array.from({ length: 40 }, () => hit('enrich:user1', 10, 600)));
  assert.equal(results.filter((r) => r.allowed).length, 10);
  assert.equal(results.filter((r) => !r.allowed).length, 30);
  assert.ok(results.find((r) => !r.allowed).retry_after_seconds > 0);
  // different person is unaffected
  assert.equal((await hit('enrich:user2', 10, 600)).allowed, true);
  // window restarts
  await pool.query("update public.api_rate_limits set window_started_at = now() - interval '11 minutes' where key='enrich:user1'");
  assert.equal((await hit('enrich:user1', 10, 600)).allowed, true);
});

// ---------------------------------------------------------------------------------------------
// The real Edge Function file, run in Node with a stand-in database client wired to the local test DB.
// ---------------------------------------------------------------------------------------------
async function loadEdgeHandler() {
  const src = fs
    .readFileSync(path.join(here, '../../supabase/functions/couple-portal/index.ts'), 'utf8')
    .replace(/^import \{ createClient \} from .*$/m, 'const createClient = globalThis.__fakeCreateClient;');
  const tmp = path.join(dataDir, 'couple-portal-under-test.ts');
  fs.writeFileSync(tmp, src);
  globalThis.Deno = {
    env: { get: (k) => ({ SUPABASE_URL: 'http://local.test', SUPABASE_SERVICE_ROLE_KEY: 'x' })[k] },
    serve: (h) => { globalThis.__edgeHandler = h; }
  };
  globalThis.__fakeCreateClient = () => ({
    rpc: async (fn, args) => {
      try {
        const keys = Object.keys(args);
        const q = `select public.${fn}(${keys.map((_, i) => `$${i + 1}`).join(',')}) as r`;
        return { data: (await pool.query(q, keys.map((k) => args[k]))).rows[0].r, error: null };
      } catch (e) { return { data: null, error: { message: e.message } }; }
    },
    from: (table) => {
      const f = { eq: [], in: [], neq: [], or: null };
      let upd = null;
      let ord = [];
      let selectCols = '*';
      let wantCount = false;
      let rangeBounds = null;
      const run = async () => {
        const where = []; const vals = [];
        for (const [c, v] of f.eq) { vals.push(v); where.push(`${c} = $${vals.length}`); }
        for (const [c, v] of f.neq) { vals.push(v); where.push(`${c} <> $${vals.length}`); }
        for (const [c, v] of f.in) { vals.push(v); where.push(`${c} = any($${vals.length})`); }
        if (f.or) {
          const clauses = f.or.split(',').map((part) => {
            const m = part.match(/^([a-z_]+)\.ilike\.%(.*)%$/i);
            if (!m) return null;
            vals.push(`%${m[2]}%`);
            return `${m[1]} ilike $${vals.length}`;
          }).filter(Boolean);
          if (clauses.length) where.push(`(${clauses.join(' or ')})`);
        }
        const w = where.length ? ' where ' + where.join(' and ') : '';
        if (upd) {
          const sets = Object.keys(upd).map((k, i) => `${k} = $${vals.length + i + 1}`).join(',');
          await pool.query(`update public.${table} set ${sets}${w}`, [...vals, ...Object.values(upd).map((v) => (typeof v === 'object' ? JSON.stringify(v) : v))]);
          return { data: null, error: null };
        }
        const o = ord.length ? ' order by ' + ord.join(',') : '';
        const countVal = wantCount
          ? Number((await pool.query(`select count(*)::int as n from public.${table}${w}`, vals)).rows[0].n)
          : null;
        let limOff = '';
        if (rangeBounds) {
          const [start, end] = rangeBounds;
          limOff = ` limit ${Math.max(0, end - start + 1)} offset ${Math.max(0, start)}`;
        }
        const proj = selectCols && selectCols !== '*' ? selectCols : '*';
        const rows = (await pool.query(`select ${proj} from public.${table}${w}${o}${limOff}`, vals)).rows;
        return { data: rows, count: countVal, error: null };
      };
      const b = {
        select: (cols = '*', opts = {}) => { selectCols = cols; wantCount = opts?.count === 'exact'; return b; },
        update: (u) => { upd = u; return b; },
        eq: (c, v) => { f.eq.push([c, v]); return b; },
        neq: (c, v) => { f.neq.push([c, v]); return b; },
        in: (c, v) => { f.in.push([c, v]); return b; },
        or: (expr) => { f.or = expr; return b; },
        range: (start, end) => { rangeBounds = [start, end]; return b; },
        order: (c, o = {}) => { ord.push(`${c} ${o.ascending === false ? 'desc' : 'asc'}`); return b; },
        maybeSingle: async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: null }; },
        then: (res, rej) => run().then(res, rej)
      };
      return b;
    }
  });
  await import(tmp + '?t=' + Date.now());
  return globalThis.__edgeHandler;
}

const call = (handler, body, ip) =>
  handler(new Request('http://edge.test/couple-portal', {
    method: 'POST',
    headers: { 'cf-connecting-ip': ip, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }));

test('Edge Function end-to-end: right PIN, wrong PIN, stranger lock-out cannot hurt the couple, parallel burst is capped', async () => {
  await pool.query(`
    alter table public.couple_portals
      add column workspace_id uuid, add column client_id uuid, add column couple_id uuid, add column client_name text, add column catalog_style text,
      add column wedding_month text, add column wedding_year int, add column editor_message text,
      add column proposed_tracks jsonb default '[]', add column wishlist_track_ids jsonb default '[]', add column custom_links jsonb default '[]';
    create table public.workspaces (
      id uuid primary key default gen_random_uuid(), plan text not null default 'studio_paid',
      plan_expires_at timestamptz, trial_ends_at timestamptz, grace_period_ends_at timestamptz,
      last_plan_ended_at timestamptz, owner_id uuid
    );
    create table public.profiles (id uuid primary key default gen_random_uuid(), role text not null default 'studio_admin');
    create table public.clients (id uuid primary key default gen_random_uuid(), name text);
    create table public.couples (id uuid primary key default gen_random_uuid(), names text);
    create table public.tracks (
      id text primary key, title text, artist text, duration text, length_bucket text, source text,
      url text, spotify_url text, soundcloud_url text, youtube_url text,
      language text[], pace text, vocal_type text, release_year int, catalog_style text, content_type text,
      hidden_tags text[], notes text, events text[], feels text[], genre text, culture text,
      video_types text[], custom_filters jsonb, created_by uuid, release_year_source text,
      year_status text, spotify_year int, gemini_reason text,
      created_at timestamptz default now()
    );
    create table public.app_config (id text primary key, taxonomies jsonb);
    create table public.filter_sections (id text primary key, content_type text, sort_order int, created_at timestamptz default now());
    insert into public.tracks (
      id, title, artist, catalog_style, content_type, hidden_tags, notes, events, feels, genre, culture,
      video_types, custom_filters, release_year_source, year_status, spotify_year, gemini_reason
    ) values
      ('t1', 'Song One', 'Artist A', 'western', 'music', ARRAY['secret-tag'], 'internal note', ARRAY['First Dance'], ARRAY['Romantic'], 'Indie', 'Western', ARRAY['Teaser'], '{"custom_vocal_gender":"Male"}'::jsonb, 'spotify', 'verified', 2024, 'secret ai reason'),
      ('t2', 'Catalog Western Song', 'Artist B', 'western', 'music', ARRAY['secret-2'], 'internal 2', ARRAY['Reception'], ARRAY['Upbeat'], 'Pop', 'Western', ARRAY['Highlight'], '{}'::jsonb, 'spotify', 'verified', 2025, 'ai 2'),
      ('t3', 'Catalog Indian Song', 'Artist C', 'south_asian', 'music', ARRAY['secret-3'], 'internal 3', ARRAY['Sangeet'], ARRAY['Party'], 'Bollywood', 'Indian', ARRAY['Reel'], '{}'::jsonb, 'spotify', 'verified', 2025, 'ai 3'),
      ('s1', 'Whoosh', 'SFX', 'both', 'sfx', ARRAY['sfx-tag'], 'sfx note', ARRAY[]::text[], ARRAY[]::text[], '', '', ARRAY[]::text[], '{}'::jsonb, null, null, null, null);`);
  await addPortal('edge-demo', '3141');
  await pool.query(
    `update public.couple_portals set catalog_style = 'western', proposed_tracks = $1::jsonb where slug = 'edge-demo'`,
    [JSON.stringify([{ trackId: 't1', status: 'pending' }])]
  );
  const handler = await loadEdgeHandler();

  const FORBIDDEN_TRACK_KEYS = [
    'hidden_tags', 'notes', 'events', 'feels', 'genre', 'culture', 'video_types',
    'custom_filters', 'created_by', 'release_year_source', 'year_status',
    'spotify_year', 'spotify_album_type', 'musicbrainz_year', 'itunes_year',
    'gemini_suggested_year', 'gemini_source_url', 'gemini_reason'
  ];

  // Couple opens with the right PIN: gets ONLY proposed/wishlist track (t1), NO t2/t3/s1, NO taxonomies/filterSections, NO forbidden fields
  let res = await call(handler, { action: 'unlock', slug: 'edge-demo', pin: '3141' }, '10.0.0.1');
  let body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.tracks.map((t) => t.id), ['t1']);
  assert.equal('taxonomies' in body, false);
  assert.equal('filterSections' in body, false);
  assert.equal('events' in body, false);
  assert.equal('feels' in body, false);
  for (const key of FORBIDDEN_TRACK_KEYS) {
    assert.equal(key in body.tracks[0], false, `unlock must not expose ${key}`);
  }

  // Wrong PIN -> 401 with the same wording the app already shows
  res = await call(handler, { action: 'unlock', slug: 'edge-demo', pin: '0000' }, '10.0.0.9');
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'Incorrect PIN.');

  // Stranger on one IP burns 5 tries -> 429 + Retry-After
  for (let i = 0; i < 4; i++) await call(handler, { action: 'unlock', slug: 'edge-demo', pin: '1111' }, '66.6.6.6');
  res = await call(handler, { action: 'unlock', slug: 'edge-demo', pin: '1111' }, '66.6.6.6');
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get('Retry-After')) > 0);

  // ...and the couple, from their own IP, still gets in (this was the lock-out bug)
  res = await call(handler, { action: 'unlock', slug: 'edge-demo', pin: '3141' }, '10.0.0.1');
  assert.equal(res.status, 200);

  // mutate (add to wishlist) updates state and NEVER re-sends tracks/taxonomies/filterSections
  res = await call(handler, { action: 'mutate', slug: 'edge-demo', pin: '3141', mutation: 'toggle_wishlist', payload: { trackId: 't1' } }, '10.0.0.1');
  const mutBody = await res.json();
  assert.deepEqual(mutBody.portal.wishlistTrackIds, ['t1']);
  assert.equal('tracks' in mutBody, false, 'mutate must not re-send tracks');
  assert.equal('taxonomies' in mutBody, false, 'mutate must not re-send taxonomies');
  assert.equal('filterSections' in mutBody, false, 'mutate must not re-send filterSections');
  res = await call(handler, { action: 'mutate', slug: 'edge-demo', pin: '9999', mutation: 'toggle_wishlist', payload: { trackId: 's1' } }, '10.0.0.1');
  assert.equal(res.status, 401);

  // search: scoped to portal.catalog_style (western -> t1, t2 only, never south_asian t3 or sfx s1), max 20, stripped fields, rate-limited 30/min
  res = await call(handler, { action: 'search', slug: 'edge-demo', pin: '3141', query: '', limit: 100, offset: 0 }, '10.0.0.1');
  const searchBody = await res.json();
  assert.equal(res.status, 200);
  assert.equal(searchBody.limit, 20, 'search limit must clamp to 20');
  assert.deepEqual(searchBody.tracks.map((t) => t.id).sort(), ['t1', 't2']);
  for (const key of FORBIDDEN_TRACK_KEYS) {
    assert.equal(key in searchBody.tracks[0], false, `search must not expose ${key}`);
  }
  // 29 more searches succeed, 31st hits 429
  for (let i = 0; i < 29; i++) {
    const okRes = await call(handler, { action: 'search', slug: 'edge-demo', pin: '3141', query: 'Song' }, '10.0.0.1');
    assert.equal(okRes.status, 200);
  }
  res = await call(handler, { action: 'search', slug: 'edge-demo', pin: '3141', query: 'Song' }, '10.0.0.1');
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get('Retry-After')) > 0);

  // header (no PIN) works for the PIN screen and is rate-limited (30 req / 10 min per IP)
  res = await call(handler, { action: 'header', slug: 'edge-demo' }, '10.0.0.1');
  assert.equal(res.status, 200);
  for (let i = 0; i < 29; i++) {
    const hOk = await call(handler, { action: 'header', slug: 'edge-demo' }, '10.0.0.1');
    assert.equal(hOk.status, 200);
  }
  res = await call(handler, { action: 'header', slug: 'edge-demo' }, '10.0.0.1');
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get('Retry-After')) > 0);

  // 80 parallel guesses from 80 different IPs: only 30 are answered, the rest are paused
  await addPortal('edge-burst', '8642');
  const burst = await Promise.all(Array.from({ length: 80 }, (_, i) =>
    call(handler, { action: 'unlock', slug: 'edge-burst', pin: String(2000 + i) }, `20.0.0.${i}`)));
  const statuses = burst.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 401).length, 30);
  assert.equal(statuses.filter((s) => s === 429).length, 50);
});

test('migration 045 revokes header RPC, drops legacy fetch_couple_portal_catalog, and cleans redundant table grants', async () => {
  assert.ok(mig045, 'Migration 045 must exist');
  await pool.query(`
    create function public.get_public_couple_portal_header(p_slug text) returns jsonb language sql as $$ select '{}'::jsonb $$;
    grant execute on function public.get_public_couple_portal_header(text) to anon, authenticated;
    create table public.discovery_queue (id uuid primary key default gen_random_uuid());
    grant select on table public.discovery_queue to anon, authenticated;
    grant select on table public.couple_portal_attempts to anon, authenticated;
  `);
  await pool.query(fs.readFileSync(path.join(migrationDir, mig045), 'utf8'));

  const canFn = async (role, sig) =>
    (await pool.query('select has_function_privilege($1, $2, $3) as ok', [role, sig, 'execute'])).rows[0].ok;
  const canTbl = async (role, tbl, priv = 'SELECT') =>
    (await pool.query('select has_table_privilege($1, $2, $3) as ok', [role, tbl, priv])).rows[0].ok;

  assert.equal(await canFn('anon', 'public.get_public_couple_portal_header(text)'), false);
  assert.equal(await canFn('authenticated', 'public.get_public_couple_portal_header(text)'), false);
  const legacyCount = (await pool.query("select count(*)::int as n from pg_proc where proname = 'fetch_couple_portal_catalog'")).rows[0].n;
  assert.equal(legacyCount, 0, 'fetch_couple_portal_catalog must be dropped');
  assert.equal(await canTbl('anon', 'public.discovery_queue'), false);
  assert.equal(await canTbl('anon', 'public.couple_portal_attempts'), false);
  assert.equal(await canTbl('authenticated', 'public.couple_portal_attempts'), false);
});
