import { openAccountModal, openPrebuiltPlaylistModal } from '../components/modals.js';
import { escapeHtml, renderTrackRow } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { renderRequestSongInlinePrompt } from '../utils/songRequest.js';
import {
  buildShuffleSignature,
  createRepeatVisitSeedManager,
  matchesTrackSearch,
  normalizeEventLabel,
  parseSearchQuery,
  sortTracksWithTieredShuffle
} from '../utils/searchMatcher.js';

const homeSearchSeedManager = createRepeatVisitSeedManager({
  storageKey: 'wedhub_home_search_shuffle_seeds_v1'
});

// Remote RPC state for non-curators (curators keep direct in-memory reads)
let homeRecentRemote = { key: '', tracks: [], total: 0, loading: false, error: '' };
let homeRecentSeq = 0;
let homeSearchRemote = { key: '', tracks: [], total: 0, loading: false, error: '' };
let homeSearchSeq = 0;
let homeSearchDebounceTimer = null;

function ensureHomeRecentRemote(focus) {
  const key = `${store.userId || ''}|${focus}`;
  if (homeRecentRemote.key === key && (homeRecentRemote.loading || !homeRecentRemote.error)) {
    if (!homeRecentRemote.loading && homeRecentRemote.tracks.length >= 0) return;
  }
  const seq = ++homeRecentSeq;
  homeRecentRemote = { key, tracks: homeRecentRemote.key === key ? homeRecentRemote.tracks : [], total: 0, loading: true, error: '' };
  store.setHomeRecentLoading(true);
  store.searchCatalogTracks({ contentType: 'music', focus, limit: 10, offset: 0, sort: 'recent' }).then((res) => {
    if (seq !== homeRecentSeq || homeRecentRemote.key !== key) return;
    if (!res?.ok) {
      homeRecentRemote = { key, tracks: [], total: 0, loading: false, error: res?.error || 'Could not load recent songs.' };
    } else {
      homeRecentRemote = { key, tracks: res.tracks || [], total: res.total || 0, loading: false, error: '' };
    }
    store.setHomeRecentLoading(false);
    store.notify({ backgroundSync: true });
  });
}

export function renderTileSkeletonGridHtml(count = 6) {
  const safeCount = Math.max(1, Number(count) || 6);
  return `
    <div class="tile-grid-compact skeleton-tile-grid" aria-busy="true" aria-label="Loading cards">
      ${Array.from(
        { length: safeCount },
        () => `
        <div class="square-tile square-tile--compact skeleton-tile" aria-hidden="true">
          <div class="skeleton-bar skeleton-bar--title"></div>
          <div class="skeleton-bar skeleton-bar--sub"></div>
        </div>`
      ).join('')}
    </div>
  `;
}

export function renderTrackListSkeletonHtml(count = 6) {
  const safeCount = Math.max(1, Number(count) || 6);
  return `
    <div class="track-list skeleton-track-list" aria-busy="true" aria-label="Loading tracks">
      ${Array.from(
        { length: safeCount },
        () => `
        <div class="skeleton-track-row" aria-hidden="true">
          <div class="skeleton-track-left">
            <span class="skeleton-circle"></span>
            <div class="skeleton-track-meta">
              <div class="skeleton-bar skeleton-bar--track-title"></div>
              <div class="skeleton-bar skeleton-bar--meta"></div>
            </div>
          </div>
          <div class="skeleton-track-right">
            <div class="skeleton-bar skeleton-bar--time"></div>
            <div class="skeleton-bar skeleton-bar--action"></div>
          </div>
        </div>`
      ).join('')}
    </div>
  `;
}

function scheduleHomeSearchRemote(focus, query, seed) {
  const key = `${store.userId || ''}|${focus}|${query}`;
  if (homeSearchRemote.key === key) return;
  const seq = ++homeSearchSeq;
  if (homeSearchDebounceTimer) clearTimeout(homeSearchDebounceTimer);
  homeSearchRemote = { key, tracks: [], total: 0, loading: true, error: '' };
  homeSearchDebounceTimer = setTimeout(() => {
    store.searchCatalogTracks({ query, contentType: 'all', focus, limit: 25, offset: 0, seed }).then((res) => {
      if (seq !== homeSearchSeq || homeSearchRemote.key !== key) return;
      if (!res?.ok) {
        homeSearchRemote = { key, tracks: [], total: 0, loading: false, error: res?.error || 'Could not search tracks.' };
      } else {
        homeSearchRemote = { key, tracks: res.tracks || [], total: res.total || 0, loading: false, error: '' };
      }
      store.notify({ backgroundSync: true });
    });
  }, 250);
}

function matchesFocus(itemStyle, userFocus) {
  if (userFocus === 'both') return true;
  const style = itemStyle || 'both';
  if (style === 'both') return true;
  return style === (userFocus === 'south_asian' ? 'south_asian' : 'western');
}

function formatPlaylistTitleCase(raw = '') {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (str !== str.toUpperCase()) return str;
  return str.toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function renderHandcraftedTileHtml(pl, { locked = false } = {}) {
  const trackCount =
    typeof pl?.trackCount === 'number'
      ? pl.trackCount
      : Array.isArray(pl?.trackIds)
      ? pl.trackIds.length
      : 0;
  return `
    <button
      type="button"
      class="square-tile square-tile--compact square-tile--playlist prebuilt-card prebuilt-open-btn ${locked ? 'is-locked' : ''}"
      data-prebuilt-id="${escapeHtml(pl.id)}"
      style="background:${pl.gradient || 'linear-gradient(135deg, #2d4c54 0%, #6396a3 55%, #18292e 100%)'};"
    >
      ${pl.thumbnail ? `<img src="${escapeHtml(pl.thumbnail)}" alt="${escapeHtml(pl.title)}" class="square-tile-img" loading="lazy" decoding="async" />` : ''}
      <div class="square-tile-overlay square-tile-overlay--playlist"></div>
      <img src="/assets/logo-black-trimmed.png" alt="" aria-hidden="true" class="playlist-tile-brand-mark" />
      ${locked ? `<span class="lock-badge">${icons.lock} Pro</span>` : ''}
      <div class="square-tile-meta square-tile-meta--playlist">
        <div class="playlist-tile-title">${escapeHtml(formatPlaylistTitleCase(pl.title))}</div>
        <div class="playlist-tile-sub">HANDCRAFTED BY WEDHUB · ${trackCount} ${trackCount === 1 ? 'TRACK' : 'TRACKS'}</div>
      </div>
    </button>
  `;
}

export function renderHomePage() {
  const {
    tracks,
    prebuiltPlaylists,
    searchQuery,
    showAllPrebuilt,
    showAllEvents,
    taxonomies,
    siteConfig,
    configLoaded,
    prebuiltLoaded,
    recentTracksLoaded,
    bundleLoaded,
    homeRecentLoading,
    homeRecentTracks,
    homeRecentTotal,
    homeRecentFocus
  } = store.state;
  const limits = store.getLimits();
  const limitCount = Math.max(6, Number(siteConfig.homeInitialCount) || 6);
  const focus = store.getDiscoveryFocus();
  const focusLabel = focus === 'south_asian' ? 'Indian' : focus === 'western' ? 'Western' : 'All';
  const isEventsLoading = !configLoaded;
  const isPrebuiltLoading = !prebuiltLoaded && !bundleLoaded;

  const focusPrebuilt = (prebuiltPlaylists || []).filter((pl) => matchesFocus(pl.catalogStyle, focus));
  const seenEventNames = new Set();
  const focusEvents = (taxonomies.events || []).filter((ev) => {
    if (!matchesFocus(ev.catalogStyle, focus)) return false;
    const cleanName = normalizeEventLabel(ev?.id || '');
    const lower = cleanName.toLowerCase();
    if (!cleanName || seenEventNames.has(lower)) return false;
    seenEventNames.add(lower);
    return true;
  });
  const musicTracks = (tracks || []).filter((t) => t.contentType !== 'sfx');
  const focusTracks = musicTracks.filter((t) => matchesFocus(t.catalogStyle, focus));

  const visiblePrebuilt = showAllPrebuilt ? focusPrebuilt : focusPrebuilt.slice(0, limitCount);
  const visibleEvents = showAllEvents ? focusEvents : focusEvents.slice(0, limitCount);

  const q = searchQuery.trim().toLowerCase();
  const parsedQ = q ? parseSearchQuery(q) : null;
  const isSearchActive = Boolean(parsedQ && parsedQ.tokenGroups.length > 0);
  const isCurator = store.isCurator();
  const isFreeSearchOnly = Boolean(limits.searchTitleArtistOnly && !isCurator);
  const eventCardsLocked = Boolean(!limits.homeEventCards && !isCurator);
  const useRemote = !isCurator && Boolean(store.userId);
  const recentKey = `${store.userId || ''}|${focus}`;
  const hasSeededRecentForFocus = Boolean(
    recentTracksLoaded &&
      homeRecentFocus === focus &&
      Array.isArray(homeRecentTracks)
  );
  let recentTracks = hasSeededRecentForFocus ? homeRecentTracks : focusTracks.slice(0, 10);
  let recentTotal = hasSeededRecentForFocus
    ? homeRecentTotal || homeRecentTracks.length
    : focusTracks.length;
  let isRecentLoading = false;

  if (useRemote) {
    if (hasSeededRecentForFocus && homeRecentRemote.key !== recentKey) {
      isRecentLoading = false;
    } else if (bundleLoaded) {
      if (homeRecentRemote.key !== recentKey) {
        ensureHomeRecentRemote(focus);
      }
      if (homeRecentRemote.key === recentKey) {
        recentTracks = homeRecentRemote.tracks;
        recentTotal = homeRecentRemote.total;
      }
      isRecentLoading = Boolean(homeRecentRemote.loading || homeRecentLoading);
    } else {
      isRecentLoading = !hasSeededRecentForFocus;
    }
  } else {
    isRecentLoading = !hasSeededRecentForFocus && !bundleLoaded;
  }

  if (isSearchActive) {
    const searchSig = buildShuffleSignature('home-search', { focus, query: q });
    const searchSeed = homeSearchSeedManager.getSeedForSignature(searchSig);
    let searchResults = [];
    let isLoadingSearch = false;
    let searchError = '';
    if (useRemote && bundleLoaded) {
      const sKey = `${store.userId || ''}|${focus}|${q}`;
      if (homeSearchRemote.key !== sKey) {
        scheduleHomeSearchRemote(focus, q, searchSeed);
      }
      searchResults = homeSearchRemote.tracks;
      isLoadingSearch = homeSearchRemote.loading;
      searchError = homeSearchRemote.error;
    } else if (!useRemote && bundleLoaded) {
      const searchPool = (tracks || []).filter(
        (t) => t.contentType === 'sfx' || matchesFocus(t.catalogStyle, focus)
      );
      searchResults = sortTracksWithTieredShuffle(
        searchPool.filter((t) => matchesTrackSearch(t, parsedQ, { titleArtistOnly: isFreeSearchOnly })),
        {
          seed: searchSeed,
          parsedQuery: parsedQ,
          titleArtistOnly: isFreeSearchOnly
        }
      );
    }
    const isSearchHydrating = (!bundleLoaded || isLoadingSearch) && !searchResults.length;
    return `
      <div>
        <section class="section-block">
          <div class="section-header" style="flex-wrap:wrap;gap:10px;">
            <h2 class="section-title">Search Results (${isSearchHydrating ? '...' : searchResults.length})</h2>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn-pill-outline btn-sm home-clear-search-btn">Clear search</button>
              <button type="button" class="see-all-link" id="home-open-explore-search">Open in Explore →</button>
            </div>
          </div>
          ${
            isFreeSearchOnly
              ? `
            <div class="alert-banner alert-banner--info" style="margin-bottom:12px;padding:9px 14px;font-size:12.5px;">
              <div><strong>Free Search:</strong> Matching by Song Title &amp; Artist only. Upgrade to Pro to search tags, events &amp; moods.</div>
              <button type="button" class="btn-pill-dark btn-sm" id="home-upgrade-search-btn">Upgrade</button>
            </div>`
              : ''
          }
          <div class="track-list">
            ${
              searchError
                ? `<div class="card-surface" style="text-align:center;padding:24px;color:var(--ink-soft);">${escapeHtml(searchError)}</div>`
                : isSearchHydrating
                ? renderTrackListSkeletonHtml(5)
                : searchResults.length
                ? searchResults.map((t) => renderTrackRow(t)).join('')
                : `<div class="card-surface" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                    <span>No tracks match "${escapeHtml(searchQuery)}".</span>
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      ${
                        focus !== 'both'
                          ? `<button type="button" class="btn-pill-dark btn-sm home-search-all-btn">No matches in ${escapeHtml(focusLabel)} — Search in All?</button>`
                          : ''
                      }
                      <button type="button" class="btn-pill-outline btn-sm home-clear-search-btn">Clear search</button>
                    </div>
                  </div>`
            }
            ${isSearchHydrating ? '' : renderRequestSongInlinePrompt({ count: searchResults.length, searchQuery })}
          </div>
        </section>
      </div>
    `;
  }

  return `
    <div>
      <section class="section-block">
        <div class="section-header">
          <h2 class="section-title">Handcrafted Playlists</h2>
          ${
            !isPrebuiltLoading && focusPrebuilt.length > limitCount
              ? `<button class="see-all-link" id="home-toggle-prebuilt">${showAllPrebuilt ? 'see less' : 'see all'}</button>`
              : ''
          }
        </div>
        ${
          isPrebuiltLoading
            ? renderTileSkeletonGridHtml(6)
            : focusPrebuilt.length === 0
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">No handcrafted playlists for this focus yet.${isCurator ? ' Create one in Curator Console.' : ''}</div>`
            : `
          <div class="tile-grid-compact">
            ${visiblePrebuilt
              .map((pl) =>
                renderHandcraftedTileHtml(pl, {
                  locked: !limits.prebuiltPlaylists && !isCurator
                })
              )
              .join('')}
          </div>`
        }
      </section>

      <section class="section-block">
        <div class="section-header">
          <h2 class="section-title">Explore Events</h2>
          ${
            !isEventsLoading && focusEvents.length > limitCount
              ? `<button class="see-all-link" id="home-toggle-events">${showAllEvents ? 'see less' : 'see all'}</button>`
              : ''
          }
        </div>
        ${
          isEventsLoading
            ? renderTileSkeletonGridHtml(6)
            : focusEvents.length === 0
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">No events configured for this focus yet.${isCurator ? ' Add events in Curator Console.' : ''}</div>`
            : `
          <div class="tile-grid-compact">
            ${visibleEvents
              .map((ev) => {
                const cleanEvName = normalizeEventLabel(ev.id);
                const cleanEvLabel = cleanEvName ? cleanEvName.toUpperCase() : escapeHtml(ev.label);
                return `
              <button class="square-tile square-tile--compact event-card ${eventCardsLocked ? 'is-locked' : ''}" data-event="${escapeHtml(cleanEvName || ev.id)}" style="background:${ev.gradient};">
                ${ev.thumbnail ? `<img src="${escapeHtml(ev.thumbnail)}" alt="${escapeHtml(cleanEvLabel)}" class="square-tile-img" loading="lazy" decoding="async" />` : ''}
                <div class="square-tile-overlay"></div>
                ${eventCardsLocked ? `<span class="lock-badge">${icons.lock} Pro</span>` : ''}
                <div class="square-tile-center">${escapeHtml(cleanEvLabel)}</div>
              </button>
            `;
              })
              .join('')}
          </div>`
        }
      </section>

      <section class="section-block">
        <div class="section-header">
          <h2 class="section-title">Recently Added Songs</h2>
          ${!(isRecentLoading && !recentTracks.length) && (recentTracks.length > 0 || musicTracks.length > 0) ? `<button class="see-all-link" id="home-see-all-tracks">explore all →</button>` : ''}
        </div>
        ${
          isRecentLoading && !recentTracks.length
            ? renderTrackListSkeletonHtml(6)
            : useRemote && homeRecentRemote.error && !recentTracks.length
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">${escapeHtml(homeRecentRemote.error)}</div>`
            : recentTracks.length === 0
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                <span>${
                  musicTracks.length > 0 && focus !== 'both'
                    ? `No ${escapeHtml(focusLabel)} tracks available yet.`
                    : isCurator
                    ? 'Catalogue is empty. Add tracks in Curator Console.'
                    : 'No tracks available yet.'
                }</span>
                ${
                  focus !== 'both'
                    ? `<button type="button" class="btn-pill-dark btn-sm home-search-all-btn">No matches in ${escapeHtml(focusLabel)} — Search in All?</button>`
                    : ''
                }
              </div>`
            : `
          <div class="track-list">
            ${recentTracks.map((t) => renderTrackRow(t)).join('')}
            ${renderRequestSongInlinePrompt({ count: recentTotal || recentTracks.length, searchQuery })}
          </div>`
        }
      </section>
    </div>
  `;
}

export function bindHomeEvents() {
  document.getElementById('home-toggle-prebuilt')?.addEventListener('click', () => {
    store.toggleHomeSection('showAllPrebuilt');
  });

  document.getElementById('home-toggle-events')?.addEventListener('click', () => {
    store.toggleHomeSection('showAllEvents');
  });

  document.getElementById('home-see-all-tracks')?.addEventListener('click', () => {
    store.navigate('explore');
  });

  document.getElementById('home-open-explore-search')?.addEventListener('click', () => {
    store.navigate('explore');
  });

  document.querySelectorAll('.home-clear-search-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setSearchQuery('');
    });
  });

  document.getElementById('home-upgrade-search-btn')?.addEventListener('click', () => {
    openAccountModal('billing');
  });

  document.querySelectorAll('.home-search-all-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setDiscoveryFocus('both');
    });
  });

  document.querySelectorAll('.event-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!store.getLimits().homeEventCards && !store.isCurator()) {
        store.toast('Event filtering requires Solo (Pro) or Studio Pro plan.');
        openAccountModal('billing');
        return;
      }
      store.setExploreContentType('music');
      store.clearFilters();
      store.setFilter('event', normalizeEventLabel(btn.dataset.event));
      store.navigate('explore');
    });
  });

  document.querySelectorAll('.prebuilt-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!store.getLimits().prebuiltPlaylists && !store.isCurator()) {
        store.toast('Handcrafted playlists require Solo (Pro) or Studio Pro plan.');
        openAccountModal('billing');
        return;
      }
      openPrebuiltPlaylistModal(btn.dataset.prebuiltId);
    });
  });
}
