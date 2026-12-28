import {
  openAccountModal,
  openCreateCoupleLinkModal,
  openEditCouplePortalModal,
  openUseTrackModal,
  openWishlistNoteModal
} from '../components/modals.js';
import { rememberMobileRowInteraction } from '../components/mobileInlinePlayer.js';
import {
  bindNowPlayingEvents,
  cleanupNowPlayingEmbeds,
  isMobileInlineViewport,
  renderNowPlayingPanelHtml
} from '../components/nowPlayingPanel.js';
import { escapeHtml, renderTrackSublineHtml } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { getAppOrigin } from '../services/supabaseClient.js';
import { icons, brandLogo, renderThemeToggleBtn } from '../utils/icons.js';
import { formatShortDate } from '../utils/planEntitlements.js';
import { fetchTrackMetadata, getEmbedHtml } from '../utils/metadataFetcher.js';
import {
  buildShuffleSignature,
  createRepeatVisitSeedManager,
  parseSearchQuery,
  sortTracksWithTieredShuffle
} from '../utils/searchMatcher.js';
import {
  buildExploreFilterOptions,
  filterExploreTracks,
  renderExploreFilterGridHtml
} from './explore.js';

const coupleCatalogSeedManager = createRepeatVisitSeedManager({
  storageKey: 'wedhub_couple_shuffle_seeds_v1'
});

let couplePendingMeta = null;
let playingInlineId = null;
let coupleCustomDraft = {
  portalSlug: '',
  url: '',
  title: '',
  artist: '',
  event: '',
  note: '',
  autofillHint: '',
  manualTitle: false
};
let coupleAutofillSeq = 0;

// Editor Portal filters & UI state
let filterClientId = '';
let filterYear = '';
let filterMonth = '';
const collapsedClientIds = new Set();
const activePortalStatusTab = new Map();

// Couple View Explore state & pagination (matching main Explore layout)
let coupleCatalogVisible = 20;
let coupleSearchText = '';
let coupleFiltersOpen = false;
let cvLangMenuOpen = false;
let cvOutsideLangBound = false;
let coupleFilters = {
  event: '',
  feel: '',
  language: [],
  source: '',
  era: '',
  genre: '',
  pace: '',
  vocalType: '',
  lengthBucket: '',
  likedOnly: false
};

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COUPLE_DEFAULT_EVENTS = [
  'General',
  'Ceremony',
  'Reception',
  'First Dance',
  'Cocktail Hour',
  'Sangeet',
  'Haldi',
  'Mehendi',
  'Baraat',
  'Vidaai',
  'Afterparty'
];

// Public guest Edge-Function paginated search state (used when !isAuthenticated)
let cvRemoteState = {
  slug: '',
  query: '',
  tracks: [],
  total: 0,
  offset: 0,
  hasMore: false,
  loading: false,
  loadedOnce: false,
  error: ''
};
let cvRemoteSeq = 0;
let cvRemoteDebounceTimer = null;

function resetCvRemoteState(nextSlug = '') {
  if (cvRemoteDebounceTimer) {
    clearTimeout(cvRemoteDebounceTimer);
    cvRemoteDebounceTimer = null;
  }
  cvRemoteSeq += 1;
  cvRemoteState = {
    slug: nextSlug,
    query: '',
    tracks: [],
    total: 0,
    offset: 0,
    hasMore: false,
    loading: false,
    loadedOnce: false,
    error: ''
  };
}

async function runCoupleRemoteSearch(slug, { query = '', offset = 0, append = false } = {}) {
  const cleanSlug = String(slug || '').trim();
  const cleanQuery = String(query || '').trim();
  if (!cleanSlug) return;
  const seq = ++cvRemoteSeq;
  cvRemoteState = {
    ...cvRemoteState,
    slug: cleanSlug,
    query: cleanQuery,
    loading: true,
    error: ''
  };
  store.notify();
  const res = await store.searchPublicCoupleCatalog(cleanSlug, {
    query: cleanQuery,
    limit: 20,
    offset
  });
  if (seq !== cvRemoteSeq || cvRemoteState.slug !== cleanSlug) return;
  if (!res?.ok) {
    cvRemoteState = {
      ...cvRemoteState,
      loading: false,
      loadedOnce: true,
      error: res?.error || 'Could not load songs right now.'
    };
    store.notify();
    return;
  }
  const merged = append ? [...cvRemoteState.tracks] : [];
  const seen = new Set(merged.map((t) => t.id));
  (res.tracks || []).forEach((t) => {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      merged.push(t);
    }
  });
  cvRemoteState = {
    slug: cleanSlug,
    query: cleanQuery,
    tracks: merged,
    total: typeof res.total === 'number' ? res.total : merged.length,
    offset: offset + (res.tracks?.length || 0),
    hasMore: Boolean(res.hasMore),
    loading: false,
    loadedOnce: true,
    error: ''
  };
  store.notify();
}

export function resetCoupleInlinePlayer() {
  playingInlineId = null;
  coupleCatalogVisible = 20;
  cvLangMenuOpen = false;
  resetCvRemoteState('');
}

function emptyCoupleFilters() {
  return {
    event: '',
    feel: '',
    language: [],
    source: '',
    era: '',
    genre: '',
    pace: '',
    vocalType: '',
    lengthBucket: '',
    likedOnly: false
  };
}

function countCoupleActiveFilters() {
  const visibleKeys = store.getVisibleFilterKeySet('music');
  return Object.entries(coupleFilters || {}).filter(
    ([k, val]) => (Array.isArray(val) ? val.length > 0 : Boolean(val)) && visibleKeys.has(k)
  ).length;
}

function matchesStyle(itemStyle, targetStyle) {
  const style = itemStyle || 'both';
  if (style === 'both' || targetStyle === 'both') return true;
  return style === targetStyle;
}

function renderCoupleTrackRow(track, portal, { readOnly = false } = {}) {
  const isNowPlaying = store.state.nowPlayingTrackId === track.id;
  const isActivelyPlaying = isNowPlaying && !store.state.nowPlayingPaused;
  const inWish = (portal.wishlistTrackIds || []).includes(track.id);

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
          ${renderTrackSublineHtml(track, { activeLanguages: coupleFilters.language })}
        </div>
      </div>
      <div class="track-row-right">
        <span class="track-duration">${escapeHtml(track.duration)}</span>
        ${
          readOnly
            ? inWish
              ? `<span class="inline-meta-muted">In Wishlist ✓</span>`
              : ''
            : `<button type="button" class="${inWish ? 'btn-pill-outline btn-sm couple-wish-remove' : 'btn-pill-dark btn-sm couple-wish-add-modal'}" data-track-id="${track.id}">
                ${inWish ? 'In Wishlist ✓' : '+ Add to Wishlist'}
              </button>`
        }
        <button type="button" class="icon-action-btn" data-cv-open="${track.id}" title="Open player">
          ${icons.external}
        </button>
      </div>
    </div>
  `;
}

function renderCoupleStatusPanelHtml(portal, activeTab, { pending, declined, shortlistedItems }) {
  if (!activeTab) return '';

  let listContent = '';
  if (activeTab === 'pending') {
    listContent =
      pending.length === 0
        ? `<div style="font-size:12px;color:var(--ink-muted);">No pending proposals.</div>`
        : pending
            .map(
              (p) => `
            <div class="open-list-row" style="font-size:12px;padding:7px 4px;">
              <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.track.title)}</span>
              <div style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
                <span class="inline-meta-muted">Pending</span>
                <button type="button" class="icon-action-btn editor-rem-proposal" data-portal-id="${portal.id}" data-track-id="${p.trackId}" title="Withdraw proposal" style="width:22px;height:22px;">✕</button>
              </div>
            </div>`
            )
            .join('');
  } else if (activeTab === 'shortlisted') {
    listContent =
      shortlistedItems.length === 0
        ? `<div style="font-size:12px;color:var(--ink-muted);">No songs shortlisted by couple yet.</div>`
        : shortlistedItems
            .map((entry) => {
              if (entry.kind === 'custom') {
                const cl = entry.link;
                const m = cl.meta;
                const metaSummary = m ? [m.artist, m.duration, m.genre, m.year].filter(Boolean).join(' · ') : '';
                const isOpen = playingInlineId === cl.id;
                return `
                  <div class="open-list-row" style="display:block;font-size:12px;padding:8px 4px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                      <strong style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(cl.title)}</strong>
                      <span class="inline-meta-muted">${escapeHtml(cl.event)}</span>
                    </div>
                    <div style="font-size:11px;color:var(--ink-soft);margin-top:2px;">
                      <span>${escapeHtml(entry.sourceNote)}</span>${metaSummary ? ` · ${escapeHtml(metaSummary)}` : ''}${cl.note ? ` · "${escapeHtml(cl.note)}"` : ''}
                    </div>
                    <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;">
                      <button type="button" class="btn-pill-outline btn-sm toggle-inline-embed" data-embed-id="${cl.id}" style="padding:4px 9px;">${isOpen ? 'Hide Player' : 'Play'}</button>
                      <button type="button" class="btn-pill-dark btn-sm editor-use-custom" data-portal-id="${portal.id}" data-link-id="${cl.id}" style="padding:4px 10px;">USE</button>
                    </div>
                    ${
                      isOpen
                        ? `<div class="np-embed-box" style="margin-top:8px;">${getEmbedHtml(cl.url, cl.title, { autoplay: false }) || `<a href="${escapeHtml(cl.url)}" target="_blank" rel="noopener noreferrer" style="display:block;padding:10px;color:var(--ink);">Open Link ↗</a>`}</div>`
                        : ''
                    }
                  </div>`;
              }

              const t = entry.track;
              return `
                <div class="open-list-row" style="font-size:12px;padding:7px 4px;">
                  <div style="min-width:0;">
                    <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(t.title)}</div>
                    <div class="inline-meta-muted"><span>${escapeHtml(entry.sourceNote)}</span>${entry.note ? ` · "${escapeHtml(entry.note)}"` : ''}</div>
                  </div>
                  <div style="display:flex;gap:4px;flex-shrink:0;">
                    <button type="button" class="btn-pill-outline btn-sm editor-cp-play" data-track-id="${t.id}" style="padding:4px 8px;">${icons.play}</button>
                    <button type="button" class="btn-pill-dark btn-sm editor-cp-use" data-track-id="${t.id}" data-client-id="${portal.clientId}" data-couple-id="${portal.coupleId}" style="padding:4px 10px;">USE</button>
                  </div>
                </div>`;
            })
            .join('');
  } else if (activeTab === 'declined') {
    listContent =
      declined.length === 0
        ? `<div style="font-size:12px;color:var(--ink-muted);">No declined proposals.</div>`
        : declined
            .map(
              (p) => `
            <div class="open-list-row" style="font-size:12px;padding:7px 4px;">
              <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.track.title)}</span>
              <span class="mini-tag mini-tag--status-danger">Declined</span>
            </div>`
            )
            .join('');
  }

  return `
    <div style="margin-top:8px;padding-top:6px;border-top:1px solid var(--border-subtle);display:flex;flex-direction:column;">
      ${listContent}
    </div>
  `;
}

function renderCouplePortalBodyHtml(portal, tracks) {
  const proposed = (portal.proposedTracks || [])
    .map((item) => ({ ...item, track: tracks.find((t) => t.id === item.trackId) }))
    .filter((item) => item.track && (item.track.contentType || 'music') !== 'sfx');
  const noteByTrackId = new Map();
  (portal.proposedTracks || []).forEach((p) => {
    if (p.trackId && p.note) noteByTrackId.set(p.trackId, p.note);
  });
  const pending = proposed.filter((p) => p.status === 'pending');
  const approved = proposed.filter((p) => p.status === 'approved');
  const approvedIds = new Set(approved.map((p) => p.trackId));
  const declined = proposed.filter((p) => p.status === 'rejected');
  const wishlistTracks = (portal.wishlistTrackIds || [])
    .map((id) => tracks.find((t) => t.id === id))
    .filter((t) => t && (t.contentType || 'music') !== 'sfx');

  const shortlistedItems = [];
  const seenShortlistTrackIds = new Set();
  approved.forEach((p) => {
    if (!seenShortlistTrackIds.has(p.trackId)) {
      seenShortlistTrackIds.add(p.trackId);
      shortlistedItems.push({
        kind: 'track',
        track: p.track,
        sourceNote: 'Approved from editor list',
        note: noteByTrackId.get(p.trackId) || p.note || ''
      });
    }
  });
  wishlistTracks.forEach((t) => {
    if (!approvedIds.has(t.id) && !seenShortlistTrackIds.has(t.id)) {
      seenShortlistTrackIds.add(t.id);
      shortlistedItems.push({
        kind: 'track',
        track: t,
        sourceNote: 'Wishlisted from WedHub',
        note: noteByTrackId.get(t.id) || ''
      });
    }
  });
  (portal.customLinks || []).forEach((cl) => {
    shortlistedItems.push({
      kind: 'custom',
      link: cl,
      sourceNote: 'Added by couple'
    });
  });

  const rawTab = activePortalStatusTab.get(portal.id) || '';
  const activeTab = ['approved', 'wishlisted', 'custom'].includes(rawTab) ? 'shortlisted' : rawTab;

  const pills = [
    { key: 'pending', label: `Pending (${pending.length})` },
    { key: 'shortlisted', label: `Shortlisted by Couple (${shortlistedItems.length})` },
    { key: 'declined', label: `Declined (${declined.length})` }
  ];

  return `
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        ${pills
          .map(
            (p) => `<button type="button" class="mini-tag cp-status-pill ${activeTab === p.key ? 'is-active' : ''}" data-portal-id="${portal.id}" data-status-tab="${p.key}">${escapeHtml(p.label)}</button>`
          )
          .join('')}
      </div>
      ${renderCoupleStatusPanelHtml(portal, activeTab, { pending, declined, shortlistedItems })}
  `;
}

function renderCoupleRowCardHtml(client, couple, portal, tracks, { readOnly = false } = {}) {
  const monthFromPortal = portal?.weddingMonth ? MONTH_LABELS[Number(portal.weddingMonth) - 1] || '' : '';
  const dateLabel = portal
    ? [monthFromPortal, portal.weddingYear].filter(Boolean).join(' ')
    : [couple.weddingMonth, couple.weddingYear].filter(Boolean).join(' ');
  const styleLabel = portal
    ? portal.catalogStyle === 'south_asian'
      ? 'Indian'
      : portal.catalogStyle === 'both'
      ? 'Both (Indian & Western)'
      : 'Western'
    : '';
  const hasVisiblePin = Boolean(portal?.pin && portal.pin !== '****');

  const metaLine = [dateLabel, styleLabel].filter(Boolean).join(' · ');
  return `
    <div style="padding:12px 2px;border-bottom:1px solid var(--border-subtle);" data-couple-card="${couple.id}">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
        <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;min-width:0;">
          <strong style="font-size:15px;">${escapeHtml(couple.names)}</strong>
          ${metaLine ? `<span class="inline-meta-muted">${escapeHtml(metaLine)}</span>` : ''}
          ${readOnly ? `<span class="plan-status-badge is-muted">Read-only</span>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${
            hasVisiblePin
              ? `<button type="button" class="btn-pill-outline btn-sm copy-portal-pin-btn" data-pin="${escapeHtml(portal.pin)}" data-default-label="PIN: ${escapeHtml(portal.pin)}" title="Copy PIN">PIN: ${escapeHtml(portal.pin)}</button>`
              : `<button type="button" class="btn-pill-outline btn-sm" disabled>PIN: Protected</button>`
          }
          <button type="button" class="btn-pill-outline btn-sm copy-portal-link-btn" data-slug="${escapeHtml(portal.slug)}" data-default-label="Copy Link">${icons.copy} <span>Copy Link</span></button>
          ${
            readOnly
              ? ''
              : `<button type="button" class="btn-ghost-action edit-portal-btn" data-client-id="${client.id}" data-couple-id="${couple.id}" data-portal-id="${portal.id}">Edit</button>`
          }
        </div>
      </div>
      ${renderCouplePortalBodyHtml(portal, tracks)}
    </div>
  `;
}

export function renderCouplePortalManagerPage() {
  const { couplePortals, tracks, coupleSearchQuery, clients } = store.state;
  const limits = store.getLimits();
  const isCurator = store.isCurator();
  const canTrackClients = limits.clientTracking || isCurator;
  const grace = store.getCouplePortalGraceState();
  const isGraceReadOnly = !isCurator && (grace.mode === 'grace_period' || grace.mode === 'frozen');
  const canUseCouplePortals = limits.couplePortal || isCurator || isGraceReadOnly;

  if (!canUseCouplePortals) {
    return `
      <div>
        <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;gap:12px;">
          <h2 class="section-title" style="font-size:18px;">Couple Music Portal</h2>
          ${
            canTrackClients
              ? `<button type="button" class="btn-pill-outline btn-sm" id="cp-locked-goto-studio-btn">Manage Clients in Studio →</button>`
              : ''
          }
        </div>
        <div class="alert-banner alert-banner--${canTrackClients ? 'info' : 'warn'}" style="margin-bottom:18px;">
          <div>
            <strong>${icons.lock} Couple Music Portal:</strong> ${
              canTrackClients
                ? 'Your Clients &amp; Couples now live in <strong>Studio</strong>. Upgrade to <strong>Studio Pro</strong> to generate PIN-protected Couple Music Portal links and track live wishlists.'
                : 'Upgrade to <strong>Studio Pro</strong> to generate PIN-protected Couple Music Portal links and track live wishlists.'
            }
          </div>
          <button type="button" class="btn-pill-dark btn-sm portal-upgrade-btn">${canTrackClients ? 'Upgrade to Studio Pro' : 'Upgrade'}</button>
        </div>
      </div>
    `;
  }

  const portals = couplePortals || [];
  const clientById = new Map();
  (clients || []).forEach((c) => clientById.set(c.id, c));

  const portalByCoupleId = new Map();
  portals.forEach((p) => {
    if (p.coupleId) portalByCoupleId.set(p.coupleId, p);
  });

  const groupedByClientId = new Map();
  portals.forEach((portal) => {
    const cid = portal.clientId || `orphan-${portal.clientName || 'unknown'}`;
    if (!groupedByClientId.has(cid)) {
      const existingClient = clientById.get(portal.clientId);
      groupedByClientId.set(cid, {
        client: existingClient || { id: cid, name: portal.clientName || 'Client', contact: '', couples: [] },
        entries: []
      });
    }
    const group = groupedByClientId.get(cid);
    const coupleObj =
      group.client.couples?.find((cp) => cp.id === portal.coupleId) || {
        id: portal.coupleId || portal.id,
        names: portal.coupleNames,
        weddingMonth: portal.weddingMonth ? MONTH_LABELS[Number(portal.weddingMonth) - 1] || '' : '',
        weddingYear: String(portal.weddingYear || '')
      };
    group.entries.push({ couple: coupleObj, portal });
  });

  const allGroups = Array.from(groupedByClientId.values());

  const allReadyCouples = [];
  (clients || []).forEach((client) => {
    (client.couples || []).forEach((couple) => {
      if (!portalByCoupleId.has(couple.id)) {
        allReadyCouples.push({ client, couple });
      }
    });
  });

  const filterClientsMap = new Map();
  allGroups.forEach(({ client }) => filterClientsMap.set(client.id, client.name));
  allReadyCouples.forEach(({ client }) => filterClientsMap.set(client.id, client.name));
  const filterClientsList = Array.from(filterClientsMap.entries()).map(([id, name]) => ({ id, name }));

  const yearsSet = new Set();
  portals.forEach((p) => {
    const yr = String(p?.weddingYear || '').trim();
    if (yr) yearsSet.add(yr);
  });
  allReadyCouples.forEach(({ couple }) => {
    const yr = String(couple?.weddingYear || '').trim();
    if (yr) yearsSet.add(yr);
  });
  const yearsList = Array.from(yearsSet).sort();

  const q = coupleSearchQuery.trim().toLowerCase();
  const hasActiveFilter = Boolean(q || filterClientId || filterYear || filterMonth);

  const visibleGroups = allGroups
    .filter(({ client }) => !filterClientId || client.id === filterClientId)
    .map(({ client, entries }) => {
      const clientMatchesQ =
        !q ||
        String(client.name || '').toLowerCase().includes(q) ||
        String(client.contact || '').toLowerCase().includes(q);
      const filteredEntries = entries.filter(({ couple, portal }) => {
        const yr = String(portal?.weddingYear || couple.weddingYear || '').trim();
        const moRaw = portal?.weddingMonth ? String(portal.weddingMonth) : '';
        if (filterYear && yr !== filterYear) return false;
        if (filterMonth && moRaw !== filterMonth) return false;
        if (q && !clientMatchesQ) {
          const matchesPortal =
            String(couple.names || '').toLowerCase().includes(q) ||
            String(portal?.coupleNames || '').toLowerCase().includes(q) ||
            String(portal?.pin || '').toLowerCase().includes(q) ||
            String(portal?.slug || '').toLowerCase().includes(q);
          if (!matchesPortal) return false;
        }
        return true;
      });
      if (filteredEntries.length === 0) return null;
      return { client, entries: filteredEntries };
    })
    .filter(Boolean);

  const visiblePortalCount = visibleGroups.reduce((acc, g) => acc + g.entries.length, 0);

  const visibleReadyCouples = allReadyCouples.filter(({ client, couple }) => {
    if (filterClientId && client.id !== filterClientId) return false;
    const yr = String(couple?.weddingYear || '').trim();
    const moIdx = MONTH_LABELS.findIndex((m) => m.toLowerCase() === String(couple?.weddingMonth || '').trim().toLowerCase());
    const moRaw = moIdx >= 0 ? String(moIdx + 1) : '';
    if (filterYear && yr !== filterYear) return false;
    if (filterMonth && moRaw !== filterMonth) return false;
    if (q) {
      const hitClient =
        String(client.name || '').toLowerCase().includes(q) ||
        String(client.contact || '').toLowerCase().includes(q);
      const hitCouple = String(couple.names || '').toLowerCase().includes(q);
      if (!hitClient && !hitCouple) return false;
    }
    return true;
  });

  const activePortalsHtml = visibleGroups
    .map(({ client, entries }) => {
      const isExpanded = hasActiveFilter || !collapsedClientIds.has(client.id);
      const showList = entries.length > 0 && isExpanded;
      return `
        <div class="card-surface" style="padding:16px;margin-bottom:14px;" data-client-card="${client.id}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:${showList ? '12px' : '0'};">
            <button type="button" class="cp-client-toggle" data-toggle-client-id="${client.id}" aria-expanded="${isExpanded ? 'true' : 'false'}">
              <h3 style="margin:0;font-size:16px;font-weight:700;">${escapeHtml(client.name)}</h3>
              <span class="inline-meta-muted">· ${entries.length} ${entries.length === 1 ? 'Portal' : 'Portals'}</span>
            </button>
          </div>
          ${
            showList
              ? `<div style="display:flex;flex-direction:column;border-top:1px solid var(--border-subtle);">
                  ${entries
                    .map(({ couple, portal }) => renderCoupleRowCardHtml(client, couple, portal, tracks, { readOnly: isGraceReadOnly }))
                    .join('')}
                </div>`
              : ''
          }
        </div>
      `;
    })
    .join('');

  const readyToCreateHtml = visibleReadyCouples
    .map(({ client, couple }) => {
      const dateLabel = [couple.weddingMonth, couple.weddingYear].filter(Boolean).join(' ');
      const metaLine = [client.name, dateLabel, 'Not Created Yet'].filter(Boolean).join(' · ');
      return `
        <div class="open-list-row" style="padding:12px 8px;" data-ready-couple-id="${couple.id}">
          <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;min-width:0;">
            <strong style="font-size:14.5px;">${escapeHtml(couple.names)}</strong>
            <span class="inline-meta-muted">${escapeHtml(metaLine)}</span>
          </div>
          <button
            type="button"
            class="btn-pill-dark btn-sm create-couple-portal-btn"
            data-client-id="${escapeHtml(client.id)}"
            data-couple-id="${escapeHtml(couple.id)}"
          >Create Couple Music Portal</button>
        </div>
      `;
    })
    .join('');

  const portalBodyHtml =
    portals.length === 0 && allReadyCouples.length === 0
      ? `
        <div class="card-surface" style="text-align:center;padding:38px 20px;">
          <div style="font-weight:700;font-size:15px;margin-bottom:6px;">No couple music portals yet</div>
          <div style="font-size:13px;color:var(--ink-soft);margin-bottom:16px;">
            Create a PIN-protected music selection portal from your shared Clients &amp; Couples list in <strong>Studio</strong>, or add them inline right inside the modal.
          </div>
          <div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn-pill-dark btn-sm" id="empty-create-portal-btn">Create Couple Music Portal</button>
            <button type="button" class="btn-pill-outline btn-sm" id="empty-cp-goto-studio-btn">Manage Clients in Studio →</button>
          </div>
        </div>`
      : visibleGroups.length === 0 && visibleReadyCouples.length === 0
      ? `
        <div class="card-surface" style="text-align:center;padding:34px;color:var(--ink-soft);">
          No couple music portals or couples match your current search or filters.
        </div>`
      : `
        ${
          visibleGroups.length > 0
            ? `
          <div style="margin-bottom:${visibleReadyCouples.length > 0 ? '20px' : '0'};">
            <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-soft);margin-bottom:10px;">
              Active Portals (${visiblePortalCount})
            </div>
            ${activePortalsHtml}
          </div>`
            : ''
        }
        ${
          !isGraceReadOnly && visibleReadyCouples.length > 0
            ? `
          <div>
            <div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
              <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-soft);">
                Ready to Create (${visibleReadyCouples.length})
              </div>
              <div style="font-size:12px;color:var(--ink-muted);">Couples from Studio without a music portal yet</div>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${readyToCreateHtml}
            </div>
          </div>`
            : ''
        }
      `;

  const editorGraceBannerHtml =
    isGraceReadOnly && grace.showEditorGraceBanner
      ? `<div class="alert-banner alert-banner--warn couple-grace-banner" style="margin-bottom:16px;">
          <div>
            <strong>${icons.lock} ${
              grace.mode === 'grace_period'
                ? `30-Day Grace Period · ${grace.graceDaysLeft} day${grace.graceDaysLeft === 1 ? '' : 's'} left${grace.graceEndsAt ? ` (ends ${escapeHtml(formatShortDate(grace.graceEndsAt))})` : ''}`
                : 'Grace Period Ended · Portals Frozen (Read-Only)'
            }</strong>
            <div style="font-size:12.5px;margin-top:3px;">
              ${
                grace.mode === 'grace_period'
                  ? 'Your existing couple links remain live and read-only for couples (no warning is shown to them). Creating new portals and editing existing ones are paused until you re-upgrade.'
                  : 'Your existing couple portals and wishlists are safely preserved in read-only mode. Re-upgrade to Studio Pro to resume edits and create new portals.'
              }
            </div>
          </div>
          <button type="button" class="btn-pill-dark btn-sm portal-upgrade-btn">Re-upgrade to Studio Pro</button>
        </div>`
      : '';

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;gap:12px;">
        <div>
          <h2 class="section-title" style="font-size:18px;">Couple Music Portal</h2>
          <div style="font-size:12.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
            ${portals.length} Active Portal${portals.length === 1 ? '' : 's'}${!isGraceReadOnly && allReadyCouples.length > 0 ? ` · ${allReadyCouples.length} Ready to Create` : ''}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-pill-outline btn-sm" id="cp-goto-studio-btn">Manage Clients in Studio →</button>
          ${
            isGraceReadOnly
              ? `<button type="button" class="btn-pill-dark btn-sm portal-upgrade-btn">Re-upgrade to Studio Pro</button>`
              : `<button type="button" class="btn-pill-dark btn-sm" id="open-create-couple-portal-btn">Create Couple Music Portal</button>`
          }
        </div>
      </div>

      ${editorGraceBannerHtml}

      ${
        portals.length > 0 || allReadyCouples.length > 0
          ? `
        <div class="card-surface" style="padding:12px 14px;margin-bottom:16px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;">
          <div class="search-pill-wrap" style="max-width:290px;margin:0;flex:1;min-width:200px;">
            ${icons.search}
            <input
              class="search-pill-input"
              id="couple-portal-search"
              type="text"
              placeholder="Search client, couple, or PIN..."
              value="${escapeHtml(coupleSearchQuery)}"
            />
            ${coupleSearchQuery ? `<button type="button" class="search-clear-btn" id="clear-cp-search">✕</button>` : ''}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <select class="field-select" id="cp-flt-client" style="width:auto;padding:7px 10px;font-size:12.5px;">
              <option value="">All Clients</option>
              ${filterClientsList.map((c) => `<option value="${escapeHtml(c.id)}" ${filterClientId === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
            </select>
            <select class="field-select" id="cp-flt-year" style="width:auto;padding:7px 10px;font-size:12.5px;">
              <option value="">All Years</option>
              ${yearsList.map((yr) => `<option value="${escapeHtml(yr)}" ${filterYear === yr ? 'selected' : ''}>${escapeHtml(yr)}</option>`).join('')}
            </select>
            <select class="field-select" id="cp-flt-month" style="width:auto;padding:7px 10px;font-size:12.5px;">
              <option value="">All Months</option>
              ${MONTH_LABELS.map((lbl, idx) => `<option value="${idx + 1}" ${filterMonth === String(idx + 1) ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
          </div>
        </div>`
          : ''
      }

      ${portalBodyHtml}
    </div>
  `;
}

export function bindCouplePortalManagerEvents() {
  document.querySelectorAll('.portal-upgrade-btn').forEach((btn) => {
    btn.addEventListener('click', () => openAccountModal('billing'));
  });

  ['cp-goto-studio-btn', 'empty-cp-goto-studio-btn', 'cp-locked-goto-studio-btn'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', () => store.navigate('studio'));
  });

  document.getElementById('open-create-couple-portal-btn')?.addEventListener('click', () => {
    openCreateCoupleLinkModal();
  });
  document.getElementById('empty-create-portal-btn')?.addEventListener('click', () => {
    openCreateCoupleLinkModal();
  });
  document.querySelectorAll('.create-couple-portal-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      openCreateCoupleLinkModal({
        defaultClientId: btn.dataset.clientId || '',
        defaultCoupleId: btn.dataset.coupleId || ''
      });
    });
  });

  document.querySelectorAll('.cp-client-toggle').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.dataset.toggleClientId;
      if (!cid) return;
      if (collapsedClientIds.has(cid)) {
        collapsedClientIds.delete(cid);
      } else {
        collapsedClientIds.add(cid);
      }
      store.notify();
    });
  });

  document.querySelectorAll('.cp-status-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const portalId = btn.dataset.portalId;
      const tab = btn.dataset.statusTab;
      if (!portalId || !tab) return;
      if (activePortalStatusTab.get(portalId) === tab) {
        activePortalStatusTab.delete(portalId);
      } else {
        activePortalStatusTab.set(portalId, tab);
      }
      store.notify();
    });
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
    filterClientId = e.target.value;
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
      const origin = getAppOrigin();
      const url = slug.includes('/')
        ? `${origin}/${slug}`
        : `${origin}/#couple/${slug}`;
      navigator.clipboard?.writeText(url).catch(() => {});
      const labelSpan = btn.querySelector('span');
      const prevText = btn.dataset.defaultLabel || 'Copy Link';
      if (labelSpan) labelSpan.textContent = 'Copied';
      setTimeout(() => {
        if (btn.isConnected && labelSpan) labelSpan.textContent = prevText;
      }, 1400);
      store.toast('Copied portal link!');
    });
  });

  document.querySelectorAll('.copy-portal-pin-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pin = btn.dataset.pin || '';
      if (pin && pin !== '****') {
        navigator.clipboard?.writeText(pin).catch(() => {});
        const prevText = btn.dataset.defaultLabel || `PIN: ${pin}`;
        btn.textContent = 'Copied';
        setTimeout(() => {
          if (btn.isConnected) btn.textContent = prevText;
        }, 1400);
        store.toast(`Copied PIN: ${pin}`);
      }
    });
  });

  document.querySelectorAll('.edit-portal-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = store.state.clients.find((c) => c.id === btn.dataset.clientId) || null;
      const couple = client?.couples?.find((cp) => cp.id === btn.dataset.coupleId) || null;
      const portal =
        (btn.dataset.portalId
          ? store.state.couplePortals.find((p) => p.id === btn.dataset.portalId)
          : store.state.couplePortals.find((p) => p.coupleId === btn.dataset.coupleId)) || null;
      if (portal || couple) {
        openEditCouplePortalModal({ client, couple, portal });
      }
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
    filterSections,
    nowPlayingTrackId,
    nowPlayingPaused
  } = store.state;

  // Strictly match the requested slug — never fall back to a previous couple portal
  const portal = couplePortals.find((p) => p.slug === activeCoupleSlug);

  if (!portal && couplePortalLoading) {
    return `
      <div class="app-shell couple-view-shell" style="height:auto;min-height:100vh;overflow:visible;">
        <header class="topbar couple-portal-topbar">
          <div aria-hidden="true"></div>
          <button type="button" id="cv-logo-btn" class="couple-topbar-logo-btn" aria-label="Go to WedHub">${brandLogo('nav')}</button>
          <div class="couple-topbar-right">${renderThemeToggleBtn()}</div>
        </header>
        <div style="padding:32px;max-width:640px;margin:0 auto;width:100%;">
          <div class="card-surface" style="text-align:center;padding:34px;">
            <h2 style="margin:0 0 8px;">Loading Couple Portal...</h2>
            <p style="margin:0;color:var(--ink-soft);">Verifying your portal link securely.</p>
          </div>
        </div>
      </div>
    `;
  }

  if (!portal) {
    return `
      <div class="app-shell couple-view-shell" style="height:auto;min-height:100vh;overflow:visible;">
        <header class="topbar couple-portal-topbar">
          <div aria-hidden="true"></div>
          <button type="button" id="cv-logo-btn" class="couple-topbar-logo-btn" aria-label="Go to WedHub">${brandLogo('nav')}</button>
          <div class="couple-topbar-right">${renderThemeToggleBtn()}</div>
        </header>
        <div style="padding:32px;max-width:640px;margin:0 auto;width:100%;">
          <div class="card-surface" style="text-align:center;padding:34px;">
            <h2 style="margin:0 0 8px;">No Couple Portal Found</h2>
            <p style="margin:0 0 16px;color:var(--ink-soft);">Ask your photographer or filmmaker for your Couple Portal link.</p>
            <button type="button" class="btn-pill-dark btn-sm" id="back-from-couple-view">${isAuthenticated ? 'Go to Home' : 'Go to WedHub'}</button>
          </div>
        </div>
      </div>
    `;
  }

  const isUnlocked = unlockedCoupleSlugs.includes(portal.slug);

  if (!isUnlocked) {
    return `
      <div class="app-shell couple-view-shell" style="height:auto;min-height:100vh;overflow:visible;">
        <header class="topbar couple-portal-topbar">
          <div aria-hidden="true"></div>
          <button type="button" id="cv-logo-btn" class="couple-topbar-logo-btn" aria-label="Go to WedHub">${brandLogo('nav')}</button>
          <div class="couple-topbar-right">${renderThemeToggleBtn()}</div>
        </header>
        <div style="padding:24px 28px 60px;max-width:720px;margin:0 auto;width:100%;">
          <div class="pin-gate-card">
            <h1 style="margin:0 0 6px;font-size:26px;font-weight:700;">${escapeHtml(portal.coupleNames)}</h1>
            <p style="margin:0 0 18px;font-size:13px;color:var(--ink-soft);">${portal.clientName ? `Music wishlist by ${escapeHtml(portal.clientName)}. ` : ''}Enter your 4-digit PIN.</p>
            <form id="couple-pin-form">
              <input class="field-input" id="couple-pin-input" maxlength="4" placeholder="••••" style="text-align:center;font-size:24px;font-weight:800;letter-spacing:0.35em;max-width:190px;margin:0 auto 14px;" required />
              <div>
                <button type="submit" class="btn-pill-dark">Unlock Portal</button>
              </div>
            </form>
          </div>
        </div>
      </div>
    `;
  }

  const proposed = (portal.proposedTracks || [])
    .map((item) => ({ ...item, track: tracks.find((t) => t.id === item.trackId) }))
    .filter((item) => item.track && (item.track.contentType || 'music') !== 'sfx');
  const noteByTrackId = new Map();
  (portal.proposedTracks || []).forEach((p) => {
    if (p.trackId && p.note) noteByTrackId.set(p.trackId, p.note);
  });
  const wishlistTracks = portal.wishlistTrackIds
    .map((id) => tracks.find((t) => t.id === id))
    .filter((t) => t && (t.contentType || 'music') !== 'sfx');

  const isRemoteGuestMode = !isAuthenticated;
  const taxEventNames = Array.from(new Set((taxonomies.events || []).map((ev) => String(ev?.id || '').trim()).filter(Boolean)));
  const eventSelectOptions = taxEventNames.length ? taxEventNames : COUPLE_DEFAULT_EVENTS;
  const defaultEventId = eventSelectOptions[0] || 'General';
  if (coupleCustomDraft.portalSlug !== portal.slug) {
    coupleCustomDraft = {
      portalSlug: portal.slug,
      url: '',
      title: '',
      artist: '',
      event: defaultEventId,
      note: '',
      autofillHint: '',
      manualTitle: false
    };
  } else if (!coupleCustomDraft.event) {
    coupleCustomDraft.event = defaultEventId;
  }

  // Default catalog matches portal.catalogStyle when search & filters are empty; search accesses all Music tracks (never SFX)
  const portalStyle = portal.catalogStyle || 'western';
  const q = coupleSearchText.trim().toLowerCase();
  const parsedQ = q ? parseSearchQuery(q) : null;
  const activeCount = isRemoteGuestMode ? 0 : countCoupleActiveFilters();
  let visibleCatalog = [];
  let remainingCount = 0;
  let totalCatalogCount = 0;
  let filterOpts = { sections: [], byKey: {} };

  if (isRemoteGuestMode) {
    if (cvRemoteState.slug !== portal.slug) {
      resetCvRemoteState(portal.slug);
    }
    visibleCatalog = cvRemoteState.tracks;
    totalCatalogCount = cvRemoteState.total;
    remainingCount = cvRemoteState.hasMore ? Math.max(0, cvRemoteState.total - cvRemoteState.tracks.length) : 0;
  } else {
    const coupleSig = buildShuffleSignature('couple', {
      focus: portalStyle,
      filters: coupleFilters,
      query: `${portal.slug || ''}:${q}`
    });
    const seed = coupleCatalogSeedManager.getSeedForSignature(coupleSig);

    const portalMusicTracks = (tracks || []).filter((t) => (t.contentType || 'music') !== 'sfx');
    const styleBaseTracks = q ? portalMusicTracks : portalMusicTracks.filter((t) => matchesStyle(t.catalogStyle, portalStyle));
    filterOpts = buildExploreFilterOptions(
      styleBaseTracks.length ? styleBaseTracks : portalMusicTracks,
      taxonomies,
      filterSections,
      'music',
      { catalogFocus: portalStyle }
    );
    const visibleFilterKeys = new Set(filterOpts.sections.map((s) => s.key));
    const filteredCatalog = sortTracksWithTieredShuffle(
      filterExploreTracks(styleBaseTracks, coupleFilters, q, [], { visibleFilterKeys }),
      {
        seed,
        parsedQuery: parsedQ,
        selectedLanguages: coupleFilters.language
      }
    );

    visibleCatalog = filteredCatalog.slice(0, coupleCatalogVisible);
    totalCatalogCount = filteredCatalog.length;
    remainingCount = Math.max(0, filteredCatalog.length - coupleCatalogVisible);
  }
  const cleanClientName = String(portal.clientName || '').trim();
  const portalHeading = cleanClientName
    ? `${cleanClientName} · ${portal.coupleNames} · Music Wishlist`
    : `${portal.coupleNames} · Music Wishlist`;
  const coupleNpHtml =
    nowPlayingTrackId && !isMobileInlineViewport()
      ? renderNowPlayingPanelHtml({ couplePortal: portal })
      : '';
  const hasCoupleNp = Boolean(coupleNpHtml && coupleNpHtml.trim());

  return `
    <div class="app-shell couple-view-shell">
      <header class="topbar couple-portal-topbar">
        <div aria-hidden="true"></div>
        <button type="button" id="cv-logo-btn" class="couple-topbar-logo-btn" aria-label="Go to WedHub">${brandLogo('nav')}</button>
        <div class="couple-topbar-right">
          ${renderThemeToggleBtn()}
          ${
            couplePortals.length > 1 && isAuthenticated
              ? `<select class="filter-select" id="switch-couple-portal" style="width:auto;max-width:240px;">
                  ${couplePortals.map((p) => `<option value="${p.slug}" ${p.slug === portal.slug ? 'selected' : ''}>${escapeHtml(p.coupleNames)}${p.pin && p.pin !== '****' ? ` (PIN: ${escapeHtml(p.pin)})` : ''}</option>`).join('')}
                </select>`
              : ''
          }
        </div>
      </header>

      <div class="app-body couple-view-body ${hasCoupleNp ? 'has-now-playing' : ''}">
        <div class="workspace-stage">
          <main class="main-content">
            <div class="card-surface" style="margin-bottom:20px;">
              <div>
                <h1 style="margin:0 0 4px;font-size:22px;font-weight:700;">${escapeHtml(portalHeading)}</h1>
                <p style="margin:0;font-size:13.5px;color:var(--ink-soft);">${escapeHtml(portal.editorMessage)}</p>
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
                              ${renderTrackSublineHtml(item.track)}
                            </div>
                          </div>
                          <div class="track-row-right">
                            ${
                              portal.readOnly
                                ? `<span class="inline-meta-muted">${item.status === 'approved' ? 'Approved' : item.status === 'rejected' ? 'Declined' : 'Suggested'}</span>`
                                : `<button type="button" class="${item.status === 'approved' ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'} cv-respond-btn" data-track-id="${item.trackId}" data-status="approved">Approve ✓</button>
                                   <button type="button" class="${item.status === 'rejected' ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'} cv-respond-btn" data-track-id="${item.trackId}" data-status="rejected">Decline ✕</button>`
                            }
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              </div>`
                : ''
            }

            <div class="grid-2" style="margin-bottom:24px;${portal.readOnly ? 'display:block;' : 'align-items:start;'}">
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
                                ${
                                  portal.readOnly
                                    ? ''
                                    : `<button type="button" class="btn-pill-outline btn-sm couple-wish-remove" data-track-id="${t.id}">Remove</button>`
                                }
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

              ${
                portal.readOnly
                  ? ''
                  : `
              <div class="card-surface">
                <h3 style="margin:0 0 10px;font-size:15px;font-weight:700;">Add Your Own Song Link (YouTube / SoundCloud / Spotify)</h3>
                <form id="couple-custom-link-form">
                  <div style="margin-bottom:8px;">
                    <input class="field-input" id="cl-url" type="url" value="${escapeHtml(coupleCustomDraft.url || '')}" placeholder="Paste YouTube, SoundCloud, or Spotify link (title &amp; artist auto-fill)..." required />
                    <div id="cl-autofill-hint" style="font-size:11px;color:var(--ink-soft);margin-top:4px;min-height:15px;">${escapeHtml(coupleCustomDraft.autofillHint || '')}</div>
                  </div>
                  <div class="grid-2" style="gap:8px;">
                    <input class="field-input" id="cl-title" value="${escapeHtml(coupleCustomDraft.title || '')}" placeholder="Song name" required />
                    <input class="field-input" id="cl-artist" value="${escapeHtml(coupleCustomDraft.artist || '')}" placeholder="Artist (optional)" />
                  </div>
                  <div class="grid-2" style="gap:8px;margin-top:8px;">
                    <select class="field-select" id="cl-event">
                      ${eventSelectOptions
                        .map((evName) => `<option value="${escapeHtml(evName)}" ${coupleCustomDraft.event === evName ? 'selected' : ''}>${escapeHtml(evName)}</option>`)
                        .join('')}
                    </select>
                    <input class="field-input" id="cl-note" value="${escapeHtml(coupleCustomDraft.note || '')}" placeholder="Where should we use it?" />
                  </div>
                  <div style="display:flex;justify-content:flex-end;margin-top:10px;">
                    <button type="submit" id="cl-submit-btn" class="btn-pill-dark btn-sm">Add to Wishlist</button>
                  </div>
                </form>
              </div>`
              }
            </div>

            <!-- Explore Music section (Music only — SFX excluded) -->
            <div id="couple-explore-section">
              <div class="section-header" style="margin-bottom:14px;flex-wrap:wrap;gap:12px;">
                <div>
                  <h2 class="section-title" style="font-size:18px;">Explore Music</h2>
                  <div style="font-size:12.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
                    ${isRemoteGuestMode && cvRemoteState.loading && !cvRemoteState.loadedOnce ? 'Loading songs...' : `${totalCatalogCount} song${totalCatalogCount === 1 ? '' : 's'}`}
                    ${activeCount > 0 ? `· ${activeCount} filter${activeCount > 1 ? 's' : ''} active` : ''}
                  </div>
                </div>
                <div class="couple-explore-controls">
                  <div class="search-pill-wrap couple-explore-search-wrap">
                    ${icons.search}
                    <input
                      class="search-pill-input"
                      id="couple-catalogue-search"
                      type="text"
                      placeholder="${isRemoteGuestMode ? 'Search songs or artists...' : 'Search songs, artists, moods, or events...'}"
                      value="${escapeHtml(coupleSearchText)}"
                    />
                    ${coupleSearchText ? `<button type="button" class="search-clear-btn" id="clear-cv-search" aria-label="Clear search">✕</button>` : ''}
                  </div>
                  ${activeCount > 0 || q ? `<button type="button" class="btn-pill-outline btn-sm" id="cv-clear-all-filters">Clear</button>` : ''}
                  ${
                    isRemoteGuestMode
                      ? ''
                      : `<button type="button" class="${coupleFiltersOpen || activeCount > 0 ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'}" id="toggle-cv-filters">
                          ${icons.filter}
                          <span>Filters${activeCount > 0 ? ` (${activeCount})` : ''}</span>
                        </button>`
                  }
                </div>
              </div>

              ${
                !isRemoteGuestMode && coupleFiltersOpen
                  ? `
                <div class="filter-panel">
                  ${renderExploreFilterGridHtml(coupleFilters, filterOpts, { idPrefix: 'cv-flt', includeLiked: false, langMenuOpen: cvLangMenuOpen })}
                </div>`
                  : ''
              }

              <div class="track-list" id="couple-catalogue-list">
                ${
                  isRemoteGuestMode && cvRemoteState.error
                    ? `
                  <div class="card-surface" style="text-align:center;padding:28px;">
                    <div style="font-weight:700;font-size:14px;margin-bottom:6px;">${escapeHtml(cvRemoteState.error)}</div>
                    <button type="button" class="btn-pill-outline btn-sm" id="cv-retry-remote-search">Retry</button>
                  </div>`
                    : isRemoteGuestMode && cvRemoteState.loading && !visibleCatalog.length
                    ? `<div class="card-surface" style="text-align:center;padding:30px;font-size:13px;color:var(--ink-soft);">Loading songs...</div>`
                    : visibleCatalog.length === 0
                    ? `
                  <div class="card-surface" style="text-align:center;padding:34px;">
                    <div style="font-weight:700;font-size:15px;margin-bottom:6px;">
                      ${!q && totalCatalogCount === 0 ? 'No songs in the catalogue yet' : 'No songs match that search'}
                    </div>
                    <div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">
                      ${!q && totalCatalogCount === 0 ? 'Paste your favorite YouTube, Spotify, or SoundCloud link above.' : 'Try clearing a filter or searching another song or artist.'}
                    </div>
                    ${activeCount > 0 || q ? `<button type="button" class="btn-pill-dark btn-sm" id="cv-empty-clear-filters">Reset</button>` : ''}
                  </div>`
                    : `${visibleCatalog.map((t) => renderCoupleTrackRow(t, portal, { readOnly: Boolean(portal.readOnly) })).join('')}
                       ${
                         isRemoteGuestMode
                           ? cvRemoteState.hasMore
                             ? `<div style="text-align:center;margin-top:14px;">
                                  <button type="button" class="btn-pill-outline btn-sm" id="cv-view-more-btn" ${cvRemoteState.loading ? 'disabled' : ''}>
                                    ${cvRemoteState.loading ? 'Loading...' : `View More${remainingCount > 0 ? ` (${remainingCount} remaining)` : ''}`}
                                  </button>
                                </div>`
                             : ''
                           : remainingCount > 0
                           ? `<div style="text-align:center;margin-top:14px;">
                                <button type="button" class="btn-pill-outline btn-sm" id="cv-view-more-btn">View More (${remainingCount} remaining)</button>
                              </div>`
                           : ''
                       }`
                }
              </div>
            </div>
          </main>

          <aside class="now-playing-host" id="couple-now-playing-slot" style="display:${hasCoupleNp ? 'block' : 'none'};">
            ${hasCoupleNp ? coupleNpHtml : ''}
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
    const goHome = Boolean(store.state.isAuthenticated && !store.state.needsOnboarding);
    store.navigate(goHome ? 'home' : 'landing');
  });

  document.getElementById('switch-couple-portal')?.addEventListener('change', (e) => {
    coupleCatalogVisible = 20;
    cleanupNowPlayingEmbeds();
    store.closeNowPlaying();
    const nextSlug = e.target.value;
    const nextUrl = nextSlug.includes('/') ? `/${nextSlug}` : `/#couple/${nextSlug}`;
    window.history.replaceState({}, '', nextUrl);
    store.navigate('couple-view', { coupleSlug: nextSlug });
    store.loadPublicCouplePortal(nextSlug);
  });

  document.getElementById('back-from-couple-view')?.addEventListener('click', () => {
    cleanupNowPlayingEmbeds();
    store.closeNowPlaying();
    const goHome = Boolean(store.state.isAuthenticated && !store.state.needsOnboarding);
    store.navigate(goHome ? 'home' : 'landing');
  });

  if (!portal) return;

  const isRemoteGuestMode = !store.state.isAuthenticated;
  const isUnlocked = store.state.unlockedCoupleSlugs.includes(portal.slug);

  if (isRemoteGuestMode && isUnlocked && (!cvRemoteState.loadedOnce || cvRemoteState.slug !== portal.slug) && !cvRemoteState.loading) {
    runCoupleRemoteSearch(portal.slug, { query: coupleSearchText.trim(), offset: 0, append: false });
  }

  document.getElementById('cv-retry-remote-search')?.addEventListener('click', () => {
    runCoupleRemoteSearch(portal.slug, { query: coupleSearchText.trim(), offset: 0, append: false });
  });

  document.getElementById('couple-pin-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    resetCvRemoteState(portal.slug);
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

  // Right-side Now Playing Panel bindings in Couple View (desktop) + inline tracking (mobile)
  document.querySelectorAll('[data-cv-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rememberMobileRowInteraction(btn);
      store.togglePlayPauseTrack(btn.dataset.cvPlay);
    });
  });

  document.querySelectorAll('[data-cv-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rememberMobileRowInteraction(btn);
      store.openNowPlaying(btn.dataset.cvOpen, 'auto');
    });
  });

  if (store.state.nowPlayingTrackId && !isMobileInlineViewport()) {
    bindNowPlayingEvents({ couplePortal: portal });
  }

  const syncDraftFields = () => {
    coupleCustomDraft.portalSlug = portal.slug;
    const u = document.getElementById('cl-url');
    const t = document.getElementById('cl-title');
    const a = document.getElementById('cl-artist');
    const ev = document.getElementById('cl-event');
    const n = document.getElementById('cl-note');
    if (u) coupleCustomDraft.url = u.value;
    if (t) coupleCustomDraft.title = t.value;
    if (a) coupleCustomDraft.artist = a.value;
    if (ev) coupleCustomDraft.event = ev.value;
    if (n) coupleCustomDraft.note = n.value;
  };

  document.getElementById('cl-url')?.addEventListener('input', (e) => {
    coupleCustomDraft.portalSlug = portal.slug;
    coupleCustomDraft.url = e.target.value;
    coupleCustomDraft.manualTitle = false;
  });
  document.getElementById('cl-title')?.addEventListener('input', (e) => {
    coupleCustomDraft.portalSlug = portal.slug;
    coupleCustomDraft.title = e.target.value;
    coupleCustomDraft.manualTitle = Boolean(e.target.value.trim());
  });
  document.getElementById('cl-artist')?.addEventListener('input', (e) => {
    coupleCustomDraft.portalSlug = portal.slug;
    coupleCustomDraft.artist = e.target.value;
  });
  document.getElementById('cl-event')?.addEventListener('change', (e) => {
    coupleCustomDraft.portalSlug = portal.slug;
    coupleCustomDraft.event = e.target.value;
  });
  document.getElementById('cl-note')?.addEventListener('input', (e) => {
    coupleCustomDraft.portalSlug = portal.slug;
    coupleCustomDraft.note = e.target.value;
  });

  const runCoupleAutoFill = async () => {
    syncDraftFields();
    const url = (coupleCustomDraft.url || '').trim();
    if (!url || !/^https?:\/\//i.test(url)) return;
    const seq = ++coupleAutofillSeq;
    const hint = document.getElementById('cl-autofill-hint');
    coupleCustomDraft.autofillHint = 'Reading song details...';
    if (hint) hint.textContent = coupleCustomDraft.autofillHint;
    const meta = await fetchTrackMetadata(url);
    if (seq !== coupleAutofillSeq || (coupleCustomDraft.url || '').trim() !== url) return;
    couplePendingMeta = meta;
    const titleEl = document.getElementById('cl-title');
    const artistEl = document.getElementById('cl-artist');
    if (meta.title) {
      if (!coupleCustomDraft.manualTitle || !coupleCustomDraft.title.trim()) {
        coupleCustomDraft.title = meta.title;
        if (titleEl) titleEl.value = meta.title;
      }
      if (meta.artist && !coupleCustomDraft.artist.trim()) {
        coupleCustomDraft.artist = meta.artist;
        if (artistEl) artistEl.value = meta.artist;
      }
      coupleCustomDraft.autofillHint = `Prefilled "${meta.title}"`;
      if (hint) hint.textContent = coupleCustomDraft.autofillHint;
    } else {
      coupleCustomDraft.autofillHint = 'Could not read details from link — type the song name manually.';
      if (hint) hint.textContent = coupleCustomDraft.autofillHint;
    }
  };

  document.getElementById('cl-url')?.addEventListener('paste', () => {
    setTimeout(runCoupleAutoFill, 20);
  });
  document.getElementById('cl-url')?.addEventListener('change', runCoupleAutoFill);

  document.getElementById('couple-custom-link-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    syncDraftFields();
    const submitBtn = document.getElementById('cl-submit-btn') || e.target.querySelector('button[type="submit"]');
    if (submitBtn?.disabled) return;
    const url = (coupleCustomDraft.url || '').trim();
    const title = (coupleCustomDraft.title || '').trim();
    const artist = (coupleCustomDraft.artist || '').trim();
    const prevBtnText = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Adding...';
    }
    try {
      if (!couplePendingMeta && /^https?:\/\//i.test(url)) {
        couplePendingMeta = await fetchTrackMetadata(url);
      }
      const mergedMeta = {
        ...(couplePendingMeta || {}),
        artist: artist || couplePendingMeta?.artist || ''
      };
      const res = await store.addCoupleCustomLink(portal.slug, {
        title: title || couplePendingMeta?.title || 'Custom Song',
        url,
        event: coupleCustomDraft.event || document.getElementById('cl-event')?.value || 'General',
        note: coupleCustomDraft.note || '',
        meta: mergedMeta
      });
      if (res?.ok) {
        couplePendingMeta = null;
        coupleCustomDraft = {
          portalSlug: portal.slug,
          url: '',
          title: '',
          artist: '',
          event: store.state.taxonomies?.events?.[0]?.id || 'General',
          note: '',
          autofillHint: '',
          manualTitle: false
        };
        store.notify();
      }
    } finally {
      if (submitBtn && submitBtn.isConnected) {
        submitBtn.disabled = false;
        submitBtn.textContent = prevBtnText;
      }
    }
  });

  document.querySelectorAll('#couple-catalogue-list [data-lang-tooltip]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (el.dataset.langTooltip) {
        store.toast(`Languages: ${el.dataset.langTooltip}`);
      }
    });
  });

  document.getElementById('toggle-cv-filters')?.addEventListener('click', () => {
    cvLangMenuOpen = false;
    coupleFiltersOpen = !coupleFiltersOpen;
    store.notify();
  });

  if (!cvOutsideLangBound && typeof document !== 'undefined') {
    cvOutsideLangBound = true;
    document.addEventListener('click', (e) => {
      if (e.target.closest('#cv-flt-language-dropdown')) return;
      if (cvLangMenuOpen) {
        cvLangMenuOpen = false;
        const dd = document.getElementById('cv-flt-language-dropdown');
        if (dd) {
          dd.classList.remove('is-open');
          dd.querySelector('.filter-lang-trigger')?.setAttribute('aria-expanded', 'false');
        }
      }
    });
  }

  const cvLangDd = document.getElementById('cv-flt-language-dropdown');
  if (cvLangDd) {
    cvLangDd.querySelector('.filter-lang-trigger')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      cvLangMenuOpen = !cvLangMenuOpen;
      cvLangDd.classList.toggle('is-open', cvLangMenuOpen);
      cvLangDd.querySelector('.filter-lang-trigger')?.setAttribute('aria-expanded', cvLangMenuOpen ? 'true' : 'false');
    });
    cvLangDd.querySelectorAll('.filter-lang-checkbox').forEach((chk) => {
      chk.addEventListener('change', () => {
        const nextLangs = Array.from(cvLangDd.querySelectorAll('.filter-lang-checkbox:checked'))
          .map((el) => el.value.trim())
          .filter(Boolean);
        cvLangMenuOpen = true;
        coupleFilters = { ...coupleFilters, language: nextLangs };
        coupleCatalogVisible = 20;
        store.notify();
      });
    });
    cvLangDd.querySelector('.filter-lang-clear-btn')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      cvLangMenuOpen = false;
      coupleFilters = { ...coupleFilters, language: [] };
      coupleCatalogVisible = 20;
      store.notify();
    });
  }

  document.querySelectorAll('#couple-explore-section .filter-panel select[data-filter-key]').forEach((el) => {
    el.addEventListener('change', (e) => {
      const key = el.dataset.filterKey;
      if (!key) return;
      coupleFilters = { ...coupleFilters, [key]: e.target.value };
      coupleCatalogVisible = 20;
      store.notify();
    });
  });

  document.getElementById('cv-clear-all-filters')?.addEventListener('click', () => {
    cvLangMenuOpen = false;
    coupleSearchText = '';
    coupleFilters = emptyCoupleFilters();
    coupleCatalogVisible = 20;
    if (isRemoteGuestMode) {
      runCoupleRemoteSearch(portal.slug, { query: '', offset: 0, append: false });
      return;
    }
    store.notify();
  });
  document.getElementById('cv-empty-clear-filters')?.addEventListener('click', () => {
    cvLangMenuOpen = false;
    coupleSearchText = '';
    coupleFilters = emptyCoupleFilters();
    coupleCatalogVisible = 20;
    if (isRemoteGuestMode) {
      runCoupleRemoteSearch(portal.slug, { query: '', offset: 0, append: false });
      return;
    }
    store.notify();
  });
  document.getElementById('clear-cv-search')?.addEventListener('click', () => {
    coupleSearchText = '';
    coupleCatalogVisible = 20;
    if (isRemoteGuestMode) {
      runCoupleRemoteSearch(portal.slug, { query: '', offset: 0, append: false });
      return;
    }
    store.notify();
  });

  document.getElementById('couple-catalogue-search')?.addEventListener('input', (e) => {
    const val = e.target.value;
    coupleSearchText = val;
    coupleCatalogVisible = 20;
    if (isRemoteGuestMode) {
      if (cvRemoteDebounceTimer) clearTimeout(cvRemoteDebounceTimer);
      cvRemoteDebounceTimer = setTimeout(() => {
        runCoupleRemoteSearch(portal.slug, { query: val.trim(), offset: 0, append: false });
      }, 300);
      return;
    }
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
    if (isRemoteGuestMode) {
      if (cvRemoteState.loading || !cvRemoteState.hasMore) return;
      runCoupleRemoteSearch(portal.slug, {
        query: cvRemoteState.query,
        offset: cvRemoteState.offset,
        append: true
      });
      return;
    }
    coupleCatalogVisible += 20;
    store.notify();
  });
}
