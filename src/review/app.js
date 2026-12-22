import { supabase } from '../services/supabaseClient.js';
import { bindAdminEvents, renderAdminView } from './adminView.js';
import {
  fetchAdminState,
  fetchProjectDetail,
  fetchPublicHeader,
  fetchPublicReviewSiteSettings,
  fetchSessionAndProfile,
  fetchWorkspaceReviewBundle
} from './api.js';
import { openReviewSignInModal, renderReviewLogo, reviewIcons, showToast } from './components.js';
import { bindDashboardEvents, renderDashboardView } from './dashboardView.js';
import { bindProjectEvents, destroyProjectPlayer, renderProjectView } from './projectView.js';
import { bindPublicEvents, destroyPublicPlayer, renderPublicView } from './publicView.js';
import { escapeHtml, safeHttpUrl } from './utils.js';

const state = {
  route: 'dashboard', // dashboard | project | public | admin
  projectId: '',
  publicSlug: '',
  loading: true,
  session: null,
  profile: null,
  settings: null,
  bundle: { projects: [], clients: [], couples: [], couplePortals: [], latestVersionByProject: new Map() },
  detail: null,
  publicState: {
    loading: false,
    unlocked: false,
    pin: '',
    error: '',
    locked: false,
    expired: false,
    header: null,
    data: null,
    settings: null
  },
  adminState: { loading: false, error: '', admin: null, settings: null, stats: null }
};

function parseRouteFromUrl() {
  const url = new URL(window.location.href);
  const qReview = (url.searchParams.get('review') || '').trim();
  if (qReview) return { route: 'public', publicSlug: qReview };
  const qView = (url.searchParams.get('view') || '').trim().toLowerCase();
  if (qView === 'admin' || url.pathname === '/admin') return { route: 'admin' };
  const pubMatch = url.pathname.match(/^\/r\/([^/]+)\/?$/);
  if (pubMatch) return { route: 'public', publicSlug: decodeURIComponent(pubMatch[1]) };
  const projMatch = url.pathname.match(/^\/project\/([^/]+)\/?$/);
  if (projMatch) return { route: 'project', projectId: decodeURIComponent(projMatch[1]) };
  return { route: 'dashboard' };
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

function renderTopbar() {
  const navLinks = Array.isArray(state.settings?.nav_links)
    ? state.settings.nav_links.filter((l) => l && l.visible !== false && safeHttpUrl(l.href) && !isCrossPromoNavItem(l))
    : [{ label: 'Projects', href: '/', external: false }];

  const isPublic = state.route === 'public';

  return `
    <header class="review-topbar">
      <div class="review-topbar-left">
        <button type="button" class="review-brand-btn" id="rev-home-logo" aria-label="WedHub Review">
          ${renderReviewLogo({ size: 'nav', logoUrl: state.settings?.logo_url || '' })}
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
                ? `<button type="button" class="review-nav-link ${state.route === 'admin' ? 'is-active' : ''}" id="rev-nav-admin">Admin</button>`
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

function renderLanding() {
  const s = state.settings || {};
  const rawTagline = String(s.tagline || '').trim();
  const tagline = !rawTagline || rawTagline === LEGACY_TAGLINE ? DEFAULT_TAGLINE : rawTagline;
  const rawBrief = String(s.hero_subheading || '').trim();
  const brief = !rawBrief || rawBrief === LEGACY_BRIEF ? DEFAULT_BRIEF : rawBrief;

  return `
    <div class="landing-page">
      <div class="landing-top">
        <span></span>
        <span></span>
      </div>

      <main class="landing-center">
        ${renderReviewLogo({ size: 'hero', logoUrl: s.logo_url || '' })}
        <div class="tagline-pill">${escapeHtml(tagline)}</div>
        <p class="landing-brief">${escapeHtml(brief)}</p>

        <div class="landing-actions">
          <button type="button" class="btn-pill-dark" id="rev-get-started-btn">
            <span>GET STARTED</span>
            ${reviewIcons.arrowRight}
          </button>
        </div>

        <div class="landing-features-strip">
          ${FEATURE_CHIPS.map((chip) => `<span class="feature-chip">${escapeHtml(chip)}</span>`).join('')}
        </div>
      </main>

      <footer class="landing-footer">
        <div class="landing-footer-left">
          <span>ESTD. 2027</span>
          <a href="https://www.instagram.com/wedhubhq/" target="_blank" rel="noopener noreferrer" class="landing-footer-icon-link" title="Instagram (@wedhubhq)" aria-label="WedHub on Instagram">
            ${reviewIcons.instagram}
          </a>
          <a href="mailto:support@wedhubhq.com" class="landing-footer-icon-link" title="Email support@wedhubhq.com" aria-label="Email support@wedhubhq.com">
            ${reviewIcons.mail}
          </a>
        </div>
        <div class="landing-footer-right">
          <div>BUILT BY ARTISTS</div>
          <div>FOR ARTISTS</div>
        </div>
      </footer>
    </div>
  `;
}

function bindLanding() {
  document.getElementById('rev-get-started-btn')?.addEventListener('click', () => {
    openReviewSignInModal({ blurLanding: true, onSuccess: () => boot() });
  });
}

function bindTopbar() {
  document.getElementById('rev-home-logo')?.addEventListener('click', () => {
    navigate('/');
  });
  document.querySelectorAll('[data-rev-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.revNav || '/'));
  });
  document.getElementById('rev-nav-admin')?.addEventListener('click', () => navigate('/admin'));
  document.getElementById('rev-signin-btn')?.addEventListener('click', () => {
    openReviewSignInModal({ onSuccess: () => boot() });
  });
  document.getElementById('rev-signout-btn')?.addEventListener('click', async () => {
    await supabase.auth.signOut();
    state.session = null;
    state.profile = null;
    state.bundle = { projects: [], clients: [], couples: [], couplePortals: [], latestVersionByProject: new Map() };
    destroyProjectPlayer();
    navigate('/');
  });
}

function render({ focusId = '', caret = null } = {}) {
  applySiteMeta();
  const root = document.getElementById('review-app');
  if (!root) return;

  const isSignedOutLanding = !state.loading && !state.session && state.route !== 'public' && state.route !== 'admin';
  if (isSignedOutLanding) {
    root.innerHTML = renderLanding();
    bindLanding();
    return;
  }

  let bodyHtml = '';
  if (state.loading) {
    bodyHtml = `<main class="review-shell review-shell--narrow"><div class="review-empty">Loading WedHub Review...</div></main>`;
  } else if (state.route === 'public') {
    bodyHtml = renderPublicView({ state: state.publicState });
  } else if (state.route === 'admin') {
    bodyHtml = renderAdminView({ session: state.session, adminState: state.adminState });
  } else if (state.route === 'project' && state.detail) {
    bodyHtml = renderProjectView({ detail: state.detail });
  } else {
    bodyHtml = renderDashboardView({ profile: state.profile, bundle: state.bundle, settings: state.settings });
  }

  root.innerHTML = `${renderTopbar()}${bodyHtml}`;
  bindTopbar();

  if (state.loading) return;

  if (state.route === 'public') {
    bindPublicEvents({
      slug: state.publicSlug,
      state: state.publicState,
      onStateChange: (next) => {
        state.publicState = next;
        if (next.settings) state.settings = next.settings;
        render();
      }
    });
  } else if (state.route === 'admin') {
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
  } else if (state.session && state.route === 'project' && state.detail) {
    bindProjectEvents({
      detail: state.detail,
      profile: state.profile,
      onBack: () => navigate('/'),
      onReload: ({ localOnly = false } = {}) => {
        if (localOnly) render();
        else loadProject(state.projectId);
      }
    });
  } else if (state.session) {
    bindDashboardEvents({
      profile: state.profile,
      bundle: state.bundle,
      onOpenProject: (id) => navigate(`/project/${encodeURIComponent(id)}`),
      onReload: ({ localOnly = false, focusId: nextFocus, caret: nextCaret } = {}) => {
        if (localOnly) render({ focusId: nextFocus, caret: nextCaret });
        else loadDashboard();
      }
    });
  }

  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) {
      el.focus();
      if (typeof caret === 'number' && typeof el.setSelectionRange === 'function') {
        el.setSelectionRange(caret, caret);
      }
    }
  }
}

async function loadDashboard() {
  if (!state.session) {
    state.loading = false;
    render();
    return;
  }
  const bundle = await fetchWorkspaceReviewBundle();
  if (bundle.error) showToast(bundle.error, 'error');
  else state.bundle = bundle;
  state.loading = false;
  render();
}

async function loadProject(projectId) {
  state.loading = true;
  render();
  const detail = await fetchProjectDetail(projectId);
  if (detail.error) {
    showToast(detail.error, 'error');
    navigate('/');
    return;
  }
  state.detail = detail;
  state.loading = false;
  render();
}

async function loadPublic(slug) {
  destroyPublicPlayer();
  state.publicState = {
    loading: true,
    unlocked: false,
    pin: '',
    error: '',
    locked: false,
    expired: false,
    header: null,
    data: null,
    settings: state.settings
  };
  state.loading = false;
  render();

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

  // Auto-unlock link-only projects without prompting for a PIN
  if (res.project?.pinMode === 'none') {
    const { unlockPublicProject } = await import('./api.js');
    const unlocked = await unlockPublicProject(slug, '');
    if (unlocked.ok) {
      state.publicState = {
        loading: false,
        unlocked: true,
        pin: '',
        error: '',
        locked: false,
        expired: false,
        header: res.project,
        data: { project: unlocked.project, versions: unlocked.versions || [], comments: unlocked.comments || [] },
        settings: unlocked.settings || state.settings
      };
      render();
      return;
    }
    if (unlocked.expired || unlocked.status === 410) {
      state.publicState = {
        loading: false,
        unlocked: false,
        pin: '',
        error: unlocked.error || 'This review link has expired.',
        locked: false,
        expired: true,
        header: res.project,
        data: null,
        settings: res.settings || state.settings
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
    header: res.project,
    data: null,
    settings: res.settings || state.settings
  };
  render();
}

async function loadAdmin() {
  state.loading = false;
  if (!state.session) {
    state.adminState = { loading: false, error: '', admin: null, settings: null, stats: null };
    render();
    return;
  }
  state.adminState = { loading: true, error: '', admin: null, settings: null, stats: null };
  render();
  const res = await fetchAdminState();
  if (!res.ok) {
    state.adminState = { loading: false, error: res.error || 'Access denied.', admin: null, settings: null, stats: null };
  } else {
    state.adminState = { loading: false, error: '', admin: res.admin, settings: res.settings, stats: res.stats };
    if (res.settings) state.settings = res.settings;
  }
  render();
}

function navigate(path) {
  destroyProjectPlayer();
  destroyPublicPlayer();
  if (window.location.pathname !== path || window.location.search) {
    window.history.pushState({}, '', path);
  }
  const parsed = parseRouteFromUrl();
  state.route = parsed.route;
  state.projectId = parsed.projectId || '';
  state.publicSlug = parsed.publicSlug || '';
  routeCurrent();
}

function routeCurrent() {
  if (state.route === 'public') return loadPublic(state.publicSlug);
  if (state.route === 'admin') return loadAdmin();
  if (state.route === 'project' && state.session) return loadProject(state.projectId);
  return loadDashboard();
}

async function boot() {
  const parsed = parseRouteFromUrl();
  state.route = parsed.route;
  state.projectId = parsed.projectId || '';
  state.publicSlug = parsed.publicSlug || '';

  const [siteSettings, authRes] = await Promise.all([
    fetchPublicReviewSiteSettings().catch(() => null),
    fetchSessionAndProfile().catch(() => ({ session: null, profile: null }))
  ]);
  if (siteSettings) state.settings = siteSettings;
  state.session = authRes.session || null;
  state.profile = authRes.profile || null;
  routeCurrent();
}

window.addEventListener('popstate', () => {
  destroyProjectPlayer();
  destroyPublicPlayer();
  const parsed = parseRouteFromUrl();
  state.route = parsed.route;
  state.projectId = parsed.projectId || '';
  state.publicSlug = parsed.publicSlug || '';
  routeCurrent();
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
