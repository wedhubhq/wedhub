// Edge-runtime Range-capable Google Drive streaming proxy for review.wedhubhq.com.
// Streams upstream Drive video bytes directly via Web ReadableStream passthrough
// (no Node buffers, no 2 MB serverless cap, runs at the nearest edge PoP).
// Parses Google's HTML virus-scan interstitial for large (>100MB) files.
export const config = { runtime: 'edge' };

const FILE_ID_RE = /^[a-zA-Z0-9_-]{10,80}$/;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 min
const MAX_CACHE_ENTRIES = 100;
const UPSTREAM_TIMEOUT_MS = 15000;
const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const urlCache = new Map();

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders
    }
  });
}

export function resetDriveStreamCacheForTesting() {
  urlCache.clear();
}

function isAllowedGoogleHost(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'drive.google.com' ||
      host === 'drive.usercontent.google.com' ||
      host.endsWith('.googleusercontent.com') ||
      host.endsWith('.google.com')
    );
  } catch {
    return false;
  }
}

function decodeHtmlAttr(val = '') {
  return String(val || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractSetCookies(headers, existing = '') {
  const pairs = new Map();
  if (existing) {
    for (const part of String(existing).split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) pairs.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
  }
  const rawList =
    typeof headers?.getSetCookie === 'function'
      ? headers.getSetCookie()
      : headers?.get?.('set-cookie')
        ? [headers.get('set-cookie')]
        : [];
  for (const raw of rawList) {
    const firstSeg = String(raw || '').split(';')[0].trim();
    const idx = firstSeg.indexOf('=');
    if (idx > 0) pairs.set(firstSeg.slice(0, idx).trim(), firstSeg.slice(idx + 1).trim());
  }
  return Array.from(pairs.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function normalizeVideoMime(rawMime = '') {
  const base = String(rawMime || '').split(';')[0].trim().toLowerCase();
  if (base.startsWith('video/')) return base;
  return 'video/mp4';
}

function parseContentRangeTotal(contentRange = '') {
  const m = String(contentRange || '').match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
  if (!m) return null;
  return {
    start: Number(m[1]),
    end: Number(m[2]),
    total: m[3] === '*' ? null : Number(m[3])
  };
}

/**
 * Pure HTML parser for Google Drive's large-file virus-scan confirmation page.
 * Extracts <form action="..."> hidden inputs (id, export, confirm, uuid, at) or confirm links.
 */
export function parseDriveInterstitialHtml(html = '', baseUrl = 'https://drive.usercontent.google.com/download') {
  const src = String(html || '');
  if (!src) return '';

  const formMatch =
    src.match(/<form[^>]*id=["']download-form["'][^>]*>([\s\S]*?)<\/form>/i) ||
    src.match(/<form[^>]*action=["'][^"']*download[^"']*["'][^>]*>([\s\S]*?)<\/form>/i);

  if (formMatch) {
    const formOpenTag = formMatch[0].match(/<form[^>]*>/i)?.[0] || '';
    const actionMatch = formOpenTag.match(/action=["']([^"']+)["']/i);
    const rawAction = actionMatch ? decodeHtmlAttr(actionMatch[1]) : baseUrl;
    let target;
    try {
      target = new URL(rawAction, baseUrl);
    } catch {
      return '';
    }
    const inputRe = /<input[^>]*>/gi;
    let inp;
    while ((inp = inputRe.exec(formMatch[1])) !== null) {
      const tag = inp[0];
      const nameMatch = tag.match(/name=["']([^"']+)["']/i);
      if (!nameMatch) continue;
      const valMatch = tag.match(/value=["']([^"']*)["']/i);
      target.searchParams.set(decodeHtmlAttr(nameMatch[1]), decodeHtmlAttr(valMatch ? valMatch[1] : ''));
    }
    const finalUrl = target.toString();
    return isAllowedGoogleHost(finalUrl) ? finalUrl : '';
  }

  const hrefMatch = src.match(/href=["']([^"']*(?:confirm=|uuid=)[^"']*)["']/i);
  if (hrefMatch) {
    try {
      const candidate = new URL(decodeHtmlAttr(hrefMatch[1]), baseUrl).toString();
      return isAllowedGoogleHost(candidate) ? candidate : '';
    } catch {
      return '';
    }
  }

  const uuidMatch = src.match(/["']uuid["']\s*[:=]\s*["']([^"']+)["']/i);
  const idMatch = src.match(/["']id["']\s*[:=]\s*["']([a-zA-Z0-9_-]{10,80})["']/i);
  if (uuidMatch && idMatch) {
    const u = new URL('https://drive.usercontent.google.com/download');
    u.searchParams.set('id', idMatch[1]);
    u.searchParams.set('export', 'download');
    u.searchParams.set('confirm', 't');
    u.searchParams.set('uuid', uuidMatch[1]);
    return u.toString();
  }

  return '';
}

function setCachedEntry(fileId, entry) {
  if (urlCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = urlCache.keys().next().value;
    if (oldestKey !== undefined) urlCache.delete(oldestKey);
  }
  urlCache.set(fileId, { ...entry, expiresAt: Date.now() + CACHE_TTL_MS });
}

function getCachedEntry(fileId) {
  const hit = urlCache.get(fileId);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    urlCache.delete(fileId);
    return null;
  }
  return hit;
}

async function fetchWithTimeout(url, opts = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveDriveStream(fileId, fetchImpl = fetchWithTimeout) {
  const cached = getCachedEntry(fileId);
  if (cached) return { ok: true, ...cached };

  const candidates = [
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`,
    `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t`
  ];

  let lastStatus = 502;
  let lastError = 'Could not reach Google Drive.';

  for (const startUrl of candidates) {
    let cookies = '';
    try {
      const res = await fetchImpl(startUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': BROWSER_UA,
          Range: 'bytes=0-0'
        }
      });
      cookies = extractSetCookies(res.headers, cookies);
      if (res.status === 403 || res.status === 404) {
        return { ok: false, status: res.status, error: 'Google Drive file is private or unavailable.' };
      }

      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) {
        const html = await res.text().catch(() => '');
        const confirmedUrl = parseDriveInterstitialHtml(html, res.url || startUrl);
        if (!confirmedUrl) {
          lastStatus = 403;
          lastError = 'Google Drive returned a confirmation page that could not be parsed.';
          continue;
        }
        const probe = await fetchImpl(confirmedUrl, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            'User-Agent': BROWSER_UA,
            Range: 'bytes=0-0',
            ...(cookies ? { Cookie: cookies } : {})
          }
        });
        cookies = extractSetCookies(probe.headers, cookies);
        const probeCt = String(probe.headers.get('content-type') || '').toLowerCase();
        if (probe.status === 403 || probe.status === 404) {
          return { ok: false, status: probe.status, error: 'Google Drive file is private or unavailable.' };
        }
        if (probeCt.includes('text/html')) {
          await probe.body?.cancel?.().catch(() => {});
          lastStatus = 403;
          lastError = 'Google Drive blocked direct streaming for this file.';
          continue;
        }
        const parsedRange = parseContentRangeTotal(probe.headers.get('content-range') || '');
        const totalSize = parsedRange?.total ?? (Number(probe.headers.get('content-length')) || null);
        const finalUrl = probe.url && isAllowedGoogleHost(probe.url) ? probe.url : confirmedUrl;
        const entry = {
          directUrl: finalUrl,
          cookieHeader: cookies,
          contentType: normalizeVideoMime(probeCt),
          totalSize
        };
        await probe.body?.cancel?.().catch(() => {});
        setCachedEntry(fileId, entry);
        return { ok: true, ...entry };
      }

      if (res.ok || res.status === 206) {
        const parsedRange = parseContentRangeTotal(res.headers.get('content-range') || '');
        const totalSize = parsedRange?.total ?? (Number(res.headers.get('content-length')) || null);
        const finalUrl = res.url && isAllowedGoogleHost(res.url) ? res.url : startUrl;
        const entry = {
          directUrl: finalUrl,
          cookieHeader: cookies,
          contentType: normalizeVideoMime(ct),
          totalSize
        };
        await res.body?.cancel?.().catch(() => {});
        setCachedEntry(fileId, entry);
        return { ok: true, ...entry };
      }

      lastStatus = res.status || 502;
      lastError = `Google Drive returned HTTP ${lastStatus}.`;
      await res.body?.cancel?.().catch(() => {});
    } catch (err) {
      lastStatus = err?.name === 'AbortError' ? 504 : 502;
      lastError = err?.name === 'AbortError' ? 'Google Drive timed out.' : 'Could not stream from Google Drive.';
    }
  }

  return { ok: false, status: lastStatus, error: lastError };
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      Allow: 'GET, HEAD, OPTIONS',
      'Cache-Control': 'no-store'
    }
  });
}

export async function HEAD(request, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetchWithTimeout;
  const reqUrl = new URL(request.url);
  const fileId = String(reqUrl.searchParams.get('id') || '').trim();
  if (!FILE_ID_RE.test(fileId)) {
    return jsonResponse({ ok: false, error: 'Invalid Google Drive file ID.' }, 400);
  }

  const resolved = await resolveDriveStream(fileId, fetchImpl);
  if (!resolved.ok) {
    return jsonResponse({ ok: false, error: resolved.error }, resolved.status || 502);
  }

  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Type': resolved.contentType || 'video/mp4',
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff'
  };
  if (resolved.totalSize && resolved.totalSize > 0) {
    headers['Content-Length'] = String(resolved.totalSize);
  }
  return new Response(null, { status: 200, headers });
}

export async function GET(request, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetchWithTimeout;
  const reqUrl = new URL(request.url);
  const fileId = String(reqUrl.searchParams.get('id') || '').trim();
  if (!FILE_ID_RE.test(fileId)) {
    return jsonResponse({ ok: false, error: 'Invalid Google Drive file ID.' }, 400);
  }

  const incomingRange = String(request.headers.get('range') || '').trim();
  const validRange = /^bytes=\d*-\d*$/i.test(incomingRange) ? incomingRange : '';

  for (let attempt = 0; attempt < 2; attempt++) {
    const resolved = await resolveDriveStream(fileId, fetchImpl);
    if (!resolved.ok) {
      return jsonResponse({ ok: false, error: resolved.error }, resolved.status || 502);
    }

    try {
      const upRes = await fetchImpl(resolved.directUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': BROWSER_UA,
          ...(validRange ? { Range: validRange } : {}),
          ...(resolved.cookieHeader ? { Cookie: resolved.cookieHeader } : {})
        }
      });

      const ct = String(upRes.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') && attempt === 0) {
        await upRes.body?.cancel?.().catch(() => {});
        urlCache.delete(fileId);
        continue;
      }
      if (upRes.status === 403 || upRes.status === 404) {
        await upRes.body?.cancel?.().catch(() => {});
        urlCache.delete(fileId);
        return jsonResponse({ ok: false, error: 'Google Drive file is private or unavailable.' }, upRes.status);
      }
      if (ct.includes('text/html')) {
        await upRes.body?.cancel?.().catch(() => {});
        return jsonResponse({ ok: false, error: 'Google Drive blocked direct streaming.' }, 403);
      }
      if (!upRes.ok && upRes.status !== 206) {
        const st = upRes.status || 502;
        await upRes.body?.cancel?.().catch(() => {});
        return jsonResponse({ ok: false, error: `Google Drive returned HTTP ${st}.` }, st);
      }

      const outHeaders = new Headers({
        'Accept-Ranges': 'bytes',
        'Content-Type': normalizeVideoMime(ct || resolved.contentType),
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff'
      });

      const contentRange = upRes.headers.get('content-range');
      if (contentRange) outHeaders.set('Content-Range', contentRange);
      const contentLength = upRes.headers.get('content-length');
      if (contentLength) outHeaders.set('Content-Length', contentLength);
      else if (!contentRange && resolved.totalSize && resolved.totalSize > 0) {
        outHeaders.set('Content-Length', String(resolved.totalSize));
      }

      // Direct ReadableStream passthrough at the Edge (zero buffering, no 2 MB cap)
      return new Response(upRes.body, {
        status: upRes.status === 206 ? 206 : 200,
        headers: outHeaders
      });
    } catch (err) {
      urlCache.delete(fileId);
      const isTimeout = err?.name === 'AbortError';
      if (attempt === 0) continue;
      return jsonResponse(
        { ok: false, error: isTimeout ? 'Google Drive timed out.' : 'Could not stream video from Google Drive.' },
        isTimeout ? 504 : 502
      );
    }
  }

  return jsonResponse({ ok: false, error: 'Could not stream video from Google Drive.' }, 502);
}
