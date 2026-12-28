import {
  BETA_UNLIMITED_STUDIO_SEATS,
  buildPlans,
  DEFAULT_SITE_CONFIG,
  DEFAULT_TAXONOMIES,
  ROLES,
  SEED_CLIENTS,
  SEED_COUPLE_PORTALS,
  SEED_CURATOR_TEAM,
  SEED_PLAYLISTS,
  SEED_PREBUILT_PLAYLISTS,
  SEED_TEAM,
  SEED_TRACKS,
  SEED_USAGE_HISTORY,
  SFX_CATEGORIES
} from '../data/seed.js';
import { normalizeMediaUrl } from '../utils/metadataFetcher.js';
import {
  getCouplePortalGraceState as computeCouplePortalGraceState,
  getPlaylistEntitlements as computePlaylistEntitlements
} from '../utils/planEntitlements.js';
import { validateSongRequestInput } from '../utils/songRequest.js';
import {
  durationToLengthBucket,
  normalizeEraValue,
  normalizeEventLabel,
  normalizeLanguages,
  normalizeVocalTypeValue,
  parseCommaTags,
  parseReleaseYearInt,
  splitMultiValue,
  yearToEraBucket
} from '../utils/searchMatcher.js';
import {
  createSessionController,
  getAppOrigin,
  hasAuthCallbackInUrl,
  isSupabaseConfigured,
  supabase
} from './supabaseClient.js';

const INITIAL_HAS_AUTH_CALLBACK =
  typeof window !== 'undefined' && hasAuthCallbackInUrl(window.location);
const SESSION_HEARTBEAT_MS = 60000;
import {
  BUILTIN_TAX_KEY_MAP,
  PUBLIC_TRACK_SELECT,
  acceptInviteTokenRpc,
  adminListCustomerHistoriesRpc,
  adminListFeedbackRpc,
  adminListUsersRpc,
  adminMarkRefundResolvedRpc,
  adminRecordManualPlanEventRpc,
  adminRevokeCouponRedemptionRpc,
  completeOnboardingRpc,
  dbToClientsList,
  dbToPortal,
  dbToPrebuilt,
  dbToTrack,
  dbToUsage,
  deleteBetaCouponRpc,
  deleteFilterSectionDb,
  deleteSongRequestDb,
  dismissBetaEndedModalRpc,
  ensureFreshSession,
  fetchBetaCouponStatsRpc,
  fetchGlobalConfig,
  fetchPublicCoupleHeader,
  fetchSongRequestsDb,
  fetchUserBundle,
  genUuid,
  getMyPlanHistoryRpc,
  getPrebuiltPlaylistsForUserRpc,
  getTrackHistoryRpc,
  getTracksByIdsRpc,
  isAuthExpiredError,
  isUuid,
  mutatePublicCoupleRpc,
  normalizeFilterSections,
  redeemCouponRpc,
  searchCatalogTracksRpc,
  searchPublicCoupleCatalogRpc,
  submitFeedbackRpc,
  submitSongRequestRpc,
  toggleBetaCouponRpc,
  trackToDb,
  unlockPublicCoupleRpc,
  updateSongRequestStatusDb,
  uploadThumbnailDataUrl,
  upsertBetaCouponRpc,
  upsertFilterSectionDb,
  upsertFilterSectionsBatchDb,
  upsertGlobalConfig
} from './supabaseSync.js';

export function generateCryptoPin() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    let val = 0;
    do {
      crypto.getRandomValues(buf);
      val = buf[0];
    } while (val >= 0xfffffff0 - (0xfffffff0 % 9000));
    return String(1000 + (val % 9000));
  }
  return String(Math.floor(1000 + Math.random() * 9000));
}

function slugifyPart(value, fallback = 'item') {
  const clean = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return clean || fallback;
}

function generateCouplePortalSlug(clientName, coupleNames, weddingYear, existingPortals = []) {
  const clientSlug = slugifyPart(clientName, 'studio');
  const coupleSlug = slugifyPart(coupleNames, 'couple');
  const yearPart =
    String(weddingYear || new Date().getFullYear())
      .replace(/[^0-9]/g, '')
      .slice(0, 4) || String(new Date().getFullYear());
  const base = `${clientSlug}/${coupleSlug}/${yearPart}`;
  const existingSet = new Set((existingPortals || []).map((p) => String(p.slug || '').toLowerCase()));
  if (!existingSet.has(base.toLowerCase())) {
    return base;
  }
  let idx = 2;
  while (existingSet.has(`${clientSlug}/${coupleSlug}-${idx}/${yearPart}`.toLowerCase())) {
    idx += 1;
  }
  return `${clientSlug}/${coupleSlug}-${idx}/${yearPart}`;
}

function randomShortSuffix() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(2);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Math.random().toString(36).slice(2, 6);
}

const STORAGE_KEY = 'wedhub_build_v07_state';
const DB_CONFIG_CACHE_KEY = 'wedhub_db_config_cache_v1';
const COUPLE_PIN_SESSION_KEY = 'wedhub_couple_pin_session';
const DISCOVERY_FOCUS_STORAGE_KEY = 'wedhub_discovery_focus';

function loadDbConfigCache() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(DB_CONFIG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.taxonomies || !Array.isArray(parsed.taxonomies.events) || !parsed.taxonomies.events.length) {
      return null;
    }
    return {
      siteConfig: { ...DEFAULT_SITE_CONFIG, ...(parsed.siteConfig || {}) },
      taxonomies: parsed.taxonomies,
      filterSections: normalizeFilterSections(parsed.filterSections || [], parsed.taxonomies)
    };
  } catch {
    return null;
  }
}

function saveDbConfigCache(cfg) {
  if (typeof localStorage === 'undefined' || !cfg || !cfg.taxonomies) return;
  try {
    localStorage.setItem(
      DB_CONFIG_CACHE_KEY,
      JSON.stringify({
        siteConfig: cfg.siteConfig || DEFAULT_SITE_CONFIG,
        taxonomies: cfg.taxonomies,
        filterSections: Array.isArray(cfg.filterSections) ? cfg.filterSections : [],
        savedAt: Date.now()
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function clearDbConfigCache() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(DB_CONFIG_CACHE_KEY);
  } catch {
    // Ignore
  }
}

function isValidDiscoveryFocus(val) {
  return val === 'western' || val === 'south_asian' || val === 'both';
}

function loadSavedDiscoveryFocus(userId = '') {
  if (typeof localStorage === 'undefined') return '';
  try {
    if (userId) {
      const userRaw = localStorage.getItem(`${DISCOVERY_FOCUS_STORAGE_KEY}:${userId}`);
      if (isValidDiscoveryFocus(userRaw)) return userRaw;
    }
    const raw = localStorage.getItem(DISCOVERY_FOCUS_STORAGE_KEY);
    if (!raw) return '';
    if (isValidDiscoveryFocus(raw)) return raw;
    const parsed = JSON.parse(raw);
    if (parsed && isValidDiscoveryFocus(parsed.focus)) {
      if (!userId || !parsed.userId || parsed.userId === userId) return parsed.focus;
    }
    return '';
  } catch {
    return '';
  }
}

function saveDiscoveryFocusLocal(focus, userId = '') {
  if (typeof localStorage === 'undefined' || !isValidDiscoveryFocus(focus)) return;
  try {
    const payload = { focus, userId: userId || '', ts: Date.now() };
    localStorage.setItem(DISCOVERY_FOCUS_STORAGE_KEY, JSON.stringify(payload));
    if (userId) {
      localStorage.setItem(`${DISCOVERY_FOCUS_STORAGE_KEY}:${userId}`, focus);
    }
  } catch {
    // Ignore storage errors
  }
}

function getPendingDiscoveryFocus(userId = '') {
  if (typeof localStorage === 'undefined' || !userId) return '';
  try {
    const raw = localStorage.getItem(DISCOVERY_FOCUS_STORAGE_KEY);
    if (!raw || raw[0] !== '{') return '';
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      parsed.userId === userId &&
      isValidDiscoveryFocus(parsed.focus) &&
      typeof parsed.ts === 'number' &&
      Date.now() - parsed.ts < 15000
    ) {
      return parsed.focus;
    }
    return '';
  } catch {
    return '';
  }
}

async function readEdgeError(error, data, fallback = 'Edge function error.') {
  if (data?.error) return data.error;
  if (error?.context && typeof error.context.json === 'function') {
    try {
      const body = await error.context.json();
      if (body?.error || body?.message || body?.msg) {
        return body.error || body.message || body.msg;
      }
    } catch {
      // Ignore JSON parse errors
    }
  }
  return error?.message || fallback;
}

async function invokeAuthedFunction(fnName, body) {
  let { data: sessData } = await supabase.auth.getSession();
  let token = sessData?.session?.access_token || '';
  if (!token) {
    const { data: refreshed } = await supabase.auth.refreshSession();
    token = refreshed?.session?.access_token || '';
  }
  const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
  return supabase.functions.invoke(fnName, { body, headers });
}

export function emptyFilters() {
  return {
    event: '',
    feel: '',
    language: [],
    source: '',
    releaseYear: '',
    genre: '',
    pace: '',
    vocalType: '',
    lengthBucket: '',
    sfxCategory: '',
    likedOnly: false
  };
}

function defaultState() {
  return {
    isAuthenticated: false,
    needsOnboarding: false,
    currentRoute: 'landing',
    activeCoupleSlug: '',
    couplePortalLoading: false,
    couplePortalNotFoundSlug: '',
    unlockedCoupleSlugs: [],
    sidebarCollapsed: false,
    exploreFiltersOpen: false,
    exploreContentType: 'music',
    adminTab: 'tracks', // tracks | prebuilt | requests | taxonomies | team
    sessionExpiredError: '',
    sessionNotice: '',
    curatorConsoleLoading: false,
    curatorConsoleError: '',
    configLoaded: !isSupabaseConfigured,
    prebuiltLoaded: !isSupabaseConfigured,
    recentTracksLoaded: !isSupabaseConfigured,
    bundleLoaded: !isSupabaseConfigured,
    homeRecentLoading: false,
    homeRecentTracks: [],
    homeRecentTotal: 0,
    homeRecentFocus: '',
    searchQuery: '',
    coupleSearchQuery: '',
    filters: emptyFilters(),
    showAllPrebuilt: false,
    showAllEvents: false,
    nowPlayingTrackId: null,
    nowPlayingPreviewTrack: null,
    nowPlayingPlatform: 'auto',
    nowPlayingQueuePlaylistId: null,
    nowPlayingPaused: true,
    playlistTab: 'all',
    selectedPlaylistId: null,
    siteConfig: { ...DEFAULT_SITE_CONFIG },
    taxonomies: JSON.parse(JSON.stringify(DEFAULT_TAXONOMIES)),
    filterSections: normalizeFilterSections([], DEFAULT_TAXONOMIES),
    user: {
      name: '',
      email: '',
      phone: '',
      agency: '',
      role: 'individual_editor',
      plan: 'individual_free',
      currentPlan: 'individual_free',
      billingCycle: 'free',
      planStartedAt: null,
      planExpiresAt: null,
      planStatus: 'active',
      extraSeats: 0,
      lastPlanName: null,
      lastPlanEndedAt: null,
      gracePeriodEndsAt: null,
      joinedAt: null,
      betaStartedAt: null,
      betaEndedAt: null,
      betaCodeUsed: '',
      betaFeedbackSubmitted: false,
      betaEndedModalDismissedAt: null,
      weddingFocus: loadSavedDiscoveryFocus() || 'both',
      avatar: {
        type: 'character',
        value: 'char-director'
      },
      billing: {
        cardLast4: '4242',
        nextBillingDate: '2026-12-11',
        status: 'Solo (Basic)'
      }
    },
    tracks: [...SEED_TRACKS],
    prebuiltPlaylists: [...SEED_PREBUILT_PLAYLISTS],
    playlists: [...SEED_PLAYLISTS],
    likedTrackIds: [],
    clients: [...SEED_CLIENTS],
    team: [...SEED_TEAM],
    curatorTeam: [...SEED_CURATOR_TEAM],
    discoveryQueue: [],
    songRequests: [],
    usageHistory: [...SEED_USAGE_HISTORY],
    couplePortals: [...SEED_COUPLE_PORTALS]
  };
}

class WedHubStore {
  constructor() {
    this.state = this.load();
    this.globalSiteConfig = null;
    this.globalTaxonomies = null;
    this.globalFilterSections = null;
    this.listeners = new Set();
    this.session = null;
    this.userId = null;
    this.workspaceId = null;
    this.activeCouplePins = this.loadSessionCouplePins();
    this._lastCoupleRefreshAt = 0;
    this._refreshingCouplePromise = null;
    this.pendingInviteToken =
      (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('wedhub_pending_invite_token')) ||
      (typeof localStorage !== 'undefined' && localStorage.getItem('wedhub_pending_invite_token')) ||
      '';
    this._authBound = false;
    this._hydratingPromise = null;
    this._hasStartedPlayback = false;
    this._sessionPollTimer = null;
    this._initialAuthCallbackConsumed = false;
    this.sessionController = createSessionController({
      supabase,
      isConfigured: isSupabaseConfigured,
      onKickedOut: (message) => this.handleKickedOutSession(message)
    });
    this._curatorSyncGeneration = 0;
    this._realtimeChannel = null;
    this._publicSyncChannel = null;
    this._publicSyncSlug = '';
    this._realtimeSyncTimer = null;
    this._pendingSyncFlags = { tracks: false, portals: false, config: false, clients: false, prebuilt: false };
    this.authReady = !isSupabaseConfigured;
  }

  loadSessionCouplePins() {
    try {
      if (typeof sessionStorage === 'undefined') return {};
      const raw = sessionStorage.getItem(COUPLE_PIN_SESSION_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  getSavedCouplePin(slug) {
    const clean = String(slug || '').trim();
    if (!clean) return '';
    const map = this.loadSessionCouplePins();
    return String(map[clean] || this.activeCouplePins?.[clean] || '').trim();
  }

  setSavedCouplePin(slug, pin) {
    const clean = String(slug || '').trim();
    if (!clean) return;
    const cleanPin = String(pin || '').trim();
    const map = this.loadSessionCouplePins();
    if (cleanPin) {
      map[clean] = cleanPin;
      this.activeCouplePins[clean] = cleanPin;
    } else {
      delete map[clean];
      delete this.activeCouplePins[clean];
    }
    try {
      if (typeof sessionStorage !== 'undefined') {
        if (Object.keys(map).length > 0) {
          sessionStorage.setItem(COUPLE_PIN_SESSION_KEY, JSON.stringify(map));
        } else {
          sessionStorage.removeItem(COUPLE_PIN_SESSION_KEY);
        }
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  setPendingInviteToken(token) {
    this.pendingInviteToken = String(token || '').trim();
    if (typeof sessionStorage !== 'undefined') {
      if (this.pendingInviteToken) {
        sessionStorage.setItem('wedhub_pending_invite_token', this.pendingInviteToken);
      } else {
        sessionStorage.removeItem('wedhub_pending_invite_token');
      }
    }
    if (typeof localStorage !== 'undefined') {
      if (this.pendingInviteToken) {
        localStorage.setItem('wedhub_pending_invite_token', this.pendingInviteToken);
      } else {
        localStorage.removeItem('wedhub_pending_invite_token');
      }
    }
  }

  clearSessionExpiredError() {
    if (!this.state.sessionExpiredError && !this.state.curatorConsoleError) return;
    this.state.sessionExpiredError = '';
    this.state.curatorConsoleError = '';
    this.notify();
  }

  markSessionExpired(message = 'Session expired — please sign in again.') {
    this.state.curatorConsoleLoading = false;
    this.state.sessionExpiredError = message;
    this.notify();
  }

  async persist(fn, onError = null) {
    if (!this.userId) return { error: 'Not signed in.' };
    try {
      let res = await fn(supabase);
      if (res?.error && isAuthExpiredError(res.error)) {
        const refreshed = await ensureFreshSession({ forceRefresh: true });
        if (refreshed.ok) {
          this.session = refreshed.session;
          res = await fn(supabase);
        } else {
          const msg = 'Session expired — please sign in again.';
          this.markSessionExpired(msg);
          this.toast(msg);
          if (typeof onError === 'function') onError(res.error);
          return { error: msg, authExpired: true };
        }
      }
      if (res?.error) {
        console.warn('[WedHub Supabase sync]', res.error.message);
        if (isAuthExpiredError(res.error)) {
          this.markSessionExpired('Session expired — please sign in again.');
        }
        this.toast(res.error.message || 'Could not save change.');
        if (typeof onError === 'function') onError(res.error);
        return { error: res.error.message || 'Could not save change.' };
      }
      return res || { ok: true };
    } catch (err) {
      console.warn('[WedHub Supabase sync]', err);
      if (isAuthExpiredError(err)) {
        this.markSessionExpired('Session expired — please sign in again.');
      }
      if (typeof onError === 'function') onError(err);
      return { error: err?.message || 'Could not save change.' };
    }
  }

  cleanupRealtimeSubscriptions({ keepPublicPortal = false } = {}) {
    if (this._realtimeSyncTimer) {
      clearTimeout(this._realtimeSyncTimer);
      this._realtimeSyncTimer = null;
    }
    this._pendingSyncFlags = { tracks: false, portals: false, config: false, clients: false, prebuilt: false };
    if (this._realtimeChannel && isSupabaseConfigured) {
      try {
        supabase.removeChannel(this._realtimeChannel);
      } catch {
        // Ignore teardown issues
      }
      this._realtimeChannel = null;
    }
    if (!keepPublicPortal && this._publicSyncChannel && isSupabaseConfigured) {
      try {
        supabase.removeChannel(this._publicSyncChannel);
      } catch {
        // Ignore teardown issues
      }
      this._publicSyncChannel = null;
      this._publicSyncSlug = '';
    }
  }

  scheduleRealtimeSync(flags = {}) {
    Object.keys(flags).forEach((k) => {
      if (flags[k] && k in this._pendingSyncFlags) {
        this._pendingSyncFlags[k] = true;
      }
    });
    if (this._realtimeSyncTimer) clearTimeout(this._realtimeSyncTimer);
    this._realtimeSyncTimer = setTimeout(() => {
      this._realtimeSyncTimer = null;
      this.flushRealtimeSync();
    }, 180);
  }

  async flushRealtimeSync() {
    if (!isSupabaseConfigured) return;
    const flags = { ...this._pendingSyncFlags };
    this._pendingSyncFlags = { tracks: false, portals: false, config: false, clients: false, prebuilt: false };

    if (this.state.currentRoute === 'couple-view' && this.state.activeCoupleSlug) {
      if (this.state.unlockedCoupleSlugs.includes(this.state.activeCoupleSlug)) {
        await this.refreshActiveCouplePortal({ force: true });
        return;
      }
    }

    if (!this.userId) {
      if (flags.config) {
        const cfg = await fetchGlobalConfig({ isAuthenticated: false }).catch(() => null);
        if (cfg) {
          this.globalSiteConfig = cfg.siteConfig;
          this.globalTaxonomies = cfg.taxonomies;
          this.globalFilterSections = cfg.filterSections;
          this.state.siteConfig = cfg.siteConfig;
          this.state.taxonomies = cfg.taxonomies;
          this.state.filterSections = cfg.filterSections;
          this.notify();
        }
      }
      return;
    }

    try {
      const tasks = [];
      let changed = false;
      let authErrFound = false;
      const trackAuthErr = (err) => {
        if (isAuthExpiredError(err)) authErrFound = true;
      };
      if (flags.tracks && this.isCurator()) {
        tasks.push(
          supabase
            .from('tracks')
            .select('*')
            .order('created_at', { ascending: false })
            .then(({ data, error }) => {
              if (error) trackAuthErr(error);
              if (Array.isArray(data)) {
                this.state.tracks = data.map(dbToTrack);
                changed = true;
              }
            })
        );
      }
      if (flags.prebuilt) {
        if (this.isCurator()) {
          tasks.push(
            supabase
              .from('prebuilt_playlists')
              .select('*')
              .order('created_at', { ascending: false })
              .then(({ data, error }) => {
                if (error) trackAuthErr(error);
                if (Array.isArray(data)) {
                  this.state.prebuiltPlaylists = data.map((r, i) => dbToPrebuilt(r, i));
                  changed = true;
                }
              })
          );
        } else {
          tasks.push(
            getPrebuiltPlaylistsForUserRpc().then((res) => {
              if (res?.ok && Array.isArray(res.playlists)) {
                this.state.prebuiltPlaylists = res.playlists.map((r, i) => dbToPrebuilt(r, i));
                changed = true;
              }
            })
          );
        }
      }
      if (flags.config) {
        tasks.push(
          fetchGlobalConfig({ isAuthenticated: Boolean(this.userId) }).then((cfg) => {
            if (cfg) {
              this.globalSiteConfig = cfg.siteConfig;
              this.globalTaxonomies = cfg.taxonomies;
              this.globalFilterSections = cfg.filterSections;
              this.state.siteConfig = cfg.siteConfig;
              this.state.taxonomies = cfg.taxonomies;
              this.state.filterSections = cfg.filterSections;
              changed = true;
            }
          })
        );
      }
      if (flags.clients && this.workspaceId) {
        tasks.push(
          Promise.all([
            supabase.from('clients').select('*').eq('workspace_id', this.workspaceId).order('created_at', { ascending: false }),
            supabase.from('couples').select('*').eq('workspace_id', this.workspaceId).order('created_at', { ascending: true }),
            supabase.from('usage_history').select('*').eq('workspace_id', this.workspaceId).order('created_at', { ascending: false })
          ]).then(([clientsRes, couplesRes, usageRes]) => {
            if (clientsRes?.error) trackAuthErr(clientsRes.error);
            if (couplesRes?.error) trackAuthErr(couplesRes.error);
            if (usageRes?.error) trackAuthErr(usageRes.error);
            if (Array.isArray(clientsRes?.data)) {
              this.state.clients = dbToClientsList(
                clientsRes.data,
                couplesRes?.data || [],
                this.state.user?.plan || 'individual_free'
              );
              changed = true;
            }
            if (Array.isArray(usageRes?.data)) {
              this.state.usageHistory = usageRes.data.map((u) => dbToUsage(u, this.state.tracks));
              changed = true;
            }
          })
        );
      }
      if (flags.portals && this.workspaceId) {
        tasks.push(
          supabase.rpc('get_workspace_couple_portals').then(({ data, error }) => {
            if (error) trackAuthErr(error);
            if (Array.isArray(data)) {
              this.state.couplePortals = data.map((p) => dbToPortal(p, this.state.clients));
              changed = true;
            }
          })
        );
      }
      await Promise.all(tasks);
      if (authErrFound) {
        const refreshed = await ensureFreshSession({ forceRefresh: true });
        if (refreshed.ok) {
          this.session = refreshed.session;
          if (this.state.sessionExpiredError) {
            this.state.sessionExpiredError = '';
            changed = true;
          }
        } else {
          this.markSessionExpired('Session expired — please sign in again.');
          return;
        }
      }
      if (changed) {
        this.notify({ backgroundSync: this.state.currentRoute === 'admin' });
      }
    } catch (err) {
      if (isAuthExpiredError(err)) {
        this.markSessionExpired('Session expired — please sign in again.');
      }
    }
  }

  setupRealtimeSubscriptions() {
    if (!isSupabaseConfigured || !this.userId) return;
    if (this._realtimeChannel) {
      try {
        supabase.removeChannel(this._realtimeChannel);
      } catch {
        // Ignore
      }
      this._realtimeChannel = null;
    }

    const channel = supabase
      .channel(`wedhub-live-${this.userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'filter_sections' }, () => {
        this.scheduleRealtimeSync({ config: true });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_config' }, () => {
        this.scheduleRealtimeSync({ config: true });
      });

    if (this.workspaceId) {
      const wsFilter = `workspace_id=eq.${this.workspaceId}`;
      channel
        .on('postgres_changes', { event: '*', schema: 'public', table: 'couple_portals', filter: wsFilter }, () => {
          this.scheduleRealtimeSync({ portals: true });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'clients', filter: wsFilter }, () => {
          this.scheduleRealtimeSync({ clients: true, portals: true });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'couples', filter: wsFilter }, () => {
          this.scheduleRealtimeSync({ clients: true, portals: true });
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'usage_history', filter: wsFilter }, () => {
          this.scheduleRealtimeSync({ clients: true });
        });
    }

    channel.subscribe();
    this._realtimeChannel = channel;
    this.ensurePublicCoupleRealtime(this.state.activeCoupleSlug || '');
  }

  ensurePublicCoupleRealtime(slug = '') {
    if (!isSupabaseConfigured) return;
    const cleanSlug = String(slug || '').trim();
    if (this._publicSyncChannel && this._publicSyncSlug === cleanSlug) return;

    if (this._publicSyncChannel) {
      try {
        supabase.removeChannel(this._publicSyncChannel);
      } catch {
        // Ignore
      }
      this._publicSyncChannel = null;
    }

    this._publicSyncSlug = cleanSlug;
    const ch = supabase
      .channel('wedhub-live-pulse')
      .on('broadcast', { event: 'catalog_updated' }, () => {
        if (this.state.currentRoute === 'couple-view') {
          this.refreshActiveCouplePortal({ force: true });
        } else if (this.userId) {
          this.scheduleRealtimeSync({ tracks: true, config: true, prebuilt: true });
        }
      })
      .on('broadcast', { event: 'portal_updated' }, ({ payload }) => {
        if (
          this.state.currentRoute === 'couple-view' &&
          (!payload?.slug || payload.slug === this.state.activeCoupleSlug)
        ) {
          this.refreshActiveCouplePortal({ force: true });
        } else if (this.userId && this.workspaceId) {
          this.scheduleRealtimeSync({ portals: true });
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'filter_sections' }, () => {
        this.scheduleRealtimeSync({ config: true });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_config' }, () => {
        this.scheduleRealtimeSync({ config: true });
      });

    ch.subscribe();
    this._publicSyncChannel = ch;
  }

  broadcastRealtimePulse(eventName, payload = {}) {
    if (!isSupabaseConfigured) return;
    try {
      this.ensurePublicCoupleRealtime(this.state.activeCoupleSlug || '');
      this._publicSyncChannel?.send({
        type: 'broadcast',
        event: eventName,
        payload: { ...payload, ts: Date.now() }
      });
    } catch {
      // Optional broadcast pulse
    }
  }

  startSessionHeartbeat() {
    this.stopSessionHeartbeat();
    if (typeof window === 'undefined' || !isSupabaseConfigured || !this.userId) return;
    this._sessionPollTimer = window.setInterval(() => {
      if (!this.userId) {
        this.stopSessionHeartbeat();
        return;
      }
      if (typeof document !== 'undefined' && document.hidden) return;
      this.verifyActiveSession();
    }, SESSION_HEARTBEAT_MS);
  }

  stopSessionHeartbeat() {
    if (this._sessionPollTimer && typeof window !== 'undefined') {
      window.clearInterval(this._sessionPollTimer);
    }
    this._sessionPollTimer = null;
  }

  verifyActiveSession(opts = {}) {
    if (!this.userId || !isSupabaseConfigured) {
      return Promise.resolve({ active: true, skipped: true });
    }
    return this.sessionController.verifyActiveSession(this.userId, opts);
  }

  dismissSessionNotice() {
    if (!this.state.sessionNotice) return;
    this.state.sessionNotice = '';
    this.notify();
  }

  handleKickedOutSession(message) {
    this.stopSessionHeartbeat();
    this.resetToPublicLanding({ refreshConfig: true, sessionNotice: message });
    this.toast(message);
  }

  async init() {
    if (!this._authBound) {
      this._authBound = true;
      supabase.auth.onAuthStateChange(async (event, session) => {
        if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session?.user?.id) {
          if (this.userId && session.user.id === this.userId) {
            this.session = session;
            if (this.state.sessionExpiredError || this.state.curatorConsoleError) {
              this.state.sessionExpiredError = '';
              this.state.curatorConsoleError = '';
              this.notify();
            }
            this.verifyActiveSession();
            return;
          }
          if (session.user.id !== this.userId) {
            this.state.sessionExpiredError = '';
            this.state.curatorConsoleError = '';
            const isFreshLogin =
              event === 'SIGNED_IN' &&
              INITIAL_HAS_AUTH_CALLBACK &&
              !this._initialAuthCallbackConsumed;
            if (isFreshLogin) this._initialAuthCallbackConsumed = true;
            await this.hydrateFromSupabase(session, { isFreshLogin });
          }
        } else if (event === 'SIGNED_OUT') {
          this.stopSessionHeartbeat();
          this.resetToPublicLanding({
            refreshConfig: false,
            sessionNotice: this.state.sessionNotice
          });
        }
      });
    }

    try {
      let { data } = await supabase.auth.getSession();
      if (!data?.session?.user?.id && typeof window !== 'undefined' && window.location.hash.includes('access_token=')) {
        const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
        const accessToken = hashParams.get('access_token') || '';
        const refreshToken = hashParams.get('refresh_token') || '';
        if (accessToken && refreshToken) {
          const setRes = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken
          });
          if (setRes?.data?.session?.user?.id) {
            data = setRes.data;
          } else if (setRes?.error) {
            console.warn('[WedHub setSession]', setRes.error);
            this.toast(`Session sign-in error: ${setRes.error.message || 'Could not verify token.'}`);
          }
          if (window.history?.replaceState) {
            window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}`);
          }
        }
      }
      if (data?.session?.user?.id && (!this.userId || this.userId !== data.session.user.id)) {
        const isFreshLogin = Boolean(INITIAL_HAS_AUTH_CALLBACK && !this._initialAuthCallbackConsumed);
        if (isFreshLogin) this._initialAuthCallbackConsumed = true;
        await this.hydrateFromSupabase(data.session, { isFreshLogin });
      } else if (!this.userId) {
        try {
          const cfg = await fetchGlobalConfig({ isAuthenticated: false });
          if (cfg && !this.userId) {
            this.globalSiteConfig = cfg.siteConfig;
            this.globalTaxonomies = cfg.taxonomies;
            this.globalFilterSections = cfg.filterSections;
            this.state.siteConfig = cfg.siteConfig;
            this.state.taxonomies = cfg.taxonomies;
            this.state.filterSections = cfg.filterSections;
          }
        } catch {
          // Optional on cold offline start
        } finally {
          if (!this.userId) {
            this.state.configLoaded = true;
            this.state.prebuiltLoaded = true;
            this.state.recentTracksLoaded = true;
            this.state.bundleLoaded = true;
          }
        }
      }
    } catch (err) {
      console.warn('[WedHub init session]', err);
    } finally {
      this.authReady = true;
      if (!this._hydratingPromise) {
        this.state.configLoaded = true;
        this.state.prebuiltLoaded = true;
        this.state.recentTracksLoaded = true;
        this.state.bundleLoaded = true;
      }
      this.notify();
    }

    if (this.state.currentRoute === 'couple-view' && this.state.activeCoupleSlug) {
      await this.loadPublicCouplePortal(this.state.activeCoupleSlug);
    }
  }

  async loadPublicCouplePortal(slug) {
    const cleanSlug = String(slug || '').trim();
    if (!cleanSlug) return;
    this.ensurePublicCoupleRealtime(cleanSlug);
    this.state.couplePortalLoading = true;
    this.state.couplePortalNotFoundSlug = '';
    this.notify();
    try {
      const portalFromSession = this.userId
        ? this.state.couplePortals.find((p) => p.slug === cleanSlug)
        : null;
      const savedPin =
        this.getSavedCouplePin(cleanSlug) ||
        (portalFromSession?.pin && portalFromSession.pin !== '****' ? String(portalFromSession.pin).trim() : '');

      if (savedPin) {
        const autoUnlock = await this.unlockCouplePortal(cleanSlug, savedPin, { fromSessionRestore: true });
        if (autoUnlock?.ok) {
          this.state.couplePortalLoading = false;
          this.state.couplePortalNotFoundSlug = '';
          this.notify();
          return;
        }
        // Only clear saved PIN if server rejected the PIN; preserve header fallback cleanly
        if (autoUnlock?.error && /incorrect|locked|not found/i.test(autoUnlock.error)) {
          this.setSavedCouplePin(cleanSlug, '');
          this.state.unlockedCoupleSlugs = this.state.unlockedCoupleSlugs.filter((s) => s !== cleanSlug);
        }
      }

      const header = await fetchPublicCoupleHeader(cleanSlug);
      this.state.couplePortalLoading = false;
      if (!header) {
        if (!this.userId) {
          this.state.couplePortals = [];
        }
        this.state.couplePortalNotFoundSlug = cleanSlug;
        this.notify();
        return;
      }
      this.state.couplePortalNotFoundSlug = '';
      if (!this.userId) {
        this.state.couplePortals = [
          {
            ...header,
            pin: '',
            proposedTracks: [],
            wishlistTrackIds: [],
            customLinks: []
          }
        ];
        this.notify();
        return;
      }
      const existing = this.state.couplePortals.find((p) => p.slug === cleanSlug);
      if (existing) {
        this.state.couplePortals = this.state.couplePortals.map((p) =>
          p.slug === cleanSlug ? { ...p, ...header } : p
        );
      } else {
        this.state.couplePortals = [
          {
            ...header,
            pin: '',
            proposedTracks: [],
            wishlistTrackIds: [],
            customLinks: []
          },
          ...this.state.couplePortals
        ];
      }
      this.notify();
    } catch {
      this.state.couplePortalLoading = false;
      this.state.couplePortalNotFoundSlug = cleanSlug;
      this.notify();
    }
  }

  async refreshActiveCouplePortal({ force = false } = {}) {
    if (this.state.currentRoute !== 'couple-view') return false;
    const slug = String(this.state.activeCoupleSlug || '').trim();
    if (!slug || !this.state.unlockedCoupleSlugs.includes(slug)) return false;
    const now = Date.now();
    if (!force && now - this._lastCoupleRefreshAt < 2000) return false;
    if (this._refreshingCouplePromise) return this._refreshingCouplePromise;

    this._lastCoupleRefreshAt = now;
    this._refreshingCouplePromise = (async () => {
      try {
        const portalObj = this.state.couplePortals.find((p) => p.slug === slug);
        const pin =
          this.getSavedCouplePin(slug) ||
          (portalObj?.pin && portalObj.pin !== '****' ? String(portalObj.pin).trim() : '');
        if (pin) {
          const res = await this.unlockCouplePortal(slug, pin, { silentRefresh: true });
          if (res?.ok) return true;
        }
        const cfg = await fetchGlobalConfig({ isAuthenticated: Boolean(this.userId) });
        if (cfg) {
          this.globalTaxonomies = cfg.taxonomies;
          this.globalFilterSections = cfg.filterSections;
          this.state.taxonomies = cfg.taxonomies;
          this.state.filterSections = cfg.filterSections;
        }
        if (this.userId) {
          const [tracksRes, portalsRes] = await Promise.all([
            this.isCurator()
              ? supabase.from('tracks').select('*').order('created_at', { ascending: false })
              : Promise.resolve({ data: null }),
            this.workspaceId ? supabase.rpc('get_workspace_couple_portals') : Promise.resolve({ data: [] })
          ]);
          if (this.isCurator() && Array.isArray(tracksRes?.data)) {
            this.state.tracks = tracksRes.data.map(dbToTrack);
          }
          if (Array.isArray(portalsRes?.data)) {
            const { dbToPortal } = await import('./supabaseSync.js');
            this.state.couplePortals = portalsRes.data.map((p) => dbToPortal(p, this.state.clients));
          }
          this.notify();
          return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        this._refreshingCouplePromise = null;
      }
    })();
    return this._refreshingCouplePromise;
  }

  async loadFullCuratorCatalogInBackground(expectedUserId) {
    if (!isSupabaseConfigured || !expectedUserId) return;
    try {
      const { data, error } = await supabase
        .from('tracks')
        .select('*')
        .order('created_at', { ascending: false });
      if (error || !Array.isArray(data)) return;
      if (this.userId !== expectedUserId || !this.isCurator()) return;
      this.state.tracks = data.map(dbToTrack);
      this.notify({ backgroundSync: true });
    } catch {
      // Non-fatal background hydration
    }
  }

  async hydrateFromSupabase(session, { isFreshLogin = false } = {}) {
    if (this._hydratingPromise) {
      return this._hydratingPromise;
    }
    this._hydratingPromise = (async () => {
      let hydrationAborted = false;
      try {
        const token = this.pendingInviteToken;
        const earlyFocus = this.getDiscoveryFocus();

        // Wave 1: fire session check, DB config, prebuilt playlists, recent songs, and user bundle in parallel
        const sessionCheckPromise = session?.user?.id
          ? this.sessionController.handleSessionEstablished(session.user.id, { isFreshLogin })
          : Promise.resolve({ status: 'noop' });

        const configPromise = fetchGlobalConfig({ isAuthenticated: true }).catch(() => null);
        configPromise.then((cfg) => {
          if (hydrationAborted || !cfg) return;
          saveDbConfigCache(cfg);
          this.globalSiteConfig = cfg.siteConfig;
          this.globalTaxonomies = cfg.taxonomies;
          this.globalFilterSections = cfg.filterSections;
          this.state.siteConfig = cfg.siteConfig;
          this.state.taxonomies = cfg.taxonomies;
          this.state.filterSections = cfg.filterSections;
          this.state.configLoaded = true;
          this.notify({ backgroundSync: true });
        });

        const earlyPrebuiltPromise = getPrebuiltPlaylistsForUserRpc().catch(() => ({ ok: false, playlists: [] }));
        earlyPrebuiltPromise.then((res) => {
          if (hydrationAborted || this.state.bundleLoaded) return;
          if (res?.ok && Array.isArray(res.playlists)) {
            this.state.prebuiltPlaylists = res.playlists.map((r, i) => dbToPrebuilt(r, i));
          }
          this.state.prebuiltLoaded = true;
          this.notify({ backgroundSync: true });
        });

        const earlyRecentPromise = searchCatalogTracksRpc({
          contentType: 'music',
          focus: earlyFocus,
          limit: 10,
          offset: 0,
          sort: 'recent'
        }).catch(() => ({ ok: false, tracks: [], total: 0 }));
        earlyRecentPromise.then((res) => {
          if (hydrationAborted || this.state.bundleLoaded) return;
          if (res?.ok && Array.isArray(res.tracks)) {
            const mapped = res.tracks.map(dbToTrack);
            this.state.homeRecentTracks = mapped;
            this.state.homeRecentTotal = typeof res.total === 'number' ? res.total : mapped.length;
            this.state.homeRecentFocus = earlyFocus;
            if (!this.state.tracks.length) {
              this.state.tracks = mapped;
            }
          }
          this.state.recentTracksLoaded = true;
          this.state.homeRecentLoading = false;
          this.notify({ backgroundSync: true });
        });

        const bundlePromise = fetchUserBundle(session, token, {
          configPromise,
          prebuiltPromise: earlyPrebuiltPromise,
          recentPromise: earlyRecentPromise,
          cachedFocus: earlyFocus,
          deferFullCuratorTracks: true
        });

        const [sessionCheck, bundle] = await Promise.all([sessionCheckPromise, bundlePromise]);
        if (sessionCheck?.kicked) {
          hydrationAborted = true;
          return false;
        }
        if (!bundle || bundle.error || !bundle.profile) {
          this.state.configLoaded = true;
          this.state.prebuiltLoaded = true;
          this.state.recentTracksLoaded = true;
          this.state.bundleLoaded = true;
          this.state.homeRecentLoading = false;
          this.notify();
          this.toast(`Sign-in issue: ${bundle?.error || 'Could not load your user profile.'}`);
          return false;
        }
        if (token) {
          this.setPendingInviteToken('');
          if (typeof window !== 'undefined' && window.location.search.includes('invite=')) {
            const cleanUrl = `${window.location.origin}${window.location.pathname}${window.location.hash || ''}`;
            window.history.replaceState({}, '', cleanUrl);
          }
          if (bundle.inviteResult?.error) {
            this.toast(bundle.inviteResult.error);
          } else if (bundle.inviteResult?.ok) {
            this.toast('Invite accepted! Added to your team workspace.');
          }
        }
        if (typeof document !== 'undefined' && document.getElementById('signin-form')) {
          document.getElementById('modal-close-x')?.click();
        }
        this.session = session;
        this.userId = session.user.id;
        this.workspaceId = bundle.workspace?.id || null;

        const isStaffProfile =
          bundle.profile.role === 'wedhub_admin' || bundle.profile.role === 'wedhub_team';
        const effectiveNeedsOnboarding = isStaffProfile ? false : Boolean(bundle.needsOnboarding);
        const targetRoute =
          this.state.currentRoute === 'couple-view'
            ? 'couple-view'
            : effectiveNeedsOnboarding
            ? 'onboarding'
            : this.state.currentRoute === 'landing' || this.state.currentRoute === 'onboarding'
            ? 'home'
            : this.state.currentRoute;

        if (bundle.config) {
          saveDbConfigCache(bundle.config);
        }
        if (bundle.config?.siteConfig) {
          this.globalSiteConfig = bundle.config.siteConfig;
        }
        if (bundle.config?.taxonomies) {
          this.globalTaxonomies = bundle.config.taxonomies;
        }
        if (bundle.config?.filterSections) {
          this.globalFilterSections = bundle.config.filterSections;
        }
        const nextTax = bundle.config?.taxonomies || this.state.taxonomies;
        const pendingFocus = getPendingDiscoveryFocus(session.user.id);
        const resolvedFocus = pendingFocus || (isValidDiscoveryFocus(bundle.profile.weddingFocus) ? bundle.profile.weddingFocus : 'both');
        const hydratedProfile = { ...bundle.profile, weddingFocus: resolvedFocus };
        saveDiscoveryFocusLocal(resolvedFocus, session.user.id);
        this.state = {
          ...this.state,
          isAuthenticated: true,
          needsOnboarding: effectiveNeedsOnboarding,
          pendingStudioInvite: bundle.pendingStudioInvite || null,
          currentRoute: targetRoute,
          configLoaded: true,
          prebuiltLoaded: true,
          recentTracksLoaded: true,
          bundleLoaded: true,
          homeRecentLoading: false,
          homeRecentTracks: Array.isArray(bundle.homeRecentTracks) ? bundle.homeRecentTracks : [],
          homeRecentTotal: typeof bundle.homeRecentTotal === 'number' ? bundle.homeRecentTotal : 0,
          homeRecentFocus: bundle.homeRecentFocus || '',
          user: hydratedProfile,
          siteConfig: bundle.config?.siteConfig || this.state.siteConfig,
          taxonomies: nextTax,
          filterSections:
            bundle.config?.filterSections ||
            normalizeFilterSections(this.state.filterSections || [], nextTax),
          tracks: bundle.tracks,
          prebuiltPlaylists: bundle.prebuiltPlaylists,
          playlists: bundle.playlists,
          likedTrackIds: bundle.likedTrackIds,
          clients: bundle.clients,
          team: bundle.team,
          curatorTeam: isStaffProfile ? bundle.curatorTeam : [],
          usageHistory: bundle.usageHistory,
          couplePortals: bundle.couplePortals,
          nowPlayingPaused: this._hasStartedPlayback
            ? this.state.nowPlayingPaused
            : Boolean(this.state.nowPlayingTrackId)
        };

        this.setupRealtimeSubscriptions();
        this.startSessionHeartbeat();

        if (isStaffProfile) {
          if (bundle.needsFullCuratorTracks) {
            this.loadFullCuratorCatalogInBackground(session.user.id);
          }
          this.fetchDiscoveryQueue().catch(() => {});
          this.fetchSongRequests().catch(() => {});
        }

        if (this.isWedHubAdmin() && !bundle.config) {
          this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
        }

        this.notify({ playerChanged: true });
        if (!effectiveNeedsOnboarding && this.state.currentRoute !== 'couple-view') {
          this.toast(`Welcome back, ${this.state.user.name}!`);
        }
        return true;
      } catch (err) {
        hydrationAborted = true;
        console.warn('[WedHub hydrate]', err);
        this.state.configLoaded = true;
        this.state.prebuiltLoaded = true;
        this.state.recentTracksLoaded = true;
        this.state.bundleLoaded = true;
        this.state.homeRecentLoading = false;
        this.notify();
        this.toast(`Sign-in error: ${err?.message || 'Failed to load workspace.'}`);
        return false;
      } finally {
        this._hydratingPromise = null;
      }
    })();
    return this._hydratingPromise;
  }

  load() {
    const cachedDbConfig = loadDbConfigCache();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        const base = defaultState();
        if (cachedDbConfig) {
          return {
            ...base,
            siteConfig: cachedDbConfig.siteConfig,
            taxonomies: cachedDbConfig.taxonomies,
            filterSections: cachedDbConfig.filterSections,
            configLoaded: true
          };
        }
        return base;
      }
      const parsed = JSON.parse(raw);
      const restoredRoute = parsed.currentRoute === 'couple-view' ? 'landing' : parsed.currentRoute;
      const mergedTax = cachedDbConfig?.taxonomies
        ? cachedDbConfig.taxonomies
        : { ...DEFAULT_TAXONOMIES, ...(parsed.taxonomies || {}) };
      const isStalePreview = String(parsed.nowPlayingTrackId || '').startsWith('__preview_');
      return {
        ...defaultState(),
        ...parsed,
        currentRoute: restoredRoute || 'landing',
        activeCoupleSlug: parsed.currentRoute === 'couple-view' ? '' : parsed.activeCoupleSlug || '',
        couplePortals: [],
        unlockedCoupleSlugs: [],
        couplePortalLoading: false,
        couplePortalNotFoundSlug: '',
        sessionExpiredError: '',
        curatorConsoleLoading: false,
        curatorConsoleError: '',
        configLoaded: Boolean(cachedDbConfig) || !isSupabaseConfigured,
        prebuiltLoaded: !isSupabaseConfigured,
        recentTracksLoaded: !isSupabaseConfigured,
        bundleLoaded: !isSupabaseConfigured,
        homeRecentLoading: false,
        homeRecentTracks: [],
        homeRecentTotal: 0,
        homeRecentFocus: '',
        showAllEvents: false,
        showAllPrebuilt: false,
        songRequests: [],
        tracks: [],
        siteConfig: cachedDbConfig?.siteConfig
          ? cachedDbConfig.siteConfig
          : (() => {
              const merged = { ...DEFAULT_SITE_CONFIG, ...(parsed.siteConfig || {}) };
              if (merged.tagline === 'helping wedding filmmakers tell stories better') {
                merged.tagline = DEFAULT_SITE_CONFIG.tagline;
              }
              return merged;
            })(),
        taxonomies: mergedTax,
        filterSections: cachedDbConfig?.filterSections
          ? cachedDbConfig.filterSections
          : normalizeFilterSections(parsed.filterSections || [], mergedTax),
        filters: { ...emptyFilters(), ...(parsed.filters || {}) },
        nowPlayingTrackId: isStalePreview ? null : parsed.nowPlayingTrackId || null,
        nowPlayingPreviewTrack: null,
        nowPlayingPaused: isStalePreview ? true : Boolean(parsed.nowPlayingTrackId)
      };
    } catch {
      const base = defaultState();
      if (cachedDbConfig) {
        return {
          ...base,
          siteConfig: cachedDbConfig.siteConfig,
          taxonomies: cachedDbConfig.taxonomies,
          filterSections: cachedDbConfig.filterSections,
          configLoaded: true
        };
      }
      return base;
    }
  }

  save() {
    try {
      const isPreviewActive =
        Boolean(this.state.nowPlayingPreviewTrack) ||
        String(this.state.nowPlayingTrackId || '').startsWith('__preview_');
      const stateToPersist = {
        ...this.state,
        couplePortals: [],
        unlockedCoupleSlugs: [],
        couplePortalLoading: false,
        couplePortalNotFoundSlug: '',
        sessionExpiredError: '',
        curatorConsoleLoading: false,
        curatorConsoleError: '',
        configLoaded: false,
        prebuiltLoaded: false,
        recentTracksLoaded: false,
        bundleLoaded: false,
        homeRecentLoading: false,
        homeRecentTracks: [],
        homeRecentTotal: 0,
        homeRecentFocus: '',
        showAllEvents: false,
        showAllPrebuilt: false,
        songRequests: [],
        nowPlayingPreviewTrack: null,
        ...(isPreviewActive
          ? {
              nowPlayingTrackId: null,
              nowPlayingPlatform: 'auto',
              nowPlayingQueuePlaylistId: null,
              nowPlayingPaused: true
            }
          : {}),
        tracks: []
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(stateToPersist));
    } catch {
      // Ignore storage quota errors
    }
  }

  setHomeRecentLoading(isLoading) {
    this.state.homeRecentLoading = Boolean(isLoading);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(meta = {}) {
    this.save();
    this.listeners.forEach((fn) => fn(this.state, meta));
  }

  toast(message) {
    const root = document.getElementById('toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast-item';
    el.textContent = message;
    root.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  getAllPlans() {
    return buildPlans(this.state.siteConfig.freeLimits);
  }

  getEffectivePlanId() {
    const u = this.state.user || {};
    const rawPlan = u.plan || 'individual_free';
    if (this.isCurator()) return rawPlan;
    if (
      ['individual_paid', 'studio_paid', 'studio_trial'].includes(rawPlan) &&
      u.planExpiresAt &&
      new Date(u.planExpiresAt).getTime() <= Date.now()
    ) {
      return 'individual_free';
    }
    return rawPlan;
  }

  getPlan() {
    const plans = this.getAllPlans();
    return plans[this.getEffectivePlanId()] || plans.individual_free;
  }

  getLimits() {
    return this.getPlan().limits;
  }

  isFreePlan() {
    return this.getEffectivePlanId() === 'individual_free';
  }

  getPlaylistEntitlements() {
    const limits = this.getLimits();
    return computePlaylistEntitlements(this.state.playlists || [], {
      plan: this.getEffectivePlanId(),
      maxPersonalPlaylists: limits.maxPlaylists,
      isCurator: this.isCurator()
    });
  }

  getCouplePortalGraceState() {
    const u = this.state.user || {};
    return computeCouplePortalGraceState({
      plan: this.getEffectivePlanId(),
      planExpiresAt: u.planExpiresAt,
      lastPlanName: u.lastPlanName,
      lastPlanEndedAt: u.lastPlanEndedAt,
      gracePeriodEndsAt: u.gracePeriodEndsAt,
      hasExistingPortals: (this.state.couplePortals || []).length > 0,
      isCurator: this.isCurator()
    });
  }

  async dismissBetaEndedModal() {
    const nowIso = new Date().toISOString();
    this.state.user = {
      ...this.state.user,
      betaEndedModalDismissedAt: this.state.user?.betaEndedModalDismissedAt || nowIso
    };
    this.notify({ backgroundSync: true });
    if (!this.userId) return { ok: true };
    return dismissBetaEndedModalRpc();
  }

  async fetchMyPlanHistory() {
    if (!this.userId) return { ok: false, error: 'Not signed in.', events: [] };
    return getMyPlanHistoryRpc();
  }

  async fetchAdminCustomerHistories() {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    return adminListCustomerHistoriesRpc();
  }

  async adminRecordManualPlanEvent(payload) {
    if (!this.isWedHubAdmin()) return { ok: false, error: 'WedHub Admin only.' };
    return adminRecordManualPlanEventRpc(payload);
  }

  getEffectiveRole() {
    const u = this.state.user || {};
    if (u.role === 'wedhub_admin' || u.role === 'wedhub_team') {
      return u.role;
    }
    const planId = this.getEffectivePlanId();
    if (
      u.workspaceKind === 'individual' ||
      planId === 'individual_free' ||
      planId === 'individual_paid'
    ) {
      return 'individual_editor';
    }
    return u.role || 'individual_editor';
  }

  getRoleLabel() {
    const roleId = this.getEffectiveRole();
    const found = ROLES.find((r) => r.id === roleId);
    return found ? found.label : 'Editor';
  }

  isCurator() {
    return Boolean(
      this.state.isAuthenticated &&
      (this.state.user?.role === 'wedhub_admin' || this.state.user?.role === 'wedhub_team')
    );
  }

  isWedHubAdmin() {
    return Boolean(this.state.isAuthenticated && this.state.user?.role === 'wedhub_admin');
  }

  navigate(route, opts = {}) {
    if (route === 'admin' && !this.isCurator()) {
      this.toast('Curator Admin is restricted to WedHub Admin & WedHub Team.');
      return;
    }
    if (route === 'site-settings' && !this.isWedHubAdmin()) {
      this.toast('Site Settings is restricted to WedHub Admin.');
      return;
    }
    this.state.currentRoute = route;
    if (opts.playlistTab) this.state.playlistTab = opts.playlistTab;
    if (opts.selectedPlaylistId !== undefined) this.state.selectedPlaylistId = opts.selectedPlaylistId;
    if (opts.coupleSlug !== undefined) this.state.activeCoupleSlug = opts.coupleSlug;
    if (opts.adminTab) this.state.adminTab = opts.adminTab;
    if (
      route !== 'couple-view' &&
      typeof window !== 'undefined' &&
      (window.location.pathname !== '/' ||
        window.location.search.includes('couple=') ||
        window.location.hash.startsWith('#couple/'))
    ) {
      window.history.replaceState({}, '', '/');
    }
    this.notify();
    if (route === 'admin') {
      this.refreshCuratorConsoleData({ silent: true, tab: this.state.adminTab });
    }
  }

  setAdminTab(tab) {
    this.state.adminTab = tab;
    this.state.curatorConsoleError = '';
    this._curatorSyncGeneration += 1;
    this.notify();
    this.refreshCuratorConsoleData({ silent: true, tab });
  }

  async refreshCuratorConsoleData({ silent = true, tab = this.state.adminTab } = {}) {
    if (!isSupabaseConfigured || !this.userId || !this.isCurator()) return { ok: true };
    const gen = ++this._curatorSyncGeneration;
    this.state.curatorConsoleError = '';
    if (!silent) {
      this.state.curatorConsoleLoading = true;
      this.notify({ backgroundSync: this.state.currentRoute === 'admin' });
    }
    try {
      const sessionCheck = await ensureFreshSession();
      if (gen !== this._curatorSyncGeneration) return { cancelled: true };
      if (!sessionCheck.ok) {
        this.state.sessionExpiredError = 'Session expired — please sign in again.';
        return { error: this.state.sessionExpiredError, authExpired: true };
      }
      this.session = sessionCheck.session;

      const runQueries = async () =>
        Promise.all([
          fetchGlobalConfig(),
          supabase.from('tracks').select('*').order('created_at', { ascending: false }),
          supabase.from('prebuilt_playlists').select('*').order('created_at', { ascending: false }),
          supabase.from('curator_team').select('*').order('created_at', { ascending: true }),
          supabase
            .from('discovery_queue')
            .select('*')
            .eq('status', 'pending')
            .order('batch_date', { ascending: false })
            .order('created_at', { ascending: false }),
          supabase
            .from('song_requests')
            .select('id, user_id, workspace_id, title, artist, reference_url, notes, search_query, status, created_at')
            .order('created_at', { ascending: false })
        ]);

      let [cfg, tracksRes, preRes, teamRes, discoveryRes, songRequestsRes] = await runQueries();
      if (gen !== this._curatorSyncGeneration) return { cancelled: true };

      const anyAuthErr = [tracksRes?.error, preRes?.error, teamRes?.error, discoveryRes?.error, songRequestsRes?.error].find(isAuthExpiredError);
      if (anyAuthErr) {
        const retried = await ensureFreshSession({ forceRefresh: true });
        if (gen !== this._curatorSyncGeneration) return { cancelled: true };
        if (!retried.ok) {
          this.state.sessionExpiredError = 'Session expired — please sign in again.';
          return { error: this.state.sessionExpiredError, authExpired: true };
        }
        this.session = retried.session;
        [cfg, tracksRes, preRes, teamRes, discoveryRes, songRequestsRes] = await runQueries();
        if (gen !== this._curatorSyncGeneration) return { cancelled: true };
      }

      const hardErr = [tracksRes?.error, preRes?.error, teamRes?.error].find(Boolean);
      if (hardErr) {
        if (isAuthExpiredError(hardErr)) {
          this.state.sessionExpiredError = 'Session expired — please sign in again.';
          return { error: this.state.sessionExpiredError, authExpired: true };
        }
        if (!silent) {
          this.state.curatorConsoleError = hardErr.message || 'Could not refresh Curator Console data.';
        }
        return { error: hardErr.message || 'Refresh failed.' };
      }

      if (cfg) {
        this.globalSiteConfig = cfg.siteConfig;
        this.globalTaxonomies = cfg.taxonomies;
        this.globalFilterSections = cfg.filterSections;
        this.state.siteConfig = cfg.siteConfig;
        this.state.taxonomies = cfg.taxonomies;
        this.state.filterSections = cfg.filterSections;
      }
      if (Array.isArray(tracksRes?.data)) {
        this.state.tracks = tracksRes.data.map(dbToTrack);
      }
      if (Array.isArray(preRes?.data)) {
        this.state.prebuiltPlaylists = preRes.data.map((r, i) => dbToPrebuilt(r, i));
      }
      if (Array.isArray(teamRes?.data)) {
        this.state.curatorTeam = teamRes.data.map((m) => ({
          id: m.id,
          name: m.name,
          email: m.email,
          role: m.role,
          status: m.status || 'Active'
        }));
      }
      if (!discoveryRes?.error && Array.isArray(discoveryRes?.data)) {
        this.state.discoveryQueue = discoveryRes.data;
      }
      if (!songRequestsRes?.error && Array.isArray(songRequestsRes?.data)) {
        this.state.songRequests = songRequestsRes.data;
      }
      this.state.sessionExpiredError = '';
      this.state.curatorConsoleError = '';
      return { ok: true, tab };
    } catch (err) {
      if (gen !== this._curatorSyncGeneration) return { cancelled: true };
      if (isAuthExpiredError(err)) {
        this.state.sessionExpiredError = 'Session expired — please sign in again.';
        return { error: this.state.sessionExpiredError, authExpired: true };
      }
      if (!silent) {
        this.state.curatorConsoleError = err?.message || 'Network timeout while refreshing Curator Console.';
      }
      return { error: err?.message || 'Refresh failed.' };
    } finally {
      if (gen === this._curatorSyncGeneration) {
        this.state.curatorConsoleLoading = false;
        this.notify({ backgroundSync: this.state.currentRoute === 'admin' });
      }
    }
  }

  toggleSidebar() {
    this.state.sidebarCollapsed = !this.state.sidebarCollapsed;
    this.notify();
  }

  toggleExploreFilters() {
    this.state.exploreFiltersOpen = !this.state.exploreFiltersOpen;
    this.notify();
  }

  toggleHomeSection(key) {
    this.state[key] = !this.state[key];
    this.notify();
  }

  openNowPlaying(trackId, platform = 'auto', opts = {}) {
    this._hasStartedPlayback = true;
    if (!String(trackId || '').startsWith('__preview_')) {
      this.state.nowPlayingPreviewTrack = null;
    }
    this.state.nowPlayingTrackId = trackId;
    this.state.nowPlayingPlatform = platform;
    this.state.nowPlayingQueuePlaylistId = opts.handcraftedPlaylistId || null;
    this.state.nowPlayingPaused = false;
    this.notify({ playerChanged: true });
  }

  togglePlayPauseTrack(trackId, opts = {}) {
    this._hasStartedPlayback = true;
    if (!String(trackId || '').startsWith('__preview_')) {
      this.state.nowPlayingPreviewTrack = null;
    }
    if (this.state.nowPlayingTrackId !== trackId) {
      this.openNowPlaying(trackId, 'auto', opts);
      return;
    }
    if (opts.handcraftedPlaylistId !== undefined) {
      this.state.nowPlayingQueuePlaylistId = opts.handcraftedPlaylistId || null;
    }
    this.state.nowPlayingPaused = !this.state.nowPlayingPaused;
    this.notify({ playStateToggled: true });
  }

  togglePreviewTrack(draftTrack) {
    if (!draftTrack || !draftTrack.id) return;
    this._hasStartedPlayback = true;
    const prev = this.state.nowPlayingPreviewTrack;
    const isSameTrack = this.state.nowPlayingTrackId === draftTrack.id && prev;
    const sameMediaUrls =
      Boolean(isSameTrack) &&
      (prev.url || '') === (draftTrack.url || '') &&
      (prev.spotifyUrl || '') === (draftTrack.spotifyUrl || '') &&
      (prev.soundcloudUrl || '') === (draftTrack.soundcloudUrl || '') &&
      (prev.youtubeUrl || '') === (draftTrack.youtubeUrl || '');

    this.state.nowPlayingPreviewTrack = { ...draftTrack, isPreview: true };

    if (isSameTrack && sameMediaUrls) {
      this.state.nowPlayingPaused = !this.state.nowPlayingPaused;
      this.notify({ playStateToggled: true });
      return;
    }

    this.state.nowPlayingTrackId = draftTrack.id;
    this.state.nowPlayingPlatform = 'auto';
    this.state.nowPlayingQueuePlaylistId = null;
    this.state.nowPlayingPaused = false;
    this.notify({ playerChanged: true });
  }

  setNowPlayingPaused(paused, { fromEmbed = false } = {}) {
    const nextPaused = Boolean(paused);
    if (!this.state.nowPlayingTrackId || this.state.nowPlayingPaused === nextPaused) return;
    this.state.nowPlayingPaused = nextPaused;
    this.notify({ playStateToggled: true, fromEmbed });
  }

  closeNowPlaying() {
    this.state.nowPlayingTrackId = null;
    this.state.nowPlayingPreviewTrack = null;
    this.state.nowPlayingQueuePlaylistId = null;
    this.state.nowPlayingPaused = false;
    this.notify({ playerChanged: true });
  }

  setSearchQuery(q) {
    this.state.searchQuery = q;
    this.notify();
  }

  setCoupleSearchQuery(q) {
    this.state.coupleSearchQuery = q;
    this.notify();
  }

  getDiscoveryFocus() {
    const raw = this.state?.user?.weddingFocus;
    return isValidDiscoveryFocus(raw) ? raw : 'both';
  }

  async setDiscoveryFocus(focus) {
    const cleanFocus = isValidDiscoveryFocus(focus) ? focus : 'both';
    const currentFocus = this.getDiscoveryFocus();
    if (currentFocus === cleanFocus) return;
    saveDiscoveryFocusLocal(cleanFocus, this.userId);
    this.state.user = { ...this.state.user, weddingFocus: cleanFocus };
    if (this.state.filters?.event) {
      const targetEvLower = String(this.state.filters.event).toLowerCase();
      const matchingEv = (this.state.taxonomies?.events || []).some((e) => {
        if (String(e.id || '').toLowerCase() !== targetEvLower) return false;
        if (cleanFocus === 'both') return true;
        const st = e.catalogStyle || 'both';
        return st === cleanFocus || st === 'both';
      });
      if (!matchingEv) {
        this.state.filters = { ...this.state.filters, event: '' };
      }
    }
    this.notify();
    if (this.userId) {
      try {
        await supabase
          .from('profiles')
          .update({ wedding_focus: cleanFocus, updated_at: new Date().toISOString() })
          .eq('id', this.userId);
        const canUpdateWs =
          this.state.user.role === 'studio_admin' ||
          this.state.user.role === 'individual_editor' ||
          this.isWedHubAdmin();
        if (this.workspaceId && canUpdateWs) {
          await supabase
            .from('workspaces')
            .update({ wedding_focus: cleanFocus })
            .eq('id', this.workspaceId);
        }
      } catch (err) {
        console.warn('[WedHub setDiscoveryFocus]', err);
      }
    }
  }

  getFilterSections(contentType = 'music', { visibleOnly = false } = {}) {
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    return sections.filter((s) => s.contentType === cleanType && (!visibleOnly || s.isVisible));
  }

  getVisibleFilterKeySet(contentType = 'music') {
    return new Set(this.getFilterSections(contentType, { visibleOnly: true }).map((s) => s.key));
  }

  countActiveFilters(filters = this.state.filters, contentType = this.state.exploreContentType) {
    const visibleKeys = this.getVisibleFilterKeySet(contentType);
    return Object.entries(filters || {}).filter(
      ([k, val]) =>
        (Array.isArray(val) ? val.length > 0 : Boolean(val)) &&
        (k === 'likedOnly' || visibleKeys.has(k))
    ).length;
  }

  setFilter(key, value) {
    const limits = this.getLimits();
    const cleanVal = key === 'language' ? normalizeLanguages(value) : value;
    const hasSelection = Array.isArray(cleanVal) ? cleanVal.length > 0 : Boolean(cleanVal);
    if (hasSelection && !limits.filtersAccess && !this.isCurator()) {
      this.toast('Explore filters require Solo (Pro) or Studio Pro. Upgrade to filter songs!');
      return false;
    }
    const next = { ...this.state.filters, [key]: cleanVal };
    if (limits.maxFilters !== Infinity && this.countActiveFilters(next) > limits.maxFilters) {
      this.toast('Upgrade to Solo (Pro) or Studio Pro to combine filters.');
      return false;
    }
    this.state.filters = next;
    this.notify();
    return true;
  }

  clearFilters() {
    this.state.filters = emptyFilters();
    this.notify();
  }

  setExploreContentType(mode) {
    const next = mode === 'sfx' ? 'sfx' : 'music';
    if (this.state.exploreContentType === next) return;
    this.state.exploreContentType = next;
    this.state.filters = emptyFilters();
    this.notify();
  }

  beginSignIn({ email, name, skipOnboarding = false, role, plan }) {
    this.state.isAuthenticated = true;
    this.state.needsOnboarding = !skipOnboarding;
    this.state.user = {
      ...this.state.user,
      email: email || this.state.user.email,
      name: name || this.state.user.name || 'User',
      role: role || 'individual_editor',
      plan: plan || 'individual_free'
    };
    this.state.currentRoute = skipOnboarding ? 'home' : 'onboarding';
    this.notify({ playerChanged: true });
    if (skipOnboarding) {
      this.toast(`Welcome back, ${this.state.user.name}!`);
    }
  }

  async completeOnboarding({ name, phone, agency, role, plan, avatar, weddingFocus, termsAccepted }) {
    if (!termsAccepted) {
      this.toast('You must agree to the Terms & Beta Agreement and Privacy Policy.');
      return { error: 'Terms acceptance required.' };
    }
    const pendingInvite = this.state.pendingStudioInvite;
    const isInvited = Boolean(pendingInvite?.token || this.state.user.isInvited);
    if (this.isCurator() && !pendingInvite?.token) {
      this.state.needsOnboarding = false;
      this.state.currentRoute = 'home';
      this.notify();
      return { ok: true };
    }
    const cleanFocus = isValidDiscoveryFocus(weddingFocus) ? weddingFocus : 'both';
    saveDiscoveryFocusLocal(cleanFocus, this.userId);
    const allowedPlan = isInvited
      ? this.state.user.plan
      : plan === 'studio_trial'
      ? 'studio_trial'
      : 'individual_free';
    const allowedRole = isInvited
      ? this.state.user.role
      : role === 'studio_admin' || role === 'studio_editor'
      ? role
      : 'individual_editor';
    const cleanAgency = isInvited
      ? pendingInvite?.studioName || this.state.user.agency || agency || 'Wedding Studio'
      : agency || (allowedRole === 'individual_editor' ? 'Freelance Filmmaker' : 'Wedding Studio');
    const cleanBilling = isInvited
      ? this.state.user.billing
      : {
          ...this.state.user.billing,
          status: allowedPlan === 'studio_trial' ? 'Trial Active (14 days left)' : 'Free Plan'
        };
    const requestedAvatar = avatar || this.state.user.avatar;
    const nextAvatar =
      requestedAvatar?.type === 'character' && requestedAvatar?.value
        ? requestedAvatar
        : { type: 'character', value: 'char-director' };

    if (this.userId) {
      const rpcRes = await completeOnboardingRpc({
        p_name: name || this.state.user.name,
        p_phone: phone || this.state.user.phone || '',
        p_agency: cleanAgency,
        p_workspace_type: allowedPlan === 'studio_trial' ? 'studio' : 'individual',
        p_studio_role: allowedRole === 'studio_editor' ? 'studio_editor' : 'studio_admin',
        p_avatar: nextAvatar,
        p_wedding_focus: cleanFocus,
        p_terms_accepted: true
      });
      if (rpcRes?.error) {
        this.toast(rpcRes.error);
        return { error: rpcRes.error };
      }

      if (pendingInvite?.token) {
        const invRes = await acceptInviteTokenRpc(pendingInvite.token);
        this.state.pendingStudioInvite = null;
        this.setPendingInviteToken('');
        if (invRes?.error) {
          this.toast(invRes.error);
          return { error: invRes.error };
        }
        if (this.session) {
          await this.hydrateFromSupabase(this.session);
          this.state.needsOnboarding = false;
          this.state.currentRoute = 'home';
          this.notify();
          return { ok: true };
        }
      }
    }

    this.state.needsOnboarding = false;
    this.state.user = {
      ...this.state.user,
      name: name || this.state.user.name,
      phone: phone || this.state.user.phone,
      agency: cleanAgency,
      role: allowedRole,
      plan: allowedPlan,
      weddingFocus: cleanFocus,
      termsAcceptedAt: new Date().toISOString(),
      avatar: nextAvatar,
      billing: cleanBilling
    };
    this.state.currentRoute = 'home';
    this.notify();
    this.toast(`Welcome to WedHub, ${this.state.user.name}!`);
    return { ok: true };
  }

  resetToPublicLanding({ refreshConfig = true, sessionNotice = '' } = {}) {
    this.stopSessionHeartbeat();
    const keepCoupleSlug = this.state?.currentRoute === 'couple-view' ? this.state.activeCoupleSlug : '';
    const preservedSiteConfig = this.globalSiteConfig
      ? { ...DEFAULT_SITE_CONFIG, ...this.globalSiteConfig }
      : { ...DEFAULT_SITE_CONFIG, ...(this.state?.siteConfig || {}) };
    const preservedTaxonomies = this.globalTaxonomies
      ? JSON.parse(JSON.stringify(this.globalTaxonomies))
      : JSON.parse(JSON.stringify(this.state?.taxonomies || DEFAULT_TAXONOMIES));
    const preservedFilterSections = this.globalFilterSections
      ? JSON.parse(JSON.stringify(this.globalFilterSections))
      : normalizeFilterSections(this.state?.filterSections || [], preservedTaxonomies);

    this.session = null;
    this.userId = null;
    this.workspaceId = null;
    this._hasStartedPlayback = false;
    this.cleanupRealtimeSubscriptions({ keepPublicPortal: Boolean(keepCoupleSlug) });
    if (keepCoupleSlug) {
      this.ensurePublicCoupleRealtime(keepCoupleSlug);
    }
    this.activeCouplePins = keepCoupleSlug ? this.loadSessionCouplePins() : {};
    this.setPendingInviteToken('');
    localStorage.removeItem(STORAGE_KEY);
    if (!keepCoupleSlug && typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(COUPLE_PIN_SESSION_KEY);
    }
    this.state = {
      ...defaultState(),
      currentRoute: keepCoupleSlug ? 'couple-view' : 'landing',
      activeCoupleSlug: keepCoupleSlug,
      sessionNotice: sessionNotice || '',
      configLoaded: Boolean(this.globalSiteConfig),
      prebuiltLoaded: true,
      recentTracksLoaded: true,
      bundleLoaded: true,
      homeRecentLoading: false,
      homeRecentTracks: [],
      homeRecentTotal: 0,
      homeRecentFocus: '',
      siteConfig: preservedSiteConfig,
      taxonomies: preservedTaxonomies,
      filterSections: preservedFilterSections
    };
    if (typeof window !== 'undefined' && !keepCoupleSlug) {
      if (window.location.pathname !== '/' || window.location.search || window.location.hash) {
        window.history.replaceState({}, '', '/');
      }
    }
    this.notify({ playerChanged: true });

    if (refreshConfig) {
      fetchGlobalConfig({ isAuthenticated: false })
        .then((cfg) => {
          if (this.userId) return;
          if (cfg) {
            this.globalSiteConfig = cfg.siteConfig;
            this.globalTaxonomies = cfg.taxonomies;
            this.globalFilterSections = cfg.filterSections;
            this.state.siteConfig = cfg.siteConfig;
            this.state.taxonomies = cfg.taxonomies;
            this.state.filterSections = cfg.filterSections;
          }
          this.state.configLoaded = true;
          this.notify();
        })
        .catch(() => {
          if (this.userId) return;
          this.state.configLoaded = true;
          this.notify();
        });
    }
  }

  signOut() {
    if (this.userId) {
      this.sessionController.clearForUser(this.userId);
    }
    clearDbConfigCache();
    this.stopSessionHeartbeat();
    supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    this.resetToPublicLanding({ refreshConfig: true, sessionNotice: '' });
  }

  dismissPendingInvite() {
    this.state.pendingStudioInvite = null;
    this.setPendingInviteToken('');
    this.notify();
  }

  async acceptPendingInvite(token) {
    if (!token || !this.userId) return { error: 'Missing invite token or session.' };
    const res = await acceptInviteTokenRpc(token);
    if (res?.error) {
      this.toast(res.error);
      return res;
    }
    this.state.pendingStudioInvite = null;
    this.setPendingInviteToken('');
    if (this.session) {
      await this.hydrateFromSupabase(this.session);
    }
    return res;
  }

  async submitFeedback(comment) {
    const clean = String(comment || '').trim();
    if (!clean) return { error: 'Please enter a comment.' };
    if (!this.userId) return { error: 'Sign in required.' };
    const res = await submitFeedbackRpc({
      userId: this.userId,
      comment: clean,
      pageUrl: `${window.location.pathname}#${this.state.currentRoute || 'home'}`
    });
    if (res?.error) {
      this.toast(res.error);
      return res;
    }
    this.toast('Feedback sent — thank you!');
    return { ok: true };
  }

  async submitSongRequest(input) {
    const checked = validateSongRequestInput(input);
    if (!checked.ok) {
      return { ok: false, error: checked.error };
    }
    if (!this.userId) {
      return { ok: false, error: 'Please sign in to request a song.' };
    }
    if (!isSupabaseConfigured) {
      return { ok: true };
    }
    const res = await submitSongRequestRpc(checked.payload);
    if (!res?.ok) {
      return {
        ok: false,
        rateLimited: Boolean(res?.rateLimited),
        error: res?.error || 'Could not submit song request.'
      };
    }
    if (this.isCurator()) {
      this.fetchSongRequests().catch(() => {});
    }
    return { ok: true, id: res.id || null };
  }

  async fetchBetaCouponStats() {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    return fetchBetaCouponStatsRpc();
  }

  async fetchAdminUsers() {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    return adminListUsersRpc();
  }

  async fetchAdminFeedback() {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    return adminListFeedbackRpc();
  }

  async revokeCouponRedemption(redemptionId) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    return adminRevokeCouponRedemptionRpc(redemptionId);
  }

  async markManualRefundResolved(userId) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    return adminMarkRefundResolvedRpc(userId);
  }

  async saveBetaCoupon(payload) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    const res = await upsertBetaCouponRpc(payload);
    if (res?.error) {
      this.toast(res.error);
      return res;
    }
    this.toast(`Coupon ${res.code} saved.`);
    return res;
  }

  async toggleBetaCoupon(id, active) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    return toggleBetaCouponRpc(id, active);
  }

  async deleteBetaCoupon(id) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    return deleteBetaCouponRpc(id);
  }

  async redeemCoupon(rawCode = '', studioName = '', weddingFocus = '') {
    const clean = String(rawCode || '').trim().toUpperCase();
    if (!clean) return { error: 'Enter a coupon code first.' };
    if (!this.userId) return { error: 'Please sign in first.' };
    const res = await redeemCouponRpc({ code: clean, studioName, weddingFocus });
    if (res?.needsStudioSetup) {
      return res;
    }
    if (res?.error || !res?.ok) {
      return { error: res?.error || 'Invalid or inactive coupon code.' };
    }
    if (this.session) {
      await this.hydrateFromSupabase(this.session);
    }
    return res;
  }

  async deleteMyAccount(confirmPhrase = '') {
    if (!this.userId) return { error: 'Not signed in.' };
    if (String(confirmPhrase || '').trim() !== 'DELETE') {
      return { error: 'Type DELETE to confirm account deletion.' };
    }
    const { data, error } = await supabase.rpc('delete_my_account', {
      p_confirm: 'DELETE'
    });
    if (error || data?.error) {
      const msg = data?.error || error?.message || 'Could not delete account.';
      this.toast(msg);
      return { error: msg };
    }
    this.signOut();
    this.toast('Your WedHub account has been permanently deleted.');
    return { ok: true };
  }

  updateAccount(details) {
    const cleanDetails = { ...details };
    delete cleanDetails.studioLogoUrl;
    if (cleanDetails.avatar && cleanDetails.avatar.type !== 'character') {
      cleanDetails.avatar = { type: 'character', value: 'char-director' };
    }
    const isStudioEditor = this.state.user.role === 'studio_editor';
    const sanitizedDetails = isStudioEditor ? { ...cleanDetails } : cleanDetails;
    if (isStudioEditor) {
      delete sanitizedDetails.agency;
    }
    this.state.user = { ...this.state.user, ...sanitizedDetails };
    if (this.state.currentRoute === 'admin' && !this.isCurator()) {
      this.state.currentRoute = 'home';
    }
    this.notify();
    this.toast('Account details updated.');
    if (this.userId) {
      (async () => {
        const av =
          this.state.user.avatar?.type === 'character'
            ? this.state.user.avatar
            : { type: 'character', value: 'char-director' };
        const profilePatch = {
          name: this.state.user.name,
          phone: this.state.user.phone,
          avatar: av,
          updated_at: new Date().toISOString(),
          ...(isStudioEditor ? {} : { agency: this.state.user.agency })
        };
        const { error: profErr } = await supabase
          .from('profiles')
          .update(profilePatch)
          .eq('id', this.userId);
        if (profErr) {
          this.toast(profErr.message || 'Could not save account details.');
        }
        const canUpdateWs =
          this.state.user.role === 'studio_admin' ||
          this.state.user.role === 'individual_editor' ||
          this.isWedHubAdmin();
        if (this.workspaceId && sanitizedDetails.agency !== undefined && canUpdateWs) {
          await supabase
            .from('workspaces')
            .update({ name: this.state.user.agency })
            .eq('id', this.workspaceId);
        }
      })().catch(() => {});
    }
  }

  toggleLike(trackId) {
    const exists = this.state.likedTrackIds.includes(trackId);
    this.state.likedTrackIds = exists
      ? this.state.likedTrackIds.filter((id) => id !== trackId)
      : [...this.state.likedTrackIds, trackId];
    this.notify({ playerMetaOnly: true });
    if (isUuid(trackId)) {
      if (exists) {
        this.persist((sb) => sb.from('liked_tracks').delete().eq('user_id', this.userId).eq('track_id', trackId));
      } else {
        this.persist((sb) => sb.from('liked_tracks').insert({ user_id: this.userId, track_id: trackId }));
      }
    }
  }

  getTrackUrls(track) {
    if (!track) return [];
    return [
      track.url,
      track.youtubeUrl,
      track.spotifyUrl,
      track.soundcloudUrl,
      ...(track.urls || [])
    ]
      .map((u) => normalizeMediaUrl(u))
      .filter(Boolean);
  }

  getTrackExternalUrl(track) {
    if (!track) return '';
    const candidates = [track.url, track.spotifyUrl, track.soundcloudUrl, track.youtubeUrl, ...(track.urls || [])];
    for (const raw of candidates) {
      const clean = String(raw || '').trim();
      if (/^https?:\/\//i.test(clean)) return clean;
    }
    return '';
  }

  getClientUsageForTrack(trackOrObj, clientId) {
    const track =
      typeof trackOrObj === 'string'
        ? this.state.tracks.find((t) => t.id === trackOrObj)
        : trackOrObj;
    if (track?.contentType === 'sfx') return [];
    const trackId = typeof trackOrObj === 'string' ? trackOrObj : trackOrObj?.id;
    const targetUrls = new Set(this.getTrackUrls(track));
    const targetTitle = (track?.title || '').trim().toLowerCase();

    return this.state.usageHistory.filter((u) => {
      if (clientId && u.clientId !== clientId) return false;
      if (trackId && u.trackId === trackId) return true;
      const uUrls = u.urls || [];
      if (uUrls.some((url) => targetUrls.has(normalizeMediaUrl(url)))) return true;
      if (targetTitle && u.normalizedTitle && u.normalizedTitle === targetTitle) return true;
      return false;
    });
  }

  isRecentRepeat(usedAtStr) {
    const redDays = Number(this.state.siteConfig?.repeatRedDays ?? 30);
    const amberDays = Number(this.state.siteConfig?.repeatAmberDays ?? 90);
    const usedTime = new Date(usedAtStr).getTime();
    const nowTime = Date.now();
    const diffDays = Math.max(0, Math.round((nowTime - usedTime) / (1000 * 60 * 60 * 24)));
    const status = diffDays < redDays ? 'red' : diffDays < amberDays ? 'amber' : 'green';
    return {
      isRecent: diffDays < amberDays,
      status,
      daysAgo: diffDays,
      redDays,
      amberDays
    };
  }

  async fetchServerTrackHistory(trackId, clientId) {
    if (!this.userId || !isUuid(trackId) || !isUuid(clientId)) return null;
    return getTrackHistoryRpc(trackId, clientId);
  }

  logTrackUsage({ trackId, trackObj, clientId, coupleId, event, filmNote }) {
    const track =
      trackObj || this.state.tracks.find((t) => t.id === trackId);
    if (track?.contentType === 'sfx') {
      return null;
    }
    const today = new Date().toISOString().slice(0, 10);
    const entry = {
      id: genUuid(),
      trackId: track?.id || trackId,
      normalizedTitle: (track?.title || '').trim().toLowerCase(),
      urls: this.getTrackUrls(track),
      clientId,
      coupleId,
      event: event || 'General',
      usedBy: this.state.user.name,
      usedAt: today,
      filmNote: filmNote || 'Logged from catalogue'
    };
    this.state.usageHistory = [entry, ...this.state.usageHistory];
    this.notify();
    this.toast('Track usage logged. Links unlocked.');

    if (this.workspaceId && isUuid(clientId)) {
      this.persist(
        (sb) =>
          sb.from('usage_history').insert({
            id: entry.id,
            workspace_id: this.workspaceId,
            owner_id: this.userId,
            track_id: isUuid(entry.trackId) ? entry.trackId : null,
            custom_title: track?.title || '',
            custom_urls: entry.urls,
            normalized_title: entry.normalizedTitle,
            client_id: clientId,
            couple_id: isUuid(coupleId) ? coupleId : null,
            event: entry.event,
            film_note: entry.filmNote,
            logged_by: entry.usedBy || '',
            used_at: today
          }),
        () => {
          this.state.usageHistory = this.state.usageHistory.filter((u) => u.id !== entry.id);
          this.notify();
        }
      );
    }
    return entry;
  }

  updateUsageLog(usageId, patch = {}) {
    const prev = this.state.usageHistory.find((u) => u.id === usageId);
    if (!prev) return;
    const nextEvent = patch.event !== undefined ? patch.event : prev.event;
    const nextNote = patch.filmNote !== undefined ? patch.filmNote : prev.filmNote;
    this.state.usageHistory = this.state.usageHistory.map((u) =>
      u.id === usageId ? { ...u, event: nextEvent, filmNote: nextNote } : u
    );
    this.notify();
    this.toast('Usage log updated.');
    if (isUuid(usageId)) {
      this.persist((sb) =>
        sb.from('usage_history').update({ event: nextEvent, film_note: nextNote }).eq('id', usageId)
      );
    }
  }

  canManageSharedPlaylist(pl) {
    if (!pl) return false;
    if (pl.type === 'personal') return !pl.ownerId || pl.ownerId === this.userId;
    return this.state.user.role === 'studio_admin' || this.isCurator();
  }

  canRemovePlaylistItem(pl, item) {
    if (!pl) return false;
    if (this.canManageSharedPlaylist(pl)) return true;
    return Boolean(item?.addedBy && item.addedBy === this.userId);
  }

  createPlaylist({ name, type, catalogStyle = 'both' }) {
    const limits = this.getLimits();
    if (type === 'shared' && !limits.sharedPlaylists) {
      this.toast('Team playlists require a Studio Pro plan.');
      return { error: 'Team playlists require a Studio Pro plan.' };
    }
    if (type === 'shared' && this.state.user.role === 'studio_editor') {
      this.toast('Only Studio Managers can create Team playlists.');
      return { error: 'Only Studio Managers can create Team playlists.' };
    }
    const personalCount = this.state.playlists.filter((p) => p.type === 'personal').length;
    if (type === 'personal' && personalCount >= limits.maxPlaylists) {
      this.toast(`Solo (Basic) allows up to ${limits.maxPlaylists} personal playlists.`);
      return { error: `Solo (Basic) limit reached (${limits.maxPlaylists} playlists).` };
    }
    const nowIso = new Date().toISOString();
    const pl = {
      id: genUuid(),
      name: name.trim(),
      type,
      ownerId: this.userId,
      owner: type === 'shared' ? this.state.user.agency : this.state.user.name,
      catalogStyle: catalogStyle || 'both',
      collaborators: type === 'shared' ? this.state.team.map((m) => m.name) : [],
      trackItems: [],
      trackIds: [],
      createdAt: nowIso,
      updatedAt: nowIso.slice(0, 10)
    };
    this.state.playlists = [...this.state.playlists, pl];
    this.notify();
    this.toast(`Created "${pl.name}" playlist.`);

    this.persist(
      (sb) =>
        sb.from('playlists').insert({
          id: pl.id,
          workspace_id: this.workspaceId,
          owner_id: this.userId,
          scope: pl.type === 'shared' ? 'shared' : 'personal',
          title: pl.name,
          tag: 'Custom',
          catalog_style: pl.catalogStyle,
          track_ids: []
        }),
      () => {
        this.state.playlists = this.state.playlists.filter((p) => p.id !== pl.id);
        this.notify();
      }
    );
    return { playlist: pl };
  }

  renamePlaylist(playlistId, nextName) {
    const pl = this.state.playlists.find((p) => p.id === playlistId);
    if (!pl) return { error: 'Playlist not found.' };
    if (!this.canManageSharedPlaylist(pl)) {
      this.toast('Only Studio Managers can rename shared playlists.');
      return { error: 'Permission denied.' };
    }
    const trimmed = String(nextName || '').trim();
    if (!trimmed) return { error: 'Playlist name cannot be empty.' };
    const prevName = pl.name;
    this.state.playlists = this.state.playlists.map((p) =>
      p.id === playlistId ? { ...p, name: trimmed, updatedAt: new Date().toISOString().slice(0, 10) } : p
    );
    this.notify();
    this.toast(`Renamed playlist to "${trimmed}".`);
    this.persist(
      (sb) => sb.from('playlists').update({ title: trimmed }).eq('id', playlistId),
      () => {
        this.state.playlists = this.state.playlists.map((p) =>
          p.id === playlistId ? { ...p, name: prevName } : p
        );
        this.notify();
      }
    );
    return { ok: true };
  }

  deletePlaylist(playlistId) {
    const pl = this.state.playlists.find((p) => p.id === playlistId);
    if (!pl) return { error: 'Playlist not found.' };
    if (!this.canManageSharedPlaylist(pl)) {
      this.toast('Only Studio Managers can delete shared playlists.');
      return { error: 'Permission denied.' };
    }
    const prevList = [...this.state.playlists];
    this.state.playlists = this.state.playlists.filter((p) => p.id !== playlistId);
    if (this.state.selectedPlaylistId === playlistId) {
      this.state.selectedPlaylistId = null;
    }
    this.notify();
    this.toast(`Deleted playlist "${pl.name}".`);
    this.persist(
      (sb) => sb.from('playlists').delete().eq('id', playlistId),
      () => {
        this.state.playlists = prevList;
        this.notify();
      }
    );
    return { ok: true };
  }

  isTrackInPlaylist(playlistId, trackId) {
    const pl = this.state.playlists.find((p) => p.id === playlistId);
    return Boolean(pl && pl.trackIds.includes(trackId));
  }

  addTrackToPlaylist(playlistId, trackId, { allowRepeat = false } = {}) {
    const targetPl = this.state.playlists.find((p) => p.id === playlistId);
    const limits = this.getLimits();
    const plEnt = this.getPlaylistEntitlements();
    const lockedPersonal = plEnt.personalWithState.some((x) => x.playlist.id === playlistId && x.locked);
    const lockedShared = plEnt.sharedWithState.some((x) => x.playlist.id === playlistId && x.locked);
    if (lockedPersonal || lockedShared) {
      const msg = lockedShared
        ? 'Team playlists are read-only on Solo (Basic). Upgrade to Studio Pro to unlock.'
        : 'This playlist is locked on Solo (Basic). Upgrade to Solo (Pro) to unlock.';
      this.toast(msg);
      return { error: msg };
    }
    if (
      targetPl?.type === 'personal' &&
      limits.maxTracksPerPlaylist !== Infinity &&
      !this.isCurator() &&
      (targetPl.trackIds?.length || 0) >= limits.maxTracksPerPlaylist
    ) {
      const msg = `Solo (Basic) allows up to ${limits.maxTracksPerPlaylist} tracks per playlist. Upgrade to Solo (Pro) for unlimited tracks.`;
      this.toast(msg);
      return { error: msg };
    }
    const already = this.isTrackInPlaylist(playlistId, trackId);
    if (already && !allowRepeat) {
      return { duplicate: true };
    }
    const today = new Date().toISOString().slice(0, 10);
    const itemId = genUuid();
    let position = 0;
    this.state.playlists = this.state.playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const prevItems = Array.isArray(pl.trackItems)
        ? pl.trackItems
        : pl.trackIds.map((id) => ({ id: '', trackId: id, addedBy: pl.ownerId || this.userId }));
      position = prevItems.length;
      const nextItems = [
        ...prevItems,
        { id: itemId, trackId, addedBy: this.userId, addedByName: this.state.user.name || 'You' }
      ];
      return {
        ...pl,
        trackItems: nextItems,
        trackIds: nextItems.map((m) => m.trackId),
        updatedAt: today
      };
    });
    this.notify();
    this.toast(already ? 'Added track again to playlist.' : 'Added track to playlist.');
    this.persist((sb) =>
      sb.from('playlist_items').insert({
        id: itemId,
        playlist_id: playlistId,
        track_id: trackId,
        added_by: this.userId,
        position
      })
    );
    return { added: true };
  }

  removeTrackFromPlaylist(playlistId, trackId, itemIdx = -1) {
    const targetPl = this.state.playlists.find((p) => p.id === playlistId);
    if (!targetPl) return;
    const prevItems = Array.isArray(targetPl.trackItems)
      ? targetPl.trackItems
      : targetPl.trackIds.map((id) => ({ id: '', trackId: id, addedBy: targetPl.ownerId || null }));
    const idx =
      itemIdx >= 0 && itemIdx < prevItems.length && prevItems[itemIdx].trackId === trackId
        ? itemIdx
        : prevItems.findIndex((m) => m.trackId === trackId && this.canRemovePlaylistItem(targetPl, m));
    if (idx === -1) {
      this.toast('You can only remove songs you personally added to this shared playlist.');
      return;
    }
    const item = prevItems[idx];
    if (!this.canRemovePlaylistItem(targetPl, item)) {
      this.toast('You can only remove songs you personally added to this shared playlist.');
      return;
    }

    const today = new Date().toISOString().slice(0, 10);
    this.state.playlists = this.state.playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const nextItems = [...prevItems];
      nextItems.splice(idx, 1);
      return {
        ...pl,
        trackItems: nextItems,
        trackIds: nextItems.map((m) => m.trackId),
        updatedAt: today
      };
    });
    this.notify();
    this.persist((sb) =>
      isUuid(item.id)
        ? sb.from('playlist_items').delete().eq('id', item.id)
        : sb.from('playlist_items').delete().eq('playlist_id', playlistId).eq('track_id', trackId)
    );
  }

  async addClient({ name, contact }) {
    const limits = this.getLimits();
    if (!limits.clientTracking && !this.isCurator()) {
      const msg = 'Client Song Tracking requires Solo (Pro) or Studio Pro.';
      this.toast(msg);
      return { error: msg };
    }
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return { error: 'Client name is required.' };
    }
    if (this.state.clients.length >= limits.maxClients && !this.isCurator()) {
      const msg =
        limits.maxClients === 0
          ? 'Client Song Tracking requires Solo (Pro) or Studio Pro.'
          : `Your plan allows up to ${limits.maxClients} clients. Upgrade to Studio Pro for unlimited clients.`;
      this.toast(msg);
      return { error: msg };
    }
    const client = {
      id: genUuid(),
      name: cleanName,
      contact: String(contact || '').trim(),
      couples: []
    };
    const prevClients = this.state.clients;
    this.state.clients = [client, ...prevClients];
    this.notify();

    if (this.workspaceId) {
      const { error } = await supabase.from('clients').insert({
        id: client.id,
        workspace_id: this.workspaceId,
        owner_id: this.userId,
        name: client.name,
        contact_email: client.contact
      });
      if (error) {
        this.state.clients = prevClients;
        this.notify();
        this.toast(error.message || 'Could not save client.');
        return { error: error.message || 'Could not save client.' };
      }
      this.broadcastRealtimePulse('portal_updated');
    }
    this.toast(`Added client "${client.name}".`);
    return { client };
  }

  async updateClient(clientId, { name, contact }) {
    if (!this.canManageClientsAndCouples()) {
      return { error: 'Only the studio manager or account owner can edit clients.' };
    }
    const cleanName = String(name || '').trim();
    if (!cleanName) return { error: 'Client name is required.' };
    const cleanContact = String(contact || '').trim();
    const existing = this.state.clients.find((c) => c.id === clientId);
    if (!existing) return { error: 'Client not found.' };

    const prevClients = this.state.clients;
    const prevPortals = this.state.couplePortals;
    let updatedClient = null;
    this.state.clients = prevClients.map((c) => {
      if (c.id !== clientId) return c;
      updatedClient = { ...c, name: cleanName, contact: cleanContact };
      return updatedClient;
    });
    this.state.couplePortals = prevPortals.map((p) =>
      p.clientId === clientId ? { ...p, clientName: cleanName } : p
    );
    this.notify();

    if (this.workspaceId && isUuid(clientId)) {
      const { error } = await supabase
        .from('clients')
        .update({ name: cleanName, contact_email: cleanContact })
        .eq('id', clientId);
      if (error) {
        this.state.clients = prevClients;
        this.state.couplePortals = prevPortals;
        this.notify();
        this.toast(error.message || 'Could not update client.');
        return { error: error.message || 'Could not update client.' };
      }
      this.broadcastRealtimePulse('portal_updated');
    }
    this.toast(`Updated client "${cleanName}".`);
    return { client: updatedClient };
  }

  async addCoupleToClient(clientId, { names, weddingMonth, weddingYear }) {
    const limits = this.getLimits();
    if (!limits.clientTracking && !this.isCurator()) {
      const msg = 'Client Song Tracking requires Solo (Pro) or Studio Pro.';
      this.toast(msg);
      return { error: msg };
    }
    const cleanNames = String(names || '').trim();
    if (!cleanNames) return { error: 'Couple name is required.' };
    const target = this.state.clients.find((c) => c.id === clientId);
    if (!target) return { error: 'Client not found.' };
    if (target.couples.length >= limits.maxCouplesPerClient && !this.isCurator()) {
      return { error: `Your plan allows up to ${limits.maxCouplesPerClient} couples per client. Upgrade to Studio Pro for unlimited.` };
    }
    const totalCouples = this.state.clients.reduce((acc, c) => acc + (c.couples?.length || 0), 0);
    if (
      limits.maxTotalCouples !== undefined &&
      limits.maxTotalCouples !== Infinity &&
      totalCouples >= limits.maxTotalCouples &&
      !this.isCurator()
    ) {
      return { error: `Solo (Pro) allows up to ${limits.maxTotalCouples} couples total. Upgrade to Studio Pro for unlimited.` };
    }
    const couple = {
      id: genUuid(),
      names: cleanNames,
      weddingMonth: weddingMonth || 'Dec',
      weddingYear: weddingYear || '2026',
      lockedOnFree: this.isFreePlan()
    };
    const prevClients = this.state.clients;
    this.state.clients = prevClients.map((c) =>
      c.id === clientId ? { ...c, couples: [...c.couples, couple] } : c
    );
    this.notify();

    if (this.workspaceId) {
      const { error } = await supabase.from('couples').insert({
        id: couple.id,
        client_id: clientId,
        workspace_id: this.workspaceId,
        owner_id: this.userId,
        names: couple.names,
        wedding_date: `${couple.weddingMonth} ${couple.weddingYear}`
      });
      if (error) {
        this.state.clients = prevClients;
        this.notify();
        this.toast(error.message || 'Could not save couple.');
        return { error: error.message || 'Could not save couple.' };
      }
      this.broadcastRealtimePulse('portal_updated');
    }
    this.toast(`Added couple "${couple.names}".`);
    return { couple };
  }

  canManageClientsAndCouples() {
    if (this.isWedHubAdmin() || this.isCurator()) return true;
    const role = this.getEffectiveRole();
    return role === 'studio_admin' || role === 'individual_editor';
  }

  async deleteCouple(clientId, coupleId) {
    if (!this.canManageClientsAndCouples()) {
      return { error: 'Only the studio manager or account owner can delete couples.' };
    }
    const client = this.state.clients.find((c) => c.id === clientId);
    const couple = client?.couples?.find((cp) => cp.id === coupleId);
    if (!couple) return { error: 'Couple not found.' };

    if (this.workspaceId && isUuid(coupleId)) {
      const { error } = await supabase.from('couples').delete().eq('id', coupleId);
      if (error) return { error: error.message || 'Could not delete couple.' };
    }

    const affectedPortals = this.state.couplePortals.filter((p) => p.coupleId === coupleId);
    affectedPortals.forEach((p) => {
      this.setSavedCouplePin(p.slug, '');
      if (this.state.activeCoupleSlug === p.slug) this.state.activeCoupleSlug = '';
    });
    const removedSlugs = new Set(affectedPortals.map((p) => p.slug));

    this.state.clients = this.state.clients.map((c) =>
      c.id === clientId ? { ...c, couples: c.couples.filter((cp) => cp.id !== coupleId) } : c
    );
    this.state.couplePortals = this.state.couplePortals.filter((p) => p.coupleId !== coupleId);
    this.state.unlockedCoupleSlugs = this.state.unlockedCoupleSlugs.filter((s) => !removedSlugs.has(s));
    this.state.usageHistory = this.state.usageHistory.filter((u) => u.coupleId !== coupleId);
    this.notify();
    this.broadcastRealtimePulse('portal_updated');
    this.toast(`Deleted couple "${couple.names}" and its portal & song history.`);
    return { ok: true };
  }

  async deleteClient(clientId) {
    if (!this.canManageClientsAndCouples()) {
      return { error: 'Only the studio manager or account owner can delete clients.' };
    }
    const client = this.state.clients.find((c) => c.id === clientId);
    if (!client) return { error: 'Client not found.' };

    if (this.workspaceId && isUuid(clientId)) {
      const { error } = await supabase.from('clients').delete().eq('id', clientId);
      if (error) return { error: error.message || 'Could not delete client.' };
    }

    const affectedPortals = this.state.couplePortals.filter((p) => p.clientId === clientId);
    affectedPortals.forEach((p) => {
      this.setSavedCouplePin(p.slug, '');
      if (this.state.activeCoupleSlug === p.slug) this.state.activeCoupleSlug = '';
    });
    const removedSlugs = new Set(affectedPortals.map((p) => p.slug));

    this.state.clients = this.state.clients.filter((c) => c.id !== clientId);
    this.state.couplePortals = this.state.couplePortals.filter((p) => p.clientId !== clientId);
    this.state.unlockedCoupleSlugs = this.state.unlockedCoupleSlugs.filter((s) => !removedSlugs.has(s));
    this.state.usageHistory = this.state.usageHistory.filter((u) => u.clientId !== clientId);
    this.notify();
    this.broadcastRealtimePulse('portal_updated');
    this.toast(`Deleted client "${client.name}", its couples, portals & song history.`);
    return { ok: true };
  }

  updateCouple(clientId, coupleId, { names, weddingMonth, weddingYear }) {
    if (this.isFreePlan()) {
      return { error: 'Couple names cannot be edited on the Solo (Basic) plan. Upgrade to edit couples.' };
    }
    const trimmed = names.trim();
    if (!trimmed) return { error: 'Couple name cannot be empty.' };

    const today = new Date().toISOString().slice(0, 10);
    let updatedWeddingDate = `${weddingMonth || 'Dec'} ${weddingYear || '2026'}`;
    this.state.clients = this.state.clients.map((c) => {
      if (c.id !== clientId) return c;
      return {
        ...c,
        couples: c.couples.map((cp) => {
          if (cp.id !== coupleId) return cp;
          const nextM = weddingMonth || cp.weddingMonth;
          const nextY = weddingYear || cp.weddingYear;
          updatedWeddingDate = `${nextM} ${nextY}`;
          return {
            ...cp,
            names: trimmed,
            weddingMonth: nextM,
            weddingYear: nextY
          };
        })
      };
    });

    this.state.couplePortals = this.state.couplePortals.map((p) =>
      p.coupleId === coupleId ? { ...p, coupleNames: trimmed, updatedAt: today } : p
    );

    this.notify();
    this.toast(`Updated couple to "${trimmed}".`);
    this.persist((sb) =>
      sb.from('couples').update({ names: trimmed, wedding_date: updatedWeddingDate }).eq('id', coupleId)
    );
    return { ok: true };
  }

  getInviteUrl(inviteToken = '') {
    if (!inviteToken) return '';
    return `${getAppOrigin()}/?invite=${encodeURIComponent(inviteToken)}`;
  }

  async copyMemberInviteLink(email, role = 'studio_editor', staff = false, name = '') {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const list = staff || role.startsWith('wedhub_') ? this.state.curatorTeam : this.state.team;
    const existing = list.find((m) => String(m.email || '').toLowerCase() === cleanEmail);
    if (existing?.inviteToken) {
      const url = this.getInviteUrl(existing.inviteToken);
      navigator.clipboard?.writeText(url).catch(() => {});
      this.toast(`Copied invite link for ${cleanEmail}.`);
      return url;
    }
    const { data, error } = await invokeAuthedFunction('send-invite', {
      email: cleanEmail,
      name: name || existing?.name || '',
      role,
      origin: getAppOrigin()
    });
    if (error || !data?.inviteUrl) {
      const msg = await readEdgeError(error, data, 'Could not generate invite link.');
      this.toast(msg);
      return '';
    }
    if (staff) {
      this.state.curatorTeam = this.state.curatorTeam.map((m) =>
        m.email?.toLowerCase() === cleanEmail ? { ...m, inviteToken: data.token } : m
      );
    } else {
      this.state.team = this.state.team.map((m) =>
        m.email?.toLowerCase() === cleanEmail ? { ...m, inviteToken: data.token } : m
      );
    }
    this.notify();
    navigator.clipboard?.writeText(data.inviteUrl).catch(() => {});
    this.toast(`Invite link generated & copied for ${cleanEmail}.`);
    return data.inviteUrl;
  }

  async inviteTeamMember({ name, email, role }) {
    const limits = this.getLimits();
    if (!limits.studioTeam) {
      return { error: 'Team members require a Studio Pro plan.' };
    }
    if (!BETA_UNLIMITED_STUDIO_SEATS && this.state.team.length >= (limits.teamSeatsIncluded || 3)) {
      return { error: `Your Studio Pro plan includes ${limits.teamSeatsIncluded || 3} seats.` };
    }
    const cleanEmail = email.trim().toLowerCase();
    if (this.state.team.some((m) => m.email.toLowerCase() === cleanEmail)) {
      return { error: `${cleanEmail} is already on your studio team.` };
    }
    const dbRole = role === 'Studio Admin' ? 'studio_admin' : 'studio_editor';
    const member = {
      id: genUuid(),
      name: name.trim(),
      email: cleanEmail,
      role: role || 'Studio Editor',
      status: 'Invited',
      inviteToken: ''
    };
    this.state.team = [...this.state.team, member];
    this.notify();

    if (this.workspaceId) {
      const { data, error } = await invokeAuthedFunction('send-invite', {
        email: cleanEmail,
        name: member.name,
        role: dbRole,
        origin: getAppOrigin()
      });
      if (error || data?.error) {
        const msg = await readEdgeError(error, data, 'Could not send invite.');
        this.state.team = this.state.team.filter((m) => m.id !== member.id);
        this.notify();
        this.toast(msg);
        return { error: msg };
      }
      if (data?.token || data?.memberId) {
        this.state.team = this.state.team.map((m) =>
          m.id === member.id
            ? {
                ...m,
                id: data.memberId || m.id,
                inviteToken: data.token || m.inviteToken
              }
            : m
        );
        this.notify();
      }
      if (data?.inviteUrl) {
        navigator.clipboard?.writeText(data.inviteUrl).catch(() => {});
      }
      this.toast(
        data?.sent
          ? `Invite emailed to ${cleanEmail} (link also copied!).`
          : data?.emailError
          ? `Invite link copied — email not sent (${data.emailError}).`
          : `Invite created for ${cleanEmail} — link copied! Share it so they can sign in.`
      );
    } else {
      this.toast(`Added ${member.name} to your studio team.`);
    }
    return { member };
  }

  removeTeamMember(id) {
    const target = this.state.team.find((m) => m.id === id);
    this.state.team = this.state.team.filter((m) => m.id !== id);
    this.notify();
    if (!this.userId) {
      this.toast('Studio team member removed.');
      return;
    }
    (async () => {
      const { data, error } = await supabase.rpc('remove_studio_member', {
        p_member_id: isUuid(id) ? id : null,
        p_email: target?.email || ''
      });
      if (error || data?.error) {
        if (target) {
          this.state.team = [...this.state.team, target];
          this.notify();
        }
        this.toast(data?.error || error?.message || 'Could not remove team member.');
        return;
      }
      this.toast('Studio team member removed.');
    })().catch(() => {});
  }

  async inviteCuratorMember({ name, email, role }) {
    if (!this.isWedHubAdmin()) {
      return { error: 'Only WedHub Admin can invite WedHub team members.' };
    }
    const cleanEmail = email.trim().toLowerCase();
    if (this.state.curatorTeam.some((m) => m.email.toLowerCase() === cleanEmail)) {
      return { error: `${cleanEmail} is already on the WedHub team.` };
    }
    const cleanRole = role === 'wedhub_admin' ? 'wedhub_admin' : 'wedhub_team';
    const member = {
      id: genUuid(),
      name: name.trim(),
      email: cleanEmail,
      role: cleanRole,
      status: 'Invited',
      inviteToken: ''
    };
    this.state.curatorTeam = [...this.state.curatorTeam, member];
    this.notify();

    const { data, error } = await invokeAuthedFunction('send-invite', {
      email: cleanEmail,
      name: member.name,
      role: cleanRole,
      origin: getAppOrigin()
    });
    if (error || data?.error) {
      const msg = await readEdgeError(error, data, 'Could not send curator invite.');
      this.state.curatorTeam = this.state.curatorTeam.filter((m) => m.id !== member.id);
      this.notify();
      this.toast(msg);
      return { error: msg };
    }
    if (data?.token || data?.memberId) {
      this.state.curatorTeam = this.state.curatorTeam.map((m) =>
        m.id === member.id
          ? {
              ...m,
              id: data.memberId || m.id,
              inviteToken: data.token || m.inviteToken
            }
          : m
      );
      this.notify();
    }
    if (data?.inviteUrl) {
      navigator.clipboard?.writeText(data.inviteUrl).catch(() => {});
    }
    this.toast(
      data?.sent
        ? `Curator invite emailed to ${cleanEmail} (link also copied!).`
        : data?.emailError
        ? `Curator invite link copied — email not sent (${data.emailError}).`
        : `Curator invite created for ${cleanEmail} — link copied!`
    );
    return { member };
  }

  removeCuratorMember(id) {
    if (!this.isWedHubAdmin()) return;
    const target = this.state.curatorTeam.find((m) => m.id === id);
    this.state.curatorTeam = this.state.curatorTeam.filter((m) => m.id !== id);
    this.notify();
    this.toast('Team member removed.');
    this.persist((sb) => sb.from('curator_team').delete().eq('id', id));
    if (target?.email) {
      this.persist((sb) => sb.from('platform_admins').delete().ilike('email', target.email));
      this.persist((sb) => sb.from('invites').delete().ilike('invited_email', target.email).is('accepted_at', null));
    }
  }

  async createCouplePortal({
    clientId = '',
    newClientName = '',
    coupleId = '',
    newCoupleNames = '',
    weddingMonth = '12',
    weddingYear = '2026',
    catalogStyle = '',
    pin,
    editorMessage
  }) {
    const limits = this.getLimits();
    const grace = this.getCouplePortalGraceState();
    if ((!limits.couplePortal || !grace.canCreate) && !this.isCurator()) {
      return { error: 'Couple Portals are exclusive to the Studio Pro plan. Upgrade to Studio Pro to share portals with couples.' };
    }
    const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthNum = Math.max(1, Math.min(12, Number(weddingMonth) || 12));
    const yearNum = Number(weddingYear) || 2026;
    const monthLabel = MONTHS_SHORT[monthNum - 1] || 'Dec';

    let finalClientId = clientId;
    let client = this.state.clients.find((c) => c.id === finalClientId);
    let createdNewClient = false;
    if (!client && newClientName.trim()) {
      if (this.state.clients.length >= limits.maxClients) {
        return { error: `Your plan allows up to ${limits.maxClients} clients. Upgrade to add more.` };
      }
      const newClient = {
        id: genUuid(),
        name: newClientName.trim(),
        contact: '',
        couples: []
      };
      if (this.workspaceId) {
        const { error: cliErr } = await supabase.from('clients').insert({
          id: newClient.id,
          workspace_id: this.workspaceId,
          owner_id: this.userId,
          name: newClient.name,
          contact_email: ''
        });
        if (cliErr) return { error: cliErr.message || 'Could not save new client.' };
      }
      client = newClient;
      finalClientId = newClient.id;
      createdNewClient = true;
      this.state.clients = [newClient, ...this.state.clients];
    }
    if (!client) return { error: 'Please select or enter a Client Name.' };

    let finalCoupleId = coupleId;
    let couple = client.couples.find((cp) => cp.id === finalCoupleId);
    let createdNewCouple = false;
    if (!couple && newCoupleNames.trim()) {
      if (client.couples.length >= limits.maxCouplesPerClient) {
        return { error: `Solo (Basic) allows up to ${limits.maxCouplesPerClient} couples per client.` };
      }
      const newCouple = {
        id: genUuid(),
        names: newCoupleNames.trim(),
        weddingMonth: monthLabel,
        weddingYear: String(yearNum),
        lockedOnFree: this.isFreePlan()
      };
      if (this.workspaceId) {
        const { error: cplErr } = await supabase.from('couples').insert({
          id: newCouple.id,
          client_id: finalClientId,
          workspace_id: this.workspaceId,
          owner_id: this.userId,
          names: newCouple.names,
          wedding_date: `${newCouple.weddingMonth} ${newCouple.weddingYear}`
        });
        if (cplErr) {
          if (createdNewClient) {
            this.state.clients = this.state.clients.filter((c) => c.id !== finalClientId);
          }
          return { error: cplErr.message || 'Could not save couple.' };
        }
      }
      couple = newCouple;
      finalCoupleId = newCouple.id;
      createdNewCouple = true;
      this.state.clients = this.state.clients.map((c) =>
        c.id === finalClientId ? { ...c, couples: [...c.couples, newCouple] } : c
      );
    }
    if (!couple) return { error: 'Please select a couple or enter Couple Names.' };

    const chosenStyle =
      catalogStyle === 'south_asian' || catalogStyle === 'western' || catalogStyle === 'both'
        ? catalogStyle
        : this.state.user.weddingFocus || 'western';

    const cleanPin = /^\d{4}$/.test(String(pin || '').trim())
      ? String(pin).trim()
      : generateCryptoPin();
    let slug = generateCouplePortalSlug(
      client.name,
      couple.names,
      yearNum,
      this.state.couplePortals
    );
    const today = new Date().toISOString().slice(0, 10);

    const portal = {
      id: genUuid(),
      slug,
      clientId: finalClientId,
      coupleId: finalCoupleId,
      coupleNames: couple.names,
      clientName: client.name,
      catalogStyle: chosenStyle,
      weddingMonth: monthNum,
      weddingYear: yearNum,
      pin: cleanPin,
      editorMessage: editorMessage || 'Review our song suggestions below, explore songs, or share links you love!',
      proposedTracks: [],
      wishlistTrackIds: [],
      customLinks: [],
      updatedAt: today
    };

    if (this.workspaceId) {
      const insertPortal = async (candidateSlug) =>
        supabase.from('couple_portals').insert({
          id: portal.id,
          workspace_id: this.workspaceId,
          owner_id: this.userId,
          client_id: finalClientId,
          couple_id: finalCoupleId,
          client_name: client.name,
          catalog_style: chosenStyle,
          wedding_month: monthNum,
          wedding_year: yearNum,
          slug: candidateSlug,
          pin: portal.pin,
          editor_message: portal.editorMessage,
          proposed_tracks: [],
          wishlist_track_ids: [],
          custom_links: []
        });

      let { error: portalErr } = await insertPortal(portal.slug);
      for (let attempt = 0; attempt < 4 && portalErr?.code === '23505'; attempt++) {
        const parts = portal.slug.split('/');
        if (parts.length === 3) {
          slug = `${parts[0]}/${parts[1]}-${randomShortSuffix()}/${parts[2]}`;
        } else {
          slug = `${portal.slug}-${randomShortSuffix()}`;
        }
        portal.slug = slug;
        ({ error: portalErr } = await insertPortal(portal.slug));
      }
      if (portalErr) {
        if (createdNewCouple && !createdNewClient) {
          this.state.clients = this.state.clients.map((c) =>
            c.id === finalClientId ? { ...c, couples: c.couples.filter((cp) => cp.id !== finalCoupleId) } : c
          );
        }
        if (createdNewClient) {
          this.state.clients = this.state.clients.filter((c) => c.id !== finalClientId);
        }
        return { error: portalErr.message || 'Could not create couple portal in database.' };
      }
    }

    this.state.couplePortals = [portal, ...this.state.couplePortals];
    this.notify();
    this.toast(`Couple Portal created for ${couple.names} (PIN: ${portal.pin})`);
    return { portal };
  }

  canManageCouplePortal() {
    return (
      this.isWedHubAdmin() ||
      this.state.user?.role === 'studio_admin' ||
      this.state.user?.role === 'individual_editor'
    );
  }

  canEditCouplePortal() {
    return this.canManageCouplePortal() || this.state.user?.role === 'studio_editor';
  }

  async editCouplePortal(portalId, { coupleNames, weddingMonth, weddingYear, editorMessage, catalogStyle, pin }) {
    if (!this.canEditCouplePortal()) {
      return { error: 'Only authorized studio members can edit couple portals.' };
    }
    const grace = this.getCouplePortalGraceState();
    if (!grace.canEdit && !this.isCurator()) {
      return { error: 'This Couple Music Portal is read-only until your Studio Pro plan is reactivated.' };
    }
    const portal = this.state.couplePortals.find((p) => p.id === portalId);
    if (!portal) return { error: 'Couple portal not found.' };
    const canManageMasterCouple = this.canManageClientsAndCouples();
    const trimmed = String(coupleNames || '').trim();
    if (canManageMasterCouple && !trimmed) return { error: 'Couple name cannot be empty.' };

    const cleanPin = pin !== undefined ? String(pin || '').trim() : '';
    if (cleanPin && !/^\d{4}$/.test(cleanPin)) {
      return { error: 'PIN must be a 4-digit number.' };
    }

    const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthNum = Math.max(1, Math.min(12, Number(weddingMonth) || portal.weddingMonth || 12));
    const yearNum = Number(weddingYear) || portal.weddingYear || 2026;
    const monthLabel = MONTHS_SHORT[monthNum - 1] || 'Dec';
    const nextStyle =
      catalogStyle === 'south_asian' || catalogStyle === 'western' || catalogStyle === 'both'
        ? catalogStyle
        : portal.catalogStyle || 'western';
    const nextMsg =
      editorMessage !== undefined ? String(editorMessage || '').trim() : portal.editorMessage || '';

    const portalPatch = {
      wedding_month: monthNum,
      wedding_year: yearNum,
      editor_message: nextMsg,
      catalog_style: nextStyle
    };
    if (cleanPin) portalPatch.pin = cleanPin;

    if (this.workspaceId) {
      if (canManageMasterCouple && isUuid(portal.coupleId)) {
        const { error: cplErr } = await supabase
          .from('couples')
          .update({ names: trimmed, wedding_date: `${monthLabel} ${yearNum}` })
          .eq('id', portal.coupleId);
        if (cplErr) return { error: cplErr.message || 'Could not update couple name.' };
      }
      const { error: portErr } = await supabase
        .from('couple_portals')
        .update(portalPatch)
        .eq('id', portal.id);
      if (portErr) return { error: portErr.message || 'Could not update couple portal.' };
    }

    const today = new Date().toISOString().slice(0, 10);
    const displayCoupleName = canManageMasterCouple ? trimmed : portal.coupleNames;
    if (canManageMasterCouple) {
      this.state.clients = this.state.clients.map((c) => ({
        ...c,
        couples: c.couples.map((cp) =>
          cp.id === portal.coupleId
            ? { ...cp, names: trimmed, weddingMonth: monthLabel, weddingYear: String(yearNum) }
            : cp
        )
      }));
    }
    this.state.couplePortals = this.state.couplePortals.map((p) =>
      p.id === portal.id
        ? {
            ...p,
            coupleNames: displayCoupleName,
            weddingMonth: monthNum,
            weddingYear: yearNum,
            editorMessage: nextMsg,
            catalogStyle: nextStyle,
            pin: cleanPin || p.pin,
            updatedAt: today
          }
        : p
    );
    if (cleanPin && cleanPin !== portal.pin) {
      this.setSavedCouplePin(portal.slug, '');
      this.broadcastRealtimePulse('portal_updated', { slug: portal.slug });
    }
    this.notify();
    this.toast(`Updated couple portal for "${displayCoupleName}".`);
    return { ok: true };
  }

  async regenerateCouplePortal(portalId) {
    if (!this.canManageCouplePortal()) {
      return { error: 'Only the studio owner or platform admin can regenerate couple portal links.' };
    }
    const portal = this.state.couplePortals.find((p) => p.id === portalId);
    if (!portal) return { error: 'Couple portal not found.' };

    const oldSlug = portal.slug;
    const nextPin = generateCryptoPin();
    let nextSlug = generateCouplePortalSlug(
      portal.clientName,
      portal.coupleNames,
      portal.weddingYear || 2026,
      this.state.couplePortals
    );
    if (nextSlug === oldSlug) {
      const parts = nextSlug.split('/');
      nextSlug =
        parts.length === 3
          ? `${parts[0]}/${parts[1]}-${randomShortSuffix()}/${parts[2]}`
          : `${nextSlug}-${randomShortSuffix()}`;
    }

    if (this.workspaceId) {
      const tryUpdate = async (candidateSlug) =>
        supabase
          .from('couple_portals')
          .update({ slug: candidateSlug, pin: nextPin })
          .eq('id', portal.id);

      let { error } = await tryUpdate(nextSlug);
      for (let attempt = 0; attempt < 4 && error?.code === '23505'; attempt++) {
        const parts = nextSlug.split('/');
        nextSlug =
          parts.length === 3
            ? `${parts[0]}/${parts[1]}-${randomShortSuffix()}/${parts[2]}`
            : `${nextSlug}-${randomShortSuffix()}`;
        ({ error } = await tryUpdate(nextSlug));
      }
      if (error) return { error: error.message || 'Could not regenerate couple portal link.' };
    }

    this.setSavedCouplePin(oldSlug, '');
    this.state.unlockedCoupleSlugs = this.state.unlockedCoupleSlugs.filter((s) => s !== oldSlug);
    if (this.state.activeCoupleSlug === oldSlug) {
      this.state.activeCoupleSlug = nextSlug;
    }
    this.state.couplePortals = this.state.couplePortals.map((p) =>
      p.id === portalId ? { ...p, slug: nextSlug, pin: nextPin, updatedAt: new Date().toISOString().slice(0, 10) } : p
    );
    this.notify();
    this.broadcastRealtimePulse('portal_updated', { slug: oldSlug });
    this.toast(`Regenerated portal link & PIN (${nextPin}) for ${portal.coupleNames}.`);
    return { ok: true, slug: nextSlug, pin: nextPin };
  }

  async deleteCouplePortal(portalId) {
    if (!this.canManageCouplePortal()) {
      return { error: 'Only the studio owner or platform admin can delete couple portals.' };
    }
    const portal = this.state.couplePortals.find((p) => p.id === portalId);
    if (!portal) return { error: 'Couple portal not found.' };

    if (this.workspaceId) {
      const { error } = await supabase.from('couple_portals').delete().eq('id', portal.id);
      if (error) return { error: error.message || 'Could not delete couple portal.' };
    }

    this.state.couplePortals = this.state.couplePortals.filter((p) => p.id !== portal.id);
    this.state.unlockedCoupleSlugs = this.state.unlockedCoupleSlugs.filter((s) => s !== portal.slug);
    this.setSavedCouplePin(portal.slug, '');
    if (this.state.activeCoupleSlug === portal.slug) {
      this.state.activeCoupleSlug = '';
    }
    this.notify();
    this.toast(`Removed couple portal for ${portal.coupleNames}.`);
    return { ok: true };
  }

  async unlockCouplePortal(slug, pinAttempt, { fromSessionRestore = false, silentRefresh = false } = {}) {
    const cleanSlug = String(slug || '').trim();
    const cleanPin = String(pinAttempt || '').trim();
    if (!cleanSlug || !cleanPin) {
      return { ok: false, error: 'PIN is required.' };
    }

    try {
      // One door only: the couple-portal Edge Function (it owns the PIN attempt limits).
      const res = await unlockPublicCoupleRpc(cleanSlug, cleanPin);
      if (res?.ok && res.portal) {
        this.setSavedCouplePin(cleanSlug, cleanPin);
        if (Array.isArray(res.tracks)) {
          const freshPortalTracks = res.tracks.map(dbToTrack);
          if (this.userId) {
            const byId = new Map((this.state.tracks || []).map((t) => [t.id, t]));
            freshPortalTracks.forEach((t) => {
              if (!byId.has(t.id)) byId.set(t.id, t);
            });
            this.state.tracks = Array.from(byId.values());
          } else {
            this.state.tracks = freshPortalTracks;
          }
        }
        if (res.taxonomies && typeof res.taxonomies === 'object') {
          this.state.taxonomies = { ...this.state.taxonomies, ...res.taxonomies };
        }
        if (Array.isArray(res.events) && res.events.length > 0) {
          this.state.taxonomies.events = res.events;
        }
        if (Array.isArray(res.feels) && res.feels.length > 0) {
          this.state.taxonomies.feels = res.feels;
        }
        if (Array.isArray(res.filterSections) && res.filterSections.length > 0) {
          const existingSfx = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies).filter(
            (s) => s.contentType === 'sfx'
          );
          this.state.filterSections = normalizeFilterSections(
            [...res.filterSections, ...existingSfx],
            this.state.taxonomies
          );
        }
        const exists = this.state.couplePortals.some((p) => p.slug === cleanSlug);
        this.state.couplePortals = exists
          ? this.state.couplePortals.map((p) => (p.slug === cleanSlug ? { ...res.portal, pin: cleanPin } : p))
          : [{ ...res.portal, pin: cleanPin }, ...this.state.couplePortals];
        if (!this.state.unlockedCoupleSlugs.includes(cleanSlug)) {
          this.state.unlockedCoupleSlugs = [...this.state.unlockedCoupleSlugs, cleanSlug];
        }
        this.ensurePublicCoupleRealtime(cleanSlug);
        this.notify();
        return { ok: true };
      }

      // If a logged-in workspace member opened their own portal whose pin_hash differed locally,
      // avoid breaking if PIN matches workspace row while still not faking unauthenticated access.
      const portal = this.state.couplePortals.find((p) => p.slug === cleanSlug);
      if (this.userId && portal && portal.pin && portal.pin !== '****' && portal.pin === cleanPin && !fromSessionRestore && !silentRefresh) {
        this.setSavedCouplePin(cleanSlug, cleanPin);
        if (!this.state.unlockedCoupleSlugs.includes(cleanSlug)) {
          this.state.unlockedCoupleSlugs = [...this.state.unlockedCoupleSlugs, cleanSlug];
        }
        this.ensurePublicCoupleRealtime(cleanSlug);
        this.notify();
        return { ok: true };
      }

      return { ok: false, locked: Boolean(res?.locked), error: res?.error || 'Incorrect PIN.' };
    } catch {
      return { ok: false, error: 'Could not reach portal verification service.' };
    }
  }

  async searchPublicCoupleCatalog(slug, { query = '', limit = 20, offset = 0 } = {}) {
    const cleanSlug = String(slug || '').trim();
    const savedPin = this.getSavedCouplePin(cleanSlug);
    if (!cleanSlug || !savedPin) {
      return { ok: false, tracks: [], total: 0, hasMore: false, error: 'Portal PIN session expired. Please re-enter PIN.' };
    }
    try {
      const res = await searchPublicCoupleCatalogRpc(cleanSlug, savedPin, { query, limit, offset });
      if (!res?.ok) {
        return {
          ok: false,
          rateLimited: Boolean(res?.rate_limited),
          tracks: [],
          total: 0,
          hasMore: false,
          error: res?.error || 'Could not search songs right now.'
        };
      }
      const mapped = (Array.isArray(res.tracks) ? res.tracks : []).map(dbToTrack);
      // Merge into in-memory state so Play & Add to Wishlist can look up tracks by ID (never persisted to localStorage)
      const byId = new Map((this.state.tracks || []).map((t) => [t.id, t]));
      mapped.forEach((t) => byId.set(t.id, t));
      this.state.tracks = Array.from(byId.values());
      return {
        ok: true,
        tracks: mapped,
        total: typeof res.total === 'number' ? res.total : offset + mapped.length,
        limit: Number(res.limit || limit),
        offset: Number(res.offset || offset),
        hasMore: Boolean(res.hasMore)
      };
    } catch {
      return { ok: false, tracks: [], total: 0, hasMore: false, error: 'Could not reach song search service.' };
    }
  }

  mergeTracksInMemory(mappedTracks = []) {
    if (!Array.isArray(mappedTracks) || !mappedTracks.length) return;
    const byId = new Map((this.state.tracks || []).map((t) => [t.id, t]));
    mappedTracks.forEach((t) => {
      if (t?.id) byId.set(t.id, t);
    });
    this.state.tracks = Array.from(byId.values());
  }

  async searchCatalogTracks(params = {}) {
    if (!isSupabaseConfigured || !this.userId) {
      return { ok: false, tracks: [], total: 0, limit: 20, offset: 0, hasMore: false, error: 'Not signed in.' };
    }
    const sessionCheck = await ensureFreshSession();
    if (!sessionCheck.ok) {
      return { ok: false, tracks: [], total: 0, limit: 20, offset: 0, hasMore: false, error: 'Session expired — please sign in again.' };
    }
    this.session = sessionCheck.session;
    const res = await searchCatalogTracksRpc(params);
    if (!res?.ok) {
      return {
        ok: false,
        rateLimited: Boolean(res?.rateLimited),
        retryAfterSeconds: Number(res?.retryAfterSeconds || 0),
        tracks: [],
        total: 0,
        limit: Number(params.limit || 20),
        offset: Number(params.offset || 0),
        hasMore: false,
        error: res?.error || 'Could not load catalog tracks.'
      };
    }
    const mapped = (Array.isArray(res.tracks) ? res.tracks : []).map(dbToTrack);
    this.mergeTracksInMemory(mapped);
    return {
      ok: true,
      tier: res.tier || 'free',
      tracks: mapped,
      total: typeof res.total === 'number' ? res.total : mapped.length,
      limit: Number(res.limit || params.limit || 20),
      offset: Number(res.offset || params.offset || 0),
      hasMore: Boolean(res.hasMore)
    };
  }

  async ensureTracksByIds(ids = []) {
    if (!isSupabaseConfigured || !this.userId || this.isCurator()) return { ok: true, added: 0 };
    const have = new Set((this.state.tracks || []).map((t) => t.id));
    const missing = Array.from(new Set((Array.isArray(ids) ? ids : []).filter((id) => isUuid(id) && !have.has(id))));
    if (!missing.length) return { ok: true, added: 0 };
    const sessionCheck = await ensureFreshSession();
    if (!sessionCheck.ok) return { ok: false, added: 0, error: 'Session expired.' };
    this.session = sessionCheck.session;
    const res = await getTracksByIdsRpc(missing);
    if (!res?.ok) {
      return { ok: false, added: 0, rateLimited: Boolean(res?.rateLimited), error: res?.error || 'Could not load tracks.' };
    }
    const mapped = (Array.isArray(res.tracks) ? res.tracks : []).map(dbToTrack);
    this.mergeTracksInMemory(mapped);
    if (mapped.length > 0) {
      this.notify({ backgroundSync: true });
    }
    return { ok: true, added: mapped.length };
  }

  proposeTrackForCouple(portalId, trackId, { allowRepeat = false } = {}) {
    const grace = this.getCouplePortalGraceState();
    if (!grace.canEdit && !this.isCurator()) {
      const msg = 'Couple Music Portals are read-only until your Studio Pro plan is reactivated.';
      this.toast(msg);
      return { error: msg };
    }
    const targetTrack = this.state.tracks.find((t) => t.id === trackId);
    if (targetTrack?.contentType === 'sfx') {
      const msg = 'Sound effects (SFX) cannot be added to Couple Portals.';
      this.toast(msg);
      return { error: msg };
    }
    const portal = this.state.couplePortals.find((p) => p.id === portalId || p.slug === portalId);
    if (!portal) return { error: 'Couple portal not found.' };
    const proposed = portal.proposedTracks || [];
    const alreadyProposed = proposed.some((item) => item.trackId === trackId);
    const alreadyWish = portal.wishlistTrackIds.includes(trackId);
    if ((alreadyProposed || alreadyWish) && !allowRepeat) {
      return { duplicate: true, coupleNames: portal.coupleNames };
    }
    const today = new Date().toISOString().slice(0, 10);
    const nextProposed = [...proposed, { trackId, status: 'pending' }];
    this.state.couplePortals = this.state.couplePortals.map((p) =>
      p.id === portal.id ? { ...p, proposedTracks: nextProposed, updatedAt: today } : p
    );
    this.notify();
    this.toast(`Sent track to ${portal.coupleNames} for approval.`);
    this.persist((sb) =>
      sb.from('couple_portals').update({ proposed_tracks: nextProposed }).eq('id', portal.id)
    );
    this.broadcastRealtimePulse('portal_updated', { slug: portal.slug });
    return { added: true };
  }

  removeProposedTrack(portalId, trackId) {
    const today = new Date().toISOString().slice(0, 10);
    let nextProposed = [];
    let targetSlug = '';
    this.state.couplePortals = this.state.couplePortals.map((p) => {
      if (p.id !== portalId) return p;
      targetSlug = p.slug || '';
      nextProposed = (p.proposedTracks || []).filter((item) => item.trackId !== trackId);
      return { ...p, proposedTracks: nextProposed, updatedAt: today };
    });
    this.notify();
    this.persist((sb) =>
      sb.from('couple_portals').update({ proposed_tracks: nextProposed }).eq('id', portalId)
    );
    this.broadcastRealtimePulse('portal_updated', { slug: targetSlug });
  }

  respondToProposedTrack(slug, trackId, status) {
    const today = new Date().toISOString().slice(0, 10);
    let updatedPortal = null;
    this.state.couplePortals = this.state.couplePortals.map((p) => {
      if (p.slug !== slug) return p;
      const nextProposed = (p.proposedTracks || []).map((item) =>
        item.trackId === trackId ? { ...item, status } : item
      );
      let nextWishlist = [...p.wishlistTrackIds];
      if (status === 'approved' && !nextWishlist.includes(trackId)) {
        nextWishlist.push(trackId);
      } else if (status === 'rejected') {
        nextWishlist = nextWishlist.filter((id) => id !== trackId);
      }
      updatedPortal = {
        ...p,
        proposedTracks: nextProposed,
        wishlistTrackIds: nextWishlist,
        updatedAt: today
      };
      return updatedPortal;
    });
    this.notify();
    this.toast(status === 'approved' ? 'Approved & added to wishlist.' : 'Marked as declined.');

    if (this.userId && updatedPortal) {
      this.persist((sb) =>
        sb
          .from('couple_portals')
          .update({
            proposed_tracks: updatedPortal.proposedTracks,
            wishlist_track_ids: updatedPortal.wishlistTrackIds
          })
          .eq('id', updatedPortal.id)
      );
      this.broadcastRealtimePulse('portal_updated', { slug });
    } else {
      const savedPin = this.getSavedCouplePin(slug);
      if (savedPin) {
        mutatePublicCoupleRpc(slug, savedPin, 'respond_proposed', { trackId, status })
          .then(() => this.broadcastRealtimePulse('portal_updated', { slug }))
          .catch(() => {});
      }
    }
  }

  toggleCoupleWishlistTrack(slug, trackId, note = '') {
    const today = new Date().toISOString().slice(0, 10);
    const cleanNote = String(note || '').trim();
    let updatedPortal = null;
    this.state.couplePortals = this.state.couplePortals.map((p) => {
      if (p.slug !== slug) return p;
      const exists = p.wishlistTrackIds.includes(trackId);
      let nextProposed = [...(p.proposedTracks || [])];
      if (!exists && cleanNote) {
        const idx = nextProposed.findIndex((item) => item.trackId === trackId);
        if (idx >= 0) {
          nextProposed[idx] = { ...nextProposed[idx], note: cleanNote };
        } else {
          nextProposed.push({ trackId, status: 'approved', note: cleanNote });
        }
      }
      updatedPortal = {
        ...p,
        proposedTracks: nextProposed,
        wishlistTrackIds: exists
          ? p.wishlistTrackIds.filter((id) => id !== trackId)
          : [...p.wishlistTrackIds, trackId],
        updatedAt: today
      };
      return updatedPortal;
    });
    this.notify();

    if (this.userId && updatedPortal) {
      this.persist((sb) =>
        sb
          .from('couple_portals')
          .update({
            wishlist_track_ids: updatedPortal.wishlistTrackIds,
            proposed_tracks: updatedPortal.proposedTracks
          })
          .eq('id', updatedPortal.id)
      );
      this.broadcastRealtimePulse('portal_updated', { slug });
    } else {
      const savedPin = this.getSavedCouplePin(slug);
      if (savedPin) {
        mutatePublicCoupleRpc(slug, savedPin, 'toggle_wishlist', { trackId, note: cleanNote })
          .then(() => this.broadcastRealtimePulse('portal_updated', { slug }))
          .catch(() => {});
      }
    }
  }

  async addCoupleCustomLink(slug, { title, url, event, note, meta }) {
    const today = new Date().toISOString().slice(0, 10);
    const cleanUrl = normalizeMediaUrl(url);
    if (!cleanUrl) {
      const err = 'Please enter a valid song link URL.';
      this.toast(err);
      return { error: err };
    }
    const newItem = {
      id: `cl-${Date.now()}`,
      title: title.trim(),
      url: cleanUrl,
      event: event || 'General',
      note: (note || '').trim(),
      meta: meta || null
    };
    const prevPortals = this.state.couplePortals;
    let updatedPortal = null;
    this.state.couplePortals = this.state.couplePortals.map((p) => {
      if (p.slug !== slug) return p;
      updatedPortal = {
        ...p,
        customLinks: [newItem, ...p.customLinks],
        updatedAt: today
      };
      return updatedPortal;
    });
    this.notify();

    if (isSupabaseConfigured) {
      if (this.userId && updatedPortal) {
        const { error } = await supabase
          .from('couple_portals')
          .update({ custom_links: updatedPortal.customLinks })
          .eq('id', updatedPortal.id);
        if (error) {
          this.state.couplePortals = prevPortals;
          this.notify();
          this.toast(error.message || 'Could not save song link.');
          return { error: error.message || 'Could not save song link.' };
        }
      } else {
        const savedPin = this.getSavedCouplePin(slug);
        if (!savedPin) {
          this.state.couplePortals = prevPortals;
          this.notify();
          const err = 'Portal PIN session expired. Please re-enter PIN.';
          this.toast(err);
          return { error: err };
        }
        const res = await mutatePublicCoupleRpc(slug, savedPin, 'add_custom_link', newItem);
        if (!res?.ok) {
          this.state.couplePortals = prevPortals;
          this.notify();
          const errMsg = res?.error || 'Could not save song link.';
          this.toast(errMsg);
          return { error: errMsg };
        }
      }
    }

    this.broadcastRealtimePulse('portal_updated', { slug });
    this.toast('Song link added and synced with editor.');
    return { ok: true, item: newItem };
  }

  findDuplicateTrack(candidate, excludeId = null) {
    const norm = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const candTitle = norm(candidate.title);
    const candArtist = norm(candidate.artist);
    const candUrls = new Set(this.getTrackUrls(candidate));

    for (const existing of this.state.tracks) {
      if (excludeId && existing.id === excludeId) continue;
      const exTitle = norm(existing.title);
      const exArtist = norm(existing.artist);
      if (candTitle && exTitle && candTitle === exTitle) {
        if (!candArtist || !exArtist || candArtist === exArtist) {
          return {
            existing,
            reason: exArtist ? `same song ("${existing.title}" by ${existing.artist})` : `same track name ("${existing.title}")`
          };
        }
      }
      const exUrls = this.getTrackUrls(existing);
      const matchedUrl = exUrls.find((u) => candUrls.has(u));
      if (matchedUrl) {
        return { existing, reason: 'same track link' };
      }
    }
    return null;
  }

  async fetchDiscoveryQueue() {
    if (!isSupabaseConfigured || !this.userId || !this.isCurator()) return { items: [] };
    const sessionCheck = await ensureFreshSession();
    if (!sessionCheck.ok) return { error: 'Session expired.' };
    this.session = sessionCheck.session;
    const { data, error } = await supabase
      .from('discovery_queue')
      .select('*')
      .eq('status', 'pending')
      .order('batch_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) return { error: error.message || 'Failed to load Daily Discovery queue.' };
    this.state.discoveryQueue = Array.isArray(data) ? data : [];
    this.notify({ backgroundSync: true });
    return { items: this.state.discoveryQueue };
  }

  async dismissDiscoveryItem(id) {
    if (!id || !isSupabaseConfigured || !this.isCurator()) return { error: 'Unauthorized.' };
    const prev = this.state.discoveryQueue || [];
    this.state.discoveryQueue = prev.filter((it) => it.id !== id);
    this.notify();
    const { error } = await supabase
      .from('discovery_queue')
      .update({
        status: 'dismissed',
        reviewed_by: this.userId || null,
        reviewed_at: new Date().toISOString()
      })
      .eq('id', id);
    if (error) {
      this.state.discoveryQueue = prev;
      this.notify();
      return { error: error.message || 'Could not dismiss discovery track.' };
    }
    return { ok: true };
  }

  async dismissAllPendingDiscovery() {
    if (!isSupabaseConfigured || !this.isCurator()) return { error: 'Unauthorized.' };
    const prev = this.state.discoveryQueue || [];
    if (!prev.length) return { ok: true, dismissedCount: 0 };
    this.state.discoveryQueue = [];
    this.notify();
    const { error } = await supabase
      .from('discovery_queue')
      .update({
        status: 'dismissed',
        reviewed_by: this.userId || null,
        reviewed_at: new Date().toISOString()
      })
      .eq('status', 'pending');
    if (error) {
      this.state.discoveryQueue = prev;
      this.notify();
      return { error: error.message || 'Could not dismiss pending discovery tracks.' };
    }
    return { ok: true, dismissedCount: prev.length };
  }

  async approveDiscoveryItem(id, publishedTrackId = null) {
    if (!id || !isSupabaseConfigured || !this.isCurator()) return { ok: true };
    const prev = this.state.discoveryQueue || [];
    this.state.discoveryQueue = prev.filter((it) => it.id !== id);
    this.notify();
    const patch = {
      status: 'approved',
      reviewed_by: this.userId || null,
      reviewed_at: new Date().toISOString()
    };
    if (publishedTrackId) patch.published_track_id = publishedTrackId;
    const { error } = await supabase
      .from('discovery_queue')
      .update(patch)
      .eq('id', id);
    if (error) {
      console.warn('[WedHub approveDiscoveryItem]', error);
      return { error: error.message || 'Could not update discovery item status.' };
    }
    return { ok: true };
  }

  async fetchSongRequests() {
    if (!isSupabaseConfigured || !this.userId || !this.isCurator()) return { items: [] };
    const sessionCheck = await ensureFreshSession();
    if (!sessionCheck.ok) return { error: 'Session expired.' };
    this.session = sessionCheck.session;
    const res = await fetchSongRequestsDb();
    if (res.error) return { error: res.error };
    this.state.songRequests = Array.isArray(res.items) ? res.items : [];
    this.notify({ backgroundSync: true });
    return { items: this.state.songRequests };
  }

  async updateSongRequestStatus(id, nextStatus) {
    if (!id || !isSupabaseConfigured || !this.isCurator()) return { error: 'Unauthorized.' };
    const cleanStatus = String(nextStatus || '').trim().toLowerCase();
    if (!['pending', 'added', 'rejected'].includes(cleanStatus)) {
      return { error: 'Invalid status.' };
    }
    const prev = this.state.songRequests || [];
    this.state.songRequests = prev.map((it) => (it.id === id ? { ...it, status: cleanStatus } : it));
    this.notify();
    const sessionCheck = await ensureFreshSession();
    if (!sessionCheck.ok) {
      this.state.songRequests = prev;
      this.notify();
      return { error: 'Session expired — please sign in again.' };
    }
    this.session = sessionCheck.session;
    const res = await updateSongRequestStatusDb(id, cleanStatus);
    if (res.error) {
      this.state.songRequests = prev;
      this.notify();
      return { error: res.error };
    }
    return { ok: true };
  }

  async deleteSongRequest(id) {
    if (!id || !isSupabaseConfigured || !this.isCurator()) return { error: 'Unauthorized.' };
    const prev = this.state.songRequests || [];
    this.state.songRequests = prev.filter((it) => it.id !== id);
    this.notify();
    const sessionCheck = await ensureFreshSession();
    if (!sessionCheck.ok) {
      this.state.songRequests = prev;
      this.notify();
      return { error: 'Session expired — please sign in again.' };
    }
    this.session = sessionCheck.session;
    const res = await deleteSongRequestDb(id);
    if (res.error) {
      this.state.songRequests = prev;
      this.notify();
      return { error: res.error };
    }
    return { ok: true };
  }

  async runDailyDiscoveryNow({ force = true } = {}) {
    if (!this.isCurator()) return { error: 'Curator access required.' };
    const sessionCheck = await ensureFreshSession({ forceRefresh: false });
    if (!sessionCheck.ok || !sessionCheck.session?.access_token) {
      return { error: 'Session expired — please sign in again.' };
    }
    this.session = sessionCheck.session;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 240_000);
    try {
      const res = await fetch('/api/cron/daily-discovery', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionCheck.session.access_token}`
        },
        body: JSON.stringify({ force: Boolean(force) }),
        signal: controller.signal
      });
      const data = await res.json().catch(() => null);
      await this.fetchDiscoveryQueue().catch(() => {});
      if (!res.ok || !data?.ok) {
        const fallbackErr =
          res.status === 504
            ? 'Daily Discovery timed out on the server (HTTP 504) — try again to continue.'
            : `Daily discovery failed (HTTP ${res.status}).`;
        return {
          ...(data && typeof data === 'object' ? data : {}),
          ok: false,
          status: res.status,
          timedOut: Boolean(data?.timedOut || res.status === 504),
          error: data?.error || fallbackErr
        };
      }
      return data;
    } catch (err) {
      await this.fetchDiscoveryQueue().catch(() => {});
      const isAbort = err?.name === 'AbortError' || /abort/i.test(err?.message || '');
      return {
        ok: false,
        timedOut: isAbort,
        error: isAbort
          ? 'Discovery request timed out after 240s — any tracks already saved were refreshed in your queue.'
          : err?.message || 'Could not reach Daily Discovery service.'
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async curateNewTrack(trackData) {
    const primaryUrl = normalizeMediaUrl(trackData.url || '');
    const normalizedObj = {
      title: (trackData.title || '').trim(),
      artist: (trackData.artist || '').trim(),
      url: primaryUrl,
      youtubeUrl: normalizeMediaUrl(trackData.youtubeUrl || '') || (trackData.source === 'YouTube' ? primaryUrl : ''),
      spotifyUrl: normalizeMediaUrl(trackData.spotifyUrl || '') || (trackData.source === 'Spotify' ? primaryUrl : ''),
      soundcloudUrl: normalizeMediaUrl(trackData.soundcloudUrl || '') || (trackData.source === 'SoundCloud' ? primaryUrl : '')
    };

    if (!normalizedObj.title) {
      return { error: 'Track title is required.' };
    }
    if (!normalizedObj.url) {
      return { error: 'Please enter a valid Primary URL.' };
    }

    const dup = this.findDuplicateTrack(normalizedObj);
    if (dup) {
      return { error: `Already in catalogue (${dup.reason}).` };
    }

    let uid = this.userId;
    if (isSupabaseConfigured) {
      const sessionCheck = await ensureFreshSession();
      if (!sessionCheck.ok) {
        const msg = 'Session expired — please sign in again.';
        this.markSessionExpired(msg);
        this.toast(msg);
        return { error: msg, authExpired: true };
      }
      this.session = sessionCheck.session;
      uid = uid || sessionCheck.session?.user?.id || null;
      if (!uid) {
        return { error: 'Your login session is still loading or expired. Please refresh and try again.' };
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const isSfx = trackData.contentType === 'sfx';
    const cleanEvents = splitMultiValue(trackData.events?.length ? trackData.events : trackData.event);
    const cleanFeels = splitMultiValue(trackData.feels?.length ? trackData.feels : trackData.feel);
    const cleanGenres = splitMultiValue(trackData.genres?.length ? trackData.genres : trackData.genre);
    const cleanVocalType = isSfx ? '' : normalizeVocalTypeValue(trackData.vocalType || '');
    const cleanCustomFilters =
      trackData.customFilters && typeof trackData.customFilters === 'object'
        ? { ...trackData.customFilters }
        : {};
    if (isSfx || cleanVocalType === 'Instrumental' || /^n\/?a$/i.test(String(cleanCustomFilters.custom_vocal_gender || ''))) {
      delete cleanCustomFilters.custom_vocal_gender;
    }
    const resolvedDuration = String(trackData.duration ?? '').trim() || (isSfx ? '0:12' : '3:30');
    const resolvedReleaseYear = isSfx ? null : parseReleaseYearInt(trackData.releaseYear ?? trackData.release_year);
    const resolvedYearSource = isSfx
      ? null
      : (trackData.releaseYearSource ?? trackData.release_year_source ?? (resolvedReleaseYear ? 'manual' : null));
    const resolvedYearStatus = isSfx
      ? null
      : (trackData.yearStatus ?? trackData.year_status ?? (resolvedReleaseYear ? 'needs_review' : 'missing'));
    const track = {
      id: genUuid(),
      title: normalizedObj.title,
      artist: (trackData.artist || '').trim(),
      duration: resolvedDuration,
      lengthBucket: durationToLengthBucket(resolvedDuration) || trackData.lengthBucket || '',
      year: resolvedReleaseYear || Number(trackData.year) || 2026,
      era: isSfx ? '' : (resolvedReleaseYear ? yearToEraBucket(resolvedReleaseYear) : normalizeEraValue(trackData.era || '')),
      releaseYear: resolvedReleaseYear,
      releaseYearSource: resolvedYearSource,
      yearStatus: resolvedYearStatus,
      spotifyYear: isSfx ? null : parseReleaseYearInt(trackData.spotifyYear ?? trackData.spotify_year),
      spotifyAlbumType: isSfx ? null : (trackData.spotifyAlbumType ?? trackData.spotify_album_type ?? null),
      musicbrainzYear: isSfx ? null : parseReleaseYearInt(trackData.musicbrainzYear ?? trackData.musicbrainz_year),
      itunesYear: isSfx ? null : parseReleaseYearInt(trackData.itunesYear ?? trackData.itunes_year),
      geminiSuggestedYear: isSfx ? null : parseReleaseYearInt(trackData.geminiSuggestedYear ?? trackData.gemini_suggested_year),
      geminiSourceUrl: isSfx ? null : (trackData.geminiSourceUrl ?? trackData.gemini_source_url ?? null),
      geminiReason: isSfx ? null : (trackData.geminiReason ?? trackData.gemini_reason ?? null),
      genre: isSfx ? '' : cleanGenres.join(', '),
      genres: isSfx ? [] : cleanGenres,
      culture: '',
      videoTypes: [],
      pace: isSfx ? '' : trackData.pace || '',
      vocalType: cleanVocalType,
      source: trackData.source || 'Spotify',
      url: normalizedObj.url,
      youtubeUrl: normalizedObj.youtubeUrl,
      spotifyUrl: normalizedObj.spotifyUrl,
      soundcloudUrl: normalizedObj.soundcloudUrl,
      events: isSfx ? [] : cleanEvents,
      feels: isSfx ? [] : cleanFeels,
      language: isSfx ? [] : normalizeLanguages(trackData.languages?.length ? trackData.languages : trackData.language),
      addedAt: today,
      trending: Boolean(trackData.trending),
      bpm: 98,
      notes: (trackData.notes || '').trim(),
      catalogStyle: isSfx
        ? 'both'
        : ['western', 'south_asian', 'both'].includes(trackData.catalogStyle)
        ? trackData.catalogStyle
        : 'both',
      contentType: isSfx ? 'sfx' : 'music',
      sfxCategory: isSfx ? String(trackData.sfxCategory || SFX_CATEGORIES[0] || '').trim() : '',
      customFilters: cleanCustomFilters,
      hiddenTags: parseCommaTags(trackData.hiddenTags)
    };
    const prevTracks = this.state.tracks;
    this.state.tracks = [track, ...prevTracks];
    this.notify();

    if (isSupabaseConfigured) {
      const dbRow = trackToDb(track, uid);
      let { error } = await supabase.from('tracks').insert(dbRow);
      if (error && isAuthExpiredError(error)) {
        const retried = await ensureFreshSession({ forceRefresh: true });
        if (retried.ok) {
          this.session = retried.session;
          ({ error } = await supabase.from('tracks').insert(dbRow));
        }
      }
      if (error) {
        console.warn('[WedHub curateNewTrack]', error);
        this.state.tracks = prevTracks;
        if (isAuthExpiredError(error)) {
          const msg = 'Session expired — please sign in again.';
          this.markSessionExpired(msg);
          this.toast(msg);
          return { error: msg, authExpired: true };
        }
        this.notify();
        const errMsg = error.message || 'Could not save track to database.';
        this.toast(errMsg);
        return { error: errMsg };
      }
      this.broadcastRealtimePulse('catalog_updated', { trackId: track.id });
    }
    return { track };
  }

  async updateTrack(trackId, patch) {
    const dup = this.findDuplicateTrack(patch, trackId);
    if (dup) {
      this.toast(`Duplicate error: ${dup.reason} already exists.`);
      return { error: `Duplicate error: ${dup.reason} already exists.` };
    }
    const prevTracks = this.state.tracks;
    let updatedTrack = null;
    this.state.tracks = prevTracks.map((t) => {
      if (t.id !== trackId) return t;
      const merged = { ...t, ...patch };
      merged.lengthBucket = durationToLengthBucket(merged.duration) || merged.lengthBucket || '';
      if (patch.genres !== undefined || patch.genre !== undefined) {
        const nextGenres = splitMultiValue(patch.genres !== undefined ? patch.genres : patch.genre);
        merged.genres = nextGenres;
        merged.genre = nextGenres.join(', ');
      }
      if (patch.hiddenTags !== undefined) {
        merged.hiddenTags = parseCommaTags(patch.hiddenTags);
      }
      if (merged.contentType === 'sfx') {
        merged.language = [];
      } else {
        merged.language = normalizeLanguages(merged.languages?.length ? merged.languages : merged.language);
      }
      if (merged.contentType !== 'sfx') {
        merged.vocalType = normalizeVocalTypeValue(merged.vocalType || '');
        const cf = merged.customFilters && typeof merged.customFilters === 'object' ? { ...merged.customFilters } : {};
        if (merged.vocalType === 'Instrumental' || /^n\/?a$/i.test(String(cf.custom_vocal_gender || ''))) {
          delete cf.custom_vocal_gender;
        }
        merged.customFilters = cf;
        if (patch.releaseYear !== undefined) {
          const parsedYr = parseReleaseYearInt(patch.releaseYear);
          merged.releaseYear = parsedYr;
          if (parsedYr) merged.era = yearToEraBucket(parsedYr) || merged.era;
        }
      } else {
        merged.releaseYear = null;
        merged.releaseYearSource = null;
        merged.yearStatus = null;
      }
      updatedTrack = merged;
      return updatedTrack;
    });
    this.notify({ playerChanged: this.state.nowPlayingTrackId === trackId });
    if (updatedTrack && isSupabaseConfigured && this.userId) {
      const sessionCheck = await ensureFreshSession();
      if (!sessionCheck.ok) {
        this.state.tracks = prevTracks;
        const msg = 'Session expired — please sign in again.';
        this.markSessionExpired(msg);
        this.toast(msg);
        return { error: msg, authExpired: true };
      }
      this.session = sessionCheck.session;
      const dbPatch = trackToDb(updatedTrack);
      let { error } = await supabase.from('tracks').update(dbPatch).eq('id', trackId);
      if (error && isAuthExpiredError(error)) {
        const retried = await ensureFreshSession({ forceRefresh: true });
        if (retried.ok) {
          this.session = retried.session;
          ({ error } = await supabase.from('tracks').update(dbPatch).eq('id', trackId));
        }
      }
      if (error) {
        console.warn('[WedHub updateTrack]', error);
        this.state.tracks = prevTracks;
        if (isAuthExpiredError(error)) {
          const msg = 'Session expired — please sign in again.';
          this.markSessionExpired(msg);
          this.toast(msg);
          return { error: msg, authExpired: true };
        }
        this.notify({ playerChanged: this.state.nowPlayingTrackId === trackId });
        const errMsg = error.message || 'Could not update track in database.';
        this.toast(errMsg);
        return { error: errMsg };
      }
      this.broadcastRealtimePulse('catalog_updated', { trackId });
    }
    this.toast(`Updated "${patch.title || 'track'}" across catalogue.`);
    return { ok: true };
  }

  async saveManualReleaseYear(trackId, rawYear) {
    const parsedYear = parseReleaseYearInt(rawYear);
    if (!parsedYear) {
      const msg = 'Enter a valid 4-digit release year (1900–2027).';
      this.toast(msg);
      return { error: msg };
    }
    const target = this.state.tracks.find((t) => t.id === trackId);
    if (!target || target.contentType === 'sfx') {
      return { error: 'Music track not found.' };
    }
    const prevTracks = this.state.tracks;
    const derivedEra = yearToEraBucket(parsedYear) || target.era || '';
    this.state.tracks = prevTracks.map((t) =>
      t.id === trackId
        ? {
            ...t,
            releaseYear: parsedYear,
            releaseYearSource: 'manual',
            yearStatus: 'verified',
            era: derivedEra
          }
        : t
    );
    this.notify();

    if (isSupabaseConfigured && this.userId) {
      const sessionCheck = await ensureFreshSession();
      if (!sessionCheck.ok) {
        this.state.tracks = prevTracks;
        const msg = 'Session expired — please sign in again.';
        this.markSessionExpired(msg);
        this.toast(msg);
        return { error: msg, authExpired: true };
      }
      this.session = sessionCheck.session;
      const patch = {
        release_year: parsedYear,
        release_year_source: 'manual',
        year_status: 'verified',
        era: derivedEra
      };
      let { error } = await supabase.from('tracks').update(patch).eq('id', trackId);
      if (error && isAuthExpiredError(error)) {
        const retried = await ensureFreshSession({ forceRefresh: true });
        if (retried.ok) {
          this.session = retried.session;
          ({ error } = await supabase.from('tracks').update(patch).eq('id', trackId));
        }
      }
      if (error) {
        this.state.tracks = prevTracks;
        this.notify();
        const errMsg = error.message || 'Could not save release year.';
        this.toast(errMsg);
        return { error: errMsg };
      }
      this.broadcastRealtimePulse('catalog_updated', { trackId });
    }
    this.toast(`Verified release year: ${parsedYear}`);
    return { ok: true, releaseYear: parsedYear };
  }

  removeTrack(trackId) {
    const target = this.state.tracks.find((t) => t.id === trackId);
    this.state.tracks = this.state.tracks.filter((t) => t.id !== trackId);
    this.state.likedTrackIds = this.state.likedTrackIds.filter((id) => id !== trackId);
    this.state.playlists = this.state.playlists.map((pl) => ({
      ...pl,
      trackIds: pl.trackIds.filter((id) => id !== trackId)
    }));
    this.state.prebuiltPlaylists = this.state.prebuiltPlaylists.map((pl) => {
      const nextIds = pl.trackIds.filter((id) => id !== trackId);
      return { ...pl, trackIds: nextIds, subtitle: `Curated by WedHub · ${nextIds.length} tracks` };
    });
    this.state.couplePortals = this.state.couplePortals.map((cp) => ({
      ...cp,
      wishlistTrackIds: cp.wishlistTrackIds.filter((id) => id !== trackId),
      proposedTracks: (cp.proposedTracks || []).filter((item) => item.trackId !== trackId)
    }));
    const playerClosed = this.state.nowPlayingTrackId === trackId;
    if (playerClosed) this.state.nowPlayingTrackId = null;
    this.notify({ playerChanged: playerClosed });
    this.toast(`Removed "${target?.title || 'track'}" from catalogue.`);
    this.persist((sb) => sb.from('tracks').delete().eq('id', trackId));
    this.broadcastRealtimePulse('catalog_updated', { trackId });
  }

  curatePrebuiltPlaylist({ title, tag, thumbnail, catalogStyle = 'both', trackIds = [] }) {
    if (!this.isWedHubAdmin()) {
      this.toast('Only WedHub Admin can create new Handcrafted playlists.');
      return { error: 'Only WedHub Admin can create new Handcrafted playlists.' };
    }
    const gradients = [
      'linear-gradient(135deg, #2d4c54 0%, #6396a3 55%, #18292e 100%)',
      'linear-gradient(135deg, #5e3852 0%, #9c5b82 55%, #2b1625 100%)'
    ];
    const cleanStyle = ['western', 'south_asian', 'both'].includes(catalogStyle) ? catalogStyle : 'both';
    const playlist = {
      id: genUuid(),
      title: title.trim(),
      subtitle: `Curated by WedHub · ${trackIds.length} tracks`,
      thumbnail: thumbnail || '/assets/thumbnails/ev-teaser.jpg',
      gradient: gradients[this.state.prebuiltPlaylists.length % gradients.length],
      tag: tag.toUpperCase(),
      catalogStyle: cleanStyle,
      trackIds
    };
    this.state.prebuiltPlaylists = [playlist, ...this.state.prebuiltPlaylists];
    this.notify();
    this.toast(`Published handcrafted playlist "${playlist.title}".`);

    if (this.userId) {
      (async () => {
        let finalThumb = playlist.thumbnail;
        if (playlist.thumbnail.startsWith('data:')) {
          const uploaded = await uploadThumbnailDataUrl(playlist.thumbnail, 'prebuilt');
          if (uploaded && typeof uploaded === 'object' && uploaded.error) {
            this.toast(`Image upload failed: ${uploaded.error}`);
            return;
          }
          finalThumb = uploaded || '/assets/thumbnails/ev-teaser.jpg';
        }
        if (finalThumb !== playlist.thumbnail) {
          this.state.prebuiltPlaylists = this.state.prebuiltPlaylists.map((p) =>
            p.id === playlist.id ? { ...p, thumbnail: finalThumb } : p
          );
          this.notify();
        }
        await supabase.from('prebuilt_playlists').insert({
          id: playlist.id,
          title: playlist.title,
          tag: playlist.tag,
          catalog_style: cleanStyle,
          thumbnail: finalThumb,
          track_ids: playlist.trackIds
        });
      })().catch(() => {});
    }
    return { playlist };
  }

  isTrackInPrebuiltPlaylist(playlistId, trackId) {
    const pl = this.state.prebuiltPlaylists.find((p) => p.id === playlistId);
    return Boolean(pl && pl.trackIds.includes(trackId));
  }

  addTrackToPrebuiltPlaylist(playlistId, trackId, { allowRepeat = false } = {}) {
    const already = this.isTrackInPrebuiltPlaylist(playlistId, trackId);
    if (already && !allowRepeat) {
      return { duplicate: true };
    }
    let nextIds = [];
    this.state.prebuiltPlaylists = this.state.prebuiltPlaylists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      nextIds = [...pl.trackIds, trackId];
      return { ...pl, trackIds: nextIds, subtitle: `Curated by WedHub · ${nextIds.length} tracks` };
    });
    this.notify();
    this.toast(already ? 'Added track again to handcrafted playlist.' : 'Added track to handcrafted playlist.');
    this.persist((sb) => sb.from('prebuilt_playlists').update({ track_ids: nextIds }).eq('id', playlistId));
    return { added: true };
  }

  removeTrackFromPrebuiltPlaylist(playlistId, trackId) {
    let nextIds = [];
    this.state.prebuiltPlaylists = this.state.prebuiltPlaylists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const idx = pl.trackIds.indexOf(trackId);
      if (idx === -1) return pl;
      nextIds = [...pl.trackIds];
      nextIds.splice(idx, 1);
      return { ...pl, trackIds: nextIds, subtitle: `Curated by WedHub · ${nextIds.length} tracks` };
    });
    this.notify();
    this.persist((sb) => sb.from('prebuilt_playlists').update({ track_ids: nextIds }).eq('id', playlistId));
  }

  updatePrebuiltPlaylist(playlistId, { title, tag, thumbnail, catalogStyle }) {
    if (!this.isWedHubAdmin()) {
      this.toast('Only WedHub Admin can edit Handcrafted playlist details or thumbnails.');
      return false;
    }
    let updatedPl = null;
    this.state.prebuiltPlaylists = this.state.prebuiltPlaylists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      updatedPl = {
        ...pl,
        title: title ? title.trim() : pl.title,
        tag: tag ? tag.trim().toUpperCase() : pl.tag,
        catalogStyle: ['western', 'south_asian', 'both'].includes(catalogStyle)
          ? catalogStyle
          : pl.catalogStyle || 'both',
        thumbnail: thumbnail || pl.thumbnail,
        subtitle: `Curated by WedHub · ${pl.trackIds.length} tracks`
      };
      return updatedPl;
    });
    this.notify();
    if (updatedPl) {
      this.toast('Handcrafted playlist updated & synced everywhere.');
      if (this.userId) {
        (async () => {
          let finalThumb = updatedPl.thumbnail;
          if (updatedPl.thumbnail.startsWith('data:')) {
            const uploaded = await uploadThumbnailDataUrl(updatedPl.thumbnail, 'prebuilt');
            if (uploaded && typeof uploaded === 'object' && uploaded.error) {
              this.toast(`Image upload failed: ${uploaded.error}`);
              return;
            }
            finalThumb = uploaded || updatedPl.thumbnail;
            this.state.prebuiltPlaylists = this.state.prebuiltPlaylists.map((p) =>
              p.id === playlistId ? { ...p, thumbnail: finalThumb } : p
            );
            this.notify();
          }
          await supabase
            .from('prebuilt_playlists')
            .update({
              title: updatedPl.title,
              tag: updatedPl.tag,
              catalog_style: updatedPl.catalogStyle,
              thumbnail: finalThumb
            })
            .eq('id', playlistId);
        })().catch(() => {});
      }
    }
    return Boolean(updatedPl);
  }

  deletePrebuiltPlaylist(playlistId) {
    if (!this.isWedHubAdmin()) return;
    this.state.prebuiltPlaylists = this.state.prebuiltPlaylists.filter((pl) => pl.id !== playlistId);
    this.notify();
    this.toast('Handcrafted playlist removed.');
    this.persist((sb) => sb.from('prebuilt_playlists').delete().eq('id', playlistId));
  }

  _syncMusicEventFilterSection() {
    const seen = new Set();
    const eventNames = [];
    (this.state.taxonomies.events || []).forEach((e) => {
      const clean = normalizeEventLabel(e?.id || '');
      const lower = clean.toLowerCase();
      if (clean && !seen.has(lower)) {
        seen.add(lower);
        eventNames.push(clean);
      }
    });
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    let updatedSec = null;
    this.state.filterSections = sections.map((sec) => {
      if (sec.contentType === 'music' && sec.key === 'event') {
        updatedSec = { ...sec, options: eventNames };
        return updatedSec;
      }
      return sec;
    });
    this.globalFilterSections = JSON.parse(JSON.stringify(this.state.filterSections));
    return updatedSec;
  }

  _updateSectionOptionsAndSync(contentType, key, nextOptions, { oldVal = null, newVal = null } = {}) {
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    let targetSec = null;
    this.state.filterSections = sections.map((sec) => {
      if (sec.contentType === cleanType && sec.key === key) {
        targetSec = { ...sec, options: [...nextOptions] };
        return targetSec;
      }
      return sec;
    });
    if (!targetSec) return null;

    // Sync built-in taxonomies for backwards compatibility
    const taxKey = BUILTIN_TAX_KEY_MAP[cleanType]?.[key];
    if (taxKey && taxKey !== 'events') {
      if (!(cleanType === 'sfx' && key === 'source' && sections.some((m) => m.contentType === 'music' && m.key === 'source'))) {
        this.state.taxonomies = {
          ...this.state.taxonomies,
          [taxKey]: [...nextOptions]
        };
      }
    }

    // Rename value on existing tracks when editing an option label
    const affectedTracks = [];
    if (oldVal && newVal && oldVal !== newVal) {
      const arrayPropMap = { feel: 'feels', language: 'language', videoType: 'videoTypes' };
      const scalarPropMap = {
        genre: 'genre',
        culture: 'culture',
        pace: 'pace',
        releaseYear: 'releaseYear',
        era: 'era',
        vocalType: 'vocalType',
        lengthBucket: 'lengthBucket',
        source: 'source',
        sfxCategory: 'sfxCategory'
      };
      this.state.tracks = this.state.tracks.map((t) => {
        const tType = t.contentType === 'sfx' ? 'sfx' : 'music';
        if (tType !== cleanType) return t;
        let changed = false;
        let nextTrack = t;
        if (!targetSec.isBuiltin) {
          const cf = { ...(t.customFilters || {}) };
          if (Array.isArray(cf[key]) && cf[key].includes(oldVal)) {
            cf[key] = Array.from(new Set(cf[key].map((v) => (v === oldVal ? newVal : v))));
            nextTrack = { ...nextTrack, customFilters: cf };
            changed = true;
          } else if (cf[key] === oldVal) {
            cf[key] = newVal;
            nextTrack = { ...nextTrack, customFilters: cf };
            changed = true;
          }
        } else if (arrayPropMap[key]) {
          const prop = arrayPropMap[key];
          if (Array.isArray(t[prop]) && t[prop].includes(oldVal)) {
            nextTrack = {
              ...nextTrack,
              [prop]: Array.from(new Set(t[prop].map((v) => (v === oldVal ? newVal : v))))
            };
            changed = true;
          }
        } else if (key === 'genre') {
          const existingGenres = splitMultiValue(t.genres?.length ? t.genres : t.genre);
          if (existingGenres.includes(oldVal)) {
            const nextGenres = Array.from(new Set(existingGenres.map((v) => (v === oldVal ? newVal : v))));
            nextTrack = { ...nextTrack, genre: nextGenres.join(', '), genres: nextGenres };
            changed = true;
          }
        } else if (scalarPropMap[key]) {
          const prop = scalarPropMap[key];
          if (t[prop] === oldVal) {
            nextTrack = { ...nextTrack, [prop]: newVal };
            changed = true;
          }
        }
        if (changed) affectedTracks.push(nextTrack);
        return nextTrack;
      });
    }

    this.globalTaxonomies = JSON.parse(JSON.stringify(this.state.taxonomies));
    this.globalFilterSections = JSON.parse(JSON.stringify(this.state.filterSections));
    this.notify();
    this.persist(() => upsertFilterSectionDb(targetSec));
    if (taxKey && taxKey !== 'events') {
      this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
    }
    if (affectedTracks.length && this.userId) {
      affectedTracks.forEach((tr) => {
        this.persist((sb) => sb.from('tracks').update(trackToDb(tr)).eq('id', tr.id));
      });
    }
    return targetSec;
  }

  renameFilterSection(contentType, key, newLabel) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    const cleanLabel = String(newLabel || '').trim();
    if (!cleanLabel) return { error: 'Filter label cannot be empty.' };
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    let updatedSec = null;
    this.state.filterSections = sections.map((sec) => {
      if (sec.contentType === cleanType && sec.key === key) {
        updatedSec = { ...sec, label: cleanLabel };
        return updatedSec;
      }
      return sec;
    });
    if (!updatedSec) return { error: 'Filter section not found.' };
    this.globalFilterSections = JSON.parse(JSON.stringify(this.state.filterSections));
    this.notify();
    this.toast(`Renamed filter section to "${cleanLabel}".`);
    this.persist(() => upsertFilterSectionDb(updatedSec));
    return { ok: true };
  }

  toggleFilterSectionVisibility(contentType, key) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    let updatedSec = null;
    this.state.filterSections = sections.map((sec) => {
      if (sec.contentType === cleanType && sec.key === key) {
        updatedSec = { ...sec, isVisible: !sec.isVisible };
        return updatedSec;
      }
      return sec;
    });
    if (!updatedSec) return { error: 'Filter section not found.' };
    if (!updatedSec.isVisible && this.state.filters?.[key]) {
      this.state.filters = { ...this.state.filters, [key]: '' };
    }
    this.globalFilterSections = JSON.parse(JSON.stringify(this.state.filterSections));
    this.notify();
    this.toast(updatedSec.isVisible ? `Shown "${updatedSec.label}" filter.` : `Hidden "${updatedSec.label}" filter.`);
    this.persist(() => upsertFilterSectionDb(updatedSec));
    return { ok: true, isVisible: updatedSec.isVisible };
  }

  addCustomFilterSection(contentType, label, rawOptions = '') {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const cleanLabel = String(label || '').trim();
    if (!cleanLabel) return { error: 'Filter section name is required.' };
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    const existingForType = sections.filter((s) => s.contentType === cleanType);
    if (existingForType.some((s) => s.label.toLowerCase() === cleanLabel.toLowerCase())) {
      this.toast(`A "${cleanLabel}" filter section already exists.`);
      return { error: 'Duplicate filter section name.' };
    }
    const baseSlug = slugifyPart(cleanLabel, 'custom').replace(/-/g, '_');
    const usedKeys = new Set(existingForType.map((s) => s.key.toLowerCase()));
    let nextKey = `custom_${baseSlug}`;
    let counter = 2;
    while (usedKeys.has(nextKey.toLowerCase())) {
      nextKey = `custom_${baseSlug}_${counter}`;
      counter += 1;
    }
    const maxOrder = existingForType.reduce((acc, s) => Math.max(acc, Number(s.sortOrder) || 0), 0);
    const options = Array.from(
      new Set(
        String(rawOptions || '')
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean)
      )
    );
    const newSec = {
      id: genUuid(),
      key: nextKey,
      label: cleanLabel,
      contentType: cleanType,
      isVisible: true,
      isBuiltin: false,
      sortOrder: maxOrder + 1,
      options
    };
    this.state.filterSections = [...sections, newSec];
    this.globalFilterSections = JSON.parse(JSON.stringify(this.state.filterSections));
    this.notify();
    this.toast(`Added "${cleanLabel}" filter section.`);
    this.persist(() => upsertFilterSectionDb(newSec));
    return { ok: true, section: newSec };
  }

  deleteCustomFilterSection(contentType, key) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    const target = sections.find((s) => s.contentType === cleanType && s.key === key);
    if (!target) return { error: 'Filter section not found.' };
    if (target.isBuiltin) {
      this.toast('Built-in filters can be hidden or renamed, not deleted.');
      return { error: 'Built-in filters cannot be deleted.' };
    }
    this.state.filterSections = sections.filter((s) => !(s.contentType === cleanType && s.key === key));
    if (this.state.filters?.[key]) {
      this.state.filters = { ...this.state.filters, [key]: '' };
    }
    this.globalFilterSections = JSON.parse(JSON.stringify(this.state.filterSections));
    this.notify();
    this.toast(`Deleted custom filter "${target.label}".`);
    this.persist(() => deleteFilterSectionDb(cleanType, key));
    return { ok: true };
  }

  async addFilterOption(contentType, key, rawValue) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const val = String(rawValue || '').trim();
    if (!val) return { error: 'Option cannot be empty.' };
    if (cleanType === 'music' && key === 'event') {
      return this.addEventCard({ id: val });
    }
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    const sec = sections.find((s) => s.contentType === cleanType && s.key === key);
    if (!sec) return { error: 'Filter section not found.' };
    if ((sec.options || []).some((opt) => opt.toLowerCase() === val.toLowerCase())) {
      this.toast(`"${val}" already exists in ${sec.label}.`);
      return { error: 'Duplicate option.' };
    }
    this._updateSectionOptionsAndSync(cleanType, key, [...(sec.options || []), val]);
    this.toast(`Added "${val}" to ${sec.label}.`);
    return { ok: true };
  }

  async editFilterOption(contentType, key, oldValue, rawNewValue) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const nextVal = String(rawNewValue || '').trim();
    if (!nextVal) return { error: 'Option cannot be empty.' };
    if (cleanType === 'music' && key === 'event') {
      return this.updateEventCard(oldValue, { id: nextVal });
    }
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    const sec = sections.find((s) => s.contentType === cleanType && s.key === key);
    if (!sec) return { error: 'Filter section not found.' };
    const duplicate =
      nextVal.toLowerCase() !== String(oldValue || '').toLowerCase() &&
      (sec.options || []).some((opt) => opt.toLowerCase() === nextVal.toLowerCase());
    if (duplicate) {
      this.toast(`"${nextVal}" already exists in ${sec.label}.`);
      return { error: 'Duplicate option.' };
    }
    const nextOptions = (sec.options || []).map((opt) => (opt === oldValue ? nextVal : opt));
    this._updateSectionOptionsAndSync(cleanType, key, nextOptions, { oldVal: oldValue, newVal: nextVal });
    this.toast(`Renamed "${oldValue}" to "${nextVal}".`);
    return { ok: true };
  }

  removeFilterOption(contentType, key, value) {
    if (!this.isWedHubAdmin()) return;
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    if (cleanType === 'music' && key === 'event') {
      this.removeEventCard(value);
      return;
    }
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    const sec = sections.find((s) => s.contentType === cleanType && s.key === key);
    if (!sec) return;
    const nextOptions = (sec.options || []).filter((opt) => opt !== value);
    this._updateSectionOptionsAndSync(cleanType, key, nextOptions);
    this.toast(`Removed "${value}" from ${sec.label}.`);
  }

  reorderFilterOption(contentType, key, fromIndex, toIndex) {
    if (!this.isWedHubAdmin()) return;
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const sections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    const sec = sections.find((s) => s.contentType === cleanType && s.key === key);
    if (!sec) return;
    const list = [...(sec.options || [])];
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= list.length ||
      toIndex >= list.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    this._updateSectionOptionsAndSync(cleanType, key, list);
  }

  _applySectionOrder(cleanType, orderedForType, allSections) {
    const updatedTypeSections = orderedForType.map((sec, idx) => ({
      ...sec,
      sortOrder: idx + 1
    }));
    const otherSections = allSections.filter((s) => s.contentType !== cleanType);
    this.state.filterSections =
      cleanType === 'music' ? [...updatedTypeSections, ...otherSections] : [...otherSections, ...updatedTypeSections];
    this.globalFilterSections = JSON.parse(JSON.stringify(this.state.filterSections));
    this.notify();
    this.toast('Filter order updated & saved.');
    this.persist(() => upsertFilterSectionsBatchDb(updatedTypeSections));
  }

  moveFilterSection(contentType, key, dir) {
    if (!this.isWedHubAdmin()) return;
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const allSections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    const forType = allSections.filter((s) => s.contentType === cleanType);
    const idx = forType.findIndex((s) => s.key === key);
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= forType.length) return;
    const nextList = [...forType];
    const [moved] = nextList.splice(idx, 1);
    nextList.splice(targetIdx, 0, moved);
    this._applySectionOrder(cleanType, nextList, allSections);
  }

  reorderFilterSectionByKey(contentType, dragKey, targetKey) {
    if (!this.isWedHubAdmin()) return;
    if (!dragKey || !targetKey || dragKey === targetKey) return;
    const cleanType = contentType === 'sfx' ? 'sfx' : 'music';
    const allSections = normalizeFilterSections(this.state.filterSections || [], this.state.taxonomies);
    const forType = allSections.filter((s) => s.contentType === cleanType);
    const fromIdx = forType.findIndex((s) => s.key === dragKey);
    const toIdx = forType.findIndex((s) => s.key === targetKey);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const nextList = [...forType];
    const [moved] = nextList.splice(fromIdx, 1);
    nextList.splice(toIdx, 0, moved);
    this._applySectionOrder(cleanType, nextList, allSections);
  }

  addTaxonomyItem(key, value) {
    if (!this.isWedHubAdmin()) return;
    const val = value.trim();
    if (!val) return;
    const list = this.state.taxonomies[key] || [];
    if (!list.includes(val)) {
      this.state.taxonomies[key] = [...list, val];
      const musicMatch = Object.entries(BUILTIN_TAX_KEY_MAP.music).find(([, tk]) => tk === key)?.[0];
      if (musicMatch) {
        this._updateSectionOptionsAndSync('music', musicMatch, this.state.taxonomies[key]);
      } else {
        this.notify();
        this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
      }
      this.toast(`Added "${val}" to filters.`);
    }
  }

  removeTaxonomyItem(key, value) {
    if (!this.isWedHubAdmin()) return;
    const list = this.state.taxonomies[key] || [];
    this.state.taxonomies[key] = list.filter((v) => v !== value);
    const musicMatch = Object.entries(BUILTIN_TAX_KEY_MAP.music).find(([, tk]) => tk === key)?.[0];
    if (musicMatch) {
      this._updateSectionOptionsAndSync('music', musicMatch, this.state.taxonomies[key]);
    } else {
      this.notify();
      this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
    }
    this.toast(`Removed "${value}" from filters.`);
  }

  moveTaxonomyItem(key, index, dir) {
    if (!this.isWedHubAdmin()) return;
    const list = [...(this.state.taxonomies[key] || [])];
    const target = index + dir;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    this.state.taxonomies[key] = list;
    this.notify();
    this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
  }

  reorderTaxonomyItem(key, fromIndex, toIndex) {
    if (!this.isWedHubAdmin()) return;
    const list = [...(this.state.taxonomies[key] || [])];
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= list.length ||
      toIndex >= list.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    this.state.taxonomies[key] = list;
    const musicMatch = Object.entries(BUILTIN_TAX_KEY_MAP.music).find(([, tk]) => tk === key)?.[0];
    if (musicMatch) {
      this._updateSectionOptionsAndSync('music', musicMatch, this.state.taxonomies[key]);
    } else {
      this.notify();
      this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
    }
  }

  _findEventCollision(cleanId, targetStyle, exclude = null) {
    const cleanLower = String(cleanId || '').trim().toLowerCase();
    const styleLabel = (s) => (s === 'south_asian' ? 'Indian' : s === 'western' ? 'Western' : 'Both');
    const exIdLower = exclude ? String(exclude.id || '').trim().toLowerCase() : '';
    const exStyle = exclude?.catalogStyle || '';

    for (const ev of this.state.taxonomies.events || []) {
      const evIdLower = String(ev.id || '').trim().toLowerCase();
      const evStyle = ev.catalogStyle || 'both';
      if (exclude && evIdLower === exIdLower && evStyle === exStyle) continue;
      if (evIdLower !== cleanLower) continue;
      if (evStyle === targetStyle) {
        return `"${cleanId}" already exists under ${styleLabel(targetStyle)} focus.`;
      }
      if (targetStyle === 'both') {
        return `"${cleanId}" already exists under ${styleLabel(evStyle)} — edit or remove it before setting focus to Both.`;
      }
      if (evStyle === 'both') {
        return `"${cleanId}" already exists under Both focus — edit that event instead of adding a duplicate.`;
      }
    }
    return '';
  }

  async addEventCard({ id, subtitle, thumbnail, catalogStyle = 'both' }) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    const cleanId = normalizeEventLabel(id);
    if (!cleanId) return { error: 'Event name required.' };
    const cleanStyle = ['western', 'south_asian', 'both'].includes(catalogStyle) ? catalogStyle : 'both';
    const conflictErr = this._findEventCollision(cleanId, cleanStyle);
    if (conflictErr) {
      this.toast(conflictErr);
      return { error: conflictErr };
    }
    let finalThumb = String(thumbnail || '').trim() || '/assets/thumbnails/ev-teaser.jpg';
    if (finalThumb.startsWith('data:')) {
      if (this.userId) {
        const uploaded = await uploadThumbnailDataUrl(finalThumb, 'events');
        if (uploaded && typeof uploaded === 'object' && uploaded.error) {
          this.toast(`Image upload failed: ${uploaded.error}`);
          return { error: uploaded.error };
        }
        finalThumb = uploaded || '/assets/thumbnails/ev-teaser.jpg';
      }
    }
    this.state.taxonomies.events = [
      ...this.state.taxonomies.events,
      {
        id: cleanId,
        label: cleanId.toUpperCase(),
        thumbnail: finalThumb,
        gradient: 'linear-gradient(135deg, #323643 0%, #68738d 52%, #171921 100%)',
        subtitle: (subtitle || '').trim(),
        catalogStyle: cleanStyle
      }
    ];
    const updatedEventSec = this._syncMusicEventFilterSection();
    this.notify();
    this.toast(`Added event "${cleanId}".`);
    await this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
    if (updatedEventSec) {
      this.persist(() => upsertFilterSectionDb(updatedEventSec));
    }
    return { ok: true };
  }

  async updateEventCard(oldTarget, { id, subtitle, thumbnail, catalogStyle }) {
    if (!this.isWedHubAdmin()) return { error: 'WedHub Admin only.' };
    const cleanId = normalizeEventLabel(id);
    if (!cleanId) return { error: 'Event name required.' };
    const oldId = typeof oldTarget === 'object' && oldTarget ? String(oldTarget.id || '') : String(oldTarget || '');
    const oldStyle = typeof oldTarget === 'object' && oldTarget && oldTarget.catalogStyle ? oldTarget.catalogStyle : '';
    const existingList = this.state.taxonomies.events.filter(
      (e) => e.id === oldId && (!oldStyle || (e.catalogStyle || 'both') === oldStyle)
    );
    const existing = existingList[0];
    if (!existing) return { error: 'Event not found.' };
    if (!oldStyle && existingList.length > 1) {
      for (const item of existingList) {
        const collision = this._findEventCollision(cleanId, item.catalogStyle || 'both', {
          id: item.id,
          catalogStyle: item.catalogStyle || 'both'
        });
        if (collision) {
          this.toast(collision);
          return { error: collision };
        }
      }
      this.state.taxonomies.events = this.state.taxonomies.events.map((e) =>
        e.id === oldId
          ? {
              ...e,
              id: cleanId,
              label: cleanId.toUpperCase()
            }
          : e
      );
      const affectedTracks = [];
      if (cleanId !== existing.id) {
        this.state.tracks = this.state.tracks.map((t) => {
          if (!Array.isArray(t.events) || !t.events.includes(existing.id)) return t;
          const nextEvents = Array.from(new Set(t.events.map((ev) => (ev === existing.id ? cleanId : ev))));
          const updated = { ...t, events: nextEvents };
          affectedTracks.push(updated);
          return updated;
        });
      }
      const updatedEventSec = this._syncMusicEventFilterSection();
      this.notify();
      this.toast(`Updated event "${cleanId}".`);
      await this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
      if (updatedEventSec) {
        this.persist(() => upsertFilterSectionDb(updatedEventSec));
      }
      if (affectedTracks.length && this.userId) {
        for (const tr of affectedTracks) {
          await supabase.from('tracks').update({ events: tr.events }).eq('id', tr.id);
        }
      }
      return { ok: true };
    }
    const cleanStyle = ['western', 'south_asian', 'both'].includes(catalogStyle)
      ? catalogStyle
      : existing.catalogStyle || 'both';
    const conflictErr = this._findEventCollision(cleanId, cleanStyle, {
      id: existing.id,
      catalogStyle: existing.catalogStyle || 'both'
    });
    if (conflictErr) {
      this.toast(conflictErr);
      return { error: conflictErr };
    }
    let finalThumb = String(thumbnail || '').trim() || existing.thumbnail || '/assets/thumbnails/ev-teaser.jpg';
    if (finalThumb.startsWith('data:')) {
      if (this.userId) {
        const uploaded = await uploadThumbnailDataUrl(finalThumb, 'events');
        if (uploaded && typeof uploaded === 'object' && uploaded.error) {
          this.toast(`Image upload failed: ${uploaded.error}`);
          return { error: uploaded.error };
        }
        finalThumb = uploaded || existing.thumbnail || '/assets/thumbnails/ev-teaser.jpg';
      }
    }

    const existingStyle = existing.catalogStyle || 'both';
    this.state.taxonomies.events = this.state.taxonomies.events.map((e) => {
      const matchesTarget = e.id === existing.id && (e.catalogStyle || 'both') === existingStyle;
      return matchesTarget
        ? {
            ...e,
            id: cleanId,
            label: cleanId.toUpperCase(),
            subtitle: (subtitle ?? e.subtitle ?? '').trim(),
            thumbnail: finalThumb,
            catalogStyle: cleanStyle
          }
        : e;
    });

    const affectedTracks = [];
    const stillHasOldName = this.state.taxonomies.events.some(
      (e) => e.id.toLowerCase() === existing.id.toLowerCase()
    );
    if (cleanId !== existing.id && !stillHasOldName) {
      this.state.tracks = this.state.tracks.map((t) => {
        if (!Array.isArray(t.events) || !t.events.includes(existing.id)) return t;
        const nextEvents = Array.from(new Set(t.events.map((ev) => (ev === existing.id ? cleanId : ev))));
        const updated = { ...t, events: nextEvents };
        affectedTracks.push(updated);
        return updated;
      });
    }

    const updatedEventSec = this._syncMusicEventFilterSection();
    this.notify();
    this.toast(`Updated event "${cleanId}".`);
    await this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
    if (updatedEventSec) {
      this.persist(() => upsertFilterSectionDb(updatedEventSec));
    }
    if (affectedTracks.length && this.userId) {
      for (const tr of affectedTracks) {
        await supabase.from('tracks').update({ events: tr.events }).eq('id', tr.id);
      }
    }
    return { ok: true };
  }

  removeEventCard(idOrTarget, styleParam = '') {
    if (!this.isWedHubAdmin()) return;
    const id = typeof idOrTarget === 'object' && idOrTarget ? String(idOrTarget.id || '') : String(idOrTarget || '');
    const style =
      typeof idOrTarget === 'object' && idOrTarget && idOrTarget.catalogStyle
        ? idOrTarget.catalogStyle
        : String(styleParam || '');
    this.state.taxonomies.events = this.state.taxonomies.events.filter((e) => {
      if (e.id !== id) return true;
      if (style && (e.catalogStyle || 'both') !== style) return true;
      return false;
    });
    const updatedEventSec = this._syncMusicEventFilterSection();
    this.notify();
    this.toast(`Removed event "${id}".`);
    this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
    if (updatedEventSec) {
      this.persist(() => upsertFilterSectionDb(updatedEventSec));
    }
  }

  moveEventCard(index, dir) {
    if (!this.isWedHubAdmin()) return;
    const list = [...(this.state.taxonomies.events || [])];
    const target = index + dir;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    this.state.taxonomies.events = list;
    const updatedEventSec = this._syncMusicEventFilterSection();
    this.notify();
    this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
    if (updatedEventSec) {
      this.persist(() => upsertFilterSectionDb(updatedEventSec));
    }
  }

  reorderEventCardById(dragTarget, targetTarget) {
    if (!this.isWedHubAdmin()) return;
    const matchEv = (e, ref) => {
      if (typeof ref === 'object' && ref) {
        return e.id === ref.id && (!ref.catalogStyle || (e.catalogStyle || 'both') === ref.catalogStyle);
      }
      return e.id === ref;
    };
    const list = [...(this.state.taxonomies.events || [])];
    const fromIndex = list.findIndex((e) => matchEv(e, dragTarget));
    const toIndex = list.findIndex((e) => matchEv(e, targetTarget));
    if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return;
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    this.state.taxonomies.events = list;
    const updatedEventSec = this._syncMusicEventFilterSection();
    this.notify();
    this.persist(() => upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies));
    if (updatedEventSec) {
      this.persist(() => upsertFilterSectionDb(updatedEventSec));
    }
  }

  updateSiteConfig(patch) {
    if (!this.isWedHubAdmin()) return;
    this.state.siteConfig = { ...this.state.siteConfig, ...patch };
    this.globalSiteConfig = { ...this.state.siteConfig };
    this.notify();
    this.toast('Site settings saved & applied live.');
    if (this.userId) {
      (async () => {
        if (this.state.siteConfig.customLogoUrl?.startsWith('data:')) {
          const uploaded = await uploadThumbnailDataUrl(this.state.siteConfig.customLogoUrl, 'branding');
          if (uploaded && typeof uploaded === 'object' && uploaded.error) {
            this.toast(`Logo upload failed: ${uploaded.error}`);
            return;
          }
          this.state.siteConfig.customLogoUrl = uploaded || '';
          this.globalSiteConfig = { ...this.state.siteConfig };
          this.notify();
        }
        if (this.state.siteConfig.darkLogoUrl?.startsWith('data:')) {
          const uploadedDark = await uploadThumbnailDataUrl(this.state.siteConfig.darkLogoUrl, 'branding');
          if (uploadedDark && typeof uploadedDark === 'object' && uploadedDark.error) {
            this.toast(`Dark logo upload failed: ${uploadedDark.error}`);
            return;
          }
          this.state.siteConfig.darkLogoUrl = uploadedDark || '';
          this.globalSiteConfig = { ...this.state.siteConfig };
          this.notify();
        }
        if (this.state.siteConfig.faviconUrl?.startsWith('data:')) {
          const uploadedFav = await uploadThumbnailDataUrl(this.state.siteConfig.faviconUrl, 'branding');
          if (uploadedFav && typeof uploadedFav === 'object' && uploadedFav.error) {
            this.toast(`Favicon upload failed: ${uploadedFav.error}`);
            return;
          }
          this.state.siteConfig.faviconUrl = uploadedFav ? `${uploadedFav}?v=${Date.now()}` : '';
          this.globalSiteConfig = { ...this.state.siteConfig };
          this.notify();
        }
        await upsertGlobalConfig(this.state.siteConfig, this.state.taxonomies);
      })().catch(() => {});
    }
  }
}

export const store = new WedHubStore();
