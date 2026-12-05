import crypto from 'node:crypto';

export const OAUTH_STATE_COOKIE = 'wedhub_google_oauth_state';
export const OAUTH_INVITE_COOKIE = 'wedhub_google_oauth_invite';

/**
 * Derive request origin (${protocol}://${host}) respecting reverse-proxy headers
 * so both wedhubhq.com and www.wedhubhq.com resolve matching callback URIs.
 */
export function getRequestOrigin(request) {
  const url = new URL(request.url);
  const forwardedHost = request.headers.get('x-forwarded-host');
  const rawHost =
    (forwardedHost ? forwardedHost.split(',')[0].trim() : '') ||
    request.headers.get('host') ||
    url.host;
  const forwardedProto = request.headers.get('x-forwarded-proto');
  const proto =
    (forwardedProto ? forwardedProto.split(',')[0].trim() : '') ||
    url.protocol.replace(/:$/, '') ||
    'https';
  return `${proto}://${rawHost}`;
}

/**
 * Parse HTTP Cookie header into key/value dictionary.
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

/**
 * Format an HttpOnly Lax cookie header string.
 */
export function buildCookieHeader(name, value, { maxAge = 600, secure = true } = {}) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Build Set-Cookie headers that expire temporary OAuth flow cookies.
 */
export function clearOAuthCookies(secure) {
  return [
    buildCookieHeader(OAUTH_STATE_COOKIE, '', { maxAge: 0, secure }),
    buildCookieHeader(OAUTH_INVITE_COOKIE, '', { maxAge: 0, secure }),
  ];
}

/**
 * Create a 302 redirect Response with optional Set-Cookie headers and no-store caching.
 */
export function redirectResponse(location, cookieHeaders = []) {
  const headers = new Headers({
    Location: location,
    'Cache-Control': 'no-store, no-cache, must-revalidate',
  });
  for (const cookie of cookieHeaders) {
    headers.append('Set-Cookie', cookie);
  }
  return new Response(null, { status: 302, headers });
}

/**
 * Constant-time string comparison for CSRF state verification.
 */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validate and normalize an optional studio invite token across the OAuth round-trip.
 */
export function sanitizeInviteToken(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed || trimmed.length > 200) return '';
  return /^[A-Za-z0-9._@+-]+$/.test(trimmed) ? trimmed : '';
}
