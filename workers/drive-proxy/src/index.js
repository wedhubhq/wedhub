// Cloudflare Worker: Google Drive API v3 bounded Range streaming proxy.
// Uses Web Crypto + Fetch only (zero external dependencies; compatible with Workers & Node 22 tests).

const FILE_ID_RE = /^[A-Za-z0-9_-]{10,120}$/;
const VALID_RANGE_RE = /^bytes=(\d*)-(\d*)$/i;
const DEFAULT_ALLOWED_ORIGIN = 'https://review.wedhubhq.com';
const STREAM_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB bounded chunks avoid Drive API v3 open-ended 403s
const STREAM_MAX_PASS_THROUGH_BYTES = 16 * 1024 * 1024; // 16 MB max direct Range pass-through
const RETRY_DELAYS_MS = [250, 600, 1200];
const STREAM_CACHE_ORIGIN = 'https://drive-stream-cache.internal';
const STREAM_CACHE_TTL_SECONDS = 1800;

const ALLOWED_VIDEO_MIMES = new Map([
  ['video/mp4', 'video/mp4'],
  ['video/quicktime', 'video/quicktime'],
  ['video/webm', 'video/webm'],
  ['video/x-m4v', 'video/x-m4v']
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
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

async function verifySignedPayload(token, secret, label, nowSec = Math.floor(Date.now() / 1000)) {
  const cleanSecret = String(secret || '').trim();
  const raw = String(token || '').trim();
  if (!cleanSecret || !raw) return { ok: false, error: `Missing ${label} token.` };
  const parts = raw.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: `Malformed ${label} token.` };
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
    if (!valid) return { ok: false, error: `Invalid ${label} token signature.` };
    const payloadJson = new TextDecoder().decode(base64UrlToBytes(parts[0]));
    const payload = JSON.parse(payloadJson);
    const exp = Number(payload?.exp);
    if (!Number.isFinite(exp) || exp < nowSec) return { ok: false, error: `${label} token expired.` };
    return { ok: true, payload, exp };
  } catch {
    return { ok: false, error: `Invalid ${label} token.` };
  }
}

export async function verifyStreamToken(token, secret, nowSec = Math.floor(Date.now() / 1000)) {
  const res = await verifySignedPayload(token, secret, 'Stream', nowSec);
  if (!res.ok) return res;
  const fileId = String(res.payload?.fileId || '').trim();
  if (!FILE_ID_RE.test(fileId)) return { ok: false, error: 'Invalid file ID in token.' };
  return { ok: true, fileId, exp: res.exp };
}

export function normalizeBoundedRange(rawRange = '', maxChunkBytes = STREAM_CHUNK_BYTES) {
  const chunk = Math.max(1, Math.floor(Number(maxChunkBytes) || STREAM_CHUNK_BYTES));
  const trimmed = String(rawRange || '').trim();
  if (!trimmed) return `bytes=0-${chunk - 1}`;
  const m = trimmed.match(VALID_RANGE_RE);
  if (!m) return `bytes=0-${chunk - 1}`;
  const startRaw = m[1];
  const endRaw = m[2];
  // Leave suffix ranges (e.g. bytes=-512) untouched.
  if (!startRaw && endRaw) return `bytes=-${endRaw}`;
  if (!startRaw && !endRaw) return `bytes=0-${chunk - 1}`;
  const start = Number(startRaw);
  if (!Number.isFinite(start) || start < 0) return `bytes=0-${chunk - 1}`;
  if (!endRaw) return `bytes=${start}-${start + chunk - 1}`;
  const end = Number(endRaw);
  if (!Number.isFinite(end) || end < start) return `bytes=${start}-${start + chunk - 1}`;
  if (end - start + 1 > STREAM_MAX_PASS_THROUGH_BYTES) {
    return `bytes=${start}-${start + chunk - 1}`;
  }
  return `bytes=${start}-${end}`;
}

function mapDriveErrorJson(status, errJson) {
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
      reason: reasons.trim() || 'quotaExceeded',
      retryable: true,
      error: 'Google Drive download quota exceeded for this file.'
    };
  }
  if (status === 404 || status === 403 || status === 401) {
    return {
      status: 404,
      code: 'not_public',
      reason: reasons.trim() || `http_${status}`,
      retryable: false,
      error: 'Google Drive file is not publicly shared or cannot be downloaded.'
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 502,
    code: 'drive_error',
    reason: reasons.trim() || `http_${status}`,
    retryable: status >= 500,
    error: message || `Google Drive returned HTTP ${status}.`
  };
}

async function classifyDriveError(res) {
  const status = Number(res?.status) || 502;
  let errJson = null;
  try {
    errJson = await res.json();
  } catch {
    errJson = null;
  }
  return mapDriveErrorJson(status, errJson);
}

export async function fetchDriveWithRetry(
  url,
  init = {},
  fetchImpl = fetch,
  maxAttempts = 4,
  retryDelaysMs = RETRY_DELAYS_MS
) {
  const attempts = Math.max(1, Math.floor(Number(maxAttempts) || 4));
  const delays = Array.isArray(retryDelaysMs) && retryDelaysMs.length ? retryDelaysMs : RETRY_DELAYS_MS;
  let lastMapped = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let res;
    try {
      res = await fetchImpl(url, init);
    } catch {
      lastMapped = {
        status: 502,
        code: 'drive_unreachable',
        reason: 'network_error',
        retryable: true,
        error: 'Could not reach Google Drive.'
      };
      if (attempt < attempts - 1) {
        const delay = delays[Math.min(attempt, delays.length - 1)] || 1200;
        await sleep(delay);
        continue;
      }
      return { res: null, error: lastMapped };
    }

    if (res.ok || res.status === 206) {
      return { res, error: null };
    }

    const mapped = await classifyDriveError(res);
    lastMapped = mapped;

    const shouldRetry =
      attempt < attempts - 1 &&
      (mapped.retryable || res.status === 429 || res.status >= 500);
    if (!shouldRetry) {
      return { res: null, error: mapped };
    }

    const delay = delays[Math.min(attempt, delays.length - 1)] || 1200;
    await sleep(delay);
  }

  return { res: null, error: lastMapped };
}

function getEdgeCache() {
  try {
    if (typeof caches !== 'undefined' && caches?.default) return caches.default;
  } catch {
    // Edge Cache API unavailable (e.g., local Node unit tests)
  }
  return null;
}

function buildStreamCacheKey(fileId, effectiveRange) {
  return new Request(
    `${STREAM_CACHE_ORIGIN}/${encodeURIComponent(fileId)}?r=${encodeURIComponent(effectiveRange)}`,
    { method: 'GET' }
  );
}

function parseContentLengthFromRange(contentRange = '') {
  const m = String(contentRange || '').match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
  if (!m) return 0;
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return end - start + 1;
}

async function handleStream(request, env, ctx, fetchImpl) {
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

  const effectiveRange = normalizeBoundedRange(request.headers.get('range') || '', STREAM_CHUNK_BYTES);
  const edgeCache = getEdgeCache();
  const cacheKey = edgeCache ? buildStreamCacheKey(fileId, effectiveRange) : null;

  if (edgeCache && cacheKey && request.method === 'GET') {
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const cachedCt = cached.headers.get('x-content-type') || 'video/mp4';
        const cachedCr = cached.headers.get('x-content-range') || '';
        const cachedLen = cached.headers.get('content-length') || '';
        const hitHeaders = new Headers({
          'Accept-Ranges': 'bytes',
          'Content-Type': cachedCt,
          'Cache-Control': 'private, max-age=300',
          'X-Content-Type-Options': 'nosniff',
          'X-Stream-Cache': 'HIT',
          ...buildCorsHeaders(request, env)
        });
        if (cachedCr) hitHeaders.set('Content-Range', cachedCr);
        if (cachedLen) hitHeaders.set('Content-Length', cachedLen);
        return new Response(cached.body, {
          status: cachedCr ? 206 : 200,
          headers: hitHeaders
        });
      }
    } catch {
      // Cache lookup failure must never break streaming
    }
  }

  const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(apiKey)}&supportsAllDrives=true`;
  const { res: upRes, error: driveErr } = await fetchDriveWithRetry(
    driveUrl,
    {
      method: request.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: { Range: effectiveRange }
    },
    fetchImpl,
    4
  );

  if (!upRes) {
    const mapped = driveErr || {
      status: 502,
      code: 'drive_unreachable',
      error: 'Could not reach Google Drive.'
    };
    return jsonRes(
      { ok: false, code: mapped.code, reason: mapped.reason, error: mapped.error },
      mapped.status,
      request,
      env
    );
  }

  const rawCt = String(upRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const contentType = ALLOWED_VIDEO_MIMES.has(rawCt) ? ALLOWED_VIDEO_MIMES.get(rawCt) : 'video/mp4';
  const contentRange = upRes.headers.get('content-range') || '';
  const contentLength = upRes.headers.get('content-length') || '';

  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    ...buildCorsHeaders(request, env)
  });
  if (contentRange) headers.set('Content-Range', contentRange);
  if (contentLength) headers.set('Content-Length', contentLength);

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: upRes.status === 206 ? 206 : 200,
      headers
    });
  }

  let responseBody = upRes.body;
  if (edgeCache && cacheKey && responseBody && (upRes.status === 200 || upRes.status === 206)) {
    const spanLen = Number(contentLength) || parseContentLengthFromRange(contentRange);
    if (spanLen > 0 && spanLen <= STREAM_MAX_PASS_THROUGH_BYTES && typeof responseBody.tee === 'function') {
      try {
        const [clientStream, cacheStream] = responseBody.tee();
        responseBody = clientStream;
        const cacheHeaders = new Headers({
          'Content-Type': contentType,
          'Cache-Control': `public, max-age=${STREAM_CACHE_TTL_SECONDS}`,
          'X-Content-Type': contentType,
          'Content-Length': String(spanLen)
        });
        if (contentRange) cacheHeaders.set('X-Content-Range', contentRange);
        // Store as 200 because Cloudflare Cache API rejects 206 responses.
        const cachePromise = edgeCache
          .put(cacheKey, new Response(cacheStream, { status: 200, headers: cacheHeaders }))
          .catch(() => {});
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(cachePromise);
      } catch {
        // Ignore tee/cache failures and stream directly to client
      }
    }
  }

  return new Response(responseBody, {
    status: upRes.status === 206 ? 206 : 200,
    headers
  });
}

export default {
  async fetch(request, env, ctx, fetchImpl = fetch) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: buildCorsHeaders(request, env) });
    }

    const url = new URL(request.url);
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/stream') {
      return await handleStream(request, env, ctx, fetchImpl);
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonRes({ ok: true }, 200, request, env);
    }
    return jsonRes({ ok: false, error: 'Not found.' }, 404, request, env);
  }
};
