// Tests for the curator login + rate limit on /api/enrich-track and /api/metadata.
// All network calls are faked: nothing here talks to Supabase, Google, Spotify or the live site.
//   node --test tests/api
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://fake.supabase.test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'fake-publishable';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service';

const { POST: enrichPost, GET: enrichGet } = await import('../../api/enrich-track.js');
const { GET: metadataGet } = await import('../../api/metadata.js');
const { checkRateLimit, resetMemoryRateLimitsForTesting } = await import('../../api/_lib/curatorAuth.js');

const realFetch = globalThis.fetch;
let calls;
let world;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  resetMemoryRateLimitsForTesting();
  calls = [];
  // Who exists in the fake world
  world = {
    users: { 'curator-token': { id: 'u-curator', email: 'c@x.test' }, 'editor-token': { id: 'u-editor', email: 'e@x.test' } },
    roles: { 'u-curator': 'wedhub_team', 'u-editor': 'individual_editor' },
    rateLimit: 'allow' // allow | deny | broken
  };
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith('/auth/v1/user')) {
      const token = (opts.headers?.Authorization || '').replace('Bearer ', '');
      return world.users[token] ? json(world.users[token]) : json({ msg: 'bad jwt' }, 401);
    }
    if (u.includes('/rest/v1/profiles')) {
      const id = decodeURIComponent(u.match(/id=eq\.([^&]+)/)[1]);
      return json([{ role: world.roles[id] }]);
    }
    if (u.includes('/rest/v1/platform_admins')) return json([]);
    if (u.includes('/rest/v1/rpc/api_rate_limit_hit')) {
      if (world.rateLimit === 'broken') return json({ message: 'function not found' }, 404);
      return json({ allowed: world.rateLimit === 'allow', retry_after_seconds: 42 });
    }
    if (u.includes('youtube.com/oembed')) return json({ title: 'Artist - Song', author_name: 'Artist' });
    throw new Error('unexpected network call in test: ' + u);
  };
});

const req = (method, url, { token, body, ip = '1.1.1.1' } = {}) =>
  new Request(url, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'x-real-ip': ip, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });

const YT = 'https://metadata.test/api/metadata?url=' + encodeURIComponent('https://www.youtube.com/watch?v=dQw4w9WgXcQ');

test('enrich-track: no login -> 401, and no paid lookup or Supabase call is made', async () => {
  const res = await enrichPost(req('POST', 'https://x.test/api/enrich-track', { body: { url: 'https://youtu.be/dQw4w9WgXcQ', tier: 'paid' } }));
  assert.equal(res.status, 401);
  assert.deepEqual(calls, []);
});

test('enrich-track: invalid/expired login -> 401', async () => {
  const res = await enrichPost(req('POST', 'https://x.test/api/enrich-track', { token: 'garbage', body: { title: 'x' } }));
  assert.equal(res.status, 401);
});

test('enrich-track: normal studio user (not a curator) -> 403', async () => {
  const res = await enrichPost(req('POST', 'https://x.test/api/enrich-track', { token: 'editor-token', body: { title: 'x' } }));
  assert.equal(res.status, 403);
  assert.ok(!calls.some((c) => c.includes('generativelanguage')));
});

test('enrich-track: curator gets past the guard (bad body then returns 400, proving the guard let it through)', async () => {
  const res = await enrichPost(req('POST', 'https://x.test/api/enrich-track', { token: 'curator-token', body: { nothing: true } }));
  assert.equal(res.status, 400);
});

test('enrich-track: GET is gone (405) - no more paid lookups from a plain link', async () => {
  const res = await enrichGet();
  assert.equal(res.status, 405);
});

test('metadata: no login -> 401; non-curator -> 403; curator -> data', async () => {
  assert.equal((await metadataGet(req('GET', YT))).status, 401);
  assert.equal((await metadataGet(req('GET', YT, { token: 'editor-token' }))).status, 403);
  const ok = await metadataGet(req('GET', YT, { token: 'curator-token' }));
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.ok, true);
  assert.equal(data.title, 'Song');
});

test('shared rate limit says no -> 429 with Retry-After, and no lookup happens', async () => {
  world.rateLimit = 'deny';
  const res = await metadataGet(req('GET', YT, { token: 'curator-token' }));
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('Retry-After'), '42');
  assert.ok(!calls.some((c) => c.includes('oembed')));
});

test('if the shared counter is unreachable, a per-instance limit still applies (and the curator is not locked out)', async () => {
  world.rateLimit = 'broken';
  const first = await metadataGet(req('GET', YT, { token: 'curator-token' }));
  assert.equal(first.status, 200, 'curator still works when the counter is down');
  // the fallback itself enforces a limit
  const cfg = { supabaseUrl: 'https://fake.supabase.test', serviceKey: 'fake-service' };
  const verdicts = [];
  for (let i = 0; i < 5; i++) verdicts.push((await checkRateLimit('t:fallback', 3, 60, cfg)).allowed);
  assert.deepEqual(verdicts, [true, true, true, false, false]);
});

test('strangers without a login are braked before we even ask Supabase (61st request in a minute -> 429)', async () => {
  let last;
  for (let i = 0; i < 61; i++) last = await metadataGet(req('GET', YT, { ip: '9.9.9.9' }));
  assert.equal(last.status, 429);
  assert.deepEqual(calls, [], 'no-token requests never reach Supabase');
});

test.after(() => { globalThis.fetch = realFetch; });
