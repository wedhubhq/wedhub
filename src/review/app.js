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
import { bindDashboardEvents, focusCoupleInPortal, renderDashboardView } from './dashboardView.js';
import { bindProjectEvents, destroyProjectPlayer, renderProjectView } from './projectView.js';
import { bindProjectsEvents, renderProjectsView } from './projectsView.js';
import { bindPublicEvents, destroyPublicPlayer, renderPublicView } from './publicView.js';
import { bindStudioEvents, renderStudioView } from './studioView.js';
import { escapeHtml, safeHttpUrl } from './utils.js';

let sidebarCollapsed = false;
let mobileSidebarOpen = false;
let returnRoute = 'projects';

const state = {
  route: 'projects', // projects | couple-portal | studio | project | public | admin
  projectId: '',
  publicSlug: '',
  loading: true,
  session: null,
  profile: null,
  settings: null,
  bundle: {
    projects: [],
    clients: [],
    couples: [],
    couplePortals: [],
    latestVersionByProject: new Map(),
    versionCountByProject: new Map()
  },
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
  if (qView === 'studio' || url.pathname === '/studio') return { route: 'studio' };
  if (qView === 'portals' || url.pathname === '/portals') return { route: 'couple-portal' };
  if (qView === 'projects' || url.pathname === '/projects') return { route: 'projects' };
  const pubMatch = url.pathname.match(/^\/r\/(.+?)\/?$/);
  if (pubMatch) {
    let decoded = pubMatch[1];
    try {
      decoded = decodeURIComponent(pubMatch[1]);
    } catch {
      decoded = pubMatch[1];
    }
    return { route: 'public', publicSlug: decoded };
  }
  const projMatch = url.pathname.match(/^\/project\/([^/]+)\/?$/);
  if (projMatch) return { route: 'project', projectId: decodeURIComponent(projMatch[1]) };
  return { route: 'projects' };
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
  const isProjectFromPortals = state.route === 'project' && returnRoute === 'couple-portal';
  const navItems = [
    {
      id: 'projects',
      label: 'PROJECTS',
      path: '/projects',
      icon: reviewIcons.film,
      active: state.route === 'projects' || (state.route === 'project' && !isProjectFromPortals)
    },
    {
      id: 'couple-portal',
      label: 'COUPLE REVIEW PORTAL',
      path: '/portals',
      icon: reviewIcons.couple,
      active: state.route === 'couple-portal' || isProjectFromPortals
    },
    {
      id: 'studio',
      label: 'STUDIO',
      path: '/studio',
      icon: reviewIcons.users,
      active: state.route === 'studio'
    }
  ];
  if (state.profile?.role === 'wedhub_admin') {
    navItems.push({ id: 'admin', label: 'ADMIN', path: '/admin', icon: reviewIcons.shield, active: state.route === 'admin' });
  }
  return `
    <div class="mobile-drawer-head">
      ${renderReviewLogo({ size: 'nav', logoUrl: state.settings?.logo_url || '' })}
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
        <div style="font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-soft);margin-bottom:6px;">
          WedHub Review
        </div>
        <div style="color:var(--ink-soft);line-height:1.45;font-size:12px;">
          ${state.bundle.clients?.length || 0} Client${(state.bundle.clients?.length || 0) === 1 ? '' : 's'} · ${state.bundle.couples?.length || 0} Couple${(state.bundle.couples?.length || 0) === 1 ? '' : 's'} · ${state.bundle.projects?.length || 0} Deliverable${(state.bundle.projects?.length || 0) === 1 ? '' : 's'}
        </div>
      </div>
    </div>
  `;
}

function renderWorkspaceTopbar() {
  return `
    <div class="topbar-left">
      <button type="button" class="hamburger-btn" id="rev-toggle-sidebar-btn" aria-label="Toggle navigation">${reviewIcons.menu}</button>
      <button type="button" class="review-brand-btn" id="rev-home-logo" aria-label="WedHub Review">
        ${renderReviewLogo({ size: 'nav', logoUrl: state.settings?.logo_url || '' })}
      </button>
    </div>
    <div class="topbar-right">
      ${
        state.session
          ? `
        <span style="font-size:12px;color:#9a9a9a;">${escapeHtml(state.profile?.name || state.session.user.email)}</span>
        <button type="button" class="review-btn review-btn--sm" id="rev-signout-btn">Log out</button>`
          : `<button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-signin-btn">Sign in</button>`
      }
    </div>
  `;
}

function bindShellEvents() {
  document.getElementById('rev-home-logo')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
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
    btn.addEventListener('click', () => {
      mobileSidebarOpen = false;
      navigate(btn.dataset.revSidePath || '/');
    });
  });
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

  // Public screening link (/r/<slug>) and signed-out Admin gate keep minimal topbar
  if (state.route === 'public' || (!state.session && state.route === 'admin')) {
    const bodyHtml = state.loading
      ? `<main class="review-shell review-shell--narrow"><div class="review-empty">Loading WedHub Review...</div></main>`
      : state.route === 'public'
        ? renderPublicView({ state: state.publicState })
        : renderAdminView({ session: state.session, adminState: state.adminState });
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
  let bodyHtml = '';
  if (state.loading) {
    bodyHtml = `<div class="review-empty">Loading WedHub Review...</div>`;
  } else if (state.route === 'admin') {
    bodyHtml = renderAdminView({ session: state.session, adminState: state.adminState });
  } else if (state.route === 'studio') {
    bodyHtml = renderStudioView({ profile: state.profile, bundle: state.bundle });
  } else if (state.route === 'couple-portal') {
    bodyHtml = renderDashboardView({ profile: state.profile, bundle: state.bundle, settings: state.settings });
  } else if (state.route === 'project' && state.detail) {
    bodyHtml = renderProjectView({
      detail: state.detail,
      backLabel: returnRoute === 'couple-portal' ? 'Couple Review Portal' : 'Projects'
    });
  } else {
    bodyHtml = renderProjectsView({ profile: state.profile, bundle: state.bundle });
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

  if (state.route === 'admin') {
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
  } else if (state.route === 'studio') {
    bindStudioEvents({
      profile: state.profile,
      bundle: state.bundle,
      onNavigatePortals: () => navigate('/portals'),
      onOpenCoupleInPortal: ({ clientId, coupleNames }) => {
        focusCoupleInPortal({ clientId, coupleNames });
        navigate('/portals');
      },
      onReload: ({ localOnly = false, focusId: nextFocus, caret: nextCaret } = {}) => {
        if (localOnly) render({ focusId: nextFocus, caret: nextCaret });
        else loadDashboard();
      }
    });
  } else if (state.route === 'couple-portal') {
    bindDashboardEvents({
      profile: state.profile,
      bundle: state.bundle,
      settings: state.settings,
      onOpenProject: (id) => {
        returnRoute = 'couple-portal';
        navigate(`/project/${encodeURIComponent(id)}`);
      },
      onNavigateStudio: () => navigate('/studio'),
      onReload: ({ localOnly = false, focusId: nextFocus, caret: nextCaret } = {}) => {
        if (localOnly) render({ focusId: nextFocus, caret: nextCaret });
        else loadDashboard();
      }
    });
  } else if (state.session && state.route === 'project' && state.detail) {
    bindProjectEvents({
      detail: state.detail,
      profile: state.profile,
      onBack: () => navigate(returnRoute === 'couple-portal' ? '/portals' : '/projects'),
      onReload: ({ localOnly = false } = {}) => {
        if (localOnly) render();
        else loadProject(state.projectId);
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
