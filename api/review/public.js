import crypto from 'node:crypto';
import { checkRateLimit, jsonResponse } from '../_lib/curatorAuth.js';
import {
  PLAYBACK_URL_TTL_SECONDS,
  attachR2PlaybackUrlsToVersions,
  attachR2VoiceUrlsToComments,
  buildSignedDriveProxyStreamUrl,
  extractGoogleDriveFileId,
  initGuestR2VoiceUpload,
  readDriveProxyConfig,
  signR2GetUrl
} from './_r2Handler.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GALLERY_SLUG_RE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;
const ALLOWED_GUEST_ROLES = new Set(['couple', 'client', 'guest']);
const ALLOWED_APPROVAL_STATUSES = new Set(['approved', 'changes_requested']);
const ALLOWED_VISIBILITIES = new Set(['public', 'team_only']);
const VOICE_BUCKET = 'review-voice-notes';
const VOICE_SIGN_TTL_SECONDS = 3600;
const FEEDBACK_CLOSED_MSG = 'Feedback is closed for this film. You can continue watching it here.';
const RECALLED_CUT_MSG = 'This cut is currently being updated by your studio. Please check back shortly.';

function recalledCutResponse() {
  return jsonResponse(
    {
      ok: false,
      recalled: true,
      hasCoupleDraft: false,
      error: RECALLED_CUT_MSG
    },
    403
  );
}

async function hasAnyApprovedVersion(config, projectId) {
  const res = await restGet(
    config,
    `review_versions?project_id=eq.${encodeURIComponent(projectId)}&approved_for_client_at=not.is.null&select=id&limit=1`
  );
  return Array.isArray(res.data) && res.data.length > 0;
}

function normalizeSlug(raw = '') {
  return String(raw || '').trim().replace(/^\/+|\/+$/g, '');
}

function normalizeGuestToken(raw = '') {
  const tok = String(raw ?? '').trim();
  if (tok.length < 8 || tok.length > 128) return '';
  return tok;
}

function tokensEqual(a = '', b = '') {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (!sa || !sb || sa.length !== sb.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sa, 'utf8'), Buffer.from(sb, 'utf8'));
  } catch {
    return false;
  }
}

function sanitizePublicComment(row, callerToken = '') {
  if (!row || typeof row !== 'object') return row;
  const storedToken = typeof row.guest_token === 'string' ? row.guest_token : '';
  const canEdit = Boolean(
    callerToken &&
      storedToken &&
      row.author_user_id == null &&
      tokensEqual(storedToken, callerToken)
  );
  const copy = { ...row };
  delete copy.guest_token;
  copy.canEdit = canEdit;
  return copy;
}

function normalizeGallerySlug(raw = '') {
  return normalizeSlug(raw).toLowerCase();
}

function isWorkspacePlanDowngraded(workspace) {
  if (!workspace || typeof workspace !== 'object') return false;
  const plan = String(workspace.plan || '').trim().toLowerCase();
  const status = String(workspace.plan_status || '').trim().toLowerCase();
  const now = Date.now();

  if (status === 'expired' || status === 'cancelled') return true;
  if (status === 'grace_period' && workspace.grace_period_ends_at) {
    const graceMs = new Date(workspace.grace_period_ends_at).getTime();
    if (Number.isFinite(graceMs) && graceMs < now) return true;
  }
  if (plan === 'individual_free' && workspace.last_plan_name) return true;
  if (
    (plan === 'individual_paid' || plan === 'studio_trial' || plan === 'studio_paid') &&
    workspace.plan_expires_at
  ) {
    const expMs = new Date(workspace.plan_expires_at).getTime();
    if (Number.isFinite(expMs) && expMs <= now) {
      if (status === 'grace_period' && workspace.grace_period_ends_at) {
        const graceMs = new Date(workspace.grace_period_ends_at).getTime();
        if (Number.isFinite(graceMs) && graceMs >= now) return false;
      }
      return true;
    }
  }
  return false;
}

function isFeedbackClosed(project, workspace = null) {
  if (!project) return true;
  if (isWorkspacePlanDowngraded(workspace)) return true;
  return false;
}

function feedbackClosedResponse() {
  return jsonResponse(
    {
      ok: false,
      feedbackClosed: true,
      error: FEEDBACK_CLOSED_MSG
    },
    403
  );
}

function readConfig() {
  return {
    supabaseUrl: String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    serviceKey: String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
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

async function restGet(config, path) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    headers: adminHeaders(config.serviceKey)
  });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  const data = await res.json().catch(() => null);
  return { ok: true, status: res.status, data };
}

async function restRpc(config, fnName, args = {}) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    headers: adminHeaders(config.serviceKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(args)
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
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
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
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

async function restDelete(config, path) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    method: 'DELETE',
    headers: adminHeaders(config.serviceKey, {
      Prefer: 'return=representation'
    })
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

function serializePublicProject(row, clientName = '', coupleNames = '', workspace = null) {
  const closed = isFeedbackClosed(row, workspace);
  // Intentionally omit workspace_id, plan_tier, plan_status, and billing fields.
  return {
    id: row.id,
    slug: row.slug,
    title: String(row.title || '').replace(/\s*—\s*/g, ' - ').trim(),
    description: row.description || '',
    status: row.status || 'in_review',
    pinMode: row.pin_mode || 'custom',
    shareRole: row.share_role === 'team_view' ? 'team_view' : 'client_view',
    expiresAt: row.expires_at || null,
    maxVoiceNoteSeconds: Number(row.max_voice_note_seconds) || 60,
    allowDownloads: Boolean(row.allow_downloads),
    commentsEnabled: !closed,
    feedbackClosed: closed,
    clientName: clientName || '',
    coupleNames: coupleNames || ''
  };
}

function isProjectExpired(project) {
  if (!project?.expires_at) return false;
  const expMs = new Date(project.expires_at).getTime();
  return Number.isFinite(expMs) && expMs < Date.now();
}

function expiredResponse(project, clientName = '', coupleNames = '') {
  return jsonResponse(
    {
      ok: false,
      expired: true,
      error: 'This review link has expired.',
      ...(project ? { project: serializePublicProject(project, clientName, coupleNames) } : {})
    },
    410
  );
}

function encodeStoragePath(objectPath = '') {
  return String(objectPath || '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function signVoiceNoteUrl(config, rawPath, expectedPrefix = '') {
  const path = String(rawPath || '').trim();
  if (
    !path ||
    !expectedPrefix ||
    path.startsWith('/') ||
    path.includes('..') ||
    /^https?:/i.test(path) ||
    !path.startsWith(expectedPrefix)
  ) {
    return '';
  }
  try {
    const res = await fetch(
      `${config.supabaseUrl}/storage/v1/object/sign/${VOICE_BUCKET}/${encodeStoragePath(path)}`,
      {
        method: 'POST',
        headers: adminHeaders(config.serviceKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ expiresIn: VOICE_SIGN_TTL_SECONDS })
      }
    );
    if (!res.ok) return '';
    const data = await res.json().catch(() => null);
    const signed = data?.signedURL || data?.signedUrl || '';
    if (!signed) return '';
    if (/^https?:\/\//i.test(signed)) return signed;
    const prefix = signed.startsWith('/storage/v1') ? '' : '/storage/v1';
    return `${config.supabaseUrl}${prefix}${signed.startsWith('/') ? '' : '/'}${signed}`;
  } catch {
    return '';
  }
}

async function attachSignedVoiceUrls(config, comments, expectedPrefix = '') {
  const list = Array.isArray(comments) ? comments : [];
  if (!expectedPrefix) return list;
  const uniquePaths = [
    ...new Set(
      list
        .map((c) => String(c?.voice_note_url || '').trim())
        .filter(
          (p) =>
            p &&
            !p.startsWith('/') &&
            !p.includes('..') &&
            !/^https?:/i.test(p) &&
            p.startsWith(expectedPrefix)
        )
    )
  ];
  if (!uniquePaths.length) return list;

  const signedMap = new Map();
  await Promise.all(
    uniquePaths.map(async (p) => {
      const signed = await signVoiceNoteUrl(config, p, expectedPrefix);
      if (signed) signedMap.set(p, signed);
    })
  );

  return list.map((c) => {
    const p = String(c?.voice_note_url || '').trim();
    const signed = p ? signedMap.get(p) || '' : '';
    return signed ? { ...c, voice_note_signed_url: signed } : c;
  });
}

function filterApprovedVersionsForClient(versions = []) {
  const approved = (Array.isArray(versions) ? versions : []).filter((v) => Boolean(v?.approved_for_client_at));
  // Keep latest approved snapshot per draft_number so couple switches cleanly between Draft 01, Draft 02, etc.
  const byDraft = new Map();
  for (const v of approved) {
    const draftNum = Math.max(1, Number(v.draft_number) || 1);
    const verNum = Math.max(1, Number(v.version_number) || 1);
    const prev = byDraft.get(draftNum);
    if (
      !prev ||
      verNum > (Number(prev.version_number) || 1) ||
      (verNum === (Number(prev.version_number) || 1) &&
        new Date(v.approved_for_client_at).getTime() > new Date(prev.approved_for_client_at).getTime())
    ) {
      byDraft.set(draftNum, v);
    }
  }
  return Array.from(byDraft.values()).sort((a, b) => {
    const dDiff = (Number(b.draft_number) || 1) - (Number(a.draft_number) || 1);
    if (dDiff !== 0) return dDiff;
    return (Number(b.version_number) || 1) - (Number(a.version_number) || 1);
  });
}

async function loadWorkspaceEntitlement(config, workspaceId) {
  if (!workspaceId) return null;
  const wsRes = await restGet(
    config,
    `workspaces?id=eq.${encodeURIComponent(workspaceId)}&select=plan,plan_status,plan_expires_at,last_plan_name,grace_period_ends_at&limit=1`
  );
  if (!wsRes.ok || !Array.isArray(wsRes.data) || !wsRes.data[0]) return null;
  return wsRes.data[0];
}

async function loadProjectHeaderData(config, slug) {
  const projRes = await restGet(
    config,
    `review_projects?slug=eq.${encodeURIComponent(slug)}&select=id,workspace_id,slug,title,description,status,pin_mode,share_role,expires_at,max_voice_note_seconds,allow_downloads,comments_enabled,feedback_closed_at,client_id,couple_id&limit=1`
  );
  if (!projRes.ok) return { error: 'Could not load review project.', status: 500 };
  const project = Array.isArray(projRes.data) ? projRes.data[0] : null;
  if (!project) return { error: 'Review project not found.', status: 404 };

  const [cliRes, cplRes, wsData, settingsRes] = await Promise.all([
    project.client_id
      ? restGet(config, `clients?id=eq.${encodeURIComponent(project.client_id)}&select=name&limit=1`)
      : Promise.resolve({ ok: true, data: [] }),
    project.couple_id
      ? restGet(config, `couples?id=eq.${encodeURIComponent(project.couple_id)}&select=names&limit=1`)
      : Promise.resolve({ ok: true, data: [] }),
    loadWorkspaceEntitlement(config, project.workspace_id),
    restRpc(config, 'get_public_review_site_settings', {})
  ]);

  const clientName = Array.isArray(cliRes.data) ? cliRes.data[0]?.name || '' : '';
  const coupleNames = Array.isArray(cplRes.data) ? cplRes.data[0]?.names || '' : '';
  const settings = settingsRes.ok && settingsRes.data && typeof settingsRes.data === 'object' ? settingsRes.data : null;

  return { project, clientName, coupleNames, workspace: wsData, settings };
}

async function loadGalleryContext(config, gallerySlug) {
  // 1. Check Review's auto-created couple portals first (supports couples with 0 deliverables)
  const portalRes = await restGet(
    config,
    `review_couple_portals?slug=eq.${encodeURIComponent(gallerySlug)}&select=id,workspace_id,client_id,couple_id,slug&limit=1`
  );
  const portal = Array.isArray(portalRes.data) ? portalRes.data[0] || null : null;
  if (portal?.couple_id && portal?.workspace_id) {
    const [projRes, cliRes, cplRes, settingsRes] = await Promise.all([
      restGet(
        config,
        `review_projects?couple_id=eq.${encodeURIComponent(portal.couple_id)}&workspace_id=eq.${encodeURIComponent(portal.workspace_id)}&select=id,workspace_id,client_id,couple_id,slug,title,expires_at,updated_at,created_at&order=created_at.asc`
      ),
      portal.client_id
        ? restGet(config, `clients?id=eq.${encodeURIComponent(portal.client_id)}&select=name&limit=1`)
        : Promise.resolve({ ok: true, data: [] }),
      restGet(config, `couples?id=eq.${encodeURIComponent(portal.couple_id)}&select=names&limit=1`),
      restRpc(config, 'get_public_review_site_settings', {})
    ]);
    const coupleProjects = Array.isArray(projRes.data) ? projRes.data : [];
    const clientName = Array.isArray(cliRes.data) ? cliRes.data[0]?.name || '' : '';
    const coupleNames = Array.isArray(cplRes.data) ? cplRes.data[0]?.names || '' : '';
    const settings = settingsRes.ok && settingsRes.data && typeof settingsRes.data === 'object' ? settingsRes.data : null;
    return {
      coupleId: portal.couple_id,
      workspaceId: portal.workspace_id,
      clientName,
      coupleNames,
      projects: coupleProjects,
      settings
    };
  }

  // 2. Fallback: match by review_projects slug prefix
  const prefix = `${gallerySlug}/`;
  const projRes = await restGet(
    config,
    `review_projects?slug=like.${encodeURIComponent(`${prefix}%`)}&select=id,workspace_id,client_id,couple_id,slug,title,expires_at,updated_at,created_at&order=created_at.asc`
  );
  if (!projRes.ok) return { error: 'Could not load gallery.', status: 500 };
  const matching = (Array.isArray(projRes.data) ? projRes.data : []).filter(
    (p) => typeof p?.slug === 'string' && p.slug.toLowerCase().startsWith(prefix) && p.couple_id
  );
  if (!matching.length) return { error: 'Gallery not found.', status: 404 };

  const coupleId = matching[0].couple_id;
  const workspaceId = matching[0].workspace_id;
  const clientId = matching[0].client_id;
  const coupleProjects = matching.filter((p) => p.couple_id === coupleId && p.workspace_id === workspaceId);

  const [cliRes, cplRes, settingsRes] = await Promise.all([
    clientId
      ? restGet(config, `clients?id=eq.${encodeURIComponent(clientId)}&select=name&limit=1`)
      : Promise.resolve({ ok: true, data: [] }),
    restGet(config, `couples?id=eq.${encodeURIComponent(coupleId)}&select=names&limit=1`),
    restRpc(config, 'get_public_review_site_settings', {})
  ]);

  const clientName = Array.isArray(cliRes.data) ? cliRes.data[0]?.name || '' : '';
  const coupleNames = Array.isArray(cplRes.data) ? cplRes.data[0]?.names || '' : '';
  const settings = settingsRes.ok && settingsRes.data && typeof settingsRes.data === 'object' ? settingsRes.data : null;

  return { coupleId, workspaceId, clientName, coupleNames, projects: coupleProjects, settings };
}

async function verifyGalleryPinOrResponse(config, coupleId, gallerySlug, pin, request) {
  const visitor = visitorHash(`gallery:${gallerySlug}`, getClientIp(request));
  const rpc = await restRpc(config, 'verify_couple_gallery_pin', {
    p_couple_id: coupleId,
    p_pin: String(pin ?? '').trim(),
    p_visitor: visitor
  });
  if (!rpc.ok || !rpc.data) {
    return { response: jsonResponse({ ok: false, error: 'Could not verify PIN right now.' }, 500) };
  }
  const check = rpc.data;
  if (check.locked) {
    return {
      response: jsonResponse(
        {
          ok: false,
          locked: true,
          scope: check.scope || 'visitor',
          error: check.error || 'Too many incorrect PIN attempts. Please try again later.'
        },
        429,
        { 'Retry-After': String(Number(check.retry_after_seconds) || 900) }
      )
    };
  }
  if (!check.ok) {
    const isNotFound = check.error === 'Gallery not found';
    return {
      response: jsonResponse(
        {
          ok: false,
          error: check.error || 'Incorrect PIN.',
          ...(typeof check.attempts_left === 'number' ? { attemptsLeft: check.attempts_left } : {})
        },
        isNotFound ? 404 : 401
      )
    };
  }
  return { check };
}

async function verifyPinOrResponse(config, slug, pin, request) {
  const visitor = visitorHash(slug, getClientIp(request));
  const rpc = await restRpc(config, 'verify_review_project_pin', {
    p_slug: slug,
    p_pin: String(pin ?? '').trim(),
    p_visitor: visitor
  });
  if (!rpc.ok || !rpc.data) {
    return { response: jsonResponse({ ok: false, error: 'Could not verify PIN right now.' }, 500) };
  }
  const check = rpc.data;
  if (check.expired) {
    return {
      response: jsonResponse(
        {
          ok: false,
          expired: true,
          error: check.error || 'This review link has expired.'
        },
        410
      )
    };
  }
  if (check.locked) {
    return {
      response: jsonResponse(
        {
          ok: false,
          locked: true,
          scope: check.scope || 'visitor',
          error: check.error || 'Too many incorrect PIN attempts. Please try again later.'
        },
        429,
        { 'Retry-After': String(Number(check.retry_after_seconds) || 900) }
      )
    };
  }
  if (!check.ok) {
    const isNotFound = check.error === 'Project not found';
    return {
      response: jsonResponse(
        {
          ok: false,
          error: check.error || 'Incorrect PIN.',
          ...(typeof check.attempts_left === 'number' ? { attemptsLeft: check.attempts_left } : {})
        },
        isNotFound ? 404 : 401
      )
    };
  }
  return { check };
}

async function rateLimitOrResponse(request, config) {
  const ip = getClientIp(request);
  const rl = await checkRateLimit(`review-public:${ip}`, 90, 60, config);
  if (!rl.allowed) {
    return jsonResponse({ ok: false, error: 'Too many requests. Please slow down.' }, 429, {
      'Retry-After': String(rl.retryAfterSeconds)
    });
  }
  return null;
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
  if (!config.supabaseUrl || !config.serviceKey) {
    return jsonResponse({ ok: false, error: 'Service is not configured.' }, 500);
  }

  const blocked = await rateLimitOrResponse(request, config);
  if (blocked) return blocked;

  const reqUrl = new URL(request.url);
  const rawGallery = reqUrl.searchParams.get('gallery');
  if (rawGallery !== null) {
    const gallerySlug = normalizeGallerySlug(rawGallery);
    if (!GALLERY_SLUG_RE.test(gallerySlug) || gallerySlug.length > 160) {
      return jsonResponse({ ok: false, error: 'Missing or invalid gallery path.' }, 400);
    }
    try {
      const ctx = await loadGalleryContext(config, gallerySlug);
      if (ctx.error) return jsonResponse({ ok: false, error: ctx.error }, ctx.status);
      return jsonResponse({
        ok: true,
        gallery: {
          path: `/${gallerySlug}`,
          clientName: ctx.clientName,
          coupleNames: ctx.coupleNames,
          pinRequired: true
        },
        settings: ctx.settings
      });
    } catch (err) {
      console.error('[review/public] GET gallery error:', err?.message || err);
      return jsonResponse({ ok: false, error: 'Could not load gallery.' }, 500);
    }
  }

  const slug = normalizeSlug(reqUrl.searchParams.get('slug') || '');
  if (!slug || slug.length > 160) {
    return jsonResponse({ ok: false, error: 'Missing or invalid review slug.' }, 400);
  }

  try {
    const loaded = await loadProjectHeaderData(config, slug);
    if (loaded.error) return jsonResponse({ ok: false, error: loaded.error }, loaded.status);
    if (isProjectExpired(loaded.project)) {
      return expiredResponse(loaded.project, loaded.clientName, loaded.coupleNames);
    }
    return jsonResponse({
      ok: true,
      project: serializePublicProject(loaded.project, loaded.clientName, loaded.coupleNames, loaded.workspace),
      settings: loaded.settings
    });
  } catch (err) {
    console.error('[review/public] GET error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Could not load review project.' }, 500);
  }
}

export async function POST(request) {
  const config = readConfig();
  if (!config.supabaseUrl || !config.serviceKey) {
    return jsonResponse({ ok: false, error: 'Service is not configured.' }, 500);
  }

  const blocked = await rateLimitOrResponse(request, config);
  if (blocked) return blocked;

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }

  const action = String(body?.action || '').trim();
  const pin = String(body?.pin ?? '').trim();

  // Master Couple Gallery actions (/<client-slug>/<couple-slug>)
  if (action === 'gallery_header' || action === 'gallery' || action === 'gallery_unlock') {
    const gallerySlug = normalizeGallerySlug(body?.gallerySlug || body?.slug || '');
    if (!GALLERY_SLUG_RE.test(gallerySlug) || gallerySlug.length > 160) {
      return jsonResponse({ ok: false, error: 'Missing or invalid gallery path.' }, 400);
    }
    try {
      const ctx = await loadGalleryContext(config, gallerySlug);
      if (ctx.error) return jsonResponse({ ok: false, error: ctx.error }, ctx.status);

      if (action === 'gallery_header') {
        return jsonResponse({
          ok: true,
          gallery: {
            path: `/${gallerySlug}`,
            clientName: ctx.clientName,
            coupleNames: ctx.coupleNames,
            pinRequired: true
          },
          settings: ctx.settings
        });
      }

      const activeProjects = ctx.projects.filter((p) => !isProjectExpired(p));
      const idFilter = activeProjects.length
        ? `in.(${activeProjects.map((p) => encodeURIComponent(p.id)).join(',')})`
        : '';

      const [pinRes, verRes] = await Promise.all([
        verifyGalleryPinOrResponse(config, ctx.coupleId, gallerySlug, pin, request),
        idFilter
          ? restGet(
              config,
              `review_versions?project_id=${idFilter}&approved_for_client_at=not.is.null&select=id,project_id,draft_number,version_number,approved_for_client_at&order=draft_number.desc,version_number.desc`
            )
          : Promise.resolve({ ok: true, data: [] })
      ]);
      if (pinRes.response) return pinRes.response;

      if (!activeProjects.length) {
        return jsonResponse({
          ok: true,
          gallery: { path: `/${gallerySlug}`, clientName: ctx.clientName, coupleNames: ctx.coupleNames },
          deliverables: [],
          settings: ctx.settings
        });
      }

      if (!verRes.ok) {
        return jsonResponse({ ok: false, error: 'Could not load approved deliverables.' }, 500);
      }

      // Double-check approved_for_client_at in JS so unapproved internal cuts can never leak.
      const approvedByProject = new Map();
      for (const v of Array.isArray(verRes.data) ? verRes.data : []) {
        if (!v?.approved_for_client_at || !v?.project_id) continue;
        if (!approvedByProject.has(v.project_id)) approvedByProject.set(v.project_id, []);
        approvedByProject.get(v.project_id).push(v);
      }

      const deliverables = [];
      for (const p of activeProjects) {
        const approvedList = approvedByProject.get(p.id);
        if (!approvedList || !approvedList.length) continue;
        const latestApprovedDraftNumber = approvedList.reduce(
          (max, v) => Math.max(max, Math.max(1, Number(v.draft_number) || 1)),
          1
        );
        const latestApprovedAt = approvedList.reduce((latest, v) => {
          const ts = new Date(v.approved_for_client_at).getTime();
          return Number.isFinite(ts) && ts > latest ? ts : latest;
        }, 0);
        const projUpdatedMs = new Date(p.updated_at || p.created_at || 0).getTime();
        const updatedAt = new Date(
          Math.max(latestApprovedAt || 0, Number.isFinite(projUpdatedMs) ? projUpdatedMs : 0) || Date.now()
        ).toISOString();

        // Strictly minimal public metadata — no internal cuts, notes, PINs, or billing copy.
        deliverables.push({
          title: p.title || '',
          path: `/${p.slug}`,
          slug: p.slug,
          latestApprovedDraftNumber,
          updatedAt
        });
      }

      deliverables.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

      return jsonResponse({
        ok: true,
        gallery: {
          path: `/${gallerySlug}`,
          clientName: ctx.clientName,
          coupleNames: ctx.coupleNames
        },
        deliverables,
        settings: ctx.settings
      });
    } catch (err) {
      console.error('[review/public] POST gallery error:', err?.message || err);
      return jsonResponse({ ok: false, error: 'Could not load gallery.' }, 500);
    }
  }

  const slug = normalizeSlug(body?.slug || '');
  if (!slug || slug.length > 160) {
    return jsonResponse({ ok: false, error: 'Missing or invalid review slug.' }, 400);
  }

  try {
    if (action === 'header') {
      const loaded = await loadProjectHeaderData(config, slug);
      if (loaded.error) return jsonResponse({ ok: false, error: loaded.error }, loaded.status);
      if (isProjectExpired(loaded.project)) {
        return expiredResponse(loaded.project, loaded.clientName, loaded.coupleNames);
      }
      return jsonResponse({
        ok: true,
        project: serializePublicProject(loaded.project, loaded.clientName, loaded.coupleNames, loaded.workspace),
        settings: loaded.settings
      });
    }

    const ALLOWED_ACTIONS = new Set([
      'unlock',
      'comment',
      'edit_comment',
      'delete_comment',
      'approve',
      'r2_get_playback_url',
      'drive_stream_url',
      'r2_init_voice_upload'
    ]);
    if (!ALLOWED_ACTIONS.has(action)) {
      return jsonResponse({ ok: false, error: 'Unsupported action.' }, 400);
    }

    const callerGuestToken = normalizeGuestToken(body?.guestToken ?? body?.guest_token ?? '');

    if (action === 'unlock') {
      // Run PIN verification and project row lookup in parallel; never leak project data on bad PIN.
      const [pinResult, projRes] = await Promise.all([
        verifyPinOrResponse(config, slug, pin, request),
        restGet(
          config,
          `review_projects?slug=eq.${encodeURIComponent(slug)}&select=id,workspace_id,slug,title,description,status,pin_mode,share_role,expires_at,max_voice_note_seconds,allow_downloads,comments_enabled,feedback_closed_at,client_id,couple_id&limit=1`
        )
      ]);
      if (pinResult.response) return pinResult.response;
      if (!projRes.ok) return jsonResponse({ ok: false, error: 'Could not load review project.' }, 500);
      const project = Array.isArray(projRes.data) ? projRes.data[0] : null;
      if (!project) return jsonResponse({ ok: false, error: 'Review project not found.' }, 404);

      if (isProjectExpired(project)) {
        return expiredResponse(project);
      }

      const isTeamView = project.share_role === 'team_view';
      const visFilter = isTeamView ? '' : '&visibility=eq.public';
      const approvedFilter = isTeamView ? '' : '&approved_for_client_at=not.is.null';

      const [cliRes, cplRes, workspace, settingsRes, verRes, cmtRes] = await Promise.all([
        project.client_id
          ? restGet(config, `clients?id=eq.${encodeURIComponent(project.client_id)}&select=name&limit=1`)
          : Promise.resolve({ ok: true, data: [] }),
        project.couple_id
          ? restGet(config, `couples?id=eq.${encodeURIComponent(project.couple_id)}&select=names&limit=1`)
          : Promise.resolve({ ok: true, data: [] }),
        loadWorkspaceEntitlement(config, project.workspace_id),
        restRpc(config, 'get_public_review_site_settings', {}),
        restGet(
          config,
          `review_versions?project_id=eq.${encodeURIComponent(project.id)}${approvedFilter}&select=id,project_id,draft_number,version_number,version_label,video_label,default_fps,timeline_start_tc,source_type,source_provider,source_url,storage_key,storage_provider,r2_object_key,file_size_bytes,expires_at,thumbnail_url,duration_seconds,status,approved_at,approved_for_client_at,approved_by_name,notes,created_at&order=draft_number.desc,version_number.desc`
        ),
        restGet(
          config,
          `review_comments?project_id=eq.${encodeURIComponent(project.id)}${visFilter}&select=id,version_id,project_id,parent_id,short_code,timecode_seconds,end_time_seconds,author_user_id,author_name,author_role,author_type,guest_name,guest_email,guest_token,visibility,body,voice_note_url,voice_r2_key,voice_size_bytes,voice_note_duration_sec,voice_note_transcript,transcript_en,is_locked,resolved,resolved_at,created_at&order=timecode_seconds.asc.nullslast,created_at.asc`
        )
      ]);
      if (!verRes.ok || !cmtRes.ok) {
        return jsonResponse({ ok: false, error: 'Could not load project versions or comments.' }, 500);
      }

      const clientName = Array.isArray(cliRes.data) ? cliRes.data[0]?.name || '' : '';
      const coupleNames = Array.isArray(cplRes.data) ? cplRes.data[0]?.names || '' : '';
      const settings =
        settingsRes.ok && settingsRes.data && typeof settingsRes.data === 'object' ? settingsRes.data : null;

      const rawVersions = Array.isArray(verRes.data) ? verRes.data : [];
      const filteredVersions = isTeamView ? rawVersions : filterApprovedVersionsForClient(rawVersions);
      if (!isTeamView && filteredVersions.length === 0) {
        return jsonResponse({
          ok: true,
          hasCoupleDraft: false,
          recalled: true,
          project: serializePublicProject(project, clientName, coupleNames, workspace),
          versions: [],
          comments: [],
          settings
        });
      }
      const versionsWithR2 = await attachR2PlaybackUrlsToVersions(filteredVersions);
      const driveProxyCfg = readDriveProxyConfig();
      const versions = driveProxyCfg.configured
        ? versionsWithR2.map((v) => {
            if (v?.source_provider !== 'google_drive' || !v?.source_url) return v;
            const fid = extractGoogleDriveFileId(v.source_url);
            const streamUrl = fid ? buildSignedDriveProxyStreamUrl(fid, driveProxyCfg, PLAYBACK_URL_TTL_SECONDS) : '';
            return streamUrl ? { ...v, drive_stream_url: streamUrl } : v;
          })
        : versionsWithR2;
      const approvedVersionIds = new Set(versions.map((v) => v.id));

      const rawComments = Array.isArray(cmtRes.data) ? cmtRes.data : [];
      const scopedComments = isTeamView
        ? rawComments
        : rawComments.filter((c) => c?.visibility !== 'team_only' && approvedVersionIds.has(c?.version_id));
      const expectedPrefix =
        project.workspace_id && project.id ? `${project.workspace_id}/${project.id}/` : '';
      const legacySignedComments = await attachSignedVoiceUrls(config, scopedComments, expectedPrefix);
      const signedComments = await attachR2VoiceUrlsToComments(legacySignedComments);
      const authorIds = [...new Set(signedComments.map((c) => c?.author_user_id).filter((id) => UUID_RE.test(String(id || ''))))];
      const authorNameById = new Map();
      if (authorIds.length) {
        const idsCsv = authorIds.map((id) => encodeURIComponent(id)).join(',');
        const pRes = await restGet(config, `profiles?id=in.(${idsCsv})&select=id,name,email&limit=100`);
        for (const p of Array.isArray(pRes.data) ? pRes.data : []) {
          const clean = String(p?.name || '').trim();
          const local = String(p?.email || '').split('@')[0].trim().toLowerCase();
          if (p?.id && clean && !clean.includes('@') && (!local || clean.toLowerCase() !== local)) {
            authorNameById.set(p.id, clean);
          }
        }
      }
      const comments = signedComments.map((c) => {
        const resolved = c?.author_user_id ? authorNameById.get(c.author_user_id) : '';
        return sanitizePublicComment(resolved ? { ...c, author_name: resolved } : c, callerGuestToken);
      });

      // Best-effort non-blocking couple_viewed log when caller signals a new session view
      if (body?.logView === true && !isTeamView && versions[0]?.id && project.workspace_id) {
        const draftLabel = `Draft ${String(Math.max(1, Number(versions[0].draft_number) || 1)).padStart(2, '0')}`;
        fetch(`${config.supabaseUrl}/rest/v1/review_activity_log`, {
          method: 'POST',
          headers: adminHeaders(config.serviceKey, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
          body: JSON.stringify({
            workspace_id: project.workspace_id,
            project_id: project.id,
            version_id: versions[0].id,
            event_type: 'couple_viewed',
            actor_type: 'couple_guest',
            actor_name: coupleNames || 'Couple',
            actor_role: 'Couple',
            metadata: { draftLabel }
          })
        }).catch(() => {});
      }

      return jsonResponse({
        ok: true,
        hasCoupleDraft: true,
        recalled: false,
        project: serializePublicProject(project, clientName, coupleNames, workspace),
        versions,
        comments,
        settings
      });
    }

    const pinResult = await verifyPinOrResponse(config, slug, pin, request);
    if (pinResult.response) return pinResult.response;

    const loaded = await loadProjectHeaderData(config, slug);
    if (loaded.error) return jsonResponse({ ok: false, error: loaded.error }, loaded.status);
    const { project, clientName, coupleNames, workspace, settings } = loaded;

    if (isProjectExpired(project)) {
      return expiredResponse(project, clientName, coupleNames);
    }

    const isTeamView = project.share_role === 'team_view';

    if (action === 'r2_get_playback_url') {
      if (!isTeamView && !(await hasAnyApprovedVersion(config, project.id))) {
        return recalledCutResponse();
      }
      const versionId = String(body?.versionId || '').trim();
      if (!UUID_RE.test(versionId)) {
        return jsonResponse({ ok: false, error: 'Valid versionId is required.' }, 400);
      }
      const verRes = await restGet(
        config,
        `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id,r2_object_key,storage_key,storage_provider,approved_for_client_at&limit=1`
      );
      const ver = Array.isArray(verRes.data) ? verRes.data[0] || null : null;
      if (!ver || (!isTeamView && !ver.approved_for_client_at)) {
        return jsonResponse({ ok: false, error: 'Review version not found for this project.' }, 404);
      }
      const key = ver.r2_object_key || (ver.storage_provider === 'r2' ? ver.storage_key : '');
      if (!key) {
        return jsonResponse({ ok: false, error: 'No R2 object for this version.' }, 404);
      }
      const url = signR2GetUrl(key, PLAYBACK_URL_TTL_SECONDS);
      if (!url) return jsonResponse({ ok: false, error: 'R2 storage is not configured.' }, 500);
      return jsonResponse({ ok: true, url, expiresIn: PLAYBACK_URL_TTL_SECONDS });
    }

    if (action === 'drive_stream_url') {
      if (!isTeamView && !(await hasAnyApprovedVersion(config, project.id))) {
        return recalledCutResponse();
      }
      const versionId = String(body?.versionId || body?.version_id || '').trim();
      if (!UUID_RE.test(versionId)) {
        return jsonResponse({ ok: false, error: 'Valid versionId is required.' }, 400);
      }
      const verRes = await restGet(
        config,
        `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id,source_provider,source_url,approved_for_client_at&limit=1`
      );
      const ver = Array.isArray(verRes.data) ? verRes.data[0] || null : null;
      if (!ver || (!isTeamView && !ver.approved_for_client_at)) {
        return jsonResponse({ ok: false, error: 'Review version not found for this project.' }, 404);
      }
      const fileId = extractGoogleDriveFileId(ver.source_url || '');
      if (!fileId) {
        return jsonResponse({ ok: false, error: 'No Google Drive link for this version.' }, 404);
      }
      const proxyCfg = readDriveProxyConfig();
      if (proxyCfg.configured) {
        const url = buildSignedDriveProxyStreamUrl(fileId, proxyCfg, PLAYBACK_URL_TTL_SECONDS);
        return jsonResponse({ ok: true, configured: true, url, fileId, expiresIn: PLAYBACK_URL_TTL_SECONDS });
      }
      return jsonResponse({
        ok: true,
        configured: false,
        url: `/api/review/drive-stream?id=${encodeURIComponent(fileId)}`,
        fileId
      });
    }

    if (action === 'r2_init_voice_upload') {
      if (!isTeamView && !(await hasAnyApprovedVersion(config, project.id))) {
        return recalledCutResponse();
      }
      if (isFeedbackClosed(project, workspace)) {
        return feedbackClosedResponse();
      }
      return await initGuestR2VoiceUpload({
        config,
        project,
        body,
        helpers: { restGet, restInsert }
      });
    }

    if (action === 'comment') {
      if (!isTeamView && !(await hasAnyApprovedVersion(config, project.id))) {
        return recalledCutResponse();
      }
      // Neutral HTTP 403 when feedback is closed/disabled or workspace plan is downgraded.
      if (isFeedbackClosed(project, workspace)) {
        return feedbackClosedResponse();
      }

      const versionId = String(body?.versionId || '').trim();
      const parentId = body?.parentId ? String(body.parentId).trim() : null;
      const authorName = String(body?.authorName || '').trim().slice(0, 120);
      const guestEmail = String(body?.guestEmail || '').trim().slice(0, 200);
      const rawRole = String(body?.authorRole || 'couple').trim().toLowerCase();
      const authorRole = ALLOWED_GUEST_ROLES.has(rawRole) ? rawRole : 'couple';
      const rawVis = String(body?.visibility || 'public').trim().toLowerCase();
      let visibility = isTeamView && ALLOWED_VISIBILITIES.has(rawVis) ? rawVis : 'public';
      const commentBody = String(body?.body || '').trim().slice(0, 4000);
      const rawVoiceUrl = String(body?.voiceNoteUrl ?? body?.voice_note_url ?? '').trim();
      const rawVoiceR2Key = String(body?.voiceR2Key ?? body?.voice_r2_key ?? '').trim();
      const rawVoiceSizeBytes = Number(body?.voiceSizeBytes ?? body?.voice_size_bytes);
      const rawVoiceDur = body?.voiceNoteDurationSec ?? body?.voice_note_duration_sec;
      const voiceNoteTranscript = String(body?.voiceNoteTranscript ?? body?.voice_note_transcript ?? '')
        .trim()
        .slice(0, 4000);
      const transcriptEn = String(body?.transcriptEn ?? body?.transcript_en ?? '')
        .trim()
        .slice(0, 4000);

      const expectedVoicePrefix =
        project.workspace_id && project.id ? `${project.workspace_id}/${project.id}/` : '';
      const expectedR2VoicePrefix = project.workspace_id ? `workspaces/${project.workspace_id}/voice-notes/` : '';
      let voiceNoteUrl = '';
      let voiceR2Key = '';
      let voiceSizeBytes = null;
      let voiceNoteDurationSec = null;
      if (rawVoiceR2Key) {
        if (
          !expectedR2VoicePrefix ||
          rawVoiceR2Key.startsWith('/') ||
          rawVoiceR2Key.includes('..') ||
          /^https?:/i.test(rawVoiceR2Key) ||
          !rawVoiceR2Key.startsWith(expectedR2VoicePrefix)
        ) {
          return jsonResponse({ ok: false, error: 'Invalid R2 voice note key.' }, 400);
        }
        voiceR2Key = rawVoiceR2Key;
        if (Number.isFinite(rawVoiceSizeBytes) && rawVoiceSizeBytes > 0) {
          voiceSizeBytes = Math.floor(rawVoiceSizeBytes);
        }
        if (rawVoiceDur !== null && rawVoiceDur !== undefined && rawVoiceDur !== '') {
          const parsedDur = Number(rawVoiceDur);
          if (Number.isFinite(parsedDur) && parsedDur > 0 && parsedDur <= 305) {
            voiceNoteDurationSec = Number(parsedDur.toFixed(2));
          }
        }
      }
      if (rawVoiceUrl) {
        if (
          !expectedVoicePrefix ||
          rawVoiceUrl.startsWith('/') ||
          rawVoiceUrl.includes('..') ||
          /^https?:/i.test(rawVoiceUrl) ||
          !rawVoiceUrl.startsWith(expectedVoicePrefix)
        ) {
          return jsonResponse({ ok: false, error: 'Invalid voice note path.' }, 400);
        }
        voiceNoteUrl = rawVoiceUrl;
        if (rawVoiceDur !== null && rawVoiceDur !== undefined && rawVoiceDur !== '') {
          const parsedDur = Number(rawVoiceDur);
          if (Number.isFinite(parsedDur) && parsedDur > 0 && parsedDur <= 305) {
            voiceNoteDurationSec = Number(parsedDur.toFixed(2));
          }
        }
      }

      let timecodeSeconds = null;
      if (body?.timecodeSeconds !== null && body?.timecodeSeconds !== undefined && body?.timecodeSeconds !== '') {
        const parsed = Number(body.timecodeSeconds);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 864000) {
          return jsonResponse({ ok: false, error: 'Invalid timecode value.' }, 400);
        }
        timecodeSeconds = Number(parsed.toFixed(3));
      }

      let endTimeSeconds = null;
      if (body?.endTimeSeconds !== null && body?.endTimeSeconds !== undefined && body?.endTimeSeconds !== '') {
        const parsedEnd = Number(body.endTimeSeconds);
        if (
          !Number.isInteger(parsedEnd) ||
          parsedEnd < 0 ||
          parsedEnd > 864000 ||
          timecodeSeconds === null ||
          parsedEnd < timecodeSeconds
        ) {
          return jsonResponse({ ok: false, error: 'Invalid end time range.' }, 400);
        }
        endTimeSeconds = parsedEnd;
      }

      if (!UUID_RE.test(versionId)) {
        return jsonResponse({ ok: false, error: 'Valid versionId is required.' }, 400);
      }
      if (!authorName) {
        return jsonResponse({ ok: false, error: 'Please enter your name.' }, 400);
      }
      if (guestEmail && !EMAIL_RE.test(guestEmail)) {
        return jsonResponse({ ok: false, error: 'Please enter a valid email address or leave it blank.' }, 400);
      }
      const effectiveBody = commentBody || (voiceNoteUrl || voiceR2Key ? voiceNoteTranscript || 'Voice note' : '');
      if (!effectiveBody) {
        return jsonResponse({ ok: false, error: 'Comment text cannot be empty.' }, 400);
      }

      const verCheck = await restGet(
        config,
        `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id,approved_for_client_at&limit=1`
      );
      const verRow = Array.isArray(verCheck.data) ? verCheck.data[0] : null;
      if (!verCheck.ok || !verRow) {
        return jsonResponse({ ok: false, error: 'Review version not found for this project.' }, 404);
      }
      if (!isTeamView && !verRow.approved_for_client_at) {
        return jsonResponse({ ok: false, error: 'Review version not found for this project.' }, 404);
      }

      if (parentId) {
        if (!UUID_RE.test(parentId)) {
          return jsonResponse({ ok: false, error: 'Invalid parentId.' }, 400);
        }
        const parentCheck = await restGet(
          config,
          `review_comments?id=eq.${encodeURIComponent(parentId)}&version_id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id,visibility&limit=1`
        );
        const parentRow = Array.isArray(parentCheck.data) ? parentCheck.data[0] : null;
        if (!parentCheck.ok || !parentRow) {
          return jsonResponse({ ok: false, error: 'Parent comment not found.' }, 404);
        }
        if (!isTeamView && parentRow.visibility === 'team_only') {
          return jsonResponse({ ok: false, error: 'Parent comment not found.' }, 404);
        }
        if (isTeamView && parentRow.visibility === 'team_only') {
          visibility = 'team_only';
        }
      }

      const insRow = {
        version_id: versionId,
        project_id: project.id,
        workspace_id: project.workspace_id,
        parent_id: parentId,
        timecode_seconds: parentId ? null : timecodeSeconds,
        end_time_seconds: parentId ? null : endTimeSeconds,
        author_user_id: null,
        author_name: authorName,
        author_role: authorRole,
        author_type: 'guest',
        guest_name: authorName,
        guest_email: guestEmail,
        guest_token: callerGuestToken || null,
        visibility,
        body: effectiveBody
      };
      if (voiceNoteUrl) {
        insRow.voice_note_url = voiceNoteUrl;
        insRow.voice_note_duration_sec = voiceNoteDurationSec;
        insRow.voice_note_transcript = voiceNoteTranscript;
      }
      if (voiceR2Key) {
        insRow.voice_r2_key = voiceR2Key;
        insRow.voice_size_bytes = voiceSizeBytes;
        insRow.voice_note_duration_sec = voiceNoteDurationSec;
        insRow.voice_note_transcript = voiceNoteTranscript;
      }
      if (transcriptEn) {
        insRow.transcript_en = transcriptEn;
      }

      const ins = await restInsert(config, 'review_comments', insRow);
      if (!ins.ok || !Array.isArray(ins.data) || !ins.data[0]) {
        return jsonResponse({ ok: false, error: 'Could not save comment.' }, 500);
      }
      const savedComment = ins.data[0];
      if (voiceR2Key) {
        const r2Signed = signR2GetUrl(voiceR2Key, PLAYBACK_URL_TTL_SECONDS);
        if (r2Signed) savedComment.voice_note_signed_url = r2Signed;
        await restPatch(
          config,
          `review_storage_objects?object_key=eq.${encodeURIComponent(voiceR2Key)}&workspace_id=eq.${encodeURIComponent(project.workspace_id)}`,
          { status: 'ready', comment_id: savedComment.id }
        ).catch(() => null);
      } else if (voiceNoteUrl && expectedVoicePrefix) {
        const signed = await signVoiceNoteUrl(config, voiceNoteUrl, expectedVoicePrefix);
        if (signed) savedComment.voice_note_signed_url = signed;
      }
      return jsonResponse({ ok: true, comment: sanitizePublicComment(savedComment, callerGuestToken) }, 201);
    }

    if (action === 'edit_comment' || action === 'delete_comment') {
      if (isFeedbackClosed(project, workspace)) {
        return feedbackClosedResponse();
      }
      const commentId = String(body?.commentId || '').trim();
      if (!UUID_RE.test(commentId)) {
        return jsonResponse({ ok: false, error: 'Valid commentId is required.' }, 400);
      }
      if (!callerGuestToken) {
        return jsonResponse({ ok: false, error: 'Not authorized to modify this comment.' }, 403);
      }

      const cmtRes = await restGet(
        config,
        `review_comments?id=eq.${encodeURIComponent(commentId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id,version_id,project_id,author_user_id,author_type,author_role,guest_token,voice_note_url,body&limit=1`
      );
      const existing = Array.isArray(cmtRes.data) ? cmtRes.data[0] : null;
      if (!cmtRes.ok || !existing) {
        return jsonResponse({ ok: false, error: 'Comment not found.' }, 404);
      }
      if (existing.author_user_id !== null || !tokensEqual(existing.guest_token, callerGuestToken)) {
        return jsonResponse({ ok: false, error: 'You can only edit or delete your own comments.' }, 403);
      }

      if (action === 'edit_comment') {
        const nextBody = String(body?.body || '').trim().slice(0, 4000);
        if (!nextBody) {
          return jsonResponse({ ok: false, error: 'Comment text cannot be empty.' }, 400);
        }
        const patchRes = await restPatch(
          config,
          `review_comments?id=eq.${encodeURIComponent(commentId)}&project_id=eq.${encodeURIComponent(project.id)}`,
          { body: nextBody }
        );
        if (!patchRes.ok || !Array.isArray(patchRes.data) || !patchRes.data[0]) {
          return jsonResponse({ ok: false, error: 'Could not update comment.' }, 500);
        }
        const updated = patchRes.data[0];
        const expectedVoicePrefix =
          project.workspace_id && project.id ? `${project.workspace_id}/${project.id}/` : '';
        if (updated.voice_note_url && expectedVoicePrefix) {
          const signed = await signVoiceNoteUrl(config, updated.voice_note_url, expectedVoicePrefix);
          if (signed) updated.voice_note_signed_url = signed;
        }
        return jsonResponse({ ok: true, comment: sanitizePublicComment(updated, callerGuestToken) });
      }

      const delRes = await restDelete(
        config,
        `review_comments?id=eq.${encodeURIComponent(commentId)}&project_id=eq.${encodeURIComponent(project.id)}`
      );
      if (!delRes.ok) {
        return jsonResponse({ ok: false, error: 'Could not delete comment.' }, 500);
      }
      return jsonResponse({ ok: true, deletedId: commentId });
    }

    // action === 'approve'
    if (!isTeamView && !(await hasAnyApprovedVersion(config, project.id))) {
      return recalledCutResponse();
    }
    if (isFeedbackClosed(project, workspace)) {
      return feedbackClosedResponse();
    }

    const requirePin = Boolean(settings?.feature_flags?.requirePinForGuests);
    if (requirePin && (project.pin_mode === 'none' || pinResult.check?.pin_mode === 'none' || !pin)) {
      return jsonResponse(
        { ok: false, error: 'PIN verification is required to submit approvals on this review link.' },
        403
      );
    }

    const versionId = String(body?.versionId || '').trim();
    const status = String(body?.status || '').trim();
    const approverName = String(body?.approverName || '').trim().slice(0, 120);

    if (!UUID_RE.test(versionId)) {
      return jsonResponse({ ok: false, error: 'Valid versionId is required.' }, 400);
    }
    if (!ALLOWED_APPROVAL_STATUSES.has(status)) {
      return jsonResponse({ ok: false, error: 'Status must be approved or changes_requested.' }, 400);
    }
    if (!approverName) {
      return jsonResponse({ ok: false, error: 'Please enter your name before submitting.' }, 400);
    }

    const verCheck = await restGet(
      config,
      `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id,approved_for_client_at&limit=1`
    );
    const verRow = Array.isArray(verCheck.data) ? verCheck.data[0] : null;
    if (!verCheck.ok || !verRow) {
      return jsonResponse({ ok: false, error: 'Review version not found for this project.' }, 404);
    }
    if (!isTeamView && !verRow.approved_for_client_at) {
      return jsonResponse({ ok: false, error: 'Review version not found for this project.' }, 404);
    }

    const nowIso = new Date().toISOString();
    const verPatch = {
      status,
      approved_at: status === 'approved' ? nowIso : null,
      approved_by_name: approverName
    };
    if (status === 'approved') {
      verPatch.couple_signed_off_by_name = approverName;
      verPatch.couple_signed_off_at = nowIso;
    }

    const patchRes = await restPatch(
      config,
      `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}`,
      verPatch
    );
    if (!patchRes.ok || !Array.isArray(patchRes.data) || !patchRes.data[0]) {
      return jsonResponse({ ok: false, error: 'Could not update version status.' }, 500);
    }

    await restPatch(
      config,
      `review_projects?id=eq.${encodeURIComponent(project.id)}`,
      { status }
    );

    if (project.workspace_id) {
      fetch(`${config.supabaseUrl}/rest/v1/review_activity_log`, {
        method: 'POST',
        headers: adminHeaders(config.serviceKey, { 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
        body: JSON.stringify({
          workspace_id: project.workspace_id,
          project_id: project.id,
          version_id: versionId,
          event_type: status === 'approved' ? 'couple_approved_cut' : 'couple_requested_changes',
          actor_type: 'couple_guest',
          actor_name: approverName,
          actor_role: 'Couple',
          metadata: { status }
        })
      }).catch(() => {});
    }

    return jsonResponse({ ok: true, version: patchRes.data[0], projectStatus: status });
  } catch (err) {
    console.error('[review/public] POST error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Could not process review request.' }, 500);
  }
}
