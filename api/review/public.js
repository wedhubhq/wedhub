import crypto from 'node:crypto';
import { checkRateLimit, jsonResponse } from '../_lib/curatorAuth.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_GUEST_ROLES = new Set(['couple', 'client', 'guest']);
const ALLOWED_APPROVAL_STATUSES = new Set(['approved', 'changes_requested']);
const ALLOWED_VISIBILITIES = new Set(['public', 'team_only']);
const VOICE_BUCKET = 'review-voice-notes';
const VOICE_SIGN_TTL_SECONDS = 3600;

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

function serializePublicProject(row, clientName = '', coupleNames = '') {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title || '',
    description: row.description || '',
    status: row.status || 'in_review',
    pinMode: row.pin_mode || 'custom',
    shareRole: row.share_role === 'team_view' ? 'team_view' : 'client_view',
    planTier: row.plan_tier || 'free',
    expiresAt: row.expires_at || null,
    maxVoiceNoteSeconds: Number(row.max_voice_note_seconds) || 60,
    allowDownloads: Boolean(row.allow_downloads),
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

async function loadProjectHeaderData(config, slug) {
  const projRes = await restGet(
    config,
    `review_projects?slug=eq.${encodeURIComponent(slug)}&select=id,workspace_id,slug,title,description,status,pin_mode,share_role,plan_tier,expires_at,max_voice_note_seconds,allow_downloads,client_id,couple_id&limit=1`
  );
  if (!projRes.ok) return { error: 'Could not load review project.', status: 500 };
  const project = Array.isArray(projRes.data) ? projRes.data[0] : null;
  if (!project) return { error: 'Review project not found.', status: 404 };

  const [cliRes, cplRes, settingsRes] = await Promise.all([
    project.client_id
      ? restGet(config, `clients?id=eq.${encodeURIComponent(project.client_id)}&select=name&limit=1`)
      : Promise.resolve({ ok: true, data: [] }),
    project.couple_id
      ? restGet(config, `couples?id=eq.${encodeURIComponent(project.couple_id)}&select=names&limit=1`)
      : Promise.resolve({ ok: true, data: [] }),
    restRpc(config, 'get_public_review_site_settings', {})
  ]);

  const clientName = Array.isArray(cliRes.data) ? cliRes.data[0]?.name || '' : '';
  const coupleNames = Array.isArray(cplRes.data) ? cplRes.data[0]?.names || '' : '';
  const settings = settingsRes.ok && settingsRes.data && typeof settingsRes.data === 'object' ? settingsRes.data : null;

  return { project, clientName, coupleNames, settings };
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
  const slug = String(reqUrl.searchParams.get('slug') || '').trim();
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
      project: serializePublicProject(loaded.project, loaded.clientName, loaded.coupleNames),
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
  const slug = String(body?.slug || '').trim();
  const pin = String(body?.pin ?? '').trim();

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
        project: serializePublicProject(loaded.project, loaded.clientName, loaded.coupleNames),
        settings: loaded.settings
      });
    }

    if (action !== 'unlock' && action !== 'comment' && action !== 'approve') {
      return jsonResponse({ ok: false, error: 'Unsupported action.' }, 400);
    }

    const pinResult = await verifyPinOrResponse(config, slug, pin, request);
    if (pinResult.response) return pinResult.response;

    const loaded = await loadProjectHeaderData(config, slug);
    if (loaded.error) return jsonResponse({ ok: false, error: loaded.error }, loaded.status);
    const { project, clientName, coupleNames, settings } = loaded;

    if (isProjectExpired(project)) {
      return expiredResponse(project, clientName, coupleNames);
    }

    const isTeamView = project.share_role === 'team_view';

    if (action === 'unlock') {
      const visFilter = isTeamView ? '' : '&visibility=eq.public';
      const [verRes, cmtRes] = await Promise.all([
        restGet(
          config,
          `review_versions?project_id=eq.${encodeURIComponent(project.id)}&select=id,project_id,version_number,version_label,video_label,default_fps,timeline_start_tc,source_type,source_provider,source_url,storage_key,thumbnail_url,duration_seconds,status,approved_at,approved_by_name,notes,created_at&order=version_number.desc`
        ),
        restGet(
          config,
          `review_comments?project_id=eq.${encodeURIComponent(project.id)}${visFilter}&select=id,version_id,project_id,parent_id,short_code,timecode_seconds,author_name,author_role,author_type,guest_name,guest_email,visibility,body,voice_note_url,voice_note_duration_sec,voice_note_transcript,is_locked,resolved,resolved_at,created_at&order=timecode_seconds.asc.nullslast,created_at.asc`
        )
      ]);
      if (!verRes.ok || !cmtRes.ok) {
        return jsonResponse({ ok: false, error: 'Could not load project versions or comments.' }, 500);
      }
      const rawComments = Array.isArray(cmtRes.data) ? cmtRes.data : [];
      const scopedComments = isTeamView ? rawComments : rawComments.filter((c) => c?.visibility !== 'team_only');
      const expectedPrefix =
        project.workspace_id && project.id ? `${project.workspace_id}/${project.id}/` : '';
      const comments = await attachSignedVoiceUrls(config, scopedComments, expectedPrefix);

      return jsonResponse({
        ok: true,
        project: serializePublicProject(project, clientName, coupleNames),
        versions: Array.isArray(verRes.data) ? verRes.data : [],
        comments,
        settings
      });
    }

    if (action === 'comment') {
      const versionId = String(body?.versionId || '').trim();
      const parentId = body?.parentId ? String(body.parentId).trim() : null;
      const authorName = String(body?.authorName || '').trim().slice(0, 120);
      const guestEmail = String(body?.guestEmail || '').trim().slice(0, 200);
      const rawRole = String(body?.authorRole || 'couple').trim().toLowerCase();
      const authorRole = ALLOWED_GUEST_ROLES.has(rawRole) ? rawRole : 'couple';
      const rawVis = String(body?.visibility || 'public').trim().toLowerCase();
      let visibility = isTeamView && ALLOWED_VISIBILITIES.has(rawVis) ? rawVis : 'public';
      const commentBody = String(body?.body || '').trim().slice(0, 4000);

      let timecodeSeconds = null;
      if (body?.timecodeSeconds !== null && body?.timecodeSeconds !== undefined && body?.timecodeSeconds !== '') {
        const parsed = Number(body.timecodeSeconds);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 864000) {
          return jsonResponse({ ok: false, error: 'Invalid timecode value.' }, 400);
        }
        timecodeSeconds = Number(parsed.toFixed(3));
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
      if (!commentBody) {
        return jsonResponse({ ok: false, error: 'Comment text cannot be empty.' }, 400);
      }

      const verCheck = await restGet(
        config,
        `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id&limit=1`
      );
      if (!verCheck.ok || !Array.isArray(verCheck.data) || !verCheck.data[0]) {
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

      const ins = await restInsert(config, 'review_comments', {
        version_id: versionId,
        project_id: project.id,
        workspace_id: project.workspace_id,
        parent_id: parentId,
        timecode_seconds: parentId ? null : timecodeSeconds,
        author_user_id: null,
        author_name: authorName,
        author_role: authorRole,
        author_type: 'guest',
        guest_name: authorName,
        guest_email: guestEmail,
        visibility,
        body: commentBody
      });
      if (!ins.ok || !Array.isArray(ins.data) || !ins.data[0]) {
        return jsonResponse({ ok: false, error: 'Could not save comment.' }, 500);
      }
      return jsonResponse({ ok: true, comment: ins.data[0] }, 201);
    }

    // action === 'approve'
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
      `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id&limit=1`
    );
    if (!verCheck.ok || !Array.isArray(verCheck.data) || !verCheck.data[0]) {
      return jsonResponse({ ok: false, error: 'Review version not found for this project.' }, 404);
    }

    const patchRes = await restPatch(
      config,
      `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}`,
      {
        status,
        approved_at: status === 'approved' ? new Date().toISOString() : null,
        approved_by_name: approverName
      }
    );
    if (!patchRes.ok || !Array.isArray(patchRes.data) || !patchRes.data[0]) {
      return jsonResponse({ ok: false, error: 'Could not update version status.' }, 500);
    }

    await restPatch(
      config,
      `review_projects?id=eq.${encodeURIComponent(project.id)}`,
      { status }
    );

    return jsonResponse({ ok: true, version: patchRes.data[0], projectStatus: status });
  } catch (err) {
    console.error('[review/public] POST error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Could not process review request.' }, 500);
  }
}
