import { DEFAULT_SITE_CONFIG, DEFAULT_TAXONOMIES } from '../data/seed.js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, isSupabaseConfigured, supabase } from './supabaseClient.js';

export function genUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function isUuid(val) {
  return typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
}

export function dbToTrack(row) {
  return {
    id: row.id,
    title: row.title || '',
    artist: row.artist || '',
    source: row.source || 'Spotify',
    duration: row.duration || '3:30',
    lengthBucket: row.length_bucket || '3:00 - 3:45',
    url: row.url || '',
    spotifyUrl: row.spotify_url || '',
    soundcloudUrl: row.soundcloud_url || '',
    youtubeUrl: row.youtube_url || '',
    language: row.language || 'Hindi',
    genre: row.genre || '',
    culture: row.culture || 'Universal',
    pace: row.pace || 'Mid-Tempo',
    vocalType: row.vocal_type || 'Vocals',
    era: row.era || '2020s',
    events: row.events || ['Pre-Wedding'],
    feels: row.feels || ['Romantic'],
    videoTypes: row.video_types || ['Highlight Film'],
    notes: row.notes || '',
    trending: row.trending !== false
  };
}

export function trackToDb(track, userId = null) {
  const row = {
    id: track.id,
    title: track.title,
    artist: track.artist,
    source: track.source,
    duration: track.duration,
    length_bucket: track.lengthBucket || '3:00 - 3:45',
    url: track.url,
    spotify_url: track.spotifyUrl || '',
    soundcloud_url: track.soundcloudUrl || '',
    youtube_url: track.youtubeUrl || '',
    language: track.language || 'Hindi',
    genre: track.genre || '',
    culture: track.culture || 'Universal',
    pace: track.pace || 'Mid-Tempo',
    vocal_type: track.vocalType || 'Vocals',
    era: track.era || '2020s',
    events: track.events || ['Pre-Wedding'],
    feels: track.feels || ['Romantic'],
    video_types: track.videoTypes || ['Highlight Film'],
    notes: track.notes || '',
    trending: track.trending !== false
  };
  if (isUuid(userId)) row.created_by = userId;
  return row;
}

export function dbToPrebuilt(row, idx = 0) {
  const gradients = [
    'linear-gradient(135deg, #2d4c54 0%, #6396a3 55%, #18292e 100%)',
    'linear-gradient(135deg, #5e3852 0%, #9c5b82 55%, #2b1625 100%)'
  ];
  const trackIds = row.track_ids || row.trackIds || [];
  return {
    id: row.id,
    title: row.title || '',
    tag: row.tag || 'WEDDING',
    thumbnail: row.thumbnail || './assets/thumbnails/ev-teaser.jpg',
    gradient: gradients[idx % gradients.length],
    subtitle: `Curated by WedHub · ${trackIds.length} tracks`,
    trackIds
  };
}

export function dbToPlaylist(row, fallbackOwner = 'You') {
  return {
    id: row.id,
    name: row.title || row.name || '',
    type: row.scope || row.type || 'personal',
    owner: fallbackOwner,
    collaborators: [],
    trackIds: row.track_ids || [],
    updatedAt: (row.created_at || new Date().toISOString()).slice(0, 10)
  };
}

export function dbToUsage(row, tracks = []) {
  const matched = row.track_id ? tracks.find((t) => t.id === row.track_id) : null;
  return {
    id: row.id,
    trackId: row.track_id || '',
    customTitle: row.custom_title || matched?.title || '',
    urls: row.custom_urls || [],
    normalizedTitle: row.normalized_title || '',
    clientId: row.client_id,
    coupleId: row.couple_id || '',
    event: row.event || 'Highlight',
    filmNote: row.film_note || '',
    usedBy: row.logged_by || 'Editor',
    usedAt: row.used_at || new Date().toISOString().slice(0, 10)
  };
}

export function dbToPortal(row, clients = []) {
  const cli = clients.find((c) => c.id === row.client_id);
  const cpl = cli?.couples?.find((cp) => cp.id === row.couple_id);
  return {
    id: row.id,
    slug: row.slug,
    clientId: row.client_id,
    coupleId: row.couple_id,
    clientName: row.clientName || cli?.name || 'Studio',
    coupleNames: row.coupleNames || cpl?.names || 'Couple',
    pin: row.pin || '',
    editorMessage: row.editor_message ?? row.editorMessage ?? '',
    proposedTracks: row.proposed_tracks ?? row.proposedTracks ?? [],
    wishlistTrackIds: row.wishlist_track_ids ?? row.wishlistTrackIds ?? [],
    customLinks: row.custom_links ?? row.customLinks ?? [],
    updatedAt: (row.created_at || new Date().toISOString()).slice(0, 10)
  };
}

export async function fetchGlobalConfig() {
  const { data, error } = await supabase
    .from('app_config')
    .select('site_config, taxonomies')
    .eq('id', 'global')
    .maybeSingle();
  if (error || !data) return null;
  const rawCfg = { ...(data.site_config || {}) };
  delete rawCfg.coupons;
  delete rawCfg.planPricing;
  return {
    siteConfig: { ...DEFAULT_SITE_CONFIG, ...rawCfg },
    taxonomies: { ...DEFAULT_TAXONOMIES, ...(data.taxonomies || {}) }
  };
}

export async function upsertGlobalConfig(siteConfig, taxonomies) {
  const cleanCfg = { ...(siteConfig || {}) };
  delete cleanCfg.coupons;
  delete cleanCfg.planPricing;
  return supabase.from('app_config').upsert({
    id: 'global',
    site_config: cleanCfg,
    taxonomies,
    updated_at: new Date().toISOString()
  });
}

async function fetchProfileWithRetry(userId) {
  let lastError = null;
  for (let i = 0; i < 4; i++) {
    const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
    if (error) lastError = error;
    if (data) return { profile: data, error: null };
    await new Promise((r) => setTimeout(r, 350));
  }
  // Self-heal missing profile via RPC if available
  const rpcRes = await supabase.rpc('ensure_my_profile');
  if (!rpcRes.error && rpcRes.data) {
    const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
    if (data) return { profile: data, error: null };
    if (error) lastError = error;
  }
  return { profile: null, error: lastError || rpcRes.error || new Error('Profile row missing in public.profiles') };
}

export async function acceptInviteTokenRpc(token) {
  if (!token) return { error: 'Missing invite token.' };
  const { data, error } = await supabase.rpc('accept_invite', { p_token: String(token).trim() });
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function completeOnboardingRpc(payload) {
  const { data, error } = await supabase.rpc('complete_user_onboarding', payload);
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function getTrackHistoryRpc(trackId, clientId) {
  if (!isUuid(trackId) || !isUuid(clientId)) return null;
  const { data, error } = await supabase.rpc('get_track_history', {
    p_track_id: trackId,
    p_client_id: clientId
  });
  if (error) return null;
  return data || null;
}

export async function uploadStudioLogoDataUrl(dataUrl, workspaceId) {
  if (!dataUrl || !dataUrl.startsWith('data:') || !isUuid(workspaceId)) return dataUrl;
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const ext = blob.type.includes('png') ? 'png' : 'jpg';
    const path = `${workspaceId}/logo-${genUuid()}.${ext}`;
    const { error } = await supabase.storage
      .from('studio-logos')
      .upload(path, blob, { contentType: blob.type, upsert: true });
    if (error) return { error: error.message };
    const { data } = supabase.storage.from('studio-logos').getPublicUrl(path);
    return { url: data?.publicUrl || dataUrl };
  } catch (err) {
    return { error: String(err) };
  }
}

export async function fetchUserBundle(session, pendingInviteToken = '') {
  const authUser = session?.user;
  if (!authUser) return { error: 'Missing authenticated user session.' };

  let { profile, error: profileErr } = await fetchProfileWithRetry(authUser.id);
  if (!profile) {
    return { error: profileErr?.message || 'Profile could not be loaded.' };
  }

  let inviteResult = null;
  if (pendingInviteToken) {
    try {
      inviteResult = await acceptInviteTokenRpc(pendingInviteToken);
      if (inviteResult?.ok) {
        const { data: refreshedProfile } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', authUser.id)
          .maybeSingle();
        if (refreshedProfile) profile = refreshedProfile;
      }
    } catch {
      // Handled gracefully below
    }
  } else {
    try {
      await supabase.rpc('sync_my_pending_invites');
      const { data: refreshedProfile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', authUser.id)
        .maybeSingle();
      if (refreshedProfile) profile = refreshedProfile;
    } catch {
      // Optional if SQL migration not yet run
    }
  }

  const wsId = profile.workspace_id;
  const isCurator = profile.role === 'wedhub_admin' || profile.role === 'wedhub_team';

  const [
    wsRes,
    tracksRes,
    preRes,
    plRes,
    likedRes,
    clientsRes,
    couplesRes,
    usageRes,
    portalsRes,
    studioRes,
    invitesRes,
    curatorRes,
    cfg
  ] = await Promise.all([
    wsId ? supabase.from('workspaces').select('*').eq('id', wsId).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from('tracks').select('*').order('created_at', { ascending: false }),
    supabase.from('prebuilt_playlists').select('*').order('created_at', { ascending: false }),
    supabase.from('playlists').select('*').order('created_at', { ascending: false }),
    supabase.from('liked_tracks').select('track_id').eq('user_id', authUser.id),
    wsId ? supabase.from('clients').select('*').eq('workspace_id', wsId).order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
    wsId ? supabase.from('couples').select('*').eq('workspace_id', wsId).order('created_at', { ascending: true }) : Promise.resolve({ data: [] }),
    wsId ? supabase.from('usage_history').select('*').eq('workspace_id', wsId).order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
    wsId ? supabase.from('couple_portals').select('*').eq('workspace_id', wsId).order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
    wsId ? supabase.from('studio_members').select('*').eq('workspace_id', wsId).order('created_at', { ascending: true }) : Promise.resolve({ data: [] }),
    wsId || isCurator ? supabase.from('invites').select('id, token, invited_email, role, accepted_at, expires_at').order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
    isCurator ? supabase.from('curator_team').select('*').order('created_at', { ascending: true }) : Promise.resolve({ data: [] }),
    fetchGlobalConfig()
  ]);

  const tracks = (tracksRes.data || []).map(dbToTrack);
  const clients = (clientsRes.data || []).map((c) => ({
    id: c.id,
    name: c.name,
    contact: c.contact_email || '',
    couples: (couplesRes.data || [])
      .filter((cp) => cp.client_id === c.id)
      .map((cp) => {
        const parts = String(cp.wedding_date || 'Dec 2026').split(' ');
        return {
          id: cp.id,
          names: cp.names,
          weddingMonth: parts[0] || 'Dec',
          weddingYear: parts[1] || '2026',
          lockedOnFree: profile.plan === 'individual_free'
        };
      })
  }));

  const inviteTokensByEmail = new Map();
  (invitesRes.data || []).forEach((inv) => {
    const em = String(inv.invited_email || '').toLowerCase();
    if (em && !inv.accepted_at && !inviteTokensByEmail.has(em)) {
      inviteTokensByEmail.set(em, inv.token);
    }
  });

  const team = (studioRes.data || []).map((m) => ({
    id: m.id,
    name: m.name,
    email: m.email,
    role: m.role === 'studio_admin' ? 'Studio Admin' : 'Studio Editor',
    status: m.status || 'Active',
    inviteToken: inviteTokensByEmail.get(String(m.email || '').toLowerCase()) || ''
  }));

  const curatorTeam = (curatorRes.data || []).map((m) => ({
    ...m,
    inviteToken: inviteTokensByEmail.get(String(m.email || '').toLowerCase()) || ''
  }));

  const playlists = (plRes.data || []).map((row) => ({
    ...dbToPlaylist(row, row.scope === 'shared' ? profile.agency || wsRes.data?.name || 'Studio' : profile.name || 'You'),
    collaborators: row.scope === 'shared' ? team.map((m) => m.name) : []
  }));

  const isInvitedMember =
    ['studio_editor', 'wedhub_admin', 'wedhub_team'].includes(profile.role) ||
    Boolean(inviteResult?.ok) ||
    Boolean(wsRes.data && wsRes.data.owner_id && wsRes.data.owner_id !== authUser.id);

  return {
    inviteResult,
    workspace: wsRes.data,
    config: cfg,
    profile: {
      name: profile.name || authUser.email?.split('@')[0] || 'User',
      email: profile.email || authUser.email || '',
      phone: profile.phone || '',
      agency: profile.agency || wsRes.data?.name || '',
      studioLogoUrl: wsRes.data?.logo_url || '',
      role: profile.role || 'individual_editor',
      plan: wsRes.data?.plan || profile.plan || 'individual_free',
      isInvited: isInvitedMember,
      avatar: profile.avatar || { type: 'character', value: 'char-director' },
      billing: wsRes.data?.billing || {
        status:
          profile.plan === 'studio_paid'
            ? 'Studio Pro Active'
            : profile.plan === 'studio_trial'
            ? 'Trial Active'
            : 'Free Plan'
      }
    },
    needsOnboarding: Boolean(profile.needs_onboarding),
    tracks,
    prebuiltPlaylists: (preRes.data || []).map((r, i) => dbToPrebuilt(r, i)),
    playlists,
    likedTrackIds: (likedRes.data || []).map((l) => l.track_id),
    clients,
    team,
    curatorTeam,
    usageHistory: (usageRes.data || []).map((u) => dbToUsage(u, tracks)),
    couplePortals: (portalsRes.data || []).map((p) => dbToPortal(p, clients))
  };
}

export async function uploadThumbnailDataUrl(dataUrl, prefix = 'cover') {
  if (!dataUrl || !dataUrl.startsWith('data:')) return dataUrl;
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const ext = blob.type.includes('png') ? 'png' : 'jpg';
    const path = `${prefix}/${genUuid()}.${ext}`;
    const { error } = await supabase.storage
      .from('thumbnails')
      .upload(path, blob, { contentType: blob.type, upsert: true });
    if (error) return dataUrl;
    const { data } = supabase.storage.from('thumbnails').getPublicUrl(path);
    return data?.publicUrl || dataUrl;
  } catch {
    return dataUrl;
  }
}

async function invokeCouplePortalEdge(payload) {
  if (!isSupabaseConfigured) return { error: 'Supabase not configured' };
  const res = await fetch(`${SUPABASE_URL}/functions/v1/couple-portal`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  return { ...data, status: res.status };
}

export async function fetchPublicCoupleHeader(slug) {
  const data = await invokeCouplePortalEdge({ action: 'header', slug });
  return data?.portal || null;
}

export async function unlockPublicCoupleRpc(slug, pin) {
  const data = await invokeCouplePortalEdge({ action: 'unlock', slug, pin });
  return data || { ok: false };
}

export async function mutatePublicCoupleRpc(slug, pin, mutation, payload) {
  const data = await invokeCouplePortalEdge({
    action: 'mutate',
    slug,
    pin,
    mutation,
    payload
  });
  return data || {};
}

export async function checkStaffLoginRouteRpc(email) {
  if (!isSupabaseConfigured || !email) return { is_staff: false };
  const { data, error } = await supabase.rpc('check_staff_login_route', {
    p_email: String(email).trim().toLowerCase()
  });
  if (error) return { is_staff: false, error: error.message };
  return data || { is_staff: false };
}

export async function fetchBetaCouponStatsRpc() {
  const { data, error } = await supabase.rpc('get_beta_coupon_stats');
  if (error) return { error: error.message };
  return data || { individualClaimed: 0, studioClaimed: 0, coupons: [] };
}

export async function upsertBetaCouponRpc({ code, planUnlocked, maxUses, label, active = true }) {
  const { data, error } = await supabase.rpc('upsert_beta_coupon', {
    p_code: String(code || ''),
    p_plan_unlocked: planUnlocked,
    p_max_uses: Number(maxUses) || 25,
    p_label: String(label || ''),
    p_active: Boolean(active)
  });
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function toggleBetaCouponRpc(id, active) {
  const { data, error } = await supabase.rpc('toggle_beta_coupon', {
    p_id: id,
    p_active: Boolean(active)
  });
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function deleteBetaCouponRpc(id) {
  const { data, error } = await supabase.rpc('delete_beta_coupon', {
    p_id: id
  });
  if (error) return { error: error.message };
  return data || { ok: true };
}
