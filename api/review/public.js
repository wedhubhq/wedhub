import crypto from 'node:crypto';
import { jsonResponse, memoryRateLimit } from '../_lib/curatorAuth.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_GUEST_ROLES = new Set(['couple', 'client', 'guest']);
const ALLOWED_APPROVAL_STATUSES = new Set(['approved', 'changes_requested']);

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
    allowDownloads: Boolean(row.allow_downloads),
    clientName: clientName || '',
    coupleNames: coupleNames || ''
  };
}

async function loadProjectHeaderData(config, slug) {
  const projRes = await restGet(
    config,
    `review_projects?slug=eq.${encodeURIComponent(slug)}&select=id,workspace_id,slug,title,description,status,pin_mode,allow_downloads,client_id,couple_id&limit=1`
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

function preRateLimitOrResponse(request) {
  const ip = getClientIp(request);
  const rl = memoryRateLimit(`review-public:${ip}`, 90, 60);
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
  const blocked = preRateLimitOrResponse(request);
  if (blocked) return blocked;

  const config = readConfig();
  if (!config.supabaseUrl || !config.serviceKey) {
    return jsonResponse({ ok: false, error: 'Service is not configured.' }, 500);
  }

  const reqUrl = new URL(request.url);
  const slug = String(reqUrl.searchParams.get('slug') || '').trim();
  if (!slug || slug.length > 160) {
    return jsonResponse({ ok: false, error: 'Missing or invalid review slug.' }, 400);
  }

  try {
    const loaded = await loadProjectHeaderData(config, slug);
    if (loaded.error) return jsonResponse({ ok: false, error: loaded.error }, loaded.status);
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
  const blocked = preRateLimitOrResponse(request);
  if (blocked) return blocked;

  const config = readConfig();
  if (!config.supabaseUrl || !config.serviceKey) {
    return jsonResponse({ ok: false, error: 'Service is not configured.' }, 500);
  }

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

    if (action === 'unlock') {
      const [verRes, cmtRes] = await Promise.all([
        restGet(
          config,
          `review_versions?project_id=eq.${encodeURIComponent(project.id)}&select=id,project_id,version_number,version_label,source_type,source_provider,source_url,storage_key,thumbnail_url,duration_seconds,status,approved_at,approved_by_name,notes,created_at&order=version_number.desc`
        ),
        restGet(
          config,
          `review_comments?project_id=eq.${encodeURIComponent(project.id)}&select=id,version_id,project_id,parent_id,timecode_seconds,author_name,author_role,body,resolved,resolved_at,created_at&order=timecode_seconds.asc.nullslast,created_at.asc`
        )
      ]);
      if (!verRes.ok || !cmtRes.ok) {
        return jsonResponse({ ok: false, error: 'Could not load project versions or comments.' }, 500);
      }
      return jsonResponse({
        ok: true,
        project: serializePublicProject(project, clientName, coupleNames),
        versions: Array.isArray(verRes.data) ? verRes.data : [],
        comments: Array.isArray(cmtRes.data) ? cmtRes.data : [],
        settings
      });
    }

    if (action === 'comment') {
      const versionId = String(body?.versionId || '').trim();
      const parentId = body?.parentId ? String(body.parentId).trim() : null;
      const authorName = String(body?.authorName || '').trim().slice(0, 120);
      const rawRole = String(body?.authorRole || 'couple').trim().toLowerCase();
      const authorRole = ALLOWED_GUEST_ROLES.has(rawRole) ? rawRole : 'couple';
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
          `review_comments?id=eq.${encodeURIComponent(parentId)}&version_id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(project.id)}&select=id&limit=1`
        );
        if (!parentCheck.ok || !Array.isArray(parentCheck.data) || !parentCheck.data[0]) {
          return jsonResponse({ ok: false, error: 'Parent comment not found.' }, 404);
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
        body: commentBody
      });
      if (!ins.ok || !Array.isArray(ins.data) || !ins.data[0]) {
        return jsonResponse({ ok: false, error: 'Could not save comment.' }, 500);
      }
      return jsonResponse({ ok: true, comment: ins.data[0] }, 201);
    }

    // action === 'approve'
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
