import { SUPABASE_URL, getAuthHeaders, supabase } from '../services/supabaseClient.js';

const R2_URL_CACHE_TTL_MS = 90 * 60 * 1000;
const r2SignedUrlCache = new Map();

function getCachedR2Url(key) {
  if (!key) return '';
  const entry = r2SignedUrlCache.get(key);
  if (!entry) return '';
  if (Date.now() - entry.savedAt >= R2_URL_CACHE_TTL_MS) {
    r2SignedUrlCache.delete(key);
    return '';
  }
  return entry.url || '';
}

function setCachedR2Url(key, url) {
  if (!key || !url) return;
  r2SignedUrlCache.set(key, { url, savedAt: Date.now() });
}

export function clearR2SignedUrlCache() {
  r2SignedUrlCache.clear();
}

const MONTH_MAP = {
  jan: 'Jan', january: 'Jan',
  feb: 'Feb', february: 'Feb',
  mar: 'Mar', march: 'Mar',
  apr: 'Apr', april: 'Apr',
  may: 'May',
  jun: 'Jun', june: 'Jun',
  jul: 'Jul', july: 'Jul',
  aug: 'Aug', august: 'Aug',
  sep: 'Sep', sept: 'Sep', september: 'Sep',
  oct: 'Oct', october: 'Oct',
  nov: 'Nov', november: 'Nov',
  dec: 'Dec', december: 'Dec'
};

export function parseWeddingDateParts(rawDate = '') {
  const val = String(rawDate || '').trim();
  if (!val) return { weddingMonth: '', weddingYear: '' };
  const yearMatch = val.match(/\b(20\d{2})\b/);
  const weddingYear = yearMatch ? yearMatch[1] : '';
  const tokens = val.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  let weddingMonth = '';
  for (const tok of tokens) {
    if (MONTH_MAP[tok]) {
      weddingMonth = MONTH_MAP[tok];
      break;
    }
  }
  return { weddingMonth, weddingYear };
}

export async function fetchPublicReviewSiteSettings() {
  const { data, error } = await supabase.rpc('get_public_review_site_settings');
  if (error || !data || typeof data !== 'object') return null;
  return data;
}

export async function fetchSessionAndProfile() {
  let session = null;
  try {
    const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
    if (sessionErr) {
      console.error('[Review Auth] getSession failed:', {
        supabaseUrl: SUPABASE_URL,
        name: sessionErr?.name,
        message: sessionErr?.message
      });
    }
    session = sessionData?.session || null;
  } catch (err) {
    console.error('[Review Auth] getSession failed:', {
      supabaseUrl: SUPABASE_URL,
      name: err?.name,
      message: err?.message
    });
  }

  if (!session?.user && typeof window !== 'undefined' && window.location.hash.includes('access_token=')) {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const accessToken = hashParams.get('access_token') || '';
    const refreshToken = hashParams.get('refresh_token') || '';
    if (accessToken && refreshToken) {
      let setRes = null;
      try {
        setRes = await supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken
        });
      } catch (err) {
        console.error('[Review Auth] setSession failed:', {
          supabaseUrl: SUPABASE_URL,
          name: err?.name,
          message: err?.message,
          status: err?.status
        });
        if (window.history?.replaceState) {
          window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}`);
        }
        return { session: null, profile: null, error: err?.message || 'Could not verify sign-in token.' };
      }
      if (setRes?.data?.session?.user) {
        session = setRes.data.session;
      } else if (setRes?.error) {
        console.error('[Review Auth] setSession failed:', {
          supabaseUrl: SUPABASE_URL,
          name: setRes.error?.name,
          message: setRes.error?.message,
          status: setRes.error?.status
        });
        if (window.history?.replaceState) {
          window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}`);
        }
        return { session: null, profile: null, error: setRes.error.message || 'Could not verify sign-in token.' };
      }
      if (window.history?.replaceState) {
        const nextPath = window.location.pathname === '/' ? '/projects' : `${window.location.pathname}${window.location.search}`;
        window.history.replaceState({}, '', nextPath);
      }
    }
  }

  if (!session?.user) return { session: null, profile: null };

  const loadProfile = () =>
    supabase
      .from('profiles')
      .select(
        'id, email, name, role, agency, phone, avatar, terms_accepted_at, needs_onboarding, plan, plan_status, plan_expires_at, billing_cycle, last_plan_name, last_plan_ended_at, beta_code_used, workspace_id'
      )
      .eq('id', session.user.id)
      .maybeSingle();

  let { data: profile, error } = await loadProfile();
  if (error) {
    console.error('[Review Auth] loadProfile failed:', {
      supabaseUrl: SUPABASE_URL,
      name: error?.name,
      message: error?.message,
      code: error?.code
    });
    return { session, profile: null, error: error.message };
  }

  if (!profile || !profile.workspace_id) {
    try {
      await supabase.rpc('ensure_my_profile');
      const retry = await loadProfile();
      if (!retry.error && retry.data) profile = retry.data;
    } catch {
      // session-touch fallback handles workspace bootstrap if RPC is unavailable
    }
  }

  if (profile?.workspace_id) {
    const { data: ws } = await supabase
      .from('workspaces')
      .select('id, name, plan, plan_status, plan_expires_at, billing_cycle, last_plan_name, last_plan_ended_at, grace_period_ends_at')
      .eq('id', profile.workspace_id)
      .maybeSingle();
    if (ws) profile.workspace = ws;
  }
  return { session, profile };
}

export async function getMyPlanHistory() {
  const { data, error } = await supabase.rpc('get_my_plan_history');
  if (error) return { ok: false, error: error.message, events: [] };
  if (data && data.ok === false) {
    return { ok: false, error: data.error || 'Could not load plan history.', events: [] };
  }
  return {
    ok: true,
    snapshot: data?.snapshot || null,
    events: Array.isArray(data?.events) ? data.events : []
  };
}

export async function redeemReviewCoupon({ code, studioName = '', weddingFocus = '' }) {
  const { data, error } = await supabase.rpc('redeem_coupon_code', {
    p_code: String(code || '').trim().toUpperCase(),
    p_studio_name: String(studioName || '').trim(),
    p_wedding_focus: weddingFocus || ''
  });
  if (error) return { ok: false, error: error.message };
  if (data && data.ok === false) return { ok: false, error: data.error || 'Invalid or inactive coupon code.' };
  return data || { ok: true };
}

export async function submitReviewFeedback({
  userId,
  userName = '',
  userEmail = '',
  planLabel = '',
  pageRoute = '',
  message = '',
  comment = '',
  pageUrl = ''
}) {
  const cleanMessage = String(message || comment || '').trim();
  if (!cleanMessage) return { ok: false, error: 'Message is required.' };
  const routeVal = String(pageRoute || pageUrl || '').trim().slice(0, 260);
  const { error } = await supabase.from('review_feedback').insert({
    user_id: userId,
    user_name: String(userName || '').trim().slice(0, 120) || null,
    user_email: String(userEmail || '').trim().slice(0, 180) || null,
    plan_label: String(planLabel || '').trim().slice(0, 80) || null,
    page_route: routeVal || null,
    message: cleanMessage.slice(0, 4000)
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function fetchWorkspaceReviewBundle({ profile = null } = {}) {
  const [projectsRes, collabRes, clientsRes, couplesRes, portalsRes, reviewPortalsRes] = await Promise.allSettled([
    supabase.rpc('get_workspace_review_projects'),
    supabase.rpc('get_my_collaborator_review_projects'),
    supabase.from('clients').select('id, name, contact_email, created_at').order('created_at', { ascending: false }),
    supabase.from('couples').select('id, client_id, names, wedding_date, created_at').order('created_at', { ascending: true }),
    supabase.rpc('get_workspace_couple_portals'),
    supabase.rpc('get_workspace_review_couple_portals')
  ]);

  const wsProjectsData = projectsRes.status === 'fulfilled' ? projectsRes.value : { data: [], error: projectsRes.reason };
  const collabData = collabRes.status === 'fulfilled' ? collabRes.value : { data: [], error: collabRes.reason };
  const clientsData = clientsRes.status === 'fulfilled' ? clientsRes.value : { data: [] };
  const couplesData = couplesRes.status === 'fulfilled' ? couplesRes.value : { data: [] };
  const portalsData = portalsRes.status === 'fulfilled' ? portalsRes.value : { data: [] };
  const reviewPortalsData = reviewPortalsRes.status === 'fulfilled' ? reviewPortalsRes.value : { data: [] };

  const wsProjects = Array.isArray(wsProjectsData?.data) ? wsProjectsData.data : [];
  const collaboratorProjects = Array.isArray(collabData?.data) ? collabData.data : [];
  const clients = Array.isArray(clientsData?.data) ? clientsData.data : [];
  const couplePortals = Array.isArray(portalsData?.data) ? portalsData.data : [];
  const reviewCouplePortals = Array.isArray(reviewPortalsData?.data) ? reviewPortalsData.data : [];

  if (wsProjectsData?.error && !collaboratorProjects.length) {
    return { error: wsProjectsData.error.message || 'Could not load workspace review projects.' };
  }

  const isCollaboratorOnly =
    (!profile?.workspace_id && collaboratorProjects.length > 0) ||
    (wsProjects.length === 0 && clients.length === 0 && collaboratorProjects.length > 0);

  const projects = isCollaboratorOnly ? collaboratorProjects : wsProjects;
  const projectIds = projects.map((p) => p.id);

  let latestVersionByProject = new Map();
  let versionCountByProject = new Map();
  let approvedDraftByProject = new Map();
  if (projectIds.length) {
    const { data: verRows } = await supabase
      .from('review_versions')
      .select('project_id, draft_number, version_number, version_label, video_label, status, approved_for_client_at')
      .in('project_id', projectIds)
      .order('draft_number', { ascending: false })
      .order('version_number', { ascending: false });
    for (const v of verRows || []) {
      versionCountByProject.set(v.project_id, (versionCountByProject.get(v.project_id) || 0) + 1);
      if (!latestVersionByProject.has(v.project_id)) {
        latestVersionByProject.set(v.project_id, v);
      }
      if (v.approved_for_client_at && !approvedDraftByProject.has(v.project_id)) {
        approvedDraftByProject.set(v.project_id, v);
      }
    }
  }

  const couples = (Array.isArray(couplesData?.data) ? couplesData.data : []).map((cp) => ({
    ...cp,
    ...parseWeddingDateParts(cp.wedding_date)
  }));

  return {
    projects,
    collaboratorProjects,
    isCollaboratorOnly,
    clients,
    couples,
    couplePortals,
    reviewCouplePortals,
    latestVersionByProject,
    versionCountByProject,
    approvedDraftByProject
  };
}

// ---- Shared Studio Clients & Couples CRUD (public.clients / public.couples) ----

export async function createWorkspaceClient({ name, contactEmail = '' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return { error: 'Client name is required.' };
  const res = await createWorkspaceClientChecked({ name: cleanName, contactEmail });
  if (!res?.ok || !res.client) {
    return { error: res?.error || 'Could not create client.' };
  }
  return { client: res.client };
}

export async function updateWorkspaceClient(clientId, { name, contactEmail = '' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return { error: 'Client name is required.' };
  const { data, error } = await supabase
    .from('clients')
    .update({
      name: cleanName,
      contact_email: String(contactEmail || '').trim()
    })
    .eq('id', clientId)
    .select('id, name, contact_email, created_at')
    .single();
  if (error) return { error: error.message };
  return { client: data };
}

export async function deleteWorkspaceClient(clientId) {
  const { error } = await supabase.from('clients').delete().eq('id', clientId);
  return error ? { error: error.message } : { ok: true };
}

export async function createWorkspaceCouple({ workspaceId, ownerId, clientId, names, weddingMonth = '', weddingYear = '' }) {
  const cleanNames = String(names || '').trim();
  if (!cleanNames) return { error: 'Couple name is required.' };
  const weddingDate = [String(weddingMonth || '').trim(), String(weddingYear || '').trim()].filter(Boolean).join(' ');
  const { data, error } = await supabase
    .from('couples')
    .insert({
      workspace_id: workspaceId,
      owner_id: ownerId,
      client_id: clientId,
      names: cleanNames,
      wedding_date: weddingDate
    })
    .select('id, client_id, names, wedding_date, created_at')
    .single();
  if (error) return { error: error.message };
  return { couple: { ...data, ...parseWeddingDateParts(data.wedding_date) } };
}

export async function updateWorkspaceCouple(coupleId, { names, weddingMonth = '', weddingYear = '' }) {
  const cleanNames = String(names || '').trim();
  if (!cleanNames) return { error: 'Couple name is required.' };
  const weddingDate = [String(weddingMonth || '').trim(), String(weddingYear || '').trim()].filter(Boolean).join(' ');
  const { data, error } = await supabase
    .from('couples')
    .update({ names: cleanNames, wedding_date: weddingDate })
    .eq('id', coupleId)
    .select('id, client_id, names, wedding_date, created_at')
    .single();
  if (error) return { error: error.message };
  return { couple: { ...data, ...parseWeddingDateParts(data.wedding_date) } };
}

export async function deleteWorkspaceCouple(coupleId) {
  const { error } = await supabase.from('couples').delete().eq('id', coupleId);
  return error ? { error: error.message } : { ok: true };
}

export async function createReviewProject(payload) {
  const { data, error } = await supabase
    .from('review_projects')
    .insert(payload)
    .select(
      'id, slug, title, status, pin_mode, pin, share_role, plan_tier, expires_at, max_voice_note_seconds, comments_enabled, feedback_closed_at, client_id, couple_id, couple_portal_id, created_at, updated_at'
    )
    .single();
  if (error) return { error: error.message };
  return { project: data };
}

export async function updateReviewProjectStatus(projectId, status) {
  const { error } = await supabase.from('review_projects').update({ status }).eq('id', projectId);
  return error ? { error: error.message } : { ok: true };
}

export async function updateReviewProjectSettings(projectId, patch = {}) {
  const { data, error } = await supabase
    .from('review_projects')
    .update(patch)
    .eq('id', projectId)
    .select('id, title, status, share_role, comments_enabled, feedback_closed_at, updated_at')
    .single();
  if (error) return { error: error.message };
  return { project: data };
}

export async function deleteReviewProject(projectId) {
  const { error } = await supabase.from('review_projects').delete().eq('id', projectId);
  return error ? { error: error.message } : { ok: true };
}

export async function approveVersionAsClientDraft({ versionId, projectId, approverName = '' }) {
  const now = new Date().toISOString();
  const { data: version, error } = await supabase
    .from('review_versions')
    .update({
      status: 'approved',
      approved_at: now,
      approved_by_name: approverName,
      approved_for_client_at: now
    })
    .eq('id', versionId)
    .select('*')
    .single();
  if (error) return { error: error.message };

  let projectErr = null;
  if (projectId) {
    const pRes = await supabase
      .from('review_projects')
      .update({ status: 'approved', share_role: 'client_view' })
      .eq('id', projectId);
    projectErr = pRes.error || null;
  }
  return { version, ...(projectErr ? { warning: projectErr.message } : {}) };
}

export async function fetchProjectCollaborators(projectId) {
  const { data, error } = await supabase
    .from('review_collaborators')
    .select('id, project_id, email, role, created_at')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true });
  if (error) return { error: error.message, collaborators: [] };
  return { collaborators: Array.isArray(data) ? data : [] };
}

export async function inviteProjectCollaborator({ projectId, email, role = 'freelancer' }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return { error: 'Enter a valid email address.' };
  const safeRole = role === 'senior_reviewer' ? 'senior_reviewer' : 'freelancer';
  const { data, error } = await supabase
    .from('review_collaborators')
    .insert({ project_id: projectId, email: cleanEmail, role: safeRole })
    .select('id, project_id, email, role, created_at')
    .single();
  if (error) return { error: error.message };
  return { collaborator: data };
}

export async function removeProjectCollaborator(collaboratorId) {
  const { error } = await supabase.from('review_collaborators').delete().eq('id', collaboratorId);
  return error ? { error: error.message } : { ok: true };
}

export async function fetchProjectDetail(projectId, { knownProject = null, isCollaboratorKnown = false } = {}) {
  const needsProjectRpc = !knownProject;
  const tasks = [
    needsProjectRpc ? supabase.rpc('get_workspace_review_projects') : Promise.resolve({ data: isCollaboratorKnown ? [] : [knownProject] }),
    needsProjectRpc ? supabase.rpc('get_my_collaborator_review_projects') : Promise.resolve({ data: isCollaboratorKnown ? [knownProject] : [] }),
    supabase
      .from('review_versions')
      .select('*')
      .eq('project_id', projectId)
      .order('draft_number', { ascending: false })
      .order('version_number', { ascending: false }),
    supabase
      .from('review_comments')
      .select('*')
      .eq('project_id', projectId)
      .order('timecode_seconds', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true }),
    isCollaboratorKnown ? Promise.resolve({ data: [] }) : fetchProjectCollaborators(projectId)
  ];

  const [wsProjectsRes, collabProjectsRes, versionsRes, commentsRes, collabListRes] = await Promise.allSettled(tasks);

  const wsProjectsData = wsProjectsRes.status === 'fulfilled' ? wsProjectsRes.value : { data: [] };
  const collabProjectsData = collabProjectsRes.status === 'fulfilled' ? collabProjectsRes.value : { data: [] };
  const versionsData = versionsRes.status === 'fulfilled' ? versionsRes.value : { data: [] };
  const commentsData = commentsRes.status === 'fulfilled' ? commentsRes.value : { data: [] };
  const collabListData = collabListRes.status === 'fulfilled' ? collabListRes.value : { collaborators: [] };

  const wsProject = (Array.isArray(wsProjectsData?.data) ? wsProjectsData.data : []).find((p) => p.id === projectId) || null;
  const collabProject = !wsProject
    ? (Array.isArray(collabProjectsData?.data) ? collabProjectsData.data : []).find((p) => p.id === projectId) || null
    : null;

  const project = wsProject || collabProject;
  const isCollaborator = Boolean(!wsProject && collabProject);
  if (!project) {
    const errMsg = wsProjectsData?.error?.message || collabProjectsData?.error?.message;
    return { error: errMsg || 'Project not found or not accessible in your workspace.' };
  }

  const collaborators = !isCollaborator && Array.isArray(collabListData?.collaborators) ? collabListData.collaborators : [];

  let versions = Array.isArray(versionsData?.data) ? versionsData.data : [];
  let comments = Array.isArray(commentsData?.data) ? commentsData.data : [];

  // Attach short-lived R2 signed playback URLs for direct-upload versions (90m in-memory cache)
  const r2Versions = versions.filter((v) => v?.r2_object_key || (v?.storage_provider === 'r2' && v?.storage_key));
  const signJobs = [];
  if (r2Versions.length) {
    const missingVersions = [];
    for (const v of r2Versions) {
      const cachedUrl = getCachedR2Url(`ver:${v.id}`);
      if (cachedUrl) v.playback_url = cachedUrl;
      else missingVersions.push(v);
    }
    if (missingVersions.length) {
      signJobs.push(
        Promise.all(
          missingVersions.map(async (v) => {
            const res = await getR2PlaybackUrl(v.id).catch(() => null);
            if (res?.ok && res.url) {
              v.playback_url = res.url;
              setCachedR2Url(`ver:${v.id}`, res.url);
            }
          })
        )
      );
    }
  }

  // Attach short-lived R2 signed URLs for R2-backed voice notes (90m in-memory cache)
  const r2VoiceKeys = [...new Set(comments.map((c) => String(c?.voice_r2_key || '').trim()).filter(Boolean))];
  if (r2VoiceKeys.length) {
    const uncachedVoiceKeys = [];
    const cachedVoiceMap = new Map();
    for (const k of r2VoiceKeys) {
      const cachedUrl = getCachedR2Url(`voice:${k}`);
      if (cachedUrl) cachedVoiceMap.set(k, cachedUrl);
      else uncachedVoiceKeys.push(k);
    }
    if (cachedVoiceMap.size) {
      comments = comments.map((c) => {
        const k = String(c?.voice_r2_key || '').trim();
        const signedUrl = k ? cachedVoiceMap.get(k) || '' : '';
        return signedUrl ? { ...c, voice_note_signed_url: signedUrl } : c;
      });
    }
    if (uncachedVoiceKeys.length) {
      signJobs.push(
        signR2VoiceUrls(uncachedVoiceKeys)
          .then((res) => {
            if (res?.ok && res.urls && typeof res.urls === 'object') {
              for (const [k, u] of Object.entries(res.urls)) {
                if (u) setCachedR2Url(`voice:${k}`, u);
              }
              comments = comments.map((c) => {
                const k = String(c?.voice_r2_key || '').trim();
                const signedUrl = k ? res.urls[k] || getCachedR2Url(`voice:${k}`) || '' : '';
                return signedUrl ? { ...c, voice_note_signed_url: signedUrl } : c;
              });
            }
          })
          .catch(() => {})
      );
    }
  }

  // Legacy Supabase Storage fallback for existing voice notes
  const voicePaths = [
    ...new Set(
      comments
        .filter((c) => !c?.voice_r2_key)
        .map((c) => String(c?.voice_note_url || '').trim())
        .filter((p) => p && !p.startsWith('/') && !p.includes('..') && !/^https?:/i.test(p))
    )
  ];
  if (voicePaths.length && supabase.storage?.from) {
    signJobs.push(
      supabase.storage
        .from('review-voice-notes')
        .createSignedUrls(voicePaths, 3600)
        .then(({ data: signedList }) => {
          if (Array.isArray(signedList)) {
            const signedMap = new Map(
              signedList.filter((item) => item?.path && item?.signedUrl).map((item) => [item.path, item.signedUrl])
            );
            comments = comments.map((c) => {
              if (c?.voice_note_signed_url) return c;
              const p = String(c?.voice_note_url || '').trim();
              const signedUrl = p ? signedMap.get(p) || '' : '';
              return signedUrl ? { ...c, voice_note_signed_url: signedUrl } : c;
            });
          }
        })
        .catch(() => {})
    );
  }

  if (signJobs.length) await Promise.all(signJobs);

  // Resolve Global Full Names for all comment/reply authors
  const authorIds = [
    ...new Set(
      comments
        .map((c) => String(c?.author_user_id || '').trim())
        .filter(Boolean)
    )
  ];
  if (authorIds.length && !isCollaborator) {
    const namesRes = await resolveWorkspaceMemberNames(authorIds).catch(() => null);
    const nameMap = namesRes?.ok && namesRes.names && typeof namesRes.names === 'object' ? namesRes.names : null;
    if (nameMap && Object.keys(nameMap).length) {
      comments = comments.map((c) => {
        const resolved = c?.author_user_id ? nameMap[c.author_user_id] : '';
        return resolved ? { ...c, author_name: resolved } : c;
      });
    }
  }

  return {
    project,
    isCollaborator,
    collaborators,
    versions,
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

export async function updateReviewCommentBody(commentId, body) {
  const cleanBody = String(body ?? '').trim();
  const { data, error } = await supabase
    .from('review_comments')
    .update({ body: cleanBody })
    .eq('id', commentId)
    .select('*')
    .single();
  if (error) return { error: error.message };
  return { comment: data };
}

export async function deleteReviewComment(commentId) {
  const { error } = await supabase.from('review_comments').delete().eq('id', commentId);
  return error ? { error: error.message } : { ok: true };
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

export function unlockPublicProject(slug, pin, guestToken = '', { logView = false } = {}) {
  const payload = { action: 'unlock', slug, pin };
  if (guestToken) payload.guestToken = guestToken;
  if (logView) payload.logView = true;
  return postPublic(payload);
}

export function postPublicComment(payload) {
  return postPublic({ action: 'comment', ...payload });
}

export function editPublicComment(payload) {
  return postPublic({ action: 'edit_comment', ...payload });
}

export function deletePublicComment(payload) {
  return postPublic({ action: 'delete_comment', ...payload });
}

export function submitPublicApproval(payload) {
  return postPublic({ action: 'approve', ...payload });
}

export function fetchPublicGalleryHeader(gallerySlug) {
  return postPublic({ action: 'gallery_header', gallerySlug });
}

export function unlockPublicGallery(gallerySlug, pin) {
  return postPublic({ action: 'gallery_unlock', gallerySlug, pin });
}

// ---- Voice Note Upload & Transcription API (/api/review/voice-note) ----

const VOICE_RETRY_DELAYS_MS = [400, 900];

function delayMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchVoiceWithRetry(body, headers = {}, timeoutMs = 25000) {
  let lastErr = null;
  for (let attempt = 0; attempt <= VOICE_RETRY_DELAYS_MS.length; attempt += 1) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch('/api/review/voice-note', {
        method: 'POST',
        headers,
        body,
        ...(controller ? { signal: controller.signal } : {})
      });
      const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
      return { status: res.status, ...data };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return {
          status: 504,
          ok: false,
          error: 'Voice note request timed out. Please try again.'
        };
      }
      lastErr = err;
      if (attempt < VOICE_RETRY_DELAYS_MS.length) {
        await delayMs(VOICE_RETRY_DELAYS_MS[attempt]);
        continue;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return {
    status: 0,
    ok: false,
    error: lastErr?.message || 'Network error while uploading voice note.'
  };
}

export async function uploadStudioVoiceNote(formData) {
  const authHeaders = await getAuthHeaders();
  return fetchVoiceWithRetry(formData, authHeaders);
}

export async function uploadPublicVoiceNote(formData) {
  return fetchVoiceWithRetry(formData);
}

export async function transcribeR2VoiceNote({
  voiceR2Key,
  mimeType = 'audio/webm',
  projectId = '',
  versionId = '',
  durationSec = 1,
  timecodeSeconds = null,
  slug = '',
  pin = '',
  isStudio = false
} = {}) {
  const authHeaders = isStudio ? await getAuthHeaders() : {};
  const payload = {
    mode: 'transcribe_only',
    voiceR2Key,
    mimeType: String(mimeType || 'audio/webm').split(';')[0].trim().toLowerCase() || 'audio/webm',
    versionId,
    durationSec
  };
  if (projectId) payload.projectId = projectId;
  if (slug) payload.slug = slug;
  if (pin) payload.pin = pin;
  if (timecodeSeconds !== null && timecodeSeconds !== undefined) payload.timecodeSeconds = timecodeSeconds;
  return fetchVoiceWithRetry(JSON.stringify(payload), { 'Content-Type': 'application/json', ...authHeaders }, 25000);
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

export function detectVersionTmcd(versionId) {
  return syncReviewMarkers({ action: 'detect_tmcd', versionId });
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

export function fetchAdminCustomers() {
  return postAdmin({ action: 'list_customers' });
}

export function fetchAdminFeedback() {
  return postAdmin({ action: 'list_feedback' });
}

export function deleteAdminFeedback(id) {
  return postAdmin({ action: 'delete_feedback', id });
}

export function fetchAdminCoupons() {
  return postAdmin({ action: 'list_coupons' });
}

export function createAdminCoupon(payload) {
  return postAdmin({ action: 'create_coupon', ...payload });
}

export function revokeAdminCoupon(id) {
  return postAdmin({ action: 'revoke_coupon', id });
}

export function deleteAdminCoupon(id) {
  return postAdmin({ action: 'delete_coupon', id });
}

export function addAdminCustomerEvent(payload) {
  return postAdmin({ action: 'add_customer_event', ...payload });
}

export async function touchReviewSession() {
  const authHeaders = await getAuthHeaders();
  if (!authHeaders.Authorization) return { ok: false, status: 401 };
  const res = await fetch('/api/review/session-touch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders }
  });
  const data = await res.json().catch(() => ({ ok: false }));
  return { status: res.status, ...data };
}

export async function fetchReviewAccountBilling() {
  const authHeaders = await getAuthHeaders();
  if (!authHeaders.Authorization) return { ok: false, status: 401, error: 'Authentication required.' };
  const res = await fetch('/api/review/session-touch', { headers: authHeaders });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

export async function updateReviewAccountProfile(payload) {
  const authHeaders = await getAuthHeaders();
  if (!authHeaders.Authorization) return { ok: false, status: 401, error: 'Authentication required.' };
  const res = await fetch('/api/review/session-touch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ action: 'update_profile', ...payload })
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

export async function redeemReviewCouponCode(code) {
  const authHeaders = await getAuthHeaders();
  if (!authHeaders.Authorization) return { ok: false, status: 401, error: 'Authentication required.' };
  const res = await fetch('/api/review/session-touch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ action: 'redeem_coupon', code })
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

export async function deleteReviewAccount(confirmPhrase = '') {
  if (String(confirmPhrase || '').trim() !== 'DELETE') {
    return { ok: false, error: 'Type DELETE to confirm account deletion.' };
  }
  const { data, error } = await supabase.rpc('delete_my_account', { p_confirm: 'DELETE' });
  if (error || data?.error) {
    return { ok: false, error: data?.error || error?.message || 'Could not delete account.' };
  }
  return { ok: true };
}

// ---- Studio RBAC Roles, Team, Approval Workflow & Immutable Activity Log ----

async function postSessionTouchAction(action, payload = {}) {
  const authHeaders = await getAuthHeaders();
  if (!authHeaders.Authorization) return { ok: false, status: 401, error: 'Authentication required.' };
  const res = await fetch('/api/review/session-touch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify({ action, ...payload })
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'Invalid server response.' }));
  return { status: res.status, ...data };
}

export function fetchMyReviewCapabilities() {
  return postSessionTouchAction('get_my_capabilities');
}

export function fetchStudioTeamAndRoles() {
  return postSessionTouchAction('list_team_and_roles');
}

export function assignStudioMemberRole({ userId, roleId }) {
  return postSessionTouchAction('assign_member_role', { userId, roleId });
}

export function saveStudioRole({ roleId = '', name, permissions }) {
  return postSessionTouchAction('save_role', { roleId, name, permissions });
}

export function deleteStudioRole(roleId) {
  return postSessionTouchAction('delete_role', { roleId });
}

export function inviteStudioMember({ name, email }) {
  return postSessionTouchAction('invite_team_member', { name, email });
}

export function resendStudioInvite(inviteId) {
  return postSessionTouchAction('resend_team_invite', { inviteId });
}

export function revokeStudioInvite(inviteId) {
  return postSessionTouchAction('revoke_team_invite', { inviteId });
}

export function removeStudioMember(userId) {
  return postSessionTouchAction('remove_team_member', { userId });
}

export function acceptStudioInvite(token, { confirmPlanCancel = false } = {}) {
  return postSessionTouchAction('accept_team_invite', {
    token,
    ...(confirmPlanCancel ? { confirm_plan_cancel: true } : {})
  });
}

export function createReviewDeliverableChecked(payload) {
  return postSessionTouchAction('create_deliverable', payload);
}

export function addReviewVersionChecked(payload) {
  return postSessionTouchAction('add_version', payload);
}

export function updateDeliverableSettingsChecked(payload) {
  return postSessionTouchAction('update_deliverable_settings', payload);
}

export function submitVersionForQc({ projectId, versionId = '', versionLabel = '' }) {
  return postSessionTouchAction('submit_for_qc', { projectId, versionId, versionLabel });
}

export function promoteVersionToCoupleDraft({ projectId, versionId, openTeamNotesCount = 0 }) {
  return postSessionTouchAction('promote_to_couple_draft', { projectId, versionId, openTeamNotesCount });
}

export function recallVersionFromCouple({ projectId, versionId, reason = '' }) {
  return postSessionTouchAction('recall_from_couple', { projectId, versionId, reason });
}

export function deleteReviewDeliverableChecked(projectId) {
  return postSessionTouchAction('delete_deliverable', { projectId });
}

export function deleteWorkspaceClientChecked(clientId) {
  return postSessionTouchAction('delete_client', { clientId });
}

export function deleteWorkspaceCoupleChecked(coupleId) {
  return postSessionTouchAction('delete_couple', { coupleId });
}

export function createWorkspaceClientChecked({ name, contactEmail = '' }) {
  return postSessionTouchAction('create_client', { name, contactEmail });
}

export function createWorkspaceCoupleChecked({ clientId, names, weddingMonth = '', weddingYear = '' }) {
  return postSessionTouchAction('create_couple', { clientId, names, weddingMonth, weddingYear });
}

export function deleteReviewVersionChecked(projectId, versionId) {
  return postSessionTouchAction('delete_version', { projectId, versionId });
}

export function editReviewCommentChecked(commentId, body) {
  return postSessionTouchAction('edit_comment', { commentId, body });
}

export function deleteReviewCommentChecked(commentId) {
  return postSessionTouchAction('delete_comment', { commentId });
}

export function resolveWorkspaceMemberNames(userIds = []) {
  return postSessionTouchAction('resolve_member_names', { userIds });
}

export function completeReviewCoreProfile({ name, phone, avatar, termsAccepted }) {
  return postSessionTouchAction('complete_core_profile', { name, phone, avatar, termsAccepted });
}

export function logReviewActivity({ projectId, versionId = '', eventType, metadata = {} }) {
  return postSessionTouchAction('log_activity', { projectId, versionId, eventType, metadata });
}

export function fetchReviewActivityLog(projectId) {
  return postSessionTouchAction('list_activity', { projectId });
}

// ---- Cloudflare R2 Direct Uploads, Signed Streaming & Storage Quotas ----

export function fetchR2StorageUsage() {
  return postSessionTouchAction('r2_get_storage_usage');
}

export function initR2VideoUpload({ projectId, fileName, mimeType, sizeBytes }) {
  return postSessionTouchAction('r2_init_video_upload', { projectId, fileName, mimeType, sizeBytes });
}

export function signR2VideoParts({ objectKey, uploadId, partNumbers }) {
  return postSessionTouchAction('r2_sign_parts', { objectKey, uploadId, partNumbers });
}

export function completeR2VideoUpload(payload) {
  return postSessionTouchAction('r2_complete_video_upload', payload);
}

export function abortR2VideoUpload({ objectKey, uploadId, storageObjectId = '' }) {
  return postSessionTouchAction('r2_abort_video_upload', { objectKey, uploadId, storageObjectId });
}

export function getR2PlaybackUrl(versionId) {
  return postSessionTouchAction('r2_get_playback_url', { versionId });
}

export function fetchDriveStreamUrl({ versionId = '', fileId = '', driveUrl = '' } = {}) {
  return postSessionTouchAction('drive_stream_url', { versionId, fileId, driveUrl });
}

export function fetchPublicDriveStreamUrl({ slug, pin = '', versionId }) {
  return postPublic({ action: 'drive_stream_url', slug, pin, versionId });
}

export function initR2VoiceUpload({ projectId = '', mimeType, sizeBytes }) {
  return postSessionTouchAction('r2_init_voice_upload', { projectId, mimeType, sizeBytes });
}

export function initPublicR2VoiceUpload({ slug, pin = '', mimeType, sizeBytes }) {
  return postPublic({ action: 'r2_init_voice_upload', slug, pin, mimeType, sizeBytes });
}

export function completeR2VoiceUpload({ objectKey, storageObjectId = '', commentId = '' }) {
  return postSessionTouchAction('r2_complete_voice_upload', { objectKey, storageObjectId, commentId });
}

export function signR2VoiceUrls(keys = []) {
  return postSessionTouchAction('r2_sign_voice_urls', { keys });
}
