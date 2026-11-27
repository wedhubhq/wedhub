import { openAccountModal, openPrebuiltPlaylistModal } from '../components/modals.js';
import { escapeHtml, renderTrackRow } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';

export function renderPlaylistsPage() {
  const { playlistTab, playlists, prebuiltPlaylists, selectedPlaylistId, tracks } = store.state;
  const limits = store.getLimits();
  const isCurator = store.isCurator();

  const personal = playlists.filter((p) => p.type === 'personal');
  const shared = playlists.filter((p) => p.type === 'shared');
  const activePlaylist = playlists.find((p) => p.id === selectedPlaylistId);

  if (activePlaylist) {
    const plTracks = activePlaylist.trackIds
      .map((id) => tracks.find((t) => t.id === id))
      .filter(Boolean);

    return `
      <div>
        <button class="see-all-link" id="back-to-playlists" style="margin-bottom:12px;">← Back to Playlists</button>
        <div class="card-surface" style="margin-bottom:20px;display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;">
          <div>
            <span class="mini-tag">${escapeHtml(activePlaylist.type)} PLAYLIST</span>
            <h2 style="margin:6px 0 4px;font-size:21px;font-weight:700;">${escapeHtml(activePlaylist.name)}</h2>
            <div style="font-size:13px;color:var(--ink-soft);">
              ${escapeHtml(activePlaylist.owner)} · ${plTracks.length} track(s)
              ${activePlaylist.collaborators?.length ? ` · ${escapeHtml(activePlaylist.collaborators.join(', '))}` : ''}
            </div>
          </div>
          <button class="btn-pill-outline btn-sm" id="add-more-from-explore">+ Browse Tracks</button>
        </div>

        <div class="track-list">
          ${
            plTracks.length
              ? plTracks
                  .map(
                    (t, idx) => `
                  <div>
                    ${renderTrackRow(t)}
                    <div style="text-align:right;margin:4px 12px 0;">
                      <button class="see-all-link remove-pl-track" data-track-id="${t.id}" data-idx="${idx}" style="font-size:11.5px;color:var(--danger);">Remove</button>
                    </div>
                  </div>
                `
                  )
                  .join('')
              : `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">This playlist is empty. Open Explore Tracks and click "+" on any track.</div>`
          }
        </div>
      </div>
    `;
  }

  return `
    <div>
      <div class="section-header" style="margin-bottom:18px;flex-wrap:wrap;">
        <div class="segmented-tabs">
          <button class="segmented-tab ${playlistTab === 'personal' ? 'is-active' : ''}" data-pl-tab="personal">Personal (${personal.length})</button>
          <button class="segmented-tab ${playlistTab === 'shared' ? 'is-active' : ''}" data-pl-tab="shared">Shared (${shared.length})</button>
          <button class="segmented-tab ${playlistTab === 'prebuilt' ? 'is-active' : ''}" data-pl-tab="prebuilt">Pre-built (${prebuiltPlaylists.length})</button>
        </div>

        ${
          playlistTab !== 'prebuilt'
            ? `
          <form id="create-playlist-form" style="display:flex;gap:8px;align-items:center;">
            <input class="field-input" id="new-pl-name" placeholder="New ${playlistTab} playlist name..." style="width:220px;padding:8px 14px;border-radius:999px;" required />
            <button type="submit" class="btn-pill-dark btn-sm">+ Create</button>
          </form>`
            : store.isWedHubAdmin()
            ? `
          <form id="create-prebuilt-inline-form" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <input class="field-input" id="new-pre-name" placeholder="New pre-built playlist..." style="width:200px;padding:8px 14px;border-radius:999px;" required />
            <input class="field-input" id="new-pre-tag" placeholder="Tag (e.g. HALDI)" style="width:130px;padding:8px 14px;border-radius:999px;" required />
            <button type="submit" class="btn-pill-dark btn-sm">+ Create Pre-Built</button>
          </form>`
            : ''
        }
      </div>

      ${
        playlistTab === 'personal' && limits.maxPlaylists !== Infinity
          ? `
        <div class="alert-banner alert-banner--info" style="margin-bottom:16px;">
          <div><strong>Free Plan:</strong> ${personal.length} of ${limits.maxPlaylists} personal playlists used.</div>
          <button class="btn-pill-dark btn-sm pl-upgrade-btn">Upgrade</button>
        </div>`
          : ''
      }

      ${
        playlistTab === 'shared' && !limits.sharedPlaylists
          ? `
        <div class="card-surface" style="text-align:center;padding:38px;">
          <div style="font-size:17px;font-weight:700;margin-bottom:6px;">${icons.lock} Shared Studio Playlists</div>
          <p style="font-size:13.5px;color:var(--ink-soft);max-width:460px;margin:0 auto 18px;">
            Shared playlists let your studio team collaborate on wedding vaults together. Switch to a Studio plan to unlock.
          </p>
          <button class="btn-pill-dark pl-upgrade-btn">View Studio Plan</button>
        </div>`
          : playlistTab === 'prebuilt'
          ? `
        ${
          !limits.prebuiltPlaylists && !isCurator
            ? `<div class="alert-banner alert-banner--warn" style="margin-bottom:16px;">
                <div><strong>Locked on Free Plan:</strong> Upgrade to Individual Pro or Studio to open WedHub's Pre-built Playlists.</div>
                <button class="btn-pill-dark btn-sm pl-upgrade-btn">Upgrade</button>
              </div>`
            : ''
        }
        ${
          prebuiltPlaylists.length === 0
            ? `<div class="card-surface" style="font-size:13.5px;color:var(--ink-soft);">No pre-built playlists yet.${isCurator ? ' Create one above, then add songs from Explore Tracks.' : ''}</div>`
            : `
          <div class="tile-grid-compact">
            ${prebuiltPlaylists
              .map(
                (pl) => `
              <button class="square-tile square-tile--compact prebuilt-open-btn" data-prebuilt-id="${pl.id}" style="background:${pl.gradient};">
                ${pl.thumbnail ? `<img src="${escapeHtml(pl.thumbnail)}" alt="${escapeHtml(pl.title)}" class="square-tile-img" />` : ''}
                <div class="square-tile-overlay"></div>
                ${!limits.prebuiltPlaylists && !isCurator ? `<span class="lock-badge">${icons.lock} Pro</span>` : ''}
                <div class="square-tile-meta">
                  <div class="square-tile-title">${escapeHtml(pl.title)}</div>
                  <div class="square-tile-sub">${pl.trackIds.length} tracks</div>
                </div>
              </button>
            `
              )
              .join('')}
          </div>`
        }`
          : (playlistTab === 'personal' ? personal : shared).length === 0
          ? `<div class="card-surface" style="font-size:13.5px;color:var(--ink-soft);">No ${playlistTab} playlists yet. Create your first one above.</div>`
          : `
        <div class="grid-3">
          ${(playlistTab === 'personal' ? personal : shared)
            .map(
              (pl) => `
            <div class="card-surface" style="display:flex;flex-direction:column;justify-content:space-between;gap:14px;">
              <div>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                  <span class="mini-tag">${escapeHtml(pl.type)}</span>
                  <span style="font-size:11.5px;color:var(--ink-muted);">${pl.trackIds.length} tracks</span>
                </div>
                <h3 style="margin:0 0 4px;font-size:16px;font-weight:700;">${escapeHtml(pl.name)}</h3>
                <div style="font-size:12px;color:var(--ink-soft);">
                  ${pl.collaborators?.length ? `Team: ${escapeHtml(pl.collaborators.join(', '))}` : `Updated ${escapeHtml(pl.updatedAt)}`}
                </div>
              </div>
              <button class="btn-pill-dark btn-sm open-pl-btn" data-pl-id="${pl.id}">Open Playlist →</button>
            </div>
          `
            )
            .join('')}
        </div>`
      }
    </div>
  `;
}

export function bindPlaylistsEvents() {
  document.querySelectorAll('[data-pl-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.navigate('playlists', { playlistTab: btn.dataset.plTab, selectedPlaylistId: null });
    });
  });

  document.getElementById('create-playlist-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('new-pl-name').value;
    store.createPlaylist({ name, type: store.state.playlistTab === 'shared' ? 'shared' : 'personal' });
  });

  document.getElementById('create-prebuilt-inline-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    store.curatePrebuiltPlaylist({
      title: document.getElementById('new-pre-name').value,
      tag: document.getElementById('new-pre-tag').value,
      trackIds: []
    });
  });

  document.querySelectorAll('.open-pl-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.navigate('playlists', { selectedPlaylistId: btn.dataset.plId });
    });
  });

  document.getElementById('back-to-playlists')?.addEventListener('click', () => {
    store.navigate('playlists', { selectedPlaylistId: null });
  });

  document.getElementById('add-more-from-explore')?.addEventListener('click', () => {
    store.navigate('explore');
  });

  document.querySelectorAll('.remove-pl-track').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.removeTrackFromPlaylist(store.state.selectedPlaylistId, btn.dataset.trackId);
    });
  });

  document.querySelectorAll('.pl-upgrade-btn').forEach((btn) => {
    btn.addEventListener('click', () => openAccountModal('billing'));
  });

  document.querySelectorAll('.prebuilt-open-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!store.getLimits().prebuiltPlaylists && !store.isCurator()) {
        openAccountModal('billing');
        return;
      }
      openPrebuiltPlaylistModal(btn.dataset.prebuiltId);
    });
  });
}
