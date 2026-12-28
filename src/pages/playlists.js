import { openAccountModal, openPrebuiltPlaylistModal } from '../components/modals.js';
import { escapeHtml, renderTrackRow } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { renderRequestSongInlinePrompt } from '../utils/songRequest.js';
import { getPlaylistTracksEntitlement } from '../utils/planEntitlements.js';
import { matchesTrackSearch, parseSearchQuery } from '../utils/searchMatcher.js';
import {
  renderHandcraftedTileHtml,
  renderTileSkeletonGridHtml,
  renderTrackListSkeletonHtml
} from './home.js';

let playlistSearchQuery = '';
let renamingPlaylist = false;

function matchesSearch(itemTitle = '', itemSub = '', trackIds = [], tracks = [], q = '') {
  if (!q) return true;
  if (itemTitle.toLowerCase().includes(q) || itemSub.toLowerCase().includes(q)) return true;
  const parsedQ = parseSearchQuery(q);
  return trackIds.some((tid) => {
    const t = tracks.find((tr) => tr.id === tid);
    if (!t) return false;
    return matchesTrackSearch(t, parsedQ, { titleArtistOnly: false });
  });
}

function matchesFocus(itemStyle, userFocus) {
  if (userFocus === 'both') return true;
  const style = itemStyle || 'both';
  if (style === 'both') return true;
  return style === (userFocus === 'south_asian' ? 'south_asian' : 'western');
}

function focusBadgeLabel(style) {
  if (style === 'south_asian') return 'Indian';
  if (style === 'western') return 'Western';
  return 'Both';
}

let requestedHydrationKey = '';
export function renderPlaylistsPage() {
  const { playlistTab, playlists, prebuiltPlaylists, selectedPlaylistId, tracks, bundleLoaded, prebuiltLoaded } = store.state;
  const limits = store.getLimits();
  const isCurator = store.isCurator();
  const isManager = store.state.user.role === 'studio_admin' || isCurator;
  const activeTab = ['all', 'personal', 'shared', 'prebuilt'].includes(playlistTab) ? playlistTab : 'all';
  const focus = store.getDiscoveryFocus();
  const focusLabel = focus === 'south_asian' ? 'Indian' : focus === 'western' ? 'Western' : 'All';
  const isPlaylistsLoading = activeTab === 'prebuilt' ? !prebuiltLoaded && !bundleLoaded : !bundleLoaded;

  const sortAsc = (arr) =>
    arr.slice().sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

  const plEntitlements = store.getPlaylistEntitlements();
  const personalLockedMap = new Map(plEntitlements.personalWithState.map((x) => [x.playlist.id, x]));
  const sharedLockedMap = new Map(plEntitlements.sharedWithState.map((x) => [x.playlist.id, x]));

  const personal = sortAsc(playlists.filter((p) => p.type === 'personal'));
  const shared = sortAsc(playlists.filter((p) => p.type === 'shared'));
  const prebuilt = sortAsc(prebuiltPlaylists.filter((p) => matchesFocus(plStyle(p), focus)));
  function plStyle(p) {
    return p.catalogStyle || 'both';
  }
  const activePlaylist = playlists.find((p) => p.id === selectedPlaylistId);
  const activePlLockState = activePlaylist
    ? activePlaylist.type === 'shared'
      ? sharedLockedMap.get(activePlaylist.id)
      : personalLockedMap.get(activePlaylist.id)
    : null;

  if (activePlaylist && activePlLockState?.locked) {
    return `
      <div>
        <button class="see-all-link" id="back-to-playlists" style="margin-bottom:12px;">← Back to Playlists</button>
        <div class="card-surface" style="text-align:center;padding:38px 20px;">
          <div style="font-size:17px;font-weight:700;margin-bottom:6px;">${icons.lock} ${escapeHtml(activePlaylist.name)}</div>
          <p style="font-size:13.5px;color:var(--ink-soft);max-width:460px;margin:0 auto 18px;">
            ${escapeHtml(activePlLockState.lockReason || 'Your playlist and songs are safely preserved. Upgrade to unlock.')}
          </p>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn-pill-dark pl-upgrade-btn">Upgrade Plan</button>
            ${
              store.canManageSharedPlaylist(activePlaylist) && activePlaylist.type === 'personal'
                ? `<button type="button" class="btn-pill-outline btn-sm" id="delete-active-pl-btn" style="color:var(--danger);">Delete Playlist</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
  }

  if (activePlaylist) {
    const items = Array.isArray(activePlaylist.trackItems)
      ? activePlaylist.trackItems
      : activePlaylist.trackIds.map((id) => ({
          id: '',
          trackId: id,
          addedBy: activePlaylist.ownerId || null,
          addedByName: activePlaylist.owner || 'Studio'
        }));
    const missingIds = items.map((it) => it.trackId).filter((id) => id && !tracks.some((t) => t.id === id));
    if (missingIds.length && !isCurator && store.userId) {
      const hydKey = `${activePlaylist.id}:${missingIds.slice().sort().join(',')}`;
      if (requestedHydrationKey !== hydKey) {
        requestedHydrationKey = hydKey;
        store.ensureTracksByIds(missingIds).catch(() => {});
      }
    }
    const resolvedItems = items
      .map((item, idx) => ({ item, idx, track: tracks.find((t) => t.id === item.trackId) }))
      .filter((x) => Boolean(x.track));
    const tracksEnt = getPlaylistTracksEntitlement(resolvedItems, {
      plan: store.getEffectivePlanId(),
      playlistType: activePlaylist.type,
      maxTracksPerPlaylist: limits.maxTracksPerPlaylist,
      isCurator
    });
    const canManage = store.canManageSharedPlaylist(activePlaylist);

    const renderPlItem = ({ item, idx, track }, { locked = false } = {}) => `
      <div class="${locked ? 'playlist-track-locked-row' : ''}">
        ${
          locked
            ? `<div class="playlist-track-blur-inner" aria-hidden="true">${renderTrackRow(track)}</div>`
            : renderTrackRow(track)
        }
        ${
          activePlaylist.type === 'shared' || store.canRemovePlaylistItem(activePlaylist, item)
            ? `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin:4px 12px 0;position:relative;z-index:2;">
            ${
              activePlaylist.type === 'shared'
                ? `<span style="font-size:11px;color:var(--ink-muted);">Added by ${escapeHtml(item.addedByName || (item.addedBy ? 'Studio Member' : 'Former Member'))}</span>`
                : '<span></span>'
            }
            ${
              store.canRemovePlaylistItem(activePlaylist, item)
                ? `<button class="see-all-link remove-pl-track" data-track-id="${track.id}" data-idx="${idx}" style="font-size:11.5px;color:var(--danger);">Remove</button>`
                : ''
            }
          </div>`
            : ''
        }
      </div>
    `;

    return `
      <div>
        <button class="see-all-link" id="back-to-playlists" style="margin-bottom:12px;">← Back to Playlists</button>
        <div class="card-surface" style="margin-bottom:18px;display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;">
          <div style="flex:1;min-width:220px;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-soft);">${escapeHtml(activePlaylist.type === 'shared' ? 'Team' : activePlaylist.type)} Playlist</div>
            ${
              renamingPlaylist && canManage
                ? `
              <form id="rename-playlist-form" style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap;">
                <input class="field-input" id="rename-pl-input" value="${escapeHtml(activePlaylist.name)}" style="max-width:280px;" required />
                <button type="submit" class="btn-pill-dark btn-sm">Save</button>
                <button type="button" class="btn-pill-outline btn-sm" id="cancel-rename-pl">Cancel</button>
              </form>`
                : `<h2 style="margin:6px 0 4px;font-size:21px;font-weight:700;">${escapeHtml(activePlaylist.name)}</h2>`
            }
            <div style="font-size:13px;color:var(--ink-soft);">
              ${escapeHtml(activePlaylist.owner || 'Studio')} · ${resolvedItems.length}${activePlaylist.type === 'personal' && limits.maxTracksPerPlaylist !== Infinity && !isCurator ? ` / ${limits.maxTracksPerPlaylist}` : ''} track(s)
              ${activePlaylist.collaborators?.filter(Boolean).length ? ` · ${escapeHtml(activePlaylist.collaborators.filter(Boolean).join(', '))}` : ''}
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn-pill-outline btn-sm" id="add-more-from-explore">+ Explore Songs</button>
            ${
              canManage && !renamingPlaylist
                ? `
              <button type="button" class="btn-pill-outline btn-sm" id="start-rename-pl-btn">Rename</button>
              <button type="button" class="btn-pill-outline btn-sm" id="delete-active-pl-btn" style="color:var(--danger);">Delete</button>`
                : ''
            }
          </div>
        </div>

        <div class="track-list">
          ${
            missingIds.length > 0 && !resolvedItems.length
              ? renderTrackListSkeletonHtml(Math.min(6, Math.max(3, items.length)))
              : resolvedItems.length
              ? `<div class="track-list-header" aria-hidden="true">
                   <div class="track-list-header-left">
                     <span class="tlh-play">#</span>
                     <span class="tlh-title">Title · Details</span>
                   </div>
                   <div class="track-list-header-right">
                     <span class="tlh-time">Time</span>
                     <span class="tlh-actions">Actions</span>
                   </div>
                 </div>` +
                tracksEnt.playableItems.map((entry) => renderPlItem(entry, { locked: false })).join('') +
                (tracksEnt.lockedCount > 0
                  ? `<div class="playlist-locked-tracks-wrap">
                       <div class="playlist-locked-overlay-banner">
                         <div>
                           <strong>${icons.lock} Upgrade to Pro to unlock ${tracksEnt.lockedCount} more track${tracksEnt.lockedCount === 1 ? '' : 's'}</strong>
                           <div style="font-size:12px;color:var(--ink-soft);margin-top:2px;">Your songs are safely preserved. Remove tracks to drop under ${tracksEnt.cap} or upgrade to play all ${resolvedItems.length}.</div>
                         </div>
                         <button type="button" class="btn-pill-dark btn-sm pl-upgrade-btn">Upgrade to Pro</button>
                       </div>
                       ${tracksEnt.lockedItems.map((entry) => renderPlItem(entry, { locked: true })).join('')}
                     </div>`
                  : '')
              : `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">This playlist is empty. Open Explore and click "+" on any track.</div>`
          }
          ${renderRequestSongInlinePrompt({ count: resolvedItems.length })}
        </div>
      </div>
    `;
  }

  const q = playlistSearchQuery.trim().toLowerCase();
  const showOriginBadge = activeTab === 'all';
  const canSeeShared = limits.sharedPlaylists || isCurator;
  const canSeePrebuilt = limits.prebuiltPlaylists || isCurator;

  const allEntries = [
    ...personal.map((pl) => {
      const lockInfo = personalLockedMap.get(pl.id);
      return {
        kind: 'personal',
        badge: 'Personal',
        locked: Boolean(lockInfo?.locked),
        lockReason: lockInfo?.lockReason || '',
        id: pl.id,
        title: pl.name,
        sub: `Updated ${pl.updatedAt}`,
        trackIds: pl.trackIds || [],
        createdAt: pl.createdAt || '',
        pl
      };
    }),
    ...shared.map((pl) => {
      const lockInfo = sharedLockedMap.get(pl.id);
      return {
        kind: 'shared',
        badge: 'Team',
        locked: Boolean(lockInfo?.locked),
        lockReason: lockInfo?.lockReason || '',
        id: pl.id,
        title: pl.name,
        sub: pl.collaborators?.length ? `Team: ${pl.collaborators.join(', ')}` : `Team Playlist`,
        trackIds: pl.trackIds || [],
        createdAt: pl.createdAt || '',
        pl
      };
    }),
    ...prebuilt.map((pl) => ({
      kind: 'prebuilt',
      badge: 'Handcrafted',
      locked: !canSeePrebuilt,
      focusLabel: focusBadgeLabel(pl.catalogStyle || 'both'),
      id: pl.id,
      title: pl.title,
      sub: pl.tag || 'Curated by WedHub',
      trackIds: pl.trackIds || [],
      createdAt: pl.createdAt || '',
      pl
    }))
  ].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

  const rowsForTab =
    activeTab === 'all'
      ? allEntries
      : activeTab === 'personal'
      ? allEntries.filter((r) => r.kind === 'personal')
      : activeTab === 'shared'
      ? allEntries.filter((r) => r.kind === 'shared')
      : allEntries.filter((r) => r.kind === 'prebuilt');

  const prebuiltEntries = rowsForTab.filter((r) => r.kind === 'prebuilt');
  const customEntries = rowsForTab.filter((r) => r.kind !== 'prebuilt');
  const filteredCustomRows = customEntries.filter((r) => matchesSearch(r.title, r.sub, r.trackIds, tracks, q));
  const filteredPrebuiltRows = prebuiltEntries.filter((r) => matchesSearch(r.title, r.sub, r.trackIds, tracks, q));
  const filteredRows = [...filteredCustomRows, ...filteredPrebuiltRows];

  const renderCustomRowCard = (row) => {
    const canManageRow = store.canManageSharedPlaylist(row.pl);
    if (row.locked) {
      return `
        <div class="open-list-row playlist-row-locked" style="padding:12px 10px;">
          <div class="playlist-row-locked-content" style="min-width:0;flex:1;">
            <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:14.5px;">${escapeHtml(row.title)}</strong>
              <span class="inline-meta-muted">${showOriginBadge ? `${escapeHtml(row.badge)} · ` : ''}${row.trackIds.length} tracks · ${escapeHtml(row.sub)}</span>
            </div>
          </div>
          <div class="playlist-row-locked-actions">
            <span class="plan-status-badge is-muted">${icons.lock} ${row.kind === 'shared' ? 'Preserved · Studio Pro' : 'Locked'}</span>
            <button type="button" class="btn-pill-outline btn-sm pl-upgrade-btn">Upgrade</button>
            ${
              canManageRow && row.kind === 'personal'
                ? `<button type="button" class="btn-ghost-action btn-ghost-danger delete-row-pl-btn" data-pl-id="${row.id}">Delete</button>`
                : ''
            }
          </div>
        </div>
      `;
    }
    return `
      <div class="open-list-row" style="padding:12px 8px;">
        <div style="min-width:0;flex:1;">
          <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
            <strong style="font-size:14.5px;">${escapeHtml(row.title)}</strong>
            <span class="inline-meta-muted">${showOriginBadge ? `${escapeHtml(row.badge)} · ` : ''}${row.trackIds.length} tracks · ${escapeHtml(row.sub)}</span>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
          ${
            canManageRow
              ? `<button type="button" class="btn-ghost-action btn-ghost-danger delete-row-pl-btn" data-pl-id="${row.id}">Delete</button>`
              : ''
          }
          <button type="button" class="btn-pill-outline btn-sm open-pl-btn" data-pl-id="${row.id}">Open →</button>
        </div>
      </div>
    `;
  };

  return `
    <div>
      <div class="section-header" style="margin-bottom:14px;flex-wrap:wrap;gap:12px;">
        <div class="segmented-tabs">
          <button class="segmented-tab ${activeTab === 'all' ? 'is-active' : ''}" data-pl-tab="all">All (${allEntries.length})</button>
          <button class="segmented-tab ${activeTab === 'personal' ? 'is-active' : ''}" data-pl-tab="personal">Personal (${personal.length})</button>
          <button class="segmented-tab ${activeTab === 'shared' ? 'is-active' : ''}" data-pl-tab="shared">Team (${shared.length})</button>
          <button class="segmented-tab ${activeTab === 'prebuilt' ? 'is-active' : ''}" data-pl-tab="prebuilt">Handcrafted (${prebuilt.length})</button>
        </div>

        <div class="search-pill-wrap" style="max-width:260px;margin:0;">
          ${icons.search}
          <input
            class="search-pill-input"
            id="playlist-search-input"
            type="text"
            placeholder="Search playlists or tracks..."
            value="${escapeHtml(playlistSearchQuery)}"
          />
          ${playlistSearchQuery ? `<button type="button" class="search-clear-btn" id="clear-pl-search">✕</button>` : ''}
        </div>
      </div>

      ${
        activeTab === 'personal' || (activeTab === 'shared' && isManager && canSeeShared)
          ? `
        <form id="create-playlist-form" class="card-surface" style="display:flex;gap:8px;align-items:center;padding:12px 14px;margin-bottom:14px;flex-wrap:wrap;">
          <input class="field-input" id="new-pl-name" placeholder="New ${activeTab === 'shared' ? 'Team' : 'personal'} playlist name..." style="flex:1;min-width:200px;" required />
          <button type="submit" class="btn-pill-dark btn-sm">+ Create ${activeTab === 'shared' ? 'Team' : 'Personal'} Playlist</button>
        </form>`
          : activeTab === 'prebuilt' && store.isWedHubAdmin()
          ? `
        <form id="create-prebuilt-inline-form" class="card-surface" style="display:flex;gap:8px;align-items:center;padding:12px 14px;margin-bottom:14px;flex-wrap:wrap;">
          <input class="field-input" id="new-pre-name" placeholder="New handcrafted playlist..." style="flex:1;min-width:180px;" required />
          <input class="field-input" id="new-pre-tag" placeholder="Tag (e.g. HALDI)" style="width:140px;" required />
          <select class="field-select" id="new-pre-style" style="width:auto;">
            <option value="both">Both</option>
            <option value="western">Western</option>
            <option value="south_asian">Indian</option>
          </select>
          <button type="submit" class="btn-pill-dark btn-sm">+ Create Handcrafted</button>
        </form>`
          : ''
      }

      ${
        isPlaylistsLoading
          ? activeTab === 'prebuilt'
            ? renderTileSkeletonGridHtml(6)
            : renderTrackListSkeletonHtml(5)
          : `
      ${
        activeTab === 'shared' && !canSeeShared && shared.length > 0
          ? `
        <div class="alert-banner alert-banner--info" style="margin-bottom:14px;">
          <div><strong>${icons.lock} Team Playlists Preserved:</strong> Your ${shared.length} existing Team playlist${shared.length === 1 ? ' is' : 's are'} safely saved. Upgrade to <strong>Studio Pro</strong> to unlock editing and playback.</div>
          <button class="btn-pill-dark btn-sm pl-upgrade-btn">Upgrade to Studio Pro</button>
        </div>`
          : ''
      }

      ${
        activeTab === 'personal' && limits.maxPlaylists !== Infinity
          ? `
        <div class="alert-banner alert-banner--info" style="margin-bottom:14px;">
          <div><strong>Solo (Basic):</strong> ${personal.length} of ${limits.maxPlaylists} personal playlists used (max ${limits.maxTracksPerPlaylist || 10} tracks each).</div>
          <button class="btn-pill-dark btn-sm pl-upgrade-btn">Upgrade</button>
        </div>`
          : ''
      }

      ${
        activeTab === 'prebuilt' && !canSeePrebuilt
          ? `
        <div class="alert-banner alert-banner--info" style="margin-bottom:14px;">
          <div><strong>${icons.lock} Handcrafted Playlists:</strong> Upgrade to Solo (Pro) or Studio Pro to unlock curated playlists.</div>
          <button class="btn-pill-dark btn-sm pl-upgrade-btn">Upgrade Plan</button>
        </div>`
          : ''
      }

      ${
        activeTab === 'shared' && !canSeeShared && shared.length === 0
          ? `
        <div class="card-surface" style="text-align:center;padding:34px;">
          <div style="font-size:17px;font-weight:700;margin-bottom:6px;">${icons.lock} Team Playlists</div>
          <p style="font-size:13.5px;color:var(--ink-soft);max-width:460px;margin:0 auto 18px;">
            Team playlists let your studio team collaborate together. Switch to a Studio Pro plan to unlock.
          </p>
          <button class="btn-pill-dark pl-upgrade-btn">View Studio Pro Plan</button>
        </div>`
          : filteredRows.length === 0
          ? `<div class="card-surface" style="font-size:13.5px;color:var(--ink-soft);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
              <span>${playlistSearchQuery ? `No playlists match "${escapeHtml(playlistSearchQuery)}".` : 'No playlists here yet.'}</span>
              ${
                (activeTab === 'prebuilt' || activeTab === 'all') && focus !== 'both'
                  ? `<button type="button" class="btn-pill-dark btn-sm" id="pl-search-all-fallback">No matches in ${escapeHtml(focusLabel)} — Search in All?</button>`
                  : ''
              }
            </div>`
          : activeTab === 'prebuilt'
          ? `
        <div class="tile-grid-compact">
          ${filteredPrebuiltRows
            .map((row) => renderHandcraftedTileHtml(row.pl, { locked: row.locked }))
            .join('')}
        </div>`
          : `
        <div style="display:flex;flex-direction:column;gap:18px;">
          ${
            filteredCustomRows.length > 0
              ? `<div style="display:flex;flex-direction:column;gap:8px;">
                  ${filteredCustomRows.map(renderCustomRowCard).join('')}
                </div>`
              : ''
          }
          ${
            filteredPrebuiltRows.length > 0
              ? `<div>
                  ${
                    filteredCustomRows.length > 0
                      ? `<div class="section-header" style="margin-bottom:10px;"><h3 class="section-title" style="font-size:14px;">Handcrafted Playlists</h3></div>`
                      : ''
                  }
                  <div class="tile-grid-compact">
                    ${filteredPrebuiltRows
                      .map((row) => renderHandcraftedTileHtml(row.pl, { locked: row.locked }))
                      .join('')}
                  </div>
                </div>`
              : ''
          }
        </div>`
      }`
      }
    </div>
  `;
}

export function bindPlaylistsEvents() {
  document.getElementById('pl-search-all-fallback')?.addEventListener('click', () => {
    store.setDiscoveryFocus('both');
  });

  document.querySelectorAll('[data-pl-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      renamingPlaylist = false;
      store.navigate('playlists', { playlistTab: btn.dataset.plTab, selectedPlaylistId: null });
    });
  });

  const plSearch = document.getElementById('playlist-search-input');
  plSearch?.addEventListener('input', (e) => {
    const val = e.target.value;
    playlistSearchQuery = val;
    store.notify();
    requestAnimationFrame(() => {
      const next = document.getElementById('playlist-search-input');
      if (next) {
        next.focus();
        next.setSelectionRange(val.length, val.length);
      }
    });
  });

  document.getElementById('clear-pl-search')?.addEventListener('click', () => {
    playlistSearchQuery = '';
    store.notify();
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
      catalogStyle: document.getElementById('new-pre-style')?.value || 'both',
      trackIds: []
    });
  });

  document.querySelectorAll('.open-pl-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      renamingPlaylist = false;
      store.navigate('playlists', { selectedPlaylistId: btn.dataset.plId });
    });
  });

  document.getElementById('back-to-playlists')?.addEventListener('click', () => {
    renamingPlaylist = false;
    store.navigate('playlists', { selectedPlaylistId: null });
  });

  document.getElementById('start-rename-pl-btn')?.addEventListener('click', () => {
    renamingPlaylist = true;
    store.notify();
  });

  document.getElementById('cancel-rename-pl')?.addEventListener('click', () => {
    renamingPlaylist = false;
    store.notify();
  });

  document.getElementById('rename-playlist-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const nextName = document.getElementById('rename-pl-input')?.value || '';
    const res = store.renamePlaylist(store.state.selectedPlaylistId, nextName);
    if (res?.ok) renamingPlaylist = false;
  });

  document.getElementById('delete-active-pl-btn')?.addEventListener('click', () => {
    store.deletePlaylist(store.state.selectedPlaylistId);
  });

  document.querySelectorAll('.delete-row-pl-btn').forEach((btn) => {
    btn.addEventListener('click', () => store.deletePlaylist(btn.dataset.plId));
  });

  document.getElementById('add-more-from-explore')?.addEventListener('click', () => {
    store.navigate('explore');
  });

  document.querySelectorAll('.remove-pl-track').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.removeTrackFromPlaylist(
        store.state.selectedPlaylistId,
        btn.dataset.trackId,
        Number(btn.dataset.idx ?? -1)
      );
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
