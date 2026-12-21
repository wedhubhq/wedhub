export const ERA_BUCKETS = ['Classic / Retro', '90s & 2000s', '2010s', 'Modern'];

export function normalizeEventLabel(raw = '') {
  return String(raw || '')
    .trim()
    .replace(/\s*\(\s*(?:south\s*asian|indian|western)\s*\)/gi, '')
    .trim();
}

export function normalizeVocalTypeValue(raw = '') {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  if (lower === 'with lyrics' || lower === 'vocals' || lower === 'lyrics' || lower === 'vocal') {
    return 'With Lyrics';
  }
  if (lower === 'instrumental' || lower === 'pure instrumental') {
    return 'Instrumental';
  }
  return clean;
}

export function normalizeCatalogStyleInput(raw = '') {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return '';
  if (clean === 'western' || clean === 'south_asian' || clean === 'both') return clean;
  if (clean.includes('both') || (clean.includes('indian') && clean.includes('western'))) return 'both';
  if (clean.includes('south') || clean.includes('indian')) return 'south_asian';
  if (clean.includes('west')) return 'western';
  return '';
}

export function splitMultiValue(val) {
  const items = Array.isArray(val) ? val : val === null || val === undefined ? [] : [val];
  const seen = new Set();
  const out = [];
  for (const item of items) {
    for (const part of String(item ?? '').split(',')) {
      const clean = part.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }
  return out;
}

export function parseCommaTags(val) {
  const items = Array.isArray(val) ? val : val === null || val === undefined ? [] : [val];
  const seen = new Set();
  const out = [];
  for (const item of items) {
    for (const part of String(item ?? '').split(',')) {
      const clean = part.trim().replace(/\s+/g, ' ').toLowerCase();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }
  return out;
}

export function matchesExactTag(rawTags, targetTag) {
  const target = String(targetTag ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!target) return true;
  return parseCommaTags(rawTags).includes(target);
}

export function normalizeLanguages(val) {
  if (Array.isArray(val)) {
    return Array.from(new Set(val.map((v) => String(v ?? '').trim()).filter(Boolean)));
  }
  const clean = String(val ?? '').trim();
  if (!clean) return [];
  return Array.from(new Set(clean.split(/[,/;\|]+/).map((v) => v.trim()).filter(Boolean)));
}

export const SEARCH_STOP_WORDS = new Set([
  'song',
  'songs',
  'music',
  'track',
  'tracks',
  'audio',
  'for',
  'the',
  'a',
  'in',
  'of',
  'wedding'
]);

const OLD_ERA_SYNONYMS = [
  'old',
  'retro',
  'vintage',
  'classic',
  'purane',
  'purana',
  'classic retro',
  '90s 2000s',
  '90s',
  '2000s',
  '80s',
  '70s'
];

const MODERN_ERA_SYNONYMS = ['new', 'latest', 'recent', 'fresh', 'modern', '2020s'];

const TOKEN_SYNONYM_MAP = {
  old: OLD_ERA_SYNONYMS,
  retro: OLD_ERA_SYNONYMS,
  vintage: OLD_ERA_SYNONYMS,
  classic: OLD_ERA_SYNONYMS,
  purane: OLD_ERA_SYNONYMS,
  purana: OLD_ERA_SYNONYMS,
  new: MODERN_ERA_SYNONYMS,
  latest: MODERN_ERA_SYNONYMS,
  recent: MODERN_ERA_SYNONYMS,
  fresh: MODERN_ERA_SYNONYMS
};

export function getReleaseYearBuckets(currentYear = new Date().getFullYear()) {
  const Y = Number(currentYear) || new Date().getFullYear();
  return [
    { key: 'current', label: `${Y}`, min: Y, max: Y },
    { key: 'prev_2y', label: `${Y - 2}–${Y - 1}`, min: Y - 2, max: Y - 1 },
    { key: 'prev_3_to_5y', label: `${Y - 5}–${Y - 3}`, min: Y - 5, max: Y - 3 },
    { key: 'from_2010', label: `2010–${Y - 6}`, min: 2010, max: Y - 6 },
    { key: 'pre_2010', label: 'Pre-2010', min: null, max: 2009 }
  ];
}

export const RELEASE_YEAR_BUCKETS = getReleaseYearBuckets().map((b) => b.label);

export function parseReleaseYearInt(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const m = String(raw).trim().match(/\b((?:19|20)\d{2})\b/);
  if (!m) return null;
  const y = Number(m[1]);
  const maxYear = new Date().getFullYear() + 1;
  if (!Number.isInteger(y) || y < 1900 || y > maxYear) return null;
  return y;
}

export function releaseYearToBucketKey(raw, currentYear = new Date().getFullYear()) {
  const y = parseReleaseYearInt(raw);
  if (y === null) return '';
  const match = getReleaseYearBuckets(currentYear).find(
    (b) => (b.min === null || y >= b.min) && (b.max === null || y <= b.max)
  );
  return match ? match.key : '';
}

export function releaseYearToBucket(raw, currentYear = new Date().getFullYear()) {
  const y = parseReleaseYearInt(raw);
  if (y === null) return '';
  const match = getReleaseYearBuckets(currentYear).find(
    (b) => (b.min === null || y >= b.min) && (b.max === null || y <= b.max)
  );
  return match ? match.label : '';
}

export function matchesReleaseYearBucket(
  releaseYear,
  bucketKeyOrLabel,
  currentYear = new Date().getFullYear()
) {
  const clean = String(bucketKeyOrLabel || '').trim();
  if (!clean) return true;
  const y = parseReleaseYearInt(releaseYear);
  if (y === null) return false;
  const norm = clean.replace(/[-–—]/g, '–').toLowerCase();
  const bucket = getReleaseYearBuckets(currentYear).find(
    (b) => b.key === clean || b.label.replace(/[-–—]/g, '–').toLowerCase() === norm
  );
  if (!bucket) return false;
  return (bucket.min === null || y >= bucket.min) && (bucket.max === null || y <= bucket.max);
}

export function yearToEraBucket(year) {
  const y = Number(String(year || '').trim().slice(0, 4));
  if (!y || Number.isNaN(y) || y < 1920 || y > new Date().getFullYear() + 2) return '';
  if (y < 1990) return 'Classic / Retro';
  if (y <= 2009) return '90s & 2000s';
  if (y <= 2019) return '2010s';
  return 'Modern';
}

export function normalizeEraValue(raw = '') {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (ERA_BUCKETS.includes(clean)) return clean;

  const lower = clean.toLowerCase();
  if (lower.includes('classic') || lower.includes('retro') || /\b(?:50s|60s|70s|80s)\b/.test(lower)) {
    return 'Classic / Retro';
  }
  if (lower.includes('90s') || lower.includes('2000s') || lower.includes('1990s') || lower.includes('00s')) {
    return '90s & 2000s';
  }
  if (lower.includes('2010s')) {
    return '2010s';
  }
  if (lower.includes('modern') || lower.includes('2020s')) {
    return 'Modern';
  }
  if (/^\d{4}$/.test(lower)) {
    return yearToEraBucket(lower);
  }
  return clean;
}

export function normalizeSearchText(str = '') {
  return String(str || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[/\\|_,.;:()[\]{}"'`~!@#$%^*+=?<>–—-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseSearchQuery(rawQuery = '') {
  const normalized = normalizeSearchText(rawQuery);
  if (!normalized) return { normalized: '', tokenGroups: [] };
  const rawTokens = normalized.split(' ').filter(Boolean);
  const meaningful = rawTokens.filter((tok) => !SEARCH_STOP_WORDS.has(tok));
  const tokens = meaningful.length > 0 ? meaningful : rawTokens;
  const tokenGroups = tokens.map((tok) => {
    const syns = TOKEN_SYNONYM_MAP[tok];
    return syns ? Array.from(new Set([tok, ...syns])) : [tok];
  });
  return { normalized, tokenGroups };
}

function focusSearchTerms(catalogStyle = 'both') {
  const style = String(catalogStyle || '').toLowerCase();
  if (style === 'western') return 'western';
  if (style === 'south_asian') return 'indian south asian';
  return 'both western indian south asian';
}

function flattenCustomFilterValues(customFilters) {
  if (!customFilters || typeof customFilters !== 'object') return '';
  const parts = [];
  for (const val of Object.values(customFilters)) {
    if (Array.isArray(val)) {
      parts.push(val.join(' '));
    } else if (val !== null && val !== undefined) {
      parts.push(String(val));
    }
  }
  return parts.join(' ');
}

export function buildTrackSearchHaystack(track, { titleArtistOnly = false } = {}) {
  if (!track) return '';
  if (titleArtistOnly) {
    return normalizeSearchText(
      track.contentType === 'sfx' ? track.title || '' : `${track.title || ''} ${track.artist || ''}`
    );
  }

  const events = Array.isArray(track.events) ? track.events.join(' ') : track.event || '';
  const feels = Array.isArray(track.feels) ? track.feels.join(' ') : track.feel || '';
  const normalizedEra = normalizeEraValue(track.era || '');
  const releaseYearInt = parseReleaseYearInt(track.releaseYear);
  const releaseYearBucket = releaseYearInt ? releaseYearToBucket(releaseYearInt) : '';
  const customVals = flattenCustomFilterValues(track.customFilters);

  const languagesStr = normalizeLanguages(track.languages?.length ? track.languages : track.language).join(' ');

  const combined = [
    track.title || '',
    track.artist || '',
    languagesStr,
    releaseYearInt ? String(releaseYearInt) : '',
    releaseYearBucket,
    track.era || '',
    normalizedEra,
    feels,
    track.genre || '',
    track.pace || '',
    events,
    focusSearchTerms(track.catalogStyle),
    track.notes || '',
    track.sfxCategory || '',
    track.vocalType || '',
    track.source || '',
    customVals
  ]
    .filter(Boolean)
    .join(' ');

  return normalizeSearchText(combined);
}

export function parseDurationToSeconds(rawDuration) {
  if (rawDuration === null || rawDuration === undefined) return null;
  if (typeof rawDuration === 'number') {
    return Number.isFinite(rawDuration) && rawDuration >= 0 ? Math.round(rawDuration) : null;
  }
  const clean = String(rawDuration).trim();
  if (!clean) return null;

  if (/^\d+(?:\.\d+)?$/.test(clean)) {
    const secs = Number(clean);
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs) : null;
  }

  const parts = clean.split(':').map((p) => p.trim());
  if (parts.length !== 2 && parts.length !== 3) return null;
  if (parts.some((p) => !/^\d+$/.test(p))) return null;

  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;

  if (nums.length === 2) {
    const [mins, secs] = nums;
    if (secs >= 60) return null;
    return mins * 60 + secs;
  }
  const [hours, mins, secs] = nums;
  if (mins >= 60 || secs >= 60) return null;
  return hours * 3600 + mins * 60 + secs;
}

export function durationToLengthBucket(rawDuration, { fallback = '' } = {}) {
  const totalSeconds = parseDurationToSeconds(rawDuration);
  if (totalSeconds === null || totalSeconds <= 0) return fallback;
  if (totalSeconds < 180) return 'Under 3:00';
  if (totalSeconds <= 225) return '3:00 - 3:45';
  if (totalSeconds <= 255) return '3:45 - 4:15';
  return '4:15+';
}

export function normalizeLengthBucketLabel(raw = '') {
  return String(raw ?? '')
    .trim()
    .replace(/[–—]/g, '-')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function getTrackLengthBucket(track) {
  if (!track || typeof track !== 'object') return '';
  const fromDuration = durationToLengthBucket(track.duration);
  if (fromDuration) return fromDuration;
  const fallbackBucket = String(track.lengthBucket ?? track.length_bucket ?? '').trim();
  return fallbackBucket || '';
}

export function matchesTrackSearch(track, parsedOrRawQuery, { titleArtistOnly = false } = {}) {
  const parsed =
    parsedOrRawQuery && typeof parsedOrRawQuery === 'object' && Array.isArray(parsedOrRawQuery.tokenGroups)
      ? parsedOrRawQuery
      : parseSearchQuery(parsedOrRawQuery || '');

  if (!parsed.tokenGroups.length) return true;
  if (titleArtistOnly) {
    const haystack = buildTrackSearchHaystack(track, { titleArtistOnly: true });
    if (!haystack) return false;
    return parsed.tokenGroups.every((candidates) =>
      candidates.some((cand) => haystack.includes(cand))
    );
  }

  const nonTagHaystack = buildTrackSearchHaystack(track, { titleArtistOnly: false });
  const exactTags = parseCommaTags(track?.hiddenTags);

  if (typeof parsedOrRawQuery === 'string') {
    const rawTagQuery = parsedOrRawQuery.trim().replace(/\s+/g, ' ').toLowerCase();
    if (rawTagQuery && exactTags.includes(rawTagQuery)) return true;
  }

  const exactTagSet = new Set();
  const exactTagTokenLists = [];
  for (const tag of exactTags) {
    const normTag = normalizeSearchText(tag);
    if (!normTag) continue;
    exactTagSet.add(normTag);
    const parts = normTag.split(' ').filter(Boolean);
    if (parts.length) exactTagTokenLists.push(parts);
  }

  if (exactTagSet.has(parsed.normalized)) return true;

  const rawTokens = parsed.normalized.split(' ').filter(Boolean);
  const skipStopWords = rawTokens.some((tok) => !SEARCH_STOP_WORDS.has(tok));
  const memo = new Map();

  function canMatch(idx) {
    if (idx === rawTokens.length) return true;
    if (memo.has(idx)) return memo.get(idx);

    let matched = false;

    // Option A: Exact contiguous match against a complete comma-separated tag entry.
    for (const tagTokens of exactTagTokenLists) {
      if (idx + tagTokens.length > rawTokens.length) continue;
      let allEqual = true;
      for (let k = 0; k < tagTokens.length; k++) {
        if (rawTokens[idx + k] !== tagTokens[k]) {
          allEqual = false;
          break;
        }
      }
      if (allEqual && canMatch(idx + tagTokens.length)) {
        matched = true;
        break;
      }
    }

    // Option B: Match a single token against non-tag metadata/title/artist haystack (or skip stop words).
    if (!matched) {
      const tok = rawTokens[idx];
      if (skipStopWords && SEARCH_STOP_WORDS.has(tok)) {
        matched = canMatch(idx + 1);
      } else if (nonTagHaystack) {
        const syns = TOKEN_SYNONYM_MAP[tok];
        const candidates = syns ? Array.from(new Set([tok, ...syns])) : [tok];
        if (candidates.some((cand) => nonTagHaystack.includes(cand))) {
          matched = canMatch(idx + 1);
        }
      }
    }

    memo.set(idx, matched);
    return matched;
  }

  return canMatch(0);
}

// Deterministic FNV-1a 32-bit hash per track ID + seed so pagination never shifts, skips, or duplicates.
export function seededRank(seed, trackId) {
  const input = `${seed}:${trackId}`;
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function getTrackSearchRelevanceTier(track, parsedOrRawQuery, { titleArtistOnly = false } = {}) {
  const parsed =
    parsedOrRawQuery && typeof parsedOrRawQuery === 'object' && Array.isArray(parsedOrRawQuery.tokenGroups)
      ? parsedOrRawQuery
      : parseSearchQuery(parsedOrRawQuery || '');

  if (!parsed.tokenGroups.length) return 0;

  const normTitle = normalizeSearchText(track?.title || '');
  const rawArtist = track?.contentType === 'sfx' ? '' : String(track?.artist || '');
  const normArtist = normalizeSearchText(rawArtist);
  const normArtistParts = rawArtist
    .split(/[|,;&]+|\b(?:ft\.?|feat\.?|featuring)\b/i)
    .map((part) => normalizeSearchText(part))
    .filter(Boolean);
  const normTitleArtist = [normTitle, normArtist].filter(Boolean).join(' ');

  const qNorm = parsed.normalized || '';
  const primaryTokens = parsed.tokenGroups.map((group) => group[0]).filter(Boolean);
  const meaningfulPhrase = primaryTokens.join(' ');

  // Tier 6: Exact title match
  if (normTitle && (normTitle === qNorm || (meaningfulPhrase && normTitle === meaningfulPhrase))) {
    return 6;
  }

  // Tier 5: Title starts with query OR exact artist match (full artist string or pipe/collab part)
  const titleStartsWith =
    normTitle &&
    ((qNorm && normTitle.startsWith(qNorm)) || (meaningfulPhrase && normTitle.startsWith(meaningfulPhrase)));
  const exactArtist =
    normArtist &&
    (normArtist === qNorm ||
      (meaningfulPhrase && normArtist === meaningfulPhrase) ||
      normArtistParts.some((part) => part === qNorm || (meaningfulPhrase && part === meaningfulPhrase)));
  if (titleStartsWith || exactArtist) {
    return 5;
  }

  // Tier 4: Full phrase in title OR all primary tokens in title
  const fullInTitle =
    normTitle &&
    ((qNorm && normTitle.includes(qNorm)) ||
      (meaningfulPhrase && normTitle.includes(meaningfulPhrase)) ||
      (primaryTokens.length > 0 && primaryTokens.every((tok) => normTitle.includes(tok))));
  if (fullInTitle) {
    return 4;
  }

  // Tier 3: Full phrase in artist OR all primary tokens in artist
  const fullInArtist =
    normArtist &&
    ((qNorm && normArtist.includes(qNorm)) ||
      (meaningfulPhrase && normArtist.includes(meaningfulPhrase)) ||
      (primaryTokens.length > 0 && primaryTokens.every((tok) => normArtist.includes(tok))));
  if (fullInArtist) {
    return 3;
  }

  // Tier 2: All primary tokens covered across title + artist combined
  if (primaryTokens.length > 0 && normTitleArtist && primaryTokens.every((tok) => normTitleArtist.includes(tok))) {
    return 2;
  }

  // Tier 1: Partial title or artist token match
  if (primaryTokens.some((tok) => (normTitle && normTitle.includes(tok)) || (normArtist && normArtist.includes(tok)))) {
    return 1;
  }

  // Tier 0: Metadata / tag / event / mood / genre / keyword match (never emitted for tag-only tracks when titleArtistOnly is enforced by caller)
  void titleArtistOnly;
  return 0;
}

export function getLanguageMatchScore(track, selectedLanguages) {
  const selected = normalizeLanguages(selectedLanguages).map((v) => v.toLowerCase());
  if (selected.length < 2) return 0;
  const selectedSet = new Set(selected);
  const trackLangs = normalizeLanguages(track?.languages?.length ? track.languages : track?.language).map((v) =>
    v.toLowerCase()
  );
  let hits = 0;
  trackLangs.forEach((l) => {
    if (selectedSet.has(l)) hits += 1;
  });
  return hits;
}

export function sortTracksWithTieredShuffle(
  tracks,
  { seed = '', parsedQuery = null, titleArtistOnly = false, selectedLanguages = [] } = {}
) {
  const list = Array.isArray(tracks) ? tracks : [];
  const parsed =
    parsedQuery && typeof parsedQuery === 'object' && Array.isArray(parsedQuery.tokenGroups)
      ? parsedQuery
      : parsedQuery
        ? parseSearchQuery(parsedQuery)
        : null;
  const hasQuery = Boolean(parsed && parsed.tokenGroups.length > 0);
  const seedStr = String(seed ?? '');

  return list
    .map((track) => ({
      track,
      tier: hasQuery ? getTrackSearchRelevanceTier(track, parsed, { titleArtistOnly }) : 0,
      langScore: getLanguageMatchScore(track, selectedLanguages),
      rank: seededRank(seedStr, track?.id ?? '')
    }))
    .sort((a, b) => {
      if (hasQuery && b.tier !== a.tier) return b.tier - a.tier;
      if (b.langScore !== a.langScore) return b.langScore - a.langScore;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return String(a.track?.id ?? '').localeCompare(String(b.track?.id ?? ''));
    })
    .map((entry) => entry.track);
}

export function buildShuffleSignature(scope, { contentType = '', focus = '', filters = null, query = '' } = {}) {
  const filterParts = [];
  if (filters && typeof filters === 'object') {
    const keys = Object.keys(filters).sort();
    for (const key of keys) {
      const val = filters[key];
      if (Array.isArray(val)) {
        const cleaned = Array.from(
          new Set(val.map((v) => String(v ?? '').trim().toLowerCase()).filter(Boolean))
        ).sort();
        if (cleaned.length) {
          filterParts.push(`${key}=${cleaned.join(',')}`);
        }
      } else if (typeof val === 'boolean') {
        if (val) filterParts.push(`${key}=1`);
      } else if (val !== null && val !== undefined) {
        const cleaned = String(val).trim().toLowerCase();
        if (cleaned) {
          filterParts.push(`${key}=${cleaned}`);
        }
      }
    }
  }
  return [
    String(scope || 'default').trim().toLowerCase(),
    String(contentType || '').trim().toLowerCase(),
    String(focus || '').trim().toLowerCase(),
    filterParts.join('&'),
    normalizeSearchText(query || '')
  ].join('|');
}

function resolveDefaultLocalStorage() {
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function createRepeatVisitSeedManager({
  storage = undefined,
  storageKey = 'wedhub_last_shuffle_seeds_v1',
  maxEntries = 40,
  seedFactory = null
} = {}) {
  const backingStorage = storage === undefined ? resolveDefaultLocalStorage() : storage;
  const max = Math.max(1, Number(maxEntries) || 40);
  let seq = 0;
  const makeSeed =
    typeof seedFactory === 'function'
      ? seedFactory
      : () => `${Date.now().toString(36)}-${(++seq).toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  const lastSeedBySignature = new Map();
  if (backingStorage && typeof backingStorage.getItem === 'function') {
    try {
      const raw = backingStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' && v) {
              lastSeedBySignature.set(k, v);
            }
          }
        }
      }
    } catch {
      // Ignore corrupt or blocked storage.
    }
  }

  let activeSignature = null;
  let activeSeed = null;

  function persist() {
    if (!backingStorage || typeof backingStorage.setItem !== 'function') return;
    try {
      const obj = {};
      for (const [k, v] of lastSeedBySignature.entries()) {
        obj[k] = v;
      }
      backingStorage.setItem(storageKey, JSON.stringify(obj));
    } catch {
      // Ignore quota/privacy storage errors.
    }
  }

  function recordSeed(sig, seed) {
    lastSeedBySignature.delete(sig);
    lastSeedBySignature.set(sig, seed);
    while (lastSeedBySignature.size > max) {
      const oldestKey = lastSeedBySignature.keys().next().value;
      if (oldestKey === undefined) break;
      lastSeedBySignature.delete(oldestKey);
    }
    persist();
  }

  function nextDistinctSeed(avoid) {
    let candidate = String(makeSeed() || '');
    for (let i = 0; i < 8 && (!candidate || avoid.has(candidate)); i++) {
      candidate = String(makeSeed() || '');
    }
    if (!candidate || avoid.has(candidate)) {
      candidate = `${candidate || 's'}-${++seq}-${Date.now().toString(36)}`;
    }
    return candidate;
  }

  function getSeedForSignature(signature) {
    const sig = String(signature || 'default');
    if (sig === activeSignature && activeSeed) {
      return activeSeed;
    }
    const prevForSig = lastSeedBySignature.get(sig);
    const avoid = new Set([prevForSig, activeSeed].filter(Boolean));
    const fresh = nextDistinctSeed(avoid);
    activeSignature = sig;
    activeSeed = fresh;
    recordSeed(sig, fresh);
    return fresh;
  }

  function reseedActive(signature = activeSignature) {
    const sig = String(signature || 'default');
    const prevForSig = lastSeedBySignature.get(sig);
    const avoid = new Set([prevForSig, activeSeed].filter(Boolean));
    const fresh = nextDistinctSeed(avoid);
    activeSignature = sig;
    activeSeed = fresh;
    recordSeed(sig, fresh);
    return fresh;
  }

  function getActiveSeed() {
    return activeSeed || getSeedForSignature('default');
  }

  return {
    getSeedForSignature,
    reseedActive,
    getActiveSeed
  };
}
