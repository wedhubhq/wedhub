import { openAccountModal } from '../components/modals.js';
import { escapeHtml, renderTrackRow } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';

let exploreVisibleLimit = 20;

export function resetExplorePagination() {
  exploreVisibleLimit = 20;
}

export function getExploreSessionSeed() {
  try {
    let seed = sessionStorage.getItem('wedhub_explore_seed');
    if (!seed) {
      seed = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem('wedhub_explore_seed', seed);
    }
    return seed;
  } catch {
    return 'wedhub-session-default';
  }
}

// Deterministic FNV-1a hash per track ID + per-session seed so View More pagination never shifts, skips, or duplicates.
export function seededRank(seed, trackId) {
  const input = `${seed}:${trackId}`;
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function matchesFocusPriority(track, focus) {
  const style = track.catalogStyle || 'both';
  if (style === 'both') return true;
  return style === (focus === 'south_asian' ? 'south_asian' : 'western');
}

function uniqueMerged(baseList, extractedValues) {
  const set = new Set(baseList || []);
  extractedValues.filter(Boolean).forEach((v) => set.add(v));
  return Array.from(set);
}

export function buildExploreFilterOptions(tracks, taxonomies = {}) {
  return {
    eventOpts: uniqueMerged(
      (taxonomies.events || []).map((e) => e.id),
      tracks.flatMap((t) => t.events || [])
    ),
    feelOpts: uniqueMerged(taxonomies.feels, tracks.flatMap((t) => t.feels || [])),
    genreOpts: uniqueMerged(taxonomies.genres, tracks.map((t) => t.genre)),
    cultureOpts: uniqueMerged(taxonomies.cultures, tracks.map((t) => t.culture)),
    langOpts: uniqueMerged(taxonomies.languages, tracks.map((t) => t.language)),
    videoOpts: uniqueMerged(taxonomies.videoTypes, tracks.flatMap((t) => t.videoTypes || [])),
    paceOpts: uniqueMerged(taxonomies.paces, tracks.map((t) => t.pace)),
    eraOpts: uniqueMerged(taxonomies.eras, tracks.map((t) => t.era)),
    vocalOpts: uniqueMerged(taxonomies.vocalTypes, tracks.map((t) => t.vocalType)),
    lengthOpts: uniqueMerged(taxonomies.lengthBuckets, tracks.map((t) => t.lengthBucket)),
    sourceOpts: uniqueMerged(taxonomies.sources, tracks.map((t) => t.source))
  };
}

export function filterExploreTracks(tracks, filters, q = '', likedTrackIds = [], { titleArtistOnly = false } = {}) {
  return tracks.filter((t) => {
    if (filters.event && !(t.events || []).includes(filters.event)) return false;
    if (filters.feel && !(t.feels || []).includes(filters.feel)) return false;
    if (filters.language && t.language !== filters.language) return false;
    if (filters.source && t.source !== filters.source) return false;
    if (filters.era && t.era !== filters.era) return false;
    if (filters.genre && t.genre !== filters.genre) return false;
    if (filters.culture && t.culture !== filters.culture) return false;
    if (filters.videoType && !(t.videoTypes || []).includes(filters.videoType)) return false;
    if (filters.pace && t.pace !== filters.pace) return false;
    if (filters.vocalType && t.vocalType !== filters.vocalType) return false;
    if (filters.lengthBucket && t.lengthBucket !== filters.lengthBucket) return false;
    if (filters.likedOnly && !likedTrackIds.includes(t.id)) return false;
    if (q) {
      if (titleArtistOnly) {
        const hay = `${t.title} ${t.artist}`.toLowerCase();
        if (!hay.includes(q)) return false;
      } else {
        const hidden = Array.isArray(t.hiddenTags) ? t.hiddenTags.join(' ') : '';
        const hay = `${t.title} ${t.artist} ${t.language || ''} ${t.genre || ''} ${t.culture || ''} ${t.era || ''} ${(t.events || []).join(' ')} ${(t.feels || []).join(' ')} ${hidden}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
    }
    return true;
  });
}

export function renderExploreFilterGridHtml(filters, options, { idPrefix = 'flt', includeLiked = true, disabled = false } = {}) {
  const selectBox = (suffix, label, key, vals) => `
    <div>
      <label class="filter-label">${label}</label>
      <select class="filter-select" id="${idPrefix}-${suffix}" ${disabled ? 'disabled' : ''}>
        <option value="">All</option>
        ${(vals || [])
          .map((val) => `<option value="${escapeHtml(val)}" ${filters[key] === val ? 'selected' : ''}>${escapeHtml(val)}</option>`)
          .join('')}
      </select>
    </div>
  `;

  return `
    <div class="filter-groups">
      ${selectBox('event', 'Event', 'event', options.eventOpts)}
      ${selectBox('feel', 'Feel / Mood', 'feel', options.feelOpts)}
      ${selectBox('genre', 'Genre', 'genre', options.genreOpts)}
      ${selectBox('culture', 'Cultural / Religion', 'culture', options.cultureOpts)}
      ${selectBox('language', 'Language', 'language', options.langOpts)}
      ${selectBox('video', 'Video Type', 'videoType', options.videoOpts)}
      ${selectBox('pace', 'Pace / Tempo', 'pace', options.paceOpts)}
      ${selectBox('era', 'Year', 'era', options.eraOpts)}
      ${selectBox('vocal', 'Vocal / Instrumental', 'vocalType', options.vocalOpts)}
      ${selectBox('length', 'Track Length', 'lengthBucket', options.lengthOpts)}
      ${selectBox('source', 'Platform', 'source', options.sourceOpts)}
      ${
        includeLiked
          ? `
        <div style="display:flex;align-items:flex-end;">
          <label style="display:inline-flex;align-items:center;gap:8px;font-size:12.5px;font-weight:700;cursor:${disabled ? 'not-allowed' : 'pointer'};opacity:${disabled ? '0.55' : '1'};padding:8px 12px;border-radius:10px;border:1px solid rgba(22,24,29,0.2);background:rgba(255,255,255,0.68);width:100%;">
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
  const { tracks, filters, searchQuery, likedTrackIds, exploreFiltersOpen, taxonomies, user } = store.state;
  const limits = store.getLimits();
  const isCurator = store.isCurator();
  const isFreeSearchOnly = Boolean(limits.searchTitleArtistOnly && !isCurator);
  const filtersLocked = Boolean(!limits.filtersAccess && !isCurator);
  const activeCount = store.countActiveFilters();
  const q = searchQuery.trim().toLowerCase();
  const focus = user?.weddingFocus || 'western';
  const sessionSeed = getExploreSessionSeed();

  const filterOpts = buildExploreFilterOptions(tracks, taxonomies);
  const filtered = filterExploreTracks(tracks, filters, q, likedTrackIds, { titleArtistOnly: isFreeSearchOnly });

  // Sequence matching Wedding Focus (+ both) first, randomized per session within each bucket
  const sequenced = filtered.slice().sort((a, b) => {
    const aFocus = matchesFocusPriority(a, focus) ? 0 : 1;
    const bFocus = matchesFocusPriority(b, focus) ? 0 : 1;
    if (aFocus !== bFocus) return aFocus - bFocus;
    return seededRank(sessionSeed, a.id) - seededRank(sessionSeed, b.id);
  });

  const remaining = Math.max(0, sequenced.length - exploreVisibleLimit);

  return `
    <div>
      <div class="section-header" style="margin-bottom:14px;">
        <div>
          <h2 class="section-title" style="font-size:18px;">Explore</h2>
          <div style="font-size:12.5px;color:var(--ink-soft);font-variant-numeric:tabular-nums;">
            ${sequenced.length} of ${tracks.length} tracks
            ${activeCount > 0 ? `· ${activeCount} filter${activeCount > 1 ? 's' : ''} active` : ''}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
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
                <strong>${icons.lock} Individual (Free):</strong> Explore filters are locked on Free. Upgrade to <strong>Individual (Pro)</strong> or <strong>Studio</strong> to filter by event, mood, genre &amp; tempo.
              </div>
              <button class="btn-pill-dark btn-sm" id="upgrade-filter-btn">Upgrade</button>
            </div>`
              : ''
          }
          ${renderExploreFilterGridHtml(filters, filterOpts, { idPrefix: 'flt', includeLiked: true, disabled: filtersLocked })}
        </div>`
          : ''
      }

      ${
        isFreeSearchOnly && q
          ? `
        <div class="alert-banner alert-banner--info" style="margin-bottom:12px;padding:9px 14px;font-size:12.5px;">
          <div><strong>Free Search:</strong> Matching by Song Title &amp; Artist only. Upgrade to Pro to search tags, events &amp; moods.</div>
          <button type="button" class="btn-pill-dark btn-sm" id="upgrade-search-btn">Upgrade</button>
        </div>`
          : ''
      }

      <div class="track-list">
        ${
          tracks.length === 0
            ? `
          <div class="card-surface" style="text-align:center;padding:34px;">
            <div style="font-weight:700;font-size:15px;margin-bottom:6px;">No tracks in the catalogue yet</div>
            <div style="font-size:13px;color:var(--ink-soft);">
              ${store.isCurator() ? 'Head to Curator Console to import tracks.' : 'Curators are adding tracks soon.'}
            </div>
          </div>`
            : sequenced.length
            ? `${sequenced.slice(0, exploreVisibleLimit).map((t) => renderTrackRow(t)).join('')}
               ${
                 remaining > 0
                   ? `<div style="text-align:center;margin-top:14px;">
                        <button type="button" class="btn-pill-outline btn-sm" id="explore-load-more">
                          View More (${remaining} remaining)
                        </button>
                      </div>`
                   : ''
               }`
            : `
          <div class="card-surface" style="text-align:center;padding:34px;">
            <div style="font-weight:700;font-size:15px;margin-bottom:6px;">No tracks match</div>
            <div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">
              ${
                isFreeSearchOnly && q
                  ? 'Free plan search matches Song Title &amp; Artist only. Upgrade to Individual (Pro) to search tags, events, moods &amp; metadata.'
                  : 'Try clearing one of your active filters or search terms.'
              }
            </div>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
              <button class="btn-pill-dark btn-sm" id="empty-clear-filters">Reset Filters</button>
              ${isFreeSearchOnly && q ? `<button class="btn-pill-outline btn-sm" id="empty-upgrade-search">Upgrade to Pro</button>` : ''}
            </div>
          </div>`
        }
      </div>
    </div>
  `;
}

export function bindExploreEvents() {
  document.getElementById('toggle-explore-filters')?.addEventListener('click', () => {
    store.toggleExploreFilters();
  });

  const bindSelect = (id, key) => {
    const el = document.getElementById(id);
    el?.addEventListener('change', (e) => {
      const ok = store.setFilter(key, e.target.value);
      if (!ok) {
        e.target.value = store.state.filters[key];
      }
    });
  };

  bindSelect('flt-event', 'event');
  bindSelect('flt-feel', 'feel');
  bindSelect('flt-genre', 'genre');
  bindSelect('flt-culture', 'culture');
  bindSelect('flt-language', 'language');
  bindSelect('flt-video', 'videoType');
  bindSelect('flt-pace', 'pace');
  bindSelect('flt-era', 'era');
  bindSelect('flt-vocal', 'vocalType');
  bindSelect('flt-length', 'lengthBucket');
  bindSelect('flt-source', 'source');

  document.getElementById('flt-liked')?.addEventListener('change', (e) => {
    const ok = store.setFilter('likedOnly', e.target.checked);
    if (!ok) e.target.checked = store.state.filters.likedOnly;
  });

  document.getElementById('clear-all-filters')?.addEventListener('click', () => {
    store.setSearchQuery('');
    store.clearFilters();
  });
  document.getElementById('empty-clear-filters')?.addEventListener('click', () => {
    store.setSearchQuery('');
    store.clearFilters();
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

  document.getElementById('explore-load-more')?.addEventListener('click', () => {
    exploreVisibleLimit += 20;
    store.notify();
  });
}
