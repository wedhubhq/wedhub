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
  if (Array.isArray(val)) {
    return Array.from(new Set(val.map((v) => String(v ?? '').trim()).filter(Boolean)));
  }
  const clean = String(val ?? '').trim();
  if (!clean) return [];
  return Array.from(new Set(clean.split(/[,;|]+/).map((v) => v.trim()).filter(Boolean)));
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

  const hidden = Array.isArray(track.hiddenTags) ? track.hiddenTags.join(' ') : track.hiddenTags || '';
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
    hidden,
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
  const haystack = buildTrackSearchHaystack(track, { titleArtistOnly });
  if (!haystack) return false;

  return parsed.tokenGroups.every((candidates) =>
    candidates.some((cand) => haystack.includes(cand))
  );
}
