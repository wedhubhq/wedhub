import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import {
  bindNowPlayingControlEvents,
  cleanupNowPlayingEmbeds,
  isMobileInlineViewport,
  mountNowPlayingMedia,
  renderNowPlayingActionsHtml,
  renderNowPlayingCueNoteHtml,
  renderNowPlayingEmbedBoxHtml,
  renderNowPlayingExternalLinksHtml,
  renderNowPlayingMetaChipsHtml,
  renderNowPlayingPlatformSwitcherHtml,
  resolveNowPlayingContext,
  resolveNowPlayingTrack,
  syncNowPlayingPauseState
} from './nowPlayingPanel.js';
import { escapeHtml } from './trackRow.js';

let renderedTrackId = '';
let preferredRowTarget = null;
let activeExpandedRow = null;
let activeTrackTitle = '';
let rowObserver = null;
let floatingPillEl = null;
let isCardInViewport = true;
let savedBrowseScrollY = null;
let returnToBrowsingMode = false;
let returnDismissTimer = null;
let programmaticScrollUntil = 0;
let ignoreObserverUntil = 0;

function getRowSectionContainer(rowEl) {
  if (!rowEl) return null;
  return (
    rowEl.closest('#couple-catalogue-list') ||
    rowEl.closest('.couple-view-shell') ||
    rowEl.closest('.track-list') ||
    rowEl.closest('#page-slot') ||
    document.body
  );
}

export function rememberMobileRowInteraction(triggerEl) {
  if (!isMobileInlineViewport() || !triggerEl) return;
  const rowEl = triggerEl.closest('.track-row[data-track-id]');
  if (!rowEl) return;
  const trackId = rowEl.dataset.trackId || '';
  if (!trackId) return;
  const container = getRowSectionContainer(rowEl);
  const matchingInContainer = container
    ? Array.from(container.querySelectorAll('.track-row')).filter((r) => r.dataset.trackId === trackId)
    : [];
  const nth = Math.max(0, matchingInContainer.indexOf(rowEl));
  const containerId = container?.id || '';
  preferredRowTarget = { trackId, containerId, nth };
}

function findTargetTrackRow(trackId) {
  if (!trackId || typeof document === 'undefined') return null;
  const allMatching = Array.from(document.querySelectorAll('.track-row')).filter(
    (r) => r.dataset.trackId === trackId
  );
  if (!allMatching.length) return null;

  if (preferredRowTarget && preferredRowTarget.trackId === trackId) {
    if (preferredRowTarget.containerId) {
      const container = document.getElementById(preferredRowTarget.containerId);
      if (container) {
        const scoped = Array.from(container.querySelectorAll('.track-row')).filter(
          (r) => r.dataset.trackId === trackId
        );
        if (scoped[preferredRowTarget.nth]) return scoped[preferredRowTarget.nth];
        if (scoped[0]) return scoped[0];
      }
    }
    if (allMatching[preferredRowTarget.nth]) return allMatching[preferredRowTarget.nth];
  }

  return allMatching[0];
}

function clearReturnDismissTimer() {
  if (returnDismissTimer) {
    clearTimeout(returnDismissTimer);
    returnDismissTimer = null;
  }
}

function clearMobileInlineDomCards() {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.mobile-inline-player').forEach((el) => el.remove());
  document.querySelectorAll('.mobile-inline-collapse-btn').forEach((el) => el.remove());
  document.querySelectorAll('.track-row.is-mobile-expanded').forEach((row) => {
    row.classList.remove('is-mobile-expanded');
  });
}

function ensureFloatingPillEl() {
  if (typeof document === 'undefined') return null;
  if (!floatingPillEl || !document.body.contains(floatingPillEl)) {
    floatingPillEl = document.createElement('div');
    floatingPillEl.id = 'mobile-now-playing-pill';
    floatingPillEl.className = 'mobile-np-float-host';
    document.body.appendChild(floatingPillEl);
  }
  return floatingPillEl;
}

function removeFloatingPill() {
  clearReturnDismissTimer();
  if (floatingPillEl && floatingPillEl.parentNode) {
    floatingPillEl.parentNode.removeChild(floatingPillEl);
  }
  floatingPillEl = null;
}

function disconnectRowObserver() {
  if (rowObserver) {
    rowObserver.disconnect();
    rowObserver = null;
  }
}

function renderFloatingPill() {
  if (!isMobileInlineViewport() || !activeExpandedRow || !document.body.contains(activeExpandedRow)) {
    removeFloatingPill();
    return;
  }

  if (returnToBrowsingMode && savedBrowseScrollY !== null) {
    const host = ensureFloatingPillEl();
    if (!host) return;
    host.innerHTML = `
      <button type="button" class="mobile-np-float-pill mobile-np-float-pill--return" id="mobile-np-return-btn">
        <span>Return to browsing</span>
        <span aria-hidden="true">↓</span>
      </button>
    `;
    document.getElementById('mobile-np-return-btn')?.addEventListener('click', () => {
      const targetY = savedBrowseScrollY ?? 0;
      returnToBrowsingMode = false;
      savedBrowseScrollY = null;
      clearReturnDismissTimer();
      ignoreObserverUntil = Date.now() + 350;
      programmaticScrollUntil = Date.now() + 900;
      removeFloatingPill();
      window.scrollTo({ top: targetY, behavior: 'smooth' });
    });
    return;
  }

  if (isCardInViewport) {
    removeFloatingPill();
    return;
  }

  const host = ensureFloatingPillEl();
  if (!host) return;
  const rect = activeExpandedRow.getBoundingClientRect();
  const arrow = rect.top > window.innerHeight ? '↓' : '↑';
  host.innerHTML = `
    <button type="button" class="mobile-np-float-pill" id="mobile-np-jump-btn">
      <span class="mobile-np-pill-dot" aria-hidden="true"></span>
      <span class="mobile-np-pill-label">Now Playing: <strong class="mobile-np-pill-title">${escapeHtml(activeTrackTitle || 'Track')}</strong></span>
      <span class="mobile-np-pill-arrow" aria-hidden="true">${arrow}</span>
    </button>
  `;

  document.getElementById('mobile-np-jump-btn')?.addEventListener('click', () => {
    if (!activeExpandedRow || !document.body.contains(activeExpandedRow)) return;
    savedBrowseScrollY = window.scrollY || window.pageYOffset || 0;
    returnToBrowsingMode = true;
    programmaticScrollUntil = Date.now() + 1000;
    isCardInViewport = true;

    clearReturnDismissTimer();
    returnDismissTimer = setTimeout(() => {
      returnToBrowsingMode = false;
      savedBrowseScrollY = null;
      returnDismissTimer = null;
      renderFloatingPill();
    }, 8000);

    const topbarH = document.querySelector('.topbar')?.getBoundingClientRect().height || 0;
    const targetTop = Math.max(
      0,
      (window.scrollY || window.pageYOffset || 0) + activeExpandedRow.getBoundingClientRect().top - topbarH - 12
    );
    window.scrollTo({ top: targetTop, behavior: 'smooth' });
    renderFloatingPill();
  });
}

function observeActiveRow(rowEl, trackTitle = '') {
  disconnectRowObserver();
  activeExpandedRow = rowEl;
  activeTrackTitle = trackTitle;

  if (!rowEl || typeof IntersectionObserver !== 'function') {
    isCardInViewport = true;
    renderFloatingPill();
    return;
  }

  const topbarH = Math.round(document.querySelector('.topbar')?.getBoundingClientRect().height || 0);
  const rootMargin = `-${Math.max(0, topbarH - 4)}px 0px -24px 0px`;

  rowObserver = new IntersectionObserver(
    (entries) => {
      const entry = entries[0];
      if (!entry) return;
      if (Date.now() < ignoreObserverUntil) return;
      isCardInViewport = Boolean(entry.isIntersecting);

      if (!isCardInViewport && returnToBrowsingMode && Date.now() > programmaticScrollUntil) {
        returnToBrowsingMode = false;
        savedBrowseScrollY = null;
        clearReturnDismissTimer();
      }
      renderFloatingPill();
    },
    { root: null, rootMargin, threshold: 0.05 }
  );

  rowObserver.observe(rowEl);
  // Check immediately in case row is already off-screen on expand/re-render
  const rect = rowEl.getBoundingClientRect();
  const visibleBottom = typeof window !== 'undefined' ? window.innerHeight - 24 : 800;
  isCardInViewport = rect.bottom > topbarH && rect.top < visibleBottom;
  renderFloatingPill();
}

export function resetMobileInlinePlayerState({ clearEmbeds = true } = {}) {
  disconnectRowObserver();
  clearMobileInlineDomCards();
  removeFloatingPill();
  activeExpandedRow = null;
  activeTrackTitle = '';
  renderedTrackId = '';
  isCardInViewport = true;
  savedBrowseScrollY = null;
  returnToBrowsingMode = false;
  if (clearEmbeds) {
    cleanupNowPlayingEmbeds();
  }
}

export function syncMobileInlineTrackPlayer({
  couplePortal = null,
  forceReload = false,
  playStateToggled = false,
  fromEmbed = false
} = {}) {
  if (!isMobileInlineViewport()) {
    resetMobileInlinePlayerState({ clearEmbeds: false });
    return { handledByInline: false };
  }

  const { nowPlayingTrackId, nowPlayingPlatform, nowPlayingPaused, likedTrackIds } = store.state;
  if (!nowPlayingTrackId) {
    resetMobileInlinePlayerState({ clearEmbeds: true });
    return { handledByInline: true };
  }

  const track = resolveNowPlayingTrack(couplePortal);
  if (!track || track.isPreview) {
    resetMobileInlinePlayerState({ clearEmbeds: false });
    return { handledByInline: Boolean(!track) };
  }

  const targetRow = findTargetTrackRow(track.id);
  if (!targetRow) {
    resetMobileInlinePlayerState({ clearEmbeds: false });
    return { handledByInline: false };
  }

  const ctx = resolveNowPlayingContext(track, nowPlayingPlatform);
  const nextKey = `${track.id}__${ctx.mode}__${ctx.spId || ''}__${couplePortal?.slug || ''}`;
  const isLiked = ctx.isPreview ? false : likedTrackIds.includes(track.id);
  const existingInline = targetRow.querySelector('.mobile-inline-player');

  if (existingInline && !forceReload && existingInline.dataset.mobilePlayerKey === nextKey) {
    targetRow.classList.add('is-mobile-expanded');
    const likeBtn = existingInline.querySelector('#np-toggle-like');
    if (likeBtn) {
      likeBtn.classList.toggle('is-liked', isLiked);
      likeBtn.style.color = isLiked ? '#dc2626' : 'var(--ink)';
      likeBtn.innerHTML = icons.heart(isLiked);
    }
    const wishBtn = existingInline.querySelector('#np-couple-wishlist-btn');
    if (wishBtn && couplePortal) {
      const inWish = (couplePortal.wishlistTrackIds || []).includes(track.id);
      wishBtn.dataset.inWish = inWish ? '1' : '0';
      wishBtn.className = inWish ? 'btn-pill-outline' : 'btn-pill-dark';
      wishBtn.textContent = inWish ? 'In Wishlist ✓ (Click to Remove)' : '+ Add to Wishlist';
    }
    if (playStateToggled && !fromEmbed) {
      syncNowPlayingPauseState(Boolean(nowPlayingPaused));
    }
    if (activeExpandedRow !== targetRow) {
      observeActiveRow(targetRow, track.title);
    }
    return { handledByInline: true };
  }

  // Track or platform changed (or DOM freshly rendered): mount strictly one active iframe
  const sameTrack = renderedTrackId === track.id;
  cleanupNowPlayingEmbeds();
  clearMobileInlineDomCards();
  if (!sameTrack) {
    savedBrowseScrollY = null;
    returnToBrowsingMode = false;
    clearReturnDismissTimer();
  }
  renderedTrackId = track.id;

  targetRow.classList.add('is-mobile-expanded');

  const rowLeft = targetRow.querySelector('.track-row-left');
  if (rowLeft) {
    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'icon-action-btn mobile-inline-collapse-btn';
    collapseBtn.id = 'mobile-inline-collapse-btn';
    collapseBtn.setAttribute('aria-label', 'Collapse player');
    collapseBtn.title = 'Close player';
    collapseBtn.textContent = '✕';
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      resetMobileInlinePlayerState({ clearEmbeds: true });
      store.closeNowPlaying();
    });
    rowLeft.appendChild(collapseBtn);
  }

  const metaChipsHtml = renderNowPlayingMetaChipsHtml(track, { isPreview: ctx.isPreview });
  const playerWrapper = document.createElement('div');
  playerWrapper.className = 'mobile-inline-player';
  playerWrapper.dataset.mobilePlayerKey = nextKey;
  playerWrapper.dataset.npTrack = track.id;
  playerWrapper.dataset.npMode = ctx.mode;
  playerWrapper.dataset.spId = ctx.spId || '';
  playerWrapper.innerHTML = `
    ${metaChipsHtml ? `<div class="mobile-inline-chips">${metaChipsHtml}</div>` : ''}
    ${renderNowPlayingPlatformSwitcherHtml(ctx)}
    ${renderNowPlayingEmbedBoxHtml(track, ctx, nowPlayingPaused)}
    ${renderNowPlayingCueNoteHtml(track, { couplePortal })}
    <div class="mobile-inline-actions">
      ${renderNowPlayingActionsHtml(track, {
        couplePortal,
        isPreview: ctx.isPreview,
        isLiked,
        inlineMobile: true
      })}
    </div>
    ${renderNowPlayingExternalLinksHtml(ctx)}
  `;

  targetRow.appendChild(playerWrapper);
  mountNowPlayingMedia(track.id, playerWrapper);
  bindNowPlayingControlEvents(track.id, { couplePortal });
  observeActiveRow(targetRow, track.title);
  return { handledByInline: true };
}
