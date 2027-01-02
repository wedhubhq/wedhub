// Cloudflare Worker: Google Drive API v3 Range streaming proxy & direct Drive -> R2 importer.
// Uses Web Crypto + Fetch only (zero external dependencies; compatible with Workers & Node 22 tests).

const FILE_ID_RE = /^[A-Za-z0-9_-]{10,120}$/;
const VALID_RANGE_RE = /^bytes=\d*-\d*$/i;
const DEFAULT_ALLOWED_ORIGIN = 'https://review.wedhubhq.com';

const ALLOWED_VIDEO_MIMES = new Map([
  ['video/mp4', 'video/mp4'],
  ['video/quicktime', 'video/quicktime'],
  ['video/webm', 'video/webm'],
  ['video/x-m4v', 'video/x-m4v']
]);

const EXT_TO_MIME = new Map([
  ['mp4', 'video/mp4'],
  ['mov', 'video/quicktime'],
  ['webm', 'video/webm'],
  ['m4v', 'video/x-m4v']
]);

function getAllowedOrigin(env) {
  return String(env?.ALLOWED_ORIGIN || DEFAULT_ALLOWED_ORIGIN).trim().replace(/\/+$/, '');
}

function buildCorsHeaders(request, env) {
  const allowedOrigin = getAllowedOrigin(env);
  const reqOrigin = String(request?.headers?.get('origin') || '').trim().replace(/\/+$/, '');
  const origin = reqOrigin === allowedOrigin ? allowedOrigin : allowedOrigin;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Range',
    'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range, Content-Type',
    'Access-Control-Max-Age': '3600',
    Vary: 'Origin'
  };
}

function jsonRes(body, status, request, env) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...buildCorsHeaders(request, env)
    }
  });
}

function base64UrlToBytes(b64u) {
  const str = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = str + '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function constantTimeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b))
  ]);
  const arrA = new Uint8Array(hashA);
  const arrB = new Uint8Array(hashB);
  if (arrA.length !== arrB.length) return false;
  let diff = 0;
  for (let i = 0; i < arrA.length; i += 1) {
    diff |= arrA[i] ^ arrB[i];
  }
  return diff === 0;
}

export async function verifyBearerSecret(authHeader, secret) {
  const cleanSecret = String(secret || '').trim();
  if (!cleanSecret) return false;
  const m = String(authHeader || '').match(/^Bearer\s+(.+)$/i);
  const token = m ? m[1].trim() : '';
  if (!token) return false;
  return await constantTimeEqualStrings(token, cleanSecret);
}

export async function verifyStreamToken(token, secret, nowSec = Math.floor(Date.now() / 1000)) {
  const cleanSecret = String(secret || '').trim();
  const raw = String(token || '').trim();
  if (!cleanSecret || !raw) return { ok: false, error: 'Missing stream token.' };
  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: 'Malformed stream token.' };
  }
  try {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(cleanSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const sigBytes = base64UrlToBytes(parts[1]);
    const valid = await crypto.subtle.verify('HMAC', key, sigBytes, enc.encode(parts[0]));
    if (!valid) return { ok: false, error: 'Invalid stream token signature.' };
    const payloadJson = new TextDecoder().decode(base64UrlToBytes(parts[0]));
    const payload = JSON.parse(payloadJson);
    const fileId = String(payload?.fileId || '').trim();
    const exp = Number(payload?.exp);
    if (!FILE_ID_RE.test(fileId)) return { ok: false, error: 'Invalid file ID in token.' };
    if (!Number.isFinite(exp) || exp < nowSec) return { ok: false, error: 'Stream token expired.' };
    return { ok: true, fileId, exp };
  } catch {
    return { ok: false, error: 'Invalid stream token.' };
  }
}

function sanitizeR2Key(raw = '') {
  const key = String(raw || '').trim();
  if (
    !key ||
    !key.startsWith('workspaces/') ||
    key.includes('..') ||
    key.includes('\\') ||
    key.includes('//') ||
    /%2e|%2f|%5c/i.test(key) ||
    /[\x00-\x1f\x7f]/.test(key)
  ) {
    return '';
  }
  return key;
}

function resolveVideoMime(mimeType = '', fileName = '') {
  const base = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (ALLOWED_VIDEO_MIMES.has(base)) return ALLOWED_VIDEO_MIMES.get(base);
  if (base === 'application/octet-stream' || !base) {
    const ext = String(fileName || '').split('.').pop()?.toLowerCase() || '';
    if (EXT_TO_MIME.has(ext)) return EXT_TO_MIME.get(ext);
  }
  return '';
}

async function classifyDriveError(res) {
  const status = Number(res?.status) || 502;
  let errJson = null;
  try {
    errJson = await res.json();
  } catch {
    errJson = null;
  }
  const reasons = Array.isArray(errJson?.error?.errors)
    ? errJson.error.errors.map((e) => String(e?.reason || '')).join(' ')
    : '';
  const message = String(errJson?.error?.message || '').trim();
  const combined = `${reasons} ${message}`;

  if (
    status === 429 ||
    /downloadQuotaExceeded|rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(combined)
  ) {
    return {
      status: 403,
      code: 'quota_exceeded',
      error: 'Google Drive download quota exceeded for this file.'
    };
  }
  if (status === 404 || status === 403 || status === 401) {
    return {
      status: 404,
      code: 'not_public',
      error: 'Google Drive file is not publicly shared or cannot be downloaded.'
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 502,
    code: 'drive_error',
    error: message || `Google Drive returned HTTP ${status}.`
  };
}

async function handleStream(request, env, fetchImpl) {
  const url = new URL(request.url);
  const apiKey = String(env?.GOOGLE_DRIVE_API_KEY || '').trim();
  const sharedSecret = String(env?.WORKER_SHARED_SECRET || '').trim();
  if (!apiKey || !sharedSecret) {
    return jsonRes({ ok: false, code: 'not_configured', error: 'Worker secrets are not configured.' }, 500, request, env);
  }

  let fileId = '';
  const token = url.searchParams.get('token') || '';
  if (token) {
    const check = await verifyStreamToken(token, sharedSecret);
    if (!check.ok) {
      return jsonRes({ ok: false, code: 'unauthorized', error: check.error }, 401, request, env);
    }
    fileId = check.fileId;
  } else {
    const allowedOrigin = getAllowedOrigin(env);
    const reqOrigin = String(request.headers.get('origin') || '').trim().replace(/\/+$/, '');
    const authed = await verifyBearerSecret(request.headers.get('authorization'), sharedSecret);
    const candidateId = String(url.searchParams.get('fileId') || url.searchParams.get('id') || '').trim();
    if (reqOrigin !== allowedOrigin || !authed || !FILE_ID_RE.test(candidateId)) {
      return jsonRes({ ok: false, code: 'unauthorized', error: 'Valid signed stream token required.' }, 401, request, env);
    }
    fileId = candidateId;
  }

  const incomingRange = String(request.headers.get('range') || '').trim();
  const validRange = VALID_RANGE_RE.test(incomingRange) ? incomingRange : '';
  const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(apiKey)}&supportsAllDrives=true`;

  let upRes;
  try {
    upRes = await fetchImpl(driveUrl, {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: {
        ...(validRange ? { Range: validRange } : {})
      }
    });
  } catch {
    return jsonRes({ ok: false, code: 'drive_unreachable', error: 'Could not reach Google Drive.' }, 502, request, env);
  }

  if (!upRes.ok && upRes.status !== 206) {
    const mapped = await classifyDriveError(upRes);
    return jsonRes({ ok: false, code: mapped.code, error: mapped.error }, mapped.status, request, env);
  }

  const rawCt = String(upRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const contentType = ALLOWED_VIDEO_MIMES.has(rawCt) ? ALLOWED_VIDEO_MIMES.get(rawCt) : 'video/mp4';

  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    ...buildCorsHeaders(request, env)
  });

  const contentRange = upRes.headers.get('content-range');
  if (contentRange) headers.set('Content-Range', contentRange);
  const contentLength = upRes.headers.get('content-length');
  if (contentLength) headers.set('Content-Length', contentLength);

  return new Response(request.method === 'HEAD' ? null : upRes.body, {
    status: upRes.status === 206 ? 206 : 200,
    headers
  });
}

async function handleImport(request, env, fetchImpl) {
  const apiKey = String(env?.GOOGLE_DRIVE_API_KEY || '').trim();
  const sharedSecret = String(env?.WORKER_SHARED_SECRET || '').trim();
  if (!apiKey || !sharedSecret) {
    return jsonRes({ ok: false, code: 'not_configured', error: 'Worker secrets are not configured.' }, 500, request, env);
  }
  if (!env?.R2_BUCKET || typeof env.R2_BUCKET.put !== 'function') {
    return jsonRes({ ok: false, code: 'r2_missing', error: 'R2_BUCKET binding is not configured.' }, 500, request, env);
  }

  const authed = await verifyBearerSecret(request.headers.get('authorization'), sharedSecret);
  if (!authed) {
    return jsonRes({ ok: false, code: 'unauthorized', error: 'Unauthorized.' }, 401, request, env);
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return jsonRes({ ok: false, code: 'invalid_json', error: 'Invalid JSON body.' }, 400, request, env);
  }

  const fileId = String(body?.fileId || '').trim();
  const r2Key = sanitizeR2Key(body?.r2Key || '');
  const maxBytes = Math.floor(Number(body?.maxBytes));

  if (!FILE_ID_RE.test(fileId)) {
    return jsonRes({ ok: false, code: 'invalid_file_id', error: 'Invalid Google Drive file ID.' }, 400, request, env);
  }
  if (!r2Key) {
    return jsonRes({ ok: false, code: 'invalid_r2_key', error: 'Invalid R2 object key.' }, 400, request, env);
  }
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    return jsonRes({ ok: false, code: 'invalid_max_bytes', error: 'Valid maxBytes quota is required.' }, 400, request, env);
  }

  // 1. Fetch Drive metadata first to validate MIME & size before transferring bytes
  const metaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,size,mimeType&supportsAllDrives=true&key=${encodeURIComponent(apiKey)}`;
  let metaRes;
  try {
    metaRes = await fetchImpl(metaUrl, { method: 'GET' });
  } catch {
    return jsonRes({ ok: false, code: 'drive_unreachable', error: 'Could not reach Google Drive metadata API.' }, 502, request, env);
  }

  if (!metaRes.ok) {
    const mapped = await classifyDriveError(metaRes);
    return jsonRes({ ok: false, code: mapped.code, error: mapped.error }, mapped.status, request, env);
  }

  const meta = await metaRes.json().catch(() => ({}));
  const fileName = String(meta?.name || 'video.mp4').trim().slice(0, 200) || 'video.mp4';
  const contentType = resolveVideoMime(meta?.mimeType || '', fileName);
  if (!contentType) {
    return jsonRes(
      { ok: false, code: 'unsupported_type', error: 'Google Drive file must be an MP4, MOV, WebM, or M4V video.' },
      400,
      request,
      env
    );
  }

  const sizeBytes = Math.floor(Number(meta?.size));
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return jsonRes(
      { ok: false, code: 'invalid_size', error: 'Could not determine Google Drive video file size.' },
      400,
      request,
      env
    );
  }
  if (sizeBytes > maxBytes) {
    return jsonRes(
      {
        ok: false,
        code: 'quota_exceeded_storage',
        sizeBytes,
        error: 'This Google Drive video exceeds your remaining storage quota.'
      },
      413,
      request,
      env
    );
  }

  // 2. Stream alt=media directly into R2 without buffering the file in Worker memory
  const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(apiKey)}`;
  let mediaRes;
  try {
    mediaRes = await fetchImpl(mediaUrl, { method: 'GET' });
  } catch {
    return jsonRes({ ok: false, code: 'drive_unreachable', error: 'Could not download video from Google Drive.' }, 502, request, env);
  }

  if (!mediaRes.ok) {
    const mapped = await classifyDriveError(mediaRes);
    return jsonRes({ ok: false, code: mapped.code, error: mapped.error }, mapped.status, request, env);
  }
  if (!mediaRes.body) {
    return jsonRes({ ok: false, code: 'empty_body', error: 'Google Drive returned an empty video stream.' }, 502, request, env);
  }

  let bodyForR2 = mediaRes.body;
  const hasContentLength = Boolean(mediaRes.headers.get('content-length'));
  if (!hasContentLength && typeof FixedLengthStream === 'function') {
    const fixed = new FixedLengthStream(sizeBytes);
    mediaRes.body.pipeTo(fixed.writable).catch(() => {});
    bodyForR2 = fixed.readable;
  }

  try {
    await env.R2_BUCKET.put(r2Key, bodyForR2, {
      httpMetadata: { contentType }
    });
  } catch {
    return jsonRes({ ok: false, code: 'r2_put_failed', error: 'Could not write imported video to R2 storage.' }, 502, request, env);
  }

  return jsonRes({ ok: true, sizeBytes, contentType, fileName, r2Key }, 200, request, env);
}

export default {
  async fetch(request, env, _ctx, fetchImpl = fetch) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: buildCorsHeaders(request, env) });
    }

    const url = new URL(request.url);
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/stream') {
      return await handleStream(request, env, fetchImpl);
    }
    if (request.method === 'POST' && url.pathname === '/import') {
      return await handleImport(request, env, fetchImpl);
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonRes({ ok: true }, 200, request, env);
    }
    return jsonRes({ ok: false, error: 'Not found.' }, 404, request, env);
  }
};
