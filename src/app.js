import {
  openAcceptInviteModal,
  openAccountModal,
  openAddToCoupleListModal,
  openAddToPlaylistModal,
  openBetaEndedModal,
  openFeedbackModal,
  openRequestSongModal,
  openSignInModal,
  openUseTrackModal
} from './components/modals.js';
import {
  rememberMobileRowInteraction,
  resetMobileInlinePlayerState,
  syncMobileInlineTrackPlayer
} from './components/mobileInlinePlayer.js';
import {
  bindNowPlayingEvents,
  cleanupNowPlayingEmbeds,
  isMobileInlineViewport,
  renderNowPlayingPanelHtml,
  resolveNowPlayingTrack,
  syncNowPlayingPauseState
} from './components/nowPlayingPanel.js';
import { mountSidebarCat, renderSidebarCatHtml, shouldSidebarCatDance } from './components/sidebarCat.js';
import { escapeHtml } from './components/trackRow.js';
import {
  bindAdminEvents,
  bindQuickAddEvents,
  flushCuratorDraftsNow,
  refreshAdminTracksInPlace,
  renderAdminPage,
  renderQuickAddPage,
  syncDraftPreviewButtons
} from './pages/admin.js';
import {
  bindCouplePortalManagerEvents,
  bindCoupleViewEvents,
  renderCouplePortalManagerPage,
  renderCoupleViewPage,
  resetCoupleInlinePlayer
} from './pages/couplePortal.js';
import { bindExploreEvents, renderExplorePage } from './pages/explore.js';
import { bindHomeEvents, renderHomePage } from './pages/home.js';
import { bindLandingEvents, renderLandingPage } from './pages/landing.js';
import { bindOnboardingEvents, renderOnboardingPage } from './pages/onboarding.js';
import { bindPlaylistsEvents, renderPlaylistsPage } from './pages/playlists.js';
import { bindSiteSettingsEvents, renderSiteSettingsPage } from './pages/siteSettings.js';
import { bindStudioEvents, renderStudioPage } from './pages/studio.js';
import { SEO_LANDING_DESCRIPTION, SEO_LANDING_TITLE } from './data/seed.js';
import { store } from './services/store.js';
import { renderUserAvatar } from './utils/avatars.js';
import { brandLogo, icons, renderThemeToggleBtn } from './utils/icons.js';
import { shouldShowBetaEndedModal } from './utils/planEntitlements.js';
import { getActiveTheme, initThemeListener, toggleTheme } from './utils/theme.js';

let profileMenuOpen = false;
let mobileSidebarOpen = false;
let renderedPlayerKey = '';
let lastMobileViewportMode = isMobileInlineViewport();

function syncMobileDrawerClasses() {
  const sidebarSlot = document.getElementById('sidebar-slot');
  const backdrop = document.getElementById('mobile-sidebar-backdrop');
  if (sidebarSlot) sidebarSlot.classList.toggle('is-mobile-open', Boolean(mobileSidebarOpen));
  if (backdrop) backdrop.classList.toggle('is-open', Boolean(mobileSidebarOpen));
}
let lastRenderedRoute = '';
let lastPromptedInviteToken = '';
let lastPromptedCouponCode = '';
let lastPromptedBetaEndedForUser = '';
let quickAddState = (() => {
  try {
    const params = new URLSearchParams(window.location.search);
    let url = (params.get('quick_add') || '').trim();
    let title = (params.get('quick_title') || '').trim();
    if (!url) {
      const saved = sessionStorage.getItem('wedhub_pending_quick_add');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.url) {
          url = String(parsed.url).trim();
          title = String(parsed.title || '').trim();
        }
      }
    }
    return { active: Boolean(url), url, title };
  } catch {
    return { active: false, url: '', title: '' };
  }
})();

function exitQuickAddToExplore({ toastMsg = '' } = {}) {
  quickAddState = { active: false, url: '', title: '' };
  try {
    sessionStorage.removeItem('wedhub_pending_quick_add');
  } catch {
    // Ignore
  }
  try {
    const u = new URL(window.location.href);
    u.searchParams.delete('quick_add');
    u.searchParams.delete('quick_title');
    window.history.replaceState({}, '', `${u.pathname}${u.search}${u.hash}`);
  } catch {
    // Ignore
  }
  if (store.state.currentRoute !== 'explore') {
    store.state.currentRoute = 'explore';
  }
  if (toastMsg) store.toast(toastMsg);
}

function maybePromptPendingInvite() {
  const pending = store.state.pendingStudioInvite;
  if (
    pending?.token &&
    store.state.isAuthenticated &&
    !store.state.needsOnboarding &&
    lastPromptedInviteToken !== pending.token
  ) {
    lastPromptedInviteToken = pending.token;
    setTimeout(() => {
      if (store.state.pendingStudioInvite?.token === pending.token) {
        openAcceptInviteModal(pending);
      }
    }, 80);
    return;
  }

  let pendingCoupon = '';
  try {
    pendingCoupon = sessionStorage.getItem('wedhub_pending_coupon_code') || '';
  } catch {
    pendingCoupon = '';
  }
  if (
    pendingCoupon &&
    store.state.isAuthenticated &&
    !store.state.needsOnboarding &&
    store.state.currentRoute !== 'couple-view' &&
    lastPromptedCouponCode !== pendingCoupon
  ) {
    lastPromptedCouponCode = pendingCoupon;
    try {
      sessionStorage.removeItem('wedhub_pending_coupon_code');
    } catch {
      // Ignore
    }
    setTimeout(() => openAccountModal('billing', pendingCoupon), 120);
    return;
  }

  if (
    store.state.isAuthenticated &&
    !store.state.needsOnboarding &&
    store.state.currentRoute !== 'couple-view' &&
    store.userId &&
    lastPromptedBetaEndedForUser !== store.userId &&
    shouldShowBetaEndedModal(store.state.user)
  ) {
    lastPromptedBetaEndedForUser = store.userId;
    setTimeout(() => {
      if (shouldShowBetaEndedModal(store.state.user) && !document.getElementById('modal-card')) {
        openBetaEndedModal();
      }
    }, 180);
  }
}

function renderTopbarSlot() {
  const { searchQuery, user, currentRoute } = store.state;
  const isPaid = user.plan !== 'individual_free';
  const limits = store.getLimits();
  const searchPlaceholder =
    limits.searchTitleArtistOnly && !store.isCurator()
      ? 'search song title or artist...'
      : 'search songs, music, events and more.';
  const showMasterFocus = ['home', 'explore', 'playlists'].includes(currentRoute);
  const activeFocus = store.getDiscoveryFocus();
  const masterFocusHtml = showMasterFocus
    ? `
      <div class="master-focus-switch" role="group" aria-label="Wedding catalog focus">
        <button type="button" class="master-focus-btn ${activeFocus === 'south_asian' ? 'is-active' : ''}" data-master-focus="south_asian" aria-pressed="${activeFocus === 'south_asian'}">Indian</button>
        <button type="button" class="master-focus-btn ${activeFocus === 'western' ? 'is-active' : ''}" data-master-focus="western" aria-pressed="${activeFocus === 'western'}">Western</button>
        <button type="button" class="master-focus-btn ${activeFocus === 'both' ? 'is-active' : ''}" data-master-focus="both" aria-pressed="${activeFocus === 'both'}">All</button>
      </div>
      <div class="master-focus-mobile-wrap">
        <select class="master-focus-mobile" id="master-focus-mobile-select" aria-label="Wedding catalog focus">
          <option value="south_asian" ${activeFocus === 'south_asian' ? 'selected' : ''}>Indian</option>
          <option value="western" ${activeFocus === 'western' ? 'selected' : ''}>Western</option>
          <option value="both" ${activeFocus === 'both' ? 'selected' : ''}>All</option>
        </select>
      </div>`
    : '';

  const isDarkTheme = getActiveTheme() === 'dark';

  return `
    <div class="topbar-left">
      <button class="hamburger-btn" id="toggle-sidebar-btn" aria-label="Toggle navigation">${icons.menu}</button>
      <button id="topbar-logo-btn" style="background:none;border:none;padding:0;display:flex;align-items:center;">
        ${brandLogo('nav')}
      </button>
    </div>

    <div class="search-pill-wrap">
      ${icons.search}
      <input
        class="search-pill-input"
        id="global-search-input"
        type="text"
        placeholder="${searchPlaceholder}"
        value="${escapeHtml(searchQuery)}"
      />
      ${searchQuery ? `<button class="search-clear-btn" id="clear-global-search" aria-label="Clear search">✕</button>` : ''}
    </div>

    <div class="topbar-right">
      ${masterFocusHtml}
      <button class="avatar-btn" id="avatar-menu-btn" title="${escapeHtml(user.name)}">
        ${renderUserAvatar(user, 36)}
      </button>

      ${
        profileMenuOpen
          ? `
        <div class="profile-dropdown" id="profile-dropdown">
          <div class="profile-dropdown-header">
            <div style="font-weight:700;font-size:13.5px;">${escapeHtml(user.name)}</div>
            <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(store.getRoleLabel())} · ${escapeHtml(user.agency)}</div>
          </div>
          <button class="profile-dropdown-item" id="dd-account">Account Details</button>
          <button class="profile-dropdown-item" id="dd-billing">Billing Details</button>
          <button
            type="button"
            class="profile-dropdown-item profile-theme-item"
            data-theme-toggle="1"
            id="dd-theme-toggle"
            role="switch"
            aria-checked="${isDarkTheme ? 'true' : 'false'}"
          >
            <span class="profile-theme-label">
              ${isDarkTheme ? icons.moon : icons.sun}
              <span>Theme: ${isDarkTheme ? 'Dark' : 'Light'}</span>
            </span>
            <span class="profile-theme-switch ${isDarkTheme ? 'is-dark' : 'is-light'}" aria-hidden="true">
              <span class="profile-theme-switch-thumb"></span>
            </span>
          </button>
          <button class="profile-dropdown-item is-danger" id="dd-logout">Log out</button>
        </div>`
          : ''
      }
    </div>
  `;
}

function renderSidebarSlot() {
  const { currentRoute, playlists, clients, user } = store.state;
  const plan = store.getPlan();
  const limits = store.getLimits();
  const isPaid = user.plan !== 'individual_free';
  const personalCount = playlists.filter((p) => p.type === 'personal').length;

  const navItems = [
    { id: 'home', label: 'HOME', icon: icons.home },
    { id: 'explore', label: 'EXPLORE', icon: icons.music },
    { id: 'playlists', label: 'PLAYLISTS', icon: icons.list },
    { id: 'studio', label: 'STUDIO', icon: icons.users },
    { id: 'couple-portal', label: 'COUPLE MUSIC PORTAL', icon: icons.couple }
  ];

  if (store.isCurator()) {
    navItems.push({ id: 'admin', label: 'CURATOR CONSOLE', icon: icons.shield });
  }
  if (store.isWedHubAdmin()) {
    navItems.push({ id: 'site-settings', label: 'SITE SETTINGS', icon: icons.sliders });
  }

  return `
    <div class="mobile-drawer-head">
      ${brandLogo('nav')}
      <button type="button" class="icon-action-btn" id="mobile-sidebar-close-btn" aria-label="Close menu">✕</button>
    </div>
    <nav class="nav-list">
      ${navItems
        .map(
          (item) => `
        <button class="nav-item ${currentRoute === item.id ? 'is-active' : ''}" data-nav="${item.id}">
          ${item.icon}
          <span>${item.label}</span>
        </button>
      `
        )
        .join('')}
    </nav>

    <div class="sidebar-bottom">
      <div class="sidebar-quota-card">
      ${renderSidebarCatHtml()}
      <div style="font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-soft);margin-bottom:6px;">
        ${escapeHtml(plan.name)}
      </div>
      ${
        limits.maxPlaylists === Infinity
          ? `<div style="color:var(--ink-soft);line-height:1.45;">Unlimited filters, playlists, clients &amp; couple portals active.</div>`
          : limits.clientTracking
          ? `
        <div style="display:flex;flex-direction:column;gap:4px;color:var(--ink-soft);">
          <div>Filters &amp; Handcrafted: <strong>Unlocked</strong></div>
          <div>Clients Tracked: <strong>${clients.length}/${limits.maxClients}</strong></div>
          <div>Couple Portals: <strong>Studio Pro</strong></div>
        </div>`
          : `
        <div style="display:flex;flex-direction:column;gap:4px;color:var(--ink-soft);">
          <div>Playlists: <strong>${personalCount}/${limits.maxPlaylists}</strong> <span style="font-size:11px;">(10 tracks max)</span></div>
          <div>Filters &amp; Handcrafted: <strong>Solo (Pro)</strong></div>
          <div>Client Tracking: <strong>Solo (Pro) / Studio Pro</strong></div>
        </div>`
      }
      <button class="btn-pill-dark btn-sm" id="sidebar-plan-btn" style="width:100%;margin-top:10px;">
        ${isPaid ? 'Manage Plan' : 'Upgrade Plan'}
      </button>
    </div>
    <button type="button" class="sidebar-feedback-link" id="sidebar-feedback-btn">
      Report an issue
    </button>
  </div>
  `;
}

function renderPageSlotHtml() {
  const { currentRoute } = store.state;
  if (currentRoute === 'home') return renderHomePage();
  if (currentRoute === 'explore') return renderExplorePage();
  if (currentRoute === 'playlists') return renderPlaylistsPage();
  if (currentRoute === 'studio') return renderStudioPage();
  if (currentRoute === 'couple-portal') return renderCouplePortalManagerPage();
  if (currentRoute === 'admin') return renderAdminPage();
  if (currentRoute === 'site-settings') return renderSiteSettingsPage();
  return renderHomePage();
}

function bindGlobalTrackActions() {
  document.querySelectorAll('[data-action="play-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rememberMobileRowInteraction(btn);
      store.togglePlayPauseTrack(btn.dataset.trackId);
    });
  });

  document.querySelectorAll('[data-action="use-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openUseTrackModal(btn.dataset.trackId);
    });
  });

  document.querySelectorAll('[data-action="add-to-couple"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAddToCoupleListModal(btn.dataset.trackId);
    });
  });

  document.querySelectorAll('[data-action="add-to-playlist"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAddToPlaylistModal(btn.dataset.trackId);
    });
  });

  document.querySelectorAll('[data-action="toggle-like"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.toggleLike(btn.dataset.trackId);
    });
  });

  document.querySelectorAll('[data-action="open-source-link"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rememberMobileRowInteraction(btn);
      store.openNowPlaying(btn.dataset.trackId, 'auto');
    });
  });

  document.querySelectorAll('[data-action="open-request-song"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = (btn.dataset.searchQuery || store.state.searchQuery || '').trim();
      openRequestSongModal({ initialTitle: q, searchQuery: q });
    });
  });

  document.querySelectorAll('#page-slot [data-lang-tooltip]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (el.dataset.langTooltip) {
        store.toast(`Languages: ${el.dataset.langTooltip}`);
      }
    });
  });
}

function bindTopbarEvents() {
  document.getElementById('toggle-sidebar-btn')?.addEventListener('click', () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      mobileSidebarOpen = !mobileSidebarOpen;
      syncMobileDrawerClasses();
      return;
    }
    store.toggleSidebar();
  });

  document.getElementById('topbar-logo-btn')?.addEventListener('click', () => {
    if (store.state.isAuthenticated && !store.state.needsOnboarding) {
      store.navigate('home');
    } else {
      store.navigate('landing');
    }
  });

  const searchInput = document.getElementById('global-search-input');
  searchInput?.addEventListener('input', (e) => {
    const val = e.target.value;
    store.setSearchQuery(val);
    requestAnimationFrame(() => {
      const nextInput = document.getElementById('global-search-input');
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(val.length, val.length);
      }
    });
  });

  searchInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && store.state.currentRoute !== 'explore') {
      store.navigate('explore');
    }
  });

  document.getElementById('clear-global-search')?.addEventListener('click', () => {
    store.setSearchQuery('');
  });

  document.querySelectorAll('[data-master-focus]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setDiscoveryFocus(btn.dataset.masterFocus);
    });
  });

  document.getElementById('master-focus-mobile-select')?.addEventListener('change', (e) => {
    store.setDiscoveryFocus(e.target.value);
  });

  document.getElementById('avatar-menu-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    profileMenuOpen = !profileMenuOpen;
    renderTopbarOnly();
  });

  document.getElementById('dd-account')?.addEventListener('click', () => {
    profileMenuOpen = false;
    renderTopbarOnly();
    openAccountModal('account');
  });
  document.getElementById('dd-billing')?.addEventListener('click', () => {
    profileMenuOpen = false;
    renderTopbarOnly();
    openAccountModal('billing');
  });
  document.getElementById('dd-logout')?.addEventListener('click', () => {
    profileMenuOpen = false;
    store.signOut();
  });
}

function renderTopbarOnly() {
  const topbar = document.getElementById('topbar-slot');
  if (!topbar) return;
  topbar.innerHTML = renderTopbarSlot();
  bindTopbarEvents();
}

function emitSidebarCatPlayback() {
  if (typeof window === 'undefined') return;
  try {
    const isPlaying = Boolean(store.state.nowPlayingTrackId && !store.state.nowPlayingPaused);
    const track = isPlaying ? resolveNowPlayingTrack() : null;
    const activeEventFilter =
      store.state.currentRoute === 'explore' && store.state.exploreContentType !== 'sfx'
        ? store.state.filters?.event || ''
        : '';
    const queuePl =
      isPlaying && store.state.nowPlayingQueuePlaylistId
        ? (store.state.prebuiltPlaylists || []).find((p) => p.id === store.state.nowPlayingQueuePlaylistId)
        : null;
    const queueEventHint = queuePl ? [queuePl.tag, queuePl.title] : [];
    const events = track
      ? [
          track.events,
          track.event,
          track.suggestedEvent,
          track.suggested_event,
          track.customFilters?.event,
          track.customFilters?.suggested_event
        ]
      : [];
    const isDanceTrack = Boolean(track?.isDanceEvent || track?.is_dance_event);
    const shouldDance = shouldSidebarCatDance({
      isPlaying,
      track,
      events,
      isDanceTrack,
      activeEventFilter,
      queueEventHint
    });
    window.dispatchEvent(
      new CustomEvent('wedhub:cat-playback', {
        detail: { isPlaying, events, isDanceTrack, activeEventFilter, queueEventHint, shouldDance }
      })
    );
  } catch {
    // Never interfere with playback
  }
}

function bindSidebarEvents() {
  document.getElementById('mobile-sidebar-close-btn')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
    syncMobileDrawerClasses();
  });
  document.getElementById('mobile-sidebar-backdrop')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
    syncMobileDrawerClasses();
  });
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (store.state.currentRoute === 'admin' && !quickAddState.active) {
        flushCuratorDraftsNow();
      }
      profileMenuOpen = false;
      mobileSidebarOpen = false;
      syncMobileDrawerClasses();
      store.navigate(btn.dataset.nav, { selectedPlaylistId: null });
    });
  });
  document.getElementById('sidebar-plan-btn')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
    syncMobileDrawerClasses();
    openAccountModal('billing');
  });
  document.getElementById('sidebar-feedback-btn')?.addEventListener('click', () => {
    mobileSidebarOpen = false;
    syncMobileDrawerClasses();
    openFeedbackModal();
  });
  mountSidebarCat(document.getElementById('sidebar-slot'));
  emitSidebarCatPlayback();
}

function bindPageEvents() {
  const { currentRoute } = store.state;
  if (currentRoute === 'home') bindHomeEvents();
  else if (currentRoute === 'explore') bindExploreEvents();
  else if (currentRoute === 'playlists') bindPlaylistsEvents();
  else if (currentRoute === 'studio') bindStudioEvents();
  else if (currentRoute === 'couple-portal') bindCouplePortalManagerEvents();
  else if (currentRoute === 'admin') bindAdminEvents();
  else if (currentRoute === 'site-settings') bindSiteSettingsEvents();
  bindGlobalTrackActions();
}

function syncNowPlayingSlot(forceReload = false, { skipOnMobile = true } = {}) {
  const slot = document.getElementById('now-playing-slot');
  const bodySlot = document.getElementById('app-body-slot');
  if (!slot) return;

  const {
    nowPlayingTrackId,
    nowPlayingPreviewTrack,
    nowPlayingPlatform,
    nowPlayingQueuePlaylistId,
    likedTrackIds
  } = store.state;

  const resolvedTrack = nowPlayingTrackId ? resolveNowPlayingTrack() : null;
  const isPreviewTrack = Boolean(nowPlayingPreviewTrack && nowPlayingPreviewTrack.id === nowPlayingTrackId);
  if (!resolvedTrack || (skipOnMobile && isMobileInlineViewport() && !isPreviewTrack)) {
    slot.innerHTML = '';
    slot.style.display = 'none';
    slot.classList.remove('has-queue', 'is-mobile-preview');
    renderedPlayerKey = '';
    if (bodySlot) {
      const mobileHasTrack = Boolean(resolvedTrack && isMobileInlineViewport() && !isPreviewTrack);
      bodySlot.classList.toggle('has-now-playing', mobileHasTrack);
    }
    return;
  }

  slot.classList.toggle('is-mobile-preview', Boolean(isPreviewTrack));
  const nextKey = `${nowPlayingTrackId}__${nowPlayingPlatform}__${nowPlayingQueuePlaylistId || ''}__${nowPlayingPreviewTrack?.url || ''}`;

  if (forceReload || nextKey !== renderedPlayerKey || !slot.innerHTML.trim()) {
    const html = renderNowPlayingPanelHtml();
    const hasVisiblePanel = Boolean(html && html.trim());
    renderedPlayerKey = hasVisiblePanel ? nextKey : '';
    slot.innerHTML = hasVisiblePanel ? html : '';
    slot.style.display = hasVisiblePanel ? 'block' : 'none';
    slot.classList.toggle('has-queue', hasVisiblePanel && Boolean(nowPlayingQueuePlaylistId));
    if (bodySlot) bodySlot.classList.toggle('has-now-playing', hasVisiblePanel);
    if (hasVisiblePanel) {
      bindNowPlayingEvents();
    }
    return;
  }

  slot.classList.toggle('has-queue', Boolean(nowPlayingQueuePlaylistId));
  if (bodySlot) bodySlot.classList.toggle('has-now-playing', true);
  if (nowPlayingTrackId) {
    const likeBtn = document.getElementById('np-toggle-like');
    if (likeBtn) {
      const isLiked = likedTrackIds.includes(nowPlayingTrackId);
      likeBtn.classList.toggle('is-liked', isLiked);
      likeBtn.style.color = isLiked ? '#dc2626' : 'var(--ink)';
      likeBtn.innerHTML = icons.heart(isLiked);
    }
  }
}

function applySiteTheme() {
  const cfg = store.state.siteConfig || {};
  if (cfg.fontFamily) {
    document.documentElement.style.setProperty('--font-sans', cfg.fontFamily);
  }
  const isLoggedInWorkspace = Boolean(
    store.state.isAuthenticated &&
    store.state.currentRoute !== 'landing' &&
    store.state.currentRoute !== 'couple-view'
  );
  const targetTitle = isLoggedInWorkspace ? 'WedHub Music' : SEO_LANDING_TITLE;
  if (document.title !== targetTitle) {
    document.title = targetTitle;
  }
  const descMeta = document.querySelector('meta[name="description"]');
  if (descMeta && descMeta.getAttribute('content') !== SEO_LANDING_DESCRIPTION) {
    descMeta.setAttribute('content', SEO_LANDING_DESCRIPTION);
  }
  const fav = document.getElementById('app-favicon');
  if (fav) {
    const targetFav = cfg.faviconUrl || '/favicon.png?v=2';
    if (fav.getAttribute('href') !== targetFav) {
      fav.setAttribute('href', targetFav);
    }
    if (cfg.faviconUrl) {
      fav.removeAttribute('type');
      fav.removeAttribute('sizes');
    } else {
      fav.setAttribute('type', 'image/png');
      fav.setAttribute('sizes', '192x192');
    }
  }
}

function captureActiveInputFocus() {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (!active || !active.id) return null;
  if (!active.closest('#app')) return null;
  const tag = active.tagName;
  if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return null;
  return {
    id: active.id,
    start: typeof active.selectionStart === 'number' ? active.selectionStart : null,
    end: typeof active.selectionEnd === 'number' ? active.selectionEnd : null
  };
}

function restoreActiveInputFocus(snap) {
  if (!snap?.id || typeof document === 'undefined') return;
  const next = document.getElementById(snap.id);
  if (!next || next === document.activeElement) return;
  try {
    next.focus({ preventScroll: true });
    if (snap.start !== null && typeof next.setSelectionRange === 'function') {
      next.setSelectionRange(snap.start, snap.end ?? snap.start);
    }
  } catch {
    // Ignore non-selectable inputs
  }
}

function render(state, meta = {}) {
  const focusSnap = captureActiveInputFocus();
  applySiteTheme();
  const root = document.getElementById('app');
  if (!root) return;

  const { isAuthenticated, needsOnboarding, currentRoute, sidebarCollapsed, nowPlayingTrackId, nowPlayingPaused } = store.state;
  if (lastRenderedRoute && lastRenderedRoute !== currentRoute) {
    resetCoupleInlinePlayer();
  }
  lastRenderedRoute = currentRoute;

  if (currentRoute === 'couple-view') {
    if ((meta.playerChanged || meta.playStateToggled) && document.querySelector('.couple-view-shell')) {
      const portal = store.state.couplePortals.find((p) => p.slug === store.state.activeCoupleSlug);
      const bodySlot = document.querySelector('.couple-view-body');
      const npSlot = document.getElementById('couple-now-playing-slot');
      const coupleResolvedTrack = nowPlayingTrackId ? resolveNowPlayingTrack(portal) : null;
      const coupleNpHtml =
        coupleResolvedTrack && !isMobileInlineViewport()
          ? renderNowPlayingPanelHtml({ couplePortal: portal })
          : '';
      const hasCoupleNp = Boolean(coupleNpHtml && coupleNpHtml.trim());
      if (bodySlot) {
        bodySlot.classList.toggle(
          'has-now-playing',
          isMobileInlineViewport() ? Boolean(coupleResolvedTrack) : hasCoupleNp
        );
      }

      document.querySelectorAll('.track-row').forEach((row) => {
        const isRowTrack = row.dataset.trackId === nowPlayingTrackId;
        const isActivelyPlaying = isRowTrack && !nowPlayingPaused;
        row.classList.toggle('is-playing', isRowTrack);
        const playBtn = row.querySelector('[data-cv-play]');
        if (playBtn) {
          playBtn.innerHTML = isActivelyPlaying ? icons.pause : icons.play;
          playBtn.title = isActivelyPlaying ? 'Pause' : 'Play in Now Playing';
        }
      });

      if (isMobileInlineViewport()) {
        if (npSlot) {
          npSlot.innerHTML = '';
          npSlot.style.display = 'none';
        }
        syncMobileInlineTrackPlayer({
          couplePortal: portal,
          forceReload: Boolean(meta.playerChanged),
          playStateToggled: Boolean(meta.playStateToggled),
          fromEmbed: Boolean(meta.fromEmbed)
        });
      } else if (meta.playStateToggled && !meta.fromEmbed) {
        resetMobileInlinePlayerState({ clearEmbeds: false });
        syncNowPlayingPauseState(Boolean(nowPlayingPaused));
      } else if (meta.playerChanged && npSlot) {
        resetMobileInlinePlayerState({ clearEmbeds: false });
        npSlot.innerHTML = hasCoupleNp ? coupleNpHtml : '';
        npSlot.style.display = hasCoupleNp ? 'block' : 'none';
        if (hasCoupleNp) bindNowPlayingEvents({ couplePortal: portal });
      }
      return;
    }

    renderedPlayerKey = '';
    root.innerHTML = renderCoupleViewPage();
    bindCoupleViewEvents();
    const portal = store.state.couplePortals.find((p) => p.slug === store.state.activeCoupleSlug);
    syncMobileInlineTrackPlayer({ couplePortal: portal, forceReload: true });
    restoreActiveInputFocus(focusSnap);
    return;
  }

  if (quickAddState.active && currentRoute !== 'couple-view') {
    resetMobileInlinePlayerState({ clearEmbeds: false });
    renderedPlayerKey = '';
    if (!store.authReady) {
      root.innerHTML = `
        <div class="quick-add-shell">
          <div class="quick-add-header">${brandLogo('nav')}</div>
          <div class="quick-add-card" style="text-align:center;padding:30px 18px;font-size:13.5px;color:var(--ink-soft);">
            Checking WedHub session...
          </div>
        </div>
      `;
      return;
    }
    if (!isAuthenticated) {
      root.innerHTML = `
        <div class="quick-add-shell">
          <div class="quick-add-header">
            ${brandLogo('nav')}
            <div style="display:flex;align-items:center;gap:8px;">
              ${renderThemeToggleBtn()}
              <button type="button" class="btn-pill-outline btn-sm" id="quick-add-login-close-btn">Close</button>
            </div>
          </div>
          <div class="quick-add-card" style="text-align:center;padding:28px 20px;">
            <h2 style="margin:0 0 6px;font-size:18px;font-weight:700;">Quick Add Track</h2>
            <p style="margin:0 0 12px;font-size:13px;color:var(--ink-soft);">
              Sign in with your WedHub Curator account to add this track cleanly.
            </p>
            <div style="font-size:11.5px;color:var(--ink-muted);word-break:break-all;background:var(--surface-subtle);border:1px solid var(--line-soft);border-radius:8px;padding:8px 10px;margin-bottom:16px;">
              ${escapeHtml(quickAddState.url)}
            </div>
            <button type="button" class="btn-pill-dark" id="quick-add-login-btn">Log in to WedHub to Quick Add</button>
          </div>
        </div>
      `;
      document.getElementById('quick-add-login-btn')?.addEventListener('click', () => {
        try {
          sessionStorage.setItem(
            'wedhub_pending_quick_add',
            JSON.stringify({ url: quickAddState.url, title: quickAddState.title || '' })
          );
        } catch {
          // Ignore
        }
        openSignInModal();
      });
      document.getElementById('quick-add-login-close-btn')?.addEventListener('click', () => {
        try {
          sessionStorage.removeItem('wedhub_pending_quick_add');
          window.close();
        } catch {
          // Ignore
        }
      });
      return;
    }
    if (needsOnboarding || currentRoute === 'onboarding') {
      root.innerHTML = renderOnboardingPage();
      bindOnboardingEvents();
      return;
    }
    if (!store.isCurator()) {
      exitQuickAddToExplore({ toastMsg: 'Quick Add is limited to WedHub Curators.' });
    } else {
      try {
        sessionStorage.removeItem('wedhub_pending_quick_add');
      } catch {
        // Ignore
      }
      root.innerHTML = `
        <div class="quick-add-shell">
          <div class="quick-add-header">
            ${brandLogo('nav')}
            <div style="display:flex;align-items:center;gap:8px;">
              ${renderThemeToggleBtn()}
              <span class="mini-tag">${escapeHtml(store.state.user.name || 'Curator')}</span>
            </div>
          </div>
          ${renderQuickAddPage({ url: quickAddState.url, title: quickAddState.title })}
        </div>
      `;
      bindQuickAddEvents({ url: quickAddState.url, title: quickAddState.title });
      restoreActiveInputFocus(focusSnap);
      return;
    }
  }

  if (!isAuthenticated || currentRoute === 'landing') {
    resetMobileInlinePlayerState({ clearEmbeds: false });
    renderedPlayerKey = '';
    root.innerHTML = renderLandingPage();
    bindLandingEvents();
    return;
  }

  if (needsOnboarding || currentRoute === 'onboarding') {
    resetMobileInlinePlayerState({ clearEmbeds: false });
    renderedPlayerKey = '';
    root.innerHTML = renderOnboardingPage();
    bindOnboardingEvents();
    return;
  }

  let shell = document.getElementById('persistent-app-shell');
  if (!shell) {
    renderedPlayerKey = '';
    root.innerHTML = `
      <div class="app-shell" id="persistent-app-shell">
        <header class="topbar" id="topbar-slot"></header>
        <div class="app-body" id="app-body-slot">
          <div class="mobile-sidebar-backdrop" id="mobile-sidebar-backdrop"></div>
          <aside class="sidebar" id="sidebar-slot"></aside>
          <div class="workspace-stage">
            <main class="main-content" id="page-slot"></main>
            <aside class="now-playing-host" id="now-playing-slot" style="display:none;"></aside>
          </div>
        </div>
        <div class="request-song-fab-wrap">
          <button type="button" class="request-song-fab" id="request-song-fab" aria-label="Request a song">
            ${icons.musicPlus}
            <span class="request-song-fab-tooltip" role="tooltip">Request a song</span>
          </button>
        </div>
      </div>
    `;
    document.getElementById('request-song-fab')?.addEventListener('click', () => {
      const q = (store.state.searchQuery || '').trim();
      openRequestSongModal({ initialTitle: q, searchQuery: q });
    });
    shell = document.getElementById('persistent-app-shell');
  }

  const bodySlot = document.getElementById('app-body-slot');
  const sidebarSlot = document.getElementById('sidebar-slot');
  const pageSlot = document.getElementById('page-slot');

  const hasResolvedNowPlaying = Boolean(nowPlayingTrackId && resolveNowPlayingTrack());
  if (bodySlot) bodySlot.classList.toggle('has-now-playing', hasResolvedNowPlaying);
  if (sidebarSlot) {
    sidebarSlot.classList.toggle('is-collapsed', Boolean(sidebarCollapsed));
    sidebarSlot.innerHTML = renderSidebarSlot();
    bindSidebarEvents();
    syncMobileDrawerClasses();
  }

  if (meta.backgroundSync && currentRoute === 'admin' && pageSlot?.innerHTML) {
    renderTopbarOnly();
    refreshAdminTracksInPlace();
    return;
  }

  if (
    meta.playerMetaOnly &&
    currentRoute !== 'admin' &&
    !(currentRoute === 'explore' && store.state.filters?.likedOnly) &&
    pageSlot?.innerHTML
  ) {
    const likedSet = new Set(store.state.likedTrackIds || []);
    document.querySelectorAll('.track-row').forEach((row) => {
      const tid = row.dataset.trackId;
      const isLiked = likedSet.has(tid);
      const likeBtn = row.querySelector('[data-action="toggle-like"]');
      if (likeBtn) {
        likeBtn.classList.toggle('is-liked', isLiked);
        likeBtn.title = isLiked ? 'Unlike' : 'Like';
        likeBtn.innerHTML = icons.heart(isLiked);
      }
    });
    const inlineRes = syncMobileInlineTrackPlayer();
    syncNowPlayingSlot(false, { skipOnMobile: Boolean(inlineRes?.handledByInline) });
    restoreActiveInputFocus(focusSnap);
    return;
  }

  if ((!meta.playerChanged && !meta.playStateToggled) || !pageSlot.innerHTML) {
    renderTopbarOnly();
    if (pageSlot) {
      pageSlot.innerHTML = renderPageSlotHtml();
      bindPageEvents();
    }
    const inlineRes = syncMobileInlineTrackPlayer({ forceReload: Boolean(nowPlayingTrackId) });
    syncNowPlayingSlot(Boolean(meta.playerChanged), { skipOnMobile: Boolean(inlineRes?.handledByInline) });
  } else {
    document.querySelectorAll('.track-row').forEach((row) => {
      const isRowTrack = row.dataset.trackId === nowPlayingTrackId;
      const isActivelyPlaying = isRowTrack && !nowPlayingPaused;
      row.classList.toggle('is-playing', isRowTrack);
      const playBtn = row.querySelector('[data-action="play-track"]');
      if (playBtn) {
        playBtn.innerHTML = isActivelyPlaying ? icons.pause : icons.play;
        playBtn.title = isActivelyPlaying ? 'Pause' : 'Play in Now Playing';
      }
    });
    document.querySelectorAll('.np-queue-row').forEach((row) => {
      const isRowTrack = row.dataset.queueTrackId === nowPlayingTrackId;
      const isActivelyPlaying = isRowTrack && !nowPlayingPaused;
      row.classList.toggle('is-playing', isRowTrack);
      const qBtn = row.querySelector('[data-np-queue-play]');
      if (qBtn) {
        qBtn.innerHTML = isActivelyPlaying ? icons.pause : icons.play;
        qBtn.title = isActivelyPlaying ? 'Pause' : 'Play';
      }
    });
    syncDraftPreviewButtons();
    const inlineRes = syncMobileInlineTrackPlayer({
      forceReload: Boolean(meta.playerChanged),
      playStateToggled: Boolean(meta.playStateToggled),
      fromEmbed: Boolean(meta.fromEmbed)
    });
    if (meta.playStateToggled && !inlineRes?.handledByInline) {
      if (!meta.fromEmbed) syncNowPlayingPauseState(Boolean(nowPlayingPaused));
    } else {
      syncNowPlayingSlot(Boolean(meta.playerChanged), { skipOnMobile: Boolean(inlineRes?.handledByInline) });
    }
  }
  maybePromptPendingInvite();
  restoreActiveInputFocus(focusSnap);
}

document.addEventListener('click', (e) => {
  if (profileMenuOpen && !e.target.closest('#profile-dropdown') && !e.target.closest('#avatar-menu-btn')) {
    profileMenuOpen = false;
    renderTopbarOnly();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' && e.key !== ' ') return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.defaultPrevented) return;
  const target = e.target instanceof Element ? e.target : document.activeElement;
  if (
    target instanceof Element &&
    (target.matches('input, textarea, select') ||
      target.isContentEditable ||
      Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')))
  ) {
    return;
  }
  const trackId = store.state.nowPlayingTrackId;
  if (!trackId) return;
  if ((!store.state.isAuthenticated || store.state.needsOnboarding) && store.state.currentRoute !== 'couple-view') {
    return;
  }
  e.preventDefault();
  store.togglePlayPauseTrack(trackId);
});

function syncCoupleRouteFromUrl() {
  const queryCoupleSlug = new URLSearchParams(window.location.search).get('couple')?.trim() || '';
  const hashCoupleSlug = window.location.hash.startsWith('#couple/')
    ? window.location.hash.replace('#couple/', '').trim()
    : '';
  const pathMatch = window.location.pathname.match(/^\/([^/]+)\/([^/]+)\/(\d{4})\/?$/);
  const pathFirst = pathMatch?.[1]?.toLowerCase() || '';
  const reservedRoots = new Set(['api', 'assets', 'src', 'styles', 'docs', 'tests', 'supabase']);
  const cleanPathSlug =
    pathMatch && !reservedRoots.has(pathFirst)
      ? `${decodeURIComponent(pathMatch[1])}/${decodeURIComponent(pathMatch[2])}/${pathMatch[3]}`
      : '';
  const slug = queryCoupleSlug || hashCoupleSlug || cleanPathSlug;
  if (slug) {
    store.state.currentRoute = 'couple-view';
    store.state.activeCoupleSlug = slug;
    return slug;
  }
  return '';
}

syncCoupleRouteFromUrl();
window.addEventListener('hashchange', () => {
  const slug = syncCoupleRouteFromUrl();
  if (slug) {
    cleanupNowPlayingEmbeds();
    store.closeNowPlaying();
    store.loadPublicCouplePortal(slug);
  }
});
window.addEventListener('popstate', () => {
  const slug = syncCoupleRouteFromUrl();
  if (slug) {
    cleanupNowPlayingEmbeds();
    store.closeNowPlaying();
    store.loadPublicCouplePortal(slug);
  } else if (store.state.currentRoute === 'couple-view') {
    cleanupNowPlayingEmbeds();
    store.closeNowPlaying();
    store.navigate(store.state.isAuthenticated ? 'couple-portal' : 'landing');
  }
});

window.addEventListener('focus', () => {
  if (store.state.currentRoute === 'couple-view') {
    store.refreshActiveCouplePortal();
    if (store.userId) store.verifyActiveSession();
  } else if (store.state.currentRoute === 'admin' || quickAddState.active) {
    if (store.userId) store.verifyActiveSession();
    return;
  } else if (store.userId) {
    store.verifyActiveSession();
    store.scheduleRealtimeSync({ tracks: true, portals: true, clients: true, config: true });
  }
});

window.addEventListener('resize', () => {
  if (window.innerWidth >= 1024 && mobileSidebarOpen) {
    mobileSidebarOpen = false;
    syncMobileDrawerClasses();
  }
  const nextMobileMode = isMobileInlineViewport();
  if (nextMobileMode !== lastMobileViewportMode) {
    lastMobileViewportMode = nextMobileMode;
    renderedPlayerKey = '';
    if (!nextMobileMode) {
      resetMobileInlinePlayerState({ clearEmbeds: Boolean(store.state.nowPlayingTrackId) });
    } else {
      cleanupNowPlayingEmbeds();
    }
    if (store.state.nowPlayingTrackId) {
      store.notify({ playerChanged: true });
    }
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (store.state.currentRoute === 'admin' && !quickAddState.active) {
      flushCuratorDraftsNow();
    }
    return;
  }
  if (store.state.currentRoute === 'couple-view') {
    store.refreshActiveCouplePortal();
    if (store.userId) store.verifyActiveSession();
  } else if (store.state.currentRoute === 'admin' || quickAddState.active) {
    if (store.userId) store.verifyActiveSession();
    return;
  } else if (store.userId) {
    store.verifyActiveSession();
    store.scheduleRealtimeSync({ tracks: true, portals: true, clients: true, config: true });
  }
});

window.addEventListener('pagehide', () => {
  if (store.state.currentRoute === 'admin' && !quickAddState.active) {
    flushCuratorDraftsNow();
  }
});

const initialUrlParams = new URLSearchParams(window.location.search);
const initialInviteParam = initialUrlParams.get('invite') || '';
const isInitialLegacyEmailInvite = initialInviteParam.includes('@');
const initialInviteToken = initialInviteParam && !isInitialLegacyEmailInvite ? initialInviteParam : '';
if (initialInviteToken) {
  store.setPendingInviteToken(initialInviteToken);
}

initThemeListener(() => store.notify());
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-theme-toggle]');
    if (!btn) return;
    e.preventDefault();
    toggleTheme();
    store.notify();
  });
}

store.subscribe(render);
render(store.state);
store.init();

const urlParams = new URLSearchParams(window.location.search);
const couponParam = (urlParams.get('coupon') || '').trim().toUpperCase();
if (couponParam) {
  try {
    sessionStorage.setItem('wedhub_pending_coupon_code', couponParam);
  } catch {
    // Ignore
  }
  const cleanCouponUrl = new URL(window.location.href);
  cleanCouponUrl.searchParams.delete('coupon');
  window.history.replaceState({}, '', `${cleanCouponUrl.pathname}${cleanCouponUrl.search}${cleanCouponUrl.hash}`);
}
const inviteParam = urlParams.get('invite') || '';
const legacyEmailParam = urlParams.get('email') || '';

const isLegacyEmailInvite = inviteParam.includes('@');
const inviteToken = inviteParam && !isLegacyEmailInvite ? inviteParam : '';
const initialEmail = isLegacyEmailInvite ? inviteParam : legacyEmailParam;

if (inviteToken) {
  store.setPendingInviteToken(inviteToken);
}

const AUTH_ERROR_MESSAGES = {
  email_otp_exists: 'This email is already registered with Email OTP. Please sign in using OTP instead.',
  google_oauth_denied: 'Google sign-in was cancelled or denied.',
  google_oauth_invalid_state: 'Google sign-in verification expired. Please try again.',
  google_oauth_config: 'Google sign-in is not configured properly on the server.',
  google_oauth_failed: 'Could not complete Google sign-in. Please try again.'
};

const authErrorParam = urlParams.get('auth_error') || '';
const authErrorMessage = authErrorParam
  ? AUTH_ERROR_MESSAGES[authErrorParam] || 'Sign-in could not be completed. Please try again.'
  : '';

if (authErrorParam) {
  store.toast(authErrorMessage);
  const cleanedUrl = new URL(window.location.href);
  cleanedUrl.searchParams.delete('auth_error');
  window.history.replaceState({}, '', `${cleanedUrl.pathname}${cleanedUrl.search}${cleanedUrl.hash}`);
}

const hasAuthRedirectToken =
  window.location.hash.includes('access_token=') ||
  window.location.search.includes('code=');

if ((inviteToken || initialEmail || authErrorMessage) && !store.state.isAuthenticated && !hasAuthRedirectToken) {
  openSignInModal({ initialEmail, inviteToken, initialError: authErrorMessage });
}
