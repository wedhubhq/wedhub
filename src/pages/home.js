import { openAccountModal, openPrebuiltPlaylistModal } from '../components/modals.js';
import { escapeHtml, renderTrackRow } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { matchesTrackSearch, normalizeEventLabel, parseSearchQuery } from '../utils/searchMatcher.js';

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
  const trackCount = Array.isArray(pl?.trackIds) ? pl.trackIds.length : 0;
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
  const { tracks, prebuiltPlaylists, searchQuery, showAllPrebuilt, showAllEvents, taxonomies, siteConfig } = store.state;
  const limits = store.getLimits();
  const limitCount = Math.max(6, Number(siteConfig.homeInitialCount) || 6);
  const focus = store.getDiscoveryFocus();
  const focusLabel = focus === 'south_asian' ? 'Indian' : focus === 'western' ? 'Western' : 'All';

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
  const isFreeSearchOnly = Boolean(limits.searchTitleArtistOnly && !store.isCurator());
  const eventCardsLocked = Boolean(!limits.homeEventCards && !store.isCurator());
  const recentTracks = focusTracks
    .filter((t) => {
      if (!parsedQ || !parsedQ.tokenGroups.length) return true;
      return matchesTrackSearch(t, parsedQ, { titleArtistOnly: isFreeSearchOnly });
    })
    .slice(0, 10);

  return `
    <div>
      <section class="section-block">
        <div class="section-header">
          <h2 class="section-title">Handcrafted Playlists</h2>
          ${
            focusPrebuilt.length > limitCount
              ? `<button class="see-all-link" id="home-toggle-prebuilt">${showAllPrebuilt ? 'see less' : 'see all'}</button>`
              : ''
          }
        </div>
        ${
          focusPrebuilt.length === 0
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">No handcrafted playlists for this focus yet.${store.isCurator() ? ' Create one in Curator Console.' : ''}</div>`
            : `
          <div class="tile-grid-compact">
            ${visiblePrebuilt
              .map((pl) =>
                renderHandcraftedTileHtml(pl, {
                  locked: !limits.prebuiltPlaylists && !store.isCurator()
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
            focusEvents.length > limitCount
              ? `<button class="see-all-link" id="home-toggle-events">${showAllEvents ? 'see less' : 'see all'}</button>`
              : ''
          }
        </div>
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
        </div>
      </section>

      <section class="section-block">
        <div class="section-header">
          <h2 class="section-title">Recently Added Songs</h2>
          ${musicTracks.length > 0 ? `<button class="see-all-link" id="home-see-all-tracks">explore all →</button>` : ''}
        </div>
        ${
          focusTracks.length === 0
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                <span>${
                  musicTracks.length > 0 && focus !== 'both'
                    ? `No ${escapeHtml(focusLabel)} tracks available yet.`
                    : store.isCurator()
                    ? 'Catalogue is empty. Add tracks in Curator Console.'
                    : 'No tracks available yet.'
                }</span>
                ${
                  musicTracks.length > 0 && focus !== 'both'
                    ? `<button type="button" class="btn-pill-dark btn-sm home-search-all-btn">No matches in ${escapeHtml(focusLabel)} — Search in All?</button>`
                    : ''
                }
              </div>`
            : `
          <div class="track-list">
            ${
              recentTracks.length
                ? recentTracks.map((t) => renderTrackRow(t)).join('')
                : `<div class="card-surface" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
                    <span>No tracks match "${escapeHtml(searchQuery)}".</span>
                    ${
                      focus !== 'both'
                        ? `<button type="button" class="btn-pill-dark btn-sm home-search-all-btn">No matches in ${escapeHtml(focusLabel)} — Search in All?</button>`
                        : ''
                    }
                  </div>`
            }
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

  document.querySelectorAll('.home-search-all-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.setDiscoveryFocus('both');
    });
  });

  document.querySelectorAll('.event-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!store.getLimits().homeEventCards && !store.isCurator()) {
        store.toast('Event filtering requires Individual (Pro) or Studio plan.');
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
        store.toast('Handcrafted playlists require Individual (Pro) or Studio plan.');
        openAccountModal('billing');
        return;
      }
      openPrebuiltPlaylistModal(btn.dataset.prebuiltId);
    });
  });
}
