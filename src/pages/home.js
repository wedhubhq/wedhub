import { openAccountModal, openPrebuiltPlaylistModal } from '../components/modals.js';
import { escapeHtml, renderTrackRow } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';

function matchesFocus(itemStyle, userFocus) {
  const style = itemStyle || 'both';
  if (style === 'both') return true;
  return style === (userFocus === 'south_asian' ? 'south_asian' : 'western');
}

export function renderHomePage() {
  const { tracks, prebuiltPlaylists, searchQuery, showAllPrebuilt, showAllEvents, taxonomies, siteConfig, user } = store.state;
  const limits = store.getLimits();
  const limitCount = Number(siteConfig.homeInitialCount) || 4;
  const focus = user?.weddingFocus || 'western';

  const focusPrebuilt = (prebuiltPlaylists || []).filter((pl) => matchesFocus(pl.catalogStyle, focus));
  const focusEvents = (taxonomies.events || []).filter((ev) => matchesFocus(ev.catalogStyle, focus));
  const focusTracks = (tracks || []).filter((t) => matchesFocus(t.catalogStyle, focus));

  const visiblePrebuilt = showAllPrebuilt ? focusPrebuilt : focusPrebuilt.slice(0, limitCount);
  const visibleEvents = showAllEvents ? focusEvents : focusEvents.slice(0, limitCount);

  const q = searchQuery.trim().toLowerCase();
  const isFreeSearchOnly = Boolean(limits.searchTitleArtistOnly && !store.isCurator());
  const eventCardsLocked = Boolean(!limits.homeEventCards && !store.isCurator());
  const recentTracks = focusTracks
    .filter((t) => {
      if (!q) return true;
      if (isFreeSearchOnly) {
        return t.contentType === 'sfx'
          ? t.title.toLowerCase().includes(q)
          : t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q);
      }
      const hidden = Array.isArray(t.hiddenTags) ? t.hiddenTags.join(' ') : '';
      return (
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.sfxCategory || '').toLowerCase().includes(q) ||
        t.language.toLowerCase().includes(q) ||
        (t.genre || '').toLowerCase().includes(q) ||
        t.events.some((e) => e.toLowerCase().includes(q)) ||
        t.feels.some((f) => f.toLowerCase().includes(q)) ||
        hidden.toLowerCase().includes(q)
      );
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
              .map(
                (pl) => `
              <button class="square-tile square-tile--compact prebuilt-card" data-prebuilt-id="${pl.id}" style="background:${pl.gradient};">
                ${pl.thumbnail ? `<img src="${escapeHtml(pl.thumbnail)}" alt="${escapeHtml(pl.title)}" class="square-tile-img" />` : ''}
                <div class="square-tile-overlay"></div>
                ${!limits.prebuiltPlaylists && !store.isCurator() ? `<span class="lock-badge">${icons.lock} Pro</span>` : ''}
                <div class="square-tile-meta">
                  <div class="square-tile-title">${escapeHtml(pl.title)}</div>
                  <div class="square-tile-sub">${pl.trackIds.length} tracks</div>
                </div>
              </button>
            `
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
            .map(
              (ev) => `
            <button class="square-tile square-tile--compact event-card ${eventCardsLocked ? 'is-locked' : ''}" data-event="${escapeHtml(ev.id)}" style="background:${ev.gradient};">
              ${ev.thumbnail ? `<img src="${escapeHtml(ev.thumbnail)}" alt="${escapeHtml(ev.label)}" class="square-tile-img" />` : ''}
              <div class="square-tile-overlay"></div>
              ${eventCardsLocked ? `<span class="lock-badge">${icons.lock} Pro</span>` : ''}
              <div class="square-tile-center">${escapeHtml(ev.label)}</div>
            </button>
          `
            )
            .join('')}
        </div>
      </section>

      <section class="section-block">
        <div class="section-header">
          <h2 class="section-title">Recently Added Songs</h2>
          ${tracks.length > 0 ? `<button class="see-all-link" id="home-see-all-tracks">explore all →</button>` : ''}
        </div>
        ${
          focusTracks.length === 0
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">${store.isCurator() ? 'Catalogue is empty. Add tracks in Curator Console.' : 'No tracks available yet.'}</div>`
            : `
          <div class="track-list">
            ${
              recentTracks.length
                ? recentTracks.map((t) => renderTrackRow(t)).join('')
                : `<div class="card-surface">No tracks match "${escapeHtml(searchQuery)}".</div>`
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

  document.querySelectorAll('.event-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!store.getLimits().homeEventCards && !store.isCurator()) {
        store.toast('Event filtering requires Individual (Pro) or Studio plan.');
        openAccountModal('billing');
        return;
      }
      store.clearFilters();
      store.setFilter('event', btn.dataset.event);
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
