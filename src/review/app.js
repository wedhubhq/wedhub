import { supabase } from '../services/supabaseClient.js';
import { renderUserAvatar } from '../utils/avatars.js';
import {
  formatReviewPlanName,
  formatReviewRoleLabel,
  openCoreProfileOnboardingModal,
  openReviewAccountModal,
  openReviewReportIssueModal
} from './accountModal.js';
import { bindAdminEvents, renderAdminView } from './adminView.js';
import {
  acceptStudioInvite,
  clearR2SignedUrlCache,
  deleteReviewDeliverableChecked,
  deleteReviewProject,
  fetchAdminState,
  fetchMyReviewCapabilities,
  fetchProjectDetail,
  fetchPublicGalleryHeader,
  fetchPublicHeader,
  fetchPublicReviewSiteSettings,
  fetchR2StorageUsage,
  fetchSessionAndProfile,
  fetchWorkspaceReviewBundle,
  touchReviewSession,
  unlockPublicGallery,
  unlockPublicProject
} from './api.js';
import { closeReviewModal, mountReviewModal, openReviewSignInModal, renderReviewLogo, reviewIcons, showToast } from './components.js';
import { bindProjectEvents, destroyProjectPlayer, renderProjectView } from './projectView.js';
import { bindProjectsEvents, focusCoupleInProjects, renderProjectsView } from './projectsView.js';
import {
  bindGalleryEvents,
  bindPublicEvents,
  destroyPublicPlayer,
  getOrCreateGuestToken,
  renderGalleryView,
  renderPublicView
} from './publicView.js';
import { bindStudioEvents, renderStudioView } from './studioView.js';
import { escapeHtml, formatBytes, parseReviewPathname, preserveScroll, safeHttpUrl, sortVersionsByDraftDesc } from './utils.js';

let sidebarCollapsed = false;
let mobileSidebarOpen = false;
let profileMenuOpen = false;
let returnRoute = 'projects';

const CACHE_STALE_MS = 30_000;
const PUBLIC_CACHE_TTL_MS = 5 * 60_000;
let bundleFetchedAt = 0;
let bundleInFlight = null;
let adminFetchedAt = 0;
let adminInFlight = null;
let capabilitiesFetchedAt = 0;
let storageFetchedAt = 0;
const projectDetailCache = new Map();
const galleryPayloadCache = new Map();
const publicPayloadCache = new Map();
const sessionTouchedUserIds = new Set();
let coreOnboardingModalOpen = false;

function isEmailLikeDisplayName(name = '', email = '') {
  const clean = String(name || '').trim();
  if (!clean || clean.includes('@')) return true;
  const local = String(email || '').split('@')[0].trim().toLowerCase();
  return Boolean(local && clean.toLowerCase() === local);
}

function needsCoreProfileOnboarding(profile) {
  if (!profile?.id) return false;
  const email = String(profile.email || state.session?.user?.email || '').trim();
  const hasRealName = !isEmailLikeDisplayName(profile.name, email);
  const hasPhone = Boolean(String(profile.phone || '').trim());
  const hasTerms = Boolean(profile.terms_accepted_at);
  // Users who already completed onboarding on Music automatically skip Review's modal.
  if (hasRealName && hasTerms && (hasPhone || profile.needs_onboarding === false)) return false;
  if (profile.needs_onboarding === false && hasRealName && hasTerms) return false;
  return true;
}

function maybeOpenCoreProfileOnboarding() {
  if (!state.session || !state.profile) return;
  if (state.route === 'public' || state.route === 'gallery') return;
  if (coreOnboardingModalOpen) return;
  if (!needsCoreProfileOnboarding(state.profile)) return;
  // Do not interrupt an active invite conflict / plan-cancel modal
  if (document.getElementById('review-modal-root')?.children?.length > 0) return;

  coreOnboardingModalOpen = true;
  openCoreProfileOnboardingModal({
    profile: state.profile,
    session: state.session,
    suggestedName: state.suggestedCoreName || '',
    onCompleted: async (updatedProfile) => {
      coreOnboardingModalOpen = false;
      if (state.profile && updatedProfile) {
        state.profile = { ...state.profile, ...updatedProfile };
      }
      projectDetailCache.clear();
      if (state.route === 'project' && state.projectId) {
        await loadProject(state.projectId, { force: true }).catch(() => {});
      }
      fetchMyReviewCapabilities()
        .then((res) => {
          if (res?.ok) {
            capabilitiesFetchedAt = Date.now();
            state.capabilities = res;
          }
          render();
        })
        .catch(() => render());
    },
    onSignOut: async () => {
      coreOnboardingModalOpen = false;
      await performSignOut();
    }
  });
}

function maybeTouchReviewSession(session) {
  const uid = session?.user?.id || '';
  if (!uid || sessionTouchedUserIds.has(uid)) return;
  const key = `wedhub_review_session_touched:${uid}`;
  try {
    if (sessionStorage.getItem(key) === '1') {
      sessionTouchedUserIds.add(uid);
      return;
    }
  } catch {
    // ignore storage failures
  }
  sessionTouchedUserIds.add(uid);
  touchReviewSession()
    .then(async (res) => {
      if (res?.ok) {
        try {
          sessionStorage.setItem(key, '1');
        } catch {
          // ignore
        }
        if (res.suggestedName) {
          state.suggestedCoreName = res.suggestedName;
        }
        if (res.customer) {
          state.reviewCustomer = res.customer;
          updateSidebarPlanAndStorageInPlace();
        }
        if (!state.profile?.workspace_id) {
          const refreshed = await fetchSessionAndProfile().catch(() => null);
          if (refreshed?.profile) {
            state.profile = refreshed.profile;
          }
          if (refreshed?.session) {
            state.session = refreshed.session;
          }
          if (isDashboardRoute(state.route)) {
            await loadDashboard({ force: true });
          }
        }
        maybeOpenCoreProfileOnboarding();
      } else {
        sessionTouchedUserIds.delete(uid);
      }
    })
    .catch(() => {
      sessionTouchedUserIds.delete(uid);
    });
}

function readSessionCache(key) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.savedAt || Date.now() - parsed.savedAt > PUBLIC_CACHE_TTL_MS) return null;
    return parsed.payload || null;
  } catch {
    return null;
  }
}

function writeSessionCache(key, payload) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), payload }));
  } catch {
    // ignore quota / private mode
  }
}

function clearSessionCache(key) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function getCachedGallery(gallerySlug) {
  const mem = galleryPayloadCache.get(gallerySlug);
  if (mem && Date.now() - mem.savedAt <= PUBLIC_CACHE_TTL_MS) return mem.payload;
  const stored = readSessionCache(`wedhub_review_cache:gallery:${gallerySlug}`);
  if (stored) galleryPayloadCache.set(gallerySlug, { savedAt: Date.now(), payload: stored });
  return stored;
}

function setCachedGallery(gallerySlug, payload) {
  if (!gallerySlug || !payload) return;
  galleryPayloadCache.set(gallerySlug, { savedAt: Date.now(), payload });
  writeSessionCache(`wedhub_review_cache:gallery:${gallerySlug}`, payload);
}

function getCachedPublic(slug) {
  const mem = publicPayloadCache.get(slug);
  if (mem && Date.now() - mem.savedAt <= PUBLIC_CACHE_TTL_MS) return mem.payload;
  const stored = readSessionCache(`wedhub_review_cache:public:${slug}`);
  if (stored) publicPayloadCache.set(slug, { savedAt: Date.now(), payload: stored });
  return stored;
}

function setCachedPublic(slug, payload) {
  if (!slug || !payload) return;
  publicPayloadCache.set(slug, { savedAt: Date.now(), payload });
  writeSessionCache(`wedhub_review_cache:public:${slug}`, payload);
}

function resetWorkspaceCaches() {
  bundleFetchedAt = 0;
  bundleInFlight = null;
  adminFetchedAt = 0;
  adminInFlight = null;
  capabilitiesFetchedAt = 0;
  storageFetchedAt = 0;
  projectDetailCache.clear();
  clearR2SignedUrlCache();
}

function isUserActivelyEditing() {
  const modalRoot = document.getElementById('review-modal-root');
  if (modalRoot && modalRoot.children.length > 0) return true;
  const active = document.activeElement;
  if (!active) return false;
  const tag = String(active.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(active.isContentEditable);
}

function renderWorkspaceSkeleton() {
  return `
    <div class="review-skeleton-wrap" aria-busy="true" aria-label="Loading workspace">
      <div class="review-skeleton review-skeleton-line" style="width:180px;height:22px;"></div>
      <div class="review-skeleton review-skeleton-line" style="width:280px;"></div>
      <div class="review-skeleton-row"><div class="review-skeleton review-skeleton-line" style="width:45%;"></div><div class="review-skeleton review-skeleton-line" style="width:84px;height:28px;"></div></div>
      <div class="review-skeleton-row"><div class="review-skeleton review-skeleton-line" style="width:55%;"></div><div class="review-skeleton review-skeleton-line" style="width:84px;height:28px;"></div></div>
      <div class="review-skeleton-row"><div class="review-skeleton review-skeleton-line" style="width:38%;"></div><div class="review-skeleton review-skeleton-line" style="width:84px;height:28px;"></div></div>
    </div>
  `;
}

function renderTheaterSkeleton() {
  return `
    <main class="review-shell review-shell--theater" aria-busy="true" aria-label="Loading review theater">
      <div class="review-skeleton review-skeleton-line" style="width:260px;height:22px;margin-bottom:16px;"></div>
      <div class="review-skeleton-theater">
        <div class="review-skeleton review-skeleton-player"></div>
        <div class="review-skeleton review-skeleton-sidebar"></div>
      </div>
    </main>
  `;
}

const state = {
  route: 'projects', // projects | couple-portal | studio | project | public | gallery | admin
  projectId: '',
  publicSlug: '',
  gallerySlug: '',
  loading: true,
  session: null,
  profile: null,
  capabilities: null,
  settings: null,
  bundle: {
    projects: [],
    collaboratorProjects: [],
    isCollaboratorOnly: false,
    clients: [],
    couples: [],
    couplePortals: [],
    latestVersionByProject: new Map(),
    versionCountByProject: new Map(),
    approvedDraftByProject: new Map()
  },
  detail: null,
  publicState: {
    loading: false,
    unlocked: false,
    pin: '',
    error: '',
    locked: false,
    expired: false,
    feedbackClosed: false,
    header: null,
    data: null,
    settings: null
  },
  galleryState: {
    loading: false,
    unlocked: false,
    pin: '',
    error: '',
    locked: false,
    header: null,
    deliverables: [],
    settings: null
  },
  adminState: { loading: false, error: '', admin: null, settings: null, stats: null },
  reviewCustomer: null,
  storageUsage: null,
  suggestedCoreName: ''
};

function isReviewCustomerPlanActive(cust) {
  if (!cust?.plan_key) return false;
  if (String(cust.status || 'active').trim().toLowerCase() !== 'active') return false;
  if (
    String(cust.billing_cycle || '').trim().toLowerCase() === 'beta' &&
    cust.beta_end_at &&
    new Date(cust.beta_end_at).getTime() <= Date.now()
  ) {
    return false;
  }
  return true;
}

function getEffectiveReviewPlanKey() {
  if (isReviewCustomerPlanActive(state.reviewCustomer)) {
    const ck = String(state.reviewCustomer.plan_key || '').trim().toLowerCase();
    if (ck && ck !== 'freelancer_basic' && ck !== 'individual_free') return ck;
  }
  if (state.storageUsage?.planKey) return String(state.storageUsage.planKey).trim().toLowerCase();
  if (state.storageUsage?.tier === 'pro') return 'studio_pro';
  if (isReviewCustomerPlanActive(state.reviewCustomer)) {
    return String(state.reviewCustomer.plan_key || '').trim().toLowerCase();
  }
  return String(state.profile?.workspace?.plan || state.profile?.plan || 'individual_free').trim().toLowerCase();
}

function isFreeReviewPlan(planKey = '') {
  const k = String(planKey || '').trim().toLowerCase();
  return !k || k === 'individual_free' || k === 'freelancer_basic';
}

function isCurrentWorkspacePro() {
  return !isFreeReviewPlan(getEffectiveReviewPlanKey());
}

function renderSidebarStorageHtml() {
  const usage = state.storageUsage;
  if (!state.session || !usage || !Number(usage.limitBytes)) return '';
  const used = Math.max(0, Number(usage.usedBytes) || 0);
  const limit = Number(usage.limitBytes) || 1;
  const pct = Math.max(0, Math.min(100, (used / limit) * 100));
  const fillCls = pct >= 100 ? 'is-full' : pct >= 85 ? 'is-warn' : '';
  const sub = usage.retentionDays ? `${usage.retentionDays}-day retention` : '';
  return `
    <div class="review-sidebar-storage" id="rev-sidebar-storage">
      <div class="review-sidebar-storage-head">
        <span>Storage</span>
        <span>${escapeHtml(formatBytes(used))} / ${escapeHtml(formatBytes(limit))}</span>
      </div>
      <div class="review-sidebar-storage-track">
        <div class="review-sidebar-storage-fill ${fillCls}" style="width:${pct.toFixed(1)}%;"></div>
      </div>
      ${sub ? `<div class="review-sidebar-storage-sub">${escapeHtml(sub)}</div>` : ''}
    </div>
  `;
}

function updateSidebarPlanAndStorageInPlace() {
  const effPlan = getEffectiveReviewPlanKey();
  const labelEl = document.getElementById('rev-sidebar-plan-label');
  if (labelEl) labelEl.textContent = formatReviewPlanName(effPlan);
  const btnEl = document.getElementById('rev-sidebar-plan-btn');
  if (btnEl) btnEl.textContent = isFreeReviewPlan(effPlan) ? 'Upgrade Plan' : 'Manage Plan';
  const slot = document.getElementById('rev-sidebar-storage-slot');
  if (slot) slot.innerHTML = renderSidebarStorageHtml();
}

function applyStorageQuotaPayload(q) {
  if (!q || !Number.isFinite(Number(q.usedBytes)) || !Number.isFinite(Number(q.limitBytes))) {
    return false;
  }
  state.storageUsage = {
    ...(state.storageUsage || {}),
    ok: true,
    usedBytes: Number(q.usedBytes),
    limitBytes: Number(q.limitBytes),
    ...(q.tier ? { tier: q.tier } : {}),
    ...(q.planKey ? { planKey: q.planKey } : {}),
    ...(q.planLabel ? { planLabel: q.planLabel } : {}),
    ...(q.retentionDays !== undefined ? { retentionDays: q.retentionDays } : {})
  };
  storageFetchedAt = Date.now();
  updateSidebarPlanAndStorageInPlace();
  return true;
}

function refreshSidebarStorage({ force = false } = {}) {
  if (!state.session) return;
  if (!force && storageFetchedAt > 0 && Date.now() - storageFetchedAt < CACHE_STALE_MS) return;
  fetchR2StorageUsage()
    .then((res) => {
      if (res?.ok) {
        storageFetchedAt = Date.now();
        const prevSig = `${state.storageUsage?.usedBytes}:${state.storageUsage?.limitBytes}:${state.storageUsage?.tier}:${state.storageUsage?.planKey || ''}`;
        const nextSig = `${res.usedBytes}:${res.limitBytes}:${res.tier}:${res.planKey || ''}`;
        state.storageUsage = res;
        if (prevSig !== nextSig) updateSidebarPlanAndStorageInPlace();
      }
    })
    .catch(() => {});
}

function syncWorkspaceTopbarOnly() {
  const header = document.querySelector('#review-persistent-shell > header.topbar');
  if (!header) {
    render();
    return;
  }
  header.innerHTML = renderWorkspaceTopbar();
  bindTopbarEventsOnly();
}

function bindTopbarEventsOnly() {
  document.getElementById('rev-home-logo')?.addEventListener('click', (e) => {
    e.preventDefault();
    mobileSidebarOpen = false;
    profileMenuOpen = false;
    navigate('/');
  });
  document.getElementById('rev-toggle-sidebar-btn')?.addEventListener('click', () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      mobileSidebarOpen = !mobileSidebarOpen;
    } else {
      sidebarCollapsed = !sidebarCollapsed;
    }
    syncSidebarClasses();
  });
  document.getElementById('rev-signin-btn')?.addEventListener('click', () => {
    openSignInWithPendingInvite();
  });
  document.getElementById('rev-avatar-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    profileMenuOpen = !profileMenuOpen;
    syncWorkspaceTopbarOnly();
  });
  document.getElementById('rev-dd-account')?.addEventListener('click', () => {
    profileMenuOpen = false;
    syncWorkspaceTopbarOnly();
    openReviewAccountModal({
      profile: state.profile,
      session: state.session,
      reviewCustomer: state.reviewCustomer,
      storageUsage: state.storageUsage,
      initialTab: 'account',
      onProfileRefresh: refreshProfileFromDb,
      onSignedOut: performSignOut
    });
  });
  document.getElementById('rev-dd-billing')?.addEventListener('click', () => {
    profileMenuOpen = false;
    syncWorkspaceTopbarOnly();
    openReviewAccountModal({
      profile: state.profile,
      session: state.session,
      reviewCustomer: state.reviewCustomer,
      storageUsage: state.storageUsage,
      initialTab: 'billing',
      onProfileRefresh: refreshProfileFromDb,
      onSignedOut: performSignOut
    });
  });
  document.getElementById('rev-dd-theme-toggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('wedhub_review_theme', next);
    } catch {
      // ignore storage errors
    }
    syncWorkspaceTopbarOnly();
  });
  document.getElementById('rev-dd-issue')?.addEventListener('click', () => {
    profileMenuOpen = false;
    syncWorkspaceTopbarOnly();
    openReviewReportIssueModal({ session: state.session, profile: state.profile, planKey: getEffectiveReviewPlanKey() });
  });
  document.getElementById('rev-signout-btn')?.addEventListener('click', performSignOut);
}

function parseRouteFromUrl() {
  return parseReviewPathname(window.location.pathname, window.location.search);
}

function applySiteMeta() {
  const s = state.settings;
  if (!s) return;
  if (s.site_title) document.title = s.site_title;
  const fav = document.getElementById('review-favicon');
  const safeFav = safeHttpUrl(s.favicon_url);
  if (fav && safeFav) fav.setAttribute('href', safeFav);
}

const DEFAULT_TAGLINE = 'timecoded wedding film review for filmmakers';
const DEFAULT_BRIEF =
  'Share cuts without scattered feedback. Upload drafts or paste unlisted links, collect frame-accurate timecode notes, compare versions, and track final approvals with couples through PIN-protected links.';
const LEGACY_TAGLINE = 'Calm, timecoded wedding film review.';
const LEGACY_BRIEF =
  'Share cuts via unlisted links or studio uploads, capture exact timecode notes, and track final approvals with couples.';
const FEATURE_CHIPS = [
  'Stream Links & Uploads',
  'Timecoded Comments',
  'Version Stacking',
  'PIN-Protected Review Links'
];

function isCrossPromoNavItem(item) {
  const label = String(item?.label || '');
  const href = String(item?.href || '');
  return /wedhub\s+music/i.test(label) || /music\.wedhubhq\.com/i.test(href);
}

function getThemedLogoUrl() {
  const s = state.settings || {};
  const flags = s.feature_flags && typeof s.feature_flags === 'object' ? s.feature_flags : {};
  const isLight = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light';
  return isLight ? flags.logoLightUrl || '' : flags.logoDarkUrl || s.logo_url || '';
}

function renderTopbar() {
  const navLinks = Array.isArray(state.settings?.nav_links)
    ? state.settings.nav_links.filter((l) => l && l.visible !== false && safeHttpUrl(l.href) && !isCrossPromoNavItem(l))
    : [{ label: 'Projects', href: '/', external: false }];

  const isPublic = state.route === 'public' || state.route === 'gallery';

  return `
    <header class="review-topbar">
      <div class="review-topbar-left">
        <button type="button" class="review-brand-btn" id="rev-home-logo" aria-label="WedHub Review">
          ${renderReviewLogo({ size: 'nav', logoUrl: getThemedLogoUrl() })}
        </button>
        ${
          isPublic
            ? ''
            : `
          <nav class="review-nav-links" aria-label="Review navigation">
            ${navLinks
              .map((l) => {
                const href = safeHttpUrl(l.href);
                if (l.external) {
                  return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="review-nav-link">${escapeHtml(l.label)} ↗</a>`;
                }
                return `<button type="button" class="review-nav-link ${state.route === 'dashboard' && href === '/' ? 'is-active' : ''}" data-rev-nav="${escapeHtml(href)}">${escapeHtml(l.label)}</button>`;
              })
              .join('')}
            ${
              state.profile?.role === 'wedhub_admin'
                ? `<button type="button" class="review-nav-link ${state.route === 'admin' ? 'is-active' : ''}" id="rev-nav-admin">Site Settings</button>`
                : ''
            }
          </nav>`
        }
      </div>
      <div class="review-topbar-right">
        ${
          isPublic
            ? `<a href="https://review.wedhubhq.com" class="review-btn review-btn--sm">Studio Login</a>`
            : state.session
              ? `
            <span style="font-size:12px;color:#9a9a9a;">${escapeHtml(state.profile?.name || state.session.user.email)}</span>
            <button type="button" class="review-btn review-btn--sm" id="rev-signout-btn">Log out</button>`
              : `<button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-signin-btn">Sign in</button>`
        }
      </div>
    </header>
  `;
}

const SUN_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`;
const MOON_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

function renderLanding() {
  const s = state.settings || {};
  const flags = s.feature_flags && typeof s.feature_flags === 'object' ? s.feature_flags : {};
  const rawTagline = String(s.tagline || '').trim();
  const tagline = !rawTagline || rawTagline === LEGACY_TAGLINE ? DEFAULT_TAGLINE : rawTagline;
  const rawBrief = String(s.hero_subheading || '').trim();
  const brief = !rawBrief || rawBrief === LEGACY_BRIEF ? DEFAULT_BRIEF : rawBrief;
  const isLight = document.documentElement.dataset.theme === 'light';
  const heroLogoUrl = getThemedLogoUrl();
  const featureChips =
    Array.isArray(flags.landingFeatureChips) && flags.landingFeatureChips.length
      ? flags.landingFeatureChips
      : FEATURE_CHIPS;
  const footerLeft = String(flags.footerLeft || '').trim() || 'ESTD. 2026';
  const footerRightTop = String(flags.footerRightTop || '').trim() || 'BUILT BY ARTISTS';
  const footerRightBottom = String(flags.footerRightBottom || '').trim() || 'FOR ARTISTS';

  return `
    <div class="landing-page">
      <div class="landing-top">
        <span></span>
        <button type="button" class="review-landing-theme-btn" id="rev-landing-theme-toggle" aria-label="${isLight ? 'Switch to dark theme' : 'Switch to light theme'}" title="${isLight ? 'Dark theme' : 'Light theme'}">
          ${isLight ? MOON_SVG : SUN_SVG}
        </button>
      </div>

      <main class="landing-center">
        ${renderReviewLogo({ size: 'hero', logoUrl: heroLogoUrl })}
        <div class="tagline-pill">${escapeHtml(tagline)}</div>
        <p class="landing-brief">${escapeHtml(brief)}</p>

        <div class="landing-actions">
          <button type="button" class="btn-pill-dark" id="rev-get-started-btn">
            <span>GET STARTED</span>
            ${reviewIcons.arrowRight}
          </button>
        </div>

        <div class="landing-features-strip">
          ${featureChips.map((chip) => `<span class="feature-chip">${escapeHtml(chip)}</span>`).join('')}
        </div>
      </main>

      <footer class="landing-footer">
        <div class="landing-footer-left">
          <span>${escapeHtml(footerLeft)}</span>
          <a href="https://www.instagram.com/wedhubhq/" target="_blank" rel="noopener noreferrer" class="landing-footer-icon-link" title="Instagram (@wedhubhq)" aria-label="WedHub on Instagram">
            ${reviewIcons.instagram}
          </a>
          <a href="mailto:support@wedhubhq.com" class="landing-footer-icon-link" title="Email support@wedhubhq.com" aria-label="Email support@wedhubhq.com">
            ${reviewIcons.mail}
          </a>
        </div>
        <div class="landing-footer-right">
          <div>${escapeHtml(footerRightTop)}</div>
          <div>${escapeHtml(footerRightBottom)}</div>
        </div>
      </footer>
    </div>
  `;
}

const PENDING_INVITE_STORAGE_KEY = 'wedhub_review_pending_invite';

function readPendingInviteToken() {
  try {
    const params = new URLSearchParams(window.location.search || '');
    const fromUrl = String(params.get('invite') || '').trim();
    if (/^[a-zA-Z0-9_-]{8,128}$/.test(fromUrl)) {
      sessionStorage.setItem(PENDING_INVITE_STORAGE_KEY, fromUrl);
      return fromUrl;
    }
    const stored = String(sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY) || '').trim();
    return /^[a-zA-Z0-9_-]{8,128}$/.test(stored) ? stored : '';
  } catch {
    return '';
  }
}

function clearPendingInviteToken() {
  try {
    sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
    if (window.history?.replaceState) {
      const params = new URLSearchParams(window.location.search || '');
      if (params.has('invite')) {
        params.delete('invite');
        const qs = params.toString();
        window.history.replaceState(
          {},
          '',
          `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash || ''}`
        );
      }
    }
  } catch {
    // ignore storage/history errors
  }
}

function openInviteConflictModal(message = '') {
  mountReviewModal(`
    <h2 class="review-modal-title">Unable to Join Studio</h2>
    <div style="margin:12px 0 0;padding:12px 14px;border-radius:10px;background:rgba(239,68,68,0.12);border:1px solid rgba(248,113,113,0.32);color:#fecaca;font-size:13px;line-height:1.55;">
      ${escapeHtml(message || 'This invite could not be accepted with your current account.')}
    </div>
    <div class="review-modal-footer">
      <button type="button" class="review-btn review-btn--primary" id="rev-inv-conflict-ok">Back to Projects</button>
    </div>
  `);
  document.getElementById('rev-inv-conflict-ok')?.addEventListener('click', () => {
    closeReviewModal();
    navigate('/projects');
  });
}

function openInvitePlanCancelModal({ token, studioName = 'Studio', roleLabel = 'Editor' }) {
  const safeStudio = escapeHtml(studioName);
  const safeRole = escapeHtml(roleLabel);

  mountReviewModal(`
    <h2 class="review-modal-title">Join ${safeStudio}?</h2>
    <div style="margin:12px 0 0;padding:14px 16px;border-radius:10px;background-color:#1E1A0F;border:1px solid rgba(250,199,65,0.28);color:#F5D576;font-size:13px;line-height:1.55;">
      Accepting this invite joins <strong style="color:#FDE68A;">${safeStudio}</strong> as <strong style="color:#FDE68A;">${safeRole}</strong>, cancels your active Individual Pro plan, and flags it for a manual pro-rata refund.
    </div>
    <div id="rev-inv-confirm-err" style="display:none;color:#f87171;font-size:12.5px;margin-top:10px;"></div>
    <div class="review-modal-footer">
      <button type="button" class="review-btn" id="rev-inv-confirm-cancel">Cancel</button>
      <button type="button" class="review-btn review-btn--primary" id="rev-inv-confirm-submit">Confirm &amp; Join Studio</button>
    </div>
  `);

  document.getElementById('rev-inv-confirm-cancel')?.addEventListener('click', () => {
    closeReviewModal();
    navigate('/projects');
  });

  document.getElementById('rev-inv-confirm-submit')?.addEventListener('click', async () => {
    const btn = document.getElementById('rev-inv-confirm-submit');
    const errEl = document.getElementById('rev-inv-confirm-err');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Joining...';
    }
    if (errEl) errEl.style.display = 'none';

    const confirmRes = await acceptStudioInvite(token, { confirmPlanCancel: true }).catch(() => ({
      ok: false,
      error: 'Could not accept studio invite.'
    }));
    if (!confirmRes?.ok) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Confirm & Join Studio';
      }
      if (confirmRes?.code === 'studio_owner_conflict' || confirmRes?.code === 'already_in_studio') {
        openInviteConflictModal(confirmRes.error);
        return;
      }
      if (errEl) {
        errEl.textContent = confirmRes?.error || 'Could not accept studio invite.';
        errEl.style.display = 'block';
      }
      return;
    }

    closeReviewModal();
    resetWorkspaceCaches();
    const refreshed = await fetchSessionAndProfile().catch(() => null);
    if (refreshed?.profile) state.profile = refreshed.profile;
    refreshSidebarStorage({ force: true });
    fetchMyReviewCapabilities()
      .then((res) => {
        if (res?.ok) {
          state.capabilities = res;
          if (isDashboardRoute(state.route) || state.route === 'project') render();
        }
      })
      .catch(() => {});
    showToast(
      `Joined ${confirmRes.studioName || studioName} on WedHub Review. Your Individual Pro plan has been flagged for a manual pro-rata refund.`,
      'success'
    );
    navigate('/projects');
  });
}

async function processPendingStudioInvite(token) {
  if (!token) return;
  const invRes = await acceptStudioInvite(token).catch(() => ({
    ok: false,
    error: 'Could not accept studio invite.'
  }));
  clearPendingInviteToken();

  if (invRes?.ok) {
    if (invRes.invitedName) state.suggestedCoreName = invRes.invitedName;
    resetWorkspaceCaches();
    const refreshed = await fetchSessionAndProfile().catch(() => null);
    if (refreshed?.profile) state.profile = refreshed.profile;
    showToast(
      invRes.alreadyMember
        ? `You are already a member of ${invRes.studioName || 'this studio'}.`
        : `Joined ${invRes.studioName || 'studio'} on WedHub Review.`,
      'success'
    );
    return;
  }

  if (invRes?.requiresConfirmation && invRes?.code === 'confirm_plan_cancel') {
    openInvitePlanCancelModal({
      token,
      studioName: invRes.studioName || 'Studio',
      roleLabel: invRes.roleLabel || 'Editor',
      message: invRes.message || ''
    });
    return;
  }

  if (invRes?.code === 'studio_owner_conflict' || invRes?.code === 'already_in_studio') {
    openInviteConflictModal(invRes.error);
    return;
  }

  showToast(invRes?.error || 'Could not accept studio invite.', 'error');
}

function openSignInWithPendingInvite(extra = {}) {
  const inviteToken = readPendingInviteToken();
  openReviewSignInModal({
    ...extra,
    ...(inviteToken ? { inviteToken } : {}),
    onSuccess: () => boot()
  });
}

function bindLanding() {
  document.getElementById('rev-landing-theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    render();
  });
  document.getElementById('rev-get-started-btn')?.addEventListener('click', () => {
    openSignInWithPendingInvite({ blurLanding: true });
  });
}

function bindTopbar() {
  document.getElementById('rev-home-logo')?.addEventListener('click', (e) => {
    e.preventDefault();
    navigate('/');
  });
  document.querySelectorAll('[data-rev-nav]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      navigate(btn.dataset.revNav || '/');
    });
  });
  document.getElementById('rev-nav-admin')?.addEventListener('click', (e) => {
    e.preventDefault();
    navigate('/site-settings');
  });
  document.getElementById('rev-signin-btn')?.addEventListener('click', () => {
    openSignInWithPendingInvite();
  });
  document.getElementById('rev-signout-btn')?.addEventListener('click', async () => {
    await supabase.auth.signOut();
    state.session = null;
    state.profile = null;
    state.detail = null;
    state.bundle = {
      projects: [],
      clients: [],
      couples: [],
      couplePortals: [],
      latestVersionByProject: new Map(),
      versionCountByProject: new Map()
    };
    resetWorkspaceCaches();
    destroyProjectPlayer();
    navigate('/');
  });
}

function syncSidebarClasses() {
  const sidebar = document.getElementById('rev-sidebar');
  const backdrop = document.getElementById('rev-mobile-backdrop');
  if (sidebar) {
    sidebar.classList.toggle('is-collapsed', sidebarCollapsed);
    sidebar.classList.toggle('is-mobile-open', mobileSidebarOpen);
  }
  if (backdrop) {
    backdrop.classList.toggle('is-open', mobileSidebarOpen);
  }
}

function renderSidebarNav() {
  const isCollabOnly = Boolean(state.bundle?.isCollaboratorOnly);
  const navItems = isCollabOnly
    ? [
        {
          id: 'projects',
          label: 'PROJECTS',
          path: '/projects',
          icon: reviewIcons.film,
          active: true
        }
      ]
    : [
        {
          id: 'projects',
          label: 'PROJECTS',
          path: '/projects',
          icon: reviewIcons.film,
          active: state.route === 'projects' || state.route === 'project'
        },
        {
          id: 'studio',
          label: 'STUDIO',
          path: '/studio',
          icon: reviewIcons.users,
          active: state.route === 'studio'
        }
      ];
  if (!isCollabOnly && state.profile?.role === 'wedhub_admin') {
    navItems.push({ id: 'admin', label: 'SITE SETTINGS', path: '/site-settings', icon: reviewIcons.sliders, active: state.route === 'admin' });
  }
  return `
    <div class="mobile-drawer-head">
      ${renderReviewLogo({ size: 'nav', logoUrl: getThemedLogoUrl() })}
      <button type="button" class="icon-action-btn" id="rev-mobile-close-btn" aria-label="Close menu">✕</button>
    </div>
    <nav class="nav-list" aria-label="Review navigation">
      ${navItems
        .map(
          (item) => `
        <button type="button" class="nav-item ${item.active ? 'is-active' : ''}" data-rev-side-path="${escapeHtml(item.path)}">
          ${item.icon}
          <span>${escapeHtml(item.label)}</span>
        </button>`
        )
        .join('')}
    </nav>
    <div class="sidebar-bottom">
      <div class="sidebar-quota-card">
        <div id="rev-sidebar-plan-label" style="font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-soft);margin-bottom:6px;">
          ${escapeHtml(formatReviewPlanName(getEffectiveReviewPlanKey()))}
        </div>
        <div id="rev-sidebar-counts" style="color:var(--ink-soft);line-height:1.45;font-size:12px;">
          ${formatSidebarCounts()}
        </div>
        <div id="rev-sidebar-storage-slot">${renderSidebarStorageHtml()}</div>
        ${
          state.session && !isCollabOnly
            ? `<button type="button" class="review-sidebar-plan-btn" id="rev-sidebar-plan-btn" style="width:100%;margin-top:10px;">
                ${isFreeReviewPlan(getEffectiveReviewPlanKey()) ? 'Upgrade Plan' : 'Manage Plan'}
              </button>`
            : ''
        }
      </div>
      ${
        state.session
          ? `<button type="button" class="sidebar-feedback-link" id="rev-sidebar-feedback-btn">Report an issue</button>`
          : ''
      }
    </div>
  `;
}

function renderWorkspaceTopbar() {
  const email = state.profile?.email || state.session?.user?.email || '';
  const rawName = String(state.profile?.name || '').trim();
  const userName = !isEmailLikeDisplayName(rawName, email) ? rawName : rawName || email || 'Account';
  const studioName = state.profile?.workspace?.name || state.profile?.agency || 'WedHub Review';
  const avatarUser = { name: userName, avatar: state.profile?.avatar || null };
  const isDarkTheme = document.documentElement.dataset.theme !== 'light';
  return `
    <div class="topbar-left">
      <button type="button" class="hamburger-btn" id="rev-toggle-sidebar-btn" aria-label="Toggle navigation">${reviewIcons.menu}</button>
      <button type="button" class="review-brand-btn" id="rev-home-logo" aria-label="WedHub Review">
        ${renderReviewLogo({ size: 'nav', logoUrl: getThemedLogoUrl() })}
      </button>
    </div>
    <div class="topbar-right">
      ${
        state.session
          ? `
        <button type="button" class="review-avatar-btn" id="rev-avatar-menu-btn" aria-label="Account menu" aria-expanded="${profileMenuOpen ? 'true' : 'false'}" title="${escapeHtml(userName)}">
          ${renderUserAvatar(avatarUser, 36)}
        </button>
        ${
          profileMenuOpen
            ? `
          <div class="review-profile-dropdown" id="rev-profile-dropdown" role="menu">
            <div class="review-profile-dropdown-header">
              <div class="review-profile-dd-name">${escapeHtml(userName)}</div>
              <div class="review-profile-dd-meta">${escapeHtml(formatReviewRoleLabel(state.profile?.role))} · ${escapeHtml(studioName)}</div>
            </div>
            <button type="button" class="review-profile-dropdown-item" id="rev-dd-account" role="menuitem">Account Details</button>
            <button type="button" class="review-profile-dropdown-item" id="rev-dd-billing" role="menuitem">Billing Details</button>
            <button
              type="button"
              class="review-profile-dropdown-item review-profile-theme-item"
              id="rev-dd-theme-toggle"
              role="switch"
              aria-checked="${isDarkTheme ? 'true' : 'false'}"
            >
              <span class="review-profile-theme-label">
                ${isDarkTheme ? MOON_SVG : SUN_SVG}
                <span>Theme: ${isDarkTheme ? 'Dark' : 'Light'}</span>
              </span>
              <span class="review-theme-switch ${isDarkTheme ? 'is-dark' : 'is-light'}" aria-hidden="true">
                <span class="review-theme-switch-thumb"></span>
              </span>
            </button>
            <button type="button" class="review-profile-dropdown-item is-danger" id="rev-signout-btn" role="menuitem">Log out</button>
          </div>`
            : ''
        }`
          : `<button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-signin-btn">Sign in</button>`
      }
    </div>
  `;
}

async function performSignOut() {
  profileMenuOpen = false;
  coreOnboardingModalOpen = false;
  await supabase.auth.signOut();
  state.session = null;
  state.profile = null;
  state.capabilities = null;
  state.reviewCustomer = null;
  state.storageUsage = null;
  state.suggestedCoreName = '';
  state.detail = null;
  state.bundle = {
    projects: [],
    collaboratorProjects: [],
    isCollaboratorOnly: false,
    clients: [],
    couples: [],
    couplePortals: [],
    latestVersionByProject: new Map(),
    versionCountByProject: new Map(),
    approvedDraftByProject: new Map()
  };
  resetWorkspaceCaches();
  destroyProjectPlayer();
  navigate('/');
}

async function refreshProfileFromDb(opts = {}) {
  if (opts?.customer) {
    state.reviewCustomer = opts.customer;
  }
  if (opts?.quota) {
    applyStorageQuotaPayload(opts.quota);
  } else {
    refreshSidebarStorage({ force: true });
  }
  updateSidebarPlanAndStorageInPlace();
  const authRes = await fetchSessionAndProfile().catch(() => ({ session: state.session, profile: state.profile }));
  if (authRes?.profile) {
    state.profile = authRes.profile;
    render();
  }
}

function bindShellEvents() {
  document.getElementById('rev-home-logo')?.addEventListener('click', (e) => {
    e.preventDefault();
    mobileSidebarOpen = false;
    profileMenuOpen = false;
    navigate('/');
  });
  document.getElementById('rev-toggle-sidebar-btn')?.addEventListener('click', () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      mobileSidebarOpen = !mobileSidebarOpen;
    } else {
      sidebarCollapsed = !sidebarCollapsed;
    }
    syncSidebarClasses();
  });
  document.getElementById('rev-mobile-close-btn')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
    syncSidebarClasses();
  });
  document.getElementById('rev-mobile-backdrop')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
    syncSidebarClasses();
  });
  document.querySelectorAll('[data-rev-side-path]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      mobileSidebarOpen = false;
      profileMenuOpen = false;
      navigate(btn.dataset.revSidePath || '/');
    });
  });
  document.getElementById('rev-signin-btn')?.addEventListener('click', () => {
    openSignInWithPendingInvite();
  });
  document.getElementById('rev-avatar-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    profileMenuOpen = !profileMenuOpen;
    syncWorkspaceTopbarOnly();
  });
  document.getElementById('rev-dd-account')?.addEventListener('click', () => {
    profileMenuOpen = false;
    syncWorkspaceTopbarOnly();
    openReviewAccountModal({
      profile: state.profile,
      session: state.session,
      reviewCustomer: state.reviewCustomer,
      storageUsage: state.storageUsage,
      initialTab: 'account',
      onProfileRefresh: refreshProfileFromDb,
      onSignedOut: performSignOut
    });
  });
  document.getElementById('rev-dd-billing')?.addEventListener('click', () => {
    profileMenuOpen = false;
    syncWorkspaceTopbarOnly();
    openReviewAccountModal({
      profile: state.profile,
      session: state.session,
      reviewCustomer: state.reviewCustomer,
      storageUsage: state.storageUsage,
      initialTab: 'billing',
      onProfileRefresh: refreshProfileFromDb,
      onSignedOut: performSignOut
    });
  });
  document.getElementById('rev-dd-theme-toggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('wedhub_review_theme', next);
    } catch {
      // ignore storage errors
    }
    syncWorkspaceTopbarOnly();
  });
  document.getElementById('rev-sidebar-plan-btn')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
    openReviewAccountModal({
      profile: state.profile,
      session: state.session,
      reviewCustomer: state.reviewCustomer,
      storageUsage: state.storageUsage,
      initialTab: 'billing',
      onProfileRefresh: refreshProfileFromDb,
      onSignedOut: performSignOut
    });
  });
  document.getElementById('rev-dd-issue')?.addEventListener('click', () => {
    profileMenuOpen = false;
    syncWorkspaceTopbarOnly();
    openReviewReportIssueModal({ session: state.session, profile: state.profile, planKey: getEffectiveReviewPlanKey() });
  });
  document.getElementById('rev-sidebar-feedback-btn')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
    openReviewReportIssueModal({ session: state.session, profile: state.profile, planKey: getEffectiveReviewPlanKey() });
  });
  document.getElementById('rev-signout-btn')?.addEventListener('click', performSignOut);
}

function render({ focusId = '', caret = null, resetScroll = false } = {}) {
  const runRender = () => {
    applySiteMeta();
    const root = document.getElementById('review-app');
    if (!root) return;

  const isPublicOrGallery = state.route === 'public' || state.route === 'gallery';
  const isSignedOutLanding = !state.loading && !state.session && !isPublicOrGallery && state.route !== 'admin';
  if (isSignedOutLanding) {
    root.innerHTML = renderLanding();
    bindLanding();
    return;
  }

  // Public screening link (/r/<slug>, /<client>/<couple>/<year>/<deliverable>), Master Gallery (/<client>/<couple>), and signed-out Admin gate
  if (isPublicOrGallery || (!state.session && state.route === 'admin')) {
    const bodyHtml = state.loading
      ? renderTheaterSkeleton()
      : state.route === 'gallery'
        ? renderGalleryView({ galleryState: state.galleryState })
        : state.route === 'public'
          ? renderPublicView({ state: state.publicState, gallerySlug: state.gallerySlug })
          : renderAdminView({ session: state.session, adminState: state.adminState });
    root.innerHTML = `${renderTopbar()}${bodyHtml}`;
    bindTopbar();
    if (state.loading) return;
    if (state.route === 'gallery') {
      bindGalleryEvents({
        gallerySlug: state.gallerySlug,
        galleryState: state.galleryState,
        onStateChange: (next) => {
          state.galleryState = next;
          if (next.settings) state.settings = next.settings;
          if (next.unlocked && next.header) {
            setCachedGallery(state.gallerySlug, {
              header: next.header,
              deliverables: next.deliverables || [],
              settings: next.settings || null
            });
          }
          render();
        },
        onNavigate: (path) => navigate(path)
      });
    } else if (state.route === 'public') {
      bindPublicEvents({
        slug: state.publicSlug,
        gallerySlug: state.gallerySlug,
        state: state.publicState,
        onStateChange: (next) => {
          state.publicState = next;
          if (next.settings) state.settings = next.settings;
          if (next.unlocked && next.data?.project) {
            setCachedPublic(state.publicSlug, {
              header: next.header || next.data.project,
              data: next.data,
              settings: next.settings || null
            });
          }
          render();
        },
        onNavigate: (path) => navigate(path)
      });
    } else {
      bindAdminEvents({
        onBack: () => navigate('/'),
        onReloadAdmin: ({ renderOnly = false } = {}) => {
          if (renderOnly) render();
          else loadAdmin();
        },
        onSettingsUpdated: (nextSettings) => {
          state.settings = nextSettings;
          state.adminState = { ...state.adminState, settings: nextSettings };
          render();
        }
      });
    }
    return;
  }

  // Authenticated workspace uses Music's exact .app-shell + .sidebar layout
  const isCollabOnly = Boolean(state.bundle?.isCollaboratorOnly);
  const isPro = isCurrentWorkspacePro();
  let bodyHtml = '';
  if (state.loading) {
    bodyHtml = state.route === 'project' ? renderTheaterSkeleton() : renderWorkspaceSkeleton();
  } else if (!isCollabOnly && state.route === 'admin') {
    bodyHtml = renderAdminView({ session: state.session, adminState: state.adminState });
  } else if (!isCollabOnly && state.route === 'studio') {
    bodyHtml = renderStudioView({ profile: state.profile, bundle: state.bundle, capabilities: state.capabilities });
  } else if (state.route === 'project' && state.detail) {
    bodyHtml = renderProjectView({
      detail: state.detail,
      profile: state.profile,
      capabilities: state.capabilities,
      backLabel: 'Projects'
    });
  } else {
    bodyHtml = renderProjectsView({ profile: state.profile, bundle: state.bundle, capabilities: state.capabilities, isPro });
  }

  root.innerHTML = `
    <div class="app-shell" id="review-persistent-shell">
      <header class="topbar">${renderWorkspaceTopbar()}</header>
      <div class="app-body">
        <div class="mobile-sidebar-backdrop ${mobileSidebarOpen ? 'is-open' : ''}" id="rev-mobile-backdrop"></div>
        <aside class="sidebar ${sidebarCollapsed ? 'is-collapsed' : ''} ${mobileSidebarOpen ? 'is-mobile-open' : ''}" id="rev-sidebar">
          ${renderSidebarNav()}
        </aside>
        <div class="workspace-stage">
          <main class="main-content ${state.route === 'project' ? 'review-main--theater' : ''}" id="rev-page-slot">
            ${bodyHtml}
          </main>
        </div>
      </div>
    </div>
  `;
  bindShellEvents();

  if (state.loading) return;

  if (state.route === 'admin' && !isCollabOnly) {
    bindAdminEvents({
      onBack: () => navigate('/'),
      onReloadAdmin: ({ renderOnly = false } = {}) => {
        if (renderOnly) render();
        else loadAdmin();
      },
      onSettingsUpdated: (nextSettings) => {
        state.settings = nextSettings;
        state.adminState = { ...state.adminState, settings: nextSettings };
        render();
      }
    });
  } else if (state.route === 'studio' && !isCollabOnly) {
    bindStudioEvents({
      profile: state.profile,
      bundle: state.bundle,
      capabilities: state.capabilities,
      onCapabilitiesUpdated: (nextCaps) => {
        if (nextCaps) state.capabilities = nextCaps;
      },
      onNavigateProjects: () => navigate('/projects'),
      onOpenCoupleInPortal: ({ clientId, coupleNames }) => {
        focusCoupleInProjects({ clientId, coupleNames });
        navigate('/projects');
      },
      onClientDeleted: ({ clientId, res }) => {
        const deletedIds = new Set(
          Array.isArray(res?.deletedDeliverableIds) && res.deletedDeliverableIds.length
            ? res.deletedDeliverableIds
            : (state.bundle.projects || []).filter((p) => p.client_id === clientId).map((p) => p.id)
        );
        const nextLatest = new Map(state.bundle.latestVersionByProject || []);
        const nextCounts = new Map(state.bundle.versionCountByProject || []);
        const nextApproved = new Map(state.bundle.approvedDraftByProject || []);
        for (const pid of deletedIds) {
          nextLatest.delete(pid);
          nextCounts.delete(pid);
          nextApproved.delete(pid);
          projectDetailCache.delete(pid);
        }
        if (state.detail?.project?.id && deletedIds.has(state.detail.project.id)) {
          state.detail = null;
        }
        state.bundle = {
          ...state.bundle,
          clients: (state.bundle.clients || []).filter((c) => c.id !== clientId),
          couples: (state.bundle.couples || []).filter((cp) => cp.client_id !== clientId),
          reviewCouplePortals: (state.bundle.reviewCouplePortals || []).filter((rp) => rp.client_id !== clientId),
          couplePortals: (state.bundle.couplePortals || []).filter((cp) => cp.client_id !== clientId),
          projects: (state.bundle.projects || []).filter((p) => p.client_id !== clientId && !deletedIds.has(p.id)),
          latestVersionByProject: nextLatest,
          versionCountByProject: nextCounts,
          approvedDraftByProject: nextApproved
        };
        bundleFetchedAt = Date.now();
        if (res?.quota) applyStorageQuotaPayload(res.quota);
        else refreshSidebarStorage({ force: true });
        render();
        updateSidebarCountsInPlace();
      },
      onCoupleDeleted: ({ coupleId, res }) => {
        const deletedIds = new Set(
          Array.isArray(res?.deletedDeliverableIds) && res.deletedDeliverableIds.length
            ? res.deletedDeliverableIds
            : (state.bundle.projects || []).filter((p) => p.couple_id === coupleId).map((p) => p.id)
        );
        const nextLatest = new Map(state.bundle.latestVersionByProject || []);
        const nextCounts = new Map(state.bundle.versionCountByProject || []);
        const nextApproved = new Map(state.bundle.approvedDraftByProject || []);
        for (const pid of deletedIds) {
          nextLatest.delete(pid);
          nextCounts.delete(pid);
          nextApproved.delete(pid);
          projectDetailCache.delete(pid);
        }
        if (state.detail?.project?.id && deletedIds.has(state.detail.project.id)) {
          state.detail = null;
        }
        state.bundle = {
          ...state.bundle,
          couples: (state.bundle.couples || []).filter((cp) => cp.id !== coupleId),
          reviewCouplePortals: (state.bundle.reviewCouplePortals || []).filter((rp) => rp.couple_id !== coupleId),
          couplePortals: (state.bundle.couplePortals || []).filter((cp) => cp.couple_id !== coupleId),
          projects: (state.bundle.projects || []).filter((p) => p.couple_id !== coupleId && !deletedIds.has(p.id)),
          latestVersionByProject: nextLatest,
          versionCountByProject: nextCounts,
          approvedDraftByProject: nextApproved
        };
        bundleFetchedAt = Date.now();
        if (res?.quota) applyStorageQuotaPayload(res.quota);
        else refreshSidebarStorage({ force: true });
        render();
        updateSidebarCountsInPlace();
      },
      onReload: ({ localOnly = false, focusId: nextFocus, caret: nextCaret } = {}) => {
        if (localOnly) render({ focusId: nextFocus, caret: nextCaret });
        else loadDashboard({ force: true });
      }
    });
  } else if (state.session && state.route === 'project' && state.detail) {
    bindProjectEvents({
      detail: state.detail,
      profile: state.profile,
      capabilities: state.capabilities,
      onBack: () => navigate('/projects'),
      onDetailMutated: (nextDetail, { syncBundle = false } = {}) => {
        state.detail = nextDetail;
        if (nextDetail?.project?.id) {
          projectDetailCache.set(nextDetail.project.id, { detail: nextDetail, fetchedAt: Date.now() });
          if (syncBundle && bundleFetchedAt > 0) {
            const pid = nextDetail.project.id;
            const latestVer = sortVersionsByDraftDesc(nextDetail.versions || [])[0] || null;
            state.bundle = {
              ...state.bundle,
              projects: (state.bundle.projects || []).map((p) =>
                p.id === pid
                  ? {
                      ...p,
                      title: nextDetail.project.title ?? p.title,
                      status: nextDetail.project.status ?? p.status,
                      share_role: nextDetail.project.share_role ?? p.share_role,
                      comments_enabled: nextDetail.project.comments_enabled ?? p.comments_enabled,
                      feedback_closed_at: nextDetail.project.feedback_closed_at ?? p.feedback_closed_at
                    }
                  : p
              ),
              latestVersionByProject: new Map(state.bundle.latestVersionByProject || []).set(pid, latestVer),
              versionCountByProject: new Map(state.bundle.versionCountByProject || []).set(
                pid,
                (nextDetail.versions || []).length
              )
            };
            if (!latestVer) state.bundle.latestVersionByProject.delete(pid);
          }
        }
      },
      onSilentRefresh: async () => {
        if (!state.projectId) return null;
        const fresh = await fetchProjectDetail(state.projectId);
        if (fresh.error) {
          showToast(fresh.error, 'error');
          return null;
        }
        state.detail = fresh;
        projectDetailCache.set(state.projectId, { detail: fresh, fetchedAt: Date.now() });
        return fresh;
      },
      onSwitchView: () => render(),
      onVersionDeleted: ({ deletedId, nextDetail, nextQuota } = {}) => {
        const pid = nextDetail?.project?.id || state.projectId;
        const filtered = nextDetail || (state.detail
          ? {
              ...state.detail,
              versions: (state.detail.versions || []).filter((v) => v.id !== deletedId),
              comments: (state.detail.comments || []).filter((c) => c.version_id !== deletedId)
            }
          : null);
        if (filtered) {
          state.detail = filtered;
          if (pid) {
            projectDetailCache.set(pid, { detail: filtered, fetchedAt: Date.now() });
            if (bundleFetchedAt > 0 && state.bundle) {
              const latestVer = sortVersionsByDraftDesc(filtered.versions || [])[0] || null;
              const nextLatest = new Map(state.bundle.latestVersionByProject || []);
              const nextCounts = new Map(state.bundle.versionCountByProject || []);
              const nextApproved = new Map(state.bundle.approvedDraftByProject || []);
              if (latestVer) nextLatest.set(pid, latestVer);
              else nextLatest.delete(pid);
              nextCounts.set(pid, (filtered.versions || []).length);
              const latestApproved = sortVersionsByDraftDesc(
                (filtered.versions || []).filter((v) => v.approved_for_client_at)
              )[0] || null;
              if (latestApproved) nextApproved.set(pid, latestApproved);
              else nextApproved.delete(pid);
              state.bundle = {
                ...state.bundle,
                latestVersionByProject: nextLatest,
                versionCountByProject: nextCounts,
                approvedDraftByProject: nextApproved
              };
            }
          }
        }
        if (nextQuota) applyStorageQuotaPayload(nextQuota);
        else refreshSidebarStorage({ force: true });
        destroyProjectPlayer();
        render();
        // Quiet background sync so any freshly signed playback_url or server state stays in sync
        if (pid) {
          fetchProjectDetail(pid)
            .then((fresh) => {
              if (fresh?.error) return;
              projectDetailCache.set(pid, { detail: fresh, fetchedAt: Date.now() });
              if (state.route === 'project' && state.projectId === pid) {
                const prevSig = (state.detail?.versions || []).map((v) => `${v.id}:${v.playback_url ? 1 : 0}`).join('|');
                const nextSig = (fresh.versions || []).map((v) => `${v.id}:${v.playback_url ? 1 : 0}`).join('|');
                state.detail = fresh;
                if (prevSig !== nextSig && !isUserActivelyEditing()) render();
              }
            })
            .catch(() => {});
        }
      }
    });
  } else if (state.session) {
    bindProjectsEvents({
      profile: state.profile,
      bundle: state.bundle,
      settings: state.settings,
      onOpenProject: (id) => {
        returnRoute = 'projects';
        navigate(`/project/${encodeURIComponent(id)}`);
      },
      onDeleteProject: async (project) => {
        if (!project?.id) return;
        const pid = project.id;
        closeReviewModal();
        const prevBundle = state.bundle;
        const prevDetail = projectDetailCache.get(pid);

        const nextLatest = new Map(prevBundle.latestVersionByProject || []);
        const nextCounts = new Map(prevBundle.versionCountByProject || []);
        const nextApproved = new Map(prevBundle.approvedDraftByProject || []);
        nextLatest.delete(pid);
        nextCounts.delete(pid);
        nextApproved.delete(pid);

        state.bundle = {
          ...prevBundle,
          projects: (prevBundle.projects || []).filter((p) => p.id !== pid),
          latestVersionByProject: nextLatest,
          versionCountByProject: nextCounts,
          approvedDraftByProject: nextApproved
        };
        projectDetailCache.delete(pid);
        if (state.detail?.project?.id === pid) state.detail = null;
        render();
        updateSidebarCountsInPlace();

        const res = await deleteReviewDeliverableChecked(pid);
        if (!res?.ok) {
          state.bundle = prevBundle;
          if (prevDetail) projectDetailCache.set(pid, prevDetail);
          render();
          updateSidebarCountsInPlace();
          showToast(res?.error || 'Could not delete deliverable.', 'error');
          return;
        }
        bundleFetchedAt = Date.now();
        if (res.quota) applyStorageQuotaPayload(res.quota);
        else refreshSidebarStorage({ force: true });
        showToast(`Deleted "${project.title}".`, 'success');
      },
      onNavigateStudio: () => navigate('/studio'),
      onReload: ({ localOnly = false, focusId: nextFocus, caret: nextCaret } = {}) => {
        if (localOnly) render({ focusId: nextFocus, caret: nextCaret });
        else loadDashboard({ force: true });
      }
    });
  }

  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) {
      el.focus({ preventScroll: true });
      if (typeof caret === 'number' && typeof el.setSelectionRange === 'function') {
        el.setSelectionRange(caret, caret);
      }
    }
  }
  };
  if (resetScroll) return runRender();
  return preserveScroll(runRender);
}

function isDashboardRoute(route) {
  return route === 'projects' || route === 'studio';
}

function formatSidebarCounts() {
  if (state.bundle?.isCollaboratorOnly) {
    const prj = state.bundle.projects?.length || 0;
    return `${prj} Invited Deliverable${prj === 1 ? '' : 's'}`;
  }
  const cli = state.bundle.clients?.length || 0;
  const cpl = state.bundle.couples?.length || 0;
  const prj = state.bundle.projects?.length || 0;
  return `${cli} Client${cli === 1 ? '' : 's'} · ${cpl} Couple${cpl === 1 ? '' : 's'} · ${prj} Deliverable${prj === 1 ? '' : 's'}`;
}

function updateSidebarCountsInPlace() {
  const el = document.getElementById('rev-sidebar-counts');
  if (el) el.textContent = formatSidebarCounts();
}

function fetchBundleOnce() {
  if (bundleInFlight) return bundleInFlight;
  bundleInFlight = fetchWorkspaceReviewBundle({ profile: state.profile })
    .then((bundle) => {
      if (!bundle.error) {
        state.bundle = bundle;
        bundleFetchedAt = Date.now();
        updateSidebarCountsInPlace();
      }
      return bundle;
    })
    .finally(() => {
      bundleInFlight = null;
    });
  return bundleInFlight;
}

async function loadDashboard({ force = false } = {}) {
  if (!state.session) {
    state.loading = false;
    render();
    return;
  }

  const hasCache = bundleFetchedAt > 0;
  const isStale = !hasCache || Date.now() - bundleFetchedAt >= CACHE_STALE_MS;

  if (hasCache) {
    // Render immediately from cache with zero blocking loader
    state.loading = false;
    render();
    if (!force && !isStale) return;

    const bundle = await fetchBundleOnce();
    if (bundle.error) {
      if (force) showToast(bundle.error, 'error');
      return;
    }
    if (isDashboardRoute(state.route) && !isUserActivelyEditing()) {
      render();
    }
    return;
  }

  state.loading = true;
  render();
  const bundle = await fetchBundleOnce();
  if (bundle.error) showToast(bundle.error, 'error');
  state.loading = false;
  if (isDashboardRoute(state.route)) render();
}

async function loadProject(projectId, { force = false } = {}) {
  if (!projectId) return;
  if (state.session && (!state.capabilities || Date.now() - capabilitiesFetchedAt >= CACHE_STALE_MS)) {
    const prevCapsSig = JSON.stringify(state.capabilities?.permissions || null);
    fetchMyReviewCapabilities()
      .then((res) => {
        if (res?.ok) {
          capabilitiesFetchedAt = Date.now();
          const nextCapsSig = JSON.stringify(res.permissions || null);
          state.capabilities = res;
          if (prevCapsSig !== nextCapsSig && state.route === 'project' && state.projectId === projectId && !isUserActivelyEditing()) {
            render();
          }
        }
      })
      .catch(() => {});
  }
  // Ensure bottom-left sidebar counts populate quietly even when opening /project/:id directly
  if (state.session && bundleFetchedAt === 0 && !bundleInFlight) {
    fetchBundleOnce().catch(() => {});
  }
  const cached = projectDetailCache.get(projectId);
  const isStale = !cached || Date.now() - cached.fetchedAt >= CACHE_STALE_MS;

  const knownProject = (state.bundle?.projects || []).find((p) => p.id === projectId) || null;
  const isCollaboratorKnown = Boolean(state.bundle?.isCollaboratorOnly);
  const fetchOpts = knownProject ? { knownProject, isCollaboratorKnown } : {};

  if (cached && !force) {
    state.detail = cached.detail;
    state.loading = false;
    render();
    if (!isStale) return;
    // Quiet background refresh only when stale — never wipes player or shows loader
    const fresh = await fetchProjectDetail(projectId, fetchOpts);
    if (!fresh.error) {
      projectDetailCache.set(projectId, { detail: fresh, fetchedAt: Date.now() });
      if (state.route === 'project' && state.projectId === projectId) {
        const prevVerKey = (state.detail?.versions || []).map((v) => `${v.id}:${v.status}`).join('|');
        const nextVerKey = (fresh.versions || []).map((v) => `${v.id}:${v.status}`).join('|');
        state.detail = fresh;
        if (prevVerKey !== nextVerKey && !isUserActivelyEditing()) render();
      }
    }
    return;
  }

  // Render immediately from cached project metadata while fetching versions/comments in parallel
  state.loading = !knownProject;
  if (knownProject) {
    state.detail = { project: knownProject, isCollaborator: isCollaboratorKnown, loadingVersions: true, collaborators: [], versions: [], comments: [] };
  }
  render();
  const detail = await fetchProjectDetail(projectId, fetchOpts);
  if (detail.error) {
    showToast(detail.error, 'error');
    navigate('/');
    return;
  }
  projectDetailCache.set(projectId, { detail, fetchedAt: Date.now() });
  state.detail = detail;
  state.loading = false;
  if (state.route === 'project' && state.projectId === projectId) render();
}

async function loadGallery(gallerySlug) {
  destroyPublicPlayer();
  state.loading = false;

  let storedPin = '';
  try {
    storedPin = sessionStorage.getItem(`wedhub_review_pin:${gallerySlug}`) || '';
  } catch {
    storedPin = '';
  }

  const cached = storedPin ? getCachedGallery(gallerySlug) : null;
  if (cached && storedPin) {
    // 0ms instant render from SWR cache, silently revalidate in background
    if (cached.settings) state.settings = cached.settings;
    state.galleryState = {
      loading: false,
      unlocked: true,
      pin: storedPin,
      error: '',
      locked: false,
      header: cached.header,
      deliverables: Array.isArray(cached.deliverables) ? cached.deliverables : [],
      settings: cached.settings || state.settings
    };
    render();

    unlockPublicGallery(gallerySlug, storedPin).then((unlocked) => {
      if (state.route !== 'gallery' || state.gallerySlug !== gallerySlug) return;
      if (unlocked.ok) {
        const nextPayload = {
          header: unlocked.gallery || cached.header,
          deliverables: Array.isArray(unlocked.deliverables) ? unlocked.deliverables : [],
          settings: unlocked.settings || state.settings
        };
        setCachedGallery(gallerySlug, nextPayload);
        const prevSig = JSON.stringify(state.galleryState.deliverables || []);
        const nextSig = JSON.stringify(nextPayload.deliverables);
        state.galleryState = { ...state.galleryState, ...nextPayload };
        if (nextPayload.settings) state.settings = nextPayload.settings;
        if (prevSig !== nextSig) render();
      } else if (unlocked.status === 401) {
        galleryPayloadCache.delete(gallerySlug);
        clearSessionCache(`wedhub_review_cache:gallery:${gallerySlug}`);
        try {
          sessionStorage.removeItem(`wedhub_review_pin:${gallerySlug}`);
        } catch {
          // ignore
        }
        state.galleryState = { ...state.galleryState, unlocked: false, pin: '', deliverables: [] };
        render();
      }
    });
    return;
  }

  state.galleryState = {
    loading: true,
    unlocked: false,
    pin: '',
    error: '',
    locked: false,
    header: null,
    deliverables: [],
    settings: state.settings
  };
  render();

  if (storedPin) {
    const unlocked = await unlockPublicGallery(gallerySlug, storedPin);
    if (unlocked.ok) {
      const payload = {
        header: unlocked.gallery,
        deliverables: Array.isArray(unlocked.deliverables) ? unlocked.deliverables : [],
        settings: unlocked.settings || state.settings
      };
      setCachedGallery(gallerySlug, payload);
      if (unlocked.settings) state.settings = unlocked.settings;
      state.galleryState = {
        loading: false,
        unlocked: true,
        pin: storedPin,
        error: '',
        locked: false,
        ...payload
      };
      render();
      return;
    }
    if (unlocked.status === 401) {
      try {
        sessionStorage.removeItem(`wedhub_review_pin:${gallerySlug}`);
      } catch {
        // ignore
      }
    }
  }

  const res = await fetchPublicGalleryHeader(gallerySlug);
  if (!res.ok) {
    state.galleryState = {
      ...state.galleryState,
      loading: false,
      error: res.error || 'Gallery not found.'
    };
    render();
    return;
  }
  if (res.settings) state.settings = res.settings;

  state.galleryState = {
    loading: false,
    unlocked: false,
    pin: '',
    error: '',
    locked: false,
    header: res.gallery,
    deliverables: [],
    settings: res.settings || state.settings
  };
  render();
}

async function loadPublic(slug) {
  destroyPublicPlayer();
  state.loading = false;

  // Fast path: try cached sessionStorage PIN + SWR payload cache before falling back to network
  let storedPin = '';
  let storedKey = '';
  try {
    if (state.gallerySlug) {
      const gPin = sessionStorage.getItem(`wedhub_review_pin:${state.gallerySlug}`) || '';
      if (gPin) {
        storedPin = gPin;
        storedKey = `wedhub_review_pin:${state.gallerySlug}`;
      }
    }
    if (!storedPin) {
      const sPin = sessionStorage.getItem(`wedhub_review_pin_slug:${slug}`) || '';
      if (sPin) {
        storedPin = sPin;
        storedKey = `wedhub_review_pin_slug:${slug}`;
      }
    }
  } catch {
    storedPin = '';
  }

  const guestToken = getOrCreateGuestToken();
  const cached = storedPin ? getCachedPublic(slug) : null;
  if (cached && storedPin && cached.data?.project) {
    // 0ms instant render from SWR cache, silently revalidate in background without wiping player
    if (cached.settings) state.settings = cached.settings;
    state.publicState = {
      loading: false,
      unlocked: true,
      pin: storedPin,
      error: '',
      locked: false,
      expired: false,
      feedbackClosed: false,
      header: cached.header || cached.data.project,
      data: cached.data,
      settings: cached.settings || state.settings
    };
    render();

    unlockPublicProject(slug, storedPin, guestToken).then((unlocked) => {
      if (state.route !== 'public' || state.publicSlug !== slug) return;
      if (unlocked.ok) {
        const nextData = {
          project: unlocked.project,
          versions: unlocked.versions || [],
          comments: unlocked.comments || []
        };
        setCachedPublic(slug, {
          header: unlocked.project,
          data: nextData,
          settings: unlocked.settings || state.settings
        });
        const prevVerIds = (state.publicState.data?.versions || []).map((v) => v.id).join('|');
        const nextVerIds = nextData.versions.map((v) => v.id).join('|');
        const prevCmtSig = (state.publicState.data?.comments || []).map((c) => `${c.id}:${c.body}:${c.resolved}`).join('|');
        const nextCmtSig = nextData.comments.map((c) => `${c.id}:${c.body}:${c.resolved}`).join('|');
        state.publicState = {
          ...state.publicState,
          header: unlocked.project,
          data: nextData,
          settings: unlocked.settings || state.settings
        };
        if (unlocked.settings) state.settings = unlocked.settings;
        if (prevVerIds !== nextVerIds || (prevCmtSig !== nextCmtSig && !isUserActivelyEditing())) {
          render();
        }
      } else if (unlocked.status === 401) {
        publicPayloadCache.delete(slug);
        clearSessionCache(`wedhub_review_cache:public:${slug}`);
        try {
          if (storedKey) sessionStorage.removeItem(storedKey);
          sessionStorage.removeItem(`wedhub_review_pin_slug:${slug}`);
        } catch {
          // ignore
        }
        state.publicState = { ...state.publicState, unlocked: false, pin: '', data: null };
        render();
      }
    });
    return;
  }

  state.publicState = {
    loading: true,
    unlocked: false,
    pin: '',
    error: '',
    locked: false,
    expired: false,
    feedbackClosed: false,
    header: null,
    data: null,
    settings: state.settings
  };
  render();

  if (storedPin) {
    const unlocked = await unlockPublicProject(slug, storedPin, guestToken);
    if (unlocked.ok) {
      const nextData = { project: unlocked.project, versions: unlocked.versions || [], comments: unlocked.comments || [] };
      setCachedPublic(slug, { header: unlocked.project, data: nextData, settings: unlocked.settings || state.settings });
      if (unlocked.settings) state.settings = unlocked.settings;
      state.publicState = {
        loading: false,
        unlocked: true,
        pin: storedPin,
        error: '',
        locked: false,
        expired: false,
        feedbackClosed: false,
        header: unlocked.project,
        data: nextData,
        settings: unlocked.settings || state.settings
      };
      render();
      return;
    }
    if (unlocked.status === 401) {
      try {
        if (storedKey) sessionStorage.removeItem(storedKey);
        sessionStorage.removeItem(`wedhub_review_pin_slug:${slug}`);
      } catch {
        // ignore
      }
    }
    if (unlocked.expired || unlocked.status === 410) {
      state.publicState = {
        loading: false,
        unlocked: false,
        pin: '',
        error: unlocked.error || 'This review link has expired.',
        locked: false,
        expired: true,
        feedbackClosed: false,
        header: unlocked.project || null,
        data: null,
        settings: unlocked.settings || state.settings
      };
      render();
      return;
    }
  }

  const res = await fetchPublicHeader(slug);
  if (!res.ok) {
    state.publicState = {
      ...state.publicState,
      loading: false,
      expired: Boolean(res.expired || res.status === 410),
      header: res.project || null,
      error: res.error || 'Review link not found.'
    };
    render();
    return;
  }

  if (res.settings) state.settings = res.settings;

  if (res.project?.pinMode === 'none') {
    const unlocked = await unlockPublicProject(slug, '', guestToken);
    if (unlocked.ok) {
      const nextData = { project: unlocked.project, versions: unlocked.versions || [], comments: unlocked.comments || [] };
      setCachedPublic(slug, { header: res.project, data: nextData, settings: unlocked.settings || state.settings });
      state.publicState = {
        loading: false,
        unlocked: true,
        pin: '',
        error: '',
        locked: false,
        expired: false,
        feedbackClosed: false,
        header: res.project,
        data: nextData,
        settings: unlocked.settings || state.settings
      };
      render();
      return;
    }
  }

  state.publicState = {
    loading: false,
    unlocked: false,
    pin: '',
    error: '',
    locked: false,
    expired: false,
    feedbackClosed: false,
    header: res.project,
    data: null,
    settings: res.settings || state.settings
  };
  render();
}

async function loadAdmin({ force = false } = {}) {
  state.loading = false;
  if (!state.session) {
    state.adminState = { loading: false, error: '', admin: null, settings: null, stats: null };
    render();
    return;
  }
  if (bundleFetchedAt === 0 && !bundleInFlight) {
    fetchBundleOnce().catch(() => {});
  }
  const hasCache = adminFetchedAt > 0 && Boolean(state.adminState?.settings);
  const isStale = !hasCache || Date.now() - adminFetchedAt >= CACHE_STALE_MS;

  if (hasCache) {
    render();
    if (!force && !isStale) return;
  } else {
    state.adminState = { loading: true, error: '', admin: null, settings: null, stats: null };
    render();
  }

  if (!adminInFlight) {
    adminInFlight = fetchAdminState().finally(() => {
      adminInFlight = null;
    });
  }
  const res = await adminInFlight;
  if (!res.ok) {
    if (!hasCache || force) {
      state.adminState = { loading: false, error: res.error || 'Access denied.', admin: null, settings: null, stats: null };
    }
  } else {
    adminFetchedAt = Date.now();
    state.adminState = { loading: false, error: '', admin: res.admin, settings: res.settings, stats: res.stats };
    if (res.settings) state.settings = res.settings;
  }
  if (state.route === 'admin' && (!hasCache || force || !isUserActivelyEditing())) {
    render();
  }
}

function navigate(path) {
  const prevFull = window.location.pathname + window.location.search;
  const isNewRoute = prevFull !== path;
  destroyProjectPlayer();
  destroyPublicPlayer();
  if (isNewRoute) {
    window.history.pushState({}, '', path);
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
    const slot = document.getElementById('rev-page-slot');
    if (slot) slot.scrollTop = 0;
  }
  const parsed = parseRouteFromUrl();
  state.route = parsed.route;
  state.projectId = parsed.projectId || '';
  state.publicSlug = parsed.publicSlug || '';
  state.gallerySlug = parsed.gallerySlug || '';
  routeCurrent();
  maybeOpenCoreProfileOnboarding();
}

function routeCurrent() {
  if (/^\/portals\/?$/i.test(window.location.pathname || '')) {
    window.history.replaceState({}, '', '/projects');
  }
  if (state.route === 'gallery') return loadGallery(state.gallerySlug);
  if (state.route === 'public') return loadPublic(state.publicSlug);
  if (state.route === 'admin') return loadAdmin();
  if (state.route === 'project' && state.session) return loadProject(state.projectId);
  return loadDashboard();
}

function hasLocalSupabaseSession() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || '';
      if (/^sb-.*-auth-token$/.test(k)) {
        const raw = localStorage.getItem(k) || '';
        if (raw && raw !== 'null' && raw !== '{}') return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

const AUTH_ERROR_MESSAGES = {
  email_otp_exists: 'This email is already registered with Email OTP. Please sign in using OTP instead.',
  google_oauth_denied: 'Google sign-in was cancelled or denied.',
  google_oauth_invalid_state: 'Google sign-in verification expired. Please try again.',
  google_oauth_config: 'Google sign-in is not configured properly on the server.',
  google_oauth_failed: 'Could not complete Google sign-in. Please try again.'
};

let bootInFlight = false;
let pendingReboot = false;

function hasAuthCallbackHash() {
  try {
    const h = String(window.location.hash || '');
    return h.includes('access_token=') || h.includes('refresh_token=');
  } catch {
    return false;
  }
}

function clearAuthCallbackHash({ redirectHomeToProjects = false } = {}) {
  try {
    if (!window.history?.replaceState) return;
    const isHome = window.location.pathname === '/' || window.location.pathname === '';
    const hasHash = hasAuthCallbackHash();
    if (!hasHash && !(redirectHomeToProjects && isHome)) return;
    const target = redirectHomeToProjects && isHome ? `/projects${window.location.search || ''}` : `${window.location.pathname}${window.location.search || ''}`;
    window.history.replaceState({}, '', target);
  } catch {
    // ignore history errors
  }
}

function handleAuthErrorQuery() {
  try {
    const params = new URLSearchParams(window.location.search || '');
    const code = params.get('auth_error') || '';
    if (!code) return;
    const msg = AUTH_ERROR_MESSAGES[code] || 'Sign-in could not be completed. Please try again.';
    showToast(msg, 'error');
    params.delete('auth_error');
    const qs = params.toString();
    if (window.history?.replaceState) {
      window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash || ''}`);
    }
  } catch {
    // ignore query parse errors
  }
}

async function boot() {
  if (bootInFlight) {
    pendingReboot = true;
    return;
  }
  bootInFlight = true;
  try {
    await runBootInner();
  } finally {
    bootInFlight = false;
    if (pendingReboot) {
      pendingReboot = false;
      boot();
    }
  }
}

async function runBootInner() {
  try {
    const savedTheme = localStorage.getItem('wedhub_review_theme');
    if (savedTheme === 'light' || savedTheme === 'dark') {
      document.documentElement.dataset.theme = savedTheme;
    }
  } catch {
    // ignore
  }
  handleAuthErrorQuery();

  const parsed = parseRouteFromUrl();
  state.route = parsed.route;
  state.projectId = parsed.projectId || '';
  state.publicSlug = parsed.publicSlug || '';
  state.gallerySlug = parsed.gallerySlug || '';

  // Couple View & Master Gallery never require login and receive settings directly from /api/review/public
  if (state.route === 'public' || state.route === 'gallery') {
    state.loading = false;
    state.session = null;
    routeCurrent();
    return;
  }

  const hasOAuthHash = hasAuthCallbackHash();
  const isDefaultPublicLanding =
    (state.route === 'projects' || state.route === 'studio') &&
    !hasLocalSupabaseSession() &&
    !hasOAuthHash;

  const pendingInviteToken = readPendingInviteToken();

  // Instant cold load: render signed-out landing page on frame 1 without waiting for network
  if (isDefaultPublicLanding) {
    state.loading = false;
    state.session = null;
    render();
    if (pendingInviteToken) {
      openSignInWithPendingInvite({ blurLanding: true });
    }
    Promise.allSettled([fetchPublicReviewSiteSettings(), fetchSessionAndProfile()]).then(
      async ([siteSettled, authSettled]) => {
        const siteSettings = siteSettled.status === 'fulfilled' ? siteSettled.value : null;
        const authRes = authSettled.status === 'fulfilled' ? authSettled.value : { session: null, profile: null };
        let needsRender = false;
        if (siteSettings) {
          state.settings = siteSettings;
          needsRender = true;
        }
        if (authRes?.session) {
          state.session = authRes.session;
          state.profile = authRes.profile || null;
          clearAuthCallbackHash({ redirectHomeToProjects: true });
          const activeInvite = readPendingInviteToken();
          if (activeInvite) {
            await processPendingStudioInvite(activeInvite);
          }
          maybeTouchReviewSession(state.session);
          refreshSidebarStorage();
          fetchMyReviewCapabilities()
            .then((res) => {
              if (res?.ok) {
                state.capabilities = res;
                if (isDashboardRoute(state.route) || state.route === 'project') render();
              }
            })
            .catch(() => {});
          routeCurrent();
          maybeOpenCoreProfileOnboarding();
          return;
        }
        if (needsRender && !state.session && !isUserActivelyEditing()) {
          render();
        }
      }
    );
    return;
  }

  if (hasOAuthHash) {
    state.loading = true;
    render();
  }

  const [siteSettled, authSettled] = await Promise.allSettled([
    fetchPublicReviewSiteSettings(),
    fetchSessionAndProfile()
  ]);
  const siteSettings = siteSettled.status === 'fulfilled' ? siteSettled.value : null;
  let authRes = { session: null, profile: null };
  if (authSettled.status === 'fulfilled') {
    authRes = authSettled.value || { session: null, profile: null };
  } else {
    console.error('[Review Auth] fetchSessionAndProfile rejected:', authSettled.reason);
    authRes = {
      session: null,
      profile: null,
      error: authSettled.reason?.message || 'Could not verify sign-in session.'
    };
  }
  if (siteSettings) state.settings = siteSettings;
  state.session = authRes.session || null;
  state.profile = authRes.profile || null;
  if (authRes?.error && !state.session) {
    console.error('[Review Auth] boot sign-in failed:', authRes.error);
    showToast(authRes.error, 'error');
  }
  clearAuthCallbackHash({ redirectHomeToProjects: Boolean(state.session) });
  if (state.session) {
    const activeInvite = readPendingInviteToken();
    if (activeInvite) {
      await processPendingStudioInvite(activeInvite);
    }
    maybeTouchReviewSession(state.session);
    refreshSidebarStorage();
    fetchMyReviewCapabilities()
      .then((res) => {
        if (res?.ok) {
          capabilitiesFetchedAt = Date.now();
          const prevSig = JSON.stringify(state.capabilities?.permissions || null);
          const nextSig = JSON.stringify(res.permissions || null);
          state.capabilities = res;
          if (prevSig !== nextSig && (isDashboardRoute(state.route) || state.route === 'project')) render();
        }
      })
      .catch(() => {});
  }
  routeCurrent();
  maybeOpenCoreProfileOnboarding();
}

window.addEventListener('securitypolicyviolation', (ev) => {
  console.error('[Review CSP violation]', {
    directive: ev.effectiveDirective,
    blockedURI: ev.blockedURI,
    sourceFile: ev.sourceFile
  });
});

window.addEventListener('click', (e) => {
  if (!profileMenuOpen) return;
  if (!e.target?.closest?.('#rev-profile-dropdown') && !e.target?.closest?.('#rev-avatar-menu-btn')) {
    profileMenuOpen = false;
    syncWorkspaceTopbarOnly();
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && profileMenuOpen) {
    profileMenuOpen = false;
    syncWorkspaceTopbarOnly();
  }
});

window.addEventListener('wedhub:storage-changed', (e) => {
  if (applyStorageQuotaPayload(e?.detail?.quota)) return;
  refreshSidebarStorage({ force: true });
});

window.addEventListener('popstate', () => {
  destroyProjectPlayer();
  destroyPublicPlayer();
  const parsed = parseRouteFromUrl();
  state.route = parsed.route;
  state.projectId = parsed.projectId || '';
  state.publicSlug = parsed.publicSlug || '';
  state.gallerySlug = parsed.gallerySlug || '';
  routeCurrent();
  maybeOpenCoreProfileOnboarding();
});

supabase.auth.onAuthStateChange((_event, session) => {
  const hadUser = Boolean(state.session?.user?.id);
  const nextUser = session?.user?.id || '';
  if (hadUser !== Boolean(nextUser) || (nextUser && state.session?.user?.id !== nextUser)) {
    state.session = session || null;
    if (session?.user) boot();
  }
});

boot();
