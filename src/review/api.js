import { getAuthHeaders, supabase } from '../services/supabaseClient.js';

export async function fetchPublicReviewSiteSettings() {
  const { data, error } = await supabase.rpc('get_public_review_site_settings');
  if (error || !data || typeof data !== 'object') return null;
  return data;
}

export async function fetchSessionAndProfile() {
  const { data: sessionData } = await supabase.auth.getSession();
  const session = sessionData?.session || null;
  if (!session?.user) return { session: null, profile: null };

  const { data: profile, error } = await supabase
    .from('profiles')
    .select('id, email, name, role, plan, workspace_id')
    .eq('id', session.user.id)
    .maybeSingle();
  if (error) return { session, profile: null, error: error.message };
  return { session, profile };
}

export async function fetchWorkspaceReviewBundle() {
  const [projectsRes, clientsRes, couplesRes, portalsRes] = await Promise.all([
    supabase.rpc('get_workspace_review_projects'),
    supabase.from('clients').select('id, name, contact_email').order('name', { ascending: true }),
    supabase.from('couples').select('id, client_id, names, wedding_date').order('names', { ascending: true }),
    supabase.rpc('get_workspace_couple_portals')
  ]);

  if (projectsRes.error) return { error: projectsRes.error.message };

  const projects = Array.isArray(projectsRes.data) ? projectsRes.data : [];
  const projectIds = projects.map((p) => p.id);

  let latestVersionByProject = new Map();
  if (projectIds.length) {
    const { data: verRows } = await supabase
      .from('review_versions')
      .select('project_id, version_number, version_label, video_label, status')
      .in('project_id', projectIds)
      .order('version_number', { ascending: false });
    for (const v of verRows || []) {
      if (!latestVersionByProject.has(v.project_id)) {
        latestVersionByProject.set(v.project_id, v);
      }
    }
  }

  return {
    projects,
    clients: Array.isArray(clientsRes.data) ? clientsRes.data : [],
    couples: Array.isArray(couplesRes.data) ? couplesRes.data : [],
    couplePortals: Array.isArray(portalsRes.data) ? portalsRes.data : [],
    latestVersionByProject
  };
}

export async function createReviewProject(payload) {
  const { data, error } = await supabase
    .from('review_projects')
    .insert(payload)
    .select(
      'id, slug, title, status, pin_mode, pin, share_role, plan_tier, expires_at, max_voice_note_seconds, client_id, couple_id, couple_portal_id, created_at, updated_at'
    )
    .single();
  if (error) return { error: error.message };
  return { project: data };
}

export async function updateReviewProjectStatus(projectId, status) {
  const { error } = await supabase.from('review_projects').update({ status }).eq('id', projectId);
  return error ? { error: error.message } : { ok: true };
}

export async function fetchProjectDetail(projectId) {
  const [projectsRes, versionsRes, commentsRes] = await Promise.all([
    supabase.rpc('get_workspace_review_projects'),
    supabase
      .from('review_versions')
      .select('*')
      .eq('project_id', projectId)
      .order('version_number', { ascending: false }),
    supabase
      .from('review_comments')
      .select('*')
      .eq('project_id', projectId)
      .order('timecode_seconds', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true })
  ]);

  if (projectsRes.error) return { error: projectsRes.error.message };
  const project = (projectsRes.data || []).find((p) => p.id === projectId) || null;
  if (!project) return { error: 'Project not found or not accessible in your workspace.' };

  let comments = Array.isArray(commentsRes.data) ? commentsRes.data : [];
  const voicePaths = [
    ...new Set(
      comments
        .map((c) => String(c?.voice_note_url || '').trim())
        .filter((p) => p && !p.startsWith('/') && !p.includes('..') && !/^https?:/i.test(p))
    )
  ];
  if (voicePaths.length && supabase.storage?.from) {
    try {
      const { data: signedList } = await supabase.storage.from('review-voice-notes').createSignedUrls(voicePaths, 3600);
      if (Array.isArray(signedList)) {
        const signedMap = new Map(
          signedList.filter((item) => item?.path && item?.signedUrl).map((item) => [item.path, item.signedUrl])
        );
        comments = comments.map((c) => {
          const p = String(c?.voice_note_url || '').trim();
          const signedUrl = p ? signedMap.get(p) || '' : '';
          return signedUrl ? { ...c, voice_note_signed_url: signedUrl } : c;
        });
      }
    } catch {
      // Gracefully keep comments readable even if signing fails
    }
  }

  return {
    project,
    versions: Array.isArray(versionsRes.data) ? versionsRes.data : [],
    comments
  };
}

export async function createReviewVersion(payload) {
  const { data, error } = await supabase.from('review_versions').insert(payload).select('*').single();
  if (error) return { error: error.message };
  return { version: data };
}

export async function updateReviewVersionStatus(versionId, projectId, status, approverName = '') {
  const { data, error } = await supabase
    .from('review_versions')
    .update({
      status,
      approved_at: status === 'approved' ? new Date().toISOString() : null,
      approved_by_name: status === 'approved' ? approverName : ''
    })
    .eq('id', versionId)
    .select('*')
    .single();
  if (error) return { error: error.message };
  if (projectId) {
    await supabase.from('review_projects').update({ status }).eq('id', projectId);
  }
  return { version: data };
}

export async function createReviewComment(payload) {
  const { data, error } = await supabase.from('review_comments').insert(payload).select('*').single();
  if (error) return { error: error.message };
  return { comment: data };
}

export async function toggleResolveComment(commentId, resolved, userId) {
  const { data, error } = await supabase
    .from('review_comments')
    .update({
      resolved,
      resolved_at: resolved ? new Date().toISOString() : null,
      resolved_by: resolved ? userId : null
    })
    .eq('id', commentId)
    .select('*')
    .single();
  if (error) return { error: error.message };
  return { comment: data };
}

// ---- Public PIN-gated API (/api/review/public) ----

async function postPublic(body) {
  const res = await fetch('/api/review/public', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

export function fetchPublicHeader(slug) {
  return postPublic({ action: 'header', slug });
}

export function unlockPublicProject(slug, pin) {
  return postPublic({ action: 'unlock', slug, pin });
}

export function postPublicComment(payload) {
  return postPublic({ action: 'comment', ...payload });
}

export function submitPublicApproval(payload) {
  return postPublic({ action: 'approve', ...payload });
}

// ---- Voice Note Upload & Transcription API (/api/review/voice-note) ----

export async function uploadStudioVoiceNote(formData) {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/review/voice-note', {
    method: 'POST',
    headers: authHeaders,
    body: formData
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

export async function uploadPublicVoiceNote(formData) {
  const res = await fetch('/api/review/voice-note', {
    method: 'POST',
    body: formData
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

// ---- Two-Way NLE Marker Sync API (/api/review/markers) ----

export async function syncReviewMarkers(payload) {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/review/markers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

// ---- Protected Review Admin API (/api/review/admin) ----

export async function fetchAdminState() {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/review/admin', { headers });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

async function postAdmin(body) {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/review/admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

export function saveAdminSettings(patch, { dryRun = false } = {}) {
  return postAdmin({ action: 'save_settings', patch, dryRun });
}

export function uploadAdminMedia({ kind, contentType, dataBase64 }) {
  return postAdmin({ action: 'upload_media', kind, contentType, dataBase64 });
}

export function runBulkProjectStatus({ projectIds, status, dryRun = true }) {
  return postAdmin({ action: 'bulk_project_status', projectIds, status, dryRun });
}
