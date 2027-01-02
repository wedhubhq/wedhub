import { jsonResponse, memoryRateLimit } from '../_lib/curatorAuth.js';
import { R2_ACTIONS, handleR2Action, resolveWorkspaceQuota } from './_r2Handler.js';
import { ROLE_ACTIONS, handleRoleAction, isEmailLikeName, resolveFullName } from './_rolesHandler.js';

const TWO_MINUTES_MS = 2 * 60 * 1000;
const COUPON_CODE_RE = /^[A-Z0-9_-]{3,40}$/;
const VALID_AVATAR_IDS = new Set([
  'char-director',
  'char-editor',
  'char-dj',
  'char-drone',
  'char-vows',
  'char-cinema',
  'char-fem-producer',
  'char-fem-curator',
  'char-fem-editor',
  'char-fem-shooter'
]);

const PLAN_LABEL_BY_KEY = {
  freelancer_basic: 'Solo (Basic)',
  freelancer_pro: 'Solo (Pro)',
  studio_pro: 'Studio Pro'
};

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

async function authenticateUser(request, config) {
  const ip = getClientIp(request);
  const pre = memoryRateLimit(`pre:review-session-touch:${ip}`, 60, 60);
  if (!pre.allowed) {
    return {
      response: jsonResponse({ ok: false, error: 'Too many requests.' }, 429, {
        'Retry-After': String(pre.retryAfterSeconds)
      })
    };
  }
  const token = getBearerToken(request);
  if (!token) {
    return { response: jsonResponse({ ok: false, error: 'Authentication required.' }, 401) };
  }
  if (!config.supabaseUrl || !config.publishableKey || !config.serviceKey) {
    return { response: jsonResponse({ ok: false, error: 'Service is not configured.' }, 500) };
  }
  const userRes = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}` }
  }).catch(() => null);
  if (!userRes || !userRes.ok) {
    return { response: jsonResponse({ ok: false, error: 'Invalid or expired session.' }, 401) };
  }
  const user = await userRes.json().catch(() => null);
  if (!user?.id || !user?.email) {
    return { response: jsonResponse({ ok: false, error: 'Invalid or expired session.' }, 401) };
  }
  return {
    user: { id: String(user.id).trim(), email: String(user.email).trim().toLowerCase(), raw: user },
    accessToken: token
  };
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      Allow: 'GET, POST, OPTIONS',
      'Cache-Control': 'no-store'
    }
  });
}

export async function GET(request) {
  const config = readConfig();
  const auth = await authenticateUser(request, config);
  if (auth.response) return auth.response;

  const custRes = await restGet(
    config,
    `review_customers?user_id=eq.${encodeURIComponent(auth.user.id)}&select=id,user_id,email,display_name,workspace_name,status,plan_key,billing_cycle,first_registered_site,first_review_login_at,last_review_login_at,beta_start_at,beta_end_at,coupon_code,last_plan_label,last_plan_ended_at,total_paid_inr&limit=1`
  );
  const customer = Array.isArray(custRes.data) ? custRes.data[0] || null : null;

  let events = [];
  if (customer?.id) {
    const evRes = await restGet(
      config,
      `review_customer_events?customer_id=eq.${encodeURIComponent(customer.id)}&select=id,event_type,title,amount_inr,plan_label,note,created_at&order=created_at.desc&limit=100`
    );
    events = Array.isArray(evRes.data) ? evRes.data : [];
  }

  return jsonResponse({ ok: true, customer, events });
}

export async function POST(request) {
  const config = readConfig();
  const auth = await authenticateUser(request, config);
  if (auth.response) return auth.response;

  let body = {};
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    body = await request.json().catch(() => ({}));
  }

  const action = String(body?.action || 'touch').trim();
  const uid = auth.user.id;
  const email = auth.user.email;
  const user = auth.user.raw;

  try {
    if (R2_ACTIONS.has(action)) {
      return await handleR2Action(action, body, auth, config, { restGet, restPatch, restInsert, adminHeaders });
    }
    if (ROLE_ACTIONS.has(action)) {
      return await handleRoleAction(action, body, auth, config, { restGet, restPatch, restInsert, adminHeaders });
    }
    if (action === 'complete_core_profile') {
      const name = String(body?.name ?? '').trim().slice(0, 120);
      const phone = String(body?.phone ?? '').trim().slice(0, 40);
      if (!name || isEmailLikeName(name, email)) {
        return jsonResponse({ ok: false, error: 'Please enter your full name.' }, 400);
      }
      if (!phone) {
        return jsonResponse({ ok: false, error: 'Please enter your contact number.' }, 400);
      }
      if (body?.termsAccepted !== true) {
        return jsonResponse({ ok: false, error: 'Please accept the Terms of Use to continue.' }, 400);
      }
      const avVal = String(body?.avatar?.value || '').trim();
      if (body?.avatar?.type !== 'character' || !VALID_AVATAR_IDS.has(avVal)) {
        return jsonResponse({ ok: false, error: 'Please select a valid profile avatar.' }, 400);
      }
      const avatar = { type: 'character', value: avVal };
      const nowIso = new Date().toISOString();

      // Intentionally preserve needs_onboarding so users who register on Review
      // still see Music-specific onboarding if they later open music.wedhubhq.com.
      const updatedProfRes = await restPatch(config, `profiles?id=eq.${encodeURIComponent(uid)}`, {
        name,
        phone,
        avatar,
        terms_accepted_at: nowIso
      });
      if (!updatedProfRes.ok || !Array.isArray(updatedProfRes.data) || !updatedProfRes.data[0]) {
        return jsonResponse({ ok: false, error: 'Could not save your profile.' }, 502);
      }

      await Promise.all([
        restPatch(config, `review_customers?user_id=eq.${encodeURIComponent(uid)}`, { display_name: name }).catch(() => null),
        restPatch(config, `review_comments?author_user_id=eq.${encodeURIComponent(uid)}`, { author_name: name }).catch(() => null),
        restPatch(config, `review_activity_log?actor_id=eq.${encodeURIComponent(uid)}`, { actor_name: name }).catch(() => null)
      ]);

      return jsonResponse({ ok: true, profile: updatedProfRes.data[0] });
    }

    if (action === 'update_profile') {
      const name = String(body?.name ?? '').trim().slice(0, 120);
      if (!name) return jsonResponse({ ok: false, error: 'Name is required.' }, 400);
      const phone = String(body?.phone ?? '').trim().slice(0, 40);
      const rawAgency = body?.agency !== undefined ? String(body.agency ?? '').trim().slice(0, 120) : undefined;

      let avatar = undefined;
      if (body?.avatar !== undefined) {
        const avVal = String(body.avatar?.value || '').trim();
        if (body.avatar?.type !== 'character' || !VALID_AVATAR_IDS.has(avVal)) {
          return jsonResponse({ ok: false, error: 'Invalid profile icon selected.' }, 400);
        }
        avatar = { type: 'character', value: avVal };
      }

      const profRes = await restGet(
        config,
        `profiles?id=eq.${encodeURIComponent(uid)}&select=id,role,workspace_id,agency&limit=1`
      );
      const currentProf = Array.isArray(profRes.data) ? profRes.data[0] || null : null;
      const isTeamEditor = currentProf?.role === 'studio_editor';

      const profilePatch = { name, phone };
      if (avatar) profilePatch.avatar = avatar;
      if (!isTeamEditor && rawAgency !== undefined) profilePatch.agency = rawAgency;

      const updatedProfRes = await restPatch(config, `profiles?id=eq.${encodeURIComponent(uid)}`, profilePatch);
      if (!updatedProfRes.ok || !Array.isArray(updatedProfRes.data) || !updatedProfRes.data[0]) {
        return jsonResponse({ ok: false, error: 'Could not save profile changes.' }, 502);
      }

      let workspaceName = undefined;
      if (!isTeamEditor && rawAgency !== undefined && currentProf?.workspace_id && rawAgency) {
        const wsPatch = await restPatch(
          config,
          `workspaces?id=eq.${encodeURIComponent(currentProf.workspace_id)}`,
          { name: rawAgency }
        );
        if (wsPatch.ok) workspaceName = rawAgency;
      }

      const custPatch = { display_name: name };
      if (workspaceName !== undefined) custPatch.workspace_name = workspaceName;
      await Promise.all([
        restPatch(config, `review_customers?user_id=eq.${encodeURIComponent(uid)}`, custPatch).catch(() => null),
        restPatch(config, `review_comments?author_user_id=eq.${encodeURIComponent(uid)}`, { author_name: name }).catch(() => null),
        restPatch(config, `review_activity_log?actor_id=eq.${encodeURIComponent(uid)}`, { actor_name: name }).catch(() => null)
      ]);

      return jsonResponse({ ok: true, profile: updatedProfRes.data[0] });
    }

    if (action === 'redeem_coupon') {
      const code = String(body?.code || '').trim().toUpperCase();
      if (!COUPON_CODE_RE.test(code)) {
        return jsonResponse({ ok: false, error: 'Enter a valid coupon code.' }, 400);
      }

      const [couponRes, profRes, custRes] = await Promise.all([
        restGet(config, `review_coupons?code=eq.${encodeURIComponent(code)}&select=*&limit=1`),
        restGet(config, `profiles?id=eq.${encodeURIComponent(uid)}&select=id,name,email,role,workspace_id&limit=1`),
        restGet(config, `review_customers?user_id=eq.${encodeURIComponent(uid)}&select=*&limit=1`)
      ]);

      const coupon = Array.isArray(couponRes.data) ? couponRes.data[0] || null : null;
      if (!coupon) {
        return jsonResponse({ ok: false, error: 'Coupon code not found.' }, 404);
      }
      if (coupon.status !== 'active') {
        return jsonResponse({ ok: false, error: 'This coupon code is no longer active.' }, 400);
      }
      const maxUses = Number(coupon.max_redemptions) || 1;
      const usedCount = Number(coupon.redeemed_count) || 0;
      if (usedCount >= maxUses) {
        return jsonResponse({ ok: false, error: 'This coupon code has reached its redemption limit.' }, 400);
      }

      const dupRes = await restGet(
        config,
        `review_coupon_redemptions?coupon_id=eq.${encodeURIComponent(coupon.id)}&user_id=eq.${encodeURIComponent(uid)}&select=id&limit=1`
      );
      if (Array.isArray(dupRes.data) && dupRes.data.length > 0) {
        return jsonResponse({ ok: false, error: 'You have already redeemed this coupon code.' }, 409);
      }

      const prof = Array.isArray(profRes.data) ? profRes.data[0] || null : null;
      const userName = String(prof?.name || user?.user_metadata?.name || '').trim().slice(0, 120) || null;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const durationDays = Math.max(1, Number(coupon.duration_days) || 30);
      const expiresIso = new Date(nowMs + durationDays * 86400_000).toISOString();

      let customer = Array.isArray(custRes.data) ? custRes.data[0] || null : null;
      if (!customer) {
        const insCust = await restInsert(config, 'review_customers', {
          user_id: uid,
          email,
          display_name: userName,
          status: 'active',
          plan_key: 'freelancer_basic',
          billing_cycle: 'Free',
          first_registered_site: 'review',
          first_review_login_at: nowIso,
          last_review_login_at: nowIso
        });
        if (!insCust.ok || !Array.isArray(insCust.data) || !insCust.data[0]) {
          return jsonResponse({ ok: false, error: 'Could not initialize customer record.' }, 502);
        }
        customer = insCust.data[0];
      }

      const redRes = await restInsert(config, 'review_coupon_redemptions', {
        coupon_id: coupon.id,
        user_id: uid,
        user_name: userName,
        user_email: email,
        redeemed_at: nowIso,
        expires_at: expiresIso
      });
      if (!redRes.ok) {
        return jsonResponse({ ok: false, error: 'Could not redeem coupon code.' }, 502);
      }

      await restPatch(config, `review_coupons?id=eq.${encodeURIComponent(coupon.id)}`, {
        redeemed_count: usedCount + 1
      });

      const custPatch = {
        plan_key: coupon.plan_key,
        billing_cycle: 'Beta',
        beta_start_at: nowIso,
        beta_end_at: expiresIso,
        coupon_code: coupon.code
      };
      if (customer.plan_key && customer.plan_key !== coupon.plan_key) {
        custPatch.last_plan_label = PLAN_LABEL_BY_KEY[customer.plan_key] || customer.plan_key;
        custPatch.last_plan_ended_at = nowIso;
      }

      const upCustRes = await restPatch(config, `review_customers?id=eq.${encodeURIComponent(customer.id)}`, custPatch);
      const updatedCustomer = Array.isArray(upCustRes.data) && upCustRes.data[0] ? upCustRes.data[0] : { ...customer, ...custPatch };

      const planLabel = PLAN_LABEL_BY_KEY[coupon.plan_key] || coupon.plan_key;
      const evRes = await restInsert(config, 'review_customer_events', {
        customer_id: customer.id,
        event_type: 'coupon_redeemed',
        title: `Coupon ${coupon.code} redeemed`,
        amount_inr: 0,
        plan_label: planLabel,
        note: `${planLabel} unlocked for ${durationDays} days.`,
        created_by: uid
      });
      const event = Array.isArray(evRes.data) ? evRes.data[0] || null : null;
      const quota = await resolveWorkspaceQuota(config, prof?.workspace_id || '', uid, prof, { restGet });

      return jsonResponse({
        ok: true,
        customer: updatedCustomer,
        event,
        quota,
        coupon: {
          code: coupon.code,
          plan_key: coupon.plan_key,
          duration_days: durationDays,
          expires_at: expiresIso
        }
      });
    }

    // Default: session touch heartbeat
    const nowIso = new Date().toISOString();
    const emailPattern = encodeURIComponent(email.replace(/[\\%_]/g, (ch) => `\\${ch}`));
    const [existingRes, profRes, invRes] = await Promise.all([
      restGet(
        config,
        `review_customers?user_id=eq.${encodeURIComponent(uid)}&select=id,first_registered_site,status,plan_key,billing_cycle,beta_end_at,coupon_code&limit=1`
      ),
      restGet(config, `profiles?id=eq.${encodeURIComponent(uid)}&select=name,email,workspace_id,plan,billing_cycle,terms_accepted_at,needs_onboarding&limit=1`),
      restGet(
        config,
        `invites?invited_email=ilike.${emailPattern}&select=invited_name,accepted_at,created_at&order=created_at.desc&limit=1`
      )
    ]);

    let prof = Array.isArray(profRes.data) ? profRes.data[0] || null : null;
    const latestInvite = Array.isArray(invRes.data) ? invRes.data[0] || null : null;
    const metaName = String(user?.user_metadata?.full_name || user?.user_metadata?.name || '').trim();
    const rawSuggested = resolveFullName({
      profileName: prof?.name || '',
      invitedName: latestInvite?.invited_name || '',
      metaName,
      email,
      fallback: ''
    });
    const suggestedName = !isEmailLikeName(rawSuggested, email) ? rawSuggested.slice(0, 120) : '';
    let workspace = null;
    let bootstrappedWorkspace = false;
    let workspaceId = prof?.workspace_id || null;

    if (!prof || !workspaceId) {
      const newWsName = suggestedName ? `${suggestedName} Workspace` : 'My Workspace';
      const wsIns = await restInsert(config, 'workspaces', {
        name: newWsName,
        kind: 'individual',
        plan: 'individual_free',
        owner_id: uid
      });
      if (wsIns.ok && Array.isArray(wsIns.data) && wsIns.data[0]?.id) {
        workspace = wsIns.data[0];
        workspaceId = workspace.id;
        bootstrappedWorkspace = true;
        if (!prof) {
          const profIns = await restInsert(config, 'profiles', {
            id: uid,
            email,
            name: suggestedName,
            agency: newWsName,
            role: 'individual_editor',
            plan: 'individual_free',
            workspace_id: workspaceId,
            needs_onboarding: true
          });
          if (profIns.ok && Array.isArray(profIns.data) && profIns.data[0]) {
            prof = profIns.data[0];
          }
        } else {
          const profPatch = await restPatch(config, `profiles?id=eq.${encodeURIComponent(uid)}`, {
            workspace_id: workspaceId
          });
          if (profPatch.ok && Array.isArray(profPatch.data) && profPatch.data[0]) {
            prof = profPatch.data[0];
          }
        }
      }
    } else if (prof?.workspace_id) {
      const wsRes = await restGet(
        config,
        `workspaces?id=eq.${encodeURIComponent(prof.workspace_id)}&select=name,plan,billing_cycle&limit=1`
      );
      workspace = Array.isArray(wsRes.data) ? wsRes.data[0] || null : null;
    }

    const displayName = (suggestedName || String(prof?.name || '').trim()).slice(0, 120) || null;
    const workspaceName = String(workspace?.name || '').trim().slice(0, 120) || null;

    const existing = Array.isArray(existingRes.data) ? existingRes.data[0] || null : null;
    if (existing?.id) {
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
        workspaceId,
        suggestedName,
        bootstrappedWorkspace,
        created: false
      });
    }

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
        workspaceId,
        suggestedName,
        bootstrappedWorkspace,
        created: false
      });
    }

    if (!insRes.ok || !Array.isArray(insRes.data) || !insRes.data[0]) {
      return jsonResponse({ ok: false, error: 'Could not register Review session.' }, 502);
    }

    return jsonResponse({ ok: true, customer: insRes.data[0], workspaceId, suggestedName, bootstrappedWorkspace, created: true }, 201);
  } catch (err) {
    console.error('[review/session-touch] POST error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Could not complete request.' }, 500);
  }
}
