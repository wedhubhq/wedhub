import {
  openAccountModal,
  openCreateCoupleLinkModal,
  openDeleteCouplePortalModal,
  openEditCouplePortalModal,
  openUseTrackModal,
  openWishlistNoteModal
} from '../components/modals.js';
import {
  bindNowPlayingEvents,
  cleanupNowPlayingEmbeds,
  renderNowPlayingPanelHtml
} from '../components/nowPlayingPanel.js';
import { escapeHtml, formatTrackMetadataPill } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { brandLogo, icons } from '../utils/icons.js';
import { fetchTrackMetadata, getEmbedHtml } from '../utils/metadataFetcher.js';
import {
  buildExploreFilterOptions,
  filterExploreTracks,
  getExploreSessionSeed,
  renderExploreFilterGridHtml,
  seededRank
} from './explore.js';

let couplePendingMeta = null;
let playingInlineId = null;

// Editor Portal filters & view mode
let filterClient = '';
let filterYear = '';
let filterMonth = '';
let groupByClient = true;

// Couple View Explore state & pagination (matching main Explore layout)
let coupleCatalogVisible = 20;
let coupleSearchText = '';
let coupleFiltersOpen = false;
let coupleFilters = {
  event: '',
  feel: '',
  language: '',
  source: '',
  era: '',
  genre: '',
  culture: '',
  videoType: '',
  pace: '',
  vocalType: '',
  lengthBucket: '',
  likedOnly: false
};

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function resetCoupleInlinePlayer() {
  playingInlineId = null;
  coupleCatalogVisible = 20;
}

function emptyCoupleFilters() {
  return {
    event: '',
    feel: '',
    language: '',
    source: '',
    era: '',
    genre: '',
    culture: '',
    videoType: '',
    pace: '',
    vocalType: '',
    lengthBucket: '',
    likedOnly: false
  };
}

function countCoupleActiveFilters() {
  return Object.values(coupleFilters).filter(Boolean).length;
}

function matchesStyle(itemStyle, targetStyle) {
  const style = itemStyle || 'both';
  if (style === 'both' || targetStyle === 'both') return true;
  return style === targetStyle;
}

function renderCoupleTrackRow(track, portal) {
  const isNowPlaying = store.state.nowPlayingTrackId === track.id;
  const isActivelyPlaying = isNowPlaying && !store.state.nowPlayingPaused;
  const inWish = (portal.wishlistTrackIds || []).includes(track.id);
  const artistName = String(track.artist ?? '').trim();
  const metaPill = formatTrackMetadataPill(track);

  return `
    <div class="track-row ${isNowPlaying ? 'is-playing' : ''}" data-track-id="${track.id}">
      <div class="track-row-left">
        <button type="button" class="play-circle-btn" data-cv-play="${track.id}" title="${isActivelyPlaying ? 'Pause' : 'Play in Now Playing'}">
          ${isActivelyPlaying ? icons.pause : icons.play}
        </button>
        <div class="track-main-info">
          <div class="track-title-line">
            <span class="track-title">${escapeHtml(track.title)}</span>
          </div>
          ${
            artistName || metaPill
              ? `<div class="track-artist">
                  ${artistName ? `<span class="track-artist-name">${escapeHtml(artistName)}</span>` : ''}${artistName && metaPill ? '<span class="track-artist-sep" aria-hidden="true">·</span>' : ''}${metaPill ? `<span class="track-event-pill" title="${escapeHtml(metaPill)}">${escapeHtml(metaPill)}</span>` : ''}
                </div>`
              : ''
          }
        </div>
      </div>
      <div class="track-row-right">
        <span class="track-duration">${escapeHtml(track.duration)}</span>
        <button type="button" class="${inWish ? 'btn-pill-outline btn-sm couple-wish-remove' : 'btn-pill-dark btn-sm couple-wish-add-modal'}" data-track-id="${track.id}">
          ${inWish ? 'In Wishlist ✓' : '+ Add to Wishlist'}
        </button>
        <button type="button" class="icon-action-btn" data-cv-open="${track.id}" title="Open player">
          ${icons.external}
        </button>
      </div>
    </div>
  `;
}

function renderPortalCardHtml(portal, tracks) {
  const proposed = (portal.proposedTracks || [])
    .map((item) => ({ ...item, track: tracks.find((t) => t.id === item.trackId) }))
    .filter((item) => item.track);
  const noteByTrackId = new Map();
  (portal.proposedTracks || []).forEach((p) => {
    if (p.trackId && p.note) noteByTrackId.set(p.trackId, p.note);
  });
  const approvedIds = new Set(proposed.filter((p) => p.status === 'approved').map((p) => p.trackId));
  const rejected = proposed.filter((p) => p.status === 'rejected');
  const pending = proposed.filter((p) => p.status === 'pending');
  const wishlistTracks = portal.wishlistTrackIds.map((id) => tracks.find((t) => t.id === id)).filter(Boolean);
  const monthLabel = portal.weddingMonth ? MONTH_LABELS[Number(portal.weddingMonth) - 1] || '' : '';
  const dateLabel = [monthLabel, portal.weddingYear].filter(Boolean).join(' ');
  const styleLabel =
    portal.catalogStyle === 'south_asian'
      ? 'South Asian'
      : portal.catalogStyle === 'both'
      ? 'Western & South Asian'
      : 'Western';
  const hasVisiblePin = Boolean(portal.pin && portal.pin !== '****');
  const canManage = store.canManageCouplePortal();

  return `
    <div class="card-surface" data-portal-card="${portal.id}">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
            <span class="mini-tag">${hasVisiblePin ? `PIN: ${escapeHtml(portal.pin)}` : 'PIN Protected'}</span>
            <span class="mini-tag">${escapeHtml(styleLabel)}</span>
            ${dateLabel ? `<span style="font-size:11.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">${escapeHtml(dateLabel)}</span>` : ''}
            <span style="font-size:11.5px;color:var(--ink-muted);">${escapeHtml(portal.clientName)}</span>
          </div>
          <h3 style="margin:0;font-size:17px;font-weight:700;">${escapeHtml(portal.coupleNames)}</h3>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="btn-pill-dark btn-sm copy-portal-link-btn" data-slug="${portal.slug}" data-pin="${portal.pin}">${icons.copy} Copy Link</button>
          ${
            hasVisiblePin
              ? `<button type="button" class="btn-pill-outline btn-sm copy-portal-pin-btn" data-pin="${portal.pin}">PIN: ${escapeHtml(portal.pin)}</button>`
              : ''
          }
          ${
            canManage
              ? `<button type="button" class="btn-pill-outline btn-sm edit-portal-btn" data-portal-id="${portal.id}">Edit</button>
                 <button type="button" class="btn-pill-outline btn-sm delete-portal-btn" data-portal-id="${portal.id}" style="color:var(--danger);">Delete</button>`
              : ''
          }
        </div>
      </div>

      <div class="cp-columns-grid">
        <div style="background:rgba(255,255,255,0.6);border-radius:9px;padding:12px;border:1px solid var(--line-soft);">
          <div style="font-weight:700;font-size:12.5px;margin-bottom:8px;">Pending (${pending.length}) · Declined (${rejected.length})</div>
          ${
            pending.length === 0 && rejected.length === 0
              ? `<div style="font-size:12px;color:var(--ink-muted);">No pending or declined proposals.</div>`
              : `<div style="display:flex;flex-direction:column;gap:7px;">
                  ${pending
                    .map(
                      (p) => `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:12px;padding:6px 8px;border-radius:7px;background:rgba(255,255,255,0.8);">
                      <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.track.title)}</span>
                      <div style="display:flex;gap:4px;align-items:center;">
                        <span class="mini-tag">Pending</span>
                        <button type="button" class="icon-action-btn editor-rem-proposal" data-portal-id="${portal.id}" data-track-id="${p.trackId}" title="Withdraw proposal" style="width:24px;height:24px;">✕</button>
                      </div>
                    </div>
                  `
                    )
                    .join('')}
                  ${rejected
                    .map(
                      (p) => `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:12px;padding:6px 8px;border-radius:7px;background:rgba(239,68,68,0.08);">
                      <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.track.title)}</span>
                      <span class="mini-tag" style="color:var(--danger);">Declined</span>
                    </div>
                  `
                    )
                    .join('')}
                </div>`
          }
        </div>

        <div style="background:rgba(255,255,255,0.6);border-radius:9px;padding:12px;border:1px solid var(--line-soft);">
          <div style="font-weight:700;font-size:12.5px;margin-bottom:8px;">Approved &amp; Wishlisted (${wishlistTracks.length})</div>
          ${
            wishlistTracks.length === 0
              ? `<div style="font-size:12px;color:var(--ink-muted);">Nothing approved or wishlisted yet.</div>`
              : `<div style="display:flex;flex-direction:column;gap:7px;">
                  ${wishlistTracks
                    .map((t) => {
                      const wishNote = noteByTrackId.get(t.id) || '';
                      return `
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:12px;padding:6px 8px;border-radius:7px;background:rgba(255,255,255,0.85);">
                          <div style="min-width:0;">
                            <div style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(t.title)}</div>
                            <div style="font-size:11px;color:var(--ink-soft);">${approvedIds.has(t.id) ? 'Approved by couple' : 'Wishlisted by couple'}${wishNote ? ` · "${escapeHtml(wishNote)}"` : ''}</div>
                          </div>
                          <div style="display:flex;gap:4px;flex-shrink:0;">
                            <button type="button" class="btn-pill-outline btn-sm editor-cp-play" data-track-id="${t.id}" style="padding:4px 8px;">${icons.play}</button>
                            <button type="button" class="btn-pill-dark btn-sm editor-cp-use" data-track-id="${t.id}" data-client-id="${portal.clientId}" data-couple-id="${portal.coupleId}" style="padding:4px 10px;">USE</button>
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
          }
        </div>

        <div style="background:rgba(255,255,255,0.6);border-radius:9px;padding:12px;border:1px solid var(--line-soft);">
          <div style="font-weight:700;font-size:12.5px;margin-bottom:8px;">Added by Couple (${portal.customLinks.length})</div>
          ${
            portal.customLinks.length === 0
              ? `<div style="font-size:12px;color:var(--ink-muted);">No links shared by couple yet.</div>`
              : `<div style="display:flex;flex-direction:column;gap:8px;">
                  ${portal.customLinks
                    .map((cl) => {
                      const m = cl.meta;
                      const metaSummary = m ? [m.artist, m.duration, m.genre, m.year].filter(Boolean).join(' · ') : '';
                      const isOpen = playingInlineId === cl.id;
                      return `
                        <div style="padding:8px 10px;border-radius:8px;background:rgba(255,255,255,0.85);font-size:12px;">
                          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                            <strong style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(cl.title)}</strong>
                            <span class="mini-tag">${escapeHtml(cl.event)}</span>
                          </div>
                          ${metaSummary ? `<div style="font-size:11px;color:var(--ink-soft);margin-top:2px;">${escapeHtml(metaSummary)}</div>` : ''}
                          ${cl.note ? `<div style="font-size:11px;color:var(--ink-soft);margin-top:2px;">"${escapeHtml(cl.note)}"</div>` : ''}
                          <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">
                            <button type="button" class="btn-pill-outline btn-sm toggle-inline-embed" data-embed-id="${cl.id}" style="padding:4px 9px;">${isOpen ? 'Hide Player' : 'Play'}</button>
                            <button type="button" class="btn-pill-dark btn-sm editor-use-custom" data-portal-id="${portal.id}" data-link-id="${cl.id}" style="padding:4px 10px;">USE</button>
                          </div>
                          ${
                            isOpen
                              ? `<div class="np-embed-box" style="margin-top:8px;">${getEmbedHtml(cl.url, cl.title, { autoplay: false }) || `<a href="${escapeHtml(cl.url)}" target="_blank" rel="noopener noreferrer" style="display:block;padding:10px;color:#fff;">Open Link ↗</a>`}</div>`
                              : ''
                          }
                        </div>
                      `;
                    })
                    .join('')}
                </div>`
          }
        </div>
      </div>
    </div>
  `;
}

export function renderCouplePortalManagerPage() {
  const { couplePortals, tracks, coupleSearchQuery, clients } = store.state;
  const limits = store.getLimits();
  const isCurator = store.isCurator();
  const canTrackClients = limits.clientTracking || isCurator;
  const canUseCouplePortals = limits.couplePortal || isCurator;
  const clientLimitLabel = limits.maxClients === Infinity ? '∞' : limits.maxClients;

  const clientTrackingCardHtml = !canTrackClients
    ? `
      <div class="alert-banner alert-banner--warn" style="margin-bottom:18px;">
        <div>
          <strong>${icons.lock} Client Song Tracking &amp; Couple Portals:</strong> Upgrade to <strong>Individual (Pro)</strong> to track clients &amp; avoid repeats, or <strong>Studio</strong> to also share PIN-protected Couple Portals.
        </div>
        <button class="btn-pill-dark btn-sm portal-upgrade-btn">Upgrade</button>
      </div>`
    : `
      <details ${!canUseCouplePortals ? 'open' : ''} class="card-surface" style="padding:14px 16px;margin-bottom:16px;">
        <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:15px;list-style:none;">
          <span>Client Song Tracking (${clients.length}/${clientLimitLabel} Clients)</span>
          <span class="mini-tag">${limits.maxCouplesPerClient === Infinity ? 'Unlimited Couples' : `Up to ${limits.maxCouplesPerClient}/client (${limits.maxTotalCouples || 6} total)`}</span>
        </summary>
        <div style="margin-top:14px;">
          <form id="cp-add-client-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
            <input class="field-input" id="cp-new-client-name" placeholder="Client / Planner Name" style="flex:1;min-width:180px;" required />
            <input class="field-input" id="cp-new-client-contact" placeholder="Contact email (optional)" style="flex:1;min-width:160px;" />
            <button type="submit" class="btn-pill-dark btn-sm">+ Add Client</button>
          </form>
          ${
            clients.length === 0
              ? `<div style="font-size:13px;color:var(--ink-soft);">No clients added yet. Add a client above so you can track song usage and prevent repeats.</div>`
              : `<div style="display:flex;flex-direction:column;gap:10px;">
                  ${clients
                    .map(
                      (c) => `
                    <div style="padding:10px 12px;border-radius:10px;background:rgba(255,255,255,0.65);border:1px solid var(--border);">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                        <strong style="font-size:13.5px;">${escapeHtml(c.name)}</strong>
                        <span class="mini-tag">${(c.couples || []).length} couple(s)</span>
                      </div>
                      ${
                        (c.couples || []).length
                          ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
                              ${c.couples
                                .map(
                                  (cp) => `<span class="mini-tag">${escapeHtml(cp.names)}${cp.weddingYear ? ` · ${escapeHtml(cp.weddingMonth || '')} ${escapeHtml(cp.weddingYear)}` : ''}</span>`
                                )
                                .join('')}
                            </div>`
                          : ''
                      }
                      <form class="cp-add-couple-form" data-client-id="${c.id}" style="display:flex;gap:6px;flex-wrap:wrap;">
                        <input class="field-input cp-new-couple-name" placeholder="Couple names (e.g. Maya &amp; Rohan)" style="flex:1;min-width:160px;padding:6px 10px;font-size:12px;" required />
                        <button type="submit" class="btn-pill-outline btn-sm">+ Add Couple</button>
                      </form>
                    </div>
                  `
                    )
                    .join('')}
                </div>`
          }
        </div>
      </details>`;

  const clientNames = Array.from(new Set(couplePortals.map((p) => p.clientName).filter(Boolean))).sort();
  const yearsList = Array.from(new Set(couplePortals.map((p) => String(p.weddingYear || '')).filter(Boolean))).sort();

  const q = coupleSearchQuery.trim().toLowerCase();
  const filteredPortals = couplePortals
    .filter((p) => {
      if (filterClient && p.clientName !== filterClient) return false;
      if (filterYear && String(p.weddingYear || '') !== filterYear) return false;
      if (filterMonth && String(p.weddingMonth || '') !== filterMonth) return false;
      if (q) {
        return (
          p.coupleNames.toLowerCase().includes(q) ||
          p.clientName.toLowerCase().includes(q) ||
          String(p.pin || '').toLowerCase().includes(q)
        );
      }
      return true;
    })
    .slice()
    .sort((a, b) => (Number(a.weddingYear || 2026) - Number(b.weddingYear || 2026)) || (Number(a.weddingMonth || 12) - Number(b.weddingMonth || 12)));

  let listHtml = '';
  if (filteredPortals.length === 0) {
    listHtml = `
      <div class="card-surface" style="text-align:center;padding:34px;color:var(--ink-soft);">
        ${coupleSearchQuery || filterClient || filterYear || filterMonth ? 'No couple portals match your search or filters.' : 'No couple portals created yet.'}
      </div>
    `;
  } else if (groupByClient) {
    const groups = new Map();
    filteredPortals.forEach((p) => {
      const key = p.clientName || 'Studio';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    });
    listHtml = Array.from(groups.entries())
      .map(
        ([cliName, items]) => `
        <details open class="card-surface" style="padding:14px 16px;margin-bottom:14px;">
          <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:15px;list-style:none;">
            <span>${escapeHtml(cliName)}</span>
            <span class="mini-tag">${items.length} ${items.length === 1 ? 'Couple' : 'Couples'}</span>
          </summary>
          <div style="display:flex;flex-direction:column;gap:14px;margin-top:14px;">
            ${items.map((portal) => renderPortalCardHtml(portal, tracks)).join('')}
          </div>
        </details>
      `
      )
      .join('');
  } else {
    listHtml = `
      <div style="display:flex;flex-direction:column;gap:14px;">
        ${filteredPortals.map((portal) => renderPortalCardHtml(portal, tracks)).join('')}
      </div>
    `;
  }

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;gap:12px;">
        <h2 class="section-title" style="font-size:18px;">Couple Portal &amp; Clients</h2>
        ${
          canUseCouplePortals
            ? `<button type="button" class="btn-pill-dark btn-sm" id="open-create-portal-modal-btn">+ Create Couple Link</button>`
            : ''
        }
      </div>

      ${clientTrackingCardHtml}

      ${
        !canUseCouplePortals
          ? `
        <div class="alert-banner alert-banner--info" style="margin-bottom:18px;">
          <div>
            <strong>${icons.lock} Couple Portal Links:</strong> Couple Portal links &amp; PIN-protected song wishlists are exclusive to <strong>Studio</strong>. Upgrade to Studio to share portals with couples.
          </div>
          <button class="btn-pill-dark btn-sm portal-upgrade-btn">Upgrade to Studio</button>
        </div>`
          : `
      <div class="card-surface" style="padding:12px 14px;margin-bottom:16px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;">
        <div class="search-pill-wrap" style="max-width:290px;margin:0;flex:1;min-width:200px;">
          ${icons.search}
          <input
            class="search-pill-input"
            id="couple-portal-search"
            type="text"
            placeholder="Search couple, client, or PIN..."
            value="${escapeHtml(coupleSearchQuery)}"
          />
          ${coupleSearchQuery ? `<button type="button" class="search-clear-btn" id="clear-cp-search">✕</button>` : ''}
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <select class="field-select" id="cp-flt-client" style="width:auto;padding:7px 10px;font-size:12.5px;">
            <option value="">All Clients</option>
            ${clientNames.map((cn) => `<option value="${escapeHtml(cn)}" ${filterClient === cn ? 'selected' : ''}>${escapeHtml(cn)}</option>`).join('')}
          </select>
          <select class="field-select" id="cp-flt-year" style="width:auto;padding:7px 10px;font-size:12.5px;">
            <option value="">All Years</option>
            ${yearsList.map((yr) => `<option value="${escapeHtml(yr)}" ${filterYear === yr ? 'selected' : ''}>${escapeHtml(yr)}</option>`).join('')}
          </select>
          <select class="field-select" id="cp-flt-month" style="width:auto;padding:7px 10px;font-size:12.5px;">
            <option value="">All Months</option>
            ${MONTH_LABELS.map((lbl, idx) => `<option value="${idx + 1}" ${filterMonth === String(idx + 1) ? 'selected' : ''}>${lbl}</option>`).join('')}
          </select>
          <button type="button" class="btn-pill-outline btn-sm" id="cp-toggle-group-btn">
            ${groupByClient ? 'Grouped: By Client' : 'View: Chronological'}
          </button>
        </div>
      </div>

      ${listHtml}`
      }
    </div>
  `;
}

export function bindCouplePortalManagerEvents() {
  document.querySelectorAll('.portal-upgrade-btn').forEach((btn) => {
    btn.addEventListener('click', () => openAccountModal('billing'));
  });

  document.getElementById('cp-add-client-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('cp-new-client-name')?.value?.trim() || '';
    const contact = document.getElementById('cp-new-client-contact')?.value?.trim() || '';
    if (!name) return;
    store.addClient({ name, contact });
  });

  document.querySelectorAll('.cp-add-couple-form').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = form.querySelector('.cp-new-couple-name');
      const names = input?.value?.trim() || '';
      if (!names) return;
      const res = store.addCoupleToClient(form.dataset.clientId, {
        names,
        weddingMonth: 'Dec',
        weddingYear: '2026'
      });
      if (res?.error) store.toast(res.error);
    });
  });

  document.getElementById('open-create-portal-modal-btn')?.addEventListener('click', () => {
    openCreateCoupleLinkModal();
  });

  const cpSearch = document.getElementById('couple-portal-search');
  cpSearch?.addEventListener('input', (e) => {
    const val = e.target.value;
    store.setCoupleSearchQuery(val);
    requestAnimationFrame(() => {
      const next = document.getElementById('couple-portal-search');
      if (next) {
        next.focus();
        next.setSelectionRange(val.length, val.length);
      }
    });
  });

  document.getElementById('clear-cp-search')?.addEventListener('click', () => {
    store.setCoupleSearchQuery('');
  });

  document.getElementById('cp-flt-client')?.addEventListener('change', (e) => {
    filterClient = e.target.value;
    store.notify();
  });
  document.getElementById('cp-flt-year')?.addEventListener('change', (e) => {
    filterYear = e.target.value;
    store.notify();
  });
  document.getElementById('cp-flt-month')?.addEventListener('change', (e) => {
    filterMonth = e.target.value;
    store.notify();
  });
  document.getElementById('cp-toggle-group-btn')?.addEventListener('click', () => {
    groupByClient = !groupByClient;
    store.notify();
  });

  document.querySelectorAll('.editor-rem-proposal').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.removeProposedTrack(btn.dataset.portalId, btn.dataset.trackId);
    });
  });

  document.querySelectorAll('.editor-cp-play').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.openNowPlaying(btn.dataset.trackId, 'auto');
    });
  });

  document.querySelectorAll('.editor-cp-use').forEach((btn) => {
    btn.addEventListener('click', () => {
      openUseTrackModal(btn.dataset.trackId, {
        clientId: btn.dataset.clientId,
        coupleId: btn.dataset.coupleId
      });
    });
  });

  document.querySelectorAll('.toggle-inline-embed').forEach((btn) => {
    btn.addEventListener('click', () => {
      playingInlineId = playingInlineId === btn.dataset.embedId ? null : btn.dataset.embedId;
      store.notify();
    });
  });

  document.querySelectorAll('.editor-use-custom').forEach((btn) => {
    btn.addEventListener('click', () => {
      const portal = store.state.couplePortals.find((p) => p.id === btn.dataset.portalId);
      const link = portal?.customLinks.find((l) => l.id === btn.dataset.linkId);
      if (portal && link) {
        openUseTrackModal(link, { clientId: portal.clientId, coupleId: portal.coupleId });
      }
    });
  });

  document.querySelectorAll('.copy-portal-link-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const slug = btn.dataset.slug || '';
      const url = slug.includes('/')
        ? `${window.location.origin}/${slug}`
        : `${window.location.origin}/#couple/${slug}`;
      navigator.clipboard?.writeText(url).catch(() => {});
      store.toast('Copied portal link!');
    });
  });

  document.querySelectorAll('.copy-portal-pin-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pin = btn.dataset.pin || '';
      if (pin && pin !== '****') {
        navigator.clipboard?.writeText(pin).catch(() => {});
        store.toast(`Copied PIN: ${pin}`);
      }
    });
  });

  document.querySelectorAll('.edit-portal-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const portal = store.state.couplePortals.find((p) => p.id === btn.dataset.portalId);
      if (portal) openEditCouplePortalModal(portal);
    });
  });

  document.querySelectorAll('.delete-portal-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const portal = store.state.couplePortals.find((p) => p.id === btn.dataset.portalId);
      if (portal) openDeleteCouplePortalModal(portal);
    });
  });
}

// Couple-Facing View (PIN Protected)
export function renderCoupleViewPage() {
  const {
    activeCoupleSlug,
    couplePortals,
    couplePortalLoading,
    unlockedCoupleSlugs,
    tracks,
    isAuthenticated,
    taxonomies,
    nowPlayingTrackId,
    nowPlayingPaused
  } = store.state;

  // Strictly match the requested slug — never fall back to a previous couple portal
  const portal = couplePortals.find((p) => p.slug === activeCoupleSlug);

  if (!portal && couplePortalLoading) {
    return `
      <div style="min-height:100vh;padding:32px;max-width:640px;margin:0 auto;">
        <button id="cv-logo-btn" style="background:none;border:none;padding:0;display:flex;align-items:center;">${brandLogo('nav')}</button>
        <div class="card-surface" style="margin-top:24px;text-align:center;padding:34px;">
          <h2 style="margin:0 0 8px;">Loading Couple Portal...</h2>
          <p style="margin:0;color:var(--ink-soft);">Verifying your portal link securely.</p>
        </div>
      </div>
    `;
  }

  if (!portal) {
    return `
      <div style="min-height:100vh;padding:32px;max-width:640px;margin:0 auto;">
        <button id="cv-logo-btn" style="background:none;border:none;padding:0;display:flex;align-items:center;">${brandLogo('nav')}</button>
        <div class="card-surface" style="margin-top:24px;text-align:center;padding:34px;">
          <h2 style="margin:0 0 8px;">No Couple Portal Found</h2>
          <p style="margin:0 0 16px;color:var(--ink-soft);">Ask your photographer or filmmaker for your Couple Portal link.</p>
          <button class="btn-pill-dark btn-sm" id="back-from-couple-view">← Back</button>
        </div>
      </div>
    `;
  }

  const isUnlocked = unlockedCoupleSlugs.includes(portal.slug);

  if (!isUnlocked) {
    return `
      <div style="min-height:100vh;padding:24px 28px 60px;max-width:720px;margin:0 auto;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:28px;flex-wrap:wrap;gap:12px;">
          <button id="cv-logo-btn" style="background:none;border:none;padding:0;display:flex;align-items:center;">${brandLogo('nav')}</button>
          <button class="btn-pill-outline btn-sm" id="back-from-couple-view">
            ${isAuthenticated ? '← Back to Studio' : '← Back to WedHub'}
          </button>
        </div>
        <div class="pin-gate-card">
          <h1 style="margin:0 0 6px;font-size:26px;font-weight:700;">${escapeHtml(portal.coupleNames)}</h1>
          <p style="margin:0 0 18px;font-size:13px;color:var(--ink-soft);">Music wishlist by ${escapeHtml(portal.clientName)}. Enter your 4-digit PIN.</p>
          <form id="couple-pin-form">
            <input class="field-input" id="couple-pin-input" maxlength="4" placeholder="••••" style="text-align:center;font-size:24px;font-weight:800;letter-spacing:0.35em;max-width:190px;margin:0 auto 14px;" required />
            <div>
              <button type="submit" class="btn-pill-dark">Unlock Portal</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  const proposed = (portal.proposedTracks || [])
    .map((item) => ({ ...item, track: tracks.find((t) => t.id === item.trackId) }))
    .filter((item) => item.track);
  const noteByTrackId = new Map();
  (portal.proposedTracks || []).forEach((p) => {
    if (p.trackId && p.note) noteByTrackId.set(p.trackId, p.note);
  });
  const wishlistTracks = portal.wishlistTrackIds.map((id) => tracks.find((t) => t.id === id)).filter(Boolean);

  // Default catalog matches portal.catalogStyle when search & filters are empty; search accesses all tracks
  const portalStyle = portal.catalogStyle || 'western';
  const q = coupleSearchText.trim().toLowerCase();
  const activeCount = countCoupleActiveFilters();
  const seed = getExploreSessionSeed();

  const portalMusicTracks = (tracks || []).filter((t) => (t.contentType || 'music') !== 'sfx');
  const styleBaseTracks = q ? portalMusicTracks : portalMusicTracks.filter((t) => matchesStyle(t.catalogStyle, portalStyle));
  const filterOpts = buildExploreFilterOptions(styleBaseTracks.length ? styleBaseTracks : portalMusicTracks, taxonomies);
  const filteredCatalog = filterExploreTracks(styleBaseTracks, coupleFilters, q, [])
    .slice()
    .sort((a, b) => seededRank(seed, a.id) - seededRank(seed, b.id));

  const visibleCatalog = filteredCatalog.slice(0, coupleCatalogVisible);
  const remainingCount = Math.max(0, filteredCatalog.length - coupleCatalogVisible);

  return `
    <div class="app-shell couple-view-shell">
      <header class="topbar" style="grid-template-columns: auto 1fr auto;">
        <button id="cv-logo-btn" style="background:none;border:none;padding:0;display:flex;align-items:center;">${brandLogo('nav')}</button>
        <div class="search-pill-wrap">
          ${icons.search}
          <input
            class="search-pill-input"
            id="couple-catalogue-search"
            type="text"
            placeholder="Search songs, artists, moods, or events..."
            value="${escapeHtml(coupleSearchText)}"
          />
          ${coupleSearchText ? `<button type="button" class="search-clear-btn" id="clear-cv-search" aria-label="Clear search">✕</button>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          ${
            couplePortals.length > 1 && isAuthenticated
              ? `<select class="filter-select" id="switch-couple-portal" style="width:auto;">
                  ${couplePortals.map((p) => `<option value="${p.slug}" ${p.slug === portal.slug ? 'selected' : ''}>${escapeHtml(p.coupleNames)}${p.pin && p.pin !== '****' ? ` (PIN: ${escapeHtml(p.pin)})` : ''}</option>`).join('')}
                </select>`
              : ''
          }
          <button class="btn-pill-outline btn-sm" id="back-from-couple-view">
            ${isAuthenticated ? '← Back to Studio' : '← Back to WedHub'}
          </button>
        </div>
      </header>

      <div class="app-body couple-view-body ${nowPlayingTrackId ? 'has-now-playing' : ''}">
        <div class="workspace-stage">
          <main class="main-content">
            <div class="card-surface" style="margin-bottom:20px;">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                <div>
                  <h1 style="margin:0 0 4px;font-size:22px;font-weight:700;">${escapeHtml(portal.coupleNames)} · Music Wishlist</h1>
                  <p style="margin:0;font-size:13.5px;color:var(--ink-soft);">${escapeHtml(portal.editorMessage)}</p>
                </div>
                <span class="mini-tag">${wishlistTracks.length + portal.customLinks.length} Songs Selected</span>
              </div>
            </div>

            ${
              proposed.some((p) => p.status === 'pending' || p.status === 'rejected')
                ? `
              <div class="card-surface" style="margin-bottom:20px;">
                <h3 style="margin:0 0 12px;font-size:15px;font-weight:700;">Suggested by Your Editor</h3>
                <div style="display:flex;flex-direction:column;gap:8px;">
                  ${proposed
                    .map((item) => {
                      const isPlay = store.state.nowPlayingTrackId === item.trackId && !nowPlayingPaused;
                      return `
                        <div class="track-row ${store.state.nowPlayingTrackId === item.trackId ? 'is-playing' : ''}" data-track-id="${item.trackId}" style="padding:10px 12px;">
                          <div class="track-row-left">
                            <button type="button" class="play-circle-btn" data-cv-play="${item.trackId}" title="${isPlay ? 'Pause' : 'Play in Now Playing'}">${isPlay ? icons.pause : icons.play}</button>
                            <div class="track-main-info">
                              <div class="track-title">${escapeHtml(item.track.title)}</div>
                              <div class="track-artist">${escapeHtml(item.track.artist)} · ${escapeHtml((item.track.events || []).join(', '))}</div>
                            </div>
                          </div>
                          <div class="track-row-right">
                            <button type="button" class="${item.status === 'approved' ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'} cv-respond-btn" data-track-id="${item.trackId}" data-status="approved">Approve ✓</button>
                            <button type="button" class="${item.status === 'rejected' ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'} cv-respond-btn" data-track-id="${item.trackId}" data-status="rejected">Decline ✕</button>
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              </div>`
                : ''
            }

            <div class="grid-2" style="margin-bottom:24px;align-items:start;">
              <div class="card-surface">
                <h3 style="margin:0 0 12px;font-size:15px;font-weight:700;">Your Wishlist (${wishlistTracks.length + portal.customLinks.length})</h3>
                ${
                  wishlistTracks.length === 0 && portal.customLinks.length === 0
                    ? `<div style="font-size:13px;color:var(--ink-soft);">No tracks wishlisted yet. Explore songs below or paste your favorite links.</div>`
                    : `<div style="display:flex;flex-direction:column;gap:8px;">
                        ${wishlistTracks
                          .map((t) => {
                            const isPlay = store.state.nowPlayingTrackId === t.id && !nowPlayingPaused;
                            const note = noteByTrackId.get(t.id) || '';
                            return `
                              <div class="track-row ${store.state.nowPlayingTrackId === t.id ? 'is-playing' : ''}" data-track-id="${t.id}" style="padding:9px 12px;">
                                <div class="track-row-left">
                                  <button type="button" class="play-circle-btn" data-cv-play="${t.id}" style="width:30px;height:30px;">${isPlay ? icons.pause : icons.play}</button>
                                  <div class="track-main-info">
                                    <div class="track-title" style="font-size:13px;">${escapeHtml(t.title)}</div>
                                    <div class="track-artist">${escapeHtml(t.artist)}${note ? ` · "${escapeHtml(note)}"` : ''}</div>
                                  </div>
                                </div>
                                <button type="button" class="btn-pill-outline btn-sm couple-wish-remove" data-track-id="${t.id}">Remove</button>
                              </div>
                            `;
                          })
                          .join('')}
                        ${portal.customLinks
                          .map((cl) => {
                            const isPlay = store.state.nowPlayingTrackId === cl.id && !nowPlayingPaused;
                            return `
                              <div class="track-row ${store.state.nowPlayingTrackId === cl.id ? 'is-playing' : ''}" data-track-id="${cl.id}" style="padding:9px 12px;font-size:12.5px;">
                                <div class="track-row-left">
                                  <button type="button" class="play-circle-btn" data-cv-play="${cl.id}" style="width:30px;height:30px;">${isPlay ? icons.pause : icons.play}</button>
                                  <div class="track-main-info">
                                    <div class="track-title" style="font-size:13px;">${escapeHtml(cl.title)}</div>
                                    <div class="track-artist">${escapeHtml(cl.event)}${cl.note ? ` · "${escapeHtml(cl.note)}"` : ''}</div>
                                  </div>
                                </div>
                                <span class="mini-tag">Your Link</span>
                              </div>
                            `;
                          })
                          .join('')}
                      </div>`
                }
              </div>

              <div class="card-surface">
                <h3 style="margin:0 0 10px;font-size:15px;font-weight:700;">Add Your Own Song Link (YouTube / SoundCloud / Spotify)</h3>
                <form id="couple-custom-link-form">
                  <div style="margin-bottom:8px;">
                    <input class="field-input" id="cl-url" type="url" placeholder="Paste YouTube, SoundCloud, or Spotify link (title &amp; artist auto-fill)..." required />
                    <div id="cl-autofill-hint" style="font-size:11px;color:var(--ink-soft);margin-top:4px;min-height:15px;"></div>
                  </div>
                  <div class="grid-2" style="gap:8px;">
                    <input class="field-input" id="cl-title" placeholder="Song name" required />
                    <input class="field-input" id="cl-artist" placeholder="Artist (optional)" />
                  </div>
                  <div class="grid-2" style="gap:8px;margin-top:8px;">
                    <select class="field-select" id="cl-event">
                      ${(taxonomies.events || []).map((ev) => `<option value="${escapeHtml(ev.id)}">${escapeHtml(ev.id)}</option>`).join('')}
                    </select>
                    <input class="field-input" id="cl-note" placeholder="Where should we use it?" />
                  </div>
                  <div style="display:flex;justify-content:flex-end;margin-top:10px;">
                    <button type="submit" class="btn-pill-dark btn-sm">Add to Wishlist</button>
                  </div>
                </form>
              </div>
            </div>

            <!-- Rebuilt Explore Songs section matching main Explore UI & Filter Bar -->
            <div id="couple-explore-section">
              <div class="section-header" style="margin-bottom:14px;">
                <div>
                  <h2 class="section-title" style="font-size:18px;">Explore Songs</h2>
                  <div style="font-size:12.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
                    ${filteredCatalog.length} song${filteredCatalog.length === 1 ? '' : 's'}
                    ${activeCount > 0 ? `· ${activeCount} filter${activeCount > 1 ? 's' : ''} active` : ''}
                  </div>
                </div>
                <div style="display:flex;align-items:center;gap:8px;">
                  ${activeCount > 0 || q ? `<button type="button" class="btn-pill-outline btn-sm" id="cv-clear-all-filters">Clear</button>` : ''}
                  <button type="button" class="${coupleFiltersOpen || activeCount > 0 ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'}" id="toggle-cv-filters">
                    ${icons.filter}
                    <span>Filters${activeCount > 0 ? ` (${activeCount})` : ''}</span>
                  </button>
                </div>
              </div>

              ${
                coupleFiltersOpen
                  ? `
                <div class="filter-panel">
                  ${renderExploreFilterGridHtml(coupleFilters, filterOpts, { idPrefix: 'cv-flt', includeLiked: false })}
                </div>`
                  : ''
              }

              <div class="track-list" id="couple-catalogue-list">
                ${
                  visibleCatalog.length === 0
                    ? `
                  <div class="card-surface" style="text-align:center;padding:34px;">
                    <div style="font-weight:700;font-size:15px;margin-bottom:6px;">
                      ${tracks.length === 0 ? 'No songs in the catalogue yet' : 'No songs match those filters'}
                    </div>
                    <div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">
                      ${tracks.length === 0 ? 'Paste your favorite YouTube, Spotify, or SoundCloud link above.' : 'Try clearing a filter or searching across all songs.'}
                    </div>
                    ${activeCount > 0 || q ? `<button type="button" class="btn-pill-dark btn-sm" id="cv-empty-clear-filters">Reset Filters</button>` : ''}
                  </div>`
                    : `${visibleCatalog.map((t) => renderCoupleTrackRow(t, portal)).join('')}
                       ${
                         remainingCount > 0
                           ? `<div style="text-align:center;margin-top:14px;">
                                <button type="button" class="btn-pill-outline btn-sm" id="cv-view-more-btn">View More (${remainingCount} remaining)</button>
                              </div>`
                           : ''
                       }`
                }
              </div>
            </div>
          </main>

          <aside class="now-playing-host" id="couple-now-playing-slot" style="display:${nowPlayingTrackId ? 'block' : 'none'};">
            ${nowPlayingTrackId ? renderNowPlayingPanelHtml({ couplePortal: portal }) : ''}
          </aside>
        </div>
      </div>
    </div>
  `;
}

export function bindCoupleViewEvents() {
  const portal = store.state.couplePortals.find((p) => p.slug === store.state.activeCoupleSlug);

  document.getElementById('cv-logo-btn')?.addEventListener('click', () => {
    cleanupNowPlayingEmbeds();
    store.closeNowPlaying();
    store.navigate(store.state.isAuthenticated ? 'home' : 'landing');
  });

  document.getElementById('switch-couple-portal')?.addEventListener('change', (e) => {
    coupleCatalogVisible = 20;
    cleanupNowPlayingEmbeds();
    store.closeNowPlaying();
    const nextSlug = e.target.value;
    const nextUrl = nextSlug.includes('/') ? `/${nextSlug}` : `/#couple/${nextSlug}`;
    window.history.replaceState({}, '', nextUrl);
    store.navigate('couple-view', { coupleSlug: nextSlug });
  });

  document.getElementById('back-from-couple-view')?.addEventListener('click', () => {
    cleanupNowPlayingEmbeds();
    store.closeNowPlaying();
    store.navigate(store.state.isAuthenticated ? 'couple-portal' : 'landing');
  });

  if (!portal) return;

  document.getElementById('couple-pin-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await store.unlockCouplePortal(portal.slug, document.getElementById('couple-pin-input').value);
    if (!res?.ok) {
      store.toast(res?.error || 'Incorrect PIN.');
    }
  });

  document.querySelectorAll('.cv-respond-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.respondToProposedTrack(portal.slug, btn.dataset.trackId, btn.dataset.status);
    });
  });

  document.querySelectorAll('.couple-wish-remove').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.toggleCoupleWishlistTrack(portal.slug, btn.dataset.trackId);
      store.toast('Removed from wishlist.');
    });
  });

  document.querySelectorAll('.couple-wish-add-modal').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tr = store.state.tracks.find((t) => t.id === btn.dataset.trackId);
      if (tr) openWishlistNoteModal(portal.slug, tr);
    });
  });

  // Right-side Now Playing Panel bindings in Couple View
  document.querySelectorAll('[data-cv-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.togglePlayPauseTrack(btn.dataset.cvPlay);
    });
  });

  document.querySelectorAll('[data-cv-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.openNowPlaying(btn.dataset.cvOpen, 'auto');
    });
  });

  if (store.state.nowPlayingTrackId) {
    bindNowPlayingEvents({ couplePortal: portal });
  }

  const runCoupleAutoFill = async () => {
    const url = document.getElementById('cl-url')?.value.trim() || '';
    if (!url || !/^https?:\/\//i.test(url)) return;
    const hint = document.getElementById('cl-autofill-hint');
    if (hint) hint.textContent = 'Reading song details...';
    const meta = await fetchTrackMetadata(url);
    couplePendingMeta = meta;
    const titleEl = document.getElementById('cl-title');
    const artistEl = document.getElementById('cl-artist');
    if (titleEl && meta.title) {
      titleEl.value = meta.title;
      if (artistEl && meta.artist) artistEl.value = meta.artist;
      if (hint) hint.textContent = `Prefilled "${meta.title}"`;
    } else if (hint) {
      hint.textContent = 'Could not read details from link — type the song name manually.';
    }
  };

  document.getElementById('cl-url')?.addEventListener('paste', () => {
    setTimeout(runCoupleAutoFill, 20);
  });
  document.getElementById('cl-url')?.addEventListener('change', runCoupleAutoFill);

  document.getElementById('couple-custom-link-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = document.getElementById('cl-url').value.trim();
    const title = document.getElementById('cl-title').value.trim();
    const artist = document.getElementById('cl-artist')?.value.trim() || '';
    if (!couplePendingMeta && /^https?:\/\//i.test(url)) {
      couplePendingMeta = await fetchTrackMetadata(url);
    }
    const mergedMeta = {
      ...(couplePendingMeta || {}),
      artist: artist || couplePendingMeta?.artist || ''
    };
    store.addCoupleCustomLink(portal.slug, {
      title: title || couplePendingMeta?.title || 'Custom Song',
      url,
      event: document.getElementById('cl-event').value,
      note: document.getElementById('cl-note').value,
      meta: mergedMeta
    });
    couplePendingMeta = null;
  });

  document.getElementById('toggle-cv-filters')?.addEventListener('click', () => {
    coupleFiltersOpen = !coupleFiltersOpen;
    store.notify();
  });

  const bindCoupleFilterSelect = (id, key) => {
    document.getElementById(id)?.addEventListener('change', (e) => {
      coupleFilters = { ...coupleFilters, [key]: e.target.value };
      coupleCatalogVisible = 20;
      store.notify();
    });
  };

  bindCoupleFilterSelect('cv-flt-event', 'event');
  bindCoupleFilterSelect('cv-flt-feel', 'feel');
  bindCoupleFilterSelect('cv-flt-genre', 'genre');
  bindCoupleFilterSelect('cv-flt-culture', 'culture');
  bindCoupleFilterSelect('cv-flt-language', 'language');
  bindCoupleFilterSelect('cv-flt-video', 'videoType');
  bindCoupleFilterSelect('cv-flt-pace', 'pace');
  bindCoupleFilterSelect('cv-flt-era', 'era');
  bindCoupleFilterSelect('cv-flt-vocal', 'vocalType');
  bindCoupleFilterSelect('cv-flt-length', 'lengthBucket');
  bindCoupleFilterSelect('cv-flt-source', 'source');

  document.getElementById('cv-clear-all-filters')?.addEventListener('click', () => {
    coupleSearchText = '';
    coupleFilters = emptyCoupleFilters();
    coupleCatalogVisible = 20;
    store.notify();
  });
  document.getElementById('cv-empty-clear-filters')?.addEventListener('click', () => {
    coupleSearchText = '';
    coupleFilters = emptyCoupleFilters();
    coupleCatalogVisible = 20;
    store.notify();
  });
  document.getElementById('clear-cv-search')?.addEventListener('click', () => {
    coupleSearchText = '';
    coupleCatalogVisible = 20;
    store.notify();
  });

  document.getElementById('couple-catalogue-search')?.addEventListener('input', (e) => {
    const val = e.target.value;
    coupleSearchText = val;
    coupleCatalogVisible = 20;
    store.notify();
    requestAnimationFrame(() => {
      const next = document.getElementById('couple-catalogue-search');
      if (next) {
        next.focus();
        next.setSelectionRange(val.length, val.length);
      }
    });
  });

  document.getElementById('cv-view-more-btn')?.addEventListener('click', () => {
    coupleCatalogVisible += 20;
    store.notify();
  });
}
