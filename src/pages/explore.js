import { openAccountModal } from '../components/modals.js';
import { escapeHtml, renderTrackRow } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';

let exploreVisibleLimit = 50;

function uniqueMerged(baseList, extractedValues) {
  const set = new Set(baseList || []);
  extractedValues.filter(Boolean).forEach((v) => set.add(v));
  return Array.from(set);
}

export function renderExplorePage() {
  const { tracks, filters, searchQuery, likedTrackIds, exploreFiltersOpen, taxonomies } = store.state;
  const limits = store.getLimits();
  const activeCount = store.countActiveFilters();
  const q = searchQuery.trim().toLowerCase();

  const eventOpts = uniqueMerged(
    (taxonomies.events || []).map((e) => e.id),
    tracks.flatMap((t) => t.events || [])
  );
  const feelOpts = uniqueMerged(taxonomies.feels, tracks.flatMap((t) => t.feels || []));
  const genreOpts = uniqueMerged(taxonomies.genres, tracks.map((t) => t.genre));
  const cultureOpts = uniqueMerged(taxonomies.cultures, tracks.map((t) => t.culture));
  const langOpts = uniqueMerged(taxonomies.languages, tracks.map((t) => t.language));
  const videoOpts = uniqueMerged(taxonomies.videoTypes, tracks.flatMap((t) => t.videoTypes || []));
  const paceOpts = uniqueMerged(taxonomies.paces, tracks.map((t) => t.pace));
  const eraOpts = uniqueMerged(taxonomies.eras, tracks.map((t) => t.era));
  const vocalOpts = uniqueMerged(taxonomies.vocalTypes, tracks.map((t) => t.vocalType));
  const lengthOpts = uniqueMerged(taxonomies.lengthBuckets, tracks.map((t) => t.lengthBucket));
  const sourceOpts = uniqueMerged(taxonomies.sources, tracks.map((t) => t.source));

  const filtered = tracks.filter((t) => {
    if (filters.event && !t.events.includes(filters.event)) return false;
    if (filters.feel && !t.feels.includes(filters.feel)) return false;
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
      const hay = `${t.title} ${t.artist} ${t.language} ${t.genre || ''} ${t.culture || ''} ${t.era || ''} ${t.events.join(' ')} ${t.feels.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const selectBox = (id, label, key, options) => `
    <div>
      <label class="filter-label">${label}</label>
      <select class="filter-select" id="${id}">
        <option value="">All</option>
        ${options
          .map((val) => `<option value="${escapeHtml(val)}" ${filters[key] === val ? 'selected' : ''}>${escapeHtml(val)}</option>`)
          .join('')}
      </select>
    </div>
  `;

  return `
    <div>
      <div class="section-header" style="margin-bottom:14px;">
        <div>
          <h2 class="section-title" style="font-size:18px;">Explore tracks</h2>
          <div style="font-size:12.5px;color:var(--ink-soft);">
            ${filtered.length} of ${tracks.length} tracks
            ${activeCount > 0 ? `· ${activeCount} filter${activeCount > 1 ? 's' : ''} active` : ''}
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          ${activeCount > 0 || q ? `<button class="btn-pill-outline btn-sm" id="clear-all-filters">Clear</button>` : ''}
          <button class="${exploreFiltersOpen || activeCount > 0 ? 'btn-pill-dark btn-sm' : 'btn-pill-outline btn-sm'}" id="toggle-explore-filters">
            ${icons.filter}
            <span>Filters${activeCount > 0 ? ` (${activeCount})` : ''}</span>
          </button>
        </div>
      </div>

      ${
        exploreFiltersOpen
          ? `
        <div class="filter-panel">
          ${
            limits.maxFilters === 1
              ? `
            <div class="alert-banner alert-banner--info" style="margin-bottom:12px;">
              <div>
                <strong>Individual (Free):</strong> Up to <strong>1 active filter</strong> at once. Upgrade to combine filters.
              </div>
              <button class="btn-pill-dark btn-sm" id="upgrade-filter-btn">Upgrade</button>
            </div>`
              : ''
          }
          <div class="filter-groups">
            ${selectBox('flt-event', 'Event', 'event', eventOpts)}
            ${selectBox('flt-feel', 'Feel / Mood', 'feel', feelOpts)}
            ${selectBox('flt-genre', 'Genre', 'genre', genreOpts)}
            ${selectBox('flt-culture', 'Cultural / Religion', 'culture', cultureOpts)}
            ${selectBox('flt-language', 'Language', 'language', langOpts)}
            ${selectBox('flt-video', 'Video Type', 'videoType', videoOpts)}
            ${selectBox('flt-pace', 'Pace / Tempo', 'pace', paceOpts)}
            ${selectBox('flt-era', 'Year / Era', 'era', eraOpts)}
            ${selectBox('flt-vocal', 'Vocal / Instrumental', 'vocalType', vocalOpts)}
            ${selectBox('flt-length', 'Track Length', 'lengthBucket', lengthOpts)}
            ${selectBox('flt-source', 'Platform', 'source', sourceOpts)}
            <div style="display:flex;align-items:flex-end;">
              <label style="display:inline-flex;align-items:center;gap:8px;font-size:12.5px;font-weight:700;cursor:pointer;padding:8px 12px;border-radius:12px;border:1px solid rgba(22,24,29,0.2);background:rgba(255,255,255,0.68);width:100%;">
                <input type="checkbox" id="flt-liked" ${filters.likedOnly ? 'checked' : ''} />
                Liked Only
              </label>
            </div>
          </div>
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
              ${store.isCurator() ? 'Head to Curator Console to import tracks or albums.' : 'Curators are adding tracks soon.'}
            </div>
          </div>`
            : filtered.length
            ? `${filtered.slice(0, exploreVisibleLimit).map((t) => renderTrackRow(t)).join('')}
               ${
                 filtered.length > exploreVisibleLimit
                   ? `<div style="text-align:center;margin-top:12px;">
                        <button type="button" class="btn-pill-outline btn-sm" id="explore-load-more">
                          Load More (${filtered.length - exploreVisibleLimit} remaining)
                        </button>
                      </div>`
                   : ''
               }`
            : `
          <div class="card-surface" style="text-align:center;padding:34px;">
            <div style="font-weight:700;font-size:15px;margin-bottom:6px;">No tracks match those filters</div>
            <div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">Try clearing one of your active filters or search terms.</div>
            <button class="btn-pill-dark btn-sm" id="empty-clear-filters">Reset Filters</button>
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

  document.getElementById('explore-load-more')?.addEventListener('click', () => {
    exploreVisibleLimit += 50;
    store.notify();
  });
}
