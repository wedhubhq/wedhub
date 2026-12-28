import { openPrebuiltPlaylistModal, openSignInModal } from '../components/modals.js';
import {
  bindAdminCustomersEvents,
  renderAdminCustomersPanel
} from '../components/adminCustomersPanel.js';
import { getAuthHeaders } from '../services/supabaseClient.js';
import { escapeHtml } from '../components/trackRow.js';
import { SFX_CATEGORIES } from '../data/seed.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { buildDiscoveryPlayerTrack, formatDiscoveryRunSummary } from '../utils/discoveryPlayer.js';
import {
  buildSongRequestHandoff,
  countSongRequestsByStatus,
  detectReferenceLinkLabel,
  filterSongRequestsByStatus,
  formatSongRequestDate,
  normalizeSongRequestStatus,
  safeExternalHttpUrl
} from '../utils/songRequest.js';
import { pickNextAfterBulkRemoval, pickNextBatchPreviewItem } from '../utils/curatorPreviewQueue.js';
import { optimizeImageForUpload } from '../utils/imageCompress.js';
import {
  buildSampleCsvTemplate,
  fetchBatchFromInput,
  fetchTrackMetadata,
  fetchYouTubeBatchMetadata,
  getYouTubeId,
  normalizeMediaUrl,
  parseCsvTracks
} from '../utils/metadataFetcher.js';
import {
  matchesTrackSearch,
  normalizeEraValue,
  normalizeEventLabel,
  normalizeLanguages,
  normalizeVocalTypeValue,
  parseReleaseYearInt,
  splitMultiValue,
  yearToEraBucket
} from '../utils/searchMatcher.js';

function getUniqueEventOptions(tax) {
  const seen = new Set();
  const out = [];
  (tax?.events || []).forEach((e) => {
    const clean = normalizeEventLabel(e?.id || '');
    const lower = clean.toLowerCase();
    if (clean && !seen.has(lower)) {
      seen.add(lower);
      out.push(clean);
    }
  });
  return out;
}

let editingTrackId = null;
let editingPrebuiltId = null;
let prebuiltDraftThumb = '';
let editingEventKey = null; // { id, catalogStyle }
let eventFormError = '';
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
let adminTrackFilterMode = 'all'; // all | needs_year_review
let songRequestsFilter = 'pending'; // pending | all | added | rejected
let activeSongRequestActionId = '';
let isRefreshingSongRequests = false;
let quickAddBootUrl = '';
let quickAddFetching = false;
let quickAddPublished = null;

const ADMIN_DRAFT_STORAGE_KEY = 'wedhub_curator_import_drafts_v1';
let draftSaveTimer = null;
let draftsHydrated = false;
let publishingBatchUid = '';
const refetchingBatchUids = new Set();
let singleInvalidKeys = new Set();
let singlePublishError = '';
let bulkFillOpen = false;
let adminTracksVisibleLimit = 100;
let isBatchEnrichRunning = false;
let batchEnrichProgress = null; // { mode, done, total }
let isSingleEnrichRunning = false;
let suppressSingleTouched = false;
let enrichTier = 'free'; // 'free' | 'paid'
let isDiscoveryRunning = false;
let isDismissingAllDiscovery = false;
let activeDiscoveryActionId = '';
let lastDiscoveryRunResult = null;

function formatEnrichToastText(enrichRes = {}, fallbackPrefix = 'Enriched') {
  const tierLabel = enrichRes?.tierUsed === 'paid' ? 'Paid' : 'Free';
  const costNum = Number(enrichRes?.estimatedCostInr || 0);
  const costLabel =
    enrichRes?.tierUsed === 'paid'
      ? `~₹${costNum.toFixed(2)}`
      : `₹${costNum.toFixed(2)}`;
  const prefix = enrichRes?.track?.sadWarning || enrichRes?.sadWarning
    ? `${fallbackPrefix} (Sad lyrics flagged) via ${tierLabel}`
    : `${fallbackPrefix} via ${tierLabel}`;
  return `${prefix} · ${costLabel}`;
}

function formatBatchEnrichToastText(stats = {}) {
  const tierLabel = stats?.tierUsed === 'paid' ? 'Paid' : 'Free';
  const costNum = Number(stats?.totalCostInr || 0);
  const costLabel = stats?.tierUsed === 'paid' ? `~₹${costNum.toFixed(2)}` : `₹${costNum.toFixed(2)}`;
  const failSuffix = stats?.failed ? ` (${stats.failed} failed)` : '';
  return `Enriched ${stats?.fetched || 0} of ${stats?.total || 0} track(s) via ${tierLabel} · ${costLabel}${failSuffix}.`;
}

function formatConfidenceBadgeHtml(draft = {}) {
  if (!draft || draft.contentType === 'sfx') return '';
  const rawConf = draft.confidence && draft.confidence !== 'sad_lyrics' ? draft.confidence : '';
  const moodVerdict =
    draft.moodVerdict ||
    (draft.sadWarning ? 'reject_sad_breakup' : draft.cautionWarning ? 'caution_mixed_tone' : '');
  const s = draft.signals || {};
  const t = draft.timings || {};
  const timingSummary = t.totalMs
    ? `${(Number(t.totalMs) / 1000).toFixed(1)}s (YT ${t.ytMs || 0}ms, SP ${t.spotifyMs || 0}ms, iT ${t.itunesMs || 0}ms, LRC ${t.lyricsMs || 0}ms, AI ${t.geminiMs || 0}ms)`
    : '';
  const metaParts = [
    s.hasAudioPreview ? '30s audio' : 'no audio preview',
    s.hasLyrics ? (s.lyricsInstrumental ? 'instrumental verified' : 'LRCLIB lyrics') : 'no lyrics',
    s.hasBpm && s.bpm ? `${s.bpm} BPM` : null,
    timingSummary || null
  ].filter(Boolean);
  const detailHint = metaParts.join(' · ');
  const parts = [];

  if (rawConf === 'verified') {
    parts.push(
      `<span class="enrich-confidence-badge is-verified" title="${escapeHtml(`Verified: ${detailHint || 'Spotify + Gemini signals'}`)}">Verified</span>`
    );
  } else if (rawConf === 'spot_check' || draft.confidence) {
    parts.push(
      `<span class="enrich-confidence-badge is-spot-check" title="${escapeHtml(`Spot-check recommended: ${detailHint || 'partial metadata signals'}`)}">Spot-check</span>`
    );
  }

  if (moodVerdict === 'reject_sad_breakup') {
    parts.push(
      `<span class="enrich-confidence-badge is-reject-sad" title="${escapeHtml(draft.sadReason || draft.moodWarningReason || 'Sad / breakup tone flagged')}">Sad / Rejected</span>`
    );
  } else if (moodVerdict === 'caution_mixed_tone' || draft.cautionWarning) {
    parts.push(
      `<span class="enrich-confidence-badge is-sad-lyrics" title="${escapeHtml(draft.moodWarningReason || draft.sadReason || 'Not pure happy wedding tone')}">Mixed Tone</span>`
    );
  }

  if (!parts.length) return '';
  return `<span id="curate-confidence-badge" class="enrich-badge-group">${parts.join('')}</span>`;
}

function getTouchedSet(obj) {
  return new Set(Array.isArray(obj?._touchedFields) ? obj._touchedFields : []);
}

function addTouchedField(obj, fieldKey) {
  if (!obj || !fieldKey) return;
  const set = getTouchedSet(obj);
  set.add(fieldKey);
  obj._touchedFields = Array.from(set);
}

function buildLiveAllowedOptions(tax = {}) {
  const sections = store.getFilterSections('music', { visibleOnly: true });
  const secMap = new Map(sections.map((s) => [s.key, s]));
  const getOpts = (key, fallback = []) => {
    const sec = secMap.get(key);
    return Array.isArray(sec?.options) && sec.options.length ? sec.options : fallback;
  };
  const instrumentSec = sections.find(isInstrumentSection);
  return {
    language: getOpts('language', tax.languages || []),
    events: getUniqueEventOptions(tax),
    feels: getOpts('feel', tax.feels || []),
    genres: getOpts('genre', tax.genres || []),
    paces: getOpts('pace', tax.paces || ['Slow', 'Mid', 'Fast']),
    eras: getOpts('era', tax.eras || []),
    vocalTypes: getOpts('vocalType', tax.vocalTypes || ['With Lyrics', 'Instrumental']),
    vocalGenders: getOpts('custom_vocal_gender', tax.vocalGenders || ['Male', 'Female', 'Duet']),
    instruments: instrumentSec?.options?.length ? instrumentSec.options : undefined
  };
}

async function requestTrackEnrichment(input = {}, tax = null) {
  const resolvedTax = tax || store.state.taxonomies || {};
  const rawPrimary = String(input.url || input.youtubeUrl || input.spotifyUrl || input.soundcloudUrl || '').trim();
  const cleanPrimary = normalizeMediaUrl(rawPrimary) || rawPrimary;
  const rawYt = String(input.youtubeUrl || '').trim();
  const cleanYt = normalizeMediaUrl(rawYt) || (getYouTubeId(cleanPrimary) ? cleanPrimary : rawYt);
  const rawSp = String(input.spotifyUrl || '').trim();
  const cleanSp = normalizeMediaUrl(rawSp) || rawSp;
  const payload = {
    url: cleanPrimary,
    youtubeUrl: cleanYt,
    spotifyUrl: cleanSp,
    title: String(input.title || '').trim(),
    artist: String(input.artist || '').trim(),
    duration: String(input.duration || '').trim(),
    era: String(input.era || '').trim(),
    tier: enrichTier === 'paid' ? 'paid' : 'free',
    allowedOptions: buildLiveAllowedOptions(resolvedTax)
  };
  const res = await fetch('/api/enrich-track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await getAuthHeaders()) },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    return {
      ok: false,
      error: data?.error || `Metadata enrichment failed (${res.status || 'network error'}).`
    };
  }
  return data;
}

function applyEnrichmentToDraft(
  baseDraft = {},
  enrichRes = {},
  { forceOverwrite = false, fallbackUrl = '', fallbackTitle = '', tax = null } = {}
) {
  const t = enrichRes?.track || {};
  const touched = forceOverwrite ? new Set() : getTouchedSet(baseDraft);
  const keepIfTouched = (key, existingVal, nextVal) => {
    if (!forceOverwrite && touched.has(key)) return existingVal;
    return nextVal;
  };

  const resolvedTax = tax || store.state.taxonomies || {};
  const instrumentSec = store
    .getFilterSections('music', { visibleOnly: true })
    .find(isInstrumentSection);
  const instrumentKey = instrumentSec?.key || 'custom_instrument';

  const nextYoutubeUrl = keepIfTouched('youtubeUrl', baseDraft.youtubeUrl || '', t.youtubeUrl || baseDraft.youtubeUrl || '');
  const nextSpotifyUrl = keepIfTouched('spotifyUrl', baseDraft.spotifyUrl || '', t.spotifyUrl || baseDraft.spotifyUrl || '');
  const nextSoundcloudUrl = baseDraft.soundcloudUrl || '';

  // YouTube is ALWAYS preferred as primary URL; never store a Spotify link as url/platform
  const stripSpotify = (u = '') => (/open\.spotify\.com/i.test(String(u || '')) ? '' : String(u || '').trim());
  const baseNonSpotifyUrl = stripSpotify(baseDraft.url || '');
  const fallbackNonSpotifyUrl = stripSpotify(fallbackUrl || '');
  const isSoundcloudPrimary = /soundcloud\.com/i.test(baseNonSpotifyUrl || fallbackNonSpotifyUrl);
  const candidatePrimaryUrl = isSoundcloudPrimary
    ? baseNonSpotifyUrl || fallbackNonSpotifyUrl
    : t.primaryUrl || nextYoutubeUrl || baseNonSpotifyUrl || fallbackNonSpotifyUrl || nextSoundcloudUrl || '';
  const nextUrl = /open\.spotify\.com/i.test(String(baseDraft.url || ''))
    ? candidatePrimaryUrl
    : keepIfTouched('url', baseNonSpotifyUrl, candidatePrimaryUrl);
  const inferredSource = /soundcloud\.com/i.test(nextUrl) ? 'SoundCloud' : 'YouTube';
  const nextSource =
    baseDraft.source && !/^spotify$/i.test(baseDraft.source)
      ? keepIfTouched('source', baseDraft.source, inferredSource)
      : inferredSource;

  const nextVocalType = keepIfTouched(
    'vocalType',
    baseDraft.vocalType || '',
    normalizeVocalTypeValue(t.vocalType || baseDraft.vocalType || '')
  );
  const isInstrumental = nextVocalType === 'Instrumental';

  const nextLanguage = keepIfTouched(
    'language',
    normalizeLanguages(baseDraft.language),
    isInstrumental
      ? ['Instrumental']
      : Array.isArray(t.language) && t.language.length
      ? normalizeLanguages(t.language)
      : normalizeLanguages(baseDraft.language)
  );

  const nextCustomFilters = { ...(baseDraft.customFilters || {}) };
  if (isInstrumental) {
    delete nextCustomFilters.custom_vocal_gender;
  } else if (forceOverwrite || !touched.has('custom_vocal_gender')) {
    if (t.vocals) nextCustomFilters.custom_vocal_gender = t.vocals;
  }
  if (forceOverwrite || !touched.has(instrumentKey)) {
    if (Array.isArray(t.instruments) && t.instruments.length) {
      nextCustomFilters[instrumentKey] = [...t.instruments];
    }
  }

  const nextGenres = keepIfTouched(
    'genre',
    splitMultiValue(baseDraft.genres?.length ? baseDraft.genres : baseDraft.genre),
    Array.isArray(t.genres) && t.genres.length ? t.genres : splitMultiValue(baseDraft.genres?.length ? baseDraft.genres : baseDraft.genre)
  );
  const nextFeels = keepIfTouched(
    'feel',
    splitMultiValue(baseDraft.feels?.length ? baseDraft.feels : baseDraft.feel),
    Array.isArray(t.feels) && t.feels.length ? t.feels : splitMultiValue(baseDraft.feels?.length ? baseDraft.feels : baseDraft.feel)
  );
  const nextEvents = keepIfTouched(
    'event',
    splitMultiValue(baseDraft.events?.length ? baseDraft.events : baseDraft.event),
    Array.isArray(t.events) && t.events.length ? t.events : splitMultiValue(baseDraft.events?.length ? baseDraft.events : baseDraft.event)
  );

  const fetchedEra = normalizeEraValue(t.era || '');
  const preserveManualEra =
    !forceOverwrite &&
    (touched.has('era') || baseDraft._eraTouched || Boolean(baseDraft.era && baseDraft.era !== baseDraft._autoEra));
  const nextEra = preserveManualEra ? baseDraft.era : fetchedEra || baseDraft.era || '';

  const fetchedReleaseYear = parseReleaseYearInt(enrichRes?.releaseYear ?? t.releaseYear);
  const preserveManualYear = !forceOverwrite && Boolean(baseDraft._yearTouched && parseReleaseYearInt(baseDraft.releaseYear));
  const nextReleaseYear = preserveManualYear ? parseReleaseYearInt(baseDraft.releaseYear) : (fetchedReleaseYear ?? parseReleaseYearInt(baseDraft.releaseYear));
  const nextReleaseYearSource = preserveManualYear
    ? 'manual'
    : (enrichRes?.releaseYearSource ?? t.releaseYearSource ?? baseDraft.releaseYearSource ?? null);
  const nextYearStatus = preserveManualYear
    ? 'verified'
    : (enrichRes?.yearStatus ?? t.yearStatus ?? baseDraft.yearStatus ?? (nextReleaseYear ? 'needs_review' : 'missing'));

  const fetchedHidden = Array.isArray(t.hiddenKeywords) ? t.hiddenKeywords : [];
  const preserveManualHidden =
    !forceOverwrite &&
    (touched.has('hiddenTags') ||
      baseDraft._hiddenTagsTouched ||
      (Array.isArray(baseDraft.hiddenTags) &&
        baseDraft.hiddenTags.length > 0 &&
        JSON.stringify(baseDraft.hiddenTags) !== JSON.stringify(baseDraft._autoHiddenTags || [])));
  const nextHidden = preserveManualHidden
    ? Array.isArray(baseDraft.hiddenTags)
      ? baseDraft.hiddenTags
      : []
    : fetchedHidden.length
    ? fetchedHidden
    : Array.isArray(baseDraft.hiddenTags)
    ? baseDraft.hiddenTags
    : [];

  const rawVerdict = String(enrichRes?.moodVerdict || t.moodVerdict || '').trim();
  const sadWarning = Boolean(
    rawVerdict === 'reject_sad_breakup' ||
      (!rawVerdict && (enrichRes?.sadWarning || t.sadWarning))
  );
  const cautionWarning = Boolean(
    !sadWarning &&
      (rawVerdict === 'caution_mixed_tone' || enrichRes?.cautionWarning || t.cautionWarning)
  );
  const moodVerdict = sadWarning
    ? 'reject_sad_breakup'
    : cautionWarning
    ? 'caution_mixed_tone'
    : rawVerdict || 'happy_wedding_safe';
  const sadReason = sadWarning
    ? String(
        enrichRes?.sadReason ||
          enrichRes?.moodWarningReason ||
          t.sadReason ||
          'Sad / Breakup lyrics or tone detected'
      ).trim()
    : cautionWarning
    ? String(
        enrichRes?.moodWarningReason ||
          enrichRes?.sadReason ||
          t.moodWarningReason ||
          t.sadReason ||
          'Not pure happy wedding tone — verify lyrics/theme before publishing'
      ).trim()
    : '';
  const confidence =
    enrichRes?.confidence && enrichRes.confidence !== 'sad_lyrics'
      ? enrichRes.confidence
      : enrichRes?.enrichedBy === 'gemini_3_layer' &&
        enrichRes?.hasAudioPreview &&
        (enrichRes?.signals?.hasLyrics || enrichRes?.signals?.hasBpm)
      ? 'verified'
      : enrichRes?.ok
      ? 'spot_check'
      : baseDraft.confidence || '';

  const fetchedYtId = getYouTubeId(nextYoutubeUrl || nextUrl || '');
  const nextThumb =
    baseDraft.thumbnail || (fetchedYtId ? `https://i.ytimg.com/vi/${fetchedYtId}/mqdefault.jpg` : '');

  return {
    ...baseDraft,
    title: keepIfTouched('title', baseDraft.title || '', t.title || baseDraft.title || fallbackTitle || ''),
    artist: keepIfTouched('artist', baseDraft.artist || '', t.artist || baseDraft.artist || ''),
    duration: keepIfTouched('duration', baseDraft.duration || '', t.duration || baseDraft.duration || ''),
    lengthBucket: t.lengthBucket || baseDraft.lengthBucket || '',
    source: nextSource,
    url: nextUrl,
    youtubeUrl: nextYoutubeUrl,
    spotifyUrl: nextSpotifyUrl,
    soundcloudUrl: nextSoundcloudUrl,
    thumbnail: nextThumb,
    previewUrl: enrichRes?.previewUrl || t.previewUrl || baseDraft.previewUrl || '',
    era: nextEra,
    _autoEra: fetchedEra || baseDraft._autoEra || '',
    _eraTouched: preserveManualEra,
    releaseYear: nextReleaseYear,
    releaseYearSource: nextReleaseYearSource,
    yearStatus: nextYearStatus,
    spotifyYear: parseReleaseYearInt(enrichRes?.spotifyYear ?? t.spotifyYear ?? baseDraft.spotifyYear),
    spotifyAlbumType: enrichRes?.spotifyAlbumType ?? t.spotifyAlbumType ?? baseDraft.spotifyAlbumType ?? null,
    musicbrainzYear: parseReleaseYearInt(enrichRes?.musicbrainzYear ?? t.musicbrainzYear ?? baseDraft.musicbrainzYear),
    itunesYear: parseReleaseYearInt(enrichRes?.itunesYear ?? t.itunesYear ?? baseDraft.itunesYear),
    _yearTouched: preserveManualYear,
    vocalType: nextVocalType,
    language: nextLanguage,
    pace: keepIfTouched('pace', baseDraft.pace || '', t.pace || baseDraft.pace || ''),
    genres: nextGenres,
    genre: nextGenres.join(', '),
    feels: nextFeels,
    feel: nextFeels[0] || '',
    events: nextEvents,
    event: nextEvents[0] || '',
    catalogStyle: keepIfTouched('catalogStyle', baseDraft.catalogStyle || '', t.catalogStyle || baseDraft.catalogStyle || ''),
    customFilters: nextCustomFilters,
    hiddenTags: nextHidden,
    _autoHiddenTags: fetchedHidden.length ? fetchedHidden : baseDraft._autoHiddenTags || [],
    _hiddenTagsTouched: preserveManualHidden,
    _touchedFields: forceOverwrite ? [] : Array.from(touched),
    moodVerdict,
    cautionWarning,
    moodWarningReason: sadReason,
    sadWarning,
    sadReason,
    confidence,
    signals: enrichRes?.signals || baseDraft.signals || null,
    timings: enrichRes?.timings || baseDraft.timings || null,
    spotifyStatus: enrichRes?.spotifyStatus || baseDraft.spotifyStatus || '',
    groundingUsed: Boolean(enrichRes?.groundingUsed),
    tierUsed: enrichRes?.tierUsed || baseDraft.tierUsed || '',
    estimatedCostInr:
      enrichRes?.estimatedCostInr !== undefined
        ? Number(enrichRes.estimatedCostInr || 0)
        : Number(baseDraft.estimatedCostInr || 0),
    selected: sadWarning || cautionWarning ? false : baseDraft.selected !== false,
    refetchError: '',
    publishError: '',
    invalidKeys: []
  };
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runConcurrentEnrichmentBatch(
  targetList,
  { mode = 'batch', tax = null, forceOverwrite = false } = {}
) {
  const candidates = [];
  targetList.forEach((item, idx) => {
    if (item && (item.url || item.youtubeUrl || item.spotifyUrl || item.title)) {
      candidates.push(idx);
    }
  });
  if (!candidates.length) return { fetched: 0, total: 0, failed: 0 };

  isBatchEnrichRunning = true;
  batchEnrichProgress = { mode, done: 0, total: candidates.length };
  store.notify();

  let cursor = 0;
  let fetched = 0;
  let failed = 0;
  let totalCostInr = 0;
  let usedPaid = enrichTier === 'paid';
  const CONCURRENCY = 2;
  const PACING_MS = 400;

  const worker = async () => {
    while (cursor < candidates.length) {
      if (importMode !== mode) break;
      const myIdx = candidates[cursor++];
      const item = targetList[myIdx];
      if (!item) {
        batchEnrichProgress = { mode, done: Math.min(candidates.length, (batchEnrichProgress?.done || 0) + 1), total: candidates.length };
        store.notify();
        continue;
      }

      try {
        const res = await requestTrackEnrichment(item, tax);
        if (res?.ok && res.track) {
          if (res.tierUsed === 'paid') usedPaid = true;
          else if (res.tierUsed === 'free' && !totalCostInr) usedPaid = false;
          totalCostInr += Number(res.estimatedCostInr || 0);
          targetList[myIdx] = applyEnrichmentToDraft(targetList[myIdx], res, {
            forceOverwrite,
            fallbackUrl: item.url || '',
            fallbackTitle: item.title || '',
            tax
          });
          fetched += 1;
        } else {
          failed += 1;
          targetList[myIdx] = {
            ...targetList[myIdx],
            refetchError: res?.error || 'Could not enrich this track.'
          };
        }
      } catch (err) {
        failed += 1;
        targetList[myIdx] = {
          ...targetList[myIdx],
          refetchError: err?.message || 'Could not enrich this track.'
        };
      }

      batchEnrichProgress = {
        mode,
        done: Math.min(candidates.length, (batchEnrichProgress?.done || 0) + 1),
        total: candidates.length
      };
      if (mode !== 'csv') writeStoredAdminDrafts();
      store.notify();

      if (cursor < candidates.length) {
        await waitMs(PACING_MS);
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, candidates.length) }, () => worker()));
    return {
      fetched,
      total: candidates.length,
      failed,
      totalCostInr: Math.round(totalCostInr * 100) / 100,
      tierUsed: usedPaid ? 'paid' : 'free'
    };
  } finally {
    isBatchEnrichRunning = false;
    batchEnrichProgress = null;
  }
}

function createEmptyBulkFillDraft() {
  return {
    source: '',
    language: [],
    catalogStyle: '',
    events: [],
    feels: [],
    genres: [],
    pace: '',
    era: '',
    releaseYear: '',
    vocalType: '',
    sfxCategory: '',
    customFilters: {},
    hiddenTags: '',
    replaceExisting: false
  };
}

let bulkFillDraft = createEmptyBulkFillDraft();

const MULTI_SELECT_BUILTIN_KEYS = new Set(['language', 'event', 'feel', 'genre']);

function isInstrumentSection(sec) {
  if (!sec || sec.isBuiltin) return false;
  return sec.key === 'custom_instrument' || /\binstrument\b/i.test(sec.label || '');
}

function isMultiSelectSection(sec) {
  if (!sec) return false;
  if (sec.isBuiltin) return MULTI_SELECT_BUILTIN_KEYS.has(sec.key);
  return isInstrumentSection(sec);
}

function makeDraftUid() {
  return `duid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function ensureBatchUids(items = []) {
  if (!Array.isArray(items)) return [];
  if (items.every((it) => it?._draftUid)) return items;
  return items.map((it) => ({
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
    (draft.source || '').trim() ||
    normalizeLanguages(draft.language).length > 0 ||
    (draft.pace || '').trim() ||
    (draft.vocalType || '').trim() ||
    (draft.era || '').trim() ||
    (draft.catalogStyle || '').trim() ||
    (draft.url || '').trim() ||
    (draft.spotifyUrl || '').trim() ||
    (draft.soundcloudUrl || '').trim() ||
    (draft.youtubeUrl || '').trim() ||
    (draft.notes || '').trim() ||
    (Array.isArray(draft.events) && draft.events.length > 0) ||
    (Array.isArray(draft.feels) && draft.feels.length > 0) ||
    (Array.isArray(draft.genres) && draft.genres.length > 0) ||
    Boolean((draft.genre || '').trim()) ||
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
      importMode: ['single', 'batch', 'csv', 'discovery'].includes(importMode) ? importMode : 'single',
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
  if (['single', 'batch', 'csv', 'discovery'].includes(saved.importMode)) {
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

function syncVocalsControlState(vocalTypeVal, vocalsSelectEl) {
  if (!vocalsSelectEl) return;
  const isInstrumental = normalizeVocalTypeValue(vocalTypeVal) === 'Instrumental';
  if (isInstrumental) {
    vocalsSelectEl.value = '';
    vocalsSelectEl.disabled = true;
    vocalsSelectEl.classList.remove('field-invalid');
  } else {
    vocalsSelectEl.disabled = false;
  }
}

function buildBatchTrackPayload(item, isSfxBatch) {
  const cleanEvents = splitMultiValue(item.events?.length ? item.events : item.event);
  const cleanFeels = splitMultiValue(item.feels?.length ? item.feels : item.feel);
  const cleanGenres = splitMultiValue(item.genres?.length ? item.genres : item.genre);
  const cleanVocalType = isSfxBatch ? '' : normalizeVocalTypeValue(item.vocalType || '');
  const cleanCustomFilters =
    item.customFilters && typeof item.customFilters === 'object' ? { ...item.customFilters } : {};
  if (isSfxBatch || cleanVocalType === 'Instrumental' || /^n\/?a$/i.test(String(cleanCustomFilters.custom_vocal_gender || ''))) {
    delete cleanCustomFilters.custom_vocal_gender;
  }
  return isSfxBatch
    ? {
        contentType: 'sfx',
        sfxCategory: item.sfxCategory || '',
        title: (item.title || '').trim(),
        artist: (item.artist || '').trim(),
        source: item.source || '',
        language: [],
        duration: (item.duration || '').trim() || '0:12',
        url: (item.url || '').trim(),
        spotifyUrl: item.spotifyUrl || '',
        soundcloudUrl: item.soundcloudUrl || '',
        youtubeUrl: item.youtubeUrl || '',
        events: [],
        feels: [],
        genres: [],
        genre: '',
        culture: '',
        pace: '',
        vocalType: '',
        era: '',
        releaseYear: null,
        releaseYearSource: null,
        yearStatus: null,
        spotifyYear: null,
        spotifyAlbumType: null,
        musicbrainzYear: null,
        itunesYear: null,
        videoTypes: [],
        notes: (item.notes || '').trim(),
        catalogStyle: 'both',
        customFilters: cleanCustomFilters,
        hiddenTags: Array.isArray(item.hiddenTags) ? item.hiddenTags : [],
        trending: true
      }
    : {
        contentType: 'music',
        sfxCategory: '',
        title: (item.title || '').trim(),
        artist: (item.artist || '').trim(),
        source: item.source || '',
        language: normalizeLanguages(item.language),
        duration: (item.duration || '').trim() || '3:30',
        url: (item.url || '').trim(),
        spotifyUrl: item.spotifyUrl || '',
        soundcloudUrl: item.soundcloudUrl || '',
        youtubeUrl: item.youtubeUrl || '',
        events: cleanEvents,
        feels: cleanFeels,
        genres: cleanGenres,
        genre: cleanGenres.join(', '),
        culture: '',
        pace: item.pace || '',
        vocalType: cleanVocalType,
        era: item.releaseYear ? yearToEraBucket(item.releaseYear) : normalizeEraValue(item.era || ''),
        releaseYear: parseReleaseYearInt(item.releaseYear),
        releaseYearSource: item._yearTouched && parseReleaseYearInt(item.releaseYear)
          ? 'manual'
          : (item.releaseYearSource || (parseReleaseYearInt(item.releaseYear) ? 'manual' : null)),
        yearStatus: item._yearTouched && parseReleaseYearInt(item.releaseYear)
          ? 'verified'
          : (item.yearStatus || (parseReleaseYearInt(item.releaseYear) ? 'needs_review' : 'missing')),
        spotifyYear: parseReleaseYearInt(item.spotifyYear),
        spotifyAlbumType: item.spotifyAlbumType || null,
        musicbrainzYear: parseReleaseYearInt(item.musicbrainzYear),
        itunesYear: parseReleaseYearInt(item.itunesYear),
        videoTypes: [],
        notes: (item.notes || '').trim(),
        catalogStyle: ['western', 'south_asian', 'both'].includes(item.catalogStyle) ? item.catalogStyle : '',
        customFilters: cleanCustomFilters,
        hiddenTags: Array.isArray(item.hiddenTags) ? item.hiddenTags : [],
        trending: true
      };
}

function validateTrackForPublish(payload, isSfx) {
  const missingKeys = [];
  const missingLabels = [];
  const addMissing = (key, label) => {
    if (!missingKeys.includes(key)) {
      missingKeys.push(key);
      missingLabels.push(label);
    }
  };

  if (!String(payload.title || '').trim()) {
    addMissing('title', isSfx ? 'SFX Title' : 'Track Name');
  }
  if (!isSfx && !String(payload.artist || '').trim()) {
    addMissing('artist', 'Artist');
  }
  if (!String(payload.url || '').trim()) {
    addMissing('url', 'Primary URL');
  }

  const activeSections = store.getFilterSections(isSfx ? 'sfx' : 'music', { visibleOnly: true });
  const secByKey = new Map(activeSections.map((s) => [s.key, s]));

  if (isSfx) {
    const srcSec = secByKey.get('source');
    if (srcSec && !String(payload.source || '').trim()) {
      addMissing('source', srcSec.label || 'Platform');
    }
    const catSec = secByKey.get('sfxCategory');
    if (catSec && !String(payload.sfxCategory || '').trim()) {
      addMissing('sfxCategory', catSec.label || 'SFX Category');
    }
  } else {
    const requiredMusicCheckers = [
      { key: 'source', fallbackLabel: 'Platform', ok: () => Boolean(String(payload.source || '').trim()) },
      {
        key: 'language',
        fallbackLabel: 'Language',
        ok: () =>
          normalizeVocalTypeValue(payload.vocalType || '') === 'Instrumental' ||
          normalizeLanguages(payload.language).length > 0
      },
      { key: 'event', fallbackLabel: 'Suggested Event', ok: () => splitMultiValue(payload.events).length > 0 },
      { key: 'feel', fallbackLabel: 'Feel / Mood', ok: () => splitMultiValue(payload.feels).length > 0 },
      { key: 'genre', fallbackLabel: 'Genre', ok: () => splitMultiValue(payload.genres?.length ? payload.genres : payload.genre).length > 0 },
      { key: 'pace', fallbackLabel: 'Pace / Tempo', ok: () => Boolean(String(payload.pace || '').trim()) },
      { key: 'vocalType', fallbackLabel: 'Lyrics / Instrumental', ok: () => Boolean(normalizeVocalTypeValue(payload.vocalType || '')) }
    ];
    requiredMusicCheckers.forEach(({ key, fallbackLabel, ok }) => {
      const sec = secByKey.get(key);
      if (!sec) return;
      const hasOpts = key === 'event' ? true : Array.isArray(sec.options) && sec.options.length > 0;
      if (hasOpts && !ok()) {
        addMissing(key, sec.label || fallbackLabel);
      }
    });

    const vocalsSec = activeSections.find((s) => s.key === 'custom_vocal_gender');
    if (vocalsSec && Array.isArray(vocalsSec.options) && vocalsSec.options.length > 0) {
      const normVocalType = normalizeVocalTypeValue(payload.vocalType || '');
      if (normVocalType === 'With Lyrics') {
        const rawVocals = payload.customFilters?.[vocalsSec.key];
        const vocalsVal = String(Array.isArray(rawVocals) ? rawVocals[0] || '' : rawVocals || '').trim();
        if (!vocalsVal || /^n\/?a$/i.test(vocalsVal)) {
          addMissing(vocalsSec.key, vocalsSec.label || 'Vocals');
        }
      }
    }

    if (!['western', 'south_asian', 'both'].includes(payload.catalogStyle)) {
      addMissing('catalogStyle', 'Type of Wedding');
    }
  }

  return {
    valid: missingKeys.length === 0,
    missingKeys,
    missingLabels,
    message: missingLabels.length ? `Missing required fields: ${missingLabels.join(', ')}.` : ''
  };
}

function formatYearStatusBadgeHtml(obj = {}) {
  const yr = parseReleaseYearInt(obj.releaseYear);
  const status = obj.yearStatus || (yr ? 'needs_review' : 'missing');
  const src = obj.releaseYearSource ? String(obj.releaseYearSource) : '';
  const srcLabel =
    src === 'spotify'
      ? 'Spotify'
      : src === 'musicbrainz'
      ? 'MusicBrainz'
      : src === 'itunes'
      ? 'iTunes'
      : src === 'youtube'
      ? 'YouTube'
      : src === 'gemini'
      ? 'Gemini'
      : src === 'manual'
      ? 'Manual'
      : '';
  if (status === 'verified' && yr) {
    return `<span class="enrich-confidence-badge is-verified" style="margin-left:6px;font-size:10px;padding:1px 6px;">Verified${srcLabel ? ` · ${escapeHtml(srcLabel)}` : ''}</span>`;
  }
  if (status === 'needs_review' && yr) {
    return `<span class="enrich-confidence-badge is-spot-check" style="margin-left:6px;font-size:10px;padding:1px 6px;">Needs review${srcLabel ? ` · ${escapeHtml(srcLabel)}` : ''}</span>`;
  }
  return '';
}

function isTrackNeedsYearReview(t) {
  if (!t || t.contentType === 'sfx') return false;
  return t.yearStatus === 'needs_review' || t.yearStatus === 'missing' || !parseReleaseYearInt(t.releaseYear);
}

function bindAdminTrackRowButtons() {
  document.querySelectorAll('[data-action="play-admin-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.togglePlayPauseTrack(btn.dataset.trackId);
    });
  });

  document.querySelectorAll('[data-action="accept-suggested-year"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const trackId = btn.dataset.trackId;
      const year = Number(btn.dataset.year);
      if (!trackId || !year) return;
      btn.disabled = true;
      await store.saveManualReleaseYear(trackId, year);
      refreshAdminTracksInPlace();
    });
  });

  document.querySelectorAll('[data-action="save-custom-year"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const trackId = btn.dataset.trackId;
      const wrap = btn.closest('.year-review-custom-wrap');
      const input = wrap?.querySelector('.year-review-custom-input');
      const rawVal = input?.value?.trim() || '';
      if (!trackId) return;
      btn.disabled = true;
      await store.saveManualReleaseYear(trackId, rawVal);
      refreshAdminTracksInPlace();
    });
  });

  document.querySelectorAll('.edit-track-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      flushCuratorDraftsNow();
      editingTrackId = btn.dataset.trackId;
      singleDraft = null;
      singleInvalidKeys = new Set();
      singlePublishError = '';
      importMode = 'single';
      store.notify();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.querySelectorAll('.remove-track-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (editingTrackId === btn.dataset.trackId) {
        editingTrackId = null;
        singleInvalidKeys = new Set();
        singlePublishError = '';
        singleDraft = readStoredAdminDrafts()?.singleDraft || null;
      }
      store.removeTrack(btn.dataset.trackId);
    });
  });

  document.getElementById('admin-load-more-tracks-btn')?.addEventListener('click', () => {
    adminTracksVisibleLimit += 100;
    refreshAdminTracksInPlace();
  });
}

export function refreshAdminTracksInPlace() {
  const allTracks = store.state.tracks;
  const tabBtn = document.querySelector('[data-admin-tab="tracks"]');
  if (tabBtn) {
    tabBtn.textContent = `Tracks (${allTracks.length})`;
  }
  const reviewCount = allTracks.filter(isTrackNeedsYearReview).length;
  const allPill = document.getElementById('admin-filter-all-btn');
  if (allPill) {
    allPill.textContent = `All Tracks (${allTracks.length})`;
    allPill.classList.toggle('is-active', adminTrackFilterMode === 'all');
  }
  const reviewPill = document.getElementById('admin-filter-year-review-btn');
  if (reviewPill) {
    reviewPill.textContent = `Needs Year Review (${reviewCount})`;
    reviewPill.classList.toggle('is-active', adminTrackFilterMode === 'needs_year_review');
  }
  const filteredCount = getFilteredAdminTracks(allTracks).length;
  const heading = document.getElementById('admin-tracks-heading');
  if (heading) {
    heading.textContent =
      adminTrackFilterMode === 'needs_year_review'
        ? `Needs Year Review (${filteredCount}${adminTrackQuery.trim() ? ` of ${reviewCount}` : ''})`
        : `Manage & Edit Catalogue Tracks (${filteredCount}${adminTrackQuery.trim() ? ` of ${allTracks.length}` : ''})`;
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
    language: isSfx ? [] : normalizeLanguages(raw.language),
    genre: isSfx ? '' : String(raw.genre || '').trim(),
    pace: isSfx ? '' : String(raw.pace || '').trim(),
    notes: String(raw.notes || '').trim(),
    url: primaryUrl,
    spotifyUrl,
    soundcloudUrl,
    youtubeUrl
  };
}

function buildBatchCardPreview(item, idx, isSfxBatch) {
  if (!item) return null;
  const uidKey = item._draftUid || `csv_${idx}`;
  return buildDraftPreviewTrack(
    {
      ...item,
      contentType: isSfxBatch ? 'sfx' : 'music'
    },
    `__preview_batch_${uidKey}`
  );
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

  document.querySelectorAll('.admin-track-row[data-track-id]').forEach((row) => {
    const isRow = row.dataset.trackId === nowPlayingTrackId;
    const isActivelyPlaying = isRow && !nowPlayingPaused;
    row.classList.toggle('is-playing', isRow);
    const playBtn = row.querySelector('[data-action="play-admin-track"]');
    if (playBtn) {
      playBtn.classList.toggle('is-playing', isActivelyPlaying);
      playBtn.innerHTML = `${isActivelyPlaying ? icons.pause : icons.play} <span>${isActivelyPlaying ? 'Pause' : 'Play'}</span>`;
      playBtn.title = isActivelyPlaying ? 'Pause' : 'Play in Now Playing';
      playBtn.setAttribute('aria-pressed', isActivelyPlaying ? 'true' : 'false');
    }
  });

  document.querySelectorAll('.discovery-card[data-preview-id]').forEach((card) => {
    const isCard = card.dataset.previewId === nowPlayingTrackId;
    const isActivelyPlaying = isCard && !nowPlayingPaused;
    card.classList.toggle('is-playing', isActivelyPlaying);
    const playBtn = card.querySelector('[data-action="play-discovery-track"]');
    if (playBtn && !playBtn.disabled) {
      playBtn.classList.toggle('is-playing', isActivelyPlaying);
      playBtn.innerHTML = `${isActivelyPlaying ? icons.pause : icons.play} <span>${isActivelyPlaying ? 'Pause' : 'Play'}</span>`;
      playBtn.title = isActivelyPlaying ? 'Pause' : 'Play in Now Playing';
      playBtn.setAttribute('aria-pressed', isActivelyPlaying ? 'true' : 'false');
    }
  });
}

export function renderAdminPage() {
  const {
    tracks,
    prebuiltPlaylists,
    taxonomies,
    curatorTeam,
    songRequests = [],
    adminTab,
    sessionExpiredError,
    curatorConsoleError,
    curatorConsoleLoading
  } = store.state;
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
  const pendingRequestsCount = countSongRequestsByStatus(songRequests).pending;

  const tabs = [
    { id: 'tracks', label: `Tracks (${tracks.length})` },
    { id: 'prebuilt', label: `Handcrafted (${prebuiltPlaylists.length})` },
    {
      id: 'requests',
      label: pendingRequestsCount > 0 ? `Song Requests (${pendingRequestsCount})` : 'Song Requests'
    }
  ];
  if (isAdmin) {
    tabs.push({ id: 'taxonomies', label: 'Filters & Tags' });
    tabs.push({ id: 'customers', label: 'Customers' });
  }
  tabs.push({ id: 'team', label: `Team (${curatorTeam.length})` });

  const activeTab = tabs.some((t) => t.id === adminTab) ? adminTab : 'tracks';
  const bannerMsg = sessionExpiredError || curatorConsoleError || '';

  return `
    <div>
      <div class="section-header" style="margin-bottom:16px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <h2 class="section-title" style="font-size:18px;">Curator Console</h2>
          ${curatorConsoleLoading ? '<span class="mini-tag" style="opacity:0.8;">Syncing...</span>' : ''}
        </div>
        <div class="segmented-tabs">
          ${tabs
            .map(
              (t) => `<button class="segmented-tab ${activeTab === t.id ? 'is-active' : ''}" data-admin-tab="${t.id}">${t.label}</button>`
            )
            .join('')}
        </div>
      </div>

      ${
        bannerMsg
          ? `<div class="admin-session-banner" role="alert" style="margin-bottom:14px;padding:10px 14px;border-radius:12px;border:1px solid rgba(220,38,38,0.35);background:rgba(220,38,38,0.08);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <span style="font-size:12.5px;font-weight:600;">${escapeHtml(bannerMsg)}</span>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <button type="button" class="btn-pill-outline btn-sm" id="admin-banner-retry-btn">Retry Sync</button>
                ${
                  sessionExpiredError
                    ? '<button type="button" class="btn-pill-dark btn-sm" id="admin-banner-signin-btn">Sign In Again</button>'
                    : ''
                }
              </div>
            </div>`
          : ''
      }

      ${
        activeTab === 'tracks'
          ? renderTracksTab(editTrack, tracks, taxonomies)
          : activeTab === 'prebuilt'
          ? renderPrebuiltTab(editPrebuilt, prebuiltPlaylists, isAdmin)
          : activeTab === 'requests'
          ? renderSongRequestsTab(songRequests)
          : activeTab === 'taxonomies' && isAdmin
          ? renderTaxonomiesTab(taxonomies)
          : activeTab === 'customers' && isAdmin
          ? renderAdminCustomersPanel()
          : renderTeamTab(curatorTeam, isAdmin)
      }
    </div>
  `;
}

function normalizeMultiArr(val) {
  return splitMultiValue(val);
}

function formatMultiChecklistSummary(selected = [], emptyLabel = 'Not selected') {
  if (!selected.length) return emptyLabel;
  if (selected.length <= 2) return selected.join(', ');
  return `${selected.slice(0, 2).join(', ')} +${selected.length - 2}`;
}

function syncMultiChecklistDropdownUi(dropdownEl) {
  if (!dropdownEl) return;
  const emptyLabel = dropdownEl.dataset.emptyLabel || 'Not selected';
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
    if (checkedVals.length > 0) trigger.classList.remove('field-invalid');
    trigger.title = checkedVals.join(', ') || emptyLabel;
  }
  if (triggerText) {
    triggerText.textContent = formatMultiChecklistSummary(checkedVals, emptyLabel);
  }
  if (countEl) {
    countEl.textContent = `${checkedVals.length} selected`;
  }
}

function renderChecklistDropdownHtml({
  label,
  options = [],
  selectedValues = [],
  emptyLabel = 'Not selected',
  domId = '',
  fieldKey = '',
  customKey = '',
  rowIdx = null,
  wrapperClass = '',
  invalid = false
}) {
  const selectedArr = normalizeMultiArr(selectedValues);
  const selectedLowerSet = new Set(selectedArr.map((v) => v.toLowerCase()));
  const mergedOpts = [...(Array.isArray(options) ? options : [])];
  selectedArr.forEach((v) => {
    if (!mergedOpts.some((o) => o.toLowerCase() === v.toLowerCase())) {
      mergedOpts.push(v);
    }
  });
  const rowAttr = rowIdx !== null && rowIdx !== undefined ? `data-idx="${rowIdx}"` : '';
  const idAttr = domId ? `id="${escapeHtml(domId)}"` : '';
  const fieldAttr = fieldKey ? `data-field-key="${escapeHtml(fieldKey)}"` : '';
  const customAttr = customKey ? `data-custom-filter-key="${escapeHtml(customKey)}"` : '';
  const chkAttrs = [
    fieldKey ? `data-field-key="${escapeHtml(fieldKey)}"` : '',
    customKey ? `data-custom-filter-key="${escapeHtml(customKey)}"` : ''
  ]
    .filter(Boolean)
    .join(' ');

  return `
    <div class="field-group">
      <label class="field-label">${escapeHtml(label)}</label>
      <div
        class="multi-checklist-dropdown ${wrapperClass}"
        ${idAttr}
        ${rowAttr}
        ${fieldAttr}
        ${customAttr}
        data-empty-label="${escapeHtml(emptyLabel)}"
      >
        <button
          type="button"
          class="multi-checklist-trigger ${selectedArr.length ? 'has-selection' : ''} ${invalid ? 'field-invalid' : ''}"
          aria-expanded="false"
          title="${escapeHtml(selectedArr.join(', ') || emptyLabel)}"
        >
          <span class="multi-checklist-trigger-text">${escapeHtml(formatMultiChecklistSummary(selectedArr, emptyLabel))}</span>
          <span class="multi-checklist-caret" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg></span>
        </button>
        <div class="multi-checklist-menu" role="group" aria-label="${escapeHtml(label)} options">
          <div class="multi-checklist-grid">
            ${
              mergedOpts.length
                ? mergedOpts
                    .map((val) => {
                      const checked = selectedLowerSet.has(val.toLowerCase());
                      return `
                        <label class="multi-checklist-item ${checked ? 'is-checked' : ''}">
                          <input type="checkbox" class="multi-checklist-checkbox" ${chkAttrs} value="${escapeHtml(val)}" ${checked ? 'checked' : ''} />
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

function renderCustomFilterControlHtml(sec, customFilters = {}, { rowIdx = null, csvInstruments = null, invalid = false, optionalEmptyLabel = 'Not selected', isInstrumental = false } = {}) {
  const opts = Array.isArray(sec.options) ? sec.options : [];
  const isMulti = isMultiSelectSection(sec);
  const rowAttr = rowIdx !== null && rowIdx !== undefined ? `data-idx="${rowIdx}"` : '';

  if (!isMulti) {
    const isVocalsSec = sec.key === 'custom_vocal_gender';
    const rawVal = customFilters?.[sec.key];
    const currentVal = isVocalsSec && isInstrumental
      ? ''
      : Array.isArray(rawVal)
      ? rawVal[0] || ''
      : rawVal || '';
    const selectOpts = isVocalsSec
      ? opts.filter((o) => !/^n\/?a$/i.test(String(o || '')))
      : opts;
    return `
      <div class="field-group">
        <label class="field-label">${escapeHtml(sec.label)}</label>
        <select class="field-select ${rowAttr ? 'b-custom-filter' : ''} ${invalid ? 'field-invalid' : ''}" ${rowAttr} data-custom-filter-key="${escapeHtml(sec.key)}" data-field-key="${escapeHtml(sec.key)}" ${isVocalsSec && isInstrumental ? 'disabled' : ''}>
          <option value="">${escapeHtml(optionalEmptyLabel)}</option>
          ${selectOpts.map((val) => `<option value="${escapeHtml(val)}" ${currentVal === val ? 'selected' : ''}>${escapeHtml(val)}</option>`).join('')}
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

  return renderChecklistDropdownHtml({
    label: sec.label,
    options: opts,
    selectedValues: rawSelected,
    emptyLabel: optionalEmptyLabel,
    fieldKey: sec.key,
    customKey: sec.key,
    rowIdx,
    wrapperClass: rowAttr ? 'b-custom-filter-multi' : '',
    invalid
  });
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

function renderSelectOptionsHtml(opts, isSel, emptyLabel = 'Not selected') {
  return (
    `<option value="">${escapeHtml(emptyLabel)}</option>` +
    (opts || [])
      .map((val) => `<option value="${escapeHtml(val)}" ${isSel(val) ? 'selected' : ''}>${escapeHtml(val)}</option>`)
      .join('')
  );
}

function renderBulkFillPanelHtml(isSfxBatch, tax) {
  if (!bulkFillOpen) return '';
  const activeType = isSfxBatch ? 'sfx' : 'music';
  const visibleSections = store.getFilterSections(activeType, { visibleOnly: true });
  const secByKey = new Map(visibleSections.map((s) => [s.key, s]));
  const sourceSec = secByKey.get('source');
  const langSec = secByKey.get('language');
  const sourceOpts = Array.isArray(sourceSec?.options) ? sourceSec.options : tax.sources || [];
  const langOpts = Array.isArray(langSec?.options) ? langSec.options : tax.languages || [];
  const fieldsHtml = [];

  if (sourceSec) {
    fieldsHtml.push(`
      <div class="field-group">
        <label class="field-label">${escapeHtml(sourceSec.label || 'Platform')}</label>
        <select class="field-select" id="bf-source">
          ${renderSelectOptionsHtml(sourceOpts, (s) => bulkFillDraft.source === s, 'Not selected (Leave as-is)')}
        </select>
      </div>
    `);
  }
  if (!isSfxBatch && langSec) {
    fieldsHtml.push(
      renderChecklistDropdownHtml({
        label: langSec.label || 'Language',
        options: langOpts,
        selectedValues: normalizeLanguages(bulkFillDraft.language),
        emptyLabel: 'Not selected (Leave as-is)',
        domId: 'bf-language',
        fieldKey: 'language'
      })
    );
  }

  const builtinBulkMeta = {
    event: {
      multi: true,
      domId: 'bf-event',
      selected: bulkFillDraft.events || [],
      fallbackOpts: getUniqueEventOptions(tax)
    },
    feel: {
      multi: true,
      domId: 'bf-feel',
      selected: bulkFillDraft.feels || [],
      fallbackOpts: tax.feels || []
    },
    genre: {
      multi: true,
      domId: 'bf-genre',
      selected: bulkFillDraft.genres || [],
      fallbackOpts: tax.genres || []
    },
    pace: {
      domId: 'bf-pace',
      selectedVal: bulkFillDraft.pace || '',
      fallbackOpts: tax.paces || []
    },
    vocalType: {
      domId: 'bf-vocal',
      selectedVal: bulkFillDraft.vocalType || '',
      fallbackOpts: tax.vocalTypes || []
    },
    releaseYear: {
      domId: 'bf-release-year',
      isNumber: true,
      val: bulkFillDraft.releaseYear || ''
    },
    sfxCategory: {
      domId: 'bf-sfx-category',
      selectedVal: bulkFillDraft.sfxCategory || '',
      fallbackOpts: SFX_CATEGORIES
    }
  };

  visibleSections.forEach((sec) => {
    if (sec.key === 'source' || sec.key === 'language' || sec.key === 'lengthBucket') return;
    if (sec.isBuiltin) {
      const cfg = builtinBulkMeta[sec.key];
      if (!cfg) return;
      const opts =
        sec.key === 'event'
          ? getUniqueEventOptions(tax)
          : Array.isArray(sec.options)
          ? sec.options
          : cfg.fallbackOpts;
      if (cfg.multi) {
        fieldsHtml.push(
          renderChecklistDropdownHtml({
            label: sec.label,
            options: opts,
            selectedValues: cfg.selected,
            emptyLabel: 'Not selected (Leave as-is)',
            domId: cfg.domId,
            fieldKey: sec.key
          })
        );
      } else if (cfg.isNumber) {
        fieldsHtml.push(`
          <div class="field-group">
            <label class="field-label">${escapeHtml(sec.label)}</label>
            <input type="number" min="1900" max="2099" class="field-input" id="${cfg.domId}" value="${escapeHtml(String(cfg.val || ''))}" placeholder="e.g. 2024 (Leave as-is)" />
          </div>
        `);
      } else {
        fieldsHtml.push(`
          <div class="field-group">
            <label class="field-label">${escapeHtml(sec.label)}</label>
            <select class="field-select" id="${cfg.domId}">
              ${renderSelectOptionsHtml(opts, (v) => cfg.selectedVal === v, 'Not selected (Leave as-is)')}
            </select>
          </div>
        `);
      }
    } else {
      fieldsHtml.push(
        renderCustomFilterControlHtml(sec, bulkFillDraft.customFilters, {
          optionalEmptyLabel: 'Not selected (Leave as-is)',
          isInstrumental: !isSfxBatch && normalizeVocalTypeValue(bulkFillDraft.vocalType || '') === 'Instrumental'
        })
      );
    }
  });

  if (!isSfxBatch) {
    fieldsHtml.push(`
      <div class="field-group">
        <label class="field-label">Type of Wedding</label>
        <select class="field-select" id="bf-style">
          <option value="" ${!bulkFillDraft.catalogStyle ? 'selected' : ''}>Not selected (Leave as-is)</option>
          <option value="both" ${bulkFillDraft.catalogStyle === 'both' ? 'selected' : ''}>Both (Indian &amp; Western)</option>
          <option value="western" ${bulkFillDraft.catalogStyle === 'western' ? 'selected' : ''}>Western</option>
          <option value="south_asian" ${bulkFillDraft.catalogStyle === 'south_asian' ? 'selected' : ''}>Indian</option>
        </select>
      </div>
    `);
  }

  fieldsHtml.push(`
    <div class="field-group">
      <label class="field-label">${isSfxBatch ? 'Tags' : 'Hidden Keywords (Optional)'}</label>
      <input class="field-input" id="bf-hidden-tags" value="${escapeHtml(bulkFillDraft.hiddenTags || '')}" placeholder="e.g. teaser, reel, haldi" />
    </div>
  `);

  return `
    <div class="bulk-fill-panel" id="bulk-fill-panel">
      <div class="bulk-fill-panel-header">
        <div>
          <strong style="font-size:13px;">Bulk Fill Filters &amp; Tags</strong>
          <div style="font-size:11.5px;color:var(--ink-soft);">Only fields selected here are applied. Checklists and keywords merge cleanly unless replace mode is checked.</div>
        </div>
        <button type="button" class="btn-pill-outline btn-sm" id="close-bulk-fill-btn">Close</button>
      </div>
      <div class="${isSfxBatch ? 'grid-2' : 'grid-3'}" style="gap:10px;">
        ${fieldsHtml.join('')}
      </div>
      <div class="bulk-fill-actions">
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink-soft);cursor:pointer;">
          <input type="checkbox" id="bf-replace-existing" ${bulkFillDraft.replaceExisting ? 'checked' : ''} />
          Replace existing checklist &amp; keyword values instead of merging
        </label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="btn-pill-outline btn-sm" id="reset-bulk-fill-btn">Reset</button>
          <button type="button" class="btn-pill-outline btn-sm" id="apply-bulk-selected-btn">Apply to Selected</button>
          <button type="button" class="btn-pill-dark btn-sm" id="apply-bulk-all-btn">Apply to All</button>
        </div>
      </div>
    </div>
  `;
}

function renderBatchCardsSectionHtml({ mode, items, title, isSfxBatch, tax }) {
  if (!items || items.length === 0) return '';
  const isCsv = mode === 'csv';
  const activeItems = isCsv ? items : ensureBatchUids(items);
  if (!isCsv) batchItems = activeItems;

  const activeType = isSfxBatch ? 'sfx' : 'music';
  const visibleSections = store.getFilterSections(activeType, { visibleOnly: true });
  const secByKey = new Map(visibleSections.map((s) => [s.key, s]));
  const sourceSec = secByKey.get('source');
  const langSec = secByKey.get('language');
  const sourceOpts = Array.isArray(sourceSec?.options) ? sourceSec.options : tax.sources || [];
  const langOpts = Array.isArray(langSec?.options) ? langSec.options : tax.languages || [];
  const selectedCount = activeItems.filter((it) => it.selected !== false).length;
  const allSelected = selectedCount === activeItems.length;

  return `
    <div style="border-top:1px solid var(--line-soft);padding-top:14px;margin-top:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <strong style="font-size:13.5px;">${escapeHtml(title || 'Drafts')} (${activeItems.length} ${activeItems.length === 1 ? 'track' : 'tracks'})</strong>
          <button type="button" class="btn-pill-outline btn-sm" id="toggle-select-all-batch-btn" style="padding:3px 9px;font-size:11.5px;">
            ${allSelected ? 'Deselect All' : 'Select All'}
          </button>
          <div class="segmented-tabs" role="tablist" aria-label="Bulk import content type">
            <button type="button" class="segmented-tab ${!isSfxBatch ? 'is-active' : ''}" data-batch-type="music">Music</button>
            <button type="button" class="segmented-tab ${isSfxBatch ? 'is-active' : ''}" data-batch-type="sfx">SFX</button>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          ${
            isBatchEnrichRunning && batchEnrichProgress?.mode === mode
              ? `<span class="batch-progress-pill" aria-live="polite">Fetching ${batchEnrichProgress.done} / ${batchEnrichProgress.total}...</span>`
              : ''
          }
          <button type="button" class="btn-pill-outline btn-sm ${bulkFillOpen ? 'is-active' : ''}" id="toggle-bulk-fill-btn">Bulk Fill</button>
          <button type="button" class="btn-pill-outline btn-sm" id="fetch-all-batch-btn" ${isBatchEnrichRunning ? 'disabled' : ''}>${
            isBatchEnrichRunning && batchEnrichProgress?.mode === mode
              ? `Fetching ${batchEnrichProgress.done} / ${batchEnrichProgress.total}...`
              : 'Fetch All Metadata'
          }</button>
          <button type="button" class="btn-pill-outline btn-sm" id="clear-batch-btn" ${isBatchEnrichRunning ? 'disabled' : ''}>Clear</button>
          <button type="button" class="btn-pill-dark btn-sm" id="publish-batch-btn" ${isBatchEnrichRunning ? 'disabled' : ''}>Publish Selected (${selectedCount})</button>
        </div>
      </div>
      ${renderBulkFillPanelHtml(isSfxBatch, tax)}
      <div class="album-batch-list">
        ${activeItems
          .map((item, idx) => {
            const invalidSet = new Set(Array.isArray(item.invalidKeys) ? item.invalidKeys : []);
            const topFields = [];
            if (sourceSec) {
              topFields.push(`
                <div class="field-group">
                  <label class="field-label">${escapeHtml(sourceSec.label || 'Platform')}</label>
                  <select class="field-select b-source ${invalidSet.has('source') ? 'field-invalid' : ''}" data-idx="${idx}" data-field-key="source">
                    ${renderSelectOptionsHtml(sourceOpts, (s) => item.source === s, 'Not selected')}
                  </select>
                </div>
              `);
            }
            if (!isSfxBatch && langSec) {
              topFields.push(
                renderChecklistDropdownHtml({
                  label: langSec.label || 'Language',
                  options: langOpts,
                  selectedValues: normalizeLanguages(item.language),
                  emptyLabel: 'Not selected',
                  fieldKey: 'language',
                  rowIdx: idx,
                  wrapperClass: 'b-language-multi',
                  invalid: invalidSet.has('language')
                })
              );
            }
            topFields.push(`
              <div class="field-group">
                <label class="field-label">Length</label>
                <input class="field-input b-duration" data-idx="${idx}" data-field-key="duration" value="${escapeHtml(item.duration || '')}" placeholder="${isSfxBatch ? 'e.g. 0:12' : 'e.g. 3:44'}" />
              </div>
            `);

            const itemEvents = splitMultiValue(item.events?.length ? item.events : item.event);
            const itemFeels = splitMultiValue(item.feels?.length ? item.feels : item.feel);
            const itemGenres = splitMultiValue(item.genres?.length ? item.genres : item.genre);
            const normEra = normalizeEraValue(item.era || '');

            const builtinMeta = {
              event: {
                multi: true,
                wrapperClass: 'b-event-multi',
                selectedValues: itemEvents,
                fallbackOpts: getUniqueEventOptions(tax)
              },
              feel: {
                multi: true,
                wrapperClass: 'b-feel-multi',
                selectedValues: itemFeels,
                fallbackOpts: tax.feels || []
              },
              genre: {
                multi: true,
                wrapperClass: 'b-genre-multi',
                selectedValues: itemGenres,
                fallbackOpts: tax.genres || []
              },
              pace: {
                cls: 'b-pace',
                isSelected: (val) => item.pace === val,
                fallbackOpts: tax.paces || []
              },
              vocalType: {
                cls: 'b-vocal',
                isSelected: (val) => normalizeVocalTypeValue(item.vocalType || '') === normalizeVocalTypeValue(val),
                fallbackOpts: tax.vocalTypes || []
              },
              releaseYear: {
                cls: 'b-release-year',
                isNumber: true,
                val: parseReleaseYearInt(item.releaseYear) || '',
                touched: Boolean(item._yearTouched),
                badgeHtml: formatYearStatusBadgeHtml(item)
              },
              sfxCategory: {
                cls: 'b-sfx-category',
                isSelected: (val) => item.sfxCategory === val,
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
                    ? getUniqueEventOptions(tax)
                    : Array.isArray(sec.options)
                    ? sec.options
                    : cfg.fallbackOpts;
                if (cfg.multi) {
                  dynamicFields.push(
                    renderChecklistDropdownHtml({
                      label: sec.label,
                      options: opts,
                      selectedValues: cfg.selectedValues,
                      emptyLabel: 'Not selected',
                      fieldKey: sec.key,
                      rowIdx: idx,
                      wrapperClass: cfg.wrapperClass,
                      invalid: invalidSet.has(sec.key)
                    })
                  );
                } else if (cfg.isNumber) {
                  dynamicFields.push(`
                    <div class="field-group">
                      <label class="field-label" style="display:flex;align-items:center;flex-wrap:wrap;"><span>${escapeHtml(sec.label)}</span>${cfg.badgeHtml || ''}</label>
                      <input type="number" min="1900" max="2099" class="field-input ${cfg.cls} ${invalidSet.has(sec.key) ? 'field-invalid' : ''}" data-idx="${idx}" data-field-key="${escapeHtml(sec.key)}" ${cfg.touched ? 'data-touched="1"' : ''} value="${escapeHtml(String(cfg.val || ''))}" placeholder="e.g. 2024" />
                    </div>
                  `);
                } else {
                  dynamicFields.push(`
                    <div class="field-group">
                      <label class="field-label">${escapeHtml(sec.label)}</label>
                      <select class="field-select ${cfg.cls} ${invalidSet.has(sec.key) ? 'field-invalid' : ''}" data-idx="${idx}" data-field-key="${escapeHtml(sec.key)}" ${cfg.touched ? 'data-touched="1"' : ''}>
                        ${renderSelectOptionsHtml(opts, cfg.isSelected, 'Not selected')}
                      </select>
                    </div>
                  `);
                }
              } else {
                dynamicFields.push(
                  renderCustomFilterControlHtml(sec, item.customFilters, {
                    rowIdx: idx,
                    csvInstruments: item.csvInstruments,
                    invalid: invalidSet.has(sec.key),
                    optionalEmptyLabel: 'Not selected',
                    isInstrumental: !isSfxBatch && normalizeVocalTypeValue(item.vocalType || '') === 'Instrumental'
                  })
                );
              }
            });

            if (isSfxBatch) {
              dynamicFields.push(`
                <div class="field-group">
                  <label class="field-label">Tags (Optional)</label>
                  <input class="field-input b-hidden-tags" data-idx="${idx}" data-field-key="hiddenTags" value="${escapeHtml(Array.isArray(item.hiddenTags) ? item.hiddenTags.join(', ') : item.hiddenTags || '')}" placeholder="e.g. swoosh, transition, film burn" />
                </div>
              `);
            } else {
              dynamicFields.push(`
                <div class="field-group">
                  <label class="field-label">Cue Note (Optional)</label>
                  <input class="field-input b-notes" data-idx="${idx}" data-field-key="notes" value="${escapeHtml(item.notes || '')}" placeholder="Timestamp / note" />
                </div>
              `);
            }

            const uidKey = item._draftUid || `csv_${idx}`;
            const previewId = `__preview_batch_${uidKey}`;
            const isPreviewActive = store.state.nowPlayingTrackId === previewId;
            const isPreviewPlaying = isPreviewActive && !store.state.nowPlayingPaused;
            const isPublishingThis = publishingBatchUid === uidKey;
            const isRefetchingThis = refetchingBatchUids.has(uidKey);
            const firstGenreTag = itemGenres[0] || '';
            const ytId = getYouTubeId(item.youtubeUrl || item.url || '');
            const thumbSrc = !isCsv
              ? item.thumbnail || (ytId ? `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg` : '')
              : '';
            const cardError = item.refetchError || item.publishError || '';
            const cardVerdict =
              item.moodVerdict ||
              (item.sadWarning ? 'reject_sad_breakup' : item.cautionWarning ? 'caution_mixed_tone' : '');
            const isRejectedSad = cardVerdict === 'reject_sad_breakup';
            const isCautionTone = !isRejectedSad && (cardVerdict === 'caution_mixed_tone' || Boolean(item.cautionWarning));
            const warningText =
              item.moodWarningReason ||
              item.sadReason ||
              (isRejectedSad
                ? 'Sad / Breakup lyrics detected'
                : 'Not pure happy wedding tone — verify before publishing');

            return `
              <div class="batch-row album-batch-row ${isPreviewActive ? 'is-playing' : ''}" data-batch-idx="${idx}" data-draft-uid="${escapeHtml(uidKey)}" data-preview-id="${previewId}" style="padding:12px 14px;border-radius:12px;background:var(--surface-elevated);border:1px solid var(--line-soft);">
                <div class="album-batch-card-header">
                  <div class="album-batch-card-meta">
                    <input type="checkbox" class="batch-check" data-idx="${idx}" ${item.selected !== false ? 'checked' : ''} />
                    <button type="button" class="play-circle-btn album-preview-play-btn" data-action="preview-batch-track" data-idx="${idx}" title="${isPreviewPlaying ? 'Pause preview' : 'Preview in Now Playing'}" aria-pressed="${isPreviewPlaying ? 'true' : 'false'}">
                      ${isPreviewPlaying ? icons.pause : icons.play}
                    </button>
                    ${
                      thumbSrc
                        ? `<img src="${escapeHtml(thumbSrc)}" alt="" class="album-card-thumb" loading="lazy" decoding="async" />`
                        : ''
                    }
                    <strong style="font-size:12.5px;">${isSfxBatch ? 'SFX' : 'Track'} ${idx + 1}</strong>
                    ${item.source ? `<span class="mini-tag">${escapeHtml(item.source)}</span>` : ''}
                    ${isSfxBatch ? '<span class="mini-tag mini-tag--sfx">SFX</span>' : firstGenreTag ? `<span class="mini-tag">${escapeHtml(firstGenreTag)}</span>` : ''}
                    ${
                      isRejectedSad
                        ? `<span class="mini-tag reject-warning-chip">⛔ Sad / Rejected</span>`
                        : isCautionTone
                        ? `<span class="mini-tag sad-warning-chip">⚠ Mixed Tone</span>`
                        : ''
                    }
                    <span class="mini-tag album-preview-status" style="display:${isPreviewActive ? 'inline-flex' : 'none'};">${isPreviewPlaying ? 'Playing' : 'Paused'}</span>
                  </div>
                </div>
                ${
                  isRejectedSad
                    ? `<div class="reject-warning-banner" role="status">
                        <strong>⛔ Rejected — Sad / Breakup Tone:</strong> ${escapeHtml(warningText)}
                        <span class="sad-warning-sub">Unchecked from Publish Selected — re-check manually to include.</span>
                      </div>`
                    : isCautionTone
                    ? `<div class="sad-warning-banner" role="status">
                        <strong>⚠ Caution — Not Pure Happy Wedding Tone:</strong> ${escapeHtml(warningText)}
                        <span class="sad-warning-sub">Unchecked from Publish Selected — re-check manually to include.</span>
                      </div>`
                    : ''
                }
                ${
                  cardError
                    ? `<div class="album-card-error" role="alert">${escapeHtml(cardError)}</div>`
                    : ''
                }

                <div class="grid-2" style="margin-top:0;">
                  <div class="field-group">
                    <label class="field-label">${isSfxBatch ? 'SFX Title' : 'Track Name'}</label>
                    <input class="field-input b-title ${invalidSet.has('title') ? 'field-invalid' : ''}" data-idx="${idx}" data-field-key="title" value="${escapeHtml(item.title || '')}" placeholder="${isSfxBatch ? 'e.g. Analog Tape Whoosh' : 'Track title'}" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">${isSfxBatch ? 'Creator / Artist (Optional)' : 'Artist'}</label>
                    <input class="field-input b-artist ${invalidSet.has('artist') ? 'field-invalid' : ''}" data-idx="${idx}" data-field-key="artist" value="${escapeHtml(item.artist || '')}" placeholder="${isSfxBatch ? 'Optional creator or pack name' : 'Artist name'}" />
                  </div>
                </div>

                <div class="${topFields.length >= 3 ? 'grid-3' : topFields.length === 2 ? 'grid-2' : ''}">
                  ${topFields.join('')}
                </div>

                <div class="field-group" style="margin-top:8px;">
                  <label class="field-label">Primary URL</label>
                  <div class="album-url-refetch-row">
                    <input class="field-input b-url ${invalidSet.has('url') ? 'field-invalid' : ''}" data-idx="${idx}" data-field-key="url" type="url" value="${escapeHtml(item.url || '')}" placeholder="https://..." />
                    <button type="button" class="btn-pill-outline btn-sm album-refetch-btn" data-action="refetch-batch-track" data-idx="${idx}" ${isRefetchingThis || isBatchEnrichRunning ? 'disabled' : ''}>
                      ${isRefetchingThis ? 'Fetching...' : 'Re-fetch'}
                    </button>
                  </div>
                </div>

                <div class="grid-3">
                  <div class="field-group">
                    <label class="field-label">Spotify Link</label>
                    <input class="field-input b-spotify" data-idx="${idx}" data-field-key="spotifyUrl" type="url" value="${escapeHtml(item.spotifyUrl || '')}" placeholder="Optional" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">SoundCloud Link</label>
                    <input class="field-input b-soundcloud" data-idx="${idx}" data-field-key="soundcloudUrl" type="url" value="${escapeHtml(item.soundcloudUrl || '')}" placeholder="Optional" />
                  </div>
                  <div class="field-group">
                    <label class="field-label">YouTube Link</label>
                    <input class="field-input b-youtube" data-idx="${idx}" data-field-key="youtubeUrl" type="url" value="${escapeHtml(item.youtubeUrl || '')}" placeholder="Optional" />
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
                    <select class="field-select b-style ${invalidSet.has('catalogStyle') ? 'field-invalid' : ''}" data-idx="${idx}" data-field-key="catalogStyle">
                      <option value="" ${!item.catalogStyle ? 'selected' : ''}>Not selected</option>
                      <option value="both" ${item.catalogStyle === 'both' ? 'selected' : ''}>Both (Indian &amp; Western)</option>
                      <option value="western" ${item.catalogStyle === 'western' ? 'selected' : ''}>Western</option>
                      <option value="south_asian" ${item.catalogStyle === 'south_asian' ? 'selected' : ''}>Indian</option>
                    </select>
                  </div>
                  <div class="field-group">
                    <label class="field-label">Hidden Keywords (Optional)</label>
                    <input class="field-input b-hidden-tags" data-idx="${idx}" data-field-key="hiddenTags" ${item._hiddenTagsTouched ? 'data-touched="1"' : ''} value="${escapeHtml(Array.isArray(item.hiddenTags) ? item.hiddenTags.join(', ') : item.hiddenTags || '')}" placeholder="e.g. teaser, reel, highlight, haldi, acoustic cover" />
                  </div>
                </div>`
                }
                <div class="album-card-footer">
                  <button type="button" class="btn-pill-outline btn-sm album-card-remove-btn" data-action="remove-batch-track" data-idx="${idx}" title="Remove track from list">
                    × Remove
                  </button>
                  <button type="button" class="btn-pill-dark btn-sm album-card-publish-btn" data-action="publish-single-batch-track" data-idx="${idx}" ${isPublishingThis ? 'disabled' : ''}>
                    ${isPublishingThis ? 'Publishing...' : 'Publish'}
                  </button>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

function renderAlbumLinksBatchTable(tax) {
  return renderBatchCardsSectionHtml({
    mode: 'batch',
    items: batchItems,
    title: batchTitle || 'Drafts',
    isSfxBatch: batchContentType === 'sfx',
    tax
  });
}

function renderBatchTable(tax) {
  return renderBatchCardsSectionHtml({
    mode: 'csv',
    items: csvItems,
    title: csvTitle || 'CSV Tracks',
    isSfxBatch: csvContentType === 'sfx',
    tax
  });
}

function getFilteredAdminTracks(tracks) {
  const pool =
    adminTrackFilterMode === 'needs_year_review'
      ? tracks.filter(isTrackNeedsYearReview)
      : tracks;
  const q = adminTrackQuery.trim();
  if (!q) return pool;
  return pool.filter((t) => matchesTrackSearch(t, q, { titleArtistOnly: false }));
}

function renderYearReviewDetailsHtml(t) {
  const albumTypeLabel = t.spotifyAlbumType
    ? ` (${String(t.spotifyAlbumType).charAt(0).toUpperCase()}${String(t.spotifyAlbumType).slice(1)})`
    : '';
  const chips = [];
  if (t.spotifyYear) {
    chips.push(
      `<span class="year-source-chip" style="display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:8px;background:var(--surface-elevated);border:1px solid var(--line-soft);font-size:11.5px;">
        <span><strong>Spotify:</strong> ${t.spotifyYear}${escapeHtml(albumTypeLabel)}</span>
        <button type="button" class="btn-pill-outline btn-sm" style="padding:1px 7px;font-size:10.5px;" data-action="accept-suggested-year" data-track-id="${t.id}" data-year="${t.spotifyYear}">Use ${t.spotifyYear}</button>
      </span>`
    );
  }
  if (t.musicbrainzYear) {
    chips.push(
      `<span class="year-source-chip" style="display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:8px;background:var(--surface-elevated);border:1px solid var(--line-soft);font-size:11.5px;">
        <span><strong>MusicBrainz:</strong> ${t.musicbrainzYear}</span>
        <button type="button" class="btn-pill-outline btn-sm" style="padding:1px 7px;font-size:10.5px;" data-action="accept-suggested-year" data-track-id="${t.id}" data-year="${t.musicbrainzYear}">Use ${t.musicbrainzYear}</button>
      </span>`
    );
  }
  if (t.itunesYear) {
    chips.push(
      `<span class="year-source-chip" style="display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:8px;background:var(--surface-elevated);border:1px solid var(--line-soft);font-size:11.5px;">
        <span><strong>iTunes:</strong> ${t.itunesYear}</span>
        <button type="button" class="btn-pill-outline btn-sm" style="padding:1px 7px;font-size:10.5px;" data-action="accept-suggested-year" data-track-id="${t.id}" data-year="${t.itunesYear}">Use ${t.itunesYear}</button>
      </span>`
    );
  }
  if (t.releaseYearSource === 'youtube' && t.releaseYear) {
    chips.push(
      `<span class="year-source-chip" style="display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:8px;background:var(--surface-elevated);border:1px solid var(--line-soft);font-size:11.5px;">
        <span><strong>YouTube:</strong> ${t.releaseYear}</span>
        <button type="button" class="btn-pill-outline btn-sm" style="padding:1px 7px;font-size:10.5px;" data-action="accept-suggested-year" data-track-id="${t.id}" data-year="${t.releaseYear}">Use ${t.releaseYear}</button>
      </span>`
    );
  }
  if (t.geminiSuggestedYear) {
    const safeUrl = /^https?:\/\//i.test(String(t.geminiSourceUrl || '').trim())
      ? String(t.geminiSourceUrl).trim()
      : '';
    chips.push(
      `<span class="year-source-chip" style="display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:8px;background:var(--surface-elevated);border:1px solid var(--line-soft);font-size:11.5px;flex-wrap:wrap;">
        <span><strong>Gemini:</strong> ${t.geminiSuggestedYear}</span>
        <button type="button" class="btn-pill-outline btn-sm" style="padding:1px 7px;font-size:10.5px;" data-action="accept-suggested-year" data-track-id="${t.id}" data-year="${t.geminiSuggestedYear}">Use ${t.geminiSuggestedYear}</button>
        ${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:11px;text-decoration:underline;color:var(--ink-soft);">Source ↗</a>` : ''}
      </span>`
    );
  }

  return `
    <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--line-soft);display:flex;flex-direction:column;gap:6px;">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        ${
          chips.length
            ? chips.join('')
            : `<span style="font-size:11.5px;color:var(--ink-soft);">No automated year suggestions yet — run the backfill script or enter manually.</span>`
        }
        <span class="year-review-custom-wrap" style="display:inline-flex;align-items:center;gap:4px;margin-left:auto;">
          <input type="number" min="1900" max="2099" class="field-input year-review-custom-input" value="${t.releaseYear || ''}" placeholder="Year" style="width:78px;padding:3px 6px;font-size:11.5px;height:26px;" />
          <button type="button" class="btn-pill-dark btn-sm" style="padding:3px 9px;font-size:11px;" data-action="save-custom-year" data-track-id="${t.id}">Save</button>
        </span>
      </div>
      ${t.geminiReason ? `<div style="font-size:11px;color:var(--ink-soft);line-height:1.35;"><strong>Gemini note:</strong> ${escapeHtml(t.geminiReason)}</div>` : ''}
    </div>
  `;
}

function renderAdminTrackRowsHtml(tracks) {
  if (tracks.length === 0) {
    return `<div style="font-size:13px;color:var(--ink-soft);">No tracks published yet.</div>`;
  }
  const filtered = getFilteredAdminTracks(tracks);
  if (filtered.length === 0) {
    return `<div style="font-size:13px;color:var(--ink-soft);padding:10px 0;">${
      adminTrackFilterMode === 'needs_year_review' && !adminTrackQuery.trim()
        ? 'All music tracks have verified release years!'
        : `No tracks match "${escapeHtml(adminTrackQuery)}".`
    }</div>`;
  }
  const visible = filtered.slice(0, adminTracksVisibleLimit);
  return `
    <div style="display:flex;flex-direction:column;gap:8px;max-height:${adminTrackFilterMode === 'needs_year_review' ? '620px' : '420px'};overflow-y:auto;">
      ${visible
        .map(
          (t) => {
            const isSfxRow = t.contentType === 'sfx';
            const subParts = isSfxRow
              ? [t.artist, t.sfxCategory || 'SFX'].filter(Boolean)
              : [t.artist, (t.events || []).join(', '), t.genre || ''].filter(Boolean);
            const isRowTrack = store.state.nowPlayingTrackId === t.id;
            const isRowPlaying = isRowTrack && !store.state.nowPlayingPaused;
            const yearPill = !isSfxRow
              ? t.releaseYear
                ? `<span class="mini-tag" title="${escapeHtml(`${t.yearStatus || 'needs_review'}${t.releaseYearSource ? ` · ${t.releaseYearSource}` : ''}`)}">${t.releaseYear}${t.yearStatus === 'verified' ? ' ✓' : '?'}</span>`
                : `<span class="mini-tag" style="opacity:0.7;">No year</span>`
              : '';
            return `
        <div class="admin-track-row ${isRowTrack ? 'is-playing' : ''}" data-track-id="${t.id}" style="padding:9px 12px;border-radius:12px;background:var(--surface-subtle);border:1px solid var(--line-soft);">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
            <div style="min-width:0;">
              <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span>${escapeHtml(t.title)}</span>
                ${isSfxRow ? '<span class="mini-tag mini-tag--sfx">SFX</span>' : ''}
                ${yearPill}
                <span class="mini-tag">${escapeHtml(t.source)}</span>
                <span class="mini-tag">${escapeHtml(t.duration)}</span>
              </div>
              <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(subParts.join(' · '))}</div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0;align-items:center;flex-wrap:wrap;">
              <button type="button" class="btn-pill-outline btn-sm admin-track-play-btn ${isRowPlaying ? 'is-playing' : ''}" data-action="play-admin-track" data-track-id="${t.id}" aria-pressed="${isRowPlaying ? 'true' : 'false'}" title="${isRowPlaying ? 'Pause' : 'Play in Now Playing'}">
                ${isRowPlaying ? icons.pause : icons.play} <span>${isRowPlaying ? 'Pause' : 'Play'}</span>
              </button>
              <button type="button" class="btn-pill-outline btn-sm edit-track-btn" data-track-id="${t.id}">${icons.edit} Edit</button>
              <button type="button" class="btn-pill-outline btn-sm remove-track-btn" data-track-id="${t.id}" style="color:var(--danger);">Remove</button>
            </div>
          </div>
          ${adminTrackFilterMode === 'needs_year_review' && !isSfxRow ? renderYearReviewDetailsHtml(t) : ''}
        </div>
      `;
          }
        )
        .join('')}
      ${
        filtered.length > visible.length
          ? `<div style="display:flex;justify-content:center;align-items:center;gap:10px;padding:8px 0;flex-wrap:wrap;">
              <span style="font-size:12px;color:var(--ink-soft);">Showing ${visible.length} of ${filtered.length} tracks</span>
              <button type="button" class="btn-pill-outline btn-sm" id="admin-load-more-tracks-btn">Show More (${Math.min(100, filtered.length - visible.length)})</button>
            </div>`
          : ''
      }
    </div>
  `;
}

function readSingleChecklistValues(domId) {
  const dd = typeof document !== 'undefined' ? document.getElementById(domId) : null;
  if (!dd) return [];
  return Array.from(dd.querySelectorAll('input.multi-checklist-checkbox:checked'))
    .map((chk) => chk.value.trim())
    .filter(Boolean);
}

function readRowChecklistValues(rowEl, fieldKey) {
  const dd = rowEl?.querySelector(`.multi-checklist-dropdown[data-field-key="${fieldKey}"]`);
  if (!dd) return null;
  return Array.from(dd.querySelectorAll('input.multi-checklist-checkbox:checked'))
    .map((chk) => chk.value.trim())
    .filter(Boolean);
}

function syncBulkFillFromDom() {
  const panel = typeof document !== 'undefined' ? document.getElementById('bulk-fill-panel') : null;
  if (!panel) return;
  const val = (id) => panel.querySelector(`#${id}`)?.value || '';
  const hasEl = (id) => Boolean(panel.querySelector(`#${id}`));
  bulkFillDraft = {
    source: hasEl('bf-source') ? val('bf-source') : bulkFillDraft.source,
    language: hasEl('bf-language') ? readSingleChecklistValues('bf-language') : normalizeLanguages(bulkFillDraft.language),
    catalogStyle: hasEl('bf-style') ? val('bf-style') : bulkFillDraft.catalogStyle,
    events: hasEl('bf-event') ? readSingleChecklistValues('bf-event') : bulkFillDraft.events,
    feels: hasEl('bf-feel') ? readSingleChecklistValues('bf-feel') : bulkFillDraft.feels,
    genres: hasEl('bf-genre') ? readSingleChecklistValues('bf-genre') : bulkFillDraft.genres,
    pace: hasEl('bf-pace') ? val('bf-pace') : bulkFillDraft.pace,
    era: hasEl('bf-era') ? normalizeEraValue(val('bf-era')) : bulkFillDraft.era,
    releaseYear: hasEl('bf-release-year') ? (parseReleaseYearInt(val('bf-release-year')) || '') : bulkFillDraft.releaseYear,
    vocalType: hasEl('bf-vocal') ? val('bf-vocal') : bulkFillDraft.vocalType,
    sfxCategory: hasEl('bf-sfx-category') ? val('bf-sfx-category') : bulkFillDraft.sfxCategory,
    customFilters: collectCustomFiltersFromContainer(panel, {}),
    hiddenTags: hasEl('bf-hidden-tags') ? val('bf-hidden-tags') : bulkFillDraft.hiddenTags,
    replaceExisting: Boolean(panel.querySelector('#bf-replace-existing')?.checked)
  };
}

function applyBulkFillToItems(items, isSfxBatch, targetAll) {
  syncBulkFillFromDom();
  const bf = bulkFillDraft;
  const bfHiddenTags = splitMultiValue(bf.hiddenTags);
  const bfCustomKeys = Object.keys(bf.customFilters || {}).filter((k) => {
    const v = bf.customFilters[k];
    return Array.isArray(v) ? v.length > 0 : Boolean(String(v || '').trim());
  });

  const hasAnyScalar = Boolean(
    bf.source ||
      (!isSfxBatch && (bf.pace || bf.era || bf.releaseYear || bf.vocalType || bf.catalogStyle)) ||
      (isSfxBatch && bf.sfxCategory) ||
      bfCustomKeys.length > 0 ||
      bfHiddenTags.length > 0 ||
      (!isSfxBatch && (bf.language.length > 0 || bf.events.length > 0 || bf.feels.length > 0 || bf.genres.length > 0))
  );

  if (!hasAnyScalar) {
    store.toast('Select or enter at least one filter or keyword in Bulk Fill first.');
    return { applied: 0, items };
  }

  let applied = 0;
  const replace = Boolean(bf.replaceExisting);
  const mergeUnique = (existingList, incomingList) =>
    replace ? [...incomingList] : Array.from(new Set([...splitMultiValue(existingList), ...incomingList]));

  const nextItems = items.map((item) => {
    if (!targetAll && item.selected === false) return item;
    applied++;
    const filledKeys = new Set();
    const next = { ...item };

    if (bf.source) {
      next.source = bf.source;
      filledKeys.add('source');
    }

    if (isSfxBatch) {
      if (bf.sfxCategory) {
        next.sfxCategory = bf.sfxCategory;
        filledKeys.add('sfxCategory');
      }
    } else {
      if (bf.language.length) {
        const merged = mergeUnique(next.language, bf.language);
        next.language = merged;
        filledKeys.add('language');
      }
      if (bf.pace) {
        next.pace = bf.pace;
        filledKeys.add('pace');
      }
      if (bf.era) {
        next.era = bf.era;
        next._eraTouched = true;
        filledKeys.add('era');
      }
      if (bf.releaseYear) {
        const parsedBfYear = parseReleaseYearInt(bf.releaseYear);
        if (parsedBfYear) {
          next.releaseYear = parsedBfYear;
          next.era = yearToEraBucket(parsedBfYear) || next.era;
          next.releaseYearSource = 'manual';
          next.yearStatus = 'verified';
          next._yearTouched = true;
          filledKeys.add('releaseYear');
        }
      }
      if (bf.vocalType) {
        const cleanBfVocal = normalizeVocalTypeValue(bf.vocalType);
        next.vocalType = cleanBfVocal;
        filledKeys.add('vocalType');
        if (cleanBfVocal === 'Instrumental') {
          const cf = { ...(next.customFilters || {}) };
          delete cf.custom_vocal_gender;
          next.customFilters = cf;
          filledKeys.add('custom_vocal_gender');
        }
      }
      if (bf.catalogStyle) {
        next.catalogStyle = bf.catalogStyle;
        filledKeys.add('catalogStyle');
      }
      if (bf.events.length) {
        const merged = mergeUnique(next.events?.length ? next.events : next.event, bf.events);
        next.events = merged;
        next.event = merged[0] || '';
        filledKeys.add('event');
      }
      if (bf.feels.length) {
        const merged = mergeUnique(next.feels?.length ? next.feels : next.feel, bf.feels);
        next.feels = merged;
        next.feel = merged[0] || '';
        filledKeys.add('feel');
      }
      if (bf.genres.length) {
        const merged = mergeUnique(next.genres?.length ? next.genres : next.genre, bf.genres);
        next.genres = merged;
        next.genre = merged.join(', ');
        next._genreTouched = true;
        filledKeys.add('genre');
      }
    }

    if (bfCustomKeys.length) {
      const nextCustom = { ...(next.customFilters || {}) };
      bfCustomKeys.forEach((k) => {
        const val = bf.customFilters[k];
        if (Array.isArray(val)) {
          nextCustom[k] = mergeUnique(nextCustom[k], val);
        } else {
          nextCustom[k] = val;
        }
        filledKeys.add(k);
      });
      next.customFilters = nextCustom;
      if (next.csvInstruments) next.csvInstruments = [];
    }

    if (bfHiddenTags.length) {
      next.hiddenTags = mergeUnique(next.hiddenTags, bfHiddenTags);
      next._hiddenTagsTouched = true;
    }

    if (Array.isArray(next.invalidKeys) && next.invalidKeys.length) {
      next.invalidKeys = next.invalidKeys.filter((k) => !filledKeys.has(k));
      if (!next.invalidKeys.length) next.publishError = '';
    }
    return next;
  });

  return { applied, items: nextItems };
}

function renderSingleTrackFormHtml({ draft = {}, tax, editTrack = null, isSfxSingle = false, allowPreview = true }) {
  const activeType = isSfxSingle ? 'sfx' : 'music';
  const visibleSections = store.getFilterSections(activeType, { visibleOnly: true });
  const secByKey = new Map(visibleSections.map((s) => [s.key, s]));
  const sourceSec = secByKey.get('source');
  const langSec = secByKey.get('language');
  const invalidSet = singleInvalidKeys;

  const topFields = [];
  if (sourceSec) {
    const opts = Array.isArray(sourceSec.options) ? sourceSec.options : tax.sources || [];
    topFields.push(`
      <div class="field-group">
        <label class="field-label">${escapeHtml(sourceSec.label || 'Platform')}</label>
        <select class="field-select ${invalidSet.has('source') ? 'field-invalid' : ''}" id="cur-source" data-field-key="source">
          ${renderSelectOptionsHtml(opts, (s) => draft.source === s, 'Not selected')}
        </select>
      </div>
    `);
  }
  if (!isSfxSingle && langSec) {
    const opts = Array.isArray(langSec.options) ? langSec.options : tax.languages || [];
    topFields.push(
      renderChecklistDropdownHtml({
        label: langSec.label || 'Language',
        options: opts,
        selectedValues: normalizeLanguages(draft.language),
        emptyLabel: 'Not selected',
        domId: 'cur-lang',
        fieldKey: 'language',
        invalid: invalidSet.has('language')
      })
    );
  }
  topFields.push(`
    <div class="field-group">
      <label class="field-label">Length</label>
      <input class="field-input" id="cur-duration" data-field-key="duration" value="${escapeHtml(draft.duration || '')}" placeholder="${isSfxSingle ? 'e.g. 0:12' : 'e.g. 3:44'}" />
    </div>
  `);

  const draftEvents = splitMultiValue(draft.events?.length ? draft.events : draft.event);
  const draftFeels = splitMultiValue(draft.feels?.length ? draft.feels : draft.feel);
  const draftGenres = splitMultiValue(draft.genres?.length ? draft.genres : draft.genre);
  const normDraftEra = normalizeEraValue(draft.era || '');

  const builtinFieldMeta = {
    event: {
      multi: true,
      domId: 'cur-event',
      selectedValues: draftEvents,
      fallbackOpts: getUniqueEventOptions(tax)
    },
    feel: {
      multi: true,
      domId: 'cur-feel',
      selectedValues: draftFeels,
      fallbackOpts: tax.feels || []
    },
    genre: {
      multi: true,
      domId: 'cur-genre',
      selectedValues: draftGenres,
      fallbackOpts: tax.genres || []
    },
    pace: {
      domId: 'cur-pace',
      isSelected: (val) => draft.pace === val,
      fallbackOpts: tax.paces || []
    },
    vocalType: {
      domId: 'cur-vocal',
      isSelected: (val) => normalizeVocalTypeValue(draft.vocalType || '') === normalizeVocalTypeValue(val),
      fallbackOpts: tax.vocalTypes || []
    },
    releaseYear: {
      domId: 'cur-release-year',
      isNumber: true,
      val: parseReleaseYearInt(draft.releaseYear) || '',
      touched: Boolean(draft._yearTouched),
      badgeHtml: formatYearStatusBadgeHtml(draft)
    },
    sfxCategory: {
      domId: 'cur-sfx-category',
      isSelected: (val) => draft.sfxCategory === val,
      fallbackOpts: SFX_CATEGORIES
    }
  };

  const dynamicFields = [];
  visibleSections.forEach((sec) => {
    if (sec.key === 'source' || sec.key === 'language' || sec.key === 'lengthBucket') return;
    if (sec.isBuiltin) {
      const cfg = builtinFieldMeta[sec.key];
      if (!cfg) return;
      const opts = sec.key === 'event'
        ? getUniqueEventOptions(tax)
        : Array.isArray(sec.options)
        ? sec.options
        : cfg.fallbackOpts;
      if (cfg.multi) {
        dynamicFields.push(
          renderChecklistDropdownHtml({
            label: sec.label,
            options: opts,
            selectedValues: cfg.selectedValues,
            emptyLabel: 'Not selected',
            domId: cfg.domId,
            fieldKey: sec.key,
            invalid: invalidSet.has(sec.key)
          })
        );
      } else if (cfg.isNumber) {
        dynamicFields.push(`
          <div class="field-group">
            <label class="field-label" style="display:flex;align-items:center;flex-wrap:wrap;"><span>${escapeHtml(sec.label)}</span>${cfg.badgeHtml || ''}</label>
            <input type="number" min="1900" max="2099" class="field-input ${invalidSet.has(sec.key) ? 'field-invalid' : ''}" id="${cfg.domId}" data-field-key="${escapeHtml(sec.key)}" ${cfg.touched ? 'data-touched="1"' : ''} value="${escapeHtml(String(cfg.val || ''))}" placeholder="e.g. 2024" />
          </div>
        `);
      } else {
        dynamicFields.push(`
          <div class="field-group">
            <label class="field-label">${escapeHtml(sec.label)}</label>
            <select class="field-select ${invalidSet.has(sec.key) ? 'field-invalid' : ''}" id="${cfg.domId}" data-field-key="${escapeHtml(sec.key)}" ${cfg.touched ? 'data-touched="1"' : ''}>
              ${renderSelectOptionsHtml(opts, cfg.isSelected, 'Not selected')}
            </select>
          </div>
        `);
      }
    } else {
      dynamicFields.push(
        renderCustomFilterControlHtml(sec, draft.customFilters, {
          invalid: invalidSet.has(sec.key),
          optionalEmptyLabel: 'Not selected',
          isInstrumental: !isSfxSingle && normalizeVocalTypeValue(draft.vocalType || '') === 'Instrumental'
        })
      );
    }
  });

  if (isSfxSingle) {
    dynamicFields.push(`
      <div class="field-group">
        <label class="field-label">Tags (Optional)</label>
        <input class="field-input" id="cur-hidden-tags" value="${escapeHtml(Array.isArray(draft.hiddenTags) ? draft.hiddenTags.join(', ') : draft.hiddenTags || '')}" placeholder="e.g. swoosh, transition, film burn" />
      </div>
    `);
  } else {
    dynamicFields.push(`
      <div class="field-group">
        <label class="field-label">Cue Note (Optional)</label>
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
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <div style="font-size:12px;font-weight:700;color:var(--ink-soft);text-transform:uppercase;letter-spacing:0.05em;">Content Type</div>
              ${!isSfxSingle ? formatConfidenceBadgeHtml(draft) : ''}
            </div>
            <div class="segmented-tabs" role="tablist" aria-label="Track content type">
              <button type="button" class="segmented-tab ${!isSfxSingle ? 'is-active' : ''}" data-cur-type="music">Music</button>
              <button type="button" class="segmented-tab ${isSfxSingle ? 'is-active' : ''}" data-cur-type="sfx">SFX</button>
            </div>
          </div>

          <div style="display:flex;gap:8px;margin-bottom:14px;padding:10px;border-radius:12px;background:var(--surface-subtle);border:1px solid var(--line-soft);flex-wrap:wrap;align-items:center;">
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
            <button type="button" class="btn-pill-dark btn-sm" id="fetch-link-btn" ${isSingleEnrichRunning ? 'disabled' : ''}>${isSingleEnrichRunning ? 'Fetching...' : 'Fetch Details'}</button>
          </div>

          ${
            !editTrack && draft._songRequestNotes
              ? `<div class="song-request-handoff-note" id="curate-request-note" role="note">
                  <span class="song-request-handoff-label">Request notes:</span>
                  <span class="song-request-handoff-text">${escapeHtml(draft._songRequestNotes)}</span>
                  <button type="button" class="song-request-handoff-dismiss" id="dismiss-request-note-btn" title="Dismiss note" aria-label="Dismiss request note">×</button>
                </div>`
              : ''
          }

          <form id="curate-track-form" novalidate>
            ${(() => {
              if (isSfxSingle) return '';
              const singleVerdict =
                draft.moodVerdict ||
                (draft.sadWarning ? 'reject_sad_breakup' : draft.cautionWarning ? 'caution_mixed_tone' : '');
              const singleReason =
                draft.moodWarningReason ||
                draft.sadReason ||
                (singleVerdict === 'reject_sad_breakup'
                  ? 'Sad / Breakup lyrics detected'
                  : 'Not pure happy wedding tone — verify lyrics/theme before publishing');
              if (singleVerdict === 'reject_sad_breakup') {
                return `<div class="reject-warning-banner" id="curate-sad-warning" role="status" style="margin-bottom:12px;">
                    <strong>⛔ Rejected — Sad / Breakup Tone:</strong> ${escapeHtml(singleReason)}
                  </div>`;
              }
              if (singleVerdict === 'caution_mixed_tone' || draft.cautionWarning) {
                return `<div class="sad-warning-banner" id="curate-sad-warning" role="status" style="margin-bottom:12px;">
                    <strong>⚠ Caution — Not Pure Happy Wedding Tone:</strong> ${escapeHtml(singleReason)}
                  </div>`;
              }
              return '';
            })()}
            <div class="grid-2" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">${isSfxSingle ? 'SFX Title' : 'Track Name'}</label>
                <input class="field-input ${invalidSet.has('title') ? 'field-invalid' : ''}" id="cur-title" data-field-key="title" value="${escapeHtml(draft.title || '')}" placeholder="${isSfxSingle ? 'e.g. Analog Tape Whoosh' : 'Track title'}" />
              </div>
              <div class="field-group">
                <label class="field-label">${isSfxSingle ? 'Creator / Artist (Optional)' : 'Artist'}</label>
                <input class="field-input ${invalidSet.has('artist') ? 'field-invalid' : ''}" id="cur-artist" data-field-key="artist" value="${escapeHtml(draft.artist || '')}" placeholder="${isSfxSingle ? 'Optional creator or pack name' : 'Artist name'}" />
              </div>
            </div>

            <div class="${topFields.length >= 3 ? 'grid-3' : topFields.length === 2 ? 'grid-2' : ''}" style="gap:10px;">
              ${topFields.join('')}
            </div>

            <div class="field-group">
              <label class="field-label">Primary URL</label>
              <input class="field-input ${invalidSet.has('url') ? 'field-invalid' : ''}" id="cur-url" data-field-key="url" type="url" value="${escapeHtml(draft.url || '')}" placeholder="https://..." />
            </div>

            <div class="grid-3" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Spotify Link</label>
                <input class="field-input" id="cur-spotify" data-field-key="spotifyUrl" type="url" value="${escapeHtml(draft.spotifyUrl || '')}" placeholder="Optional" />
              </div>
              <div class="field-group">
                <label class="field-label">SoundCloud Link</label>
                <input class="field-input" id="cur-soundcloud" data-field-key="soundcloudUrl" type="url" value="${escapeHtml(draft.soundcloudUrl || '')}" placeholder="Optional" />
              </div>
              <div class="field-group">
                <label class="field-label">YouTube Link</label>
                <input class="field-input" id="cur-youtube" data-field-key="youtubeUrl" type="url" value="${escapeHtml(draft.youtubeUrl || '')}" placeholder="Optional" />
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
                <select class="field-select ${invalidSet.has('catalogStyle') ? 'field-invalid' : ''}" id="cur-catalog-style" data-field-key="catalogStyle">
                  <option value="" ${!draft.catalogStyle ? 'selected' : ''}>Not selected</option>
                  <option value="both" ${draft.catalogStyle === 'both' ? 'selected' : ''}>Both (Indian &amp; Western)</option>
                  <option value="western" ${draft.catalogStyle === 'western' ? 'selected' : ''}>Western</option>
                  <option value="south_asian" ${draft.catalogStyle === 'south_asian' ? 'selected' : ''}>Indian</option>
                </select>
              </div>
              <div class="field-group">
                <label class="field-label">Hidden Keywords (Optional)</label>
                <input class="field-input" id="cur-hidden-tags" data-field-key="hiddenTags" ${draft._hiddenTagsTouched ? 'data-touched="1"' : ''} value="${escapeHtml(Array.isArray(draft.hiddenTags) ? draft.hiddenTags.join(', ') : draft.hiddenTags || '')}" placeholder="e.g. teaser, reel, highlight, haldi, acoustic cover" />
              </div>
            </div>
            `
            }
            ${singlePublishError ? `<div class="album-card-error" id="curate-form-error" role="alert" style="margin-bottom:10px;">${escapeHtml(singlePublishError)}</div>` : ''}
            <button type="submit" id="curate-submit-btn" class="btn-pill-dark" style="${editTrack ? '' : 'width:100%;'}">${editTrack ? (isSfxSingle ? 'Save SFX Changes' : 'Save Track Changes') : isSfxSingle ? 'Publish SFX' : 'Publish Track'}</button>
          </form>`;
}

function buildDraftFromDiscoveryItem(item, tax = {}) {
  const sections = store.getFilterSections('music', { visibleOnly: true });
  const instrumentSec = sections.find(isInstrumentSection);
  const instrumentKey = instrumentSec?.key || 'custom_instrument';
  const customFilters = {};
  if (item.vocals && normalizeVocalTypeValue(item.lyrics_instrumental) !== 'Instrumental') {
    customFilters.custom_vocal_gender = item.vocals;
  }
  if (Array.isArray(item.instrument) && item.instrument.length) {
    customFilters[instrumentKey] = [...item.instrument];
  }
  const ytUrl = item.youtube_url || (getYouTubeId(item.primary_url || '') ? item.primary_url : '') || '';
  const primaryUrl = ytUrl || (!/spotify\.com/i.test(item.primary_url || '') ? item.primary_url : '') || '';
  return {
    contentType: 'music',
    fetchInputUrl: primaryUrl || item.spotify_url || '',
    _lastFetchedUrl: primaryUrl || item.spotify_url || '',
    _discoveryQueueId: item.id,
    title: item.title || '',
    artist: item.artist || '',
    source: 'YouTube',
    language: normalizeLanguages(item.language || []),
    duration: item.length || '',
    lengthBucket: '',
    url: primaryUrl,
    spotifyUrl: item.spotify_url || '',
    soundcloudUrl: '',
    youtubeUrl: ytUrl,
    sfxCategory: '',
    events: Array.isArray(item.suggested_event) ? [...item.suggested_event] : [],
    feels: Array.isArray(item.feel_mood) ? [...item.feel_mood] : [],
    genres: Array.isArray(item.genre) ? [...item.genre] : [],
    genre: Array.isArray(item.genre) ? item.genre.join(', ') : '',
    pace: item.pace_tempo || '',
    vocalType: normalizeVocalTypeValue(item.lyrics_instrumental || ''),
    era: normalizeEraValue(item.era || ''),
    _eraTouched: false,
    _autoEra: normalizeEraValue(item.era || ''),
    notes: '',
    catalogStyle: item.type_of_wedding || 'both',
    customFilters,
    hiddenTags: Array.isArray(item.hidden_keywords) ? [...item.hidden_keywords] : [],
    _hiddenTagsTouched: false,
    _autoHiddenTags: Array.isArray(item.hidden_keywords) ? [...item.hidden_keywords] : [],
    _touchedFields: [],
    moodVerdict: '',
    cautionWarning: false,
    moodWarningReason: '',
    sadWarning: false,
    sadReason: '',
    confidence: item.confidence || 'spot_check',
    tierUsed: item.tier_used || 'paid',
    estimatedCostInr: Number(item.estimated_cost_inr || 0),
    previewUrl: item.preview_url || ''
  };
}

function renderSongRequestsTab(songRequests = []) {
  const counts = countSongRequestsByStatus(songRequests);
  const visible = filterSongRequestsByStatus(songRequests, songRequestsFilter);
  const filterTabs = [
    { id: 'pending', label: `Pending (${counts.pending})` },
    { id: 'all', label: `All (${counts.all})` },
    { id: 'added', label: `Added (${counts.added})` },
    { id: 'rejected', label: `Rejected (${counts.rejected})` }
  ];
  const statusLabels = {
    pending: 'Pending',
    added: 'Added',
    rejected: 'Rejected'
  };

  return `
    <div class="card-surface song-requests-panel">
      <div class="song-requests-header">
        <div>
          <h3 style="margin:0;font-size:15px;font-weight:700;">Song Requests</h3>
          <div class="song-requests-subtitle">
            Track requests submitted by filmmakers, newest first.
          </div>
        </div>
        <div class="song-requests-toolbar">
          <div class="segmented-tabs" role="group" aria-label="Filter song requests by status">
            ${filterTabs
              .map(
                (ft) =>
                  `<button type="button" class="segmented-tab ${songRequestsFilter === ft.id ? 'is-active' : ''}" data-song-req-filter="${ft.id}">${ft.label}</button>`
              )
              .join('')}
          </div>
          <button type="button" class="btn-pill-outline btn-sm" id="refresh-song-requests-btn" ${isRefreshingSongRequests ? 'disabled' : ''}>
            ${isRefreshingSongRequests ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      ${
        visible.length === 0
          ? `<div class="song-requests-empty">
              <div class="song-requests-empty-title">
                ${
                  songRequestsFilter === 'all'
                    ? 'No song requests yet'
                    : `No ${songRequestsFilter} song requests`
                }
              </div>
              <div class="song-requests-empty-sub">
                ${
                  songRequestsFilter === 'pending' && counts.all > 0
                    ? 'All caught up. Switch to All, Added, or Rejected to view earlier requests.'
                    : 'Requests submitted from the catalog will appear here.'
                }
              </div>
            </div>`
          : `<div class="song-requests-list">
              ${visible
                .map((item) => {
                  const id = escapeHtml(item.id || '');
                  const status = normalizeSongRequestStatus(item.status);
                  const statusLabel = statusLabels[status] || 'Pending';
                  const safeUrl = safeExternalHttpUrl(item.reference_url);
                  const linkLabel = detectReferenceLinkLabel(safeUrl);
                  const isBusy = activeSongRequestActionId === item.id;
                  const metaParts = [];
                  if (item.artist) metaParts.push(escapeHtml(item.artist));
                  metaParts.push(`Submitted ${escapeHtml(formatSongRequestDate(item.created_at))}`);
                  const hasDetails = Boolean(item.notes || item.search_query);

                  return `
                    <article class="song-request-card" data-request-id="${id}">
                      <div class="song-request-card-top">
                        <div class="song-request-main">
                          <div class="song-request-title-row">
                            <strong class="song-request-title">${escapeHtml(item.title || 'Untitled')}</strong>
                            <span class="song-request-status-badge is-${status}">${statusLabel}</span>
                          </div>
                          <div class="song-request-meta">${metaParts.join(' · ')}</div>
                        </div>
                        <div class="song-request-actions">
                          ${
                            safeUrl
                              ? `<a class="btn-pill-outline btn-sm song-request-link-btn" href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(linkLabel)} ↗</a>`
                              : ''
                          }
                          ${
                            status === 'pending'
                              ? `<button type="button" class="btn-pill-outline btn-sm song-request-btn-approve" data-action="approve-song-request" data-request-id="${id}" ${isBusy ? 'disabled' : ''}>Approve</button>`
                              : ''
                          }
                          ${
                            status !== 'added'
                              ? `<button type="button" class="btn-pill-outline btn-sm song-request-btn-add" data-action="set-song-request-status" data-request-id="${id}" data-status="added" ${isBusy ? 'disabled' : ''}>Mark Added</button>`
                              : ''
                          }
                          ${
                            status !== 'rejected'
                              ? `<button type="button" class="btn-pill-outline btn-sm song-request-btn-reject" data-action="set-song-request-status" data-request-id="${id}" data-status="rejected" ${isBusy ? 'disabled' : ''}>Reject</button>`
                              : ''
                          }
                          ${
                            status !== 'pending'
                              ? `<button type="button" class="btn-pill-outline btn-sm" data-action="set-song-request-status" data-request-id="${id}" data-status="pending" ${isBusy ? 'disabled' : ''}>Reopen</button>`
                              : ''
                          }
                          <button type="button" class="btn-pill-outline btn-sm song-request-btn-delete" data-action="delete-song-request" data-request-id="${id}" title="Delete request" ${isBusy ? 'disabled' : ''}>Delete</button>
                        </div>
                      </div>
                      ${
                        hasDetails
                          ? `<div class="song-request-details">
                              ${
                                item.notes
                                  ? `<div class="song-request-detail-row">
                                      <span class="song-request-detail-label">Notes</span>
                                      <span class="song-request-detail-val">${escapeHtml(item.notes)}</span>
                                    </div>`
                                  : ''
                              }
                              ${
                                item.search_query
                                  ? `<div class="song-request-detail-row">
                                      <span class="song-request-detail-label">Searched</span>
                                      <span class="song-request-query-chip">${escapeHtml(item.search_query)}</span>
                                    </div>`
                                  : ''
                              }
                            </div>`
                          : ''
                      }
                    </article>
                  `;
                })
                .join('')}
            </div>`
      }
    </div>
  `;
}

function renderDailyDiscoveryTab(tax) {
  const queue = Array.isArray(store.state.discoveryQueue) ? store.state.discoveryQueue : [];
  const totalCost = queue.reduce((sum, it) => sum + Number(it.estimated_cost_inr || 0), 0);

  return `
    <div class="discovery-queue-wrap">
      <div class="discovery-queue-header">
        <div>
          <div style="font-weight:700;font-size:13.5px;">Daily Discovery Queue</div>
          <div style="font-size:12px;color:var(--ink-soft);margin-top:2px;">
            ${
              queue.length
                ? `${queue.length} pending AI-vetted track${queue.length === 1 ? '' : 's'} ready for review${totalCost > 0 ? ` · ~₹${totalCost.toFixed(2)} enrichment cost` : ''}.`
                : 'Fresh, positive, deduplicated wedding & indie tracks, updated daily at 02:00 UTC (7:30 AM IST).'
            }
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          ${
            queue.length > 0
              ? `<button type="button" class="btn-pill-outline btn-sm" id="dismiss-all-discovery-btn" ${isDiscoveryRunning || isDismissingAllDiscovery ? 'disabled' : ''}>
                  ${isDismissingAllDiscovery ? 'Dismissing...' : 'Dismiss All Pending'}
                </button>`
              : ''
          }
          <button type="button" class="btn-pill-dark btn-sm" id="run-discovery-now-btn" ${isDiscoveryRunning || isDismissingAllDiscovery ? 'disabled' : ''}>
            ${isDiscoveryRunning ? 'Discovering...' : 'Run Discovery Now'}
          </button>
        </div>
      </div>

      ${(() => {
        const summary = formatDiscoveryRunSummary(lastDiscoveryRunResult);
        if (!summary) return '';
        return `
          <div class="discovery-run-banner is-${escapeHtml(summary.tone)}" id="discovery-run-banner" role="status">
            <div style="min-width:0;flex:1;">
              <div style="font-weight:700;font-size:12.5px;">${escapeHtml(summary.headline)}</div>
              ${summary.detail ? `<div style="font-size:12px;margin-top:2px;opacity:0.92;">${escapeHtml(summary.detail)}</div>` : ''}
            </div>
            <button type="button" class="btn-pill-outline btn-xs" data-action="dismiss-discovery-run-banner" title="Dismiss status" aria-label="Dismiss status">×</button>
          </div>
        `;
      })()}

      ${
        queue.length === 0
          ? `<div class="discovery-empty-state">
              <div style="font-weight:600;font-size:13.5px;">No pending discovery tracks right now</div>
              <div style="font-size:12px;color:var(--ink-soft);margin-top:4px;">Click "Run Discovery Now" to generate a fresh batch of up to 10 positive tracks across rotated lanes.</div>
            </div>`
          : `<div class="discovery-card-list">
              ${queue
                .map((item) => {
                  const langs = Array.isArray(item.language) ? item.language.filter(Boolean).join(', ') : '';
                  const events = Array.isArray(item.suggested_event) ? item.suggested_event.filter(Boolean).join(', ') : '';
                  const feels = Array.isArray(item.feel_mood) ? item.feel_mood.filter(Boolean).join(', ') : '';
                  const genres = Array.isArray(item.genre) ? item.genre.filter(Boolean).join(', ') : '';
                  const conf = item.confidence === 'verified' ? 'verified' : 'spot_check';
                  const confLabel = conf === 'verified' ? 'Verified' : 'Spot-check';
                  const costVal = Number(item.estimated_cost_inr || 0);
                  const isBusy = activeDiscoveryActionId === item.id;
                  const previewId = `__preview_discovery_${item.id}`;
                  const isCardTrack = store.state.nowPlayingTrackId === previewId;
                  const isCardPlaying = isCardTrack && !store.state.nowPlayingPaused;
                  const hasPlayableUrl = Boolean(buildDiscoveryPlayerTrack(item));
                  return `
                    <article class="discovery-card ${isCardPlaying ? 'is-playing' : ''}" data-discovery-id="${escapeHtml(item.id)}" data-preview-id="${escapeHtml(previewId)}">
                      <div class="discovery-card-top">
                        <div style="min-width:0;flex:1;">
                          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                            <strong style="font-size:14px;">${escapeHtml(item.title || 'Untitled')}</strong>
                            <span class="enrich-confidence-badge is-${conf}">${confLabel}</span>
                            ${item.discovery_lane ? `<span class="discovery-lane-chip">${escapeHtml(item.discovery_lane)}</span>` : ''}
                            ${costVal > 0 ? `<span class="discovery-cost-chip">~₹${costVal.toFixed(2)}</span>` : ''}
                          </div>
                          <div style="font-size:12.5px;color:var(--ink-soft);margin-top:3px;">
                            ${escapeHtml(item.artist || 'Unknown artist')}${item.length ? ` · ${escapeHtml(item.length)}` : ''}${item.release_date ? ` · Released ${escapeHtml(item.release_date)}` : item.era ? ` · ${escapeHtml(item.era)}` : ''}
                          </div>
                          ${item.discovery_reason ? `<div class="discovery-reason-line">${escapeHtml(item.discovery_reason)}</div>` : ''}
                        </div>
                        <div class="discovery-card-actions">
                          <button type="button" class="btn-pill-outline btn-sm discovery-preview-btn ${isCardPlaying ? 'is-playing' : ''}" data-action="play-discovery-track" data-discovery-id="${escapeHtml(item.id)}" ${hasPlayableUrl ? '' : 'disabled'} title="${hasPlayableUrl ? (isCardPlaying ? 'Pause' : 'Play in Now Playing') : 'No playable URL available'}" aria-pressed="${isCardPlaying ? 'true' : 'false'}" style="display:inline-flex;align-items:center;gap:5px;">
                            ${isCardPlaying ? icons.pause : icons.play} <span>${isCardPlaying ? 'Pause' : 'Play'}</span>
                          </button>
                          ${
                            item.spotify_url
                              ? `<a class="btn-pill-outline btn-sm discovery-link-btn" href="${escapeHtml(item.spotify_url)}" target="_blank" rel="noopener noreferrer" title="Open on Spotify" style="display:inline-flex;align-items:center;gap:5px;"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.58 14.42a.62.62 0 0 1-.86.2c-2.36-1.44-5.33-1.77-8.83-.97a.63.63 0 1 1-.28-1.22c3.82-.87 7.1-.5 9.76 1.13a.62.62 0 0 1 .21.86Zm1.22-2.72a.78.78 0 0 1-1.07.26c-2.7-1.66-6.82-2.14-10.01-1.17a.78.78 0 1 1-.46-1.5c3.64-1.1 8.17-.57 11.28 1.34a.78.78 0 0 1 .26 1.07Zm.1-2.83c-3.24-1.92-8.58-2.1-11.67-1.16a.94.94 0 1 1-.55-1.8c3.55-1.08 9.45-.87 13.18 1.34a.94.94 0 0 1-.96 1.62Z"/></svg><span>Spotify</span></a>`
                              : ''
                          }
                          ${
                            item.youtube_url
                              ? `<a class="btn-pill-outline btn-sm discovery-link-btn" href="${escapeHtml(item.youtube_url)}" target="_blank" rel="noopener noreferrer" title="Open on YouTube" style="display:inline-flex;align-items:center;gap:5px;"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.58 7.19a2.75 2.75 0 0 0-1.94-1.95C17.93 4.75 12 4.75 12 4.75s-5.93 0-7.64.49A2.75 2.75 0 0 0 2.42 7.2 28.8 28.8 0 0 0 2 12a28.8 28.8 0 0 0 .42 4.81 2.75 2.75 0 0 0 1.94 1.95c1.71.49 7.64.49 7.64.49s5.93 0 7.64-.49a2.75 2.75 0 0 0 1.94-1.95A28.8 28.8 0 0 0 22 12a28.8 28.8 0 0 0-.42-4.81ZM10 15.05V8.95L15.27 12 10 15.05Z"/></svg><span>YouTube</span></a>`
                              : ''
                          }
                          <button type="button" class="btn-pill-dark btn-sm" data-action="review-discovery" data-discovery-id="${escapeHtml(item.id)}" ${isBusy ? 'disabled' : ''}>Review &amp; Edit</button>
                          <button type="button" class="btn-pill-outline btn-sm" data-action="dismiss-discovery" data-discovery-id="${escapeHtml(item.id)}" ${isBusy ? 'disabled' : ''}>${isBusy ? 'Dismissing...' : 'Dismiss'}</button>
                        </div>
                      </div>
                      <div class="discovery-meta-pills">
                        ${langs ? `<span class="discovery-meta-pill"><strong>Lang:</strong> ${escapeHtml(langs)}</span>` : ''}
                        ${events ? `<span class="discovery-meta-pill"><strong>Event:</strong> ${escapeHtml(events)}</span>` : ''}
                        ${feels ? `<span class="discovery-meta-pill"><strong>Mood:</strong> ${escapeHtml(feels)}</span>` : ''}
                        ${genres ? `<span class="discovery-meta-pill"><strong>Genre:</strong> ${escapeHtml(genres)}</span>` : ''}
                        ${item.pace_tempo ? `<span class="discovery-meta-pill"><strong>Tempo:</strong> ${escapeHtml(item.pace_tempo)}</span>` : ''}
                      </div>
                    </article>
                  `;
                })
                .join('')}
            </div>`
      }
    </div>
  `;
}

function renderTracksTab(editTrack, tracks, tax) {
  const draft = singleDraft || editTrack || {};
  const isSfxSingle = draft.contentType === 'sfx';
  const pendingDiscoveryCount = Array.isArray(store.state.discoveryQueue) ? store.state.discoveryQueue.length : 0;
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
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <div class="segmented-tabs enrich-tier-tabs" role="group" aria-label="AI enrichment tier" title="Free uses standard Gemini quota; Paid enables Gemini 3.8 Flash + Search grounding">
                <button type="button" class="segmented-tab ${enrichTier !== 'paid' ? 'is-active' : ''}" data-enrich-tier="free">Free</button>
                <button type="button" class="segmented-tab ${enrichTier === 'paid' ? 'is-active' : ''}" data-enrich-tier="paid">Paid</button>
              </div>
              <div class="segmented-tabs">
                <button type="button" class="segmented-tab ${importMode === 'single' ? 'is-active' : ''}" data-imp-mode="single">Single Track</button>
                <button type="button" class="segmented-tab ${importMode === 'batch' ? 'is-active' : ''}" data-imp-mode="batch">Album / Links</button>
                <button type="button" class="segmented-tab ${importMode === 'csv' ? 'is-active' : ''}" data-imp-mode="csv">CSV Upload</button>
                <button type="button" class="segmented-tab ${importMode === 'discovery' ? 'is-active' : ''}" data-imp-mode="discovery">Daily Discovery${pendingDiscoveryCount ? ` (${pendingDiscoveryCount})` : ''}</button>
              </div>
            </div>`
          }
        </div>

        ${
          !editTrack && importMode === 'csv'
            ? `
          <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:14px;border-radius:12px;background:var(--surface-subtle);border:1px solid var(--line-soft);">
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
              <button type="button" class="btn-pill-dark btn-sm" id="fetch-batch-btn" ${isBatchEnrichRunning ? 'disabled' : ''}>${
                isBatchEnrichRunning && batchEnrichProgress?.mode === 'batch'
                  ? `Fetching ${batchEnrichProgress.done} / ${batchEnrichProgress.total}...`
                  : 'Fetch All Tracks'
              }</button>
            </div>
          </div>
          ${renderAlbumLinksBatchTable(tax)}
          `
            : !editTrack && importMode === 'discovery'
            ? renderDailyDiscoveryTab(tax)
            : renderSingleTrackFormHtml({ draft, tax, editTrack, isSfxSingle })
        }
      </div>

      <div class="card-surface">
        <div class="section-header" style="margin-bottom:12px;flex-wrap:wrap;gap:10px;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <h3 style="margin:0;font-size:15px;font-weight:700;" id="admin-tracks-heading">
              ${
                adminTrackFilterMode === 'needs_year_review'
                  ? `Needs Year Review (${getFilteredAdminTracks(tracks).length}${adminTrackQuery.trim() ? ` of ${tracks.filter(isTrackNeedsYearReview).length}` : ''})`
                  : `Manage &amp; Edit Catalogue Tracks (${getFilteredAdminTracks(tracks).length}${adminTrackQuery.trim() ? ` of ${tracks.length}` : ''})`
              }
            </h3>
            <div class="segmented-tabs" style="transform:scale(0.92);transform-origin:left center;">
              <button type="button" class="segmented-tab ${adminTrackFilterMode === 'all' ? 'is-active' : ''}" id="admin-filter-all-btn">All Tracks (${tracks.length})</button>
              <button type="button" class="segmented-tab ${adminTrackFilterMode === 'needs_year_review' ? 'is-active' : ''}" id="admin-filter-year-review-btn">Needs Year Review (${tracks.filter(isTrackNeedsYearReview).length})</button>
            </div>
          </div>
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
    style === 'south_asian' ? 'Indian' : style === 'western' ? 'Western' : 'Both';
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
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:12px;background:var(--surface-subtle);border:1px solid ${editingPrebuiltId === pl.id ? 'var(--ink)' : 'var(--line-soft)'};">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                <img src="${escapeHtml(pl.thumbnail || '/assets/thumbnails/ev-teaser.jpg')}" alt="" loading="lazy" decoding="async" style="width:36px;height:36px;border-radius:8px;object-fit:cover;flex-shrink:0;" />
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
                <option value="south_asian" ${editPrebuilt?.catalogStyle === 'south_asian' ? 'selected' : ''}>Indian</option>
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
  const editEv = editingEventKey
    ? allEvents.find(
        (ev) => ev.id === editingEventKey.id && (ev.catalogStyle || 'both') === editingEventKey.catalogStyle
      )
    : null;
  const focusBadgeText = (style) =>
    style === 'south_asian' ? 'INDIAN' : style === 'western' ? 'WESTERN' : 'BOTH';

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
            <button type="button" class="segmented-tab ${eventFocusTab === 'south_asian' ? 'is-active' : ''}" data-ev-focus-tab="south_asian">Indian (${countByFocus.south_asian})</button>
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
                    const isEditingThis =
                      editingEventKey &&
                      editingEventKey.id === ev.id &&
                      editingEventKey.catalogStyle === evStyle;
                    return `
            <div class="dnd-item dnd-event-row open-list-row" draggable="true" data-dnd-event-id="${escapeHtml(ev.id)}" data-dnd-event-style="${escapeHtml(evStyle)}" style="padding:8px 8px;${isEditingThis ? 'background:var(--accent-soft);border-radius:6px;' : ''}">
              <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
                <span class="dnd-grip" title="Drag to reorder" aria-hidden="true">⋮⋮</span>
                <img src="${escapeHtml(ev.thumbnail || '/assets/thumbnails/ev-teaser.jpg')}" alt="" loading="lazy" decoding="async" style="width:32px;height:32px;border-radius:6px;object-fit:cover;flex-shrink:0;" />
                <div style="min-width:0;">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span style="font-size:13px;font-weight:700;">${visIdx + 1}. ${escapeHtml(ev.id)}</span>
                    <span class="mini-tag">${escapeHtml(focusBadgeText(evStyle))}</span>
                  </div>
                  ${ev.subtitle ? `<div style="font-size:11px;color:var(--ink-soft);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(ev.subtitle)}</div>` : ''}
                </div>
              </div>
              <div style="display:flex;gap:4px;align-items:center;flex-shrink:0;">
                <button type="button" class="btn-pill-outline btn-sm edit-event-btn" data-event-id="${escapeHtml(ev.id)}" data-event-style="${escapeHtml(evStyle)}">${icons.edit} Edit</button>
                <button type="button" class="btn-pill-outline btn-sm remove-event-btn" data-event-id="${escapeHtml(ev.id)}" data-event-style="${escapeHtml(evStyle)}" style="color:var(--danger);">✕</button>
              </div>
            </div>
          `;
                  })
                  .join('')
          }
        </div>
        <form id="add-event-form" style="border-top:1px solid var(--line-soft);padding-top:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <span style="font-size:12.5px;font-weight:700;">${editEv ? `Edit Event: ${escapeHtml(editEv.id)} (${escapeHtml(focusBadgeText(editEv.catalogStyle || 'both'))})` : 'Add Wedding Event Card'}</span>
            ${editEv ? `<button type="button" class="btn-pill-outline btn-sm" id="cancel-edit-event">Cancel Edit</button>` : ''}
          </div>
          ${eventFormError ? `<div class="alert-banner alert-banner--danger" id="event-form-error" style="margin-bottom:10px;padding:8px 12px;font-size:12.5px;">${escapeHtml(eventFormError)}</div>` : ''}
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <input class="field-input" id="new-ev-name" value="${escapeHtml(editEv?.id || '')}" placeholder="Event name (e.g. Roka)" style="flex:1;min-width:140px;" required />
            <input class="field-input" id="new-ev-sub" value="${escapeHtml(editEv?.subtitle || '')}" placeholder="Short subtitle" style="flex:1.2;min-width:150px;" />
            <select class="field-select" id="new-ev-focus" style="width:auto;" title="Wedding Focus">
              <option value="both" ${(editEv?.catalogStyle || (eventFocusTab !== 'all' ? eventFocusTab : 'both')) === 'both' ? 'selected' : ''}>Both</option>
              <option value="western" ${(editEv?.catalogStyle || (eventFocusTab !== 'all' ? eventFocusTab : 'both')) === 'western' ? 'selected' : ''}>Western</option>
              <option value="south_asian" ${(editEv?.catalogStyle || (eventFocusTab !== 'all' ? eventFocusTab : 'both')) === 'south_asian' ? 'selected' : ''}>Indian</option>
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
          .map((sec, secIdx) => {
            const composite = `${sec.contentType}:${sec.key}`;
            const isRenaming = editingSectionKey === composite;
            const items = sec.key === 'event' && sec.contentType === 'music' ? getUniqueEventOptions(tax) : sec.options || [];
            const isFirst = secIdx === 0;
            const isLast = secIdx === sections.length - 1;
            return `
              <div class="card-surface dnd-filter-section-card" draggable="${isRenaming ? 'false' : 'true'}" data-dnd-sec-type="${escapeHtml(sec.contentType)}" data-dnd-sec-key="${escapeHtml(sec.key)}" data-filter-section-card="${escapeHtml(composite)}" style="${!sec.isVisible ? 'opacity:0.74;' : ''}">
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
                      <span class="dnd-grip dnd-sec-grip" title="Drag to reorder filter section" aria-hidden="true">⋮⋮</span>
                      <span class="mini-tag" style="font-variant-numeric:tabular-nums;">#${secIdx + 1}</span>
                      <h4 style="margin:0;font-size:14px;font-weight:700;">${escapeHtml(sec.label)}</h4>
                      <span class="mini-tag">${sec.isBuiltin ? 'Built-in' : 'Custom'}</span>
                      ${!sec.isVisible ? `<span class="mini-tag" style="color:var(--danger);">Hidden</span>` : ''}
                    </div>
                    <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
                      <button type="button" class="btn-pill-outline btn-sm move-sec-up-btn" data-sec-type="${escapeHtml(sec.contentType)}" data-sec-key="${escapeHtml(sec.key)}" title="Move filter section up" ${isFirst ? 'disabled' : ''}>↑</button>
                      <button type="button" class="btn-pill-outline btn-sm move-sec-down-btn" data-sec-type="${escapeHtml(sec.contentType)}" data-sec-key="${escapeHtml(sec.key)}" title="Move filter section down" ${isLast ? 'disabled' : ''}>↓</button>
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
                    <div class="dnd-item dnd-tax-row open-list-row" ${isEvent ? '' : 'draggable="true"'} data-dnd-sec-type="${escapeHtml(sec.contentType)}" data-dnd-tax-key="${escapeHtml(sec.key)}" data-dnd-tax-idx="${idx}" style="padding:6px 8px;font-size:12.5px;">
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
          <div class="open-list-row" style="padding:10px 6px;">
            <div>
              <div style="font-weight:600;font-size:13.5px;">${escapeHtml(m.name)} <span class="inline-meta-muted">· ${m.role === 'wedhub_admin' ? 'WedHub Admin' : 'WedHub Team'}</span></div>
              <div class="inline-meta-muted">${escapeHtml(m.email)}</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              ${
                m.status === 'Active'
                  ? `<span class="mini-tag mini-tag--status-success">Joined</span>`
                  : isAdmin
                  ? `<button type="button" class="btn-pill-outline btn-sm copy-cur-invite-btn" data-email="${escapeHtml(m.email)}" data-role="${escapeHtml(m.role)}">${icons.copy} Invite Link</button>`
                  : `<span class="mini-tag mini-tag--status-warn">Pending</span>`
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
    const isCsvMode = importMode === 'csv';
    const targetArr = isCsvMode ? csvItems : batchItems;
    const prev = targetArr[idx];
    if (!prev) return;
    const hiddenTagsVal = (row.querySelector('.b-hidden-tags')?.value || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const customFilters = collectCustomFiltersFromContainer(row, prev.customFilters);

    const elOrPrev = (sel, fallbackVal = '') => {
      const el = row.querySelector(sel);
      return el ? el.value : fallbackVal;
    };
    const langVals = readRowChecklistValues(row, 'language');
    const eventVals = readRowChecklistValues(row, 'event');
    const feelVals = readRowChecklistValues(row, 'feel');
    const genreVals = readRowChecklistValues(row, 'genre');
    const eraEl = row.querySelector('.b-era');
    const yearEl = row.querySelector('.b-release-year');
    const hiddenEl = row.querySelector('.b-hidden-tags');

    const nextLanguages = langVals !== null ? langVals : normalizeLanguages(prev.language);
    const nextEvents = eventVals !== null ? eventVals : splitMultiValue(prev.events?.length ? prev.events : prev.event);
    const nextFeels = feelVals !== null ? feelVals : splitMultiValue(prev.feels?.length ? prev.feels : prev.feel);
    const nextGenres = genreVals !== null ? genreVals : splitMultiValue(prev.genres?.length ? prev.genres : prev.genre);

    const nextVocalType = normalizeVocalTypeValue(elOrPrev('.b-vocal', prev.vocalType || ''));
    if (nextVocalType === 'Instrumental' || /^n\/?a$/i.test(String(customFilters.custom_vocal_gender || ''))) {
      delete customFilters.custom_vocal_gender;
    }

    targetArr[idx] = {
      ...prev,
      selected: Boolean(row.querySelector('.batch-check')?.checked),
      title: row.querySelector('.b-title')?.value.trim() || '',
      artist: row.querySelector('.b-artist')?.value.trim() || '',
      duration: row.querySelector('.b-duration')?.value.trim() || '',
      source: elOrPrev('.b-source', prev.source || ''),
      language: nextLanguages,
      url: row.querySelector('.b-url')?.value.trim() || '',
      spotifyUrl: row.querySelector('.b-spotify')?.value.trim() || '',
      soundcloudUrl: row.querySelector('.b-soundcloud')?.value.trim() || '',
      youtubeUrl: row.querySelector('.b-youtube')?.value.trim() || '',
      event: nextEvents[0] || '',
      events: nextEvents,
      feel: nextFeels[0] || '',
      feels: nextFeels,
      genre: nextGenres.join(', '),
      genres: nextGenres,
      pace: elOrPrev('.b-pace', prev.pace || ''),
      vocalType: nextVocalType,
      era: eraEl ? normalizeEraValue(eraEl.value) : normalizeEraValue(prev.era || ''),
      _eraTouched: prev._eraTouched || eraEl?.dataset.touched === '1',
      releaseYear: yearEl ? (parseReleaseYearInt(yearEl.value) || null) : parseReleaseYearInt(prev.releaseYear),
      _yearTouched: prev._yearTouched || yearEl?.dataset.touched === '1',
      releaseYearSource: prev.releaseYearSource || null,
      yearStatus: prev.yearStatus || null,
      spotifyYear: parseReleaseYearInt(prev.spotifyYear),
      spotifyAlbumType: prev.spotifyAlbumType || null,
      musicbrainzYear: parseReleaseYearInt(prev.musicbrainzYear),
      itunesYear: parseReleaseYearInt(prev.itunesYear),
      sfxCategory: elOrPrev('.b-sfx-category', prev.sfxCategory || ''),
      notes: row.querySelector('.b-notes')?.value || '',
      catalogStyle: elOrPrev('.b-style', prev.catalogStyle || ''),
      customFilters,
      hiddenTags: hiddenTagsVal,
      _hiddenTagsTouched: prev._hiddenTagsTouched || hiddenEl?.dataset.touched === '1',
      _touchedFields: Array.isArray(prev._touchedFields) ? [...prev._touchedFields] : [],
      moodVerdict: prev.moodVerdict || '',
      cautionWarning: Boolean(prev.cautionWarning),
      moodWarningReason: prev.moodWarningReason || prev.sadReason || '',
      sadWarning: Boolean(prev.sadWarning),
      sadReason: prev.sadReason || '',
      lengthBucket: prev.lengthBucket || '',
      previewUrl: prev.previewUrl || ''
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
  const nextEvents = hasEl('cur-event') ? readSingleChecklistValues('cur-event') : splitMultiValue(fallback.events);
  const nextFeels = hasEl('cur-feel') ? readSingleChecklistValues('cur-feel') : splitMultiValue(fallback.feels);
  const nextGenres = hasEl('cur-genre')
    ? readSingleChecklistValues('cur-genre')
    : splitMultiValue(fallback.genres?.length ? fallback.genres : fallback.genre);
  const nextVocalType = normalizeVocalTypeValue(
    hasEl('cur-vocal') ? val('cur-vocal') : fallback.vocalType || ''
  );
  const nextCustomFilters = collectCustomFiltersFromForm(fallback.customFilters);
  if (
    contentType !== 'sfx' &&
    (nextVocalType === 'Instrumental' || /^n\/?a$/i.test(String(nextCustomFilters.custom_vocal_gender || '')))
  ) {
    delete nextCustomFilters.custom_vocal_gender;
  }
  return {
    contentType,
    fetchInputUrl: val('fetch-link-input').trim(),
    title: val('cur-title'),
    artist: val('cur-artist'),
    source: hasEl('cur-source') ? val('cur-source') : fallback.source || '',
    language: hasEl('cur-lang') ? readSingleChecklistValues('cur-lang') : normalizeLanguages(fallback.language),
    duration: val('cur-duration'),
    url: val('cur-url'),
    spotifyUrl: val('cur-spotify'),
    soundcloudUrl: val('cur-soundcloud'),
    youtubeUrl: val('cur-youtube'),
    sfxCategory: hasEl('cur-sfx-category') ? val('cur-sfx-category') : fallback.sfxCategory || '',
    events: nextEvents,
    feels: nextFeels,
    genres: nextGenres,
    genre: nextGenres.join(', '),
    pace: hasEl('cur-pace') ? val('cur-pace') : fallback.pace || '',
    vocalType: nextVocalType,
    era: hasEl('cur-era') ? normalizeEraValue(val('cur-era')) : normalizeEraValue(fallback.era || ''),
    _eraTouched: Boolean(document.getElementById('cur-era')?.dataset.touched === '1' || fallback._eraTouched),
    _autoEra: fallback._autoEra || '',
    releaseYear: hasEl('cur-release-year') ? (parseReleaseYearInt(val('cur-release-year')) || null) : parseReleaseYearInt(fallback.releaseYear),
    _yearTouched: Boolean(document.getElementById('cur-release-year')?.dataset.touched === '1' || fallback._yearTouched),
    releaseYearSource: fallback.releaseYearSource || null,
    yearStatus: fallback.yearStatus || null,
    spotifyYear: parseReleaseYearInt(fallback.spotifyYear),
    spotifyAlbumType: fallback.spotifyAlbumType || null,
    musicbrainzYear: parseReleaseYearInt(fallback.musicbrainzYear),
    itunesYear: parseReleaseYearInt(fallback.itunesYear),
    notes: val('cur-notes'),
    catalogStyle: hasEl('cur-catalog-style') ? val('cur-catalog-style') : fallback.catalogStyle || '',
    customFilters: nextCustomFilters,
    hiddenTags: val('cur-hidden-tags')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    _hiddenTagsTouched: Boolean(document.getElementById('cur-hidden-tags')?.dataset.touched === '1' || fallback._hiddenTagsTouched),
    _autoHiddenTags: Array.isArray(fallback._autoHiddenTags) ? fallback._autoHiddenTags : [],
    _touchedFields: Array.isArray(fallback._touchedFields) ? [...fallback._touchedFields] : [],
    moodVerdict: fallback.moodVerdict || '',
    cautionWarning: Boolean(fallback.cautionWarning),
    moodWarningReason: fallback.moodWarningReason || fallback.sadReason || '',
    sadWarning: Boolean(fallback.sadWarning),
    sadReason: fallback.sadReason || '',
    confidence: fallback.confidence || '',
    signals: fallback.signals || null,
    tierUsed: fallback.tierUsed || '',
    estimatedCostInr: Number(fallback.estimatedCostInr || 0),
    _lastFetchedUrl: fallback._lastFetchedUrl || '',
    _discoveryQueueId: fallback._discoveryQueueId || '',
    _songRequestNotes: fallback._songRequestNotes || '',
    lengthBucket: fallback.lengthBucket || '',
    previewUrl: fallback.previewUrl || ''
  };
}

function syncSingleChecklistDom(dd, selectedValues = []) {
  if (!dd) return;
  const emptyLabel = dd.dataset.emptyLabel || 'Not selected';
  const cleanVals = normalizeMultiArr(selectedValues);
  const selectedLower = new Set(cleanVals.map((v) => v.toLowerCase()));
  dd.querySelectorAll('.multi-checklist-checkbox').forEach((chk) => {
    const checked = selectedLower.has(String(chk.value || '').trim().toLowerCase());
    chk.checked = checked;
    chk.closest('.multi-checklist-item')?.classList.toggle('is-checked', checked);
  });
  const textEl = dd.querySelector('.multi-checklist-trigger-text');
  if (textEl) textEl.textContent = formatMultiChecklistSummary(cleanVals, emptyLabel);
  const triggerEl = dd.querySelector('.multi-checklist-trigger');
  if (triggerEl) {
    triggerEl.classList.toggle('has-selection', cleanVals.length > 0);
    triggerEl.title = cleanVals.join(', ') || emptyLabel;
  }
  const countEl = dd.querySelector('.multi-checklist-count');
  if (countEl) countEl.textContent = `${cleanVals.length} selected`;
  dd.dispatchEvent(new Event('change', { bubbles: true }));
}

function syncSingleTrackDomControlsFromDraft(draft = {}) {
  if (typeof document === 'undefined') return;
  const form = document.getElementById('curate-track-form');
  if (!form) return;

  suppressSingleTouched = true;
  try {
    const setFieldVal = (selector, val) => {
      const el = typeof selector === 'string' && selector.startsWith('#')
        ? document.getElementById(selector.slice(1))
        : form.querySelector(selector);
      if (!el) return;
      const next = String(val ?? '');
      if (el.value !== next) {
        el.value = next;
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };

    setFieldVal('#fetch-link-input', draft.fetchInputUrl || draft.url || '');
    setFieldVal('#cur-title', draft.title || '');
    setFieldVal('#cur-artist', draft.artist || '');
    setFieldVal('#cur-duration', draft.duration || '');
    setFieldVal('#cur-length-bucket', draft.lengthBucket || '');
    setFieldVal('#cur-url', draft.url || '');
    setFieldVal('#cur-source', draft.source || '');
    setFieldVal('#cur-youtube', draft.youtubeUrl || '');
    setFieldVal('#cur-spotify', draft.spotifyUrl || '');
    setFieldVal('#cur-soundcloud', draft.soundcloudUrl || '');
    setFieldVal('#cur-era', draft.era || '');
    setFieldVal('#cur-release-year', parseReleaseYearInt(draft.releaseYear) || '');
    setFieldVal('#cur-vocal', draft.vocalType || '');
    setFieldVal('#cur-pace', draft.pace || '');
    setFieldVal('#cur-catalog-style', draft.catalogStyle || '');
    setFieldVal(
      '#cur-hidden-tags',
      Array.isArray(draft.hiddenTags) ? draft.hiddenTags.join(', ') : draft.hiddenTags || ''
    );

    const vocalsEl = form.querySelector('select[data-custom-filter-key="custom_vocal_gender"]');
    if (vocalsEl) {
      const isInst = normalizeVocalTypeValue(draft.vocalType || '') === 'Instrumental';
      vocalsEl.value = isInst ? '' : draft.customFilters?.custom_vocal_gender || '';
      syncVocalsControlState(draft.vocalType || '', vocalsEl);
      vocalsEl.dispatchEvent(new Event('change', { bubbles: true }));
    }

    syncSingleChecklistDom(document.getElementById('cur-lang'), normalizeLanguages(draft.language));
    syncSingleChecklistDom(document.getElementById('cur-event'), draft.events || []);
    syncSingleChecklistDom(document.getElementById('cur-feel'), draft.feels || []);
    syncSingleChecklistDom(document.getElementById('cur-genre'), draft.genres || []);

    form.querySelectorAll('.multi-checklist-dropdown[data-custom-filter-key]').forEach((dd) => {
      const key = dd.dataset.customFilterKey;
      if (!key) return;
      syncSingleChecklistDom(dd, draft.customFilters?.[key] || []);
    });
  } finally {
    suppressSingleTouched = false;
  }
}

function buildResetSingleDraft(nextFetchUrl = '', contentType = 'music') {
  return {
    contentType: contentType === 'sfx' ? 'sfx' : 'music',
    fetchInputUrl: String(nextFetchUrl || '').trim(),
    _lastFetchedUrl: '',
    title: '',
    artist: '',
    source: '',
    language: [],
    duration: '',
    lengthBucket: '',
    url: '',
    spotifyUrl: '',
    soundcloudUrl: '',
    youtubeUrl: '',
    sfxCategory: '',
    events: [],
    feels: [],
    genres: [],
    genre: '',
    pace: '',
    vocalType: '',
    era: '',
    _eraTouched: false,
    _autoEra: '',
    releaseYear: null,
    _yearTouched: false,
    releaseYearSource: null,
    yearStatus: null,
    spotifyYear: null,
    spotifyAlbumType: null,
    musicbrainzYear: null,
    itunesYear: null,
    notes: '',
    catalogStyle: '',
    customFilters: {},
    hiddenTags: [],
    _hiddenTagsTouched: false,
    _autoHiddenTags: [],
    _touchedFields: [],
    moodVerdict: '',
    cautionWarning: false,
    moodWarningReason: '',
    sadWarning: false,
    sadReason: '',
    confidence: '',
    signals: null,
    tierUsed: '',
    estimatedCostInr: 0,
    _discoveryQueueId: '',
    _songRequestNotes: '',
    previewUrl: ''
  };
}

function resetSingleFormStateForUrl(nextFetchUrl = '') {
  const activeType =
    singleDraft?.contentType ||
    document.querySelector('[data-cur-type].is-active')?.dataset?.curType ||
    'music';
  singleDraft = buildResetSingleDraft(nextFetchUrl, activeType);
  singleInvalidKeys = new Set();
  singlePublishError = '';
  document.getElementById('curate-form-error')?.remove();

  const eraEl = document.getElementById('cur-era');
  if (eraEl) delete eraEl.dataset.touched;
  const yearEl = document.getElementById('cur-release-year');
  if (yearEl) delete yearEl.dataset.touched;
  const hiddenEl = document.getElementById('cur-hidden-tags');
  if (hiddenEl) delete hiddenEl.dataset.touched;

  document
    .querySelectorAll('#curate-track-form .field-invalid')
    .forEach((el) => el.classList.remove('field-invalid'));

  syncSingleTrackDomControlsFromDraft(singleDraft);
  return singleDraft;
}

async function fetchAndApplySingleTrackMeta(url, { fallbackTitle = '', quiet = false } = {}) {
  if (isSingleEnrichRunning) return;
  const rawUrl = String(url || '').trim();
  const cleanUrl = normalizeMediaUrl(rawUrl) || rawUrl;
  let base = snapshotSingleForm();
  if (!cleanUrl && !base.title?.trim()) {
    if (!quiet) store.toast('Paste a SoundCloud, YouTube, or Spotify link first.');
    return;
  }

  if (!editingTrackId && cleanUrl) {
    const prevLoadedUrl = normalizeMediaUrl(
      singleDraft?._lastFetchedUrl || base.url || base.youtubeUrl || base.spotifyUrl || base.soundcloudUrl || ''
    );
    if (prevLoadedUrl && cleanUrl !== prevLoadedUrl) {
      base = resetSingleFormStateForUrl(cleanUrl);
    }
  }

  const fetchInputEl = document.getElementById('fetch-link-input');
  if (fetchInputEl && cleanUrl && fetchInputEl.value.trim() !== cleanUrl) {
    fetchInputEl.value = cleanUrl;
  }

  const tax = store.state.taxonomies || {};
  isSingleEnrichRunning = true;
  const fetchBtn = document.getElementById('fetch-link-btn');
  if (fetchBtn) {
    fetchBtn.disabled = true;
    fetchBtn.textContent = 'Fetching...';
  }

  try {
    if (base.contentType === 'sfx') {
      if (!quiet) store.toast('Fetching SFX details...');
      const meta = await fetchTrackMetadata(cleanUrl);
      if (meta.error) {
        store.toast(meta.error);
        return;
      }
      singleInvalidKeys = new Set();
      singlePublishError = '';
      singleDraft = {
        ...base,
        fetchInputUrl: cleanUrl,
        _lastFetchedUrl: cleanUrl,
        source: base.source || meta.source || '',
        url: meta.url || cleanUrl,
        title: meta.title || base.title || fallbackTitle || '',
        artist: meta.artist ?? base.artist,
        duration: meta.duration ?? base.duration,
        spotifyUrl: meta.source === 'Spotify' ? meta.url || cleanUrl : base.spotifyUrl,
        soundcloudUrl: meta.source === 'SoundCloud' ? meta.url || cleanUrl : base.soundcloudUrl,
        youtubeUrl: meta.source === 'YouTube' ? meta.url || cleanUrl : base.youtubeUrl
      };
      if (!quiet) {
        store.toast(meta.title ? `Fetched "${meta.title}".` : `Detected ${meta.source} link.`);
      }
      if (!editingTrackId && store.state.currentRoute === 'admin') writeStoredAdminDrafts();
      store.notify();
      return;
    }

    if (!quiet) store.toast('Enriching track metadata...');
    const seedPayload = {
      url: cleanUrl,
      youtubeUrl: base.youtubeUrl || '',
      spotifyUrl: base.spotifyUrl || '',
      soundcloudUrl: base.soundcloudUrl || '',
      title: base.title || fallbackTitle || '',
      artist: base.artist || '',
      duration: base.duration || ''
    };

    // Pre-fetch YouTube Data API / SoundCloud oEmbed metadata via Supabase Edge Function when missing duration or title
    if (cleanUrl && /(?:soundcloud\.com|youtube\.com|youtu\.be)/i.test(cleanUrl) && (!seedPayload.title || !seedPayload.duration)) {
      try {
        const edgeMeta = await fetchTrackMetadata(cleanUrl);
        if (edgeMeta?.title && !seedPayload.title) seedPayload.title = edgeMeta.title;
        if (
          edgeMeta?.artist &&
          !seedPayload.artist &&
          !/^(?:release|various\s*artists?|auto-?generated|topic|music|unknown)$/i.test(
            String(edgeMeta.artist).replace(/\s*-\s*topic$/i, '').trim()
          )
        ) {
          seedPayload.artist = edgeMeta.artist;
        }
        if (edgeMeta?.duration && !seedPayload.duration) seedPayload.duration = edgeMeta.duration;
        if (edgeMeta?.era && !seedPayload.era) seedPayload.era = edgeMeta.era;
      } catch {
        // Non-fatal
      }
    }

    const enrichRes = await requestTrackEnrichment(seedPayload, tax);
    if (enrichRes?.timings) {
      console.info('[WedHub Enrich Timings]', {
        title: enrichRes.track?.title || seedPayload.title || '',
        tier: enrichRes.tierUsed,
        groundingUsed: enrichRes.groundingUsed,
        spotifyStatus: enrichRes.spotifyStatus,
        ...enrichRes.timings
      });
    }
    if (!enrichRes?.ok || !enrichRes.track) {
      const errMsg = enrichRes?.error || 'Could not enrich track details.';
      singlePublishError = errMsg;
      store.toast(errMsg);
      store.notify();
      return;
    }

    singleInvalidKeys = new Set();
    singlePublishError = '';
    singleDraft = applyEnrichmentToDraft(
      { ...base, fetchInputUrl: cleanUrl || base.fetchInputUrl || '', _lastFetchedUrl: cleanUrl || base._lastFetchedUrl || '' },
      enrichRes,
      { forceOverwrite: false, fallbackUrl: cleanUrl, fallbackTitle, tax }
    );
    if (cleanUrl) singleDraft._lastFetchedUrl = cleanUrl;

    if (!editingTrackId && store.state.currentRoute === 'admin') {
      writeStoredAdminDrafts();
    }
    store.notify();
    syncSingleTrackDomControlsFromDraft(singleDraft);
    if (!quiet) {
      store.toast(formatEnrichToastText(enrichRes, 'Enriched'));
    }
  } finally {
    isSingleEnrichRunning = false;
    const liveBtn = document.getElementById('fetch-link-btn');
    if (liveBtn) {
      liveBtn.disabled = false;
      liveBtn.textContent = 'Fetch Details';
    }
  }
}

function bindSingleTrackFormEvents({ onPublished = null, persistDraft = false } = {}) {
  const clearSingleInvalidField = (el) => {
    const key = el?.dataset?.fieldKey;
    if (!key) return;
    singleInvalidKeys.delete(key);
    el.classList.remove('field-invalid');
    el.querySelector('.multi-checklist-trigger')?.classList.remove('field-invalid');
    if (singleInvalidKeys.size === 0 && singlePublishError) {
      singlePublishError = '';
      document.getElementById('curate-form-error')?.remove();
    }
  };

  document.querySelectorAll('[data-cur-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextType = btn.dataset.curType === 'sfx' ? 'sfx' : 'music';
      const base = snapshotSingleForm();
      singleInvalidKeys = new Set();
      singlePublishError = '';
      singleDraft = {
        ...base,
        contentType: nextType
      };
      if (persistDraft && !editingTrackId) writeStoredAdminDrafts();
      store.notify();
    });
  });

  const recordSingleTouched = (el) => {
    if (suppressSingleTouched) return;
    const key = el?.dataset?.fieldKey || el?.dataset?.customFilterKey;
    if (!key) return;
    if (!singleDraft) singleDraft = snapshotSingleForm();
    addTouchedField(singleDraft, key);
  };

  document.getElementById('curate-track-form')?.addEventListener('input', (e) => {
    clearSingleInvalidField(e.target);
    recordSingleTouched(e.target);
    if (persistDraft && !editingTrackId) scheduleDraftAutosave();
  });
  document.getElementById('curate-track-form')?.addEventListener('change', (e) => {
    clearSingleInvalidField(e.target);
    recordSingleTouched(e.target);
    if (e.target?.id === 'cur-vocal') {
      const vocalsEl = document.querySelector('#curate-track-form select[data-custom-filter-key="custom_vocal_gender"]');
      syncVocalsControlState(e.target.value, vocalsEl);
      if (normalizeVocalTypeValue(e.target.value) === 'Instrumental') {
        singleInvalidKeys.delete('custom_vocal_gender');
        singleInvalidKeys.delete('language');
        document.querySelector('#cur-lang .multi-checklist-trigger')?.classList.remove('field-invalid');
        if (singleInvalidKeys.size === 0 && singlePublishError) {
          singlePublishError = '';
          document.getElementById('curate-form-error')?.remove();
        }
      }
    }
    if (persistDraft && !editingTrackId) scheduleDraftAutosave();
  });

  if (!editingTrackId) {
    const onFetchInputChange = (e) => {
      const nextRaw = String(e?.target?.value || '').trim();
      const nextNorm = normalizeMediaUrl(nextRaw) || nextRaw;
      const prevNorm = normalizeMediaUrl(singleDraft?._lastFetchedUrl || singleDraft?.url || '');
      if (prevNorm && /^https?:\/\//i.test(nextNorm) && nextNorm !== prevNorm) {
        resetSingleFormStateForUrl(nextRaw);
      }
      if (persistDraft) scheduleDraftAutosave();
    };
    document.getElementById('fetch-link-input')?.addEventListener('input', onFetchInputChange);
    document.getElementById('fetch-link-input')?.addEventListener('change', onFetchInputChange);
  }

  if (persistDraft && !editingTrackId) {
    document.getElementById('clear-single-draft-btn')?.addEventListener('click', () => {
      singleDraft = null;
      singleInvalidKeys = new Set();
      singlePublishError = '';
      const fetchEl = document.getElementById('fetch-link-input');
      if (fetchEl) fetchEl.value = '';
      if (store.state.nowPlayingTrackId === '__preview_single') {
        store.closeNowPlaying();
      }
      writeStoredAdminDrafts();
      store.notify();
    });
  }

  document.getElementById('dismiss-request-note-btn')?.addEventListener('click', () => {
    if (singleDraft) {
      singleDraft._songRequestNotes = '';
      if (persistDraft && !editingTrackId) writeStoredAdminDrafts();
    }
    document.getElementById('curate-request-note')?.remove();
  });

  bindMultiChecklistEvents(document.getElementById('curate-track-form'), (dd) => {
    clearSingleInvalidField(dd);
    recordSingleTouched(dd);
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
  document.getElementById('cur-release-year')?.addEventListener('input', (e) => {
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

  document.getElementById('fetch-link-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn?.disabled) return;
    const url = document.getElementById('fetch-link-input')?.value.trim();
    const prevText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Fetching...';
    }
    try {
      await fetchAndApplySingleTrackMeta(url);
    } catch (err) {
      store.toast(err?.message || 'Could not fetch track details.');
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    }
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
    const snap = snapshotSingleForm();
    const valOrFallback = (id, fallbackVal = '') => {
      const el = document.getElementById(id);
      return el ? el.value : fallbackVal;
    };
    const customFilters = collectCustomFiltersFromForm(baseData.customFilters);
    const selectedLanguages = document.getElementById('cur-lang')
      ? readSingleChecklistValues('cur-lang')
      : normalizeLanguages(baseData.language);
    const selectedEvents = document.getElementById('cur-event')
      ? readSingleChecklistValues('cur-event')
      : splitMultiValue(baseData.events);
    const selectedFeels = document.getElementById('cur-feel')
      ? readSingleChecklistValues('cur-feel')
      : splitMultiValue(baseData.feels);
    const selectedGenres = document.getElementById('cur-genre')
      ? readSingleChecklistValues('cur-genre')
      : splitMultiValue(baseData.genres?.length ? baseData.genres : baseData.genre);

    const payload = isSfxForm
      ? {
          contentType: 'sfx',
          sfxCategory: valOrFallback('cur-sfx-category', baseData.sfxCategory || ''),
          title: valOrFallback('cur-title', '').trim(),
          artist: valOrFallback('cur-artist', '').trim(),
          source: valOrFallback('cur-source', baseData.source || ''),
          language: [],
          duration: valOrFallback('cur-duration', '').trim() || '0:12',
          url: valOrFallback('cur-url', '').trim(),
          spotifyUrl: valOrFallback('cur-spotify', '').trim(),
          soundcloudUrl: valOrFallback('cur-soundcloud', '').trim(),
          youtubeUrl: valOrFallback('cur-youtube', '').trim(),
          events: [],
          feels: [],
          genres: [],
          genre: '',
          culture: '',
          pace: '',
          vocalType: '',
          era: '',
          releaseYear: null,
          releaseYearSource: null,
          yearStatus: null,
          spotifyYear: null,
          spotifyAlbumType: null,
          musicbrainzYear: null,
          itunesYear: null,
          videoTypes: [],
          notes: valOrFallback('cur-notes', '').trim(),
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
          title: valOrFallback('cur-title', '').trim(),
          artist: valOrFallback('cur-artist', '').trim(),
          source: valOrFallback('cur-source', baseData.source || ''),
          language: selectedLanguages,
          duration: valOrFallback('cur-duration', '').trim() || '3:30',
          url: valOrFallback('cur-url', '').trim(),
          spotifyUrl: valOrFallback('cur-spotify', '').trim(),
          soundcloudUrl: valOrFallback('cur-soundcloud', '').trim(),
          youtubeUrl: valOrFallback('cur-youtube', '').trim(),
          events: selectedEvents,
          feels: selectedFeels,
          genres: selectedGenres,
          genre: selectedGenres.join(', '),
          culture: '',
          pace: valOrFallback('cur-pace', baseData.pace || ''),
          vocalType: normalizeVocalTypeValue(valOrFallback('cur-vocal', baseData.vocalType || '')),
          era: (() => {
            const ry = document.getElementById('cur-release-year')
              ? parseReleaseYearInt(valOrFallback('cur-release-year', ''))
              : parseReleaseYearInt(baseData.releaseYear);
            return ry ? yearToEraBucket(ry) : normalizeEraValue(valOrFallback('cur-era', baseData.era || ''));
          })(),
          ...(() => {
            const yearEl = document.getElementById('cur-release-year');
            const rawYr = yearEl ? yearEl.value.trim() : String(baseData.releaseYear || '');
            const parsedYr = parseReleaseYearInt(rawYr);
            const manualTouch = Boolean(yearEl?.dataset.touched === '1' || snap._yearTouched);
            return {
              releaseYear: parsedYr,
              releaseYearSource: manualTouch && parsedYr
                ? 'manual'
                : (baseData.releaseYearSource || (parsedYr ? 'manual' : null)),
              yearStatus: manualTouch && parsedYr
                ? 'verified'
                : (baseData.yearStatus || (parsedYr ? 'needs_review' : 'missing')),
              spotifyYear: parseReleaseYearInt(baseData.spotifyYear),
              spotifyAlbumType: baseData.spotifyAlbumType || null,
              musicbrainzYear: parseReleaseYearInt(baseData.musicbrainzYear),
              itunesYear: parseReleaseYearInt(baseData.itunesYear)
            };
          })(),
          videoTypes: [],
          notes: valOrFallback('cur-notes', '').trim(),
          catalogStyle: valOrFallback('cur-catalog-style', baseData.catalogStyle || ''),
          customFilters: (() => {
            const nextCf = { ...customFilters };
            const normVt = normalizeVocalTypeValue(valOrFallback('cur-vocal', baseData.vocalType || ''));
            if (normVt === 'Instrumental' || /^n\/?a$/i.test(String(nextCf.custom_vocal_gender || ''))) {
              delete nextCf.custom_vocal_gender;
            }
            return nextCf;
          })(),
          hiddenTags: valOrFallback('cur-hidden-tags', '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        };

    const validation = validateTrackForPublish(payload, isSfxForm);
    if (!validation.valid) {
      singleInvalidKeys = new Set(validation.missingKeys);
      singlePublishError = validation.message;
      singleDraft = {
        ...snap,
        duration: valOrFallback('cur-duration', ''),
        fetchInputUrl: valOrFallback('fetch-link-input', payload.url).trim()
      };
      if (persistDraft && !editingTrackId) writeStoredAdminDrafts();
      store.toast(validation.message);
      store.notify();
      return;
    }

    singleInvalidKeys = new Set();
    singlePublishError = '';

    const prevBtnText = submitBtn ? submitBtn.textContent : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = editingTrackId ? 'Saving...' : 'Publishing...';
    }

    try {
      if (editingTrackId) {
        const targetId = editingTrackId;
        const res = await store.updateTrack(targetId, payload);
        if (res?.error) {
          editingTrackId = targetId;
          singleDraft = snap;
          singlePublishError = res.error;
          store.notify();
          return;
        }
        editingTrackId = null;
        singleInvalidKeys = new Set();
        singlePublishError = '';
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
        singleDraft = { ...snap, fetchInputUrl: valOrFallback('fetch-link-input', payload.url).trim() };
        singlePublishError = res.error;
        store.toast(res.error);
        store.notify();
        return;
      }
      const approvedQueueId = baseData?._discoveryQueueId || singleDraft?._discoveryQueueId || '';
      if (approvedQueueId) {
        await store.approveDiscoveryItem(approvedQueueId, res?.track?.id || null);
      }
      singleDraft = null;
      singleInvalidKeys = new Set();
      singlePublishError = '';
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
  document.getElementById('admin-banner-retry-btn')?.addEventListener('click', () => {
    store.refreshCuratorConsoleData({ silent: false });
  });

  document.getElementById('admin-banner-signin-btn')?.addEventListener('click', () => {
    openSignInModal({ initialError: store.state.sessionExpiredError || '' });
  });

  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      flushCuratorDraftsNow();
      store.setAdminTab(btn.dataset.adminTab);
    });
  });

  document.querySelectorAll('[data-song-req-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      songRequestsFilter = btn.dataset.songReqFilter || 'pending';
      store.notify();
    });
  });

  document.getElementById('refresh-song-requests-btn')?.addEventListener('click', async () => {
    if (isRefreshingSongRequests) return;
    isRefreshingSongRequests = true;
    store.notify();
    try {
      const res = await store.fetchSongRequests();
      if (res?.error) {
        store.toast(res.error);
      }
    } finally {
      isRefreshingSongRequests = false;
      store.notify();
    }
  });

  document.querySelectorAll('[data-action="approve-song-request"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.requestId;
      const item = (store.state.songRequests || []).find((it) => it.id === id);
      if (!item) return;
      const handoff = buildSongRequestHandoff(item);
      editingTrackId = null;
      singleInvalidKeys = new Set();
      singlePublishError = '';
      importMode = 'single';
      singleDraft = {
        ...buildResetSingleDraft(handoff.fetchInputUrl, 'music'),
        fetchInputUrl: handoff.fetchInputUrl,
        title: handoff.title,
        artist: handoff.artist,
        _songRequestNotes: handoff.requestNotes
      };
      writeStoredAdminDrafts();
      store.setAdminTab('tracks');
      syncSingleTrackDomControlsFromDraft(singleDraft);
      if (handoff.hasReferenceUrl) {
        fetchAndApplySingleTrackMeta(handoff.fetchInputUrl, {
          fallbackTitle: handoff.fallbackTitle
        }).catch((err) => {
          store.toast(err?.message || 'Could not fetch track details.');
        });
      } else {
        store.toast('Loaded song request into Single Track.');
      }
    });
  });

  document.querySelectorAll('[data-action="set-song-request-status"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.requestId;
      const nextStatus = btn.dataset.status;
      if (!id || !nextStatus || activeSongRequestActionId) return;
      activeSongRequestActionId = id;
      store.notify();
      try {
        const res = await store.updateSongRequestStatus(id, nextStatus);
        if (res?.error) {
          store.toast(res.error);
        } else {
          const label = nextStatus === 'added' ? 'Added' : nextStatus === 'rejected' ? 'Rejected' : 'Pending';
          store.toast(`Song request marked ${label}.`);
        }
      } finally {
        activeSongRequestActionId = '';
        store.notify();
      }
    });
  });

  document.querySelectorAll('[data-action="delete-song-request"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.requestId;
      if (!id || activeSongRequestActionId) return;
      const item = (store.state.songRequests || []).find((it) => it.id === id);
      if (typeof window !== 'undefined' && !window.confirm(`Delete song request "${item?.title || 'this track'}"?`)) {
        return;
      }
      activeSongRequestActionId = id;
      store.notify();
      try {
        const res = await store.deleteSongRequest(id);
        if (res?.error) {
          store.toast(res.error);
        } else {
          store.toast('Song request deleted.');
        }
      } finally {
        activeSongRequestActionId = '';
        store.notify();
      }
    });
  });

  document.querySelectorAll('[data-enrich-tier]').forEach((btn) => {
    btn.addEventListener('click', () => {
      flushCuratorDraftsNow();
      enrichTier = btn.dataset.enrichTier === 'paid' ? 'paid' : 'free';
      store.notify();
    });
  });

  document.querySelectorAll('[data-imp-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      flushCuratorDraftsNow();
      importMode = btn.dataset.impMode;
      singleInvalidKeys = new Set();
      singlePublishError = '';
      writeStoredAdminDrafts();
      if (String(store.state.nowPlayingTrackId || '').startsWith('__preview_')) {
        store.closeNowPlaying();
      }
      if (importMode === 'discovery') {
        store.fetchDiscoveryQueue().catch(() => {});
      }
      store.notify();
    });
  });

  document.getElementById('dismiss-all-discovery-btn')?.addEventListener('click', async () => {
    if (isDismissingAllDiscovery || isDiscoveryRunning) return;
    if (String(store.state.nowPlayingTrackId || '').startsWith('__preview_discovery_')) {
      store.closeNowPlaying();
    }
    isDismissingAllDiscovery = true;
    store.notify();
    try {
      const res = await store.dismissAllPendingDiscovery();
      if (res?.error) {
        store.toast(res.error);
      } else {
        store.toast(`Dismissed ${res?.dismissedCount || 0} pending discovery track(s).`);
      }
    } finally {
      isDismissingAllDiscovery = false;
      store.notify();
    }
  });

  document.querySelectorAll('[data-action="play-discovery-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.discoveryId;
      const item = (store.state.discoveryQueue || []).find((it) => it.id === id);
      const playerTrack = buildDiscoveryPlayerTrack(item);
      if (!playerTrack) {
        store.toast('No playable YouTube or Spotify URL on this discovery track.');
        return;
      }
      store.togglePreviewTrack(playerTrack);
    });
  });

  document.querySelector('[data-action="dismiss-discovery-run-banner"]')?.addEventListener('click', () => {
    lastDiscoveryRunResult = null;
    store.notify();
  });

  document.getElementById('run-discovery-now-btn')?.addEventListener('click', async () => {
    if (isDiscoveryRunning) return;
    isDiscoveryRunning = true;
    lastDiscoveryRunResult = null;
    store.notify();
    store.toast('Running Daily Discovery (scanning & enriching positive tracks)...');
    try {
      const res = await store.runDailyDiscoveryNow({ force: true });
      lastDiscoveryRunResult = res || { ok: false, error: 'Empty response from Daily Discovery.' };
      const summary = formatDiscoveryRunSummary(lastDiscoveryRunResult);
      if (lastDiscoveryRunResult?.error) {
        store.toast(lastDiscoveryRunResult.error);
      } else if (summary) {
        store.toast(summary.headline);
      }
    } catch (err) {
      lastDiscoveryRunResult = {
        ok: false,
        error: err?.message || 'Could not run Daily Discovery.'
      };
      store.toast(lastDiscoveryRunResult.error);
    } finally {
      isDiscoveryRunning = false;
      store.notify();
    }
  });

  document.querySelectorAll('[data-action="review-discovery"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.discoveryId;
      const item = (store.state.discoveryQueue || []).find((it) => it.id === id);
      if (!item) return;
      editingTrackId = null;
      singleDraft = buildDraftFromDiscoveryItem(item, store.state.taxonomies || {});
      singleInvalidKeys = new Set();
      singlePublishError = '';
      importMode = 'single';
      writeStoredAdminDrafts();
      store.notify();
      syncSingleTrackDomControlsFromDraft(singleDraft);
    });
  });

  document.querySelectorAll('[data-action="dismiss-discovery"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.discoveryId;
      if (!id || activeDiscoveryActionId) return;
      if (store.state.nowPlayingTrackId === `__preview_discovery_${id}`) {
        store.closeNowPlaying();
      }
      const item = (store.state.discoveryQueue || []).find((it) => it.id === id);
      activeDiscoveryActionId = id;
      store.notify();
      try {
        const res = await store.dismissDiscoveryItem(id);
        if (res?.error) {
          store.toast(res.error);
        } else {
          store.toast(`Dismissed "${item?.title || 'track'}" from Daily Discovery.`);
        }
      } finally {
        activeDiscoveryActionId = '';
        store.notify();
      }
    });
  });

  bindSingleTrackFormEvents({ persistDraft: true });

  const importCardRoot = document.querySelector('.album-batch-list')?.closest('.card-surface') || document.getElementById('bulk-fill-panel')?.closest('.card-surface');
  bindMultiChecklistEvents(importCardRoot, (dd) => {
    if (dd.closest('#bulk-fill-panel')) {
      syncBulkFillFromDom();
      return;
    }
    const batchRow = dd.closest('.batch-row');
    if (batchRow) {
      const rIdx = Number(batchRow.dataset.batchIdx);
      const isCsvMode = importMode === 'csv';
      const targetArr = isCsvMode ? csvItems : batchItems;
      const fieldKey = dd.dataset.fieldKey || dd.dataset.customFilterKey || '';
      if (fieldKey) {
        dd.querySelector('.multi-checklist-trigger')?.classList.remove('field-invalid');
        if (targetArr[rIdx]?.invalidKeys) {
          targetArr[rIdx].invalidKeys = targetArr[rIdx].invalidKeys.filter((k) => k !== fieldKey);
          if (!targetArr[rIdx].invalidKeys.length && targetArr[rIdx].publishError) {
            targetArr[rIdx].publishError = '';
            batchRow.querySelector('.album-card-error')?.remove();
          }
        }
      }
      if (!isCsvMode) scheduleDraftAutosave();
      else syncBatchRowsFromDom();
    }
  });

  document.getElementById('toggle-bulk-fill-btn')?.addEventListener('click', () => {
    syncBatchRowsFromDom();
    bulkFillOpen = !bulkFillOpen;
    store.notify();
  });

  document.getElementById('close-bulk-fill-btn')?.addEventListener('click', () => {
    syncBulkFillFromDom();
    bulkFillOpen = false;
    store.notify();
  });

  document.getElementById('reset-bulk-fill-btn')?.addEventListener('click', () => {
    bulkFillDraft = createEmptyBulkFillDraft();
    store.notify();
  });

  document.getElementById('bf-vocal')?.addEventListener('change', (e) => {
    const vocalsEl = document.querySelector('#bulk-fill-panel select[data-custom-filter-key="custom_vocal_gender"]');
    syncVocalsControlState(e.target.value, vocalsEl);
  });

  const handleBulkApply = (targetAll) => {
    syncBatchRowsFromDom();
    const isCsv = importMode === 'csv';
    const currentList = isCsv ? csvItems : batchItems;
    const isSfxBatch = (isCsv ? csvContentType : batchContentType) === 'sfx';
    const { applied, items: nextItems } = applyBulkFillToItems(currentList, isSfxBatch, targetAll);
    if (!applied) {
      if (!targetAll && currentList.some((it) => it.selected !== false) === false) {
        store.toast('Select at least one track first.');
      }
      return;
    }
    if (isCsv) csvItems = nextItems;
    else {
      batchItems = nextItems;
      writeStoredAdminDrafts();
    }
    store.toast(`Applied bulk fill to ${applied} track(s).`);
    store.notify();
  };

  document.getElementById('apply-bulk-all-btn')?.addEventListener('click', () => handleBulkApply(true));
  document.getElementById('apply-bulk-selected-btn')?.addEventListener('click', () => handleBulkApply(false));

  document.getElementById('batch-input')?.addEventListener('input', (e) => {
    batchInputText = e.target.value;
    scheduleDraftAutosave();
  });

  const refreshBatchHeaderSelectionCounts = () => {
    const activeList = importMode === 'csv' ? csvItems : batchItems;
    const selectedCount = activeList.filter((it) => it.selected !== false).length;
    const pubBtn = document.getElementById('publish-batch-btn');
    if (pubBtn) pubBtn.textContent = `Publish Selected (${selectedCount})`;
    const toggleAllBtn = document.getElementById('toggle-select-all-batch-btn');
    if (toggleAllBtn) {
      toggleAllBtn.textContent = selectedCount === activeList.length ? 'Deselect All' : 'Select All';
    }
  };

  document.getElementById('toggle-select-all-batch-btn')?.addEventListener('click', () => {
    const isCsv = importMode === 'csv';
    const activeList = isCsv ? csvItems : batchItems;
    if (!activeList.length) return;
    syncBatchRowsFromDom();
    const selectedCount = activeList.filter((it) => it.selected !== false).length;
    const nextChecked = selectedCount !== activeList.length;
    const updated = activeList.map((it) => ({ ...it, selected: nextChecked }));
    if (isCsv) csvItems = updated;
    else batchItems = updated;
    document.querySelectorAll('.album-batch-row .batch-check').forEach((chk) => {
      chk.checked = nextChecked;
    });
    refreshBatchHeaderSelectionCounts();
    if (!isCsv) writeStoredAdminDrafts();
  });

  document.querySelectorAll('.album-batch-row').forEach((row) => {
    const idx = Number(row.dataset.batchIdx);
    const onRowEdit = (e) => {
      const isCsv = importMode === 'csv';
      const targetList = isCsv ? csvItems : batchItems;
      if (e.target?.classList?.contains('b-vocal')) {
        const vocalsEl = row.querySelector('select[data-custom-filter-key="custom_vocal_gender"]');
        syncVocalsControlState(e.target.value, vocalsEl);
        if (targetList[idx] && normalizeVocalTypeValue(e.target.value) === 'Instrumental') {
          const cf = { ...(targetList[idx].customFilters || {}) };
          delete cf.custom_vocal_gender;
          targetList[idx].customFilters = cf;
          row.querySelector('.b-language-multi .multi-checklist-trigger')?.classList.remove('field-invalid');
          if (Array.isArray(targetList[idx].invalidKeys)) {
            targetList[idx].invalidKeys = targetList[idx].invalidKeys.filter(
              (k) => k !== 'custom_vocal_gender' && k !== 'language'
            );
          }
        }
      }
      if (targetList[idx]) {
        const fieldKey = e.target?.dataset?.fieldKey || e.target?.dataset?.customFilterKey || '';
        const ddKey = e.target?.closest?.('.multi-checklist-dropdown')?.dataset?.fieldKey || e.target?.closest?.('.multi-checklist-dropdown')?.dataset?.customFilterKey || '';
        const touchedKey = fieldKey || ddKey;
        if (touchedKey) {
          addTouchedField(targetList[idx], touchedKey);
        }
        if (fieldKey) {
          e.target.classList.remove('field-invalid');
          if (Array.isArray(targetList[idx].invalidKeys)) {
            targetList[idx].invalidKeys = targetList[idx].invalidKeys.filter((k) => k !== fieldKey);
          }
        }
        if ((targetList[idx].publishError || targetList[idx].refetchError) && (!targetList[idx].invalidKeys || targetList[idx].invalidKeys.length === 0)) {
          targetList[idx].publishError = '';
          targetList[idx].refetchError = '';
          row.querySelector('.album-card-error')?.remove();
        }
      }
      if (!isCsv && e.target?.classList?.contains('b-youtube') && targetList[idx]) {
        const nextYtVal = e.target.value.trim();
        const urlInput = row.querySelector('.b-url');
        const curUrlVal = urlInput?.value.trim() || '';
        const prevYt = targetList[idx].youtubeUrl || '';
        if (urlInput && (!curUrlVal || curUrlVal === prevYt || Boolean(getYouTubeId(curUrlVal)))) {
          urlInput.value = nextYtVal;
        }
      }
      if (e.target?.classList?.contains('batch-check') && targetList[idx]) {
        targetList[idx].selected = Boolean(e.target.checked);
        refreshBatchHeaderSelectionCounts();
        if (!isCsv) writeStoredAdminDrafts();
        return;
      }
      if (!isCsv) scheduleDraftAutosave();
    };
    row.addEventListener('input', onRowEdit);
    row.addEventListener('change', onRowEdit);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.target?.classList?.contains('b-url') || e.target?.classList?.contains('b-youtube'))) {
        e.preventDefault();
        refetchSingleBatchTrack(idx, e.target.value);
      }
    });
  });

  async function refetchSingleBatchTrack(idx, explicitRawUrl = null) {
    const isCsv = importMode === 'csv';
    const targetList = isCsv ? csvItems : batchItems;
    const isSfxCard = (isCsv ? csvContentType : batchContentType) === 'sfx';
    syncBatchRowsFromDom();
    const item = targetList[idx];
    if (!item) return;
    const uid = item._draftUid || `csv_${idx}`;
    if (refetchingBatchUids.has(uid)) return;

    const prevPrimaryUrl = String(item.url || '').trim();
    const prevYtUrl = String(item.youtubeUrl || '').trim();
    const rawCandidate =
      explicitRawUrl !== null && explicitRawUrl !== undefined
        ? String(explicitRawUrl).trim()
        : prevPrimaryUrl || prevYtUrl;
    const cleanTargetUrl = normalizeMediaUrl(rawCandidate);

    let isValidHttpUrl = Boolean(cleanTargetUrl);
    if (isValidHttpUrl) {
      try {
        const u = new URL(cleanTargetUrl);
        isValidHttpUrl = u.protocol === 'http:' || u.protocol === 'https:';
      } catch {
        isValidHttpUrl = false;
      }
    }
    if (!isValidHttpUrl && !item.title) {
      targetList[idx] = {
        ...item,
        refetchError: 'Enter a valid YouTube, Spotify, or SoundCloud link (or track title) before re-fetching.',
        invalidKeys: Array.from(new Set([...(item.invalidKeys || []), 'url']))
      };
      if (!isCsv) writeStoredAdminDrafts();
      store.notify();
      return;
    }

    refetchingBatchUids.add(uid);
    targetList[idx] = {
      ...item,
      refetchError: '',
      publishError: '',
      invalidKeys: (item.invalidKeys || []).filter((k) => k !== 'url')
    };
    store.notify();

    let updatedCard = null;
    let lastEnrichRes = null;
    try {
      if (isSfxCard) {
        const meta = await fetchTrackMetadata(cleanTargetUrl, {});
        if (!meta || meta.error || (!meta.title && !meta.artist)) {
          targetList[idx] = {
            ...targetList[idx],
            url: cleanTargetUrl || targetList[idx].url,
            refetchError: meta?.error || 'Could not fetch SFX details from that URL.'
          };
          if (!isCsv) writeStoredAdminDrafts();
          store.notify();
          return;
        }
        updatedCard = {
          ...targetList[idx],
          title: meta.title || targetList[idx].title,
          artist: meta.artist ?? targetList[idx].artist,
          duration: meta.duration || targetList[idx].duration || '',
          source: meta.source || targetList[idx].source || '',
          url: normalizeMediaUrl(meta.url || cleanTargetUrl) || cleanTargetUrl,
          refetchError: '',
          publishError: '',
          invalidKeys: []
        };
      } else {
        const tax = store.state.taxonomies || {};
        const seedInput = {
          ...item,
          url: cleanTargetUrl || item.url || '',
          youtubeUrl: getYouTubeId(cleanTargetUrl) ? cleanTargetUrl : item.youtubeUrl || '',
          spotifyUrl: /spotify\.com/i.test(cleanTargetUrl) ? cleanTargetUrl : item.spotifyUrl || ''
        };
        if (cleanTargetUrl && /(?:soundcloud\.com|youtube\.com|youtu\.be)/i.test(cleanTargetUrl) && (!seedInput.title || !seedInput.duration)) {
          try {
            const edgeMeta = await fetchTrackMetadata(cleanTargetUrl, {});
            if (edgeMeta?.title && !seedInput.title) seedInput.title = edgeMeta.title;
            if (
              edgeMeta?.artist &&
              !seedInput.artist &&
              !/^(?:release|various\s*artists?|auto-?generated|topic|music|unknown)$/i.test(
                String(edgeMeta.artist).replace(/\s*-\s*topic$/i, '').trim()
              )
            ) {
              seedInput.artist = edgeMeta.artist;
            }
            if (edgeMeta?.duration && !seedInput.duration) seedInput.duration = edgeMeta.duration;
            if (edgeMeta?.era && !seedInput.era) seedInput.era = edgeMeta.era;
          } catch {
            // Non-fatal
          }
        }
        const enrichRes = await requestTrackEnrichment(seedInput, tax);
        lastEnrichRes = enrichRes;
        if (!enrichRes?.ok || !enrichRes.track) {
          targetList[idx] = {
            ...targetList[idx],
            url: cleanTargetUrl || targetList[idx].url,
            refetchError: enrichRes?.error || 'Could not enrich track details.'
          };
          if (!isCsv) writeStoredAdminDrafts();
          store.notify();
          return;
        }
        updatedCard = applyEnrichmentToDraft(
          { ...targetList[idx], url: cleanTargetUrl || targetList[idx].url },
          enrichRes,
          { forceOverwrite: true, fallbackUrl: cleanTargetUrl, fallbackTitle: item.title || '', tax }
        );
      }
    } finally {
      refetchingBatchUids.delete(uid);
    }

    const curIdx = targetList.findIndex((it) => (it._draftUid || '') === uid || it === item);
    if (curIdx < 0) {
      store.notify();
      return;
    }
    targetList[curIdx] = updatedCard;

    if (!isCsv && batchInputText) {
      const finalUrl = updatedCard.url || cleanTargetUrl;
      const replaceCandidates = new Set(
        [prevPrimaryUrl, prevYtUrl].map((u) => normalizeMediaUrl(u)).filter(Boolean)
      );
      if (replaceCandidates.size > 0 && finalUrl) {
        let replacedOne = false;
        const nextLines = batchInputText.split('\n').map((line) => {
          const normLine = normalizeMediaUrl(line);
          if (!replacedOne && normLine && replaceCandidates.has(normLine)) {
            replacedOne = true;
            return finalUrl;
          }
          return line;
        });
        if (replacedOne) {
          batchInputText = nextLines.join('\n');
          const batchInputEl = document.getElementById('batch-input');
          if (batchInputEl) batchInputEl.value = batchInputText;
        }
      }
    }

    const previewId = `__preview_batch_${uid}`;
    if (store.state.nowPlayingTrackId === previewId) {
      const nextPreview = buildDraftPreviewTrack(updatedCard, previewId, isSfxCard);
      if (nextPreview) store.openPreviewTrack(nextPreview);
    }

    if (!isCsv) writeStoredAdminDrafts();
    store.toast(
      lastEnrichRes
        ? formatEnrichToastText(lastEnrichRes, 'Enriched')
        : updatedCard.sadWarning
        ? 'Updated track (Sad / Breakup lyric warning flagged).'
        : 'Updated track details.'
    );
    store.notify();
  }

  document.querySelectorAll('[data-action="refetch-batch-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      const row = btn.closest('.album-batch-row');
      const primaryVal = row?.querySelector('.b-url')?.value.trim() || '';
      refetchSingleBatchTrack(idx, primaryVal);
    });
  });

  document.querySelectorAll('[data-action="preview-batch-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBatchRowsFromDom();
      const isCsv = importMode === 'csv';
      const activeList = isCsv ? csvItems : batchItems;
      const isSfxBatch = (isCsv ? csvContentType : batchContentType) === 'sfx';
      const idx = Number(btn.dataset.idx);
      const item = activeList[idx];
      if (!item) return;
      const uidKey = item._draftUid || `csv_${idx}`;
      const previewTrack = buildDraftPreviewTrack(
        {
          ...item,
          contentType: isSfxBatch ? 'sfx' : 'music'
        },
        `__preview_batch_${uidKey}`
      );
      if (!previewTrack) {
        store.toast('Paste a SoundCloud, YouTube, or Spotify URL on this card to preview.');
        return;
      }
      store.togglePreviewTrack(previewTrack);
    });
  });

  document.querySelectorAll('[data-action="remove-batch-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncBatchRowsFromDom();
      const isCsv = importMode === 'csv';
      const activeList = isCsv ? csvItems : batchItems;
      const idx = Number(btn.dataset.idx);
      const item = activeList[idx];
      if (!item) return;
      const uidKey = item._draftUid || `csv_${idx}`;
      if (store.state.nowPlayingTrackId === `__preview_batch_${uidKey}`) {
        store.closeNowPlaying();
      }
      activeList.splice(idx, 1);
      if (!isCsv) {
        if (batchItems.length === 0) {
          batchTitle = '';
        }
        writeStoredAdminDrafts();
      } else if (csvItems.length === 0) {
        csvTitle = '';
      }
      store.notify();
    });
  });

  document.querySelectorAll('[data-action="publish-single-batch-track"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (publishingBatchUid || btn.disabled) return;
      syncBatchRowsFromDom();
      const isCsv = importMode === 'csv';
      const activeList = isCsv ? csvItems : batchItems;
      const isSfxBatch = (isCsv ? csvContentType : batchContentType) === 'sfx';
      const idx = Number(btn.dataset.idx);
      const item = activeList[idx];
      if (!item) return;

      const payload = buildBatchTrackPayload(item, isSfxBatch);
      const validation = validateTrackForPublish(payload, isSfxBatch);
      if (!validation.valid) {
        activeList[idx] = {
          ...item,
          invalidKeys: validation.missingKeys,
          publishError: validation.message
        };
        if (!isCsv) writeStoredAdminDrafts();
        store.toast(validation.message);
        store.notify();
        return;
      }

      const uid = item._draftUid || `csv_${idx}`;
      const expectedPreviewId = `__preview_batch_${uid}`;
      const wasActivePreview = store.state.nowPlayingTrackId === expectedPreviewId;
      const prevPreviewTrack =
        wasActivePreview && store.state.nowPlayingPreviewTrack
          ? { ...store.state.nowPlayingPreviewTrack }
          : null;
      const prevPaused = Boolean(store.state.nowPlayingPaused);
      const nextPreviewMatch = wasActivePreview
        ? pickNextBatchPreviewItem(activeList, idx, (cand, nextIdx) =>
            buildBatchCardPreview(cand, nextIdx, isSfxBatch)
          )
        : null;

      // Switch & start next preview synchronously inside the click user-gesture before await
      // so YouTube/SoundCloud/Spotify autoplay is not blocked by browsers after the network round-trip.
      if (wasActivePreview && nextPreviewMatch?.preview) {
        store.togglePreviewTrack(nextPreviewMatch.preview);
      }

      publishingBatchUid = uid;
      btn.disabled = true;
      btn.textContent = 'Publishing...';

      let res = null;
      try {
        res = await store.curateNewTrack(payload);
      } finally {
        publishingBatchUid = '';
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = 'Publish';
        }
      }

      if (res?.error) {
        if (
          wasActivePreview &&
          nextPreviewMatch?.preview &&
          prevPreviewTrack &&
          store.state.nowPlayingTrackId === nextPreviewMatch.preview.id
        ) {
          store.togglePreviewTrack(prevPreviewTrack);
          if (prevPaused) store.setNowPlayingPaused(true);
        }
        const listRef = isCsv ? csvItems : batchItems;
        const errIdx = listRef.findIndex((it) => (it._draftUid || '') === uid || it === item);
        if (errIdx >= 0) {
          listRef[errIdx] = { ...listRef[errIdx], publishError: res.error };
        }
        if (!isCsv) writeStoredAdminDrafts();
        store.toast(res.error);
        store.notify();
        return;
      }

      const publishedTitle = item.title;
      const listRef = isCsv ? csvItems : batchItems;
      const removeIdx = listRef.findIndex((it) => (it._draftUid || '') === uid || it === item);
      const stillOnPublishedPreview = store.state.nowPlayingTrackId === expectedPreviewId;
      const postNext =
        stillOnPublishedPreview && removeIdx >= 0
          ? pickNextBatchPreviewItem(listRef, removeIdx, (cand, nextIdx) =>
              buildBatchCardPreview(cand, nextIdx, isSfxBatch)
            )
          : null;
      if (removeIdx >= 0) {
        listRef.splice(removeIdx, 1);
      }
      if (!isCsv) {
        if (batchItems.length === 0) {
          batchTitle = '';
          batchInputText = '';
          batchContentType = 'music';
          bulkFillOpen = false;
        }
        writeStoredAdminDrafts();
      } else if (csvItems.length === 0) {
        csvTitle = '';
        csvContentType = 'music';
        bulkFillOpen = false;
      }
      store.toast(`Published: ${publishedTitle}`);
      store.notify();
      if (stillOnPublishedPreview) {
        if (postNext?.preview) {
          store.togglePreviewTrack(postNext.preview);
        } else {
          store.closeNowPlaying();
        }
      }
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

  document.querySelectorAll('.album-batch-row .b-era').forEach((el) => {
    el.addEventListener('change', () => {
      el.dataset.touched = '1';
    });
  });
  document.querySelectorAll('.album-batch-row .b-release-year').forEach((el) => {
    el.addEventListener('input', () => {
      el.dataset.touched = '1';
    });
  });

  document.querySelectorAll('.album-batch-row .b-hidden-tags').forEach((el) => {
    el.addEventListener('input', () => {
      el.dataset.touched = '1';
    });
  });

  document.getElementById('download-sample-csv')?.addEventListener('click', () => {
    const liveMusicSections = store.getFilterSections('music', { visibleOnly: true });
    const csvContent = buildSampleCsvTemplate(liveMusicSections);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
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
        .find(isInstrumentSection);
      csvTitle = file.name;
      csvItems = ensureBatchUids(
        parsed.map((row) => {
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
        })
      );
      store.toast(
        parsed.length > 0
          ? `Loaded ${parsed.length} track(s) from CSV.`
          : 'No valid track rows found in CSV.'
      );
      store.notify();
    };
    reader.readAsText(file);
  });

  document.getElementById('fetch-batch-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn?.disabled || isBatchEnrichRunning) return;
    const raw = document.getElementById('batch-input')?.value.trim() || '';
    batchInputText = raw;
    if (!raw) {
      store.toast('Paste an album URL or song links first.');
      return;
    }
    const prevText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Extracting...';
    }
    store.toast('Extracting links & enriching metadata...');
    try {
      const res = await fetchBatchFromInput(raw);
      batchTitle = res.collectionTitle;
      batchItems = ensureBatchUids(res.items);
      if (batchItems.length === 0) {
        store.toast(res.error || 'Could not extract tracks from that URL automatically. Try pasting individual links (one per line) or uploading a CSV.');
        writeStoredAdminDrafts();
        store.notify();
        return;
      }
      writeStoredAdminDrafts();
      store.notify();

      if (batchContentType !== 'sfx') {
        const stats = await runConcurrentEnrichmentBatch(batchItems, {
          mode: 'batch',
          tax: store.state.taxonomies || {},
          forceOverwrite: false
        });
        store.toast(formatBatchEnrichToastText(stats));
      } else {
        store.toast(`Loaded ${batchItems.length} SFX track(s) for review.`);
      }
      writeStoredAdminDrafts();
      store.notify();
    } catch (err) {
      store.toast(err?.message || 'Could not fetch batch links.');
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    }
  });

  document.getElementById('clear-batch-btn')?.addEventListener('click', () => {
    bulkFillOpen = false;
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

  document.getElementById('fetch-all-batch-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn?.disabled || isBatchEnrichRunning) return;
    syncBatchRowsFromDom();
    const activeMode = importMode;
    const targetList = activeMode === 'csv' ? csvItems : batchItems;
    const isSfxMode = (activeMode === 'csv' ? csvContentType : batchContentType) === 'sfx';
    const fetchable = targetList.filter((item) => item.url || item.youtubeUrl || item.spotifyUrl || item.title);
    if (fetchable.length === 0) {
      store.toast('Add at least one track URL or title in the list first.');
      return;
    }

    if (isSfxMode) {
      const prevText = btn ? btn.textContent : '';
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Fetching...';
      }
      try {
        const prefetchedYt = await fetchYouTubeBatchMetadata(fetchable.map((item) => item.url).filter(Boolean));
        let fetched = 0;
        for (let i = 0; i < targetList.length; i++) {
          if (importMode !== activeMode) break;
          const item = targetList[i];
          if (!item.url) continue;
          const meta = await fetchTrackMetadata(item.url, prefetchedYt).catch(() => ({}));
          if (meta.title || meta.artist || meta.duration) fetched++;
          targetList[i] = {
            ...item,
            title: meta.title || item.title,
            artist: meta.artist || item.artist,
            duration: meta.duration ?? item.duration ?? '',
            source: item.source || meta.source || '',
            url: meta.url || item.url
          };
        }
        if (activeMode !== 'csv') writeStoredAdminDrafts();
        store.toast(`Fetched metadata for ${fetched} of ${fetchable.length} SFX item(s).`);
        store.notify();
      } finally {
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.textContent = prevText;
        }
      }
      return;
    }

    store.toast(`Enriching metadata for ${fetchable.length} track(s)...`);
    try {
      const stats = await runConcurrentEnrichmentBatch(targetList, {
        mode: activeMode,
        tax: store.state.taxonomies || {},
        forceOverwrite: false
      });
      if (activeMode !== 'csv') writeStoredAdminDrafts();
      store.toast(formatBatchEnrichToastText(stats));
      store.notify();
    } catch (err) {
      store.toast(err?.message || 'Could not fetch metadata for batch.');
      store.notify();
    }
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
    const remainingEntries = [];
    const activePreviewIdBefore = String(store.state.nowPlayingTrackId || '');
    const prevPreviewTrack = store.state.nowPlayingPreviewTrack
      ? { ...store.state.nowPlayingPreviewTrack }
      : null;
    const prevPaused = Boolean(store.state.nowPlayingPaused);
    let publishedActiveOrigIdx = -1;

    // Pre-switch synchronously inside the click user-gesture if the active preview card is
    // selected & valid for publish and there is a surviving unselected preview card.
    const activeOrigIdx = activePreviewIdBefore
      ? currentList.findIndex(
          (it, i) => `__preview_batch_${it._draftUid || `csv_${i}`}` === activePreviewIdBefore
        )
      : -1;
    let optimisticNextMatch = null;
    if (activeOrigIdx >= 0 && currentList[activeOrigIdx]?.selected !== false) {
      const activePayload = buildBatchTrackPayload(currentList[activeOrigIdx], isSfxBatch);
      if (validateTrackForPublish(activePayload, isSfxBatch).valid) {
        const unselectedEntries = [];
        for (let i = 0; i < currentList.length; i++) {
          if (currentList[i].selected === false) {
            unselectedEntries.push({ item: currentList[i], origIdx: i });
          }
        }
        optimisticNextMatch = pickNextAfterBulkRemoval(
          unselectedEntries,
          activeOrigIdx,
          (cand, nextIdx) => buildBatchCardPreview(cand, nextIdx, isSfxBatch)
        );
        if (optimisticNextMatch?.preview) {
          store.togglePreviewTrack(optimisticNextMatch.preview);
        }
      }
    }

    if (batchBtn) batchBtn.disabled = true;

    try {
      for (let origIdx = 0; origIdx < currentList.length; origIdx++) {
        const item = currentList[origIdx];
        if (item.selected === false) {
          const kept = { ...item, publishError: '', invalidKeys: [] };
          remaining.push(kept);
          remainingEntries.push({ item: kept, origIdx });
          continue;
        }
        const payload = buildBatchTrackPayload(item, isSfxBatch);
        const validation = validateTrackForPublish(payload, isSfxBatch);
        if (!validation.valid) {
          failed++;
          lastError = validation.message;
          const kept = {
            ...item,
            invalidKeys: validation.missingKeys,
            publishError: validation.message
          };
          remaining.push(kept);
          remainingEntries.push({ item: kept, origIdx });
          continue;
        }

        const res = await store.curateNewTrack(payload);
        if (res?.error) {
          failed++;
          lastError = res.error;
          const kept = { ...item, publishError: res.error };
          remaining.push(kept);
          remainingEntries.push({ item: kept, origIdx });
        } else {
          added++;
          const uidKey = item._draftUid || `csv_${origIdx}`;
          if (activePreviewIdBefore && activePreviewIdBefore === `__preview_batch_${uidKey}`) {
            publishedActiveOrigIdx = origIdx;
          }
        }
      }
    } finally {
      if (batchBtn && batchBtn.isConnected) batchBtn.disabled = false;
    }

    const advanceBulkPreview = () => {
      if (publishedActiveOrigIdx < 0) {
        if (
          optimisticNextMatch?.preview &&
          prevPreviewTrack &&
          store.state.nowPlayingTrackId === optimisticNextMatch.preview.id
        ) {
          store.togglePreviewTrack(prevPreviewTrack);
          if (prevPaused) store.setNowPlayingPaused(true);
        }
        return;
      }
      if (store.state.nowPlayingTrackId !== activePreviewIdBefore) return;
      const nextPreviewMatch = pickNextAfterBulkRemoval(
        remainingEntries,
        publishedActiveOrigIdx,
        (cand, nextIdx) => buildBatchCardPreview(cand, nextIdx, isSfxBatch)
      );
      if (nextPreviewMatch?.preview) {
        store.togglePreviewTrack(nextPreviewMatch.preview);
      } else {
        store.closeNowPlaying();
      }
    };

    if (isCsv) {
      if (added > 0 && failed === 0 && remaining.length === 0) {
        store.toast(`Published ${added} ${isSfxBatch ? 'SFX' : 'track(s)'} to catalogue.`);
        csvItems = [];
        csvTitle = '';
        csvContentType = 'music';
        bulkFillOpen = false;
      } else {
        csvItems = remaining;
        if (added > 0) {
          store.toast(`Published ${added} track(s). ${failed ? `${failed} need attention — see card details.` : `${remaining.length} remaining.`}`);
        } else {
          store.toast(lastError || 'Fill all missing required fields before publishing.');
        }
      }
      store.notify();
      advanceBulkPreview();
      return;
    }

    batchItems = remaining;
    if (batchItems.length === 0) {
      batchTitle = '';
      batchInputText = '';
      batchContentType = 'music';
      bulkFillOpen = false;
      store.toast(`Published ${added} ${isSfxBatch ? 'SFX' : 'track(s)'} to catalogue.`);
    } else {
      if (added > 0 && failed === 0) {
        store.toast(`Published ${added} ${isSfxBatch ? 'SFX' : 'track(s)'}. ${batchItems.length} draft(s) remaining.`);
      } else if (added > 0 && failed > 0) {
        store.toast(`Published ${added} track(s). ${failed} need attention — see card details.`);
      } else {
        store.toast(lastError || `Fill all missing required fields before publishing.`);
      }
    }
    writeStoredAdminDrafts();
    store.notify();
    advanceBulkPreview();
  });

  bindAdminTrackRowButtons();

  document.getElementById('admin-filter-all-btn')?.addEventListener('click', () => {
    adminTrackFilterMode = 'all';
    adminTracksVisibleLimit = 100;
    refreshAdminTracksInPlace();
  });

  document.getElementById('admin-filter-year-review-btn')?.addEventListener('click', () => {
    adminTrackFilterMode = 'needs_year_review';
    adminTracksVisibleLimit = 100;
    refreshAdminTracksInPlace();
  });

  document.getElementById('admin-track-search')?.addEventListener('input', (e) => {
    adminTrackQuery = e.target.value;
    adminTracksVisibleLimit = 100;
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
          adminTracksVisibleLimit = 100;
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
    adminTracksVisibleLimit = 100;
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
    singleInvalidKeys = new Set();
    singlePublishError = '';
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
        maxDim: 800,
        quality: 0.82,
        maxBytes: 150 * 1024
      });
      prebuiltDraftThumb = compressed;
      const input = document.getElementById('pre-thumb-url');
      if (input) input.value = compressed;
      store.toast('Cover thumbnail compressed & ready — click Save.');
    } catch (err) {
      e.target.value = '';
      store.toast(err?.message || 'Thumbnail exceeds 150 KB limit.');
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
      editingEventKey = {
        id: btn.dataset.eventId || '',
        catalogStyle: btn.dataset.eventStyle || 'both'
      };
      eventFormError = '';
      eventDraftThumb = '';
      store.notify();
    });
  });

  document.getElementById('cancel-edit-event')?.addEventListener('click', () => {
    editingEventKey = null;
    eventFormError = '';
    eventDraftThumb = '';
    store.notify();
  });

  document.getElementById('new-ev-thumb-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await optimizeImageForUpload(file, {
        maxDim: 800,
        quality: 0.82,
        maxBytes: 150 * 1024
      });
      eventDraftThumb = compressed;
      const input = document.getElementById('new-ev-thumb');
      if (input) input.value = compressed;
      store.toast('Event thumbnail compressed & ready — click Save.');
    } catch (err) {
      e.target.value = '';
      store.toast(err?.message || 'Event thumbnail exceeds 150 KB limit.');
    }
  });

  document.getElementById('add-event-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    eventFormError = '';
    const name = document.getElementById('new-ev-name').value;
    const subtitle = document.getElementById('new-ev-sub').value;
    const catalogStyle = document.getElementById('new-ev-focus')?.value || 'both';
    const thumbnail = document.getElementById('new-ev-thumb').value.trim();

    if (editingEventKey) {
      const res = await store.updateEventCard(editingEventKey, {
        id: name,
        subtitle,
        thumbnail,
        catalogStyle
      });
      if (res?.error) {
        eventFormError = res.error;
        store.notify();
      } else {
        editingEventKey = null;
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
    if (res?.error) {
      eventFormError = res.error;
      store.notify();
    } else {
      eventDraftThumb = '';
      e.target.reset();
    }
  });

  document.querySelectorAll('.remove-event-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.eventId || '';
      const targetStyle = btn.dataset.eventStyle || 'both';
      if (
        editingEventKey &&
        editingEventKey.id === targetId &&
        editingEventKey.catalogStyle === targetStyle
      ) {
        editingEventKey = null;
        eventFormError = '';
        eventDraftThumb = '';
      }
      store.removeEventCard({ id: targetId, catalogStyle: targetStyle });
    });
  });

  let draggedEventRef = null;
  document.querySelectorAll('.dnd-event-row').forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      draggedEventRef = {
        id: row.dataset.dndEventId || '',
        catalogStyle: row.dataset.dndEventStyle || 'both'
      };
      row.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', JSON.stringify(draggedEventRef));
      }
    });
    row.addEventListener('dragover', (e) => {
      if (!draggedEventRef?.id) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      row.classList.add('is-drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('is-drag-over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('is-drag-over');
      let srcRef = draggedEventRef;
      if (!srcRef?.id) {
        try {
          srcRef = JSON.parse(e.dataTransfer?.getData('text/plain') || 'null');
        } catch {
          srcRef = null;
        }
      }
      const targetRef = {
        id: row.dataset.dndEventId || '',
        catalogStyle: row.dataset.dndEventStyle || 'both'
      };
      draggedEventRef = null;
      if (
        srcRef?.id &&
        targetRef.id &&
        (srcRef.id !== targetRef.id || srcRef.catalogStyle !== targetRef.catalogStyle)
      ) {
        store.reorderEventCardById(srcRef, targetRef);
      }
    });
    row.addEventListener('dragend', () => {
      draggedEventRef = null;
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

  document.querySelectorAll('.move-sec-up-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.moveFilterSection(btn.dataset.secType, btn.dataset.secKey, -1);
    });
  });

  document.querySelectorAll('.move-sec-down-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.moveFilterSection(btn.dataset.secType, btn.dataset.secKey, 1);
    });
  });

  let draggedSec = null;
  document.querySelectorAll('.dnd-filter-section-card[draggable="true"]').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      if (e.target.closest('.dnd-tax-row')) return;
      draggedSec = {
        secType: card.dataset.dndSecType || filterManagerTab,
        key: card.dataset.dndSecKey || ''
      };
      card.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `${draggedSec.secType}:${draggedSec.key}`);
      }
    });
    card.addEventListener('dragover', (e) => {
      if (!draggedSec || draggedSec.secType !== (card.dataset.dndSecType || filterManagerTab)) return;
      if (draggedSec.key === card.dataset.dndSecKey) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      card.classList.add('is-drag-over');
    });
    card.addEventListener('dragleave', (e) => {
      if (!card.contains(e.relatedTarget)) card.classList.remove('is-drag-over');
    });
    card.addEventListener('drop', (e) => {
      if (!draggedSec) return;
      e.preventDefault();
      card.classList.remove('is-drag-over');
      const targetType = card.dataset.dndSecType || filterManagerTab;
      const targetKey = card.dataset.dndSecKey || '';
      const src = draggedSec;
      draggedSec = null;
      if (src && src.secType === targetType && src.key && targetKey && src.key !== targetKey) {
        store.reorderFilterSectionByKey(targetType, src.key, targetKey);
      }
    });
    card.addEventListener('dragend', () => {
      draggedSec = null;
      document.querySelectorAll('.dnd-filter-section-card').forEach((c) => c.classList.remove('is-dragging', 'is-drag-over'));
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
      e.stopPropagation();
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
      e.stopPropagation();
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      row.classList.add('is-drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('is-drag-over'));
    row.addEventListener('drop', (e) => {
      e.stopPropagation();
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

  if (store.state.adminTab === 'customers' && store.isWedHubAdmin()) {
    bindAdminCustomersEvents();
  }
}
