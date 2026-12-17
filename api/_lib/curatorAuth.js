/**
 * Shared guard for private API routes.
 *  - requireCurator(): the caller must send a valid Supabase login token that belongs to a
 *    WedHub admin / curator (same rule the Curator Console and Daily Discovery already use).
 *  - rate limits: a shared counter in Postgres (api_rate_limit_hit) so limits hold across all
 *    serverless instances; if that counter is unreachable we fall back to a per-instance counter
 *    (and log it) instead of locking the curator out.
 */

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store'
};

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extraHeaders } });
}

function readConfig() {
  return {
    supabaseUrl: (process.env.SUPABASE_URL || 'https://auth.wedhubhq.com').trim().replace(/\/+$/, ''),
    publishableKey: String(process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim(),
    serviceKey: String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  };
}

function getBearerToken(request) {
  const header = request.headers.get('authorization') || '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

function getClientIp(request) {
  // Vercel sets x-real-ip / x-vercel-forwarded-for itself; the client cannot override them.
  return (
    request.headers.get('x-real-ip') ||
    (request.headers.get('x-vercel-forwarded-for') || '').split(',')[0].trim() ||
    'unknown'
  );
}

// ---- in-memory fallback / pre-login limiter (per serverless instance) ----
const memoryBuckets = new Map();

export function memoryRateLimit(key, limit, windowSeconds, now = Date.now()) {
  const windowMs = windowSeconds * 1000;
  let b = memoryBuckets.get(key);
  if (!b || now - b.start >= windowMs) {
    b = { start: now, hits: 0 };
    memoryBuckets.set(key, b);
  }
  b.hits += 1;
  if (memoryBuckets.size > 5000) {
    for (const [k, v] of memoryBuckets) if (now - v.start >= windowMs) memoryBuckets.delete(k);
  }
  return {
    allowed: b.hits <= limit,
    retryAfterSeconds: Math.max(1, Math.ceil((b.start + windowMs - now) / 1000))
  };
}

export function resetMemoryRateLimitsForTesting() {
  memoryBuckets.clear();
}

async function sharedRateLimit(key, limit, windowSeconds, { supabaseUrl, serviceKey }) {
  if (!supabaseUrl || !serviceKey) return null;
  try {
    const res = await fetch(`${supabaseUrl}/rest/v1/rpc/api_rate_limit_hit`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ p_key: key, p_limit: limit, p_window_seconds: windowSeconds })
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || typeof data.allowed !== 'boolean') return null;
    return { allowed: data.allowed, retryAfterSeconds: Number(data.retry_after_seconds) || windowSeconds };
  } catch {
    return null;
  }
}

export async function checkRateLimit(key, limit, windowSeconds, config = readConfig()) {
  const shared = await sharedRateLimit(key, limit, windowSeconds, config);
  if (shared) return shared;
  console.warn('[rate-limit] shared counter unavailable, using per-instance fallback for', key.split(':')[0]);
  return memoryRateLimit(key, limit, windowSeconds);
}

async function restGet(config, path) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${config.serviceKey}`,
      Accept: 'application/json'
    }
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/** Returns { ok: true, userId } or { ok: false, status, error }. */
export async function authenticateCurator(request, config = readConfig()) {
  const token = getBearerToken(request);
  if (!token) return { ok: false, status: 401, error: 'Sign in to the Curator Console to use this.' };
  if (!config.supabaseUrl || !config.publishableKey || !config.serviceKey) {
    console.error('[curatorAuth] missing Supabase env vars');
    return { ok: false, status: 500, error: 'Service is not configured.' };
  }

  const userRes = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}` }
  }).catch(() => null);
  if (!userRes || !userRes.ok) return { ok: false, status: 401, error: 'Your login has expired. Please sign in again.' };
  const user = await userRes.json().catch(() => null);
  if (!user?.id) return { ok: false, status: 401, error: 'Your login has expired. Please sign in again.' };

  const prof = await restGet(config, `profiles?id=eq.${encodeURIComponent(user.id)}&select=role&limit=1`);
  const role = Array.isArray(prof) ? prof[0]?.role : '';
  if (role === 'wedhub_admin' || role === 'wedhub_team') return { ok: true, userId: user.id };

  if (user.email) {
    const pa = await restGet(
      config,
      `platform_admins?email=eq.${encodeURIComponent(String(user.email).toLowerCase())}&select=role&limit=1`
    );
    if (Array.isArray(pa) && pa[0]?.role === 'wedhub_admin') return { ok: true, userId: user.id };
  }
  return { ok: false, status: 403, error: 'This tool is for WedHub curators only.' };
}

/**
 * Full guard. Returns { response } to send back (blocked), or { userId } to continue.
 * name = short label for the route ("enrich" / "metadata").
 */
export async function guardCuratorRoute(request, { name, limit, windowSeconds }) {
  // Cheap pre-login brake so strangers cannot hammer the login check itself.
  const ip = getClientIp(request);
  const pre = memoryRateLimit(`pre:${name}:${ip}`, 60, 60);
  if (!pre.allowed) {
    return {
      response: jsonResponse({ ok: false, error: 'Too many requests. Please slow down.' }, 429, {
        'Retry-After': String(pre.retryAfterSeconds)
      })
    };
  }

  const config = readConfig();
  const auth = await authenticateCurator(request, config);
  if (!auth.ok) return { response: jsonResponse({ ok: false, error: auth.error }, auth.status) };

  const rl = await checkRateLimit(`${name}:${auth.userId}`, limit, windowSeconds, config);
  if (!rl.allowed) {
    return {
      response: jsonResponse(
        { ok: false, error: `Rate limit reached. Try again in ${rl.retryAfterSeconds}s.` },
        429,
        { 'Retry-After': String(rl.retryAfterSeconds) }
      )
    };
  }
  return { userId: auth.userId };
}
