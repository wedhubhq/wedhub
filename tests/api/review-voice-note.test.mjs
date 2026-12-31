// Unit & handler tests for api/review/voice-note.js and src/review/voiceRecorder.js (all network calls mocked).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://fake.supabase.test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'fake-pub';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service';
process.env.GEMINI_API_KEY_PAID = 'fake-gemini-paid';
process.env.GEMINI_API_KEY = 'fake-gemini-free';

const { POST: voicePost, parseGeminiTranscriptJson } = await import('../../api/review/voice-note.js');
const { resetMemoryRateLimitsForTesting } = await import('../../api/_lib/curatorAuth.js');
const { formatCountdown, normalizeAudioMimeType, pickSupportedAudioMimeType } = await import(
  '../../src/review/voiceRecorder.js'
);

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const PROJ_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const VER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const TEAM_CMT_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';

let world;
let calls;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function makeFormReq(fields = {}, { token = '', ip = '3.3.3.3', audioBytes = Buffer.from('FAKE_WEBM_AUDIO'), audioMime = 'audio/webm' } = {}) {
  const fd = new FormData();
  if (audioBytes !== null) {
    fd.append('audio', new Blob([audioBytes], { type: audioMime }), 'note.webm');
    fd.append('mimeType', audioMime);
  }
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) fd.append(k, String(v));
  }
  return new Request('https://review.test/api/review/voice-note', {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'x-real-ip': ip
    },
    body: fd
  });
}

beforeEach(() => {
  resetMemoryRateLimitsForTesting();
  calls = [];
  world = {
    pinVerdict: { ok: true, project_id: PROJ_ID, pin_mode: 'custom', share_role: 'client_view' },
    project: {
      id: PROJ_ID,
      workspace_id: WS_A,
      slug: 'asha-dev',
      title: 'Asha & Dev Highlight',
      couple_id: 'cpl-1',
      share_role: 'client_view',
      expires_at: new Date(Date.now() + 86400000 * 30).toISOString(),
      max_voice_note_seconds: 60,
      comments_enabled: true,
      feedback_closed_at: null
    },
    workspace: { plan: 'studio_paid', plan_status: 'active', plan_expires_at: null, last_plan_name: null, grace_period_ends_at: null },
    collaborators: [],
    versionApprovedAt: '2026-12-20T00:00:00Z',
    users: {
      'tok-ws-a': { id: 'u1', email: 'editor@ws-a.test', email_confirmed_at: '2026-12-01T00:00:00Z' },
      'tok-ws-b': { id: 'u2', email: 'evil@ws-b.test', email_confirmed_at: '2026-12-01T00:00:00Z' },
      'tok-collab': { id: 'u3', email: 'freelancer@ext.test', email_confirmed_at: '2026-12-01T00:00:00Z' }
    },
    profiles: {
      u1: { id: 'u1', name: 'Rohan Editor', email: 'editor@ws-a.test', role: 'studio_editor', workspace_id: WS_A },
      u2: { id: 'u2', name: 'Other Studio', email: 'evil@ws-b.test', role: 'studio_admin', workspace_id: WS_B }
    },
    geminiMode: 'ok', // ok | fail | throw
    geminiTranscript: 'Yahan Haldi shot thoda slow rakho, Asha ki smile mast hai.',
    rateLimits: {} // key prefix -> { allowed, retry_after_seconds }
  };

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method || 'GET', body: opts.body });

    if (u.endsWith('/auth/v1/user')) {
      const tok = (opts.headers?.Authorization || '').replace('Bearer ', '');
      return world.users[tok] ? json(world.users[tok]) : json({ msg: 'bad' }, 401);
    }
    if (u.includes('/rest/v1/profiles?')) {
      const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
      return json(world.profiles[id] ? [world.profiles[id]] : []);
    }
    if (u.includes('/rest/v1/rpc/api_rate_limit_hit')) {
      const args = opts.body ? JSON.parse(opts.body) : {};
      const key = String(args.p_key || '');
      for (const [prefix, verdict] of Object.entries(world.rateLimits || {})) {
        if (key.startsWith(prefix)) return json(verdict);
      }
      return json({ allowed: true, retry_after_seconds: 60 });
    }
    if (u.includes('/rest/v1/rpc/verify_review_project_pin')) {
      return json(world.pinVerdict);
    }
    if (u.includes('/rest/v1/workspaces?')) {
      return json(world.workspace ? [world.workspace] : []);
    }
    if (u.includes('/rest/v1/review_collaborators?')) {
      const em = decodeURIComponent((u.match(/[?&]email=eq\.([^&]+)/) || [])[1] || '');
      return json((world.collaborators || []).filter((c) => c.email === em));
    }
    if (u.includes('/rest/v1/review_projects?')) {
      return json(world.project ? [world.project] : []);
    }
    if (u.includes('/rest/v1/review_versions?')) {
      return json([{ id: VER_ID, approved_for_client_at: world.versionApprovedAt }]);
    }
    if (u.includes('/rest/v1/couples?')) {
      return json([{ names: 'Asha & Dev' }]);
    }
    if (u.includes('/rest/v1/review_comments?')) {
      if (/[?&]id=eq\./.test(u)) {
        const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
        if (id === TEAM_CMT_ID) return json([{ id: TEAM_CMT_ID, visibility: 'team_only' }]);
        return json([]);
      }
      return json([]);
    }
    if (u.includes('/storage/v1/object/review-voice-notes/')) {
      return json({ Key: 'ok' }, 200);
    }
    if (u.includes('/storage/v1/object/sign/review-voice-notes/')) {
      const path = u.split('/storage/v1/object/sign/review-voice-notes/')[1];
      return json({ signedURL: `/object/sign/review-voice-notes/${path}?token=sig123` });
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      if (world.geminiMode === 'throw') throw new Error('network timeout');
      if (world.geminiMode === 'fail') return json({ error: { message: 'overloaded' } }, 500);
      if (world.geminiMode === 'paid-403-free-ok') {
        if (u.includes('fake-gemini-paid')) return json({ error: { message: 'API key expired' } }, 403);
        return json({ candidates: [{ content: { parts: [{ text: world.geminiTranscript }] } }] });
      }
      return json({
        candidates: [{ content: { parts: [{ text: world.geminiTranscript }] } }]
      });
    }
    if (u.includes('/rest/v1/review_comments') && (opts.method || 'GET') === 'POST') {
      const row = JSON.parse(opts.body);
      return json([{ id: 'cm-voice-1', short_code: 'c7', ...row }], 201);
    }
    throw new Error('Unexpected fetch in voice-note test: ' + u);
  };
});

test('src/review/voiceRecorder.js pure helpers: mime fallback, normalization, countdown', () => {
  assert.equal(pickSupportedAudioMimeType((m) => m === 'audio/mp4'), 'audio/mp4');
  assert.equal(pickSupportedAudioMimeType((m) => m === 'audio/webm;codecs=opus'), 'audio/webm;codecs=opus');
  assert.equal(pickSupportedAudioMimeType(() => false), '');

  assert.equal(normalizeAudioMimeType('audio/webm;codecs=opus'), 'audio/webm');
  assert.equal(normalizeAudioMimeType('audio/x-wav'), 'audio/wav');
  assert.equal(normalizeAudioMimeType('application/exe'), '');

  assert.equal(formatCountdown(0, 60), '00:00 / 01:00');
  assert.equal(formatCountdown(74.8, 90), '01:14 / 01:30');
});

test('voice-note: studio JWT happy path uploads private audio, transcribes via Gemini 2.5 Flash, returns signed URL', async () => {
  const res = await voicePost(
    makeFormReq(
      {
        projectId: PROJ_ID,
        versionId: VER_ID,
        durationSec: '14.2',
        timecodeSeconds: '83.5',
        visibility: 'team_only'
      },
      { token: 'tok-ws-a' }
    )
  );
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.transcriptionStatus, 'ok');
  assert.equal(body.comment.short_code, 'c7');
  assert.equal(body.comment.author_type, 'team');
  assert.equal(body.comment.visibility, 'team_only');
  assert.equal(body.comment.body, world.geminiTranscript);
  assert.equal(body.comment.voice_note_transcript, world.geminiTranscript);
  assert.ok(body.comment.voice_note_url.startsWith(`${WS_A}/${PROJ_ID}/${VER_ID}/`));
  assert.ok(body.comment.voice_note_signed_url.includes('token=sig123'));

  const geminiCall = calls.find((c) => c.url.includes('gemini-3.8-flash'));
  assert.ok(geminiCall, 'should invoke gemini-3.8-flash');
  assert.ok(geminiCall.body.includes('Asha & Dev'), 'prompt should include couple names');
  assert.ok(geminiCall.body.includes('Haldi'), 'prompt should include wedding terms');
});

test('voice-note: JWT auth guards (401 invalid token, 403 cross-workspace)', async () => {
  const badJwt = await voicePost(
    makeFormReq({ projectId: PROJ_ID, versionId: VER_ID, durationSec: '10' }, { token: 'invalid' })
  );
  assert.equal(badJwt.status, 401);

  const crossWs = await voicePost(
    makeFormReq({ projectId: PROJ_ID, versionId: VER_ID, durationSec: '10' }, { token: 'tok-ws-b' })
  );
  assert.equal(crossWs.status, 403);
});

test('voice-note: guest PIN auth, expired 410, locked 429, share_role isolation', async () => {
  world.pinVerdict = { ok: false, expired: true, error: 'This review link has expired.' };
  const exp = await voicePost(
    makeFormReq({ slug: 'asha-dev', pin: '4821', versionId: VER_ID, durationSec: '10', authorName: 'Asha' })
  );
  assert.equal(exp.status, 410);

  world.pinVerdict = { ok: false, locked: true, retry_after_seconds: 900, error: 'Locked' };
  const locked = await voicePost(
    makeFormReq({ slug: 'asha-dev', pin: '0000', versionId: VER_ID, durationSec: '10', authorName: 'Asha' })
  );
  assert.equal(locked.status, 429);
  assert.equal(locked.headers.get('Retry-After'), '900');

  world.pinVerdict = { ok: false, error: 'Incorrect PIN.' };
  const badPin = await voicePost(
    makeFormReq({ slug: 'asha-dev', pin: '1111', versionId: VER_ID, durationSec: '10', authorName: 'Asha' })
  );
  assert.equal(badPin.status, 401);

  // client_view forces public & blocks replying to team_only parent
  world.pinVerdict = { ok: true, project_id: PROJ_ID, pin_mode: 'custom', share_role: 'client_view' };
  const forcedPub = await voicePost(
    makeFormReq({
      slug: 'asha-dev',
      pin: '4821',
      versionId: VER_ID,
      durationSec: '10',
      authorName: 'Asha',
      guestEmail: 'asha@example.com',
      visibility: 'team_only'
    })
  );
  assert.equal(forcedPub.status, 201);
  const fJson = await forcedPub.json();
  assert.equal(fJson.comment.visibility, 'public');
  assert.equal(fJson.comment.guest_email, 'asha@example.com');

  const blockedReply = await voicePost(
    makeFormReq({
      slug: 'asha-dev',
      pin: '4821',
      versionId: VER_ID,
      parentId: TEAM_CMT_ID,
      durationSec: '10',
      authorName: 'Asha'
    })
  );
  assert.equal(blockedReply.status, 404);
});

test('voice-note: duration cap, MIME rejection, empty & >5MB rejection', async () => {
  const tooLong = await voicePost(
    makeFormReq({ projectId: PROJ_ID, versionId: VER_ID, durationSec: '65' }, { token: 'tok-ws-a' })
  );
  assert.equal(tooLong.status, 400);

  const badMime = await voicePost(
    makeFormReq(
      { projectId: PROJ_ID, versionId: VER_ID, durationSec: '10' },
      { token: 'tok-ws-a', audioMime: 'application/pdf' }
    )
  );
  assert.equal(badMime.status, 400);

  const empty = await voicePost(
    makeFormReq(
      { projectId: PROJ_ID, versionId: VER_ID, durationSec: '10' },
      { token: 'tok-ws-a', audioBytes: Buffer.alloc(0) }
    )
  );
  assert.equal(empty.status, 400);

  const tooBig = await voicePost(
    makeFormReq(
      { projectId: PROJ_ID, versionId: VER_ID, durationSec: '10' },
      { token: 'tok-ws-a', audioBytes: Buffer.alloc(5 * 1024 * 1024 + 16) }
    )
  );
  assert.equal(tooBig.status, 413);
});

test('voice-note: graceful audio-only fallback when Gemini fails or throws', async () => {
  world.geminiMode = 'fail';
  const failRes = await voicePost(
    makeFormReq({ projectId: PROJ_ID, versionId: VER_ID, durationSec: '12' }, { token: 'tok-ws-a' })
  );
  assert.equal(failRes.status, 201);
  const failJson = await failRes.json();
  assert.equal(failJson.ok, true);
  assert.equal(failJson.transcriptionStatus, 'failed');
  assert.equal(failJson.comment.body, '');
  assert.ok(failJson.comment.voice_note_signed_url.includes('token=sig123'));

  world.geminiMode = 'throw';
  const throwRes = await voicePost(
    makeFormReq({ projectId: PROJ_ID, versionId: VER_ID, durationSec: '9' }, { token: 'tok-ws-a' })
  );
  assert.equal(throwRes.status, 201);
  const throwJson = await throwRes.json();
  assert.equal(throwJson.transcriptionStatus, 'failed');
  assert.ok(throwJson.comment.voice_note_signed_url.includes('token=sig123'));
});

test('voice-note: mode=transcribe uploads + falls back to free key on 403 + does not insert comment', async () => {
  world.geminiMode = 'paid-403-free-ok';
  calls = [];
  const res = await voicePost(
    makeFormReq(
      {
        mode: 'transcribe',
        projectId: PROJ_ID,
        versionId: VER_ID,
        durationSec: '8.4',
        timecodeSeconds: '42'
      },
      { token: 'tok-ws-a' }
    )
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'transcribe');
  assert.equal(body.transcriptionStatus, 'ok');
  assert.equal(body.transcript, world.geminiTranscript);
  assert.ok(body.objectPath.endsWith('.webm'));
  assert.ok(body.signedUrl.includes('token=sig123'));
  assert.equal(calls.some((c) => c.url.includes('/rest/v1/review_comments') && c.method === 'POST'), false);
  assert.equal(calls.filter((c) => c.url.includes('generativelanguage.googleapis.com')).length, 2);

  world.geminiMode = 'fail';
  const failRes = await voicePost(
    makeFormReq(
      {
        mode: 'transcribe',
        projectId: PROJ_ID,
        versionId: VER_ID,
        durationSec: '5.1'
      },
      { token: 'tok-ws-a' }
    )
  );
  assert.equal(failRes.status, 200);
  const failBody = await failRes.json();
  assert.equal(failBody.transcriptionStatus, 'failed');
  assert.ok(failBody.transcriptionError.includes('500'));
});

test('voice-note: shared Postgres rate limits block IP (15/10m) and project (40/hr) before upload/Gemini', async () => {
  // IP limit denied before auth, Storage upload, or Gemini call
  world.rateLimits = { 'review-voice:ip:': { allowed: false, retry_after_seconds: 300 } };
  calls = [];
  const ipBlocked = await voicePost(
    makeFormReq({ projectId: PROJ_ID, versionId: VER_ID, durationSec: '10' }, { token: 'tok-ws-a' })
  );
  assert.equal(ipBlocked.status, 429);
  assert.equal(ipBlocked.headers.get('Retry-After'), '300');
  const ipCall = calls.find((c) => c.url.includes('/rest/v1/rpc/api_rate_limit_hit'));
  assert.ok(ipCall);
  const ipArgs = JSON.parse(ipCall.body);
  assert.equal(ipArgs.p_limit, 15);
  assert.equal(ipArgs.p_window_seconds, 600);
  assert.equal(calls.some((c) => c.url.includes('/storage/v1/object/')), false);
  assert.equal(calls.some((c) => c.url.includes('generativelanguage.googleapis.com')), false);

  // Project limit denied after auth, before Storage upload or Gemini call
  world.rateLimits = { 'review-voice:project:': { allowed: false, retry_after_seconds: 1800 } };
  calls = [];
  const projBlocked = await voicePost(
    makeFormReq({ projectId: PROJ_ID, versionId: VER_ID, durationSec: '10' }, { token: 'tok-ws-a' })
  );
  assert.equal(projBlocked.status, 429);
  assert.equal(projBlocked.headers.get('Retry-After'), '1800');
  const projCall = calls
    .filter((c) => c.url.includes('/rest/v1/rpc/api_rate_limit_hit'))
    .map((c) => JSON.parse(c.body))
    .find((a) => String(a.p_key).startsWith('review-voice:project:'));
  assert.ok(projCall);
  assert.equal(projCall.p_limit, 40);
  assert.equal(projCall.p_window_seconds, 3600);
  assert.equal(calls.some((c) => c.url.includes('/storage/v1/object/')), false);
  assert.equal(calls.some((c) => c.url.includes('generativelanguage.googleapis.com')), false);
});

test('voice-note Pass 2: audio/x-m4a normalized for Gemini, octet-stream fallback, collaborator auth, and neutral 403 on closed/downgraded feedback', async () => {
  // Safari audio/x-m4a -> sent as audio/mp4 to Gemini
  calls = [];
  const m4aRes = await voicePost(
    makeFormReq(
      { mode: 'transcribe', projectId: PROJ_ID, versionId: VER_ID, durationSec: '6' },
      { token: 'tok-ws-a', audioMime: 'audio/x-m4a' }
    )
  );
  assert.equal(m4aRes.status, 200);
  const m4aBody = await m4aRes.json();
  assert.equal(m4aBody.transcriptionCode, 'ok');
  const gemCall = calls.find((c) => c.url.includes('gemini-3.8-flash'));
  assert.ok(gemCall.body.includes('"mime_type":"audio/mp4"'));

  // application/octet-stream falls back to explicit mimeType field
  const fd = new FormData();
  fd.append('audio', new Blob([Buffer.from('WEBM')], { type: 'application/octet-stream' }), 'note.webm');
  fd.append('mimeType', 'audio/webm');
  fd.append('mode', 'transcribe');
  fd.append('projectId', PROJ_ID);
  fd.append('versionId', VER_ID);
  fd.append('durationSec', '4');
  const octetRes = await voicePost(
    new Request('https://review.test/api/review/voice-note', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-ws-a', 'x-real-ip': '4.4.4.4' },
      body: fd
    })
  );
  assert.equal(octetRes.status, 200);

  // Confirmed collaborator on invited project succeeds; non-invited fails 403
  world.collaborators = [];
  const collabBlocked = await voicePost(
    makeFormReq({ mode: 'transcribe', projectId: PROJ_ID, versionId: VER_ID, durationSec: '5' }, { token: 'tok-collab' })
  );
  assert.equal(collabBlocked.status, 403);

  world.collaborators = [{ email: 'freelancer@ext.test', role: 'freelancer' }];
  const collabOk = await voicePost(
    makeFormReq({ mode: 'transcribe', projectId: PROJ_ID, versionId: VER_ID, durationSec: '5' }, { token: 'tok-collab' })
  );
  assert.equal(collabOk.status, 200);

  // Legacy comments_enabled = false does NOT block guest voice notes; downgraded workspace returns neutral 403
  world.project.comments_enabled = false;
  const legacyGuest = await voicePost(
    makeFormReq({ slug: 'asha-dev', pin: '4821', versionId: VER_ID, durationSec: '5', authorName: 'Asha' })
  );
  assert.equal(legacyGuest.status, 201);

  world.project.comments_enabled = true;
  world.workspace = { plan: 'individual_free', plan_status: 'expired', last_plan_name: 'Studio Pro' };
  const downGuest = await voicePost(
    makeFormReq({ slug: 'asha-dev', pin: '4821', versionId: VER_ID, durationSec: '5', authorName: 'Asha' })
  );
  assert.equal(downGuest.status, 403);
  const downJson = await downGuest.json();
  assert.equal(downJson.feedbackClosed, true);
  assert.equal(/upgrade|billing|plan|downgrad/i.test(downJson.error), false);

  // Guest mode=transcribe without authorName succeeds cleanly (200) and returns transcript + signedUrl
  world.workspace = { plan: 'studio_paid', plan_status: 'active' };
  world.geminiMode = 'ok';
  const txGuest = await voicePost(
    makeFormReq({ mode: 'transcribe', slug: 'asha-dev', pin: '4821', versionId: VER_ID, durationSec: '6' })
  );
  assert.equal(txGuest.status, 200);
  const txJson = await txGuest.json();
  assert.equal(txJson.ok, true);
  assert.equal(txJson.mode, 'transcribe');
  assert.ok(txJson.objectPath.endsWith('.webm'));
  assert.ok(txJson.signedUrl.includes('token=sig123'));
  assert.equal(txJson.transcript, world.geminiTranscript);
});

test('voice-note: parseGeminiTranscriptJson handles native script JSON, pure English, fences, and plain-text fallback', () => {
  const hi = parseGeminiTranscriptJson(JSON.stringify({ original: 'हल्दी का शॉट छोटा करो', english: 'Shorten the Haldi shot' }));
  assert.equal(hi.transcript, 'हल्दी का शॉट छोटा करो');
  assert.equal(hi.transcriptEn, 'Shorten the Haldi shot');

  const fenced = parseGeminiTranscriptJson('```json\n{"original":"C\'est parfait","english":"It is perfect"}\n```');
  assert.equal(fenced.transcript, "C'est parfait");
  assert.equal(fenced.transcriptEn, 'It is perfect');

  const enOnly = parseGeminiTranscriptJson(JSON.stringify({ original: 'Keep this shot', english: 'Keep this shot' }));
  assert.equal(enOnly.transcript, 'Keep this shot');
  assert.equal(enOnly.transcriptEn, '');

  const plain = parseGeminiTranscriptJson('Trim two seconds from intro');
  assert.equal(plain.transcript, 'Trim two seconds from intro');
  assert.equal(plain.transcriptEn, '');
});

test('voice-note: mode=transcribe_only skips storage upload and DB insert and handles Gemini success/failure cleanly', async () => {
  world.geminiMode = 'ok';
  calls = [];
  const res = await voicePost(
    makeFormReq(
      {
        mode: 'transcribe_only',
        projectId: PROJ_ID,
        versionId: VER_ID,
        durationSec: '4.2'
      },
      { token: 'tok-ws-a' }
    )
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'transcribe_only');
  assert.equal(body.transcriptionStatus, 'ok');
  assert.equal(body.transcript, world.geminiTranscript);
  assert.equal(calls.some((c) => c.url.includes('/storage/v1/object/')), false);
  assert.equal(calls.some((c) => c.url.includes('/rest/v1/review_comments') && c.method === 'POST'), false);

  world.geminiMode = 'fail';
  calls = [];
  const failRes = await voicePost(
    makeFormReq(
      {
        mode: 'transcribe_only',
        slug: 'asha-dev',
        pin: '4821',
        versionId: VER_ID,
        durationSec: '4.2'
      }
    )
  );
  assert.equal(failRes.status, 200);
  const failBody = await failRes.json();
  assert.equal(failBody.ok, true);
  assert.equal(failBody.mode, 'transcribe_only');
  assert.equal(failBody.transcriptionStatus, 'failed');
  assert.equal(calls.some((c) => c.url.includes('/storage/v1/object/')), false);
  assert.equal(calls.some((c) => c.url.includes('/rest/v1/review_comments') && c.method === 'POST'), false);
});

test('voice-note: mode=upload_only uploads audio, skips Gemini and DB comment insert, returns signedUrl', async () => {
  calls = [];
  const res = await voicePost(
    makeFormReq(
      {
        mode: 'upload_only',
        slug: 'asha-dev',
        pin: '4821',
        versionId: VER_ID,
        durationSec: '6.5'
      }
    )
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.mode, 'upload_only');
  assert.ok(body.signedUrl.includes('token=sig123'));
  assert.equal(calls.some((c) => c.url.includes('generativelanguage.googleapis.com')), false);
  assert.equal(calls.some((c) => c.url.includes('/rest/v1/review_comments') && c.method === 'POST'), false);
});

test('voice-note: JSON mode=transcribe_only with voiceR2Key fetches from R2 & rejects cross-workspace keys', async () => {
  process.env.R2_ACCOUNT_ID = 'acct-test';
  process.env.R2_ACCESS_KEY_ID = 'key-test';
  process.env.R2_SECRET_ACCESS_KEY = 'sec-test';
  process.env.R2_BUCKET_NAME = 'bucket-test';

  // Reject cross-workspace voiceR2Key (400)
  const badRes = await voicePost(
    new Request('https://review.wedhubhq.com/api/review/voice-note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-ws-a' },
      body: JSON.stringify({
        mode: 'transcribe_only',
        voiceR2Key: 'workspaces/other-ws/voice-notes/evil.webm',
        mimeType: 'audio/webm',
        projectId: PROJ_ID,
        versionId: VER_ID,
        durationSec: 5
      })
    })
  );
  assert.equal(badRes.status, 400);

  // Valid workspace voiceR2Key fetches bytes from R2 and transcribes cleanly
  const validKey = `workspaces/${WS_A}/voice-notes/abc123.webm`;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('r2.cloudflarestorage.com')) {
      return new Response(Buffer.from('WEBM_AUDIO_BYTES'), { status: 200, headers: { 'Content-Type': 'audio/webm' } });
    }
    return origFetch(url, opts);
  };
  try {
    world.geminiMode = 'ok';
    const okRes = await voicePost(
      new Request('https://review.wedhubhq.com/api/review/voice-note', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-ws-a' },
        body: JSON.stringify({
          mode: 'transcribe_only',
          voiceR2Key: validKey,
          mimeType: 'audio/webm;codecs=opus',
          projectId: PROJ_ID,
          versionId: VER_ID,
          durationSec: 5
        })
      })
    );
    assert.equal(okRes.status, 200);
    const okJson = await okRes.json();
    assert.equal(okJson.ok, true);
    assert.equal(okJson.mode, 'transcribe_only');
    assert.equal(okJson.transcriptionStatus, 'ok');
    assert.equal(okJson.transcript, world.geminiTranscript);
  } finally {
    globalThis.fetch = origFetch;
    delete process.env.R2_ACCOUNT_ID;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    delete process.env.R2_BUCKET_NAME;
  }
});
