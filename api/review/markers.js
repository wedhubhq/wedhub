import { checkRateLimit, jsonResponse } from '../_lib/curatorAuth.js';
import {
  classifyMarkerImport,
  parseCsvMarkers,
  parseEdlMarkers,
  resolveFpsMeta,
  validateSmpteTimecode
} from '../../src/review/markers.js';
import { detectMp4Tmcd } from '../../src/review/tmcd.js';
import { GET as driveStreamGet } from './drive-stream.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;
const BATCH_SIZE = 20;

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
  });
  if (!res.ok) return { ok: false, status: res.status, data: null };
  return { ok: true, status: res.status, data: await res.json().catch(() => null) };
}

async function restInsertBatch(config, table, rows) {
  if (!rows.length) return { ok: true, count: 0 };
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${table}`, {
    method: 'POST',
    headers: adminHeaders(config.serviceKey, {
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    }),
    body: JSON.stringify(rows)
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, count: Array.isArray(data) ? data.length : rows.length };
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
  return { ok: res.ok, status: res.status };
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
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
  const config = readConfig();
  if (!config.supabaseUrl || !config.publishableKey || !config.serviceKey) {
    return jsonResponse({ ok: false, error: 'Service is not configured.' }, 500);
  }

  const ip = getClientIp(request);
  const rl = await checkRateLimit(`review-markers:${ip}`, 30, 60, config);
  if (!rl.allowed) {
    return jsonResponse({ ok: false, error: 'Too many marker sync requests. Please slow down.' }, 429, {
      'Retry-After': String(rl.retryAfterSeconds)
    });
  }

  const token = getBearerToken(request);
  if (!token) {
    return jsonResponse({ ok: false, error: 'Sign in required to sync NLE markers.' }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }

  const versionId = String(body?.versionId || '').trim();
  const action = String(body?.action || '').trim().toLowerCase();

  // Auto-detect MP4/MOV embedded `tmcd` start timecode and cache it on review_versions
  if (action === 'detect_tmcd') {
    if (!UUID_RE.test(versionId)) {
      return jsonResponse({ ok: false, error: 'Valid versionId is required.' }, 400);
    }
    try {
      const userRes = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
        headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}` }
      }).catch(() => null);
      if (!userRes || !userRes.ok) {
        return jsonResponse({ ok: false, error: 'Your login has expired. Please sign in again.' }, 401);
      }
      const user = await userRes.json().catch(() => null);
      if (!user?.id) return jsonResponse({ ok: false, error: 'Invalid session.' }, 401);

      const [profRes, verRes] = await Promise.all([
        restGet(config, `profiles?id=eq.${encodeURIComponent(user.id)}&select=id,workspace_id&limit=1`),
        restGet(
          config,
          `review_versions?id=eq.${encodeURIComponent(versionId)}&select=id,project_id,workspace_id,source_provider,source_url,source_start_tc,source_fps&limit=1`
        )
      ]);
      const profile = Array.isArray(profRes.data) ? profRes.data[0] : null;
      const version = Array.isArray(verRes.data) ? verRes.data[0] : null;
      if (!version) return jsonResponse({ ok: false, error: 'Review version not found.' }, 404);
      if (!profile?.workspace_id || version.workspace_id !== profile.workspace_id) {
        return jsonResponse({ ok: false, error: 'Not authorized for this review version.' }, 403);
      }

      if (version.source_start_tc) {
        return jsonResponse({
          ok: true,
          detected: true,
          cached: true,
          sourceStartTc: version.source_start_tc,
          sourceFps: version.source_fps ? Number(version.source_fps) : null
        });
      }

      const provider = String(version.source_provider || '').toLowerCase();
      const sourceUrl = String(version.source_url || '').trim();
      let fetchRangeFn = null;

      if (provider === 'google_drive') {
        const m =
          sourceUrl.match(/\/file\/d\/([a-zA-Z0-9_-]{10,80})/) ||
          sourceUrl.match(/[?&]id=([a-zA-Z0-9_-]{10,80})/);
        const fileId = m ? m[1] : '';
        if (fileId) {
          fetchRangeFn = async (start, end) => {
            const r = await driveStreamGet(
              new Request(`https://review.local/api/review/drive-stream?id=${encodeURIComponent(fileId)}`, {
                headers: { Range: `bytes=${start}-${end}` }
              })
            );
            if (!r.ok && r.status !== 206) return null;
            const cr = r.headers.get('content-range') || '';
            const tm = cr.match(/\/(\d+)$/);
            const ab = await r.arrayBuffer();
            return { bytes: new Uint8Array(ab), totalSize: tm ? Number(tm[1]) : 0 };
          };
        }
      } else if (provider === 'dropbox' || provider === 'direct_mp4') {
        let safeUrl = '';
        try {
          const u = new URL(sourceUrl);
          const h = u.hostname.toLowerCase();
          if (
            u.protocol === 'https:' &&
            h !== 'localhost' &&
            h !== '127.0.0.1' &&
            h !== '::1' &&
            !h.endsWith('.local') &&
            !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)
          ) {
            if (provider === 'dropbox') {
              u.searchParams.delete('dl');
              u.searchParams.set('raw', '1');
            }
            safeUrl = u.toString();
          }
        } catch {
          safeUrl = '';
        }
        if (safeUrl) {
          fetchRangeFn = async (start, end) => {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 8000);
            try {
              const r = await fetch(safeUrl, {
                method: 'GET',
                redirect: 'follow',
                signal: ctrl.signal,
                headers: { Range: `bytes=${start}-${end}` }
              });
              if (!r.ok && r.status !== 206) return null;
              const cr = r.headers.get('content-range') || '';
              const tm = cr.match(/\/(\d+)$/);
              const ab = await r.arrayBuffer();
              return { bytes: new Uint8Array(ab), totalSize: tm ? Number(tm[1]) : 0 };
            } finally {
              clearTimeout(timer);
            }
          };
        }
      }

      if (!fetchRangeFn) {
        return jsonResponse({ ok: true, detected: false, cached: false, sourceStartTc: '00:00:00:00', sourceFps: null });
      }

      const detected = await detectMp4Tmcd(fetchRangeFn);
      if (detected?.found && detected.startTc) {
        await restPatch(config, `review_versions?id=eq.${encodeURIComponent(version.id)}`, {
          source_start_tc: detected.startTc,
          ...(detected.fps ? { source_fps: detected.fps } : {})
        });
        return jsonResponse({
          ok: true,
          detected: true,
          cached: false,
          sourceStartTc: detected.startTc,
          sourceFps: detected.fps || null
        });
      }

      return jsonResponse({ ok: true, detected: false, cached: false, sourceStartTc: '00:00:00:00', sourceFps: null });
    } catch (err) {
      console.warn('[review/markers] detect_tmcd failed:', err?.message || err);
      return jsonResponse({ ok: true, detected: false, cached: false, sourceStartTc: '00:00:00:00', sourceFps: null });
    }
  }

  const format = String(body?.format || '').trim().toLowerCase();
  const content = String(body?.content || '');
  const fpsMeta = resolveFpsMeta(body?.fps ?? 23.976);
  const timelineStartTc = String(body?.timelineStartTc || '01:00:00:00').trim();
  const newCommentVisibility = body?.newCommentVisibility === 'public' ? 'public' : 'team_only';
  const dryRun = body?.dryRun !== false;

  if (!UUID_RE.test(versionId)) {
    return jsonResponse({ ok: false, error: 'Valid versionId is required.' }, 400);
  }
  if (format !== 'edl' && format !== 'csv') {
    return jsonResponse({ ok: false, error: 'Supported import formats: edl or csv.' }, 400);
  }
  if (!content.trim()) {
    return jsonResponse({ ok: false, error: 'Marker file content is empty.' }, 400);
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) {
    return jsonResponse({ ok: false, error: 'Marker file exceeds the 2 MB limit.' }, 413);
  }
  if (!fpsMeta) {
    return jsonResponse({ ok: false, error: 'Unsupported FPS value.' }, 400);
  }
  const tcCheck = validateSmpteTimecode(timelineStartTc, fpsMeta.fps);
  if (!tcCheck.ok) {
    return jsonResponse({ ok: false, error: tcCheck.error }, 400);
  }

  try {
    const userRes = await fetch(`${config.supabaseUrl}/auth/v1/user`, {
      headers: { apikey: config.publishableKey, Authorization: `Bearer ${token}` }
    }).catch(() => null);
    if (!userRes || !userRes.ok) {
      return jsonResponse({ ok: false, error: 'Your login has expired. Please sign in again.' }, 401);
    }
    const user = await userRes.json().catch(() => null);
    if (!user?.id) return jsonResponse({ ok: false, error: 'Invalid session.' }, 401);

    const profRes = await restGet(
      config,
      `profiles?id=eq.${encodeURIComponent(user.id)}&select=id,name,email,role,workspace_id&limit=1`
    );
    const profile = Array.isArray(profRes.data) ? profRes.data[0] : null;
    if (!profile?.workspace_id) {
      return jsonResponse({ ok: false, error: 'Workspace profile not found.' }, 403);
    }

    const verRes = await restGet(
      config,
      `review_versions?id=eq.${encodeURIComponent(versionId)}&select=id,project_id,workspace_id,default_fps,timeline_start_tc&limit=1`
    );
    const version = Array.isArray(verRes.data) ? verRes.data[0] : null;
    if (!version) return jsonResponse({ ok: false, error: 'Review version not found.' }, 404);
    if (version.workspace_id !== profile.workspace_id) {
      return jsonResponse({ ok: false, error: 'Not authorized for this review version.' }, 403);
    }

    const cmtRes = await restGet(
      config,
      `review_comments?version_id=eq.${encodeURIComponent(version.id)}&select=id,parent_id,short_code,timecode_seconds,author_user_id,author_name,author_type,visibility,body,voice_note_transcript,transcript_en,resolved,created_at&order=created_at.asc`
    );
    if (!cmtRes.ok) {
      return jsonResponse({ ok: false, error: 'Could not load version comments.' }, 500);
    }
    const existingComments = Array.isArray(cmtRes.data) ? cmtRes.data : [];

    const parsed =
      format === 'edl'
        ? parseEdlMarkers(content, { fps: fpsMeta.fps, timelineStartTc: tcCheck.normalized })
        : parseCsvMarkers(content, { fps: fpsMeta.fps, timelineStartTc: tcCheck.normalized });

    const buckets = classifyMarkerImport({
      parsedMarkers: parsed.markers,
      existingComments,
      newCommentVisibility
    });

    const summary = {
      parsedCount: parsed.markers.length,
      toResolveCount: buckets.toResolve.length,
      toReplyCount: buckets.toReply.length,
      toCreateCount: buckets.toCreate.length,
      skippedCount: buckets.skipped.length,
      warningCount: parsed.warnings.length
    };

    if (dryRun) {
      return jsonResponse({
        ok: true,
        dryRun: true,
        fps: fpsMeta.fps,
        timelineStartTc: tcCheck.normalized,
        summary,
        preview: {
          ...buckets,
          warnings: parsed.warnings
        }
      });
    }

    const isEmailLike = (name = '', email = '') => {
      const clean = String(name || '').trim();
      if (!clean || clean.includes('@')) return true;
      const local = String(email || '').split('@')[0].trim().toLowerCase();
      return Boolean(local && clean.toLowerCase() === local);
    };
    const metaName = String(user?.user_metadata?.full_name || user?.user_metadata?.name || '').trim();
    const emailStr = String(profile.email || user.email || '').trim();
    const resolvedEditorName = !isEmailLike(profile.name, emailStr)
      ? String(profile.name).trim()
      : !isEmailLike(metaName, emailStr)
        ? metaName
        : String(profile.name || emailStr || 'Editor Import').trim();
    const editorName = resolvedEditorName.slice(0, 120);
    const editorRole = profile.role === 'studio_editor' ? 'studio_editor' : 'studio_admin';
    const nowIso = new Date().toISOString();

    let resolvedCount = 0;
    let repliedCount = 0;
    let createdCount = 0;

    // 1. Resolve matched comments (preserving original text) and append editor reply
    for (const batch of chunk(buckets.toResolve, BATCH_SIZE)) {
      const idsCsv = batch.map((r) => encodeURIComponent(r.commentId)).join(',');
      const patchRes = await restPatch(
        config,
        `review_comments?id=in.(${idsCsv})&version_id=eq.${encodeURIComponent(version.id)}`,
        { resolved: true, resolved_at: nowIso, resolved_by: profile.id }
      );
      if (patchRes.ok) resolvedCount += batch.length;

      const resolveReplies = batch.map((r) => ({
        version_id: version.id,
        project_id: version.project_id,
        workspace_id: version.workspace_id,
        parent_id: r.commentId,
        timecode_seconds: null,
        author_user_id: profile.id,
        author_name: editorName,
        author_role: editorRole,
        author_type: 'editor_import',
        visibility: r.visibility || 'public',
        is_locked: true,
        body: r.editorNote.slice(0, 4000)
      }));
      await restInsertBatch(config, 'review_comments', resolveReplies);
    }

    // 2. Append non-Done editor replies under unresolved threads
    const replyRows = buckets.toReply.map((r) => ({
      version_id: version.id,
      project_id: version.project_id,
      workspace_id: version.workspace_id,
      parent_id: r.commentId,
      timecode_seconds: null,
      author_user_id: profile.id,
      author_name: editorName,
      author_role: editorRole,
      author_type: 'editor_import',
      visibility: r.visibility || 'public',
      is_locked: true,
      body: r.editorNote.slice(0, 4000)
    }));
    for (const batch of chunk(replyRows, BATCH_SIZE)) {
      const res = await restInsertBatch(config, 'review_comments', batch);
      if (res.ok) repliedCount += res.count;
    }

    // 3. Create new locked top-level Editor Comments for unmatched markers
    const createRows = buckets.toCreate.map((c) => ({
      version_id: version.id,
      project_id: version.project_id,
      workspace_id: version.workspace_id,
      parent_id: null,
      timecode_seconds: c.timecodeSeconds,
      author_user_id: profile.id,
      author_name: editorName,
      author_role: editorRole,
      author_type: 'editor_import',
      visibility: c.visibility,
      is_locked: true,
      body: c.body.slice(0, 4000)
    }));
    for (const batch of chunk(createRows, BATCH_SIZE)) {
      const res = await restInsertBatch(config, 'review_comments', batch);
      if (res.ok) createdCount += res.count;
    }

    // Persist preferred FPS / timeline start timecode on the version if changed
    if (Number(version.default_fps) !== fpsMeta.fps || version.timeline_start_tc !== tcCheck.normalized) {
      await restPatch(config, `review_versions?id=eq.${encodeURIComponent(version.id)}`, {
        default_fps: fpsMeta.fps,
        timeline_start_tc: tcCheck.normalized
      });
    }

    return jsonResponse({
      ok: true,
      dryRun: false,
      batchSize: BATCH_SIZE,
      resolvedCount,
      repliedCount,
      createdCount,
      skippedCount: buckets.skipped.length,
      warnings: parsed.warnings
    });
  } catch (err) {
    console.error('[review/markers] POST error:', err?.message || err);
    return jsonResponse({ ok: false, error: 'Could not sync markers right now.' }, 500);
  }
}
