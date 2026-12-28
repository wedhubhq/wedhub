import { openAccountModal } from '../components/modals.js';
import { escapeHtml, renderTrackRow } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { normalizeFilterSections } from '../services/supabaseSync.js';
import { icons } from '../utils/icons.js';
import { renderRequestSongInlinePrompt } from '../utils/songRequest.js';
import { renderTrackListSkeletonHtml } from './home.js';
import {
  buildShuffleSignature,
  createRepeatVisitSeedManager,
  getLanguageMatchScore as sharedGetLanguageMatchScore,
  getReleaseYearBuckets,
  getTrackLengthBucket,
  matchesExactTag,
  matchesReleaseYearBucket,
  matchesTrackSearch,
  normalizeEventLabel,
  normalizeLanguages,
  normalizeLengthBucketLabel,
  normalizeVocalTypeValue,
  parseSearchQuery,
  seededRank as sharedSeededRank,
  sortTracksWithTieredShuffle,
  splitMultiValue
} from '../utils/searchMatcher.js';

let exploreVisibleLimit = 20;
let exploreLangMenuOpen = false;
let outsideFilterLangClickBound = false;

const exploreSeedManager = createRepeatVisitSeedManager({
  storageKey: 'wedhub_explore_shuffle_seeds_v1'
});

// Remote RPC state for non-curators (curators keep direct in-memory reads)
let exploreRemoteState = {
  key: '',
  tracks: [],
  total: 0,
  offset: 0,
  hasMore: false,
  loading: false,
  error: '',
  lastParams: null
};
let exploreRemoteSeq = 0;
let exploreRemoteDebounceTimer = null;

function fetchExploreRemotePage(key, params, { append = false, debounce = false } = {}) {
  const seq = ++exploreRemoteSeq;
  if (exploreRemoteDebounceTimer) {
    clearTimeout(exploreRemoteDebounceTimer);
    exploreRemoteDebounceTimer = null;
  }
  exploreRemoteState = {
    ...exploreRemoteState,
    key,
    tracks: append ? exploreRemoteState.tracks : [],
    offset: append ? exploreRemoteState.offset : 0,
    loading: true,
    error: '',
    lastParams: params
  };
  const execute = () => {
    store.searchCatalogTracks(params).then((res) => {
      if (seq !== exploreRemoteSeq || exploreRemoteState.key !== key) return;
      if (!res?.ok) {
        exploreRemoteState = {
          ...exploreRemoteState,
          loading: false,
          error: res?.error || 'Could not load catalog tracks.'
        };
        store.notify({ backgroundSync: true });
        return;
      }
      const nextTracks = append ? [...exploreRemoteState.tracks] : [];
      const seen = new Set(nextTracks.map((t) => t.id));
      (res.tracks || []).forEach((t) => {
        if (t?.id && !seen.has(t.id)) {
          seen.add(t.id);
          nextTracks.push(t);
        }
      });
      exploreRemoteState = {
        key,
        tracks: nextTracks,
        total: typeof res.total === 'number' ? res.total : nextTracks.length,
        offset: Number(params.offset || 0) + (res.tracks?.length || 0),
        hasMore: Boolean(res.hasMore),
        loading: false,
        error: '',
        lastParams: params
      };
      store.notify({ backgroundSync: true });
    });
  };
  if (debounce) {
    exploreRemoteDebounceTimer = setTimeout(execute, 250);
  } else {
    execute();
  }
}

export function resetExplorePagination() {
  exploreVisibleLimit = 20;
}

export function reseedExploreOrder() {
  exploreSeedManager.reseedActive();
  exploreVisibleLimit = 20;
}

export function getExploreSessionSeed() {
  return exploreSeedManager.getActiveSeed();
}

export function seededRank(seed, trackId) {
  return sharedSeededRank(seed, trackId);
}

function matchesFocusFilter(track, focus) {
  if (focus === 'both') return true;
  const style = track?.catalogStyle || 'both';
  if (style === 'both') return true;
  return style === (focus === 'south_asian' ? 'south_asian' : 'western');
}

const LEGACY_FEEL_SYNONYMS = {
  happy: 'happy / joyful',
  soulful: 'soulful / intimate',
  upbeat: 'energetic / party',
  grand: 'cinematic / epic',
  cinematic: 'cinematic / epic'
};

const LEGACY_GENRE_SYNONYMS = {
  acoustic: 'acoustic / unplugged',
  'indie / acoustic': 'acoustic / unplugged',
  'electronic / edm': 'electronic / house',
  ambient: 'ambient / minimal',
  'orchestral / ambient': 'ambient / minimal',
  'traditional / folk': 'folk / traditional',
  jazz: 'jazz / vintage',
  rock: 'rock / alternative',
  'indie rock': 'indie',
  'pop / soul': 'pop'
};

function matchesMultiFilterValue(rawVal, targetVal, synonymMap = null, valueNormalizer = null) {
  const targetClean = valueNormalizer ? valueNormalizer(targetVal) : targetVal;
  const targetLower = String(targetClean ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!targetLower) return true;
  return splitMultiValue(rawVal).some((v) => {
    const cleanV = valueNormalizer ? valueNormalizer(v) : v;
    const lowerV = String(cleanV ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (lowerV === targetLower) return true;
    return Boolean(synonymMap && synonymMap[lowerV] === targetLower);
  });
}

const BUILTIN_FILTER_MATCHERS = {
  sfxCategory: (t, val) => t.sfxCategory === val,
  hiddenTags: (t, val) => matchesExactTag(t.hiddenTags, val),
  tags: (t, val) => matchesExactTag(t.hiddenTags, val),
  keywords: (t, val) => matchesExactTag(t.hiddenTags, val),
  event: (t, val) => matchesMultiFilterValue(t.events?.length ? t.events : t.event, val, null, normalizeEventLabel),
  feel: (t, val) => matchesMultiFilterValue(t.feels?.length ? t.feels : t.feel, val, LEGACY_FEEL_SYNONYMS),
  language: (t, val) => {
    const selected = normalizeLanguages(val).map((v) => v.toLowerCase());
    if (!selected.length) return true;
    const trackLangs = normalizeLanguages(t.languages?.length ? t.languages : t.language).map((v) => v.toLowerCase());
    return selected.some((sel) => trackLangs.includes(sel));
  },
  source: (t, val) => t.source === val,
  releaseYear: (t, val) => t.contentType !== 'sfx' && matchesReleaseYearBucket(t.releaseYear, val),
  genre: (t, val) => matchesMultiFilterValue(t.genres?.length ? t.genres : t.genre, val, LEGACY_GENRE_SYNONYMS),
  pace: (t, val) => t.pace === val,
  vocalType: (t, val) => normalizeVocalTypeValue(t.vocalType || '') === normalizeVocalTypeValue(val),
  lengthBucket: (t, val) => {
    const bucket = normalizeLengthBucketLabel(getTrackLengthBucket(t));
    const target = normalizeLengthBucketLabel(val);
    return Boolean(bucket && target && bucket === target);
  }
};

export function buildExploreFilterOptions(
  tracks,
  taxonomies = {},
  filterSections = null,
  contentType = 'music',
  { catalogFocus = 'both' } = {}
) {
  const rawSections = Array.isArray(filterSections) && filterSections.length
    ? normalizeFilterSections(filterSections, taxonomies).filter(
        (s) => s.contentType === contentType && s.isVisible !== false
      )
    : store.getFilterSections(contentType, { visibleOnly: true });

  const sections = rawSections.filter((s) => s.key !== 'catalogStyle' && s.key !== 'weddingFocus');
  const allTaxEvents = Array.isArray(taxonomies?.events) ? taxonomies.events : [];
  const matchingTaxEvents = allTaxEvents.filter((ev) => {
    if (catalogFocus === 'both') return true;
    const style = ev?.catalogStyle || 'both';
    return style === 'both' || style === (catalogFocus === 'south_asian' ? 'south_asian' : 'western');
  });
  const allowedEventLower = new Set(
    matchingTaxEvents.map((e) => normalizeEventLabel(e?.id || '').toLowerCase()).filter(Boolean)
  );

  const byKey = {};
  sections.forEach((sec) => {
    const rawOpts = Array.isArray(sec.options) ? sec.options : [];
    const cleanOpts =
      sec.key === 'custom_vocal_gender'
        ? rawOpts.filter((o) => !/^n\/?a$/i.test(String(o || '')))
        : rawOpts;
    if (sec.key === 'event' && contentType === 'music') {
      const taxNames = matchingTaxEvents.map((e) => normalizeEventLabel(e.id)).filter(Boolean);
      const sourceNames = sec.id !== null && cleanOpts.length ? cleanOpts.map(normalizeEventLabel) : taxNames;
      const seenEv = new Set();
      const deduped = [];
      sourceNames.forEach((name) => {
        const lower = name.toLowerCase();
        if (!name || seenEv.has(lower)) return;
        if (catalogFocus !== 'both' && allowedEventLower.size > 0 && !allowedEventLower.has(lower)) return;
        seenEv.add(lower);
        deduped.push(name);
      });
      if (!deduped.length && taxNames.length) {
        taxNames.forEach((name) => {
          const lower = name.toLowerCase();
          if (name && !seenEv.has(lower)) {
            seenEv.add(lower);
            deduped.push(name);
          }
        });
      }
      byKey[sec.key] = deduped;
    } else if (sec.key === 'releaseYear' && contentType === 'music') {
      byKey[sec.key] = getReleaseYearBuckets();
    } else {
      byKey[sec.key] = cleanOpts;
    }
  });
  return { sections, byKey };
}

export function getLanguageMatchScore(track, selectedLanguages) {
  return sharedGetLanguageMatchScore(track, selectedLanguages);
}

export function filterExploreTracks(
  tracks,
  filters,
  q = '',
  likedTrackIds = [],
  { titleArtistOnly = false, visibleFilterKeys = null } = {}
) {
  const parsedQ = q ? parseSearchQuery(q) : null;
  return tracks.filter((t) => {
    for (const [key, val] of Object.entries(filters || {})) {
      const hasVal = Array.isArray(val) ? val.length > 0 : Boolean(val);
      if (!hasVal || key === 'likedOnly') continue;
      if (visibleFilterKeys && !visibleFilterKeys.has(key)) continue;
      const matcher = BUILTIN_FILTER_MATCHERS[key];
      if (matcher) {
        if (!matcher(t, val)) return false;
      } else {
        if (!matchesMultiFilterValue(t.customFilters?.[key], val)) return false;
      }
    }
    if (filters?.likedOnly && !likedTrackIds.includes(t.id)) return false;
    if (parsedQ && parsedQ.tokenGroups.length > 0) {
      if (!matchesTrackSearch(t, parsedQ, { titleArtistOnly })) return false;
    }
    return true;
  });
}

function formatLangTriggerSummary(selectedArr) {
  if (!selectedArr.length) return 'All';
  if (selectedArr.length <= 2) return selectedArr.join(', ');
  return `${selectedArr[0]}, ${selectedArr[1]} +${selectedArr.length - 2}`;
}

export function renderExploreFilterGridHtml(
  filters,
  filterConfig,
  { idPrefix = 'flt', includeLiked = true, disabled = false, langMenuOpen = false } = {}
) {
  const sections = filterConfig?.sections || [];
  const byKey = filterConfig?.byKey || {};

  return `
    <div class="filter-groups">
      ${sections
        .map((sec) => {
          const vals = byKey[sec.key] || sec.options || [];
          const currentVal = filters?.[sec.key] || '';
          if (sec.key === 'language') {
            const selectedArr = normalizeLanguages(currentVal);
            const selectedLower = new Set(selectedArr.map((v) => v.toLowerCase()));
            const mergedLangOpts = [...vals];
            selectedArr.forEach((v) => {
              if (!mergedLangOpts.some((o) => o.toLowerCase() === v.toLowerCase())) {
                mergedLangOpts.push(v);
              }
            });
            return `
              <div>
                <label class="filter-label">${escapeHtml(sec.label)}${disabled ? ` <span class="filter-lock-badge" aria-hidden="true">${icons.lock}</span>` : ''}</label>
                <div
                  class="multi-checklist-dropdown filter-lang-dropdown ${langMenuOpen && !disabled ? 'is-open' : ''} ${disabled ? 'is-filter-locked' : ''}"
                  id="${idPrefix}-language-dropdown"
                  data-filter-lang-dropdown="1"
                >
                  <button
                    type="button"
                    class="filter-select filter-lang-trigger multi-checklist-trigger ${selectedArr.length ? 'has-selection' : ''}"
                    aria-expanded="${langMenuOpen && !disabled ? 'true' : 'false'}"
                    title="${escapeHtml(selectedArr.join(', ') || 'All')}"
                    ${disabled ? 'disabled' : ''}
                  >
                    <span class="multi-checklist-trigger-text">${escapeHtml(formatLangTriggerSummary(selectedArr))}</span>
                  </button>
                  <div class="multi-checklist-menu filter-lang-menu" role="group" aria-label="${escapeHtml(sec.label)} options">
                    <div class="multi-checklist-grid">
                      ${mergedLangOpts
                        .map((val) => {
                          const checked = selectedLower.has(val.toLowerCase());
                          return `
                            <label class="multi-checklist-item ${checked ? 'is-checked' : ''}">
                              <input type="checkbox" class="filter-lang-checkbox" value="${escapeHtml(val)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
                              <span>${escapeHtml(val)}</span>
                            </label>
                          `;
                        })
                        .join('')}
                    </div>
                    <div class="multi-checklist-footer">
                      <span class="multi-checklist-count">${selectedArr.length ? `${selectedArr.length} selected` : 'All languages'}</span>
                      ${
                        selectedArr.length
                          ? `<button type="button" class="multi-checklist-clear-btn filter-lang-clear-btn">Clear</button>`
                          : `<span></span>`
                      }
                    </div>
                  </div>
                </div>
              </div>
            `;
          }
          return `
            <div>
              <label class="filter-label">${escapeHtml(sec.label)}${disabled ? ` <span class="filter-lock-badge" aria-hidden="true">${icons.lock}</span>` : ''}</label>
              <select class="filter-select ${currentVal ? 'has-selection' : ''} ${disabled ? 'is-filter-locked' : ''}" id="${idPrefix}-${escapeHtml(sec.key)}" data-filter-key="${escapeHtml(sec.key)}" ${disabled ? 'disabled' : ''}>
                <option value="">All</option>
                ${vals
                  .map((val) => {
                    const optVal = typeof val === 'object' && val !== null ? val.key : val;
                    const optLabel = typeof val === 'object' && val !== null ? val.label : val;
                    return `<option value="${escapeHtml(optVal)}" ${currentVal === optVal ? 'selected' : ''}>${escapeHtml(optLabel)}</option>`;
                  })
                  .join('')}
              </select>
            </div>
          `;
        })
        .join('')}
      ${
        includeLiked
          ? `
        <div style="display:flex;align-items:flex-end;">
          <label class="filter-liked-label" style="cursor:${disabled ? 'not-allowed' : 'pointer'};opacity:${disabled ? '0.55' : '1'};">
            <input type="checkbox" id="${idPrefix}-liked" ${filters.likedOnly ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
            Liked Only
          </label>
        </div>`
          : ''
      }
    </div>
  `;
}

export function renderExplorePage() {
  const {
    tracks,
    filters,
    searchQuery,
    likedTrackIds,
    exploreFiltersOpen,
    exploreContentType,
    taxonomies,
    filterSections,
    bundleLoaded
  } = store.state;
  const limits = store.getLimits();
  const isCurator = store.isCurator();
  const isFreeSearchOnly = Boolean(limits.searchTitleArtistOnly && !isCurator);
  const filtersLocked = Boolean(!limits.filtersAccess && !isCurator);
  const contentType = exploreContentType === 'sfx' ? 'sfx' : 'music';
  const isSfxView = contentType === 'sfx';
  const activeCount = store.countActiveFilters(filters, contentType);
  const q = searchQuery.trim().toLowerCase();
  const parsedQ = q ? parseSearchQuery(q) : null;
  const focus = store.getDiscoveryFocus();
  const focusLabel = focus === 'south_asian' ? 'Indian' : focus === 'western' ? 'Western' : 'All';
  const viewSignature = buildShuffleSignature('explore', {
    contentType,
    focus: isSfxView ? 'both' : focus,
    filters,
    query: q
  });
  const sessionSeed = exploreSeedManager.getSeedForSignature(viewSignature);

  const useRemote = !isCurator && Boolean(store.userId);
  const allOfContentType = (tracks || []).filter((t) =>
    isSfxView ? t.contentType === 'sfx' : (t.contentType || 'music') !== 'sfx'
  );
  const typeTracks = isSfxView
    ? allOfContentType
    : allOfContentType.filter((t) => matchesFocusFilter(t, focus));

  const filterOpts = buildExploreFilterOptions(typeTracks, taxonomies, filterSections, contentType, {
    catalogFocus: isSfxView ? 'both' : focus
  });
  const visibleFilterKeys = new Set(filterOpts.sections.map((s) => s.key));

  let sequenced = [];
  let visibleList = [];
  let totalCount = 0;
  let remaining = 0;
  let isRemoteLoading = false;
  let remoteError = '';

  if (useRemote && bundleLoaded) {
    const remoteKey = `${store.userId || ''}|${viewSignature}|${sessionSeed}`;
    const rpcFilters = filtersLocked ? {} : { ...filters };
    const likedOnlyFlag = !filtersLocked && Boolean(filters?.likedOnly);
    const baseParams = {
      query: q,
      contentType,
      focus: isSfxView ? 'both' : focus,
      filters: rpcFilters,
      likedOnly: likedOnlyFlag,
      limit: 20,
      offset: 0,
      seed: sessionSeed,
      sort: 'seeded'
    };
    if (exploreRemoteState.key !== remoteKey) {
      const prevQuery = exploreRemoteState.lastParams?.query ?? '';
      const isQueryOnlyChange =
        exploreRemoteState.lastParams &&
        prevQuery !== q &&
        exploreRemoteState.lastParams.contentType === baseParams.contentType &&
        exploreRemoteState.lastParams.focus === baseParams.focus;
      fetchExploreRemotePage(remoteKey, baseParams, { append: false, debounce: isQueryOnlyChange });
    }
    sequenced = exploreRemoteState.tracks;
    visibleList = exploreRemoteState.tracks;
    totalCount = exploreRemoteState.total;
    remaining = exploreRemoteState.hasMore ? Math.max(0, totalCount - visibleList.length) : 0;
    isRemoteLoading = exploreRemoteState.loading;
    remoteError = exploreRemoteState.error;
  } else if (!useRemote && bundleLoaded) {
    const filtered = filterExploreTracks(typeTracks, filters, q, likedTrackIds, {
      titleArtistOnly: isFreeSearchOnly,
      visibleFilterKeys
    });
    const selectedLangFilter = filters?.language;
    sequenced = sortTracksWithTieredShuffle(filtered, {
      seed: sessionSeed,
      parsedQuery: parsedQ,
      titleArtistOnly: isFreeSearchOnly,
      selectedLanguages: selectedLangFilter
    });
    visibleList = sequenced.slice(0, exploreVisibleLimit);
    totalCount = sequenced.length;
    remaining = Math.max(0, sequenced.length - exploreVisibleLimit);
  }
  const isInitialLoading = !bundleLoaded || (useRemote && isRemoteLoading && !visibleList.length);

  return `
    <div>
      <div class="section-header" style="margin-bottom:14px;flex-wrap:wrap;gap:12px;">
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
          <div>
            <h2 class="section-title" style="font-size:18px;">Explore</h2>
            <div style="font-size:12.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
              ${
                isInitialLoading
                  ? `Loading ${isSfxView ? 'SFX' : 'tracks'}...`
                  : useRemote
                  ? `${totalCount} ${isSfxView ? 'SFX' : 'tracks'}`
                  : `${sequenced.length} of ${typeTracks.length} ${isSfxView ? 'SFX' : 'tracks'}`
              }
              ${activeCount > 0 ? `· ${activeCount} filter${activeCount > 1 ? 's' : ''} active` : ''}
            </div>
          </div>
          <div class="segmented-tabs" role="tablist" aria-label="Content type">
            <button type="button" class="segmented-tab ${!isSfxView ? 'is-active' : ''}" data-explore-type="music">Music</button>
            <button type="button" class="segmented-tab ${isSfxView ? 'is-active' : ''}" data-explore-type="sfx">SFX</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <button type="button" class="btn-pill-outline shuffle-icon-btn" id="shuffle-explore-btn" title="Shuffle Explore order" aria-label="Shuffle Explore order">
            ${icons.shuffle}
          </button>
          ${activeCount > 0 || q ? `<button class="btn-pill-outline btn-sm" id="clear-all-filters">Clear</button>` : ''}
          <button class="${exploreFiltersOpen || activeCount > 0 ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'}" id="toggle-explore-filters" style="${filtersLocked ? 'opacity:0.72;' : ''}">
            ${filtersLocked ? icons.lock : icons.filter}
            <span>Filters${activeCount > 0 ? ` (${activeCount})` : ''}</span>
          </button>
        </div>
      </div>

      ${
        exploreFiltersOpen
          ? `
        <div class="filter-panel">
          ${
            filtersLocked
              ? `
            <div class="alert-banner alert-banner--info" style="margin-bottom:12px;">
              <div>
                <strong>${icons.lock} Solo (Basic):</strong> Explore filters are locked on Solo (Basic). Upgrade to <strong>Solo (Pro)</strong> or <strong>Studio Pro</strong> to filter ${isSfxView ? 'by SFX category &amp; platform' : 'by event, mood, genre &amp; tempo'}.
              </div>
              <button class="btn-pill-dark btn-sm" id="upgrade-filter-btn">Upgrade</button>
            </div>`
              : ''
          }
          ${renderExploreFilterGridHtml(filters, filterOpts, {
            idPrefix: 'flt',
            includeLiked: true,
            disabled: filtersLocked,
            langMenuOpen: exploreLangMenuOpen
          })}
        </div>`
          : ''
      }

      ${
        isFreeSearchOnly && q
          ? `
        <div class="alert-banner alert-banner--info" style="margin-bottom:12px;padding:9px 14px;font-size:12.5px;">
          <div><strong>Free Search:</strong> Matching by ${isSfxView ? 'Title only' : 'Song Title &amp; Artist only'}. Upgrade to Solo (Pro) to search ${isSfxView ? 'categories &amp; tags' : 'tags, events &amp; moods'}.</div>
          <button type="button" class="btn-pill-dark btn-sm" id="upgrade-search-btn">Upgrade</button>
        </div>`
          : ''
      }

      <div class="track-list">
        ${
          useRemote && remoteError
            ? `
          <div class="card-surface" style="text-align:center;padding:30px;">
            <div style="font-weight:700;font-size:14.5px;margin-bottom:8px;">${escapeHtml(remoteError)}</div>
            <button type="button" class="btn-pill-outline btn-sm" id="explore-retry-remote">Retry</button>
          </div>`
            : isInitialLoading
            ? renderTrackListSkeletonHtml(8)
            : !useRemote && typeTracks.length === 0
            ? `
          <div class="card-surface" style="text-align:center;padding:34px;">
            <div style="font-weight:700;font-size:15px;margin-bottom:6px;">${
              allOfContentType.length > 0 && !isSfxView && focus !== 'both'
                ? `No ${escapeHtml(focusLabel)} tracks available yet`
                : isCurator
                ? isSfxView
                  ? 'No SFX tracks yet'
                  : 'No tracks in the catalogue yet'
                : isSfxView
                ? 'No SFX tracks available yet.'
                : 'No music tracks available yet.'
            }</div>
            <div style="font-size:13px;color:var(--ink-soft);margin-bottom:12px;">
              ${
                allOfContentType.length > 0 && !isSfxView && focus !== 'both'
                  ? `Switch your discovery focus to All to browse all ${allOfContentType.length} tracks.`
                  : isCurator
                  ? `Head to Curator Console to add ${isSfxView ? 'SFX' : 'tracks'}.`
                  : isSfxView
                  ? 'Check back soon for new sound effects.'
                  : 'Check back soon for new wedding music.'
              }
            </div>
            ${
              allOfContentType.length > 0 && !isSfxView && focus !== 'both'
                ? `<button type="button" class="btn-pill-dark btn-sm" id="explore-search-all-fallback">No matches in ${escapeHtml(focusLabel)} — Search in All?</button>`
                : ''
            }
          </div>`
            : visibleList.length
            ? `<div class="track-list-header" aria-hidden="true">
                 <div class="track-list-header-left">
                   <span class="tlh-play">#</span>
                   <span class="tlh-title">Title · Details</span>
                 </div>
                 <div class="track-list-header-right">
                   <span class="tlh-time">Time</span>
                   <span class="tlh-actions">Actions</span>
                 </div>
               </div>
               ${visibleList.map((t) => renderTrackRow(t)).join('')}
               ${
                 useRemote
                   ? exploreRemoteState.hasMore
                     ? `<div style="text-align:center;margin-top:14px;">
                          <button type="button" class="btn-pill-outline btn-sm" id="explore-load-more" ${isRemoteLoading ? 'disabled' : ''}>
                            ${isRemoteLoading ? 'Loading...' : `View More${remaining > 0 ? ` (${remaining} remaining)` : ''}`}
                          </button>
                        </div>`
                     : ''
                   : remaining > 0
                   ? `<div style="text-align:center;margin-top:14px;">
                        <button type="button" class="btn-pill-outline btn-sm" id="explore-load-more">
                          View More (${remaining} remaining)
                        </button>
                      </div>`
                   : ''
               }`
            : `
          <div class="card-surface" style="text-align:center;padding:34px;">
            <div style="font-weight:700;font-size:15px;margin-bottom:6px;">No ${isSfxView ? 'SFX' : 'tracks'} match</div>
            <div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">
              ${
                isFreeSearchOnly && q
                  ? `Solo (Basic) search matches ${isSfxView ? 'Title only' : 'Song Title &amp; Artist only'}. Upgrade to Solo (Pro) to search ${isSfxView ? 'SFX categories &amp; tags' : 'tags, events, moods &amp; metadata'}.`
                  : 'Try clearing one of your active filters or search terms.'
              }
            </div>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
              ${
                !isSfxView && focus !== 'both'
                  ? `<button type="button" class="btn-pill-dark btn-sm" id="explore-search-all-fallback">No matches in ${escapeHtml(focusLabel)} — Search in All?</button>`
                  : ''
              }
              <button class="${!isSfxView && focus !== 'both' ? 'btn-pill-outline' : 'btn-pill-dark'} btn-sm" id="empty-clear-filters">Reset Filters</button>
              ${isFreeSearchOnly && q ? `<button class="btn-pill-outline btn-sm" id="empty-upgrade-search">Upgrade to Pro</button>` : ''}
            </div>
          </div>`
        }
        ${
          isInitialLoading
            ? ''
            : renderRequestSongInlinePrompt({
                count: useRemote ? totalCount : typeTracks.length === 0 ? 0 : sequenced.length,
                searchQuery
              })
        }
      </div>
    </div>
  `;
}

export function bindExploreEvents() {
  document.querySelectorAll('[data-explore-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetExplorePagination();
      store.setExploreContentType(btn.dataset.exploreType);
    });
  });

  document.getElementById('shuffle-explore-btn')?.addEventListener('click', () => {
    reseedExploreOrder();
    store.notify();
    store.toast('Shuffled Explore order.');
  });

  document.getElementById('toggle-explore-filters')?.addEventListener('click', () => {
    exploreLangMenuOpen = false;
    store.toggleExploreFilters();
  });

  if (!outsideFilterLangClickBound && typeof document !== 'undefined') {
    outsideFilterLangClickBound = true;
    document.addEventListener('click', (e) => {
      if (e.target.closest('#flt-language-dropdown')) return;
      if (exploreLangMenuOpen) {
        exploreLangMenuOpen = false;
        const dd = document.getElementById('flt-language-dropdown');
        if (dd) {
          dd.classList.remove('is-open');
          dd.querySelector('.filter-lang-trigger')?.setAttribute('aria-expanded', 'false');
        }
      }
    });
  }

  const langDd = document.getElementById('flt-language-dropdown');
  if (langDd) {
    langDd.querySelector('.filter-lang-trigger')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      exploreLangMenuOpen = !exploreLangMenuOpen;
      langDd.classList.toggle('is-open', exploreLangMenuOpen);
      langDd.querySelector('.filter-lang-trigger')?.setAttribute('aria-expanded', exploreLangMenuOpen ? 'true' : 'false');
    });
    langDd.querySelectorAll('.filter-lang-checkbox').forEach((chk) => {
      chk.addEventListener('change', () => {
        const nextLangs = Array.from(langDd.querySelectorAll('.filter-lang-checkbox:checked'))
          .map((el) => el.value.trim())
          .filter(Boolean);
        exploreLangMenuOpen = true;
        const prevLimit = exploreVisibleLimit;
        resetExplorePagination();
        const ok = store.setFilter('language', nextLangs);
        if (!ok) {
          exploreVisibleLimit = prevLimit;
          chk.checked = false;
        }
      });
    });
    langDd.querySelector('.filter-lang-clear-btn')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      exploreLangMenuOpen = false;
      store.setFilter('language', []);
    });
  }

  document.querySelectorAll('.filter-panel select[data-filter-key]').forEach((el) => {
    el.addEventListener('change', (e) => {
      const key = el.dataset.filterKey;
      if (!key) return;
      const prevLimit = exploreVisibleLimit;
      resetExplorePagination();
      const ok = store.setFilter(key, e.target.value);
      if (!ok) {
        exploreVisibleLimit = prevLimit;
        e.target.value = store.state.filters[key] || '';
      }
    });
  });

  document.getElementById('flt-liked')?.addEventListener('change', (e) => {
    const ok = store.setFilter('likedOnly', e.target.checked);
    if (!ok) e.target.checked = store.state.filters.likedOnly;
  });

  document.getElementById('clear-all-filters')?.addEventListener('click', () => {
    exploreLangMenuOpen = false;
    store.setSearchQuery('');
    store.clearFilters();
  });
  document.getElementById('empty-clear-filters')?.addEventListener('click', () => {
    exploreLangMenuOpen = false;
    store.setSearchQuery('');
    store.clearFilters();
  });
  document.getElementById('explore-search-all-fallback')?.addEventListener('click', () => {
    resetExplorePagination();
    store.setDiscoveryFocus('both');
  });
  document.getElementById('upgrade-filter-btn')?.addEventListener('click', () => {
    openAccountModal('billing');
  });
  document.getElementById('upgrade-search-btn')?.addEventListener('click', () => {
    openAccountModal('billing');
  });
  document.getElementById('empty-upgrade-search')?.addEventListener('click', () => {
    openAccountModal('billing');
  });

  document.getElementById('explore-retry-remote')?.addEventListener('click', () => {
    if (exploreRemoteState.lastParams && exploreRemoteState.key) {
      fetchExploreRemotePage(exploreRemoteState.key, { ...exploreRemoteState.lastParams, offset: 0 }, { append: false });
      store.notify();
    }
  });

  document.getElementById('explore-load-more')?.addEventListener('click', () => {
    if (!store.isCurator() && store.userId) {
      if (exploreRemoteState.loading || !exploreRemoteState.hasMore || !exploreRemoteState.lastParams) return;
      fetchExploreRemotePage(
        exploreRemoteState.key,
        { ...exploreRemoteState.lastParams, offset: exploreRemoteState.offset },
        { append: true }
      );
      store.notify();
      return;
    }
    exploreVisibleLimit += 20;
    store.notify();
  });
}
