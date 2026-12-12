import { openPrebuiltPlaylistModal } from '../components/modals.js';
import { escapeHtml } from '../components/trackRow.js';
import { SFX_CATEGORIES } from '../data/seed.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { optimizeImageForUpload } from '../utils/imageCompress.js';
import {
  fetchBatchFromInput,
  fetchTrackMetadata,
  fetchYouTubeBatchMetadata,
  parseCsvTracks,
  SAMPLE_CSV_TEMPLATE
} from '../utils/metadataFetcher.js';
import { matchesTrackSearch, normalizeEraValue } from '../utils/searchMatcher.js';

let editingTrackId = null;
let editingPrebuiltId = null;
let prebuiltDraftThumb = '';
let editingEventId = null;
let eventDraftThumb = '';
let eventFocusTab = 'all'; // all | western | south_asian | both
let filterManagerTab = 'music'; // music | sfx
let editingSectionKey = ''; // e.g. 'music:feel'
let editingOptionKey = ''; // e.g. 'music:feel::Romantic'
let importMode = 'single'; // single | batch | csv
let batchContentType = 'music'; // music | sfx
let batchItems = [];
let batchTitle = '';
let batchInputText = '';
let csvContentType = 'music';
let csvItems = [];
let csvTitle = '';
let singleDraft = null;
let adminTrackQuery = '';
let quickAddBootUrl = '';
let quickAddFetching = false;
let quickAddPublished = null;

const ADMIN_DRAFT_STORAGE_KEY = 'wedhub_curator_import_drafts_v1';
let draftSaveTimer = null;
let draftsHydrated = false;
let publishingBatchUid = '';

function makeDraftUid() {
  return `duid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function ensureBatchUids(items = []) {
  return (Array.isArray(items) ? items : []).map((it) => ({
    ...it,
    _draftUid: it?._draftUid || makeDraftUid()
  }));
}

function isNonEmptySingleDraft(draft) {
  if (!draft || typeof draft !== 'object') return false;
  return Boolean(
    (draft.fetchInputUrl || '').trim() ||
    (draft.title || '').trim() ||
    (draft.artist || '').trim() ||
    (draft.url || '').trim() ||
    (draft.spotifyUrl || '').trim() ||
    (draft.soundcloudUrl || '').trim() ||
    (draft.youtubeUrl || '').trim() ||
    (draft.notes || '').trim() ||
    (Array.isArray(draft.hiddenTags) && draft.hiddenTags.length > 0) ||
    (draft.customFilters && Object.keys(draft.customFilters).length > 0)
  );
}

function readStoredAdminDrafts() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(ADMIN_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.ownerId && store.userId && parsed.ownerId !== store.userId) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredAdminDrafts() {
  if (typeof localStorage === 'undefined') return;
  try {
    const existing = readStoredAdminDrafts();
    const persistedSingle = editingTrackId
      ? existing?.singleDraft || null
      : isNonEmptySingleDraft(singleDraft)
      ? singleDraft
      : null;
    const hasBatchData = Boolean(
      (batchInputText || '').trim() ||
      (Array.isArray(batchItems) && batchItems.length > 0)
    );
    const payload = {
      ownerId: store.userId || existing?.ownerId || '',
      importMode: ['single', 'batch', 'csv'].includes(importMode) ? importMode : 'single',
      singleDraft: persistedSingle,
      batch: hasBatchData
        ? {
            contentType: batchContentType === 'sfx' ? 'sfx' : 'music',
            title: batchTitle || '',
            inputText: batchInputText || '',
            items: ensureBatchUids(batchItems)
          }
        : null
    };
    if (!payload.singleDraft && !payload.batch && payload.importMode === 'single') {
      localStorage.removeItem(ADMIN_DRAFT_STORAGE_KEY);
    } else {
      localStorage.setItem(ADMIN_DRAFT_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function hydrateAdminDraftsOnce() {
  if (draftsHydrated) return;
  draftsHydrated = true;
  const saved = readStoredAdminDrafts();
  if (!saved) return;
  if (['single', 'batch', 'csv'].includes(saved.importMode)) {
    importMode = saved.importMode;
  }
  if (saved.singleDraft && !editingTrackId && !isNonEmptySingleDraft(singleDraft)) {
    singleDraft = saved.singleDraft;
  }
  if (saved.batch && typeof saved.batch === 'object') {
    if (!batchInputText && saved.batch.inputText) {
      batchInputText = String(saved.batch.inputText);
    }
    if (!batchItems.length && Array.isArray(saved.batch.items) && saved.batch.items.length) {
      batchItems = ensureBatchUids(saved.batch.items);
      batchTitle = String(saved.batch.title || `${batchItems.length} Links`);
      batchContentType = saved.batch.contentType === 'sfx' ? 'sfx' : 'music';
    }
  }
}

export function flushCuratorDraftsNow() {
  if (draftSaveTimer) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = null;
  }
  if (typeof document === 'undefined' || store.state.currentRoute !== 'admin') return;
  if (!editingTrackId && importMode === 'single' && document.getElementById('curate-track-form')) {
    singleDraft = snapshotSingleForm();
  } else if (importMode === 'batch') {
    const inp = document.getElementById('batch-input');
    if (inp) batchInputText = inp.value;
    if (document.querySelector('.album-batch-row')) {
      syncBatchRowsFromDom();
    }
  }
  writeStoredAdminDrafts();
}

function scheduleDraftAutosave() {
  if (draftSaveTimer) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => {
    draftSaveTimer = null;
    flushCuratorDraftsNow();
  }, 300);
}

function buildBatchTrackPayload(item, isSfxBatch) {
  return isSfxBatch
    ? {
        contentType: 'sfx',
        sfxCategory: item.sfxCategory || SFX_CATEGORIES[0],
        title: item.title,
        artist: (item.artist || '').trim(),
        source: item.source || 'Spotify',
        language: '',
        duration: item.duration || '0:12',
        url: item.url,
        spotifyUrl: item.spotifyUrl || '',
        soundcloudUrl: item.soundcloudUrl || '',
        youtubeUrl: item.youtubeUrl || '',
        events: [],
        feels: [],
        genre: '',
        culture: '',
        pace: '',
        vocalType: '',
        era: '',
        videoTypes: [],
        notes: (item.notes || '').trim(),
        catalogStyle: 'both',
        customFilters: item.customFilters && typeof item.customFilters === 'object' ? { ...item.customFilters } : {},
        hiddenTags: Array.isArray(item.hiddenTags) ? item.hiddenTags : [],
        trending: true
      }
    : {
        contentType: 'music',
        sfxCategory: '',
        title: item.title,
        artist: (item.artist || 'Unknown Artist').trim(),
        source: item.source || 'Spotify',
        language: item.language || 'Hindi',
        duration: item.duration || '3:30',
        url: item.url,
        spotifyUrl: item.spotifyUrl || '',
        soundcloudUrl: item.soundcloudUrl || '',
        youtubeUrl: item.youtubeUrl || '',
        events: item.events?.length ? item.events.filter(Boolean) : [item.event || 'Pre-Wedding'],
        feels: item.feels?.length ? item.feels.filter(Boolean) : [item.feel || 'Romantic'],
        genre: item.genre || 'Bollywood',
        culture: '',
        pace: item.pace || 'Mid-Tempo',
        vocalType: item.vocalType || 'Vocals',
        era: normalizeEraValue(item.era || ''),
        videoTypes: [],
        notes: (item.notes || '').trim(),
        catalogStyle: ['western', 'south_asian', 'both'].includes(item.catalogStyle) ? item.catalogStyle : 'both',
        customFilters: item.customFilters && typeof item.customFilters === 'object' ? { ...item.customFilters } : {},
        hiddenTags: Array.isArray(item.hiddenTags) ? item.hiddenTags : [],
        trending: true
      };
}

function bindAdminTrackRowButtons() {
  document.querySelectorAll('.edit-track-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      flushCuratorDraftsNow();
      editingTrackId = btn.dataset.trackId;
      singleDraft = null;
      importMode = 'single';
      store.notify();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.querySelectorAll('.remove-track-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (editingTrackId === btn.dataset.trackId) {
        editingTrackId = null;
        singleDraft = readStoredAdminDrafts()?.singleDraft || null;
      }
      store.removeTrack(btn.dataset.trackId);
    });
  });
}

export function refreshAdminTracksInPlace() {
  const allTracks = store.state.tracks;
  const tabBtn = document.querySelector('[data-admin-tab="tracks"]');
  if (tabBtn) {
    tabBtn.textContent = `Tracks (${allTracks.length})`;
  }
  const filteredCount = getFilteredAdminTracks(allTracks).length;
  const heading = document.getElementById('admin-tracks-heading');
  if (heading) {
    heading.textContent = `Manage & Edit Catalogue Tracks (${filteredCount}${adminTrackQuery.trim() ? ` of ${allTracks.length}` : ''})`;
  }
  const listEl = document.getElementById('admin-tracks-list');
  if (listEl) {
    listEl.innerHTML = renderAdminTrackRowsHtml(allTracks);
    bindAdminTrackRowButtons();
  }
}

function buildDraftPreviewTrack(raw = {}, previewId) {
  const isSfx = raw.contentType === 'sfx';
  const candidateUrls = [raw.url, raw.spotifyUrl, raw.soundcloudUrl, raw.youtubeUrl, raw.fetchInputUrl]
    .map((u) => String(u || '').trim())
    .filter(Boolean);
  const primaryUrl = candidateUrls[0] || '';
  if (!primaryUrl) return null;

  const isYtUrl = (u) => /(?:youtube\.com|youtu\.be)/i.test(u);
  const isSpUrl = (u) => /open\.spotify\.com/i.test(u);
  const isScUrl = (u) => /soundcloud\.com/i.test(u);

  const youtubeUrl = String(raw.youtubeUrl || '').trim() || candidateUrls.find(isYtUrl) || '';
  const spotifyUrl = String(raw.spotifyUrl || '').trim() || candidateUrls.find(isSpUrl) || '';
  const soundcloudUrl = String(raw.soundcloudUrl || '').trim() || candidateUrls.find(isScUrl) || '';

  let source = raw.source || '';
  if (isYtUrl(primaryUrl)) source = 'YouTube';
  else if (isSpUrl(primaryUrl)) source = 'Spotify';
  else if (isScUrl(primaryUrl)) source = 'SoundCloud';
  else if (!source) source = 'YouTube';

  return {
    id: previewId,
    isPreview: true,
    contentType: isSfx ? 'sfx' : 'music',
    sfxCategory: isSfx ? raw.sfxCategory || SFX_CATEGORIES[0] : '',
    title: String(raw.title || '').trim() || (isSfx ? 'Draft SFX Preview' : 'Draft Track Preview'),
    artist: String(raw.artist || '').trim() || (isSfx ? 'SFX Draft' : 'Draft Preview'),
    source,
    duration: String(raw.duration || '').trim(),
    language: isSfx ? '' : String(raw.language || '').trim(),
    genre: isSfx ? '' : String(raw.genre || '').trim(),
    pace: isSfx ? '' : String(raw.pace || '').trim(),
    notes: String(raw.notes || '').trim(),
    url: primaryUrl,
    spotifyUrl,
    soundcloudUrl,
    youtubeUrl
  };
}

export function syncDraftPreviewButtons() {
  const { nowPlayingTrackId, nowPlayingPaused } = store.state;
  document.querySelectorAll('.album-batch-row[data-preview-id]').forEach((row) => {
    const isRow = row.dataset.previewId === nowPlayingTrackId;
    const isActivelyPlaying = isRow && !nowPlayingPaused;
    row.classList.toggle('is-playing', isRow);
    const playBtn = row.querySelector('[data-action="preview-batch-track"]');
    if (playBtn) {
      playBtn.innerHTML = isActivelyPlaying ? icons.pause : icons.play;
      playBtn.title = isActivelyPlaying ? 'Pause preview' : 'Preview in Now Playing';
      playBtn.setAttribute('aria-pressed', isActivelyPlaying ? 'true' : 'false');
    }
    const statusTag = row.querySelector('.album-preview-status');
    if (statusTag) {
      statusTag.style.display = isRow ? 'inline-flex' : 'none';
      statusTag.textContent = isActivelyPlaying ? 'Playing' : 'Paused';
    }
  });

  const singleBtn = document.getElementById('preview-single-btn');
  if (singleBtn) {
    const isSingleActive = nowPlayingTrackId === '__preview_single';
    const isSinglePlaying = isSingleActive && !nowPlayingPaused;
    singleBtn.classList.toggle('is-playing', isSinglePlaying);
    singleBtn.innerHTML = `${isSinglePlaying ? icons.pause : icons.play} <span>${isSinglePlaying ? 'Pause' : 'Preview'}</span>`;
    singleBtn.title = isSinglePlaying ? 'Pause preview' : 'Preview track in Now Playing';
    singleBtn.setAttribute('aria-pressed', isSinglePlaying ? 'true' : 'false');
  }
}

export function renderAdminPage() {
  const { tracks, prebuiltPlaylists, taxonomies, curatorTeam, adminTab } = store.state;
  if (!store.isCurator()) {
    return `
      <div class="card-surface" style="text-align:center;padding:38px;">
        <h2 style="margin:0 0 8px;">WedHub Curator Access Only</h2>
        <p style="margin:0;color:var(--ink-soft);">Only WedHub Admin and WedHub Team members can access this section.</p>
      </div>
    `;
  }

  hydrateAdminDraftsOnce();

  const isAdmin = store.isWedHubAdmin();
  const editTrack = editingTrackId ? tracks.find((t) => t.id === editingTrackId) : null;
  const editPrebuilt =
    isAdmin && editingPrebuiltId ? prebuiltPlaylists.find((p) => p.id === editingPrebuiltId) : null;

  const tabs = [
    { id: 'tracks', label: `Tracks (${tracks.length})` },
    { id: 'prebuilt', label: `Handcrafted (${prebuiltPlaylists.length})` }
  ];
  if (isAdmin) {
    tabs.push({ id: 'taxonomies', label: 'Filters & Tags' });
  }
  tabs.push({ id: 'team', label: `Team (${curatorTeam.length})` });

  const activeTab = tabs.some((t) => t.id === adminTab) ? adminTab : 'tracks';

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;">
        <h2 class="section-title" style="font-size:18px;">Curator Console</h2>
        <div class="segmented-tabs">
          ${tabs
            .map(
              (t) => `<button class="segmented-tab ${activeTab === t.id ? 'is-active' : ''}" data-admin-tab="${t.id}">${t.label}</button>`
            )
            .join('')}
        </div>
      </div>

      ${
        activeTab === 'tracks'
          ? renderTracksTab(editTrack, tracks, taxonomies)
          : activeTab === 'prebuilt'
          ? renderPrebuiltTab(editPrebuilt, prebuiltPlaylists, isAdmin)
          : activeTab === 'taxonomies' && isAdmin
          ? renderTaxonomiesTab(taxonomies)
          : renderTeamTab(curatorTeam, isAdmin)
      }
    </div>
  `;
}

function isMultiSelectCustomFilterSection(sec) {
  if (!sec || sec.isBuiltin) return false;
  return sec.key === 'custom_instrument' || /\binstrument\b/i.test(sec.label || '');
}

function normalizeCustomFilterArray(val) {
  if (Array.isArray(val)) {
    return Array.from(new Set(val.map((v) => String(v ?? '').trim()).filter(Boolean)));
  }
  const clean = String(val ?? '').trim();
  if (!clean) return [];
  if (clean.includes(',') || clean.includes(';') || clean.includes('|')) {
    return Array.from(new Set(clean.split(/[;,|]+/).map((s) => s.trim()).filter(Boolean)));
  }
  return [clean];
}

function formatMultiChecklistSummary(selected = []) {
  if (!selected.length) return 'All / Optional';
  if (selected.length <= 2) return selected.join(', ');
  return `${selected.slice(0, 2).join(', ')} +${selected.length - 2}`;
}

function syncMultiChecklistDropdownUi(dropdownEl) {
  if (!dropdownEl) return;
  const checkedVals = Array.from(
    dropdownEl.querySelectorAll('input.multi-checklist-checkbox:checked')
  )
    .map((el) => el.value.trim())
    .filter(Boolean);
  dropdownEl.querySelectorAll('.multi-checklist-item').forEach((lbl) => {
    const chk = lbl.querySelector('input.multi-checklist-checkbox');
    lbl.classList.toggle('is-checked', Boolean(chk?.checked));
  });
  const trigger = dropdownEl.querySelector('.multi-checklist-trigger');
  const triggerText = dropdownEl.querySelector('.multi-checklist-trigger-text');
  const countEl = dropdownEl.querySelector('.multi-checklist-count');
  if (trigger) {
    trigger.classList.toggle('has-selection', checkedVals.length > 0);
    trigger.title = checkedVals.join(', ') || 'All / Optional';
  }
  if (triggerText) {
    triggerText.textContent = formatMultiChecklistSummary(checkedVals);
  }
  if (countEl) {
    countEl.textContent = `${checkedVals.length} selected`;
  }
}

function renderCustomFilterControlHtml(sec, customFilters = {}, { rowIdx = null, csvInstruments = null } = {}) {
  const opts = Array.isArray(sec.options) ? sec.options : [];
  const isMulti = isMultiSelectCustomFilterSection(sec);
  const rowAttr = rowIdx !== null && rowIdx !== undefined ? `data-idx="${rowIdx}"` : '';

  if (!isMulti) {
    const rawVal = customFilters?.[sec.key];
    const currentVal = Array.isArray(rawVal) ? rawVal[0] || '' : rawVal || '';
    return `
      <div class="field-group">
        <label class="field-label">${escapeHtml(sec.label)}</label>
        <select class="field-select ${rowAttr ? 'b-custom-filter' : ''}" ${rowAttr} data-custom-filter-key="${escapeHtml(sec.key)}">
          <option value="">All / Optional</option>
          ${opts.map((val) => `<option value="${escapeHtml(val)}" ${currentVal === val ? 'selected' : ''}>${escapeHtml(val)}</option>`).join('')}
        </select>
      </div>
    `;
  }

  let rawSelected = customFilters?.[sec.key];
  if (
    (!rawSelected || (Array.isArray(rawSelected) && !rawSelected.length)) &&
    Array.isArray(csvInstruments) &&
    csvInstruments.length
  ) {
    rawSelected = csvInstruments;
  }
  const selectedArr = normalizeCustomFilterArray(rawSelected);
  const selectedLowerSet = new Set(selectedArr.map((v) => v.toLowerCase()));
  const mergedOpts = [...opts];
  selectedArr.forEach((v) => {
    if (!mergedOpts.some((o) => o.toLowerCase() === v.toLowerCase())) {
      mergedOpts.push(v);
    }
  });

  return `
    <div class="field-group">
      <label class="field-label">${escapeHtml(sec.label)}</label>
      <div class="multi-checklist-dropdown ${rowAttr ? 'b-custom-filter-multi' : ''}" ${rowAttr} data-custom-filter-key="${escapeHtml(sec.key)}">
        <button
          type="button"
          class="multi-checklist-trigger ${selectedArr.length ? 'has-selection' : ''}"
          aria-expanded="false"
          title="${escapeHtml(selectedArr.join(', ') || 'All / Optional')}"
        >
          <span class="multi-checklist-trigger-text">${escapeHtml(formatMultiChecklistSummary(selectedArr))}</span>
          <span class="multi-checklist-caret" aria-hidden="true">▾</span>
        </button>
        <div class="multi-checklist-menu" role="group" aria-label="${escapeHtml(sec.label)} options">
          <div class="multi-checklist-grid">
            ${
              mergedOpts.length
                ? mergedOpts
                    .map((val) => {
                      const checked = selectedLowerSet.has(val.toLowerCase());
                      return `
                        <label class="multi-checklist-item ${checked ? 'is-checked' : ''}">
                          <input type="checkbox" class="multi-checklist-checkbox" data-custom-filter-key="${escapeHtml(sec.key)}" value="${escapeHtml(val)}" ${checked ? 'checked' : ''} />
                          <span>${escapeHtml(val)}</span>
                        </label>
                      `;
                    })
                    .join('')
                : `<div style="font-size:11.5px;color:var(--ink-soft);padding:4px 2px;">No options added yet.</div>`
            }
          </div>
          ${
            mergedOpts.length
              ? `<div class="multi-checklist-footer">
                  <span class="multi-checklist-count">${selectedArr.length} selected</span>
                  <button type="button" class="multi-checklist-clear-btn">Clear</button>
                </div>`
              : ''
          }
        </div>
      </div>
    </div>
  `;
}

let outsideChecklistClickBound = false;

function bindMultiChecklistEvents(containerEl, onChanged = null) {
  if (!containerEl) return;
  if (!outsideChecklistClickBound && typeof document !== 'undefined') {
    outsideChecklistClickBound = true;
    document.addEventListener('click', (e) => {
      if (e.target.closest('.multi-checklist-dropdown')) return;
      document.querySelectorAll('.multi-checklist-dropdown.is-open').forEach((dd) => {
        dd.classList.remove('is-open');
        dd.querySelector('.multi-checklist-trigger')?.setAttribute('aria-expanded', 'false');
      });
    });
  }

  containerEl.querySelectorAll('.multi-checklist-dropdown').forEach((dd) => {
    const trigger = dd.querySelector('.multi-checklist-trigger');
    trigger?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const willOpen = !dd.classList.contains('is-open');
      document.querySelectorAll('.multi-checklist-dropdown.is-open').forEach((other) => {
        if (other !== dd) {
          other.classList.remove('is-open');
          other.querySelector('.multi-checklist-trigger')?.setAttribute('aria-expanded', 'false');
        }
      });
      dd.classList.toggle('is-open', willOpen);
      trigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      if (willOpen) {
        dd.querySelector('.multi-checklist-menu')?.scrollIntoView({ block: 'nearest' });
      }
    });

    dd.querySelectorAll('input.multi-checklist-checkbox').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        syncMultiChecklistDropdownUi(dd);
        if (typeof onChanged === 'function') onChanged(dd, e);
      });
    });

    dd.querySelector('.multi-checklist-clear-btn')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dd.querySelectorAll('input.multi-checklist-checkbox:checked').forEach((chk) => {
        chk.checked = false;
      });
      syncMultiChecklistDropdownUi(dd);
      if (typeof onChanged === 'function') onChanged(dd, e);
    });
  });
}

function renderAlbumLinksBatchTable(tax) {
  if (batchItems.length === 0) return '';
  batchItems = ensureBatchUids(batchItems);
  const isSfxBatch = batchContentType === 'sfx';
  const activeType = isSfxBatch ? 'sfx' : 'music';
  const visibleSections = store.getFilterSections(activeType, { visibleOnly: true });
  const secByKey = new Map(visibleSections.map((s) => [s.key, s]));
  const sourceSec = secByKey.get('source');
  const langSec = secByKey.get('language');
  const sourceOpts = sourceSec?.options?.length ? sourceSec.options : tax.sources || [];
  const langOpts = langSec?.options?.length ? langSec.options : tax.languages || [];
  const selectedCount = batchItems.filter((it) => it.selected !== false).length;
  const allSelected = selectedCount === batchItems.length;

  const renderSelectOpts = (opts, isSel, emptyLabel = '', includeBlank = false) => {
    if (!opts.length) return `<option value="">${emptyLabel || 'Optional'}</option>`;
    const blankOpt = includeBlank ? `<option value="">${emptyLabel || 'Optional'}</option>` : '';
    return (
      blankOpt +
      opts
        .map((val) => `<option value="${escapeHtml(val)}" ${isSel(val) ? 'selected' : ''}>${escapeHtml(val)}</option>`)
        .join('')
    );
  };

  return `
    <div style="border-top:1px solid var(--line-soft);padding-top:14px;margin-top:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:13.5px;">${escapeHtml(batchTitle || 'Drafts')} (${batchItems.length} ${batchItems.length === 1 ? 'track' : 'tracks'})</strong>
          <button type="button" class="btn-pill-outline btn-sm" id="toggle-select-all-batch-btn" style="padding:3px 9px;font-size:11.5px;">
            ${allSelected ? 'Deselect All' : 'Select All'}
          </button>
          <div class="segmented-tabs" role="tablist" aria-label="Bulk import content type">
            <button type="button" class="segmented-tab ${!isSfxBatch ? 'is-active' : ''}" data-batch-type="music">Music</button>
            <button type="button" class="segmented-tab ${isSfxBatch ? 'is-active' : ''}" data-batch-type="sfx">SFX</button>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-pill-outline btn-sm" id="fetch-all-batch-btn">Fetch All Metadata</button>
          <button type="button" class="btn-pill-outline btn-sm" id="clear-batch-btn">Clear</button>
          <button type="button" class="btn-pill-dark btn-sm" id="publish-batch-btn">Publish Selected (${selectedCount})</button>
        </div>
      </div>
      <div class="album-batch-list">
        ${batchItems
          .map((item, idx) => {
            const topFields = [];
            if (sourceSec) {
              topFields.push(`
                <div class="field-group">
                  <label class="field-label">${escapeHtml(sourceSec.label || 'Primary Source')}</label>
                  <select class="field-select b-source" data-idx="${idx}">
                    ${renderSelectOpts(sourceOpts, (s) => (item.source || 'Spotify') === s)}
                  </select>
                </div>
              `);
            }
            if (!isSfxBatch && langSec) {
              topFields.push(`
                <div class="field-group">
                  <label class="field-label">${escapeHtml(langSec.label || 'Language')}</label>
                  <select class="field-select b-language" data-idx="${idx}">
                    ${renderSelectOpts(langOpts, (l) => (item.language || langOpts[0] || '') === l)}
                  </select>
                </div>
              `);
            }
            topFields.push(`
              <div class="field-group">
                <label class="field-label">Length</label>
                <input class="field-input b-duration" data-idx="${idx}" value="${escapeHtml(item.duration || '')}" placeholder="${isSfxBatch ? 'e.g. 0:12' : 'e.g. 3:44'}" />
              </div>
            `);

            const itemEvents = item.events?.length ? item.events : item.event ? [item.event] : [];
            const itemFeels = item.feels?.length ? item.feels : item.feel ? [item.feel] : [];
            const normEra = normalizeEraValue(item.era || '');

            const builtinMeta = {
              event: {
                cls: 'b-event',
                isSelected: (val) => (itemEvents.length ? itemEvents.includes(val) : false),
                fallbackOpts: (tax.events || []).map((e) => e.id)
              },
              feel: {
                cls: 'b-feel',
                isSelected: (val) => (itemFeels.length ? itemFeels.includes(val) : false),
                fallbackOpts: tax.feels || []
              },
              genre: {
                cls: 'b-genre',
                isSelected: (val) => item.genre === val,
                fallbackOpts: tax.genres || []
              },
              pace: {
                cls: 'b-pace',
                isSelected: (val) => item.pace === val,
                fallbackOpts: tax.paces || []
              },
              vocalType: {
                cls: 'b-vocal',
                isSelected: (val) => item.vocalType === val,
                fallbackOpts: tax.vocalTypes || []
              },
              era: {
                cls: 'b-era',
                isSelected: (val) => normEra === val,
                fallbackOpts: tax.eras || [],
                allowBlank: true,
                touched: Boolean(item._eraTouched)
              },
              sfxCategory: {
                cls: 'b-sfx-category',
                isSelected: (val) => (item.sfxCategory || SFX_CATEGORIES[0]) === val,
                fallbackOpts: SFX_CATEGORIES
              }
            };

            const dynamicFields = [];
            visibleSections.forEach((sec) => {
              if (sec.key === 'source' || sec.key === 'language' || sec.key === 'lengthBucket') return;
              if (sec.isBuiltin) {
                const cfg = builtinMeta[sec.key];
                if (!cfg) return;
                const opts =
                  sec.key === 'event'
                    ? (tax.events || []).map((e) => e.id)
                    : Array.isArray(sec.options) && sec.options.length
                    ? sec.options
                    : cfg.fallbackOpts;
                dynamicFields.push(`
                  <div class="field-group">
                    <label class="field-label">${escapeHtml(sec.label)}</label>
                    <select class="field-select ${cfg.cls}" data-idx="${idx}" ${cfg.touched ? 'data-touched="1"' : ''}>
                      ${renderSelectOpts(opts, cfg.isSelected, 'Optional', Boolean(cfg.allowBlank))}
                    </select>
                  </div>
                `);
              } else {
                dynamicFields.push(renderCustomFilterControlHtml(sec, item.customFilters, { rowIdx: idx }));
              }
            });

            if (isSfxBatch) {
              dynamicFields.push(`
                <div class="field-group">
                  <label class="field-label">Tags</label>
                  <input class="field-input b-hidden-tags" data-idx="${idx}" value="${escapeHtml(Array.isArray(item.hiddenTags) ? item.hiddenTags.join(', ') : item.hiddenTags || '')}" placeholder="e.g. swoosh, transition, film burn" />
                </div>
              `);
            } else {
              dynamicFields.push(`
                <div class="field-group">
                  <label class="field-label">Cue Note</label>
                  <input class="field-input b-notes" data-idx="${idx}" value="${escapeHtml(item.notes || '')}" placeholder="Timestamp / note" />
                </div>
              `);
            }

            const previewId = `__preview_batch_${item._draftUid}`;
            const isPreviewActive = store.state.nowPlayingTrackId === previewId;
            const isPreviewPlaying = isPreviewActive && !store.state.nowPlayingPaused;
            const isPublishingThis = publishingBatchUid === item._draftUid;

            return `
              <div class="batch-row album-batch-row ${isPreviewActive ? 'is-playing' : ''}" data-batch-idx="${idx}" data-draft-uid="${escapeHtml(item._draftUid)}" data-preview-id="${previewId}" style="padding:12px 14px;border-radius:12px;background:rgba(255,255,255,0.72);border:1px solid var(--line-soft);">
                <div class="album-batch-card-header">
                  <div class="album-batch-card-meta">
                    <input type="checkbox" class="batch-check" data-idx="${idx}" ${item.selected !== false ? 'checked' : ''} />
                    <button type="button" class="play-circle-btn album-preview-play-btn" data-action="preview-batch-track" data-idx="${idx}" title="${isPreviewPlaying ? 'Pause preview' : 'Preview in Now Playing'}" aria-pressed="${isPreviewPlaying ? 'true' : 'false'}">
                      ${isPreviewPlaying ? icons.pause : icons.play}
                    </button>
                    <strong style="font-size:12.5px;">${isSfxBatch ? 'SFX' : 'Track'} ${idx + 1}</strong>
                    <span class="mini-tag">${escapeHtml(item.source || 'Spotify')}</span>
                    ${isSfxBatch ? '<span class="mini-tag mini-tag--sfx">SFX</span>' : item.genre ? `<span class="mini-tag">${escapeHtml(item.genre)}</span>` : ''}
                    <span class="mini-tag album-preview-status" style="display:${isPreviewActive ? 'inline-flex' : 'none'};">${isPreviewPlaying ? 'Playing' : 'Paused'}</span>
                  </div>
                  <button type="button" class="btn-pill-dark btn-sm album-card-publish-btn" data-action="publish-single-batch-track" data-idx="${idx}" ${isPublishingThis ? 'disabled' : ''}>
                    ${isPublishingThis ? 'Publishing...' : 'Publish'}
                  </button>
                </div>
                ${
                  item.publishError
                    ? `<div class="album-card-error" role="alert">${escapeHtml(item.publishError)}</div>`
                    : ''
                }

                <div class="grid-2" style="margin-top:0;">
                  <div class="field-group">
                    <label class="field-label">${isSfxBatch ? 'SFX Title' : 'Track Name'}</label>
                    <input class="field-input b-title" data-idx="${idx}" value="${escapeHtml(item.title || '')}" placeholder="${isSfxBatch ? 'e.g. Analog Tape Whoosh' : 'Track title'}" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">${isSfxBatch ? 'Creator / Artist (Optional)' : 'Artist'}</label>
                    <input class="field-input b-artist" data-idx="${idx}" value="${escapeHtml(item.artist || '')}" placeholder="${isSfxBatch ? 'Optional creator or pack name' : 'Artist name'}" />
                  </div>
                </div>

                <div class="${topFields.length >= 3 ? 'grid-3' : topFields.length === 2 ? 'grid-2' : ''}">
                  ${topFields.join('')}
                </div>

                <div class="field-group" style="margin-top:8px;">
                  <label class="field-label">Primary URL</label>
                  <input class="field-input b-url" data-idx="${idx}" type="url" value="${escapeHtml(item.url || '')}" placeholder="https://..." />
                </div>

                <div class="grid-3">
                  <div class="field-group">
                    <label class="field-label">Spotify Link</label>
                    <input class="field-input b-spotify" data-idx="${idx}" type="url" value="${escapeHtml(item.spotifyUrl || '')}" placeholder="Optional" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">SoundCloud Link</label>
                    <input class="field-input b-soundcloud" data-idx="${idx}" type="url" value="${escapeHtml(item.soundcloudUrl || '')}" placeholder="Optional" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">YouTube Link</label>
                    <input class="field-input b-youtube" data-idx="${idx}" type="url" value="${escapeHtml(item.youtubeUrl || '')}" placeholder="Optional" />
                  </div>
                </div>

                <div class="${isSfxBatch ? 'grid-2' : 'grid-3'}">
                  ${dynamicFields.join('')}
                </div>

                ${
                  isSfxBatch
                    ? `
                <div class="field-group" style="margin-top:8px;">
                  <label class="field-label">Cue Note (Optional)</label>
                  <input class="field-input b-notes" data-idx="${idx}" value="${escapeHtml(item.notes || '')}" placeholder="Timestamp / usage tip" />
                </div>`
                    : `
                <div class="grid-2">
                  <div class="field-group">
                    <label class="field-label">Type of Wedding</label>
                    <select class="field-select b-style" data-idx="${idx}">
                      <option value="both" ${(item.catalogStyle || 'both') === 'both' ? 'selected' : ''}>Both (Western &amp; South Asian)</option>
                      <option value="western" ${item.catalogStyle === 'western' ? 'selected' : ''}>Western (US, UK, Europe, Australia, etc.)</option>
                      <option value="south_asian" ${item.catalogStyle === 'south_asian' ? 'selected' : ''}>South Asian (Indian, Nepali, Sri Lankan, etc.)</option>
                    </select>
                  </div>
                  <div class="field-group">
                    <label class="field-label">Hidden Keywords</label>
                    <input class="field-input b-hidden-tags" data-idx="${idx}" ${item._hiddenTagsTouched ? 'data-touched="1"' : ''} value="${escapeHtml(Array.isArray(item.hiddenTags) ? item.hiddenTags.join(', ') : item.hiddenTags || '')}" placeholder="e.g. teaser, reel, highlight, haldi, acoustic cover" />
                  </div>
                </div>`
                }
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

function renderBatchTable(tax) {
  if (csvItems.length === 0) return '';
  const isSfxBatch = csvContentType === 'sfx';
  const batchSections = store.getFilterSections(isSfxBatch ? 'sfx' : 'music');
  const customBatchSections = batchSections.filter((s) => !s.isBuiltin && s.isVisible !== false);
  const getOpts = (key, fallback = []) => {
    const found = batchSections.find((s) => s.key === key);
    return found?.options?.length ? found.options : fallback;
  };
  const sourceOpts = getOpts('source', tax.sources || []);
  const sfxCatOpts = getOpts('sfxCategory', SFX_CATEGORIES);
  const eventOpts = getOpts('event', (tax.events || []).map((e) => e.id));
  const feelOpts = getOpts('feel', tax.feels || []);
  return `
    <div style="border-top:1px solid var(--line-soft);padding-top:14px;margin-top:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <strong style="font-size:13.5px;">${escapeHtml(csvTitle)} (${csvItems.length} tracks)</strong>
          <div class="segmented-tabs" role="tablist" aria-label="Bulk import content type">
            <button type="button" class="segmented-tab ${!isSfxBatch ? 'is-active' : ''}" data-batch-type="music">Music</button>
            <button type="button" class="segmented-tab ${isSfxBatch ? 'is-active' : ''}" data-batch-type="sfx">SFX</button>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-pill-outline btn-sm" id="fetch-all-batch-btn">Fetch All Metadata</button>
          <button type="button" class="btn-pill-outline btn-sm" id="clear-batch-btn">Clear</button>
          <button type="button" class="btn-pill-dark btn-sm" id="publish-batch-btn">Publish Selected ${isSfxBatch ? 'SFX' : 'Tracks'}</button>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px;max-height:420px;overflow-y:auto;">
        ${csvItems
          .map(
            (item, idx) => `
          <div class="batch-row" data-batch-idx="${idx}" style="padding:12px;border-radius:12px;background:rgba(255,255,255,0.72);border:1px solid var(--line-soft);">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;flex-wrap:wrap;">
              <input type="checkbox" class="batch-check" data-idx="${idx}" ${item.selected !== false ? 'checked' : ''} />
              <strong style="font-size:12.5px;">${isSfxBatch ? 'SFX' : 'Track'} ${idx + 1}</strong>
              <span class="mini-tag">${escapeHtml(item.source || 'Spotify')}</span>
              ${isSfxBatch ? '<span class="mini-tag mini-tag--sfx">SFX</span>' : item.genre ? `<span class="mini-tag">${escapeHtml(item.genre)}</span>` : ''}
            </div>
            <div class="grid-3" style="gap:8px;">
              <input class="field-input b-title" data-idx="${idx}" value="${escapeHtml(item.title)}" placeholder="Title" />
              <input class="field-input b-artist" data-idx="${idx}" value="${escapeHtml(item.artist)}" placeholder="${isSfxBatch ? 'Creator / Artist (Optional)' : 'Artist'}" />
              <input class="field-input b-duration" data-idx="${idx}" value="${escapeHtml(item.duration)}" placeholder="Length (e.g. 0:12)" />
            </div>
            ${
              isSfxBatch
                ? `
            <div class="grid-2" style="gap:8px;margin-top:8px;">
              <select class="field-select b-source" data-idx="${idx}">
                ${sourceOpts.map((s) => `<option value="${escapeHtml(s)}" ${item.source === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
              </select>
              <select class="field-select b-sfx-category" data-idx="${idx}">
                ${sfxCatOpts.map((cat) => `<option value="${escapeHtml(cat)}" ${(item.sfxCategory || sfxCatOpts[0] || '') === cat ? 'selected' : ''}>${escapeHtml(cat)}</option>`).join('')}
              </select>
            </div>
            <input class="field-input b-hidden-tags" data-idx="${idx}" value="${escapeHtml(Array.isArray(item.hiddenTags) ? item.hiddenTags.join(', ') : item.hiddenTags || '')}" placeholder="Tags (comma-separated, e.g. transition, whoosh)" style="margin-top:8px;" />
            `
                : `
            <div class="grid-3" style="gap:8px;margin-top:8px;">
              <select class="field-select b-source" data-idx="${idx}">
                ${sourceOpts.map((s) => `<option value="${escapeHtml(s)}" ${item.source === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
              </select>
              <select class="field-select b-event" data-idx="${idx}">
                ${eventOpts.map((evId) => `<option value="${escapeHtml(evId)}" ${item.event === evId ? 'selected' : ''}>${escapeHtml(evId)}</option>`).join('')}
              </select>
              <select class="field-select b-feel" data-idx="${idx}">
                ${feelOpts.map((f) => `<option value="${escapeHtml(f)}" ${item.feel === f ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('')}
              </select>
            </div>
            <div class="grid-2" style="gap:8px;margin-top:8px;">
              <select class="field-select b-style" data-idx="${idx}">
                <option value="both" ${(item.catalogStyle || 'both') === 'both' ? 'selected' : ''}>Both (Western &amp; South Asian)</option>
                <option value="western" ${item.catalogStyle === 'western' ? 'selected' : ''}>Western (US, UK, Europe, Australia, etc.)</option>
                <option value="south_asian" ${item.catalogStyle === 'south_asian' ? 'selected' : ''}>South Asian (Indian, Nepali, etc.)</option>
              </select>
              <input class="field-input b-hidden-tags" data-idx="${idx}" value="${escapeHtml(Array.isArray(item.hiddenTags) ? item.hiddenTags.join(', ') : item.hiddenTags || '')}" placeholder="Hidden keywords (comma-separated)" />
            </div>
            ${
              customBatchSections.length
                ? `<div class="grid-2 csv-custom-filters-grid" style="gap:8px;margin-top:8px;">
                    ${customBatchSections.map((sec) => renderCustomFilterControlHtml(sec, item.customFilters, { rowIdx: idx, csvInstruments: item.csvInstruments })).join('')}
                  </div>`
                : ''
            }
            `
            }
            <input class="field-input b-url" data-idx="${idx}" value="${escapeHtml(item.url)}" placeholder="Track link" style="margin-top:8px;" />
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `;
}

function getFilteredAdminTracks(tracks) {
  const q = adminTrackQuery.trim();
  if (!q) return tracks;
  return tracks.filter((t) => matchesTrackSearch(t, q, { titleArtistOnly: false }));
}

function renderAdminTrackRowsHtml(tracks) {
  if (tracks.length === 0) {
    return `<div style="font-size:13px;color:var(--ink-soft);">No tracks published yet.</div>`;
  }
  const filtered = getFilteredAdminTracks(tracks);
  if (filtered.length === 0) {
    return `<div style="font-size:13px;color:var(--ink-soft);padding:10px 0;">No tracks match "${escapeHtml(adminTrackQuery)}".</div>`;
  }
  const visible = filtered.slice(0, 100);
  return `
    <div style="display:flex;flex-direction:column;gap:8px;max-height:420px;overflow-y:auto;">
      ${visible
        .map(
          (t) => {
            const isSfxRow = t.contentType === 'sfx';
            const subParts = isSfxRow
              ? [t.artist, t.sfxCategory || 'SFX'].filter(Boolean)
              : [t.artist, (t.events || []).join(', '), t.genre || ''].filter(Boolean);
            return `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 12px;border-radius:12px;background:rgba(255,255,255,0.65);border:1px solid var(--line-soft);">
          <div style="min-width:0;">
            <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span>${escapeHtml(t.title)}</span>
              ${isSfxRow ? '<span class="mini-tag mini-tag--sfx">SFX</span>' : ''}
              <span class="mini-tag">${escapeHtml(t.source)}</span>
              <span class="mini-tag">${escapeHtml(t.duration)}</span>
            </div>
            <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(subParts.join(' · '))}</div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button type="button" class="btn-pill-outline btn-sm edit-track-btn" data-track-id="${t.id}">${icons.edit} Edit</button>
            <button type="button" class="btn-pill-outline btn-sm remove-track-btn" data-track-id="${t.id}" style="color:var(--danger);">Remove</button>
          </div>
        </div>
      `;
          }
        )
        .join('')}
      ${
        filtered.length > visible.length
          ? `<div style="font-size:12px;color:var(--ink-soft);text-align:center;padding:6px 0;">Showing top ${visible.length} of ${filtered.length} matching tracks — narrow your search to find specific songs faster.</div>`
          : ''
      }
    </div>
  `;
}

function renderSingleTrackFormHtml({ draft = {}, tax, editTrack = null, isSfxSingle = false, allowPreview = true }) {
  const activeType = isSfxSingle ? 'sfx' : 'music';
  const visibleSections = store.getFilterSections(activeType, { visibleOnly: true });
  const secByKey = new Map(visibleSections.map((s) => [s.key, s]));
  const sourceSec = secByKey.get('source');
  const langSec = secByKey.get('language');

  const topFields = [];
  if (sourceSec) {
    const opts = sourceSec.options?.length ? sourceSec.options : tax.sources || [];
    topFields.push(`
      <div class="field-group">
        <label class="field-label">${escapeHtml(sourceSec.label || 'Primary Source')}</label>
        <select class="field-select" id="cur-source">
          ${opts.map((s) => `<option value="${escapeHtml(s)}" ${(draft.source || 'Spotify') === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
        </select>
      </div>
    `);
  }
  if (!isSfxSingle && langSec) {
    const opts = langSec.options?.length ? langSec.options : tax.languages || [];
    topFields.push(`
      <div class="field-group">
        <label class="field-label">${escapeHtml(langSec.label || 'Language')}</label>
        <select class="field-select" id="cur-lang">
          ${opts.map((l) => `<option value="${escapeHtml(l)}" ${draft.language === l ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}
        </select>
      </div>
    `);
  }
  topFields.push(`
    <div class="field-group">
      <label class="field-label">Length</label>
      <input class="field-input" id="cur-duration" value="${escapeHtml(draft.duration || '')}" placeholder="${isSfxSingle ? 'e.g. 0:12' : 'e.g. 3:44'}" required />
    </div>
  `);

  const normDraftEra = normalizeEraValue(draft.era || '');
  const builtinFieldMeta = {
    event: {
      domId: 'cur-event',
      isSelected: (val) => Boolean(draft.events?.includes(val)),
      fallbackOpts: (tax.events || []).map((e) => e.id)
    },
    feel: {
      domId: 'cur-feel',
      isSelected: (val) => Boolean(draft.feels?.includes(val)),
      fallbackOpts: tax.feels || []
    },
    genre: {
      domId: 'cur-genre',
      isSelected: (val) => draft.genre === val,
      fallbackOpts: tax.genres || []
    },
    pace: {
      domId: 'cur-pace',
      isSelected: (val) => draft.pace === val,
      fallbackOpts: tax.paces || []
    },
    vocalType: {
      domId: 'cur-vocal',
      isSelected: (val) => draft.vocalType === val,
      fallbackOpts: tax.vocalTypes || []
    },
    era: {
      domId: 'cur-era',
      isSelected: (val) => normDraftEra === val,
      fallbackOpts: tax.eras || [],
      allowBlank: true,
      touched: Boolean(draft._eraTouched)
    },
    sfxCategory: {
      domId: 'cur-sfx-category',
      isSelected: (val) => (draft.sfxCategory || SFX_CATEGORIES[0]) === val,
      fallbackOpts: SFX_CATEGORIES,
      required: true
    }
  };

  const dynamicFields = [];
  visibleSections.forEach((sec) => {
    if (sec.key === 'source' || sec.key === 'language' || sec.key === 'lengthBucket') return;
    if (sec.isBuiltin) {
      const cfg = builtinFieldMeta[sec.key];
      if (!cfg) return;
      const opts = sec.key === 'event'
        ? (tax.events || []).map((e) => e.id)
        : Array.isArray(sec.options) && sec.options.length
        ? sec.options
        : cfg.fallbackOpts;
      const blankOption = cfg.allowBlank ? `<option value="">Optional</option>` : '';
      dynamicFields.push(`
        <div class="field-group">
          <label class="field-label">${escapeHtml(sec.label)}</label>
          <select class="field-select" id="${cfg.domId}" ${cfg.required ? 'required' : ''} ${cfg.touched ? 'data-touched="1"' : ''}>
            ${blankOption}${
              opts.length
                ? opts
                    .map((val) => `<option value="${escapeHtml(val)}" ${cfg.isSelected(val) ? 'selected' : ''}>${escapeHtml(val)}</option>`)
                    .join('')
                : cfg.allowBlank
                ? ''
                : `<option value="">Optional</option>`
            }
          </select>
        </div>
      `);
    } else {
      dynamicFields.push(renderCustomFilterControlHtml(sec, draft.customFilters));
    }
  });

  if (isSfxSingle) {
    dynamicFields.push(`
      <div class="field-group">
        <label class="field-label">Tags</label>
        <input class="field-input" id="cur-hidden-tags" value="${escapeHtml(Array.isArray(draft.hiddenTags) ? draft.hiddenTags.join(', ') : draft.hiddenTags || '')}" placeholder="e.g. swoosh, transition, film burn" />
      </div>
    `);
  } else {
    dynamicFields.push(`
      <div class="field-group">
        <label class="field-label">Cue Note</label>
        <input class="field-input" id="cur-notes" value="${escapeHtml(draft.notes || '')}" placeholder="Timestamp / note" />
      </div>
    `);
  }

  const hasAnySingleUrl = Boolean(
    String(draft.fetchInputUrl || draft.url || draft.spotifyUrl || draft.soundcloudUrl || draft.youtubeUrl || '').trim()
  );
  const isSinglePreviewActive = allowPreview && store.state.nowPlayingTrackId === '__preview_single';
  const isSinglePreviewPlaying = isSinglePreviewActive && !store.state.nowPlayingPaused;

  return `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap;">
            <div style="font-size:12px;font-weight:700;color:var(--ink-soft);text-transform:uppercase;letter-spacing:0.05em;">Content Type</div>
            <div class="segmented-tabs" role="tablist" aria-label="Track content type">
              <button type="button" class="segmented-tab ${!isSfxSingle ? 'is-active' : ''}" data-cur-type="music">Music</button>
              <button type="button" class="segmented-tab ${isSfxSingle ? 'is-active' : ''}" data-cur-type="sfx">SFX</button>
            </div>
          </div>

          <div style="display:flex;gap:8px;margin-bottom:14px;padding:10px;border-radius:12px;background:rgba(255,255,255,0.65);border:1px solid var(--line-soft);flex-wrap:wrap;align-items:center;">
            <input class="field-input" id="fetch-link-input" type="url" placeholder="Paste SoundCloud, YouTube, or Spotify link..." value="${escapeHtml(draft.fetchInputUrl || draft.url || '')}" style="flex:1;min-width:120px;" />
            ${
              allowPreview
                ? `<button type="button" class="btn-pill-outline btn-sm ${isSinglePreviewPlaying ? 'is-playing' : ''}" id="preview-single-btn" title="${isSinglePreviewPlaying ? 'Pause preview' : 'Preview track in Now Playing'}" aria-pressed="${isSinglePreviewPlaying ? 'true' : 'false'}" style="display:${hasAnySingleUrl ? 'inline-flex' : 'none'};align-items:center;gap:5px;">
                    ${isSinglePreviewPlaying ? icons.pause : icons.play} <span>${isSinglePreviewPlaying ? 'Pause' : 'Preview'}</span>
                  </button>`
                : ''
            }
            ${
              !editTrack && allowPreview && isNonEmptySingleDraft(draft)
                ? `<button type="button" class="btn-pill-outline btn-sm" id="clear-single-draft-btn">Clear</button>`
                : ''
            }
            <button type="button" class="btn-pill-dark btn-sm" id="fetch-link-btn">Fetch Details</button>
          </div>

          <form id="curate-track-form">
            <div class="grid-2" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">${isSfxSingle ? 'SFX Title' : 'Track Name'}</label>
                <input class="field-input" id="cur-title" value="${escapeHtml(draft.title || '')}" placeholder="${isSfxSingle ? 'e.g. Analog Tape Whoosh' : 'Track title'}" required />
              </div>
              <div class="field-group">
                <label class="field-label">${isSfxSingle ? 'Creator / Artist (Optional)' : 'Artist'}</label>
                <input class="field-input" id="cur-artist" value="${escapeHtml(draft.artist || '')}" placeholder="${isSfxSingle ? 'Optional creator or pack name' : 'Artist name'}" ${isSfxSingle ? '' : 'required'} />
              </div>
            </div>

            <div class="${topFields.length >= 3 ? 'grid-3' : topFields.length === 2 ? 'grid-2' : ''}" style="gap:10px;">
              ${topFields.join('')}
            </div>

            <div class="field-group">
              <label class="field-label">Primary URL</label>
              <input class="field-input" id="cur-url" type="url" value="${escapeHtml(draft.url || '')}" placeholder="https://..." required />
            </div>

            <div class="grid-3" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Spotify Link</label>
                <input class="field-input" id="cur-spotify" type="url" value="${escapeHtml(draft.spotifyUrl || '')}" placeholder="Optional" />
              </div>
              <div class="field-group">
                <label class="field-label">SoundCloud Link</label>
                <input class="field-input" id="cur-soundcloud" type="url" value="${escapeHtml(draft.soundcloudUrl || '')}" placeholder="Optional" />
              </div>
              <div class="field-group">
                <label class="field-label">YouTube Link</label>
                <input class="field-input" id="cur-youtube" type="url" value="${escapeHtml(draft.youtubeUrl || '')}" placeholder="Optional" />
              </div>
            </div>

            <div class="${isSfxSingle ? 'grid-2' : 'grid-3'}" style="gap:10px;">
              ${dynamicFields.join('')}
            </div>

            ${
              isSfxSingle
                ? `
            <div class="field-group">
              <label class="field-label">Cue Note (Optional)</label>
              <input class="field-input" id="cur-notes" value="${escapeHtml(draft.notes || '')}" placeholder="Timestamp / usage tip" />
            </div>
            `
                : `
            <div class="grid-2" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Type of Wedding</label>
                <select class="field-select" id="cur-catalog-style">
                  <option value="both" ${(draft.catalogStyle || 'both') === 'both' ? 'selected' : ''}>Both (Western &amp; South Asian)</option>
                  <option value="western" ${draft.catalogStyle === 'western' ? 'selected' : ''}>Western (US, UK, Europe, Australia, etc.)</option>
                  <option value="south_asian" ${draft.catalogStyle === 'south_asian' ? 'selected' : ''}>South Asian (Indian, Nepali, Sri Lankan, etc.)</option>
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Hidden Keywords</label>
                <input class="field-input" id="cur-hidden-tags" ${draft._hiddenTagsTouched ? 'data-touched="1"' : ''} value="${escapeHtml(Array.isArray(draft.hiddenTags) ? draft.hiddenTags.join(', ') : draft.hiddenTags || '')}" placeholder="e.g. teaser, reel, highlight, haldi, acoustic cover" />
              </div>
            </div>
            `
            }

            <button type="submit" id="curate-submit-btn" class="btn-pill-dark" style="${editTrack ? '' : 'width:100%;'}">${editTrack ? (isSfxSingle ? 'Save SFX Changes' : 'Save Track Changes') : isSfxSingle ? 'Publish SFX' : 'Publish Track'}</button>
          </form>`;
}

function renderTracksTab(editTrack, tracks, tax) {
  const draft = singleDraft || editTrack || {};
  const isSfxSingle = draft.contentType === 'sfx';
  return `
    <div style="display:flex;flex-direction:column;gap:20px;">
      <div class="card-surface">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
          <h3 style="margin:0;font-size:15px;font-weight:700;">
            ${editTrack ? `Edit Track: ${escapeHtml(editTrack.title)}` : 'Import Tracks'}
          </h3>
          ${
            editTrack
              ? `<button type="button" class="btn-pill-outline btn-sm" id="cancel-edit-track">Cancel Edit</button>`
              : `
            <div class="segmented-tabs">
              <button type="button" class="segmented-tab ${importMode === 'single' ? 'is-active' : ''}" data-imp-mode="single">Single Track</button>
              <button type="button" class="segmented-tab ${importMode === 'batch' ? 'is-active' : ''}" data-imp-mode="batch">Album / Links</button>
              <button type="button" class="segmented-tab ${importMode === 'csv' ? 'is-active' : ''}" data-imp-mode="csv">CSV Upload</button>
            </div>`
          }
        </div>

        ${
          !editTrack && importMode === 'csv'
            ? `
          <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:14px;border-radius:12px;background:rgba(255,255,255,0.65);border:1px solid var(--line-soft);">
            <div>
              <div style="font-weight:700;font-size:13.5px;">Upload Track Links CSV</div>
              <div style="font-size:12px;color:var(--ink-soft);margin-top:2px;">Upload a links-only CSV (one URL per row, with or without headers) or a metadata CSV. Click "Fetch All Metadata" before publishing.</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn-pill-outline btn-sm" id="download-sample-csv">Sample CSV</button>
              <label class="btn-pill-dark btn-sm" style="cursor:pointer;">
                Choose CSV File
                <input type="file" id="csv-upload-input" accept=".csv,text/csv" style="display:none;" />
              </label>
            </div>
          </div>
          ${renderBatchTable(tax)}
          `
            : !editTrack && importMode === 'batch'
            ? `
          <div style="margin-bottom:8px;">
            <label class="field-label">Album Link or Multiple Track Links (one per line)</label>
            <div style="display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap;">
              <textarea class="field-textarea" id="batch-input" rows="3" placeholder="Paste an album link or paste multiple Spotify/SoundCloud/YouTube song URLs (one per line)...">${escapeHtml(batchInputText)}</textarea>
              <button type="button" class="btn-pill-dark btn-sm" id="fetch-batch-btn">Fetch All Tracks</button>
            </div>
          </div>
          ${renderAlbumLinksBatchTable(tax)}
          `
            : renderSingleTrackFormHtml({ draft, tax, editTrack, isSfxSingle })
        }
      </div>

      <div class="card-surface">
        <div class="section-header" style="margin-bottom:12px;flex-wrap:wrap;gap:10px;">
          <h3 style="margin:0;font-size:15px;font-weight:700;" id="admin-tracks-heading">
            Manage &amp; Edit Catalogue Tracks (${getFilteredAdminTracks(tracks).length}${adminTrackQuery.trim() ? ` of ${tracks.length}` : ''})
          </h3>
          ${
            tracks.length > 0
              ? `
            <div class="search-pill-wrap" style="max-width:300px;margin:0;">
              ${icons.search}
              <input
                class="search-pill-input"
                id="admin-track-search"
                type="text"
                placeholder="Search title, artist, source..."
                value="${escapeHtml(adminTrackQuery)}"
              />
              ${adminTrackQuery ? `<button type="button" class="search-clear-btn" id="clear-admin-track-search">✕</button>` : ''}
            </div>`
              : ''
          }
        </div>
        <div id="admin-tracks-list">
          ${renderAdminTrackRowsHtml(tracks)}
        </div>
      </div>
    </div>
  `;
}

function renderPrebuiltTab(editPrebuilt, prebuiltPlaylists, isAdmin) {
  const focusLabel = (style) =>
    style === 'south_asian' ? 'South Asian' : style === 'western' ? 'Western' : 'Both';
  return `
    <div class="card-surface" style="max-width:680px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <h3 style="margin:0;font-size:15px;font-weight:700;">
          ${editPrebuilt ? `Edit Handcrafted: ${escapeHtml(editPrebuilt.title)}` : 'Handcrafted Playlists'}
        </h3>
        ${editPrebuilt && isAdmin ? `<button type="button" class="btn-pill-outline btn-sm" id="cancel-edit-prebuilt">New</button>` : ''}
      </div>

      ${
        prebuiltPlaylists.length > 0
          ? `
        <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px;">
          ${prebuiltPlaylists
            .map(
              (pl) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:12px;background:rgba(255,255,255,0.65);border:1px solid ${editingPrebuiltId === pl.id ? '#14161b' : 'var(--line-soft)'};">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <img src="${escapeHtml(pl.thumbnail || '')}" alt="" style="width:36px;height:36px;border-radius:8px;object-fit:cover;flex-shrink:0;" />
                <div style="min-width:0;">
                  <div style="font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                    ${escapeHtml(pl.title)}
                    <span class="mini-tag" style="margin-left:6px;">${escapeHtml(focusLabel(pl.catalogStyle || 'both'))}</span>
                  </div>
                  <div style="font-size:11px;color:var(--ink-soft);">${pl.trackIds.length} tracks · ${escapeHtml(pl.tag)}</div>
                </div>
              </div>
              <div style="display:flex;gap:6px;">
                <button type="button" class="btn-pill-outline btn-sm manage-prebuilt-tracks-btn" data-prebuilt-id="${pl.id}">Tracks</button>
                ${
                  isAdmin
                    ? `<button type="button" class="btn-pill-outline btn-sm edit-prebuilt-btn" data-prebuilt-id="${pl.id}">${icons.edit} Edit</button>
                       <button type="button" class="btn-pill-outline btn-sm delete-prebuilt-btn" data-prebuilt-id="${pl.id}" style="color:var(--danger);" title="Delete playlist">✕</button>`
                    : ''
                }
              </div>
            </div>
          `
            )
            .join('')}
        </div>`
          : `<div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">No handcrafted playlists yet.</div>`
      }

      ${
        isAdmin
          ? `
        <form id="curate-prebuilt-form" style="border-top:1px solid var(--line-soft);padding-top:12px;">
          <input type="hidden" id="pre-edit-id" value="${escapeHtml(editPrebuilt?.id || '')}" />
          <div class="grid-3" style="gap:10px;">
            <div class="field-group">
              <label class="field-label">Playlist Title</label>
              <input class="field-input" id="pre-title" value="${escapeHtml(editPrebuilt?.title || '')}" placeholder="Playlist title" required />
            </div>
            <div class="field-group">
              <label class="field-label">Tag</label>
              <input class="field-input" id="pre-tag" value="${escapeHtml(editPrebuilt?.tag || '')}" placeholder="CEREMONY" required />
            </div>
            <div class="field-group">
              <label class="field-label">Type of Wedding</label>
              <select class="field-select" id="pre-catalog-style">
                <option value="both" ${(editPrebuilt?.catalogStyle || 'both') === 'both' ? 'selected' : ''}>Both</option>
                <option value="western" ${editPrebuilt?.catalogStyle === 'western' ? 'selected' : ''}>Western</option>
                <option value="south_asian" ${editPrebuilt?.catalogStyle === 'south_asian' ? 'selected' : ''}>South Asian</option>
              </select>
            </div>
          </div>

          <div class="field-group">
            <label class="field-label">Thumbnail (Upload Image or URL)</label>
            <div style="display:flex;gap:8px;align-items:center;">
              <input class="field-input" id="pre-thumb-url" value="${escapeHtml(prebuiltDraftThumb || editPrebuilt?.thumbnail || '/assets/thumbnails/ev-teaser.jpg')}" placeholder="/assets/thumbnails/..." />
              <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
                Upload
                <input type="file" id="pre-thumb-upload" accept="image/*" style="display:none;" />
              </label>
            </div>
          </div>

          <button type="submit" class="btn-pill-dark btn-sm">${editPrebuilt ? 'Save Playlist Changes' : 'Publish Handcrafted Playlist'}</button>
        </form>`
          : `<div style="font-size:12.5px;color:var(--ink-soft);">You can click <strong>Tracks</strong> above to view/remove tracks, or add songs to Handcrafted playlists from Explore.</div>`
      }
    </div>
  `;
}

function renderTaxonomiesTab(tax) {
  const cleanType = filterManagerTab === 'sfx' ? 'sfx' : 'music';
  const musicCount = store.getFilterSections('music').length;
  const sfxCount = store.getFilterSections('sfx').length;
  const sections = store.getFilterSections(cleanType);

  const allEvents = tax.events || [];
  const countByFocus = {
    all: allEvents.length,
    western: allEvents.filter((ev) => (ev.catalogStyle || 'both') === 'western').length,
    south_asian: allEvents.filter((ev) => (ev.catalogStyle || 'both') === 'south_asian').length,
    both: allEvents.filter((ev) => (ev.catalogStyle || 'both') === 'both').length
  };
  const filteredEvents =
    eventFocusTab === 'all'
      ? allEvents
      : allEvents.filter((ev) => (ev.catalogStyle || 'both') === eventFocusTab);
  const editEv = editingEventId ? allEvents.find((ev) => ev.id === editingEventId) : null;
  const focusBadgeText = (style) =>
    style === 'south_asian' ? 'South Asian' : style === 'western' ? 'Western' : 'Both';

  const eventsCardHtml =
    cleanType === 'music'
      ? `
      <div class="card-surface">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <div>
            <h3 style="margin:0;font-size:15px;font-weight:700;">Wedding Events Order &amp; Cards (Home &amp; Filters)</h3>
            <div style="font-size:11.5px;color:var(--ink-soft);margin-top:2px;">Drag rows to reorder cards cleanly.</div>
          </div>
          <div class="segmented-tabs">
            <button type="button" class="segmented-tab ${eventFocusTab === 'all' ? 'is-active' : ''}" data-ev-focus-tab="all">All (${countByFocus.all})</button>
            <button type="button" class="segmented-tab ${eventFocusTab === 'western' ? 'is-active' : ''}" data-ev-focus-tab="western">Western (${countByFocus.western})</button>
            <button type="button" class="segmented-tab ${eventFocusTab === 'south_asian' ? 'is-active' : ''}" data-ev-focus-tab="south_asian">South Asian (${countByFocus.south_asian})</button>
            <button type="button" class="segmented-tab ${eventFocusTab === 'both' ? 'is-active' : ''}" data-ev-focus-tab="both">Both (${countByFocus.both})</button>
          </div>
        </div>
        <div id="events-dnd-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:14px;">
          ${
            filteredEvents.length === 0
              ? `<div style="font-size:12.5px;color:var(--ink-soft);padding:10px;">No events in this wedding focus category yet.</div>`
              : filteredEvents
                  .map((ev, visIdx) => {
                    const evStyle = ev.catalogStyle || 'both';
                    return `
            <div class="dnd-item dnd-event-row" draggable="true" data-dnd-event-id="${escapeHtml(ev.id)}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 11px;border-radius:10px;background:rgba(255,255,255,0.68);border:1px solid ${editingEventId === ev.id ? '#14161b' : 'var(--line-soft)'};">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
                <span class="dnd-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
                <img src="${escapeHtml(ev.thumbnail || '/assets/thumbnails/ev-teaser.jpg')}" alt="" style="width:32px;height:32px;border-radius:6px;object-fit:cover;flex-shrink:0;" />
                <div style="min-width:0;">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span style="font-size:13px;font-weight:700;">${visIdx + 1}. ${escapeHtml(ev.id)}</span>
                    <span class="mini-tag">${escapeHtml(focusBadgeText(evStyle))}</span>
                  </div>
                  ${ev.subtitle ? `<div style="font-size:11px;color:var(--ink-soft);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(ev.subtitle)}</div>` : ''}
                </div>
              </div>
              <div style="display:flex;gap:4px;align-items:center;flex-shrink:0;">
                <button type="button" class="btn-pill-outline btn-sm edit-event-btn" data-event-id="${escapeHtml(ev.id)}">${icons.edit} Edit</button>
                <button type="button" class="btn-pill-outline btn-sm remove-event-btn" data-event-id="${escapeHtml(ev.id)}" style="color:var(--danger);">✕</button>
              </div>
            </div>
          `;
                  })
                  .join('')
          }
        </div>
        <form id="add-event-form" style="border-top:1px solid var(--line-soft);padding-top:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <span style="font-size:12.5px;font-weight:700;">${editEv ? `Edit Event: ${escapeHtml(editEv.id)}` : 'Add Wedding Event Card'}</span>
            ${editEv ? `<button type="button" class="btn-pill-outline btn-sm" id="cancel-edit-event">Cancel Edit</button>` : ''}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <input class="field-input" id="new-ev-name" value="${escapeHtml(editEv?.id || '')}" placeholder="Event name (e.g. Roka)" style="flex:1;min-width:140px;" required />
            <input class="field-input" id="new-ev-sub" value="${escapeHtml(editEv?.subtitle || '')}" placeholder="Short subtitle" style="flex:1.2;min-width:150px;" />
            <select class="field-select" id="new-ev-focus" style="width:auto;" title="Wedding Focus">
              <option value="both" ${(editEv?.catalogStyle || (eventFocusTab !== 'all' ? eventFocusTab : 'both')) === 'both' ? 'selected' : ''}>Both</option>
              <option value="western" ${(editEv?.catalogStyle || (eventFocusTab !== 'all' ? eventFocusTab : 'both')) === 'western' ? 'selected' : ''}>Western</option>
              <option value="south_asian" ${(editEv?.catalogStyle || (eventFocusTab !== 'all' ? eventFocusTab : 'both')) === 'south_asian' ? 'selected' : ''}>South Asian</option>
            </select>
            <input class="field-input" id="new-ev-thumb" value="${escapeHtml(eventDraftThumb || editEv?.thumbnail || '')}" placeholder="Image URL or upload" style="flex:1.2;min-width:160px;" />
            <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
              Upload Image
              <input type="file" id="new-ev-thumb-upload" accept="image/*" style="display:none;" />
            </label>
            <button type="submit" class="btn-pill-dark btn-sm">${editEv ? 'Save Event' : '+ Add Event'}</button>
          </div>
        </form>
      </div>`
      : '';

  return `
    <div style="display:flex;flex-direction:column;gap:18px;">
      <div class="card-surface" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:14px 18px;">
        <div>
          <h3 style="margin:0;font-size:15px;font-weight:700;">Filter Section Manager</h3>
          <div style="font-size:12px;color:var(--ink-soft);margin-top:2px;">
            Rename, hide/show, or add custom filter sections across Import, Quick Add, Main Explore &amp; Couple Portals.
          </div>
        </div>
        <div class="segmented-tabs" role="tablist" aria-label="Filter content type">
          <button type="button" class="segmented-tab ${cleanType === 'music' ? 'is-active' : ''}" data-filter-mgr-type="music">Music (${musicCount})</button>
          <button type="button" class="segmented-tab ${cleanType === 'sfx' ? 'is-active' : ''}" data-filter-mgr-type="sfx">SFX (${sfxCount})</button>
        </div>
      </div>

      ${eventsCardHtml}

      <div class="card-surface" style="padding:14px 18px;">
        <div style="font-weight:700;font-size:13.5px;margin-bottom:10px;">Add Custom ${cleanType === 'sfx' ? 'SFX' : 'Music'} Filter Section</div>
        <form id="add-custom-filter-section-form" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <input class="field-input" id="new-filter-sec-label" placeholder="${cleanType === 'sfx' ? 'e.g. Intensity / Microphone' : 'e.g. Instrument / Scene'}" style="flex:1;min-width:180px;" required />
          <input class="field-input" id="new-filter-sec-options" placeholder="Initial options (comma-separated, e.g. Piano, Strings, Brass)" style="flex:1.6;min-width:220px;" />
          <button type="submit" class="btn-pill-dark btn-sm">+ Add Filter Section</button>
        </form>
      </div>

      <div class="grid-2">
        ${sections
          .map((sec) => {
            const composite = `${sec.contentType}:${sec.key}`;
            const isRenaming = editingSectionKey === composite;
            const items = sec.key === 'event' && sec.contentType === 'music' ? allEvents.map((e) => e.id) : sec.options || [];
            return `
              <div class="card-surface" data-filter-section-card="${escapeHtml(composite)}" style="${!sec.isVisible ? 'opacity:0.74;' : ''}">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
                  ${
                    isRenaming
                      ? `
                    <form class="rename-section-form" data-sec-type="${escapeHtml(sec.contentType)}" data-sec-key="${escapeHtml(sec.key)}" style="display:flex;gap:6px;flex:1;min-width:190px;align-items:center;">
                      <input class="field-input" name="label" value="${escapeHtml(sec.label)}" style="padding:6px 10px;font-size:13px;font-weight:700;" required />
                      <button type="submit" class="btn-pill-dark btn-sm">Save</button>
                      <button type="button" class="btn-pill-outline btn-sm cancel-rename-sec-btn">Cancel</button>
                    </form>`
                      : `
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <h4 style="margin:0;font-size:14px;font-weight:700;">${escapeHtml(sec.label)}</h4>
                      <span class="mini-tag">${sec.isBuiltin ? 'Built-in' : 'Custom'}</span>
                      ${!sec.isVisible ? `<span class="mini-tag" style="color:var(--danger);">Hidden</span>` : ''}
                    </div>
                    <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
                      <button type="button" class="btn-pill-outline btn-sm start-rename-sec-btn" data-sec-type="${escapeHtml(sec.contentType)}" data-sec-key="${escapeHtml(sec.key)}">${icons.edit} Rename</button>
                      <button type="button" class="${sec.isVisible ? 'btn-pill-outline' : 'btn-pill-dark'} btn-sm toggle-sec-vis-btn" data-sec-type="${escapeHtml(sec.contentType)}" data-sec-key="${escapeHtml(sec.key)}">${sec.isVisible ? 'Hide' : 'Show'}</button>
                      ${
                        !sec.isBuiltin
                          ? `<button type="button" class="btn-pill-outline btn-sm delete-sec-btn" data-sec-type="${escapeHtml(sec.contentType)}" data-sec-key="${escapeHtml(sec.key)}" style="color:var(--danger);" title="Delete custom filter">✕</button>`
                          : ''
                      }
                    </div>`
                  }
                </div>

                <div style="display:flex;flex-direction:column;gap:5px;margin-bottom:12px;">
                  ${
                    items.length === 0
                      ? `<div style="font-size:12px;color:var(--ink-soft);padding:4px 2px;">No options added yet.</div>`
                      : items
                          .map((val, idx) => {
                            const optComposite = `${composite}::${val}`;
                            const isEditingOpt = editingOptionKey === optComposite;
                            const isEvent = sec.contentType === 'music' && sec.key === 'event';
                            return `
                    <div class="dnd-item dnd-tax-row" ${isEvent ? '' : 'draggable="true"'} data-dnd-sec-type="${escapeHtml(sec.contentType)}" data-dnd-tax-key="${escapeHtml(sec.key)}" data-dnd-tax-idx="${idx}" style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 10px;border-radius:10px;background:rgba(255,255,255,0.68);border:1px solid var(--line-soft);font-size:12.5px;">
                      ${
                        isEditingOpt
                          ? `
                        <form class="edit-opt-form" data-sec-type="${escapeHtml(sec.contentType)}" data-sec-key="${escapeHtml(sec.key)}" data-old-val="${escapeHtml(val)}" style="display:flex;gap:6px;flex:1;align-items:center;">
                          <input class="field-input" name="newVal" value="${escapeHtml(val)}" style="padding:4px 8px;font-size:12.5px;" required />
                          <button type="submit" class="btn-pill-dark btn-sm" style="padding:3px 9px;font-size:11.5px;">Save</button>
                          <button type="button" class="btn-pill-outline btn-sm cancel-edit-opt-btn" style="padding:3px 8px;font-size:11.5px;">Cancel</button>
                        </form>`
                          : `
                        <span style="display:flex;align-items:center;gap:7px;min-width:0;">
                          ${isEvent ? '' : `<span class="dnd-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>`}
                          <span>${escapeHtml(val)}</span>
                        </span>
                        <div style="display:flex;gap:4px;">
                          <button type="button" class="btn-pill-outline btn-sm start-edit-opt-btn" data-sec-type="${escapeHtml(sec.contentType)}" data-sec-key="${escapeHtml(sec.key)}" data-opt-val="${escapeHtml(val)}" style="padding:2px 7px;font-size:11.5px;">Edit</button>
                          <button type="button" class="btn-pill-outline btn-sm remove-tax-btn" data-sec-type="${escapeHtml(sec.contentType)}" data-tax-key="${escapeHtml(sec.key)}" data-tax-val="${escapeHtml(val)}" style="padding:2px 7px;color:var(--danger);">✕</button>
                        </div>`
                      }
                    </div>
                  `;
                          })
                          .join('')
                  }
                </div>
                <form class="add-tax-form" data-sec-type="${escapeHtml(sec.contentType)}" data-tax-key="${escapeHtml(sec.key)}" style="display:flex;gap:8px;">
                  <input class="field-input" name="val" placeholder="Add option to ${escapeHtml(sec.label.toLowerCase())}..." style="padding:7px 11px;font-size:12.5px;" required />
                  <button type="submit" class="btn-pill-dark btn-sm">Add</button>
                </form>
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

function renderTeamTab(curatorTeam, isAdmin) {
  return `
    <div class="card-surface" style="max-width:680px;">
      <h3 style="margin:0 0 12px;font-size:15px;font-weight:700;">WedHub Team Members</h3>
      ${
        isAdmin
          ? `
        <form id="invite-curator-form" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px;">
          <input class="field-input" id="cur-tm-name" placeholder="Name" style="flex:1;min-width:130px;" required />
          <input class="field-input" id="cur-tm-email" type="email" placeholder="email@wedhub.in" style="flex:1.4;min-width:160px;" required />
          <select class="field-select" id="cur-tm-role" style="width:auto;">
            <option value="wedhub_team">WedHub Team</option>
            <option value="wedhub_admin">WedHub Admin</option>
          </select>
          <button type="submit" class="btn-pill-dark btn-sm">Invite</button>
        </form>`
          : ''
      }

      <div style="display:flex;flex-direction:column;gap:8px;">
        ${curatorTeam
          .map(
            (m) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:12px;background:rgba(255,255,255,0.68);border:1px solid var(--line-soft);">
            <div>
              <div style="font-weight:700;font-size:13.5px;">${escapeHtml(m.name)} <span class="mini-tag">${escapeHtml(m.status || 'Active')}</span></div>
              <div style="font-size:12px;color:var(--ink-soft);">${escapeHtml(m.email)}</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="mini-tag">${m.role === 'wedhub_admin' ? 'WedHub Admin' : 'WedHub Team'}</span>
              ${
                m.status === 'Active'
                  ? `<span class="mini-tag" style="color:var(--success);">Joined</span>`
                  : isAdmin
                  ? `<button type="button" class="btn-pill-outline btn-sm copy-cur-invite-btn" data-email="${escapeHtml(m.email)}" data-role="${escapeHtml(m.role)}">${icons.copy} Invite Link</button>`
                  : `<span class="mini-tag">Pending</span>`
              }
              ${
                isAdmin && curatorTeam.length > 1
                  ? `<button type="button" class="btn-pill-outline btn-sm remove-curator-btn" data-id="${m.id}" style="color:var(--danger);">Remove</button>`
                  : ''
              }
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `;
}

function collectCustomFiltersFromContainer(containerEl, existing = {}) {
  const customFilters = { ...(existing || {}) };
  if (!containerEl) return customFilters;
  containerEl.querySelectorAll('select[data-custom-filter-key]').forEach((el) => {
    const k = el.dataset.customFilterKey;
    if (!k) return;
    if (el.value) customFilters[k] = el.value;
    else delete customFilters[k];
  });
  containerEl.querySelectorAll('.multi-checklist-dropdown[data-custom-filter-key]').forEach((dd) => {
    const k = dd.dataset.customFilterKey;
    if (!k) return;
    const vals = Array.from(dd.querySelectorAll('input.multi-checklist-checkbox:checked'))
      .map((chk) => chk.value.trim())
      .filter(Boolean);
    if (vals.length > 0) customFilters[k] = vals;
    else delete customFilters[k];
  });
  return customFilters;
}

function syncBatchRowsFromDom() {
  document.querySelectorAll('.batch-row').forEach((row) => {
    const idx = Number(row.dataset.batchIdx);
    const isRichAlbumRow = row.classList.contains('album-batch-row');
    const prev = isRichAlbumRow ? batchItems[idx] : csvItems[idx];
    if (!prev) return;
    const hiddenTagsVal = (row.querySelector('.b-hidden-tags')?.value || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const customFilters = collectCustomFiltersFromContainer(row, prev.customFilters);

    if (!isRichAlbumRow) {
      csvItems[idx] = {
        ...prev,
        selected: Boolean(row.querySelector('.batch-check')?.checked),
        title: row.querySelector('.b-title')?.value.trim() || '',
        artist: row.querySelector('.b-artist')?.value.trim() || '',
        duration: row.querySelector('.b-duration')?.value.trim() || prev.duration || '',
        source: row.querySelector('.b-source')?.value || prev.source || 'Spotify',
        event: row.querySelector('.b-event')?.value || prev.event || 'Pre-Wedding',
        feel: row.querySelector('.b-feel')?.value || prev.feel || 'Romantic',
        catalogStyle: row.querySelector('.b-style')?.value || prev.catalogStyle || 'both',
        sfxCategory: row.querySelector('.b-sfx-category')?.value || prev.sfxCategory || SFX_CATEGORIES[0],
        customFilters,
        hiddenTags: hiddenTagsVal,
        url: row.querySelector('.b-url')?.value.trim() || ''
      };
      return;
    }

    const elOrPrev = (sel, fallbackVal = '') => {
      const el = row.querySelector(sel);
      return el ? el.value : fallbackVal;
    };
    const eventVal = elOrPrev('.b-event', prev.events?.[0] || prev.event || '').trim();
    const feelVal = elOrPrev('.b-feel', prev.feels?.[0] || prev.feel || '').trim();
    const genreEl = row.querySelector('.b-genre');
    const eraEl = row.querySelector('.b-era');
    const hiddenEl = row.querySelector('.b-hidden-tags');

    batchItems[idx] = {
      ...prev,
      selected: Boolean(row.querySelector('.batch-check')?.checked),
      title: row.querySelector('.b-title')?.value.trim() || '',
      artist: row.querySelector('.b-artist')?.value.trim() || '',
      duration: row.querySelector('.b-duration')?.value.trim() || '',
      source: elOrPrev('.b-source', prev.source || 'Spotify'),
      language: elOrPrev('.b-language', prev.language || ''),
      url: row.querySelector('.b-url')?.value.trim() || '',
      spotifyUrl: row.querySelector('.b-spotify')?.value.trim() || '',
      soundcloudUrl: row.querySelector('.b-soundcloud')?.value.trim() || '',
      youtubeUrl: row.querySelector('.b-youtube')?.value.trim() || '',
      event: eventVal || prev.event || 'Pre-Wedding',
      events: eventVal ? [eventVal] : prev.events || [],
      feel: feelVal || prev.feel || 'Romantic',
      feels: feelVal ? [feelVal] : prev.feels || [],
      genre: genreEl ? genreEl.value : prev.genre || '',
      _genreTouched: prev._genreTouched || genreEl?.dataset.touched === '1',
      pace: elOrPrev('.b-pace', prev.pace || ''),
      vocalType: elOrPrev('.b-vocal', prev.vocalType || ''),
      era: eraEl ? normalizeEraValue(eraEl.value) : normalizeEraValue(prev.era || ''),
      _eraTouched: prev._eraTouched || eraEl?.dataset.touched === '1',
      sfxCategory: elOrPrev('.b-sfx-category', prev.sfxCategory || SFX_CATEGORIES[0]),
      notes: row.querySelector('.b-notes')?.value || '',
      catalogStyle: elOrPrev('.b-style', prev.catalogStyle || 'both') || 'both',
      customFilters,
      hiddenTags: hiddenTagsVal,
      _hiddenTagsTouched: prev._hiddenTagsTouched || hiddenEl?.dataset.touched === '1'
    };
  });
}

function collectCustomFiltersFromForm(existing = {}) {
  return collectCustomFiltersFromContainer(
    typeof document !== 'undefined' ? document.getElementById('curate-track-form') : null,
    existing
  );
}

function snapshotSingleForm() {
  const val = (id) => document.getElementById(id)?.value || '';
  const hasEl = (id) => Boolean(document.getElementById(id));
  const activeTypeBtn = document.querySelector('[data-cur-type].is-active');
  const contentType = activeTypeBtn?.dataset?.curType === 'sfx' ? 'sfx' : 'music';
  const baseEdit = editingTrackId ? store.state.tracks.find((t) => t.id === editingTrackId) : null;
  const fallback = singleDraft || baseEdit || {};
  return {
    contentType,
    fetchInputUrl: val('fetch-link-input').trim(),
    title: val('cur-title'),
    artist: val('cur-artist'),
    source: hasEl('cur-source') ? val('cur-source') || 'Spotify' : fallback.source || 'Spotify',
    language: hasEl('cur-lang') ? val('cur-lang') : fallback.language || '',
    duration: val('cur-duration'),
    url: val('cur-url'),
    spotifyUrl: val('cur-spotify'),
    soundcloudUrl: val('cur-soundcloud'),
    youtubeUrl: val('cur-youtube'),
    sfxCategory: hasEl('cur-sfx-category') ? val('cur-sfx-category') || SFX_CATEGORIES[0] : fallback.sfxCategory || SFX_CATEGORIES[0],
    events: hasEl('cur-event') ? (val('cur-event') ? [val('cur-event')] : []) : fallback.events || [],
    feels: hasEl('cur-feel') ? (val('cur-feel') ? [val('cur-feel')] : []) : fallback.feels || [],
    genre: hasEl('cur-genre') ? val('cur-genre') : fallback.genre || '',
    pace: hasEl('cur-pace') ? val('cur-pace') : fallback.pace || '',
    vocalType: hasEl('cur-vocal') ? val('cur-vocal') : fallback.vocalType || '',
    era: hasEl('cur-era') ? normalizeEraValue(val('cur-era')) : normalizeEraValue(fallback.era || ''),
    _eraTouched: Boolean(document.getElementById('cur-era')?.dataset.touched === '1' || fallback._eraTouched),
    _autoEra: fallback._autoEra || '',
    notes: val('cur-notes'),
    catalogStyle: val('cur-catalog-style') || 'both',
    customFilters: collectCustomFiltersFromForm(fallback.customFilters),
    hiddenTags: val('cur-hidden-tags')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    _hiddenTagsTouched: Boolean(document.getElementById('cur-hidden-tags')?.dataset.touched === '1' || fallback._hiddenTagsTouched),
    _autoHiddenTags: Array.isArray(fallback._autoHiddenTags) ? fallback._autoHiddenTags : []
  };
}

async function fetchAndApplySingleTrackMeta(url, { fallbackTitle = '', quiet = false } = {}) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) {
    if (!quiet) store.toast('Paste a SoundCloud, YouTube, or Spotify link first.');
    return;
  }
  const base = snapshotSingleForm();
  if (!quiet) store.toast('Fetching track details...');
  const meta = await fetchTrackMetadata(cleanUrl);
  if (meta.error) {
    if (!quiet) store.toast(meta.error);
    return;
  }

  const fetchedHidden = Array.isArray(meta.hiddenTags) ? meta.hiddenTags : [];
  const existingMatchesPrevAuto =
    Array.isArray(base.hiddenTags) &&
    base.hiddenTags.length > 0 &&
    Array.isArray(base._autoHiddenTags) &&
    base._autoHiddenTags.length > 0 &&
    JSON.stringify(base.hiddenTags) === JSON.stringify(base._autoHiddenTags);
  const preserveManualHidden =
    base._hiddenTagsTouched ||
    (Array.isArray(base.hiddenTags) && base.hiddenTags.length > 0 && !existingMatchesPrevAuto);

  const fetchedEra = normalizeEraValue(meta.era || '');
  const existingEraMatchesPrevAuto = Boolean(base.era && base._autoEra && base.era === base._autoEra);
  const preserveManualEra =
    base._eraTouched ||
    Boolean(base.era && !existingEraMatchesPrevAuto);

  singleDraft = {
    ...base,
    fetchInputUrl: cleanUrl,
    source: meta.source || base.source || 'Spotify',
    url: meta.url || cleanUrl,
    title: meta.title || base.title || fallbackTitle || '',
    artist: meta.artist ?? base.artist,
    duration: meta.duration ?? base.duration,
    genre: meta.genre || base.genre,
    era: preserveManualEra ? base.era : fetchedEra || '',
    _autoEra: fetchedEra || base._autoEra || '',
    _eraTouched: preserveManualEra,
    hiddenTags: preserveManualHidden ? base.hiddenTags : fetchedHidden,
    _autoHiddenTags: fetchedHidden.length ? fetchedHidden : base._autoHiddenTags || [],
    _hiddenTagsTouched: preserveManualHidden,
    spotifyUrl: meta.source === 'Spotify' ? meta.url || cleanUrl : base.spotifyUrl,
    soundcloudUrl: meta.source === 'SoundCloud' ? meta.url || cleanUrl : base.soundcloudUrl,
    youtubeUrl: meta.source === 'YouTube' ? meta.url || cleanUrl : base.youtubeUrl
  };

  const genreExists =
    meta.genre &&
    store.state.taxonomies.genres.some((g) => g.toLowerCase() === meta.genre.toLowerCase());
  if (meta.genre && !genreExists && store.isWedHubAdmin()) {
    store.addTaxonomyItem('genres', meta.genre);
  }

  if (!quiet) {
    store.toast(
      meta.title
        ? `Fetched "${meta.title}"${meta.duration ? ` (${meta.duration})` : ''}.`
        : `Detected ${meta.source} link — fill any remaining fields.`
    );
  }
  if (!editingTrackId && store.state.currentRoute === 'admin') {
    writeStoredAdminDrafts();
  }
  store.notify();
}

function bindSingleTrackFormEvents({ onPublished = null, persistDraft = false } = {}) {
  document.querySelectorAll('[data-cur-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextType = btn.dataset.curType === 'sfx' ? 'sfx' : 'music';
      const base = snapshotSingleForm();
      singleDraft = {
        ...base,
        contentType: nextType,
        sfxCategory: base.sfxCategory || SFX_CATEGORIES[0]
      };
      if (persistDraft && !editingTrackId) writeStoredAdminDrafts();
      store.notify();
    });
  });

  if (persistDraft && !editingTrackId) {
    const onSingleDraftChange = () => scheduleDraftAutosave();
    document.getElementById('fetch-link-input')?.addEventListener('input', onSingleDraftChange);
    document.getElementById('fetch-link-input')?.addEventListener('change', onSingleDraftChange);
    document.getElementById('curate-track-form')?.addEventListener('input', onSingleDraftChange);
    document.getElementById('curate-track-form')?.addEventListener('change', onSingleDraftChange);

    document.getElementById('clear-single-draft-btn')?.addEventListener('click', () => {
      singleDraft = null;
      const fetchEl = document.getElementById('fetch-link-input');
      if (fetchEl) fetchEl.value = '';
      if (store.state.nowPlayingTrackId === '__preview_single') {
        store.closeNowPlaying();
      }
      writeStoredAdminDrafts();
      store.notify();
    });
  }

  bindMultiChecklistEvents(document.getElementById('curate-track-form'), () => {
    if (persistDraft && !editingTrackId) {
      scheduleDraftAutosave();
    }
  });

  const getSinglePreviewCandidate = () => {
    const val = (id) => document.getElementById(id)?.value.trim() || '';
    return (
      val('cur-url') ||
      val('cur-spotify') ||
      val('cur-soundcloud') ||
      val('cur-youtube') ||
      val('fetch-link-input')
    );
  };

  const syncSinglePreviewVisibility = () => {
    const btn = document.getElementById('preview-single-btn');
    if (!btn) return;
    btn.style.display = getSinglePreviewCandidate() ? 'inline-flex' : 'none';
  };

  ['fetch-link-input', 'cur-url', 'cur-spotify', 'cur-soundcloud', 'cur-youtube'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', syncSinglePreviewVisibility);
    el.addEventListener('change', syncSinglePreviewVisibility);
  });

  document.getElementById('cur-hidden-tags')?.addEventListener('input', (e) => {
    e.currentTarget.dataset.touched = '1';
  });
  document.getElementById('cur-era')?.addEventListener('change', (e) => {
    e.currentTarget.dataset.touched = '1';
  });

  document.getElementById('preview-single-btn')?.addEventListener('click', () => {
    const snap = snapshotSingleForm();
    const previewTrack = buildDraftPreviewTrack(snap, '__preview_single');
    if (!previewTrack) {
      store.toast('Paste a SoundCloud, YouTube, or Spotify link first.');
      return;
    }
    store.togglePreviewTrack(previewTrack);
  });

  document.getElementById('fetch-link-btn')?.addEventListener('click', async () => {
    const url = document.getElementById('fetch-link-input')?.value.trim();
    await fetchAndApplySingleTrackMeta(url);
  });

  document.getElementById('curate-track-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('curate-submit-btn') || e.target.querySelector('button[type="submit"]');
    if (submitBtn?.disabled) return;
    const isSfxForm =
      document.querySelector('[data-cur-type].is-active')?.dataset?.curType === 'sfx' ||
      Boolean(document.getElementById('cur-sfx-category'));
    const existingTrack = editingTrackId ? store.state.tracks.find((t) => t.id === editingTrackId) : null;
    const baseData = existingTrack || singleDraft || {};
    const valOrFallback = (id, fallbackVal = '') => {
      const el = document.getElementById(id);
      return el ? el.value : fallbackVal;
    };
    const customFilters = collectCustomFiltersFromForm(baseData.customFilters);
    const eventVal = valOrFallback('cur-event', '').trim();
    const feelVal = valOrFallback('cur-feel', '').trim();

    const payload = isSfxForm
      ? {
          contentType: 'sfx',
          sfxCategory: valOrFallback('cur-sfx-category', baseData.sfxCategory || SFX_CATEGORIES[0]),
          title: valOrFallback('cur-title', ''),
          artist: valOrFallback('cur-artist', '').trim(),
          source: valOrFallback('cur-source', baseData.source || 'Spotify'),
          language: '',
          duration: valOrFallback('cur-duration', ''),
          url: valOrFallback('cur-url', ''),
          spotifyUrl: valOrFallback('cur-spotify', ''),
          soundcloudUrl: valOrFallback('cur-soundcloud', ''),
          youtubeUrl: valOrFallback('cur-youtube', ''),
          events: [],
          feels: [],
          genre: '',
          culture: '',
          pace: '',
          vocalType: '',
          era: '',
          videoTypes: [],
          notes: valOrFallback('cur-notes', ''),
          catalogStyle: 'both',
          customFilters,
          hiddenTags: valOrFallback('cur-hidden-tags', '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        }
      : {
          contentType: 'music',
          sfxCategory: '',
          title: valOrFallback('cur-title', ''),
          artist: valOrFallback('cur-artist', ''),
          source: valOrFallback('cur-source', baseData.source || 'Spotify'),
          language: valOrFallback('cur-lang', baseData.language || 'Hindi') || 'Hindi',
          duration: valOrFallback('cur-duration', ''),
          url: valOrFallback('cur-url', ''),
          spotifyUrl: valOrFallback('cur-spotify', ''),
          soundcloudUrl: valOrFallback('cur-soundcloud', ''),
          youtubeUrl: valOrFallback('cur-youtube', ''),
          events: eventVal ? [eventVal] : baseData.events?.length ? baseData.events : ['Pre-Wedding'],
          feels: feelVal ? [feelVal] : baseData.feels?.length ? baseData.feels : ['Romantic'],
          genre: valOrFallback('cur-genre', baseData.genre || 'Bollywood'),
          culture: '',
          pace: valOrFallback('cur-pace', baseData.pace || 'Mid-Tempo') || 'Mid-Tempo',
          vocalType: valOrFallback('cur-vocal', baseData.vocalType || 'Vocals') || 'Vocals',
          era: normalizeEraValue(valOrFallback('cur-era', baseData.era || '')),
          videoTypes: [],
          notes: valOrFallback('cur-notes', ''),
          catalogStyle: valOrFallback('cur-catalog-style', baseData.catalogStyle || 'both') || 'both',
          customFilters,
          hiddenTags: valOrFallback('cur-hidden-tags', '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        };

    const prevBtnText = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = editingTrackId ? 'Saving...' : 'Publishing...';
    }

    try {
      if (editingTrackId) {
        const targetId = editingTrackId;
        const draftSnapshot = snapshotSingleForm();
        const res = await store.updateTrack(targetId, payload);
        if (res?.error) {
          editingTrackId = targetId;
          singleDraft = draftSnapshot;
          return;
        }
        editingTrackId = null;
        singleDraft = readStoredAdminDrafts()?.singleDraft || null;
        store.notify();
        return;
      }

      const res = await store.curateNewTrack({
        ...payload,
        videoType: payload.videoTypes?.[0] || '',
        trending: true
      });
      if (res?.error) {
        singleDraft = { ...payload, fetchInputUrl: valOrFallback('fetch-link-input', payload.url) };
        store.toast(res.error);
        return;
      }
      singleDraft = null;
      const fetchInput = document.getElementById('fetch-link-input');
      if (fetchInput) fetchInput.value = '';
      if (persistDraft) {
        writeStoredAdminDrafts();
      }
      store.toast(`Published "${payload.title}" to catalogue.`);
      if (typeof onPublished === 'function') {
        onPublished(payload);
      } else {
        e.target.reset();
        store.notify();
      }
    } finally {
      if (submitBtn && submitBtn.isConnected) {
        submitBtn.disabled = false;
        submitBtn.textContent = prevBtnText;
      }
    }
  });
}

export function renderQuickAddPage({ url = '', title = '' } = {}) {
  const { taxonomies } = store.state;
  const cleanUrl = String(url || '').trim();
  if (!singleDraft && cleanUrl && quickAddBootUrl !== cleanUrl && !quickAddPublished) {
    singleDraft = {
      contentType: 'music',
      fetchInputUrl: cleanUrl,
      url: cleanUrl,
      title: String(title || '').trim()
    };
  }
  const draft = singleDraft || {
    contentType: 'music',
    fetchInputUrl: cleanUrl,
    url: cleanUrl,
    title: String(title || '').trim()
  };
  const isSfxSingle = draft.contentType === 'sfx';

  if (quickAddPublished) {
    return `
      <div class="quick-add-card" style="text-align:center;padding:30px 20px;">
        <div style="width:44px;height:44px;border-radius:50%;background:var(--success-bg);color:var(--success);display:inline-flex;align-items:center;justify-content:center;margin-bottom:12px;">
          ${icons.checkCircle}
        </div>
        <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;">Added to WedHub!</h2>
        <p style="margin:0 0 16px;font-size:13px;color:var(--ink-soft);">
          <strong>${escapeHtml(quickAddPublished.title)}</strong> has been published to the catalog. Closing popup...
        </p>
        <button type="button" class="btn-pill-dark btn-sm" id="quick-add-done-close-btn">Close</button>
      </div>
    `;
  }

  return `
    <div class="quick-add-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap;">
        <div>
          <h2 style="margin:0;font-size:16px;font-weight:700;">Quick Add Track</h2>
          ${quickAddFetching ? '<div style="font-size:11.5px;color:var(--ink-soft);margin-top:2px;">Fetching link metadata...</div>' : ''}
        </div>
        <button type="button" class="btn-pill-outline btn-sm" id="quick-add-cancel-btn">Close</button>
      </div>
      ${renderSingleTrackFormHtml({ draft, tax: taxonomies, editTrack: null, isSfxSingle, allowPreview: false })}
    </div>
  `;
}

export function bindQuickAddEvents({ url = '', title = '' } = {}) {
  const closePopup = () => {
    try {
      sessionStorage.removeItem('wedhub_pending_quick_add');
    } catch {
      // Ignore
    }
    try {
      window.close();
    } catch {
      // Fallback if browser blocks self-close
    }
  };

  document.getElementById('quick-add-cancel-btn')?.addEventListener('click', closePopup);
  document.getElementById('quick-add-done-close-btn')?.addEventListener('click', closePopup);

  if (quickAddPublished) return;

  bindSingleTrackFormEvents({
    onPublished: (payload) => {
      quickAddPublished = { title: payload.title, contentType: payload.contentType };
      try {
        sessionStorage.removeItem('wedhub_pending_quick_add');
      } catch {
        // Ignore
      }
      store.notify();
      setTimeout(() => {
        try {
          window.close();
        } catch {
          // Ignore
        }
      }, 900);
    }
  });

  const cleanUrl = String(url || '').trim();
  if (cleanUrl && quickAddBootUrl !== cleanUrl && !quickAddFetching) {
    quickAddBootUrl = cleanUrl;
    quickAddFetching = true;
    store.notify();
    fetchAndApplySingleTrackMeta(cleanUrl, { fallbackTitle: title, quiet: true })
      .catch(() => {})
      .finally(() => {
        quickAddFetching = false;
        store.notify();
      });
  }
}

export function bindAdminEvents() {
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      flushCuratorDraftsNow();
      store.setAdminTab(btn.dataset.adminTab);
    });
  });

  document.querySelectorAll('[data-imp-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      flushCuratorDraftsNow();
      importMode = btn.dataset.impMode;
      writeStoredAdminDrafts();
      if (String(store.state.nowPlayingTrackId || '').startsWith('__preview_')) {
        store.closeNowPlaying();
      }
      store.notify();
    });
  });

  bindSingleTrackFormEvents({ persistDraft: true });

  const batchListRoot = document.querySelector('.album-batch-list') || document.querySelector('.csv-custom-filters-grid')?.closest('.card-surface');
  bindMultiChecklistEvents(batchListRoot, (dd) => {
    const albumRow = dd.closest('.album-batch-row');
    if (albumRow) {
      const rIdx = Number(albumRow.dataset.batchIdx);
      if (batchItems[rIdx]?.publishError) {
        batchItems[rIdx].publishError = '';
        albumRow.querySelector('.album-card-error')?.remove();
      }
      scheduleDraftAutosave();
      return;
    }
    if (dd.closest('.batch-row')) {
      syncBatchRowsFromDom();
    }
  });

  document.getElementById('batch-input')?.addEventListener('input', (e) => {
    batchInputText = e.target.value;
    scheduleDraftAutosave();
  });

  const refreshBatchHeaderSelectionCounts = () => {
    const selectedCount = batchItems.filter((it) => it.selected !== false).length;
    const pubBtn = document.getElementById('publish-batch-btn');
    if (pubBtn) pubBtn.textContent = `Publish Selected (${selectedCount})`;
    const toggleAllBtn = document.getElementById('toggle-select-all-batch-btn');
    if (toggleAllBtn) {
      toggleAllBtn.textContent = selectedCount === batchItems.length ? 'Deselect All' : 'Select All';
    }
  };

  document.getElementById('toggle-select-all-batch-btn')?.addEventListener('click', () => {
    if (!batchItems.length) return;
    syncBatchRowsFromDom();
    const selectedCount = batchItems.filter((it) => it.selected !== false).length;
    const nextChecked = selectedCount !== batchItems.length;
    batchItems = batchItems.map((it) => ({ ...it, selected: nextChecked }));
    document.querySelectorAll('.album-batch-row .batch-check').forEach((chk) => {
      chk.checked = nextChecked;
    });
    refreshBatchHeaderSelectionCounts();
    writeStoredAdminDrafts();
  });

  document.querySelectorAll('.album-batch-row').forEach((row) => {
    const idx = Number(row.dataset.batchIdx);
    const onRowEdit = (e) => {
      if (batchItems[idx]?.publishError) {
        batchItems[idx].publishError = '';
        row.querySelector('.album-card-error')?.remove();
      }
      if (e.target?.classList?.contains('batch-check') && batchItems[idx]) {
        batchItems[idx].selected = Boolean(e.target.checked);
        refreshBatchHeaderSelectionCounts();
        writeStoredAdminDrafts();
        return;
      }
      scheduleDraftAutosave();
    };
    row.addEventListener('input', onRowEdit);
    row.addEventListener('change', onRowEdit);
  });

  document.querySelectorAll('[data-action="preview-batch-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBatchRowsFromDom();
      const idx = Number(btn.dataset.idx);
      const item = batchItems[idx];
      if (!item) return;
      const previewTrack = buildDraftPreviewTrack(
        {
          ...item,
          contentType: batchContentType === 'sfx' ? 'sfx' : 'music'
        },
        `__preview_batch_${item._draftUid || idx}`
      );
      if (!previewTrack) {
        store.toast('Paste a SoundCloud, YouTube, or Spotify URL on this card to preview.');
        return;
      }
      store.togglePreviewTrack(previewTrack);
    });
  });

  document.querySelectorAll('[data-action="publish-single-batch-track"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (publishingBatchUid || btn.disabled) return;
      syncBatchRowsFromDom();
      const idx = Number(btn.dataset.idx);
      const item = batchItems[idx];
      if (!item) return;

      if (!item.title || !item.url) {
        batchItems[idx] = {
          ...item,
          publishError: 'Title and Primary URL are required to publish.'
        };
        writeStoredAdminDrafts();
        store.toast('Fill Title and Primary URL before publishing.');
        store.notify();
        return;
      }

      const isSfxBatch = batchContentType === 'sfx';
      const uid = item._draftUid || makeDraftUid();
      publishingBatchUid = uid;
      btn.disabled = true;
      btn.textContent = 'Publishing...';

      let res = null;
      try {
        res = await store.curateNewTrack(buildBatchTrackPayload(item, isSfxBatch));
      } finally {
        publishingBatchUid = '';
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = 'Publish';
        }
      }

      if (res?.error) {
        batchItems[idx] = { ...batchItems[idx], publishError: res.error };
        writeStoredAdminDrafts();
        store.toast(res.error);
        store.notify();
        return;
      }

      if (store.state.nowPlayingTrackId === `__preview_batch_${uid}`) {
        store.closeNowPlaying();
      }
      const publishedTitle = item.title;
      batchItems.splice(idx, 1);
      if (batchItems.length === 0) {
        batchTitle = '';
        batchInputText = '';
        batchContentType = 'music';
      }
      writeStoredAdminDrafts();
      store.toast(`Published: ${publishedTitle}`);
      store.notify();
    });
  });

  document.querySelectorAll('[data-batch-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBatchRowsFromDom();
      const nextType = btn.dataset.batchType === 'sfx' ? 'sfx' : 'music';
      if (importMode === 'csv') {
        csvContentType = nextType;
      } else {
        batchContentType = nextType;
        writeStoredAdminDrafts();
      }
      store.notify();
    });
  });

  document.querySelectorAll('.album-batch-row .b-genre, .album-batch-row .b-era').forEach((el) => {
    el.addEventListener('change', () => {
      el.dataset.touched = '1';
    });
  });

  document.querySelectorAll('.album-batch-row .b-hidden-tags').forEach((el) => {
    el.addEventListener('input', () => {
      el.dataset.touched = '1';
    });
  });

  document.getElementById('download-sample-csv')?.addEventListener('click', () => {
    const blob = new Blob([SAMPLE_CSV_TEMPLATE], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'wedhub-tracks-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('csv-upload-input')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = parseCsvTracks(String(reader.result || ''));
      const instrumentSec = store
        .getFilterSections(csvContentType === 'sfx' ? 'sfx' : 'music', { visibleOnly: true })
        .find(isMultiSelectCustomFilterSection);
      csvTitle = file.name;
      csvItems = parsed.map((row) => {
        if (!instrumentSec || !Array.isArray(row.csvInstruments) || !row.csvInstruments.length) {
          return row;
        }
        return {
          ...row,
          customFilters: {
            ...(row.customFilters || {}),
            [instrumentSec.key]: row.csvInstruments
          }
        };
      });
      store.toast(
        parsed.length > 0
          ? `Loaded ${parsed.length} track(s) from CSV.`
          : 'No valid track rows found in CSV.'
      );
      store.notify();
    };
    reader.readAsText(file);
  });

  document.getElementById('fetch-batch-btn')?.addEventListener('click', async () => {
    const raw = document.getElementById('batch-input')?.value.trim() || '';
    batchInputText = raw;
    if (!raw) {
      store.toast('Paste an album URL or song links first.');
      return;
    }
    store.toast('Fetching tracks...');
    const res = await fetchBatchFromInput(raw);
    batchTitle = res.collectionTitle;
    batchItems = ensureBatchUids(res.items);
    if (batchItems.length === 0) {
      store.toast(res.error || 'Could not extract tracks from that URL automatically. Try pasting individual links (one per line) or uploading a CSV.');
    } else {
      store.toast(`Loaded ${batchItems.length} track(s) for review.`);
    }
    writeStoredAdminDrafts();
    store.notify();
  });

  document.getElementById('clear-batch-btn')?.addEventListener('click', () => {
    if (importMode === 'csv') {
      csvItems = [];
      csvTitle = '';
      csvContentType = 'music';
      store.notify();
      return;
    }
    batchItems = [];
    batchTitle = '';
    batchInputText = '';
    batchContentType = 'music';
    if (String(store.state.nowPlayingTrackId || '').startsWith('__preview_batch_')) {
      store.closeNowPlaying();
    }
    writeStoredAdminDrafts();
    store.notify();
  });

  document.getElementById('fetch-all-batch-btn')?.addEventListener('click', async () => {
    syncBatchRowsFromDom();
    const targetList = importMode === 'csv' ? csvItems : batchItems;
    const fetchable = targetList.filter((item) => item.url);
    if (fetchable.length === 0) {
      store.toast('Add at least one track URL in the table first.');
      return;
    }
    store.toast(`Fetching metadata for ${fetchable.length} track(s)...`);
    let fetched = 0;
    const newGenres = [];
    const prefetchedYt = await fetchYouTubeBatchMetadata(fetchable.map((item) => item.url));

    for (let i = 0; i < targetList.length; i++) {
      const item = targetList[i];
      if (!item.url) continue;
      const meta = await fetchTrackMetadata(item.url, prefetchedYt);
      if (meta.title || meta.artist || meta.duration || meta.genre || meta.era || meta.hiddenTags?.length) fetched++;
      if (meta.genre) newGenres.push(meta.genre);

      const fetchedHidden = Array.isArray(meta.hiddenTags) ? meta.hiddenTags : [];
      const existingMatchesPrevAuto =
        Array.isArray(item.hiddenTags) &&
        item.hiddenTags.length > 0 &&
        Array.isArray(item._autoHiddenTags) &&
        item._autoHiddenTags.length > 0 &&
        JSON.stringify(item.hiddenTags) === JSON.stringify(item._autoHiddenTags);
      const preserveManualHidden =
        item._hiddenTagsTouched ||
        (Array.isArray(item.hiddenTags) && item.hiddenTags.length > 0 && !existingMatchesPrevAuto);

      const fetchedEra = normalizeEraValue(meta.era || '');
      const existingEraMatchesPrevAuto = Boolean(item.era && item._autoEra && item.era === item._autoEra);
      const preserveManualEra =
        item._eraTouched || Boolean(item.era && !existingEraMatchesPrevAuto);

      targetList[i] = {
        ...item,
        publishError: '',
        title: meta.title || item.title,
        artist: meta.artist || item.artist,
        duration: meta.duration ?? item.duration ?? '',
        source: meta.source || item.source || 'Spotify',
        url: meta.url || item.url,
        genre: item._genreTouched ? item.genre : meta.genre || item.genre,
        era: preserveManualEra ? item.era : fetchedEra || '',
        _autoEra: fetchedEra || item._autoEra || '',
        _eraTouched: preserveManualEra,
        hiddenTags: preserveManualHidden ? item.hiddenTags : fetchedHidden,
        _autoHiddenTags: fetchedHidden.length ? fetchedHidden : item._autoHiddenTags || [],
        _hiddenTagsTouched: preserveManualHidden,
        spotifyUrl: item.spotifyUrl || (meta.source === 'Spotify' ? meta.url || item.url : ''),
        soundcloudUrl: item.soundcloudUrl || (meta.source === 'SoundCloud' ? meta.url || item.url : ''),
        youtubeUrl: item.youtubeUrl || (meta.source === 'YouTube' ? meta.url || item.url : '')
      };
    }

    if (store.isWedHubAdmin()) {
      for (const g of new Set(newGenres)) {
        if (!store.state.taxonomies.genres.some((existing) => existing.toLowerCase() === g.toLowerCase())) {
          store.addTaxonomyItem('genres', g);
        }
      }
    }

    if (importMode !== 'csv') writeStoredAdminDrafts();
    store.toast(`Fetched metadata for ${fetched} of ${fetchable.length} track(s).`);
    store.notify();
  });

  document.getElementById('publish-batch-btn')?.addEventListener('click', async () => {
    const batchBtn = document.getElementById('publish-batch-btn');
    if (batchBtn?.disabled) return;
    syncBatchRowsFromDom();

    const isCsv = importMode === 'csv';
    const currentList = isCsv ? csvItems : batchItems;
    const isSfxBatch = (isCsv ? csvContentType : batchContentType) === 'sfx';
    const selectedCount = currentList.filter((it) => it.selected !== false).length;

    if (selectedCount === 0) {
      store.toast('Select at least one track to publish.');
      return;
    }

    let added = 0;
    let failed = 0;
    let lastError = '';
    const remaining = [];
    if (batchBtn) batchBtn.disabled = true;

    try {
      for (const item of currentList) {
        if (item.selected === false) {
          remaining.push({ ...item, publishError: '' });
          continue;
        }
        if (!item.title || !item.url) {
          failed++;
          lastError = 'Title and Primary URL are required to publish.';
          remaining.push({ ...item, publishError: lastError });
          continue;
        }

        const res = await store.curateNewTrack(buildBatchTrackPayload(item, isSfxBatch));
        if (res?.error) {
          failed++;
          lastError = res.error;
          remaining.push({ ...item, publishError: res.error });
        } else {
          added++;
          if (!isCsv && store.state.nowPlayingTrackId === `__preview_batch_${item._draftUid}`) {
            store.closeNowPlaying();
          }
        }
      }
    } finally {
      if (batchBtn && batchBtn.isConnected) batchBtn.disabled = false;
    }

    if (isCsv) {
      if (added > 0 && failed === 0 && remaining.length === 0) {
        store.toast(`Published ${added} ${isSfxBatch ? 'SFX' : 'track(s)'} to catalogue.`);
        csvItems = [];
        csvTitle = '';
        csvContentType = 'music';
      } else {
        csvItems = remaining;
        if (added > 0) {
          store.toast(`Published ${added} track(s). ${remaining.length} remaining.`);
        } else {
          store.toast(lastError || 'Could not publish selected tracks.');
        }
      }
      store.notify();
      return;
    }

    batchItems = remaining;
    if (batchItems.length === 0) {
      batchTitle = '';
      batchInputText = '';
      batchContentType = 'music';
      store.toast(`Published ${added} ${isSfxBatch ? 'SFX' : 'track(s)'} to catalogue.`);
    } else {
      if (added > 0 && failed === 0) {
        store.toast(`Published ${added} ${isSfxBatch ? 'SFX' : 'track(s)'}. ${batchItems.length} draft(s) remaining.`);
      } else if (added > 0 && failed > 0) {
        store.toast(`Published ${added} track(s). ${failed} failed — see card details.`);
      } else {
        store.toast(lastError || `Could not publish selected track(s).`);
      }
    }
    writeStoredAdminDrafts();
    store.notify();
  });

  bindAdminTrackRowButtons();

  document.getElementById('admin-track-search')?.addEventListener('input', (e) => {
    adminTrackQuery = e.target.value;
    refreshAdminTracksInPlace();
    const clearBtn = document.getElementById('clear-admin-track-search');
    if (!adminTrackQuery && clearBtn) clearBtn.remove();
    else if (adminTrackQuery && !clearBtn) {
      const wrap = e.target.closest('.search-pill-wrap');
      if (wrap) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'search-clear-btn';
        btn.id = 'clear-admin-track-search';
        btn.textContent = '✕';
        btn.addEventListener('click', () => {
          adminTrackQuery = '';
          const inp = document.getElementById('admin-track-search');
          if (inp) {
            inp.value = '';
            inp.focus();
          }
          btn.remove();
          refreshAdminTracksInPlace();
        });
        wrap.appendChild(btn);
      }
    }
  });

  document.getElementById('clear-admin-track-search')?.addEventListener('click', (e) => {
    adminTrackQuery = '';
    const inp = document.getElementById('admin-track-search');
    if (inp) {
      inp.value = '';
      inp.focus();
    }
    e.currentTarget.remove();
    refreshAdminTracksInPlace();
  });

  document.getElementById('cancel-edit-track')?.addEventListener('click', () => {
    editingTrackId = null;
    singleDraft = readStoredAdminDrafts()?.singleDraft || null;
    store.notify();
  });

  document.querySelectorAll('.manage-prebuilt-tracks-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      openPrebuiltPlaylistModal(btn.dataset.prebuiltId);
    });
  });

  document.querySelectorAll('.edit-prebuilt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingPrebuiltId = btn.dataset.prebuiltId;
      prebuiltDraftThumb = '';
      store.notify();
    });
  });

  document.querySelectorAll('.delete-prebuilt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (editingPrebuiltId === btn.dataset.prebuiltId) editingPrebuiltId = null;
      store.deletePrebuiltPlaylist(btn.dataset.prebuiltId);
    });
  });

  document.getElementById('cancel-edit-prebuilt')?.addEventListener('click', () => {
    editingPrebuiltId = null;
    prebuiltDraftThumb = '';
    store.notify();
  });

  document.getElementById('pre-thumb-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await optimizeImageForUpload(file, {
        maxDim: 1000,
        quality: 0.84,
        maxBytes: 500 * 1024
      });
      prebuiltDraftThumb = compressed;
      const input = document.getElementById('pre-thumb-url');
      if (input) input.value = compressed;
      store.toast('Cover thumbnail compressed & ready — click Save.');
    } catch {
      store.toast('Could not load thumbnail image.');
    }
  });

  document.getElementById('curate-prebuilt-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const editId = document.getElementById('pre-edit-id')?.value.trim() || editingPrebuiltId;
    const title = document.getElementById('pre-title').value;
    const tag = document.getElementById('pre-tag').value;
    const catalogStyle = document.getElementById('pre-catalog-style')?.value || 'both';
    const thumbnail = document.getElementById('pre-thumb-url').value.trim();

    if (editId) {
      const updated = store.updatePrebuiltPlaylist(editId, { title, tag, catalogStyle, thumbnail });
      editingPrebuiltId = null;
      prebuiltDraftThumb = '';
      if (updated) return;
    }

    store.curatePrebuiltPlaylist({ title, tag, catalogStyle, thumbnail, trackIds: [] });
    prebuiltDraftThumb = '';
    e.target.reset();
  });

  document.querySelectorAll('[data-ev-focus-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      eventFocusTab = btn.dataset.evFocusTab || 'all';
      store.notify();
    });
  });

  document.querySelectorAll('.edit-event-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingEventId = btn.dataset.eventId || null;
      eventDraftThumb = '';
      store.notify();
    });
  });

  document.getElementById('cancel-edit-event')?.addEventListener('click', () => {
    editingEventId = null;
    eventDraftThumb = '';
    store.notify();
  });

  document.getElementById('new-ev-thumb-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await optimizeImageForUpload(file, {
        maxDim: 1000,
        quality: 0.84,
        maxBytes: 500 * 1024
      });
      eventDraftThumb = compressed;
      const input = document.getElementById('new-ev-thumb');
      if (input) input.value = compressed;
      store.toast('Event thumbnail compressed & ready — click Save.');
    } catch {
      store.toast('Could not load event thumbnail.');
    }
  });

  document.getElementById('add-event-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('new-ev-name').value;
    const subtitle = document.getElementById('new-ev-sub').value;
    const catalogStyle = document.getElementById('new-ev-focus')?.value || 'both';
    const thumbnail = document.getElementById('new-ev-thumb').value.trim();

    if (editingEventId) {
      const res = await store.updateEventCard(editingEventId, {
        id: name,
        subtitle,
        thumbnail,
        catalogStyle
      });
      if (!res?.error) {
        editingEventId = null;
        eventDraftThumb = '';
      }
      return;
    }

    const res = await store.addEventCard({
      id: name,
      subtitle,
      thumbnail,
      catalogStyle
    });
    if (!res?.error) {
      eventDraftThumb = '';
      e.target.reset();
    }
  });

  document.querySelectorAll('.remove-event-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (editingEventId === btn.dataset.eventId) {
        editingEventId = null;
        eventDraftThumb = '';
      }
      store.removeEventCard(btn.dataset.eventId);
    });
  });

  let draggedEventId = '';
  document.querySelectorAll('.dnd-event-row').forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      draggedEventId = row.dataset.dndEventId || '';
      row.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', draggedEventId);
      }
    });
    row.addEventListener('dragover', (e) => {
      if (!draggedEventId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      row.classList.add('is-drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('is-drag-over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('is-drag-over');
      const srcId = draggedEventId || e.dataTransfer?.getData('text/plain') || '';
      const targetId = row.dataset.dndEventId || '';
      draggedEventId = '';
      if (srcId && targetId && srcId !== targetId) {
        store.reorderEventCardById(srcId, targetId);
      }
    });
    row.addEventListener('dragend', () => {
      draggedEventId = '';
      document.querySelectorAll('.dnd-event-row').forEach((r) => r.classList.remove('is-dragging', 'is-drag-over'));
    });
  });

  document.querySelectorAll('[data-filter-mgr-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      filterManagerTab = btn.dataset.filterMgrType === 'sfx' ? 'sfx' : 'music';
      editingSectionKey = '';
      editingOptionKey = '';
      store.notify();
    });
  });

  document.getElementById('add-custom-filter-section-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const label = document.getElementById('new-filter-sec-label')?.value || '';
    const opts = document.getElementById('new-filter-sec-options')?.value || '';
    const res = store.addCustomFilterSection(filterManagerTab, label, opts);
    if (res?.ok) e.target.reset();
  });

  document.querySelectorAll('.start-rename-sec-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingSectionKey = `${btn.dataset.secType}:${btn.dataset.secKey}`;
      store.notify();
    });
  });

  document.querySelectorAll('.cancel-rename-sec-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingSectionKey = '';
      store.notify();
    });
  });

  document.querySelectorAll('.rename-section-form').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const label = form.querySelector('input[name="label"]')?.value || '';
      const res = store.renameFilterSection(form.dataset.secType, form.dataset.secKey, label);
      if (res?.ok) {
        editingSectionKey = '';
        store.notify();
      }
    });
  });

  document.querySelectorAll('.toggle-sec-vis-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.toggleFilterSectionVisibility(btn.dataset.secType, btn.dataset.secKey);
    });
  });

  document.querySelectorAll('.delete-sec-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.deleteCustomFilterSection(btn.dataset.secType, btn.dataset.secKey);
    });
  });

  document.querySelectorAll('.start-edit-opt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingOptionKey = `${btn.dataset.secType}:${btn.dataset.secKey}::${btn.dataset.optVal}`;
      store.notify();
    });
  });

  document.querySelectorAll('.cancel-edit-opt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingOptionKey = '';
      store.notify();
    });
  });

  document.querySelectorAll('.edit-opt-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nextVal = form.querySelector('input[name="newVal"]')?.value || '';
      const res = await store.editFilterOption(
        form.dataset.secType,
        form.dataset.secKey,
        form.dataset.oldVal,
        nextVal
      );
      if (res?.ok) {
        editingOptionKey = '';
        store.notify();
      }
    });
  });

  document.querySelectorAll('.add-tax-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = form.querySelector('input[name="val"]')?.value;
      if (val) {
        const res = await store.addFilterOption(form.dataset.secType || filterManagerTab, form.dataset.taxKey, val);
        if (res?.ok) e.target.reset();
      }
    });
  });

  document.querySelectorAll('.remove-tax-btn').forEach((btn) => {
    btn.addEventListener('click', () =>
      store.removeFilterOption(btn.dataset.secType || filterManagerTab, btn.dataset.taxKey, btn.dataset.taxVal)
    );
  });

  let draggedTax = null;
  document.querySelectorAll('.dnd-tax-row[draggable="true"]').forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      draggedTax = {
        secType: row.dataset.dndSecType || filterManagerTab,
        key: row.dataset.dndTaxKey || '',
        idx: Number(row.dataset.dndTaxIdx)
      };
      row.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `${draggedTax.secType}:${draggedTax.key}:${draggedTax.idx}`);
      }
    });
    row.addEventListener('dragover', (e) => {
      if (
        !draggedTax ||
        draggedTax.key !== row.dataset.dndTaxKey ||
        draggedTax.secType !== (row.dataset.dndSecType || filterManagerTab)
      ) {
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      row.classList.add('is-drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('is-drag-over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('is-drag-over');
      const targetType = row.dataset.dndSecType || filterManagerTab;
      const targetKey = row.dataset.dndTaxKey || '';
      const targetIdx = Number(row.dataset.dndTaxIdx);
      const src = draggedTax;
      draggedTax = null;
      if (src && src.secType === targetType && src.key === targetKey && src.idx !== targetIdx) {
        store.reorderFilterOption(targetType, targetKey, src.idx, targetIdx);
      }
    });
    row.addEventListener('dragend', () => {
      draggedTax = null;
      document.querySelectorAll('.dnd-tax-row').forEach((r) => r.classList.remove('is-dragging', 'is-drag-over'));
    });
  });

  document.getElementById('invite-curator-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await store.inviteCuratorMember({
      name: document.getElementById('cur-tm-name').value,
      email: document.getElementById('cur-tm-email').value,
      role: document.getElementById('cur-tm-role').value
    });
    if (res?.error) {
      store.toast(res.error);
      return;
    }
    e.target.reset();
  });

  document.querySelectorAll('.copy-cur-invite-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.copyMemberInviteLink(btn.dataset.email, btn.dataset.role || 'wedhub_team', true);
    });
  });

  document.querySelectorAll('.remove-curator-btn').forEach((btn) => {
    btn.addEventListener('click', () => store.removeCuratorMember(btn.dataset.id));
  });
}
