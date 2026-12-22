import { checkRateLimit, jsonResponse, memoryRateLimit } from '../_lib/curatorAuth.js';

const DEFAULT_ALLOWLIST = ['wedhubhq@gmail.com', 'paritosh@wedhub.in'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PROJECT_STATUSES = new Set(['draft', 'in_review', 'changes_requested', 'approved', 'archived']);
const BULK_BATCH_SIZE = 20;
const BULK_MAX_ITEMS = 100;
const MAX_MEDIA_BYTES = 2 * 1024 * 1024;
const DEFAULT_DELIVERABLE_TYPES = ['Highlight Film', 'Teaser', 'Full Film', 'Sangeet Film', 'Reel', 'Custom'];
const ALLOWED_MEDIA_KINDS = new Set(['logo', 'favicon', 'og_image']);

function normalizeDeliverableTypesServer(raw) {
  if (!Array.isArray(raw)) return null;
  if (raw.length > 25) return { error: 'deliverable_types must contain at most 25 items.' };
  const seen = new Set();
  const clean = [];
  for (const item of raw) {
    const label = String(item ?? '').trim().slice(0, 48);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(label);
  }
  if (!clean.length) return { error: 'deliverable_types must contain at least one type.' };
  if (!seen.has('custom')) clean.push('Custom');
  return { list: clean };
}

function withDefaultDeliverableTypes(settings) {
  if (!settings || typeof settings !== 'object') return settings;
  const flags = settings.feature_flags && typeof settings.feature_flags === 'object' ? settings.feature_flags : {};
  const normalized = normalizeDeliverableTypesServer(flags.deliverableTypes);
  const list = normalized?.list || [...DEFAULT_DELIVERABLE_TYPES];
  return {
    ...settings,
    feature_flags: {
      ...flags,
      deliverableTypes: list
    }
  };
}
const ALLOWED_MEDIA_TYPES = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/svg+xml', 'svg'],
  ['image/x-icon', 'ico']
]);

function readConfig() {
  return {
    supabaseUrl: String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    publishableKey: String(process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim(),
    serviceKey: String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    envAllowlist: String(process.env.REVIEW_ADMIN_ALLOWLIST || '').trim()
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
  });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  return { ok: true, status: res.status, data: await res.json().catch(() => null) };
}

async function restCount(config, table) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${table}?select=id`, {
    method: 'HEAD',
    headers: adminHeaders(config.serviceKey, { Prefer: 'count=exact' })
  });
  if (!res.ok) return 0;
  const range = res.headers.get('content-range') || '';
  const total = range.split('/')[1];
  const n = Number(total);
  return Number.isFinite(n) ? n : 0;
}

async function restPatch(config, path, patch) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    method: 'PATCH',
    headers: adminHeaders(config.serviceKey, {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    }),
    body: JSON.stringify(patch)
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

function isSafeNavHref(raw) {
  const val = String(raw || '').trim();
  if (!val) return false;
  if (val.startsWith('/') && !val.startsWith('//')) return true;
  try {
    const u = new URL(val);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function isSafeMediaUrl(raw) {
  const val = String(raw || '').trim();
  if (!val) return true;
  if (val.startsWith('/') && !val.startsWith('//')) return true;
  if (/^data:image\/(png|jpeg|webp|svg\+xml|x-icon);base64,/i.test(val)) return true;
  try {
    const u = new URL(val);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function sanitizeSettingsInput(input = {}) {
  const patch = {};
  if (input.site_title !== undefined) {
    const v = String(input.site_title || '').trim().slice(0, 80);
    if (!v) return { error: 'site_title cannot be empty.' };
    patch.site_title = v;
  }
  if (input.tagline !== undefined) {
    patch.tagline = String(input.tagline || '').trim().slice(0, 160);
  }
  if (input.hero_heading !== undefined) {
    patch.hero_heading = String(input.hero_heading || '').trim().slice(0, 180);
  }
  if (input.hero_subheading !== undefined) {
    patch.hero_subheading = String(input.hero_subheading || '').trim().slice(0, 360);
  }
  if (input.nav_links !== undefined) {
    if (!Array.isArray(input.nav_links) || input.nav_links.length > 12) {
      return { error: 'nav_links must be an array of up to 12 items.' };
    }
    const clean = [];
    for (const item of input.nav_links) {
      const label = String(item?.label || '').trim().slice(0, 48);
      const href = String(item?.href || '').trim();
      if (!label || !isSafeNavHref(href)) {
        return { error: `Invalid navigation link URL: ${href || '(empty)'}` };
      }
      clean.push({
        label,
        href,
        visible: item?.visible !== false,
        external: Boolean(item?.external)
      });
    }
    patch.nav_links = clean;
  }
  if (input.featured_sections !== undefined) {
    if (!Array.isArray(input.featured_sections) || input.featured_sections.length > 10) {
      return { error: 'featured_sections must be an array of up to 10 items.' };
    }
    const clean = [];
    for (const item of input.featured_sections) {
      const id = String(item?.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
      const title = String(item?.title || '').trim().slice(0, 80);
      if (!id || !title) {
        return { error: 'Each featured section requires a valid id and title.' };
      }
      clean.push({ id, title, visible: item?.visible !== false });
    }
    patch.featured_sections = clean;
  }
  if (input.visibility_toggles !== undefined) {
    if (!input.visibility_toggles || typeof input.visibility_toggles !== 'object' || Array.isArray(input.visibility_toggles)) {
      return { error: 'visibility_toggles must be an object.' };
    }
    const allowedKeys = [
      'showLandingHero',
      'showRecentShelf',
      'showFeaturedShelf',
      'showStatusFilters',
      'showGuestApprovalButton',
      'showDirectUploadBadge'
    ];
    const clean = {};
    for (const k of allowedKeys) {
      if (k in input.visibility_toggles) clean[k] = Boolean(input.visibility_toggles[k]);
    }
    patch.visibility_toggles = clean;
  }
  if (input.feature_flags !== undefined) {
    if (!input.feature_flags || typeof input.feature_flags !== 'object' || Array.isArray(input.feature_flags)) {
      return { error: 'feature_flags must be an object.' };
    }
    const f = input.feature_flags;
    patch.feature_flags = {
      freeMaxProjects: Math.max(0, Math.min(1000, Number(f.freeMaxProjects ?? 3) || 0)),
      freeMaxVersionsPerProject: Math.max(1, Math.min(100, Number(f.freeMaxVersionsPerProject ?? 2) || 1)),
      paidDirectUploadEnabled: Boolean(f.paidDirectUploadEnabled),
      paidCouplePortalPinReuse: f.paidCouplePortalPinReuse !== false,
      paidCustomBranding: f.paidCustomBranding !== false,
      requirePinForGuests: Boolean(f.requirePinForGuests)
    };
  }
  const rawDeliverableTypes =
    input.deliverable_types !== undefined
      ? input.deliverable_types
      : input.feature_flags && Object.prototype.hasOwnProperty.call(input.feature_flags, 'deliverableTypes')
        ? input.feature_flags.deliverableTypes
        : undefined;
  if (rawDeliverableTypes !== undefined) {
    const parsedTypes = normalizeDeliverableTypesServer(rawDeliverableTypes);
    if (!parsedTypes || parsedTypes.error) {
      return { error: parsedTypes?.error || 'deliverable_types must be an array of strings.' };
    }
    patch.feature_flags = {
      ...(patch.feature_flags || {}),
      deliverableTypes: parsedTypes.list
    };
  }
  for (const field of ['logo_url', 'favicon_url', 'og_image_url']) {
    if (input[field] !== undefined) {
      const val = String(input[field] || '').trim();
      if (!isSafeMediaUrl(val)) {
        return { error: `Invalid URL for ${field}.` };
      }
      patch[field] = val;
    }
  }
  if (input.admin_allowlist_emails !== undefined) {
    if (!Array.isArray(input.admin_allowlist_emails)) {
      return { error: 'admin_allowlist_emails must be an array of email addresses.' };
    }
    const cleanEmails = [...new Set(input.admin_allowlist_emails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
    if (!cleanEmails.length || cleanEmails.some((e) => !EMAIL_RE.test(e))) {
      return { error: 'admin_allowlist_emails must contain at least one valid email address.' };
    }
    patch.admin_allowlist_emails = cleanEmails;
  }
  return { patch };
}

async function authenticateReviewAdmin(request, config) {
  const token = getBearerToken(request);
  if (!token) return { ok: false, status: 401, error: 'Sign in with a WedHub Admin account to access Review Admin.' };
  if (!config.supabaseUrl || !config.publishableKey || !config.serviceKey) {
    return { ok: false, status: 500, error: 'Service is not configured.' };
  }

  const userRes = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}` }
  }).catch(() => null);
  if (!userRes || !userRes.ok) {
    return { ok: false, status: 401, error: 'Your session has expired. Please sign in again.' };
  }
  const user = await userRes.json().catch(() => null);
  if (!user?.id || !user?.email) {
    return { ok: false, status: 401, error: 'Your session has expired. Please sign in again.' };
  }

  const email = String(user.email).trim().toLowerCase();
  const [profRes, paRes, settingsRes] = await Promise.all([
    restGet(config, `profiles?id=eq.${encodeURIComponent(user.id)}&select=role&limit=1`),
    restGet(config, `platform_admins?email=eq.${encodeURIComponent(email)}&select=role&limit=1`),
    restGet(config, 'review_site_settings?id=eq.global&select=*&limit=1')
  ]);

  const profRole = Array.isArray(profRes.data) ? profRes.data[0]?.role : '';
  const paRole = Array.isArray(paRes.data) ? paRes.data[0]?.role : '';
  const isAdminRole = profRole === 'wedhub_admin' || paRole === 'wedhub_admin';
  if (!isAdminRole) {
    return { ok: false, status: 403, error: 'Restricted to WedHub Admins.' };
  }

  const settings = Array.isArray(settingsRes.data) ? settingsRes.data[0] || null : null;
  const allowlist = new Set();
  const dbList = Array.isArray(settings?.admin_allowlist_emails) ? settings.admin_allowlist_emails : [];
  for (const e of dbList) {
    const clean = String(e || '').trim().toLowerCase();
    if (clean) allowlist.add(clean);
  }
  if (config.envAllowlist) {
    for (const e of config.envAllowlist.split(',')) {
      const clean = String(e || '').trim().toLowerCase();
      if (clean) allowlist.add(clean);
    }
  }
  if (allowlist.size === 0) {
    for (const e of DEFAULT_ALLOWLIST) allowlist.add(e);
  }
  if (!allowlist.has(email)) {
    return { ok: false, status: 403, error: 'Your email is not on the Review Admin allowlist.' };
  }

  return { ok: true, userId: user.id, email, settings };
}

async function guardAdmin(request, config) {
  const ip = getClientIp(request);
  const pre = memoryRateLimit(`pre:review-admin:${ip}`, 60, 60);
  if (!pre.allowed) {
    return {
      response: jsonResponse({ ok: false, error: 'Too many requests. Please slow down.' }, 429, {
        'Retry-After': String(pre.retryAfterSeconds)
      })
    };
  }

  const auth = await authenticateReviewAdmin(request, config);
  if (!auth.ok) return { response: jsonResponse({ ok: false, error: auth.error }, auth.status) };

  const rl = await checkRateLimit(`review-admin:${auth.userId}`, 120, 600, config);
  if (!rl.allowed) {
    return {
      response: jsonResponse(
        { ok: false, error: `Rate limit reached. Try again in ${rl.retryAfterSeconds}s.` },
        429,
        { 'Retry-After': String(rl.retryAfterSeconds) }
      )
    };
  }
  return { auth };
}

function chunkArray(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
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
  const guard = await guardAdmin(request, config);
  if (guard.response) return guard.response;

  const [projects, versions, comments] = await Promise.all([
    restCount(config, 'review_projects'),
    restCount(config, 'review_versions'),
    restCount(config, 'review_comments')
  ]);

  return jsonResponse({
    ok: true,
    admin: { id: guard.auth.userId, email: guard.auth.email },
    settings: withDefaultDeliverableTypes(guard.auth.settings),
    stats: { projects, versions, comments }
  });
}

export async function POST(request) {
  const config = readConfig();
  const guard = await guardAdmin(request, config);
  if (guard.response) return guard.response;

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }

  const action = String(body?.action || '').trim();
  const current = guard.auth.settings;

  try {
    if (action === 'save_settings') {
      if (body?.source === 'automated' && current?.manually_edited === true) {
        return jsonResponse(
          { ok: false, error: 'Blocked: review_site_settings has manual edits locked.' },
          409
        );
      }

      const sanitized = sanitizeSettingsInput(body?.patch || {});
      if (sanitized.error) return jsonResponse({ ok: false, error: sanitized.error }, 400);
      const patch = sanitized.patch;

      // Prevent admin from accidentally locking themselves out of the allowlist
      if (Array.isArray(patch.admin_allowlist_emails) && !patch.admin_allowlist_emails.includes(guard.auth.email)) {
        return jsonResponse(
          { ok: false, error: 'You cannot remove your own email from the Review Admin allowlist.' },
          400
        );
      }

      const mergedPatch = {
        ...patch,
        ...(patch.visibility_toggles
          ? { visibility_toggles: { ...(current?.visibility_toggles || {}), ...patch.visibility_toggles } }
          : {}),
        ...(patch.feature_flags
          ? { feature_flags: { ...(current?.feature_flags || {}), ...patch.feature_flags } }
          : {})
      };

      if (body?.dryRun === true) {
        return jsonResponse({
          ok: true,
          dryRun: true,
          patch: mergedPatch,
          manuallyEditedLocked: Boolean(current?.manually_edited)
        });
      }

      const res = await restPatch(config, 'review_site_settings?id=eq.global', {
        ...mergedPatch,
        manually_edited: true,
        updated_by: guard.auth.userId
      });
      if (!res.ok || !Array.isArray(res.data) || !res.data[0]) {
        return jsonResponse({ ok: false, error: 'Could not save review site settings.' }, 500);
      }
      return jsonResponse({ ok: true, dryRun: false, settings: res.data[0] });
    }

    if (action === 'upload_media') {
      const kind = String(body?.kind || '').trim();
      const contentType = String(body?.contentType || '').trim().toLowerCase();
      const rawBase64 = String(body?.dataBase64 || '').replace(/^data:[^;]+;base64,/i, '').trim();

      if (!ALLOWED_MEDIA_KINDS.has(kind)) {
        return jsonResponse({ ok: false, error: 'Invalid media kind.' }, 400);
      }
      const ext = ALLOWED_MEDIA_TYPES.get(contentType);
      if (!ext) {
        return jsonResponse({ ok: false, error: 'Unsupported image MIME type.' }, 400);
      }
      if (!rawBase64) {
        return jsonResponse({ ok: false, error: 'Missing image data.' }, 400);
      }
      const bytes = Buffer.from(rawBase64, 'base64');
      if (!bytes.length || bytes.length > MAX_MEDIA_BYTES) {
        return jsonResponse({ ok: false, error: 'Image must be between 1 byte and 2 MB.' }, 400);
      }

      const objectPath = `${kind}-${Date.now()}.${ext}`;
      const uploadRes = await fetch(`${config.supabaseUrl}/storage/v1/object/review-assets/${objectPath}`, {
        method: 'POST',
        headers: {
          apikey: config.serviceKey,
          Authorization: `Bearer ${config.serviceKey}`,
          'Content-Type': contentType,
          'x-upsert': 'true'
        },
        body: bytes
      });
      if (!uploadRes.ok) {
        return jsonResponse({ ok: false, error: 'Could not upload asset to Supabase Storage (review-assets).' }, 502);
      }
      const publicUrl = `${config.supabaseUrl}/storage/v1/object/public/review-assets/${objectPath}`;
      return jsonResponse({ ok: true, url: publicUrl, path: objectPath });
    }

    if (action === 'bulk_project_status') {
      const status = String(body?.status || '').trim();
      if (!PROJECT_STATUSES.has(status)) {
        return jsonResponse({ ok: false, error: 'Invalid target project status.' }, 400);
      }
      const rawIds = Array.isArray(body?.projectIds) ? body.projectIds : [];
      const uniqueIds = [...new Set(rawIds.map((id) => String(id || '').trim()).filter((id) => UUID_RE.test(id)))];
      if (!uniqueIds.length) {
        return jsonResponse({ ok: false, error: 'Provide at least one valid project UUID.' }, 400);
      }
      if (uniqueIds.length > BULK_MAX_ITEMS) {
        return jsonResponse({ ok: false, error: `Maximum ${BULK_MAX_ITEMS} projects per bulk call.` }, 400);
      }

      // Default dryRun to true unless caller explicitly passes dryRun: false
      const dryRun = body?.dryRun !== false;
      const batches = chunkArray(uniqueIds, BULK_BATCH_SIZE);

      if (dryRun) {
        return jsonResponse({
          ok: true,
          dryRun: true,
          status,
          batchSize: BULK_BATCH_SIZE,
          totalCount: uniqueIds.length,
          batchCount: batches.length,
          batches
        });
      }

      let processedCount = 0;
      for (const batch of batches) {
        const filter = `in.(${batch.map((id) => encodeURIComponent(id)).join(',')})`;
        const res = await restPatch(config, `review_projects?id=${filter}`, { status });
        if (!res.ok) {
          return jsonResponse(
            {
              ok: false,
              error: `Bulk update halted after ${processedCount} of ${uniqueIds.length} items.`,
              processedCount,
              batchSize: BULK_BATCH_SIZE
            },
            502
          );
        }
        processedCount += batch.length;
      }

      return jsonResponse({
        ok: true,
        dryRun: false,
        status,
        batchSize: BULK_BATCH_SIZE,
        processedCount,
        batchCount: batches.length
      });
    }

    return jsonResponse({ ok: false, error: 'Unsupported admin action.' }, 400);
  } catch (err) {
    console.error('[review/admin] POST error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Could not complete admin request.' }, 500);
  }
}
