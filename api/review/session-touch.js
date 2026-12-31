import { jsonResponse, memoryRateLimit } from '../_lib/curatorAuth.js';

const TWO_MINUTES_MS = 2 * 60 * 1000;

function readConfig() {
  return {
    supabaseUrl: String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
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
  return (
    request.headers.get('x-real-ip') ||
    (request.headers.get('x-vercel-forwarded-for') || '').split(',')[0].trim() ||
    request.headers.get('cf-connecting-ip') ||
    'unknown'
  );
}

function adminHeaders(serviceKey, extra = {}) {
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: 'application/json',
    ...extra
  };
}

async function restGet(config, path) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    headers: adminHeaders(config.serviceKey)
  }).catch(() => null);
  if (!res || !res.ok) return { ok: false, status: res?.status || 0, data: null };
  return { ok: true, status: res.status, data: await res.json().catch(() => null) };
}

async function restPatch(config, path, patch) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    method: 'PATCH',
    headers: adminHeaders(config.serviceKey, {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    }),
    body: JSON.stringify(patch)
  }).catch(() => null);
  const data = res ? await res.json().catch(() => null) : null;
  return { ok: Boolean(res?.ok), status: res?.status || 0, data };
}

async function restInsert(config, table, row) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${table}`, {
    method: 'POST',
    headers: adminHeaders(config.serviceKey, {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    }),
    body: JSON.stringify(row)
  }).catch(() => null);
  const data = res ? await res.json().catch(() => null) : null;
  return { ok: Boolean(res?.ok), status: res?.status || 0, data };
}

function mapPlanKey(raw = '') {
  const key = String(raw || '').toLowerCase();
  if (key === 'studio_paid' || key === 'studio_pro' || key === 'studio_trial') return 'studio_pro';
  if (key === 'individual_paid' || key === 'individual_pro' || key === 'freelancer_pro') return 'freelancer_pro';
  return 'freelancer_basic';
}

function mapBillingCycle(raw = '') {
  const key = String(raw || '').toLowerCase();
  if (key === 'annual' || key === 'yearly') return 'Yearly';
  if (key === 'monthly') return 'Monthly';
  if (key === 'beta') return 'Beta';
  return 'Free';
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
  const ip = getClientIp(request);
  const pre = memoryRateLimit(`pre:review-session-touch:${ip}`, 60, 60);
  if (!pre.allowed) {
    return jsonResponse({ ok: false, error: 'Too many requests.' }, 429, {
      'Retry-After': String(pre.retryAfterSeconds)
    });
  }

  const config = readConfig();
  const token = getBearerToken(request);
  if (!token) {
    return jsonResponse({ ok: false, error: 'Authentication required.' }, 401);
  }
  if (!config.supabaseUrl || !config.publishableKey || !config.serviceKey) {
    return jsonResponse({ ok: false, error: 'Service is not configured.' }, 500);
  }

  const userRes = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}` }
  }).catch(() => null);
  if (!userRes || !userRes.ok) {
    return jsonResponse({ ok: false, error: 'Invalid or expired session.' }, 401);
  }
  const user = await userRes.json().catch(() => null);
  if (!user?.id || !user?.email) {
    return jsonResponse({ ok: false, error: 'Invalid or expired session.' }, 401);
  }

  const uid = String(user.id).trim();
  const email = String(user.email).trim().toLowerCase();
  const nowIso = new Date().toISOString();

  const [existingRes, profRes] = await Promise.all([
    restGet(config, `review_customers?user_id=eq.${encodeURIComponent(uid)}&select=id,first_registered_site,status&limit=1`),
    restGet(config, `profiles?id=eq.${encodeURIComponent(uid)}&select=name,email,workspace_id,plan,billing_cycle&limit=1`)
  ]);

  const prof = Array.isArray(profRes.data) ? profRes.data[0] || null : null;
  let workspace = null;
  if (prof?.workspace_id) {
    const wsRes = await restGet(
      config,
      `workspaces?id=eq.${encodeURIComponent(prof.workspace_id)}&select=name,plan,billing_cycle&limit=1`
    );
    workspace = Array.isArray(wsRes.data) ? wsRes.data[0] || null : null;
  }

  const displayName = String(prof?.name || user?.user_metadata?.name || '').trim().slice(0, 120) || null;
  const workspaceName = String(workspace?.name || '').trim().slice(0, 120) || null;

  const existing = Array.isArray(existingRes.data) ? existingRes.data[0] || null : null;
  if (existing?.id) {
    // NEVER overwrite first_registered_site on repeat logins
    const patchRes = await restPatch(config, `review_customers?id=eq.${encodeURIComponent(existing.id)}`, {
      last_review_login_at: nowIso,
      email,
      display_name: displayName,
      workspace_name: workspaceName
    });
    if (!patchRes.ok) {
      return jsonResponse({ ok: false, error: 'Could not update session timestamp.' }, 502);
    }
    return jsonResponse({
      ok: true,
      customer: Array.isArray(patchRes.data) ? patchRes.data[0] || existing : existing,
      created: false
    });
  }

  // First login on Review: determine origin ('review' only if created within 2m AND zero prior Music data)
  const createdMs = user.created_at ? new Date(user.created_at).getTime() : NaN;
  const isFreshAccount = Number.isFinite(createdMs) && Date.now() - createdMs <= TWO_MINUTES_MS;

  let firstRegisteredSite = 'music';
  if (isFreshAccount) {
    const [plRes, uhRes, cpRes] = await Promise.all([
      restGet(config, `playlists?owner_id=eq.${encodeURIComponent(uid)}&select=id&limit=1`),
      restGet(config, `usage_history?user_id=eq.${encodeURIComponent(uid)}&select=id&limit=1`),
      restGet(config, `couple_portals?owner_id=eq.${encodeURIComponent(uid)}&select=id&limit=1`)
    ]);
    const hasPriorMusic =
      (Array.isArray(plRes.data) && plRes.data.length > 0) ||
      (Array.isArray(uhRes.data) && uhRes.data.length > 0) ||
      (Array.isArray(cpRes.data) && cpRes.data.length > 0);
    firstRegisteredSite = hasPriorMusic ? 'music' : 'review';
  }

  const insRes = await restInsert(config, 'review_customers', {
    user_id: uid,
    email,
    display_name: displayName,
    workspace_name: workspaceName,
    status: 'active',
    plan_key: mapPlanKey(workspace?.plan || prof?.plan || ''),
    billing_cycle: mapBillingCycle(workspace?.billing_cycle || prof?.billing_cycle || ''),
    first_registered_site: firstRegisteredSite,
    first_review_login_at: nowIso,
    last_review_login_at: nowIso
  });

  if (insRes.status === 409 || insRes.data?.code === '23505') {
    const fallback = await restPatch(config, `review_customers?user_id=eq.${encodeURIComponent(uid)}`, {
      last_review_login_at: nowIso,
      email,
      display_name: displayName,
      workspace_name: workspaceName
    });
    return jsonResponse({
      ok: true,
      customer: Array.isArray(fallback.data) ? fallback.data[0] || null : null,
      created: false
    });
  }

  if (!insRes.ok || !Array.isArray(insRes.data) || !insRes.data[0]) {
    return jsonResponse({ ok: false, error: 'Could not register Review session.' }, 502);
  }

  return jsonResponse({ ok: true, customer: insRes.data[0], created: true }, 201);
}
