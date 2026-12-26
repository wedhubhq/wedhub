// Unit & handler tests for src/review/markers.js and api/review/markers.js (all network calls mocked).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://fake.supabase.test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'fake-pub';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service';

const {
  SUPPORTED_FPS,
  FPS_META,
  classifyMarkerImport,
  exportMarkersToCsv,
  exportMarkersToEdl,
  exportMarkersToFcpxml,
  parseCsvMarkers,
  parseEdlMarkers,
  secondsToSmpte,
  smpteToSeconds,
  validateSmpteTimecode
} = await import('../../src/review/markers.js');
const { POST: markersPost } = await import('../../api/review/markers.js');
const { resetMemoryRateLimitsForTesting } = await import('../../api/_lib/curatorAuth.js');

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const PROJ_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const VER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

let world;
let calls;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const makeReq = (body, { token = 'tok-ws-a', ip = '4.4.4.4' } = {}) =>
  new Request('https://review.test/api/review/markers', {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
      'x-real-ip': ip
    },
    body: JSON.stringify(body)
  });

beforeEach(() => {
  resetMemoryRateLimitsForTesting();
  calls = [];
  world = {
    users: {
      'tok-ws-a': { id: 'u1', email: 'editor@ws-a.test' },
      'tok-ws-b': { id: 'u2', email: 'other@ws-b.test' }
    },
    profiles: {
      u1: { id: 'u1', name: 'Lead Editor', email: 'editor@ws-a.test', role: 'studio_admin', workspace_id: WS_A },
      u2: { id: 'u2', name: 'Evil Studio', email: 'other@ws-b.test', role: 'studio_admin', workspace_id: WS_B }
    },
    comments: [
      {
        id: 'cm-1',
        parent_id: null,
        short_code: 'c1',
        timecode_seconds: 12,
        author_name: 'Asha',
        author_type: 'guest',
        visibility: 'public',
        body: 'Trim intro shot',
        voice_note_transcript: '',
        resolved: false
      },
      {
        id: 'cm-2',
        parent_id: null,
        short_code: 'c2',
        timecode_seconds: 45.5,
        author_name: 'Rohan',
        author_type: 'team',
        visibility: 'team_only',
        body: 'Check color grade — is it done?',
        voice_note_transcript: '',
        resolved: false
      },
      {
        id: 'cm-3',
        parent_id: null,
        short_code: 'c3',
        timecode_seconds: 90,
        author_name: 'Dev',
        author_type: 'guest',
        visibility: 'public',
        body: 'Keep this song',
        voice_note_transcript: '',
        resolved: true
      }
    ]
  };

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method || 'GET', body: opts.body });

    if (u.includes('/rest/v1/rpc/api_rate_limit_hit')) {
      return json(world.rateLimitVerdict || { allowed: true, retry_after_seconds: 60 });
    }
    if (u.endsWith('/auth/v1/user')) {
      const tok = (opts.headers?.Authorization || '').replace('Bearer ', '');
      return world.users[tok] ? json(world.users[tok]) : json({ msg: 'bad' }, 401);
    }
    if (u.includes('/rest/v1/profiles?')) {
      const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
      return json(world.profiles[id] ? [world.profiles[id]] : []);
    }
    if (u.includes('/rest/v1/review_versions?')) {
      if ((opts.method || 'GET') === 'PATCH') return json([{ id: VER_ID }]);
      return json([{ id: VER_ID, project_id: PROJ_ID, workspace_id: WS_A, default_fps: 23.976, timeline_start_tc: '01:00:00:00' }]);
    }
    if (u.includes('/rest/v1/review_comments?')) {
      if ((opts.method || 'GET') === 'PATCH') return json([{ ok: true }]);
      return json(world.comments);
    }
    if (u.includes('/rest/v1/review_comments') && (opts.method || 'GET') === 'POST') {
      const rows = JSON.parse(opts.body);
      return json(Array.isArray(rows) ? rows : [rows], 201);
    }
    throw new Error('Unexpected fetch in markers test: ' + u);
  };
});

test('timecode round-trip math across all 7 FPS values (01:00:00:00 and 00:00:00:00)', () => {
  assert.deepEqual(SUPPORTED_FPS, [23.976, 24, 25, 29.97, 30, 50, 60]);
  for (const fps of SUPPORTED_FPS) {
    for (const startTc of ['01:00:00:00', '00:00:00:00']) {
      const tc = secondsToSmpte(123.5, { fps, timelineStartTc: startTc });
      const back = smpteToSeconds(tc, { fps, timelineStartTc: startTc });
      assert.equal(back.ok, true);
      assert.equal(back.clampedNegative, false);
      const tolerance = 1 / FPS_META[fps].nominalFps + 0.002;
      assert.ok(Math.abs(back.seconds - 123.5) <= tolerance, `drift at ${fps}fps ${startTc}: ${back.seconds}`);
    }
  }
  assert.equal(validateSmpteTimecode('01:00:00:25', 24).ok, false);
  const clamped = smpteToSeconds('00:59:55:00', { fps: 24, timelineStartTc: '01:00:00:00' });
  assert.equal(clamped.ok, true);
  assert.equal(clamped.clampedNegative, true);
  assert.equal(clamped.seconds, 0);
});

test('exporters (.edl, .fcpxml, .csv): colors, rational frameDuration, escaping, general comments', () => {
  const comments = [
    ...world.comments,
    { id: 'cm-gen', parent_id: null, short_code: 'c4', timecode_seconds: null, author_name: 'Asha', visibility: 'public', body: 'Overall lovely & warm <cut> "yes", please', voice_note_transcript: 'transcript text', resolved: false }
  ];

  // Default skips General Comment
  const edl = exportMarkersToEdl({ title: 'Asha & Dev | v1', comments, fps: 23.976, timelineStartTc: '01:00:00:00' });
  assert.equal(edl.exportedCount, 3);
  assert.equal(edl.skippedGeneralCount, 1);
  assert.ok(edl.content.includes('FCM: NON-DROP FRAME'));
  assert.ok(edl.content.includes('|C:ResolveColorYellow |M:[#c1] Asha: Trim intro shot |D:1'));
  assert.ok(edl.content.includes('|C:ResolveColorPurple |M:[#c2] Rohan: Check color grade'));
  assert.ok(edl.content.includes('|C:ResolveColorGreen |M:[#c3] Dev: Keep this song |D:1'));

  // Optional includeGeneral emits [GENERAL] at start TC
  const edlGen = exportMarkersToEdl({ title: 'Asha', comments, fps: 25, timelineStartTc: '01:00:00:00', includeGeneral: true });
  assert.equal(edlGen.exportedCount, 4);
  assert.equal(edlGen.skippedGeneralCount, 0);
  assert.ok(edlGen.content.includes('[#c4] [GENERAL] Asha:'));

  // FCPXML rational frameDuration + XML escaping
  const fcpxml = exportMarkersToFcpxml({ title: 'Asha & Dev', comments, fps: 23.976, timelineStartTc: '01:00:00:00', includeGeneral: true });
  assert.ok(fcpxml.content.includes('frameDuration="1001/24000s"'));
  assert.ok(fcpxml.content.includes('&lt;cut&gt;'));
  assert.ok(fcpxml.content.includes('&amp;'));
  assert.ok(fcpxml.content.includes('completed="1"'));

  const fcpxml25 = exportMarkersToFcpxml({ title: 'Asha', comments, fps: 25, timelineStartTc: '00:00:00:00' });
  assert.ok(fcpxml25.content.includes('frameDuration="100/2500s"'));

  // CSV RFC-4180 escaping
  const csv = exportMarkersToCsv({ comments, fps: 24, timelineStartTc: '01:00:00:00', includeGeneral: true });
  assert.ok(csv.content.startsWith('ShortCode,Timecode,Seconds,Author,Visibility,Status,Comment,VoiceTranscript\n'));
  assert.ok(csv.content.includes('""yes"", please'));
});

test('reverse-import parsers & classifier: no false Done when original comment contains done', () => {
  const edlInput = [
    'TITLE: Asha Review',
    'FCM: NON-DROP FRAME',
    '',
    '001  001      V     C        01:00:12:00 01:00:12:01 01:00:12:00 01:00:12:01',
    'Done - trimmed 2s |C:ResolveColorYellow |M:[#c1] Asha: Trim intro shot |D:1',
    '',
    '002  001      V     C        01:00:45:12 01:00:45:13 01:00:45:12 01:00:45:13',
    ' |C:ResolveColorPurple |M:[#c2] Rohan: Check color grade — is it done? |D:1',
    '',
    '003  001      V     C        01:01:30:00 01:01:30:01 01:01:30:00 01:01:30:01',
    'Need music swap confirmation |C:ResolveColorGreen |M:[#c3] Dev: Keep this song |D:1',
    '',
    '004  001      V     C        01:02:00:00 01:02:00:01 01:02:00:00 01:02:00:01',
    ' |C:ResolveColorBlue |M:Stabilize drone pan |D:1',
    ''
  ].join('\n');

  const parsed = parseEdlMarkers(edlInput, { fps: 24, timelineStartTc: '01:00:00:00' });
  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.markers.length, 4);

  const buckets = classifyMarkerImport({ parsedMarkers: parsed.markers, existingComments: world.comments, newCommentVisibility: 'team_only' });
  assert.equal(buckets.toResolve.length, 1);
  assert.equal(buckets.toResolve[0].shortCode, 'c1');
  assert.equal(buckets.toResolve[0].editorNote, 'Done - trimmed 2s');

  // c2 is UNCHANGED even though original text contains "done" -> must be skipped!
  assert.equal(buckets.skipped.length, 1);
  assert.equal(buckets.skipped[0].shortCode, 'c2');

  assert.equal(buckets.toReply.length, 1);
  assert.equal(buckets.toReply[0].shortCode, 'c3');

  assert.equal(buckets.toCreate.length, 1);
  assert.equal(buckets.toCreate[0].body, 'Stabilize drone pan');
  assert.equal(buckets.toCreate[0].visibility, 'team_only');

  // CSV parser round-trip
  const csvParsed = parseCsvMarkers(
    'ShortCode,Timecode,Seconds,Author,Visibility,Status,Comment,VoiceTranscript\n[#c1],01:00:12:00,12,Asha,public,open,Done,\n,01:00:30:00,30,Editor,team_only,open,"Fix audio, slight hiss",\n',
    { fps: 24, timelineStartTc: '01:00:00:00' }
  );
  assert.equal(csvParsed.markers.length, 2);
  assert.equal(csvParsed.markers[0].shortCode, 'c1');
  assert.equal(csvParsed.markers[1].notes, 'Fix audio, slight hiss');
});

test('api/review/markers: auth 401/403, dryRun makes zero writes, commit applies & returns counts', async () => {
  assert.equal(
    (await markersPost(makeReq({ versionId: VER_ID, format: 'edl', content: 'TITLE: x' }, { token: '' }))).status,
    401
  );
  assert.equal(
    (await markersPost(makeReq({ versionId: VER_ID, format: 'edl', content: 'TITLE: x' }, { token: 'tok-ws-b' }))).status,
    403
  );

  const edl = [
    'TITLE: Sync',
    'FCM: NON-DROP FRAME',
    '001  001      V     C        01:00:12:00 01:00:12:01 01:00:12:00 01:00:12:01',
    'Done |C:ResolveColorYellow |M:[#c1] Asha: Trim intro shot |D:1',
    '002  001      V     C        01:00:45:12 01:00:45:13 01:00:45:12 01:00:45:13',
    'Needs LUT tweak |C:ResolveColorPurple |M:[#c2] Rohan: Check color grade — is it done? |D:1',
    '003  001      V     C        01:02:10:00 01:02:10:01 01:02:10:00 01:02:10:01',
    ' |C:ResolveColorBlue |M:Add fade out |D:1'
  ].join('\n');

  // Dry run -> zero PATCH/POST mutations to review_comments
  calls = [];
  const dryRes = await markersPost(
    makeReq({ versionId: VER_ID, format: 'edl', content: edl, fps: 24, timelineStartTc: '01:00:00:00', dryRun: true })
  );
  assert.equal(dryRes.status, 200);
  const dryJson = await dryRes.json();
  assert.equal(dryJson.dryRun, true);
  assert.equal(dryJson.summary.toResolveCount, 1);
  assert.equal(dryJson.summary.toReplyCount, 1);
  assert.equal(dryJson.summary.toCreateCount, 1);
  assert.equal(
    calls.some((c) => c.url.includes('/rest/v1/review_comments') && (c.method === 'PATCH' || c.method === 'POST')),
    false
  );

  // Commit -> resolves c1 + appends reply, appends reply to c2, creates locked editor_import comment
  calls = [];
  const runRes = await markersPost(
    makeReq({
      versionId: VER_ID,
      format: 'edl',
      content: edl,
      fps: 24,
      timelineStartTc: '01:00:00:00',
      newCommentVisibility: 'team_only',
      dryRun: false
    })
  );
  assert.equal(runRes.status, 200);
  const runJson = await runRes.json();
  assert.equal(runJson.dryRun, false);
  assert.equal(runJson.resolvedCount, 1);
  assert.equal(runJson.repliedCount, 1);
  assert.equal(runJson.createdCount, 1);
  assert.equal(runJson.batchSize, 20);

  const postBodies = calls
    .filter((c) => c.url.includes('/rest/v1/review_comments') && c.method === 'POST')
    .flatMap((c) => JSON.parse(c.body));
  assert.ok(postBodies.some((r) => r.parent_id === 'cm-1' && r.body === 'Done' && r.author_type === 'editor_import'));
  assert.ok(postBodies.some((r) => r.parent_id === 'cm-2' && r.body === 'Needs LUT tweak' && r.author_type === 'editor_import'));
  assert.ok(postBodies.some((r) => r.parent_id === null && r.body === 'Add fade out' && r.is_locked === true && r.visibility === 'team_only'));
});

test('REV-05: CSV export sanitizes formula injection while preserving plain numbers and timecodes', () => {
  const csv = exportMarkersToCsv({
    comments: [
      { id: 'f1', parent_id: null, short_code: 'c1', timecode_seconds: 12, author_name: '=CMD|\' /C calc\'!A0', visibility: 'public', body: '+SUM(A1:A2)', voice_note_transcript: '-1+1', resolved: false },
      { id: 'f2', parent_id: null, short_code: 'c2', timecode_seconds: 45.5, author_name: '@SUM(1,2)', visibility: 'public', body: '\t=1+2', voice_note_transcript: 'safe note', resolved: false }
    ],
    fps: 24,
    timelineStartTc: '01:00:00:00'
  });
  const lines = csv.content.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].includes('[#c1],01:00:12:00,12,'));
  assert.ok(lines[1].includes("'=CMD|"), 'author starting with = must be prefixed');
  assert.ok(lines[1].includes("'+SUM(A1:A2)"), 'body starting with + must be prefixed');
  assert.ok(lines[1].includes("'-1+1"), 'transcript formula starting with - must be prefixed');
  assert.ok(lines[2].includes('[#c2],01:00:45:12,45.5,'));
  assert.ok(lines[2].includes("'@SUM(1,2)"), 'author starting with @ must be prefixed');
  assert.ok(lines[2].includes("'\t=1+2"), 'body starting with tab must be prefixed');
});

test('REV-03: api/review/markers enforces shared Postgres rate limit with 429', async () => {
  world.rateLimitVerdict = { allowed: false, retry_after_seconds: 45 };
  calls = [];
  const res = await markersPost(makeReq({ versionId: VER_ID, format: 'edl', content: 'TITLE: x' }));
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('Retry-After'), '45');
  assert.equal(calls.some((c) => c.url.includes('/rest/v1/review_comments')), false);
});
