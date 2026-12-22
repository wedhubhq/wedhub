// Unit & handler tests for Phase 02 review API routes and utils (all network calls mocked).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://fake.supabase.test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'fake-pub';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service';

const { POST: publicPost, GET: publicGet } = await import('../../api/review/public.js');
const { POST: adminPost, GET: adminGet } = await import('../../api/review/admin.js');
const { resetMemoryRateLimitsForTesting } = await import('../../api/_lib/curatorAuth.js');
const { escapeHtml, formatTimecode, matchesExactQuery, parseStreamVideoUrl, parseTimecodeInput, safeHttpUrl } = await import(
  '../../src/review/utils.js'
);

const PROJ_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const VER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const WS_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const IDS_25 = Array.from({ length: 25 }, (_, i) => `11111111-1111-4111-8111-${String(i + 1).padStart(12, '0')}`);

let world;
let calls;

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const req = (method, url, { token, body, ip = '2.2.2.2' } = {}) =>
  new Request(url, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'x-real-ip': ip, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });

beforeEach(() => {
  resetMemoryRateLimitsForTesting();
  calls = [];
  world = {
    pinVerdict: { ok: true, project_id: PROJ_ID, pin_mode: 'custom' },
    manuallyEdited: false,
    users: {
      'admin-ok': { id: 'u1', email: 'wedhubhq@gmail.com' },
      'admin-unlisted': { id: 'u2', email: 'unlisted@test.local' },
      'editor-tok': { id: 'u3', email: 'editor@test.local' }
    },
    roles: { u1: 'wedhub_admin', u2: 'wedhub_admin', u3: 'studio_editor' }
  };

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method || 'GET', body: opts.body });

    if (u.endsWith('/auth/v1/user')) {
      const tok = (opts.headers?.Authorization || '').replace('Bearer ', '');
      return world.users[tok] ? json(world.users[tok]) : json({ msg: 'bad' }, 401);
    }
    if (u.includes('/rest/v1/profiles?')) {
      const id = decodeURIComponent(u.match(/id=eq\.([^&]+)/)[1]);
      return json([{ role: world.roles[id] }]);
    }
    if (u.includes('/rest/v1/platform_admins?')) return json([]);
    if (u.includes('/rest/v1/rpc/api_rate_limit_hit')) return json({ allowed: true, retry_after_seconds: 10 });
    if (u.includes('/rest/v1/rpc/get_public_review_site_settings')) {
      return json({ site_title: 'WedHub Review', visibility_toggles: { showGuestApprovalButton: true } });
    }
    if (u.includes('/rest/v1/review_site_settings?')) {
      if ((opts.method || 'GET') === 'PATCH') {
        const parsed = JSON.parse(opts.body);
        return json([{ id: 'global', ...parsed }]);
      }
      return json([
        {
          id: 'global',
          site_title: 'WedHub Review',
          admin_allowlist_emails: ['wedhubhq@gmail.com'],
          manually_edited: world.manuallyEdited,
          visibility_toggles: { showLandingHero: true },
          feature_flags: { freeMaxProjects: 3 }
        }
      ]);
    }
    if (u.includes('/rest/v1/rpc/verify_review_project_pin')) {
      return json(world.pinVerdict);
    }
    if (u.includes('/rest/v1/review_projects?')) {
      if ((opts.method || 'GET') === 'PATCH') return json([{ id: PROJ_ID, status: 'approved' }]);
      if (u.includes('slug=eq.missing')) return json([]);
      return json([
        {
          id: PROJ_ID,
          workspace_id: WS_ID,
          slug: 'asha-dev',
          title: 'Asha & Dev',
          description: '',
          status: 'in_review',
          pin_mode: 'custom',
          allow_downloads: false,
          client_id: 'c1',
          couple_id: 'cp1'
        }
      ]);
    }
    if (u.includes('/rest/v1/clients?')) return json([{ name: 'Studio Client' }]);
    if (u.includes('/rest/v1/couples?')) return json([{ names: 'Asha & Dev' }]);
    if (u.includes('/rest/v1/review_versions?')) {
      if ((opts.method || 'GET') === 'PATCH') {
        const p = JSON.parse(opts.body);
        return json([{ id: VER_ID, project_id: PROJ_ID, version_label: 'v1', ...p }]);
      }
      return json([{ id: VER_ID, project_id: PROJ_ID, version_number: 1, version_label: 'v1', source_type: 'stream_link', source_provider: 'vimeo', source_url: 'https://vimeo.com/123456' }]);
    }
    if (u.includes('/rest/v1/review_comments')) {
      if ((opts.method || 'GET') === 'POST') return json([{ id: 'cm1', ...JSON.parse(opts.body) }], 201);
      return json([]);
    }
    if (opts.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': '0-0/3' } });

    throw new Error('Unexpected fetch in test: ' + u);
  };
});

test('src/review/utils.js: stream URL parsing, timecodes, exact matching, XSS escaping', () => {
  const yt = parseStreamVideoUrl('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(yt.ok, true);
  assert.equal(yt.provider, 'youtube');
  assert.equal(yt.supportsTimeSync, true);

  const vimeo = parseStreamVideoUrl('https://vimeo.com/123456789/abc123def');
  assert.equal(vimeo.ok, true);
  assert.equal(vimeo.provider, 'vimeo');
  assert.equal(vimeo.hash, 'abc123def');
  assert.ok(vimeo.embedUrl.includes('h=abc123def'));

  const drive = parseStreamVideoUrl('https://drive.google.com/file/d/1aBcDeFgHiJkLmNoPqR/view?usp=sharing');
  assert.equal(drive.ok, true);
  assert.equal(drive.provider, 'google_drive');
  assert.equal(drive.supportsTimeSync, false);

  assert.equal(parseStreamVideoUrl('javascript:alert(1)').ok, false);
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
  assert.equal(escapeHtml('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');

  assert.equal(formatTimecode(125), '02:05');
  assert.equal(formatTimecode(3665), '1:01:05');
  assert.equal(parseTimecodeInput('02:05.5'), 125.5);
  assert.ok(Number.isNaN(parseTimecodeInput('02:99')));

  // Exact normalized matching — rejects loose substring matches
  assert.equal(matchesExactQuery(['Asha & Dev Highlight Film'], 'highlight film'), true);
  assert.equal(matchesExactQuery(['Year End Heart'], 'ear'), false);
  assert.equal(matchesExactQuery(['Asha & Dev', 'v2'], 'asha, v2'), true);
});

test('api/review/public: header 200/404, unlock 200/401/429, comment, approve', async () => {
  const hdrOk = await publicGet(req('GET', 'https://r.test/api/review/public?slug=asha-dev'));
  assert.equal(hdrOk.status, 200);
  const hdrMissing = await publicGet(req('GET', 'https://r.test/api/review/public?slug=missing'));
  assert.equal(hdrMissing.status, 404);

  const unlocked = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }));
  assert.equal(unlocked.status, 200);
  assert.equal((await unlocked.json()).versions.length, 1);

  world.pinVerdict = { ok: false, error: 'Incorrect PIN.', attempts_left: 3 };
  const badPin = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '0000' } }));
  assert.equal(badPin.status, 401);

  world.pinVerdict = { ok: false, locked: true, scope: 'visitor', retry_after_seconds: 900, error: 'Locked' };
  const locked = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }));
  assert.equal(locked.status, 429);
  assert.equal(locked.headers.get('Retry-After'), '900');

  world.pinVerdict = { ok: true, project_id: PROJ_ID, pin_mode: 'custom' };
  const cmt = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: VER_ID, authorName: 'Asha', timecodeSeconds: 12.5, body: 'Great shot' }
    })
  );
  assert.equal(cmt.status, 201);

  const appr = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'approve', slug: 'asha-dev', pin: '4821', versionId: VER_ID, status: 'approved', approverName: 'Asha' }
    })
  );
  assert.equal(appr.status, 200);
  assert.equal((await appr.json()).version.status, 'approved');
});

test('api/review/admin: auth guards, dryRun, manual lock 409, URL validation, bulk batching of 20', async () => {
  assert.equal((await adminGet(req('GET', 'https://r.test/api/review/admin'))).status, 401);
  assert.equal((await adminGet(req('GET', 'https://r.test/api/review/admin', { token: 'editor-tok' }))).status, 403);
  assert.equal((await adminGet(req('GET', 'https://r.test/api/review/admin', { token: 'admin-unlisted' }))).status, 403);

  const okGet = await adminGet(req('GET', 'https://r.test/api/review/admin', { token: 'admin-ok' }));
  assert.equal(okGet.status, 200);

  // Reject javascript: nav link URL
  const badUrl = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'save_settings', patch: { nav_links: [{ label: 'Bad', href: 'javascript:alert(1)' }] } }
    })
  );
  assert.equal(badUrl.status, 400);

  // Dry-run does not PATCH
  calls = [];
  const dry = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'save_settings', dryRun: true, patch: { tagline: 'New' } }
    })
  );
  assert.equal(dry.status, 200);
  assert.equal((await dry.json()).dryRun, true);
  assert.equal(calls.some((c) => c.method === 'PATCH'), false);

  // Automated source blocked when manually_edited = true
  world.manuallyEdited = true;
  const blockedAuto = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'save_settings', source: 'automated', patch: { tagline: 'Overwrite' } }
    })
  );
  assert.equal(blockedAuto.status, 409);

  // Bulk status defaults to dryRun=true and batches by 20
  const bulkDry = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'bulk_project_status', projectIds: IDS_25, status: 'archived' }
    })
  );
  const dryBody = await bulkDry.json();
  assert.equal(dryBody.dryRun, true);
  assert.equal(dryBody.batchSize, 20);
  assert.equal(dryBody.batchCount, 2);

  calls = [];
  const bulkRun = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'bulk_project_status', projectIds: IDS_25, status: 'archived', dryRun: false }
    })
  );
  const runBody = await bulkRun.json();
  assert.equal(runBody.processedCount, 25);
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 2);
});
