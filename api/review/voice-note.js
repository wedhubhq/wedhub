import crypto from 'node:crypto';
import { checkRateLimit, jsonResponse } from '../_lib/curatorAuth.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_GUEST_ROLES = new Set(['couple', 'client', 'guest']);
const ALLOWED_VISIBILITIES = new Set(['public', 'team_only']);
const VOICE_BUCKET = 'review-voice-notes';
const VOICE_SIGN_TTL_SECONDS = 3600;
const MAX_VOICE_BYTES = 5 * 1024 * 1024;
const GEMINI_TIMEOUT_MS = 15000;

const ALLOWED_AUDIO_MIMES = new Map([
  ['audio/webm', 'webm'],
  ['audio/ogg', 'ogg'],
  ['audio/mp4', 'm4a'],
  ['audio/x-m4a', 'm4a'],
  ['audio/aac', 'aac'],
  ['audio/mpeg', 'mp3'],
  ['audio/wav', 'wav']
]);

function readConfig() {
  return {
    supabaseUrl: String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    publishableKey: String(process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim(),
    serviceKey: String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    geminiPaidKey: String(process.env.GEMINI_API_KEY_PAID || '').trim(),
    geminiFreeKey: String(process.env.GEMINI_API_KEY || '').trim()
  };
}

function getClientIp(request) {
  return (
    request.headers.get('x-real-ip') ||
    (request.headers.get('x-vercel-forwarded-for') || '').split(',')[0].trim() ||
    request.headers.get('cf-connecting-ip') ||
    'unknown'
  );
}

function getBearerToken(request) {
  const header = request.headers.get('authorization') || '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

function visitorHash(slug, ip) {
  return crypto.createHash('sha256').update(`${slug}:${ip}`).digest('hex');
}

function adminHeaders(serviceKey, extra = {}) {
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: 'application/json',
    ...extra
  };
}

function normalizeAudioMime(rawMime = '') {
  const base = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (base === 'audio/wave' || base === 'audio/x-wav') return 'audio/wav';
  if (base === 'audio/mp3') return 'audio/mpeg';
  if (base === 'video/mp4') return 'audio/mp4';
  if (base === 'video/webm') return 'audio/webm';
  return ALLOWED_AUDIO_MIMES.has(base) ? base : '';
}

function encodeStoragePath(objectPath = '') {
  return String(objectPath || '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function restGet(config, path) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    headers: adminHeaders(config.serviceKey)
  });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  return { ok: true, status: res.status, data: await res.json().catch(() => null) };
}

async function restRpc(config, fnName, args = {}) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    headers: adminHeaders(config.serviceKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(args)
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
}

async function restInsert(config, table, row) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${table}`, {
    method: 'POST',
    headers: adminHeaders(config.serviceKey, {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    }),
    body: JSON.stringify(row)
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
}

function isProjectExpired(project) {
  if (!project?.expires_at) return false;
  const expMs = new Date(project.expires_at).getTime();
  return Number.isFinite(expMs) && expMs < Date.now();
}

async function parsePayload(request) {
  const contentType = String(request.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('multipart/form-data')) {
    const fd = await request.formData();
    const audioField = fd.get('audio');
    if (!audioField || typeof audioField.arrayBuffer !== 'function') {
      return { error: 'Missing audio file.', status: 400 };
    }
    const ab = await audioField.arrayBuffer();
    const buffer = Buffer.from(ab);
    const rawMime = String(audioField.type || fd.get('mimeType') || '').trim();
    return {
      mode: String(fd.get('mode') || '').trim().toLowerCase(),
      buffer,
      rawMime,
      projectId: String(fd.get('projectId') || '').trim(),
      slug: String(fd.get('slug') || '').trim(),
      pin: String(fd.get('pin') ?? '').trim(),
      versionId: String(fd.get('versionId') || '').trim(),
      parentId: String(fd.get('parentId') || '').trim() || null,
      timecodeSeconds: fd.get('timecodeSeconds'),
      durationSec: fd.get('durationSec'),
      visibility: String(fd.get('visibility') || 'public').trim().toLowerCase(),
      authorName: String(fd.get('authorName') || '').trim().slice(0, 120),
      authorRole: String(fd.get('authorRole') || 'couple').trim().toLowerCase(),
      guestEmail: String(fd.get('guestEmail') || '').trim().slice(0, 200),
      caption: String(fd.get('caption') || '').trim().slice(0, 1000)
    };
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return { error: 'Invalid request body.', status: 400 };
  }
  const b64 = String(body?.audioBase64 || '').trim().replace(/^data:[^;]+;base64,/, '');
  if (!b64) return { error: 'Missing audioBase64 payload.', status: 400 };
  let buffer;
  try {
    buffer = Buffer.from(b64, 'base64');
  } catch {
    return { error: 'Invalid base64 audio data.', status: 400 };
  }
  return {
    mode: String(body?.mode || '').trim().toLowerCase(),
    buffer,
    rawMime: String(body?.mimeType || '').trim(),
    projectId: String(body?.projectId || '').trim(),
    slug: String(body?.slug || '').trim(),
    pin: String(body?.pin ?? '').trim(),
    versionId: String(body?.versionId || '').trim(),
    parentId: body?.parentId ? String(body.parentId).trim() : null,
    timecodeSeconds: body?.timecodeSeconds,
    durationSec: body?.durationSec,
    visibility: String(body?.visibility || 'public').trim().toLowerCase(),
    authorName: String(body?.authorName || '').trim().slice(0, 120),
    authorRole: String(body?.authorRole || 'couple').trim().toLowerCase(),
    guestEmail: String(body?.guestEmail || '').trim().slice(0, 200),
    caption: String(body?.caption || '').trim().slice(0, 1000)
  };
}

async function uploadAndSignVoiceNote(config, objectPath, buffer, mimeType) {
  const encoded = encodeStoragePath(objectPath);
  const uploadRes = await fetch(`${config.supabaseUrl}/storage/v1/object/${VOICE_BUCKET}/${encoded}`, {
    method: 'POST',
    headers: adminHeaders(config.serviceKey, {
      'Content-Type': mimeType,
      'x-upsert': 'false'
    }),
    body: buffer
  });
  if (!uploadRes.ok) {
    return { ok: false, error: 'Could not store voice note audio.' };
  }

  let signedUrl = '';
  try {
    const signRes = await fetch(`${config.supabaseUrl}/storage/v1/object/sign/${VOICE_BUCKET}/${encoded}`, {
      method: 'POST',
      headers: adminHeaders(config.serviceKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ expiresIn: VOICE_SIGN_TTL_SECONDS })
    });
    if (signRes.ok) {
      const data = await signRes.json().catch(() => null);
      const rawSigned = data?.signedURL || data?.signedUrl || '';
      if (rawSigned) {
        if (/^https?:\/\//i.test(rawSigned)) {
          signedUrl = rawSigned;
        } else {
          const prefix = rawSigned.startsWith('/storage/v1') ? '' : '/storage/v1';
          signedUrl = `${config.supabaseUrl}${prefix}${rawSigned.startsWith('/') ? '' : '/'}${rawSigned}`;
        }
      }
    }
  } catch {
    signedUrl = '';
  }

  return { ok: true, signedUrl };
}

function buildTranscriptionPrompt({ projectTitle = '', coupleNames = '' } = {}) {
  const hints = ['Haldi', 'Sangeet', 'Baraat', 'Pheras', 'Vidaai', 'Mehndi', 'Reception', 'Highlight', 'Teaser'];
  if (coupleNames) hints.unshift(coupleNames);
  if (projectTitle) hints.push(projectTitle);
  return (
    'Transcribe this wedding film review voice note accurately. ' +
    'Speakers may switch between English, Hinglish, Hindi, and Marathi. ' +
    'Preserve Indian names and wedding terms faithfully in Roman script (matching the speaker language naturally). ' +
    `Context terms: ${hints.join(', ')}. ` +
    'Return ONLY the plain transcript text with no preamble, labels, or markdown.'
  );
}

async function transcribeWithGemini(config, buffer, mimeType, context) {
  const keys = [config.geminiPaidKey, config.geminiFreeKey].filter(Boolean);
  if (!keys.length) return { status: 'skipped', transcript: '', error: 'Gemini API key is not configured.' };

  const uniqueKeys = [...new Set(keys)];
  const prompt = buildTranscriptionPrompt(context);
  const b64 = buffer.toString('base64');
  let lastError = '';

  for (let i = 0; i < uniqueKeys.length; i++) {
    const key = uniqueKeys[i];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: prompt },
                  { inline_data: { mime_type: mimeType, data: b64 } }
                ]
              }
            ],
            generationConfig: { temperature: 0.1 }
          })
        }
      );
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const text = String(
          data?.candidates?.[0]?.content?.parts
            ?.map((p) => p?.text || '')
            .join(' ') || ''
        )
          .trim()
          .slice(0, 4000);
        if (text) return { status: 'ok', transcript: text, error: '' };
        const reason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || 'empty';
        lastError = `Empty transcript (${reason})`;
        console.warn(`[review/voice-note] gemini empty transcript on key #${i + 1}: ${reason}`);
        continue;
      }
      const errJson = await res.json().catch(() => null);
      const safeDetail = String(errJson?.error?.message || '').slice(0, 120);
      lastError = `HTTP ${res.status}${safeDetail ? `: ${safeDetail}` : ''}`;
      console.warn(`[review/voice-note] gemini failed on key #${i + 1}: ${lastError}`);
      // Try next configured key on ANY non-ok response (invalid/restricted key, quota, or 5xx)
    } catch (err) {
      const isAbort = err?.name === 'AbortError';
      lastError = isAbort ? 'Transcription timed out' : String(err?.message || 'Network error').slice(0, 120);
      console.warn(`[review/voice-note] gemini exception on key #${i + 1}: ${lastError}`);
    } finally {
      clearTimeout(timer);
    }
  }

  return { status: 'failed', transcript: '', error: lastError || 'Transcription failed.' };
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      Allow: 'POST, OPTIONS',
      'Cache-Control': 'no-store'
    }
  });
}

export async function POST(request) {
  const config = readConfig();
  if (!config.supabaseUrl || !config.serviceKey) {
    return jsonResponse({ ok: false, error: 'Service is not configured.' }, 500);
  }

  const ip = getClientIp(request);
  const ipRl = await checkRateLimit(`review-voice:ip:${ip}`, 15, 600, config);
  if (!ipRl.allowed) {
    return jsonResponse({ ok: false, error: 'Too many voice note uploads. Please slow down.' }, 429, {
      'Retry-After': String(ipRl.retryAfterSeconds)
    });
  }

  let payload;
  try {
    payload = await parsePayload(request);
  } catch {
    return jsonResponse({ ok: false, error: 'Could not read voice note upload.' }, 400);
  }
  if (payload.error) return jsonResponse({ ok: false, error: payload.error }, payload.status || 400);

  // Audio size & MIME validation before spending auth/AI calls
  if (!payload.buffer || payload.buffer.length === 0) {
    return jsonResponse({ ok: false, error: 'Recorded audio is empty.' }, 400);
  }
  if (payload.buffer.length > MAX_VOICE_BYTES) {
    return jsonResponse({ ok: false, error: 'Voice note exceeds the 5 MB limit.' }, 413);
  }
  const mimeType = normalizeAudioMime(payload.rawMime);
  if (!mimeType) {
    return jsonResponse({ ok: false, error: 'Unsupported audio format.' }, 400);
  }
  const ext = ALLOWED_AUDIO_MIMES.get(mimeType);

  const durationSec = Number(payload.durationSec);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return jsonResponse({ ok: false, error: 'Invalid voice note duration.' }, 400);
  }
  if (!UUID_RE.test(payload.versionId)) {
    return jsonResponse({ ok: false, error: 'Valid versionId is required.' }, 400);
  }

  let timecodeSeconds = null;
  if (payload.timecodeSeconds !== null && payload.timecodeSeconds !== undefined && String(payload.timecodeSeconds).trim() !== '') {
    const parsedTc = Number(payload.timecodeSeconds);
    if (!Number.isFinite(parsedTc) || parsedTc < 0 || parsedTc > 864000) {
      return jsonResponse({ ok: false, error: 'Invalid timecode value.' }, 400);
    }
    timecodeSeconds = Number(parsedTc.toFixed(3));
  }

  try {
    const token = getBearerToken(request);
    let project = null;
    let author = null;
    let isGuest = false;
    let isTeamView = true;

    if (token) {
      // Path A: Authenticated studio member Bearer JWT
      if (!config.publishableKey) {
        return jsonResponse({ ok: false, error: 'Auth service is not configured.' }, 500);
      }
      const userRes = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
        headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}` }
      }).catch(() => null);
      if (!userRes || !userRes.ok) {
        return jsonResponse({ ok: false, error: 'Your login has expired. Please sign in again.' }, 401);
      }
      const user = await userRes.json().catch(() => null);
      if (!user?.id) return jsonResponse({ ok: false, error: 'Invalid session.' }, 401);

      const profRes = await restGet(
        config,
        `profiles?id=eq.${encodeURIComponent(user.id)}&select=id,name,email,role,workspace_id&limit=1`
      );
      const profile = Array.isArray(profRes.data) ? profRes.data[0] : null;
      if (!profile?.workspace_id) {
        return jsonResponse({ ok: false, error: 'Workspace profile not found.' }, 403);
      }

      const projFilter = payload.projectId && UUID_RE.test(payload.projectId)
        ? `id=eq.${encodeURIComponent(payload.projectId)}`
        : payload.slug
          ? `slug=eq.${encodeURIComponent(payload.slug)}`
          : '';
      if (!projFilter) {
        return jsonResponse({ ok: false, error: 'projectId or slug is required.' }, 400);
      }
      const projRes = await restGet(
        config,
        `review_projects?${projFilter}&select=id,workspace_id,slug,title,couple_id,share_role,expires_at,max_voice_note_seconds&limit=1`
      );
      project = Array.isArray(projRes.data) ? projRes.data[0] : null;
      if (!project) return jsonResponse({ ok: false, error: 'Review project not found.' }, 404);
      if (project.workspace_id !== profile.workspace_id) {
        return jsonResponse({ ok: false, error: 'Not authorized for this project.' }, 403);
      }

      author = {
        author_user_id: profile.id,
        author_name: String(profile.name || profile.email || 'Studio').slice(0, 120),
        author_role: profile.role === 'studio_editor' ? 'studio_editor' : 'studio_admin',
        author_type: 'team',
        guest_name: '',
        guest_email: ''
      };
    } else {
      // Path B: Public guest/couple PIN auth
      isGuest = true;
      if (!payload.slug || payload.slug.length > 160) {
        return jsonResponse({ ok: false, error: 'Missing or invalid review slug.' }, 400);
      }
      if (!payload.authorName) {
        return jsonResponse({ ok: false, error: 'Please enter your name.' }, 400);
      }
      if (payload.guestEmail && !EMAIL_RE.test(payload.guestEmail)) {
        return jsonResponse({ ok: false, error: 'Please enter a valid email address or leave it blank.' }, 400);
      }

      const rpc = await restRpc(config, 'verify_review_project_pin', {
        p_slug: payload.slug,
        p_pin: payload.pin,
        p_visitor: visitorHash(payload.slug, ip)
      });
      if (!rpc.ok || !rpc.data) {
        return jsonResponse({ ok: false, error: 'Could not verify PIN right now.' }, 500);
      }
      const check = rpc.data;
      if (check.expired) {
        return jsonResponse({ ok: false, expired: true, error: check.error || 'This review link has expired.' }, 410);
      }
      if (check.locked) {
        return jsonResponse(
          { ok: false, locked: true, scope: check.scope || 'visitor', error: check.error || 'Too many attempts.' },
          429,
          { 'Retry-After': String(Number(check.retry_after_seconds) || 900) }
        );
      }
      if (!check.ok) {
        const isNotFound = check.error === 'Project not found';
        return jsonResponse({ ok: false, error: check.error || 'Incorrect PIN.' }, isNotFound ? 404 : 401);
      }

      const projRes = await restGet(
        config,
        `review_projects?slug=eq.${encodeURIComponent(payload.slug)}&select=id,workspace_id,slug,title,couple_id,share_role,expires_at,max_voice_note_seconds&limit=1`
      );
      project = Array.isArray(projRes.data) ? projRes.data[0] : null;
      if (!project) return jsonResponse({ ok: false, error: 'Review project not found.' }, 404);
      if (isProjectExpired(project)) {
        return jsonResponse({ ok: false, expired: true, error: 'This review link has expired.' }, 410);
      }

      isTeamView = project.share_role === 'team_view';
      author = {
        author_user_id: null,
        author_name: payload.authorName,
        author_role: ALLOWED_GUEST_ROLES.has(payload.authorRole) ? payload.authorRole : 'couple',
        author_type: 'guest',
        guest_name: payload.authorName,
        guest_email: payload.guestEmail
      };
    }

    // Per-project shared rate limit (40/hr) before Storage upload or paid Gemini transcription
    const projRl = await checkRateLimit(`review-voice:project:${project.id}`, 40, 3600, config);
    if (!projRl.allowed) {
      return jsonResponse(
        { ok: false, error: 'Voice note hourly limit reached for this project. Please try again later.' },
        429,
        { 'Retry-After': String(projRl.retryAfterSeconds) }
      );
    }

    // Enforce project voice duration cap
    const maxSec = Math.max(10, Math.min(300, Number(project.max_voice_note_seconds) || 60));
    if (durationSec > maxSec + 1.5) {
      return jsonResponse({ ok: false, error: `Voice note must be ${maxSec} seconds or shorter.` }, 400);
    }
    const clampedDuration = Number(Math.min(maxSec, durationSec).toFixed(2));

    // Verify version belongs to project
    const verCheck = await restGet(
      config,
      `review_versions?id=eq.${encodeURIComponent(payload.versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id&limit=1`
    );
    if (!verCheck.ok || !Array.isArray(verCheck.data) || !verCheck.data[0]) {
      return jsonResponse({ ok: false, error: 'Review version not found for this project.' }, 404);
    }

    let visibility = isTeamView && ALLOWED_VISIBILITIES.has(payload.visibility) ? payload.visibility : 'public';
    if (payload.parentId) {
      if (!UUID_RE.test(payload.parentId)) {
        return jsonResponse({ ok: false, error: 'Invalid parentId.' }, 400);
      }
      const parentCheck = await restGet(
        config,
        `review_comments?id=eq.${encodeURIComponent(payload.parentId)}&version_id=eq.${encodeURIComponent(payload.versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id,visibility&limit=1`
      );
      const parentRow = Array.isArray(parentCheck.data) ? parentCheck.data[0] : null;
      if (!parentCheck.ok || !parentRow) {
        return jsonResponse({ ok: false, error: 'Parent comment not found.' }, 404);
      }
      if (isGuest && !isTeamView && parentRow.visibility === 'team_only') {
        return jsonResponse({ ok: false, error: 'Parent comment not found.' }, 404);
      }
      if (parentRow.visibility === 'team_only') visibility = 'team_only';
    }

    // Upload audio to private review-voice-notes bucket
    const objectPath = `${project.workspace_id}/${project.id}/${payload.versionId}/${crypto.randomUUID()}.${ext}`;
    const uploaded = await uploadAndSignVoiceNote(config, objectPath, payload.buffer, mimeType);
    if (!uploaded.ok) {
      return jsonResponse({ ok: false, error: uploaded.error }, 500);
    }

    // Optional couple name context for Gemini 2.5 Flash Hinglish/Marathi transcription
    let coupleNames = '';
    if (project.couple_id) {
      const cplRes = await restGet(
        config,
        `couples?id=eq.${encodeURIComponent(project.couple_id)}&select=names&limit=1`
      );
      coupleNames = Array.isArray(cplRes.data) ? cplRes.data[0]?.names || '' : '';
    }

    const tx = await transcribeWithGemini(config, payload.buffer, mimeType, {
      projectTitle: project.title || '',
      coupleNames
    });

    // Unified composer mode: upload + transcribe only (client saves comment on single Post click)
    if (payload.mode === 'transcribe') {
      return jsonResponse(
        {
          ok: true,
          mode: 'transcribe',
          objectPath,
          durationSec: clampedDuration,
          signedUrl: uploaded.signedUrl || '',
          transcript: tx.transcript,
          transcriptionStatus: tx.status,
          ...(tx.error ? { transcriptionError: tx.error } : {})
        },
        200
      );
    }

    const combinedBody = tx.transcript
      ? (payload.caption ? `${payload.caption}\n${tx.transcript}` : tx.transcript).slice(0, 4000)
      : payload.caption;

    const ins = await restInsert(config, 'review_comments', {
      version_id: payload.versionId,
      project_id: project.id,
      workspace_id: project.workspace_id,
      parent_id: payload.parentId,
      timecode_seconds: payload.parentId ? null : timecodeSeconds,
      ...author,
      visibility,
      body: combinedBody,
      voice_note_url: objectPath,
      voice_note_duration_sec: clampedDuration,
      voice_note_transcript: tx.transcript
    });

    if (!ins.ok || !Array.isArray(ins.data) || !ins.data[0]) {
      return jsonResponse({ ok: false, error: 'Could not save voice note comment.' }, 500);
    }

    const saved = ins.data[0];
    return jsonResponse(
      {
        ok: true,
        transcriptionStatus: tx.status,
        ...(tx.error ? { transcriptionError: tx.error } : {}),
        comment: {
          ...saved,
          ...(uploaded.signedUrl ? { voice_note_signed_url: uploaded.signedUrl } : {})
        }
      },
      201
    );
  } catch (err) {
    console.error('[review/voice-note] POST error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Could not process voice note.' }, 500);
  }
}
