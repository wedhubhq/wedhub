/**
 * Server-side 3-layer track metadata enrichment helper for WedHub Music.
 * Strictly reads process.env.GEMINI_API_KEY on the server and maps all
 * outputs to exact Curator Console dropdown options.
 */

import { extractYearInt, verifyTrackReleaseYear } from './releaseYearVerifier.js';

export const GEMINI_PRIMARY_MODEL = 'gemini-3.8-flash';
export const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

/**
 * Exact allowed dropdown option values extracted from Curator Console
 * (src/data/seed.js, src/pages/admin.js, and live filter_sections).
 */
export const ALLOWED_CURATOR_OPTIONS = {
  language: [
    'Hindi',
    'English',
    'Instrumental',
    'Punjabi',
    'Marathi',
    'Tamil',
    'Telugu',
    'Malayalam',
    'Kannada',
    'Nepali',
    'Rajastani',
    'Urdu',
    'French'
  ],
  events: [
    'Pre-Wedding',
    'Engagement',
    'Haldi',
    'Mehndi',
    'Sangeet',
    'Pooja',
    'Baraat',
    'Wedding',
    'Nikah',
    'Reception',
    'Afterparty',
    'Vidhai',
    'Birthday',
    'Baby Shower'
  ],
  feels: [
    'Romantic',
    'Emotional',
    'Soulful / Intimate',
    'Uplifting',
    'Happy / Joyful',
    'Energetic / Party',
    'Cinematic / Epic',
    'Dreamy / Ethereal',
    'Nostalgic',
    'Playful / Fun',
    'Dramatic / Intense'
  ],
  genres: [
    'Bollywood',
    'Indie',
    'Acoustic / Unplugged',
    'Cinematic / Score',
    'Pop',
    'Classical / Sufi',
    'Punjabi / Bhangra',
    'Folk / Traditional',
    'Jazz / Vintage',
    'Lo-Fi / Chill',
    'R&B / Soul',
    'Electronic',
    'Electronic / House',
    'Ambient / Minimal',
    'Rock / Alternative',
    'Qawwali / Devotional',
    'EDM'
  ],
  paces: ['Slow', 'Mid', 'Fast'],
  eras: ['Classic / Retro', '90s & 2000s', '2010s', 'Modern'],
  vocalGenders: ['Male', 'Female', 'Duet'],
  vocalTypes: ['With Lyrics', 'Instrumental'],
  instruments: [
    'Piano',
    'Synth / Pads',
    'Harmonium',
    'Acoustic Guitar',
    'Electric Guitar',
    'Violin',
    'Cello',
    'Orchestral Strings',
    'Harp',
    'Ukulele',
    'Sitar',
    'Santoor',
    'Sarangi',
    'Sarod',
    'Flute / Bansuri',
    'Shehnai',
    'Saxophone',
    'Brass / Horns',
    'Tabla',
    'Dhol / Dholak',
    'Drums / Percussion',
    'Claps / Snaps'
  ],
  catalogStyles: ['both', 'western', 'south_asian']
};

const ITUNES_MAX_RPM = 17; // Strictly under 18 req/min
const ITUNES_WINDOW_MS = 60_000;
const ITUNES_MIN_GAP_MS = 450;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 400;

const itunesRequestTimestamps = [];
let itunesQueue = Promise.resolve();
const itunesSearchCache = new Map();
const deezerSearchCache = new Map();
const lrclibCache = new Map();
const enrichmentResultCache = new Map();

const USD_TO_INR = 86;
const PAID_INPUT_USD_PER_M = 0.30;
const PAID_OUTPUT_USD_PER_M = 2.50;
const PAID_GROUNDING_USD_PER_REQ = 0.003;

export function estimateGeminiCostInr({ tierUsed = 'free', inputTokens = 0, outputTokens = 0, groundingCalls = 0 }) {
  if (tierUsed !== 'paid') return 0;
  const inCostUsd = (Math.max(0, Number(inputTokens) || 0) / 1_000_000) * PAID_INPUT_USD_PER_M;
  const outCostUsd = (Math.max(0, Number(outputTokens) || 0) / 1_000_000) * PAID_OUTPUT_USD_PER_M;
  const groundCostUsd = Math.max(0, Number(groundingCalls) || 0) * PAID_GROUNDING_USD_PER_REQ;
  const totalInr = (inCostUsd + outCostUsd + groundCostUsd) * USD_TO_INR;
  if (totalInr <= 0 && (inputTokens > 0 || outputTokens > 0)) return 0.01;
  return Math.round(totalInr * 100) / 100;
}

export function extractJsonObjectFromText(rawText = '') {
  const txt = String(rawText || '').trim();
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    // Strip markdown code fences or prose around JSON object
  }
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // fall through
    }
  }
  const firstBrace = txt.indexOf('{');
  if (firstBrace >= 0) {
    const balanced = extractBalancedJsonObject(txt, firstBrace);
    if (balanced) {
      try {
        return JSON.parse(balanced);
      } catch {
        return null;
      }
    }
  }
  return null;
}

function getCached(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function setCached(map, key, value) {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { at: Date.now(), value });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForItunesSlot({ maxWaitMs = 2000 } = {}) {
  let acquired = true;
  const run = async () => {
    const now = Date.now();
    while (itunesRequestTimestamps.length && now - itunesRequestTimestamps[0] >= ITUNES_WINDOW_MS) {
      itunesRequestTimestamps.shift();
    }
    if (itunesRequestTimestamps.length >= ITUNES_MAX_RPM) {
      const waitMs = Math.max(250, ITUNES_WINDOW_MS - (now - itunesRequestTimestamps[0]) + 150);
      if (waitMs > maxWaitMs) {
        acquired = false;
        return;
      }
      await sleep(waitMs);
      const after = Date.now();
      while (itunesRequestTimestamps.length && after - itunesRequestTimestamps[0] >= ITUNES_WINDOW_MS) {
        itunesRequestTimestamps.shift();
      }
    } else if (itunesRequestTimestamps.length > 0) {
      const sinceLast = now - itunesRequestTimestamps[itunesRequestTimestamps.length - 1];
      if (sinceLast < ITUNES_MIN_GAP_MS) {
        const waitGap = ITUNES_MIN_GAP_MS - sinceLast;
        if (waitGap > maxWaitMs) {
          acquired = false;
          return;
        }
        await sleep(waitGap);
      }
    }
    itunesRequestTimestamps.push(Date.now());
  };

  itunesQueue = itunesQueue.then(run, run);
  await itunesQueue;
  return acquired;
}

export function clearEnrichmentCachesForTesting() {
  itunesSearchCache.clear();
  deezerSearchCache.clear();
  lrclibCache.clear();
  enrichmentResultCache.clear();
  musicBrainzCache.clear();
  filmYearCache.clear();
  itunesRequestTimestamps.length = 0;
  musicBrainzCooldownUntil = 0;
  spotifyCooldownUntil = 0;
  spotifyTokenCache = { token: '', expiresAt: 0 };
}

export function formatDurationMs(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '';
  const totalSec = Math.max(1, Math.round(num / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function eraFromReleaseDate(releaseDate = '') {
  const match = String(releaseDate || '').match(/(\d{4})/);
  if (!match) return '';
  const year = Number(match[1]);
  const currentYear = new Date().getFullYear();
  if (!Number.isFinite(year) || year < 1920 || year > currentYear + 2) return '';
  if (year < 1990) return 'Classic / Retro';
  if (year <= 2009) return '90s & 2000s';
  if (year <= 2019) return '2010s';
  return 'Modern';
}

export function computeLengthBucketFromDuration(duration = '') {
  const parts = String(duration || '').trim().split(':').map(Number);
  if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n) || n < 0)) return '';
  const total = parts[0] * 60 + parts[1];
  if (total <= 0) return '';
  if (total < 180) return 'Under 3:00';
  if (total <= 225) return '3:00 - 3:45';
  if (total <= 255) return '3:45 - 4:15';
  return '4:15+';
}

export function extractYouTubeId(rawUrl = '') {
  try {
    const u = new URL(String(rawUrl || '').trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const seg = u.pathname.replace(/^\/+/, '').split('/')[0] || '';
      return /^[A-Za-z0-9_-]{6,}$/.test(seg) ? seg : null;
    }
    if (host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') {
        const v = u.searchParams.get('v') || '';
        return /^[A-Za-z0-9_-]{6,}$/.test(v) ? v : null;
      }
      const match = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{6,})/);
      if (match) return match[1];
    }
  } catch {
    // Fallback regex below
  }
  const fallback = String(rawUrl || '').match(/(?:v=|youtu\.be\/|embed\/|shorts\/|live\/)([A-Za-z0-9_-]{6,})/);
  return fallback ? fallback[1] : null;
}

const isGenericChannelArtist = (name = '') => {
  const cleaned = String(name || '')
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
    .replace(/\s*-\s*Topic$/i, '')
    .trim();
  if (!cleaned) return true;
  return /^(?:release|various\s+artists?|auto-?generated\s+by\s+youtube|autogenerated\s+by\s+youtube|topic|t-series|sony\s*music(?:\s*india)?|zee\s*music(?:\s*company)?|yrf|tips(?:\s*official)?|saregama|vevo|speed\s*records|shemaroo|music|unknown(?:\s+artist)?)$/i.test(
    cleaned
  );
};

const isStudioOrLabelSegment = (seg = '') => {
  const cleaned = String(seg || '')
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
    .trim();
  if (!cleaned) return true;
  if (isGenericChannelArtist(cleaned)) return true;
  if (/vevo$/i.test(cleaned) || /^\d{2,4}s?\s*hd$/i.test(cleaned)) return true;
  return /\b(?:studios?|records?|recordz|entertainment|films?|productions?|pictures|creations?|media|label|playback|music\s*(?:company|india|world|label|playback)?|official\s*(?:channel|music)?)\b/i.test(
    cleaned
  );
};

const isDescriptorPipeSegment = (seg = '') =>
  /^(?:(?:holi|wedding|haldi|mehndi|sangeet|baraat|romantic|sad|party|new|latest|hindi|punjabi|indie|official|full|lyrical|lyric|video|audio)\s+(?:song|video|track|audio|mix)|songs?|audio|video|4k|hd|uhd|lyrics?|lyrical|full\s+video|full\s+song|lyrical\s+video|4k\s+video|hd\s+video)$/i.test(
    String(seg || '').trim()
  );

function extractFilmHintFromSegment(seg = '') {
  const clean = String(seg || '').replace(/\s+/g, ' ').trim();
  if (!clean) return { isFilm: false, filmName: '', languageHint: '' };
  const prefixMovie = clean.match(/^(?:movie|film)\s*[-:]?\s+(.+)$/i);
  if (prefixMovie && prefixMovie[1]) {
    return { isFilm: true, filmName: prefixMovie[1].trim(), languageHint: '' };
  }
  const suffixMovie = clean.match(
    /^(.+?)\s+(?:(telugu|tamil|hindi|marathi|malayalam|kannada|punjabi)\s+)?(?:movie|film)$/i
  );
  if (suffixMovie && suffixMovie[1]) {
    return {
      isFilm: true,
      filmName: suffixMovie[1].trim(),
      languageHint: suffixMovie[2] ? suffixMovie[2].trim() : ''
    };
  }
  return { isFilm: false, filmName: '', languageHint: '' };
}

export function detectTrackVariantKind(title = '') {
  const s = String(title || '').toLowerCase();
  if (!s) return '';
  if (/\blofi\b|\blo-fi\b|\bslowed\b|\breverb\b|\bflip\b/.test(s)) return 'lofi';
  if (/\bvocals?\s+only\b|\bacapella\b|\ba\s*cappella\b/.test(s)) return 'vocals_only';
  if (/\bremix\b|\bmashup\b|\bbootleg\b|\bclub\s*mix\b|\bdj\s+mix\b/.test(s)) return 'remix';
  if (/\bacoustic\b/.test(s)) return 'acoustic';
  if (/\bunplugged\b/.test(s)) return 'unplugged';
  if (/\breprise\b/.test(s)) return 'reprise';
  if (/\binstrumental\b|\bkaraoke\b|\bpiano\s+version\b/.test(s)) return 'instrumental';
  if (/\blive\b/.test(s)) return 'live';
  return '';
}

export function isShortOrClipVideo({ url = '', title = '', durationSec = 0, minDurationSec = 90 } = {}) {
  const u = String(url || '').trim();
  const t = String(title || '').trim();
  const dur = Number(durationSec || 0);
  if (/\/shorts\//i.test(u)) {
    return { rejected: true, reason: 'YouTube Shorts URL rejected' };
  }
  if (/#shorts?\b/i.test(t)) {
    return { rejected: true, reason: 'Title flagged as #shorts promo/clip' };
  }
  if (Number.isFinite(dur) && dur > 0 && dur < minDurationSec) {
    return { rejected: true, reason: `Clip duration ${dur}s is under minimum ${minDurationSec}s` };
  }
  return { rejected: false, reason: '' };
}

function parseReleaseDateParts(rawDate = '') {
  const s = String(rawDate || '').trim().slice(0, 10);
  const mDay = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (mDay) return { year: Number(mDay[1]), month: Number(mDay[2]), day: Number(mDay[3]), precision: 3, raw: s };
  const mMon = s.match(/^(\d{4})-(\d{2})$/);
  if (mMon) return { year: Number(mMon[1]), month: Number(mMon[2]), day: null, precision: 2, raw: s };
  const mYr = s.match(/^(\d{4})$/);
  if (mYr) return { year: Number(mYr[1]), month: null, day: null, precision: 1, raw: s };
  return null;
}

export function compareReleaseDatesEarliestFirst(aRaw = '', bRaw = '') {
  const a = parseReleaseDateParts(aRaw);
  const b = parseReleaseDateParts(bRaw);
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  if (a.year !== b.year) return a.year - b.year;
  if (a.month !== null && b.month !== null && a.month !== b.month) return a.month - b.month;
  if (a.day !== null && b.day !== null && a.day !== b.day) return a.day - b.day;
  // Prefer higher precision when year/month match; break ties cleanly
  return b.precision - a.precision;
}

function extractFeaturedArtistsFromSegment(segment = '') {
  const cleanedSeg = String(segment || '')
    .replace(/\b(?:official\s+music\s+video|official\s+lyric\s+video|official\s+video|official\s+audio|full\s+song|lyric\s+video|visualizer|4k|hd)\b/gi, '')
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
    .trim();
  if (!cleanedSeg) return [];
  return cleanedSeg
    .split(/\s*(?:\||,|&|\s+[-–—]\s+|\bft\.|\bft\b|\bfeat\.|\bfeat\b|\bfeaturing\b|\bwith\b|\bx\b)\s*/i)
    .map((p) =>
      p
        .replace(/\b(?:official|vevo|music\s*india|t-series|records)\b/gi, '')
        .replace(/#\w+/g, '')
        .replace(/^[.\-–—:,;&"“”'‘’()\[\]\s\u{1F300}-\u{1FAFF}]+|[.\-–—:,;&"“”'‘’()\[\]\s\u{1F300}-\u{1FAFF}]+$/gu, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((p) => p && !isGenericChannelArtist(p) && !isDescriptorPipeSegment(p));
}

/**
 * Normalizes any artist array or string into deduplicated pipe-delimited names ("Artist A | Artist B").
 * Splits spaced duo hyphens ("Garvit - Priyansh"), commas, &, ft., feat., while preserving unspaced hyphenated names ("Jay-Z", "Ne-Yo").
 */
export function formatArtistsPipe(artistListOrString) {
  const rawList = Array.isArray(artistListOrString)
    ? artistListOrString
    : [artistListOrString];
  const seen = new Set();
  const out = [];
  for (const rawItem of rawList) {
    const str = String(rawItem || '').trim();
    if (!str) continue;
    const parts = str
      .split(/\s*(?:\||,|&|\s+[-–—]\s+|\bft\.|\bft\b|\bfeat\.|\bfeat\b|\bfeaturing\b)\s*/i)
      .map((p) => p.replace(/^[.\s]+|[.\s]+$/g, '').replace(/\s+/g, ' ').trim())
      .filter((p) => p && !isGenericChannelArtist(p));
    for (const part of parts) {
      const key = part.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(part);
    }
  }
  return out.join(' | ');
}

export function cleanSpotifyTrackTitle(raw = '') {
  return String(raw || '')
    .replace(/\s*\((?:feat\.?|ft\.?|with|from\s+["“']?[^)"”']+["”']?)[^)]*\)/gi, '')
    .replace(/\s*\[(?:feat\.?|ft\.?|with|from\s+["“']?[^\]]+)[^\]]*\]/gi, '')
    .replace(/\s+[-–—]\s+from\s+["“'].*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function segmentContainsArtist(segment = '', artistName = '') {
  const seg = String(segment || '').toLowerCase().trim();
  const art = String(artistName || '').toLowerCase().trim();
  if (!seg || !art) return false;
  if (seg === art) return true;
  const escaped = art.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(seg);
}

function mergeArtistNames(...groups) {
  const seen = new Set();
  const out = [];
  for (const grp of groups) {
    const arr = Array.isArray(grp) ? grp : extractFeaturedArtistsFromSegment(grp);
    for (const name of arr) {
      const clean = String(name || '').trim();
      const key = clean.toLowerCase();
      if (!clean || isGenericChannelArtist(clean) || seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function cleanRawTrackTitleAndArtist(rawTitle = '', rawArtist = '') {
  let title = String(rawTitle || '').trim();
  const rawArtistStr = String(rawArtist || '').trim();
  let artist = isGenericChannelArtist(rawArtistStr)
    ? ''
    : rawArtistStr
        .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
        .replace(/\s*-\s*Topic$/i, '')
        .trim();

  // Handle quoted YouTube titles like `"Tu Mila"` or `"Kesariya" Full Song`
  title = title
    .replace(/^["“”'‘’]+([^"“”'‘’]+)["“”'‘’]+$/g, '$1')
    .replace(/^["“”'‘’]+([^"“”'‘’]+)["“”'‘’]+\s+/g, '$1 ')
    .trim();

  // Strip trailing studio / label / descriptor pipe segments BEFORE inspecting title/artist splits
  if (title.includes('|')) {
    const rawPipeParts = title.split(/\s*\|\|?\s*/).map((p) => p.trim()).filter(Boolean);
    while (
      rawPipeParts.length > 1 &&
      (isDescriptorPipeSegment(rawPipeParts[rawPipeParts.length - 1]) ||
        isStudioOrLabelSegment(rawPipeParts[rawPipeParts.length - 1]))
    ) {
      rawPipeParts.pop();
    }
    title = rawPipeParts.join(' | ');
  }

  // Detect whether left side before " - " carries the video/audio release tag (strong signal of "Title (Official Video) - Artists")
  const rawDashParts = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  const hasReleaseTagOnLeft = Boolean(
    rawDashParts &&
      /[\(\[]\s*(?:official|full|lyrical|lyric|music\s*video|video|audio|visualizer|unplugged|song|studio)/i.test(
        rawDashParts[1]
      )
  );

  // Strip noise before splitting pipes/dashes (match multi-word phrases before shorter ones)
  const stripParentheticalNoise = (s) =>
    s
      .replace(
        /\((?:official|full|lyrical|lyric|video|audio|music\s*video|hd|4k|uhd|visualizer|unplugged\s*video|studio(?:\s*version)?|songs?)[^)]*\)/gi,
        ''
      )
      .replace(
        /\[(?:official|full|lyrical|lyric|video|audio|music\s*video|hd|4k|uhd|visualizer|studio(?:\s*version)?|songs?)[^\]]*\]/gi,
        ''
      )
      .replace(
        /\s*\|\|?\s*(?:t-series|zee\s*music(?:\s*company)?|sony\s*music(?:\s*india)?|yrf|tips\s*official|saregama|speed\s*records|shemaroo|vevo|official\s*video|full\s*song|lyrical|video\s*song|4k|hd)$/gi,
        ''
      )
      .replace(
        /(?:\s*[-–—]\s*|\b)(?:official\s+music\s+video|official\s+lyric(?:al)?\s+video|official\s+video|official\s+audio|full\s+video\s+song|full\s+song\s+with\s+lyrics|full\s+video|full\s+song|lyrical\s+video|lyric\s+video|4k\s+video\s+song|hd\s+video\s+song|video\s+song|4k\s+video|hd\s+video)(?=\b|\s|$)/gi,
        ' '
      )
      .replace(/\s+song(?=\s*(?:[-–—]\s*(?:movie|film)\b|\|))/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

  title = stripParentheticalNoise(title);
  let collectedArtists = artist && !isStudioOrLabelSegment(artist) ? mergeArtistNames(artist) : [];
  let filmHint = '';
  let explicitFilmHint = false;
  let filmLanguageHint = '';
  let hadMultiPipeCredits = false;

  // Split remaining "Title | Artist" or "Title || Movie || Cast"
  if (title.includes('|')) {
    const pipeParts = title
      .split(/\s*\|\|?\s*/)
      .map((p) => p.trim())
      .filter((p) => p && !isDescriptorPipeSegment(p) && !isStudioOrLabelSegment(p));
    if (pipeParts.length >= 2) {
      hadMultiPipeCredits = pipeParts.length >= 3;
      const [p0, p1] = pipeParts;
      const tailSegments = pipeParts.slice(1);
      const colonInFirst = p0.match(/^([^:]{1,60}?)\s*:\s*(.+)$/);
      const absorbTailSegments = (segments) => {
        for (const seg of segments) {
          const fm = extractFilmHintFromSegment(seg);
          if (fm.isFilm) {
            if (!filmHint) {
              filmHint = fm.filmName;
              explicitFilmHint = true;
            }
            if (!filmLanguageHint && fm.languageHint) filmLanguageHint = fm.languageHint;
            continue;
          }
          // When artist is already established from Title/Credits in multi-pipe film uploads,
          // don't treat film title / star cast segments as performers unless clearly a DJ/credit or matching channel artist.
          const hasSeededArtist = collectedArtists.length > 0;
          const matchesSeededArtist = Boolean(artist && segmentContainsArtist(seg, artist));
          const looksLikeMusicCredit = /^dj\s+/i.test(seg);
          if (hasSeededArtist && (segments.length >= 2 || colonInFirst) && !matchesSeededArtist && !looksLikeMusicCredit) {
            if (!filmHint && !/,/.test(seg)) {
              filmHint = seg;
            }
            continue;
          }
          collectedArtists = mergeArtistNames(collectedArtists, extractFeaturedArtistsFromSegment(seg));
        }
      };

      if (colonInFirst && !/^\d{1,2}:\d{2}$/.test(p0)) {
        // e.g. "Sajni : Arijit Singh, Ram Sampath | Laapataa Ladies"
        title = colonInFirst[1].trim();
        collectedArtists = mergeArtistNames(collectedArtists, extractFeaturedArtistsFromSegment(colonInFirst[2]));
        absorbTailSegments(tailSegments);
      } else if (/\s+[-–—]\s+/.test(p0)) {
        title = p0;
        absorbTailSegments(tailSegments);
      } else if (artist && segmentContainsArtist(p1, artist) && !segmentContainsArtist(p0, artist)) {
        title = p0;
        absorbTailSegments(tailSegments);
      } else if (artist && segmentContainsArtist(p0, artist) && !segmentContainsArtist(p1, artist) && !hadMultiPipeCredits) {
        collectedArtists = mergeArtistNames(collectedArtists, extractFeaturedArtistsFromSegment(p0));
        title = p1;
      } else if (p0.length >= 2) {
        title = p0;
        absorbTailSegments(tailSegments);
      }
    } else if (pipeParts.length === 1) {
      title = pipeParts[0];
    }
  }

  // Handle remaining "Title : Artist" (e.g. "RANG : Garvit Soni")
  const directColon = title.match(/^([^:]{1,60}?)\s*:\s*(.+)$/);
  if (directColon && !/^\d{1,2}:\d{2}$/.test(title)) {
    const rightArtists = extractFeaturedArtistsFromSegment(directColon[2]);
    if (rightArtists.length) {
      title = directColon[1].trim();
      collectedArtists = mergeArtistNames(collectedArtists, rightArtists);
    }
  }

  // Split "Title - Artist1, Artist2" OR "Artist - Title" OR "Title - FilmName"
  const dashMatch = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    const left = dashMatch[1].trim();
    const right = dashMatch[2].trim();
    if (left && right) {
      const rightFilm = extractFilmHintFromSegment(right);
      const multiArtistSep = /,|\s&\s|\bft\.|\bfeat\.|\bfeaturing\b/i;
      const rightHasMulti = multiArtistSep.test(right);
      const leftHasMulti = multiArtistSep.test(left);
      if (rightFilm.isFilm) {
        title = left;
        if (!filmHint) {
          filmHint = rightFilm.filmName;
          explicitFilmHint = true;
        }
        if (!filmLanguageHint && rightFilm.languageHint) filmLanguageHint = rightFilm.languageHint;
      } else if (artist && segmentContainsArtist(right, artist) && !segmentContainsArtist(left, artist)) {
        collectedArtists = mergeArtistNames(collectedArtists, extractFeaturedArtistsFromSegment(right));
        title = left;
      } else if ((hasReleaseTagOnLeft || (rightHasMulti && !leftHasMulti)) && !segmentContainsArtist(left, artist)) {
        collectedArtists = mergeArtistNames(collectedArtists, extractFeaturedArtistsFromSegment(right));
        title = left;
      } else if (artist && segmentContainsArtist(left, artist) && !segmentContainsArtist(right, artist)) {
        collectedArtists = mergeArtistNames(collectedArtists, extractFeaturedArtistsFromSegment(left));
        title = right;
      } else if (hadMultiPipeCredits && collectedArtists.length > 0 && !rightHasMulti && !leftHasMulti) {
        // e.g. "Jeev Rangla - Jogwa | Ajay-Atul | Hariharan | ..." -> right is Film/Album, left is Title
        title = left;
        if (!filmHint) filmHint = right;
      } else if (!artist || isStudioOrLabelSegment(artist)) {
        collectedArtists = mergeArtistNames(collectedArtists, extractFeaturedArtistsFromSegment(left));
        title = right;
      } else if (title.toLowerCase().startsWith(artist.toLowerCase())) {
        title = right;
      }
    }
  }

  // Strip trailing channel/artist name appended without separator (e.g. "BAARISHEIN Anuv Jain")
  if (artist && !artist.includes('|')) {
    const escapedArt = artist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const strippedTailArtist = title.replace(new RegExp(`\\s+${escapedArt}$`, 'i'), '').trim();
    if (strippedTailArtist && strippedTailArtist.length >= 2) {
      title = strippedTailArtist;
    }
  }

  // Also capture trailing "ft. X" / "(feat. X)" from title if still present
  const trailingFeatMatch = title.match(/^(.+?)\s+(?:\(?(?:ft\.?|feat\.?|featuring)\s+([^)]+)\)?)$/i);
  if (trailingFeatMatch && trailingFeatMatch[1] && trailingFeatMatch[2]) {
    title = trailingFeatMatch[1].trim();
    collectedArtists = mergeArtistNames(collectedArtists, extractFeaturedArtistsFromSegment(trailingFeatMatch[2]));
  }

  // Strip trailing quotes / dangling delimiters
  title = title
    .replace(/^["“”'‘’]+([^"“”'‘’]+)["“”'‘’]+$/g, '$1')
    .replace(/[\s|–—:-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const lowerTitle = title.toLowerCase();
  const cleanList = mergeArtistNames(collectedArtists).filter(
    (a) => !isStudioOrLabelSegment(a) && a.toLowerCase() !== lowerTitle
  );
  const primaryArtist = cleanList[0] || '';
  artist = formatArtistsPipe(cleanList);
  if (isGenericChannelArtist(artist)) {
    artist = '';
  }

  return { title, artist, primaryArtist, filmHint, explicitFilmHint, filmLanguageHint };
}

function extractBalancedJsonObject(source, startBraceIdx) {
  if (startBraceIdx < 0 || source[startBraceIdx] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startBraceIdx; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(startBraceIdx, i + 1);
      }
    }
  }
  return null;
}

export function extractYouTubeTopicDetails(shortDescription = '') {
  const desc = String(shortDescription || '').replace(/\r\n/g, '\n');
  if (!desc.trim()) {
    return {
      artist: '',
      releaseDate: '',
      era: '',
      spotifyUrl: '',
      credits: [],
      openingDescription: '',
      descriptionContext: ''
    };
  }

  let extractedArtist = '';
  const lines = desc.split('\n').map((l) => l.trim()).filter(Boolean);

  // 1. Parse "<Title>" · <Artist> line used by YouTube Topic / distributor descriptions
  for (const line of lines) {
    if (!line.includes(' · ')) continue;
    const parts = line.split(/\s*·\s*/).map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const candidateArtists = parts.slice(1).filter((p) => !isGenericChannelArtist(p));
      if (candidateArtists.length) {
        extractedArtist = candidateArtists[0];
        break;
      }
    }
  }

  // 2. Collect structured credits (Lead Vocals, Singers - ..., Composers - ..., Lyricist: ...)
  const credits = [];
  let creditArtistFallback = '';
  for (const line of lines) {
    const m = line.match(
      /^((?:Male\s+|Female\s+)?(?:Lead\s+)?(?:Vocals?|Vocalists?|Singers?|Artists?|Performers?|Music|Composers?|Lyricists?|Lyrics)|Written,?\s*Performed\s*(?:&|and)\s*Composed\s+by)\s*(?::|[-–—])\s*(.+)$/i
    );
    if (m && m[2]) {
      const cleanedCreditVal = m[2].replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
      if (cleanedCreditVal) credits.push(`${m[1]}: ${cleanedCreditVal}`);
      if (!creditArtistFallback && /^(?:(?:Male\s+|Female\s+)?(?:Lead\s+)?(?:Vocals?|Vocalists?|Singers?|Artists?|Performers?))$/i.test(m[1])) {
        const pipeCredit = formatArtistsPipe(cleanedCreditVal);
        if (pipeCredit && !isStudioOrLabelSegment(pipeCredit)) creditArtistFallback = pipeCredit;
      } else if (!creditArtistFallback && /^(?:Composers?|Music|Written)/i.test(m[1])) {
        const pipeCredit = formatArtistsPipe(cleanedCreditVal);
        if (pipeCredit && !isStudioOrLabelSegment(pipeCredit)) creditArtistFallback = pipeCredit;
      }
    }
  }

  if (!extractedArtist && creditArtistFallback) {
    extractedArtist = creditArtistFallback;
  }

  // 2b. Extract embedded "Lyrics:" section if present in indie YouTube descriptions
  let lyricsExcerpt = '';
  const lyricsBlockMatch = desc.match(/(?:^|\n)\s*Lyrics\s*:\s*\n([\s\S]{10,1600})/i);
  if (lyricsBlockMatch && lyricsBlockMatch[1]) {
    lyricsExcerpt = lyricsBlockMatch[1]
      .split(/\n\s*(?:Video\s+Credits?|Audio\s+Credits?|Subscribe|Follow\s+us|Connect\s+with)\s*:/i)[0]
      .trim()
      .slice(0, 1400);
  }

  // 3. Extract release date / year ("Released on: YYYY-MM-DD" or ℗ YYYY) + film hint
  let releaseDate = '';
  const relMatch = desc.match(/Released\s+on\s*:\s*(\d{4}-\d{2}-\d{2}|\d{4})/i);
  if (relMatch) {
    releaseDate = relMatch[1];
  } else {
    const pMatch = desc.match(/(?:℗|©|\([PC]\))\s*(?:[^\n]*?\b)?((?:19|20)\d{2})\b/i);
    if (pMatch) releaseDate = pMatch[1];
  }
  const era = eraFromReleaseDate(releaseDate);

  let filmHint = '';
  const filmDescMatch =
    desc.match(/(?:^|\n)\s*(?:Movie|Film|Album)\s*(?::|[-–—])\s*([^\n|]{2,60})/i) ||
    desc.match(/\bfrom\s+(?:the\s+)?(?:movie|film)\s+["“']?([A-Za-z0-9][^\n.,|()"”']{1,45})["”']?/i);
  if (filmDescMatch && filmDescMatch[1]) {
    const candFilm = filmDescMatch[1].replace(/\s*\(.*$/, '').trim();
    if (candFilm && !isStudioOrLabelSegment(candFilm)) filmHint = candFilm;
  }

  // 4. Direct Spotify track URL in description if present
  const spMatch = desc.match(/https?:\/\/open\.spotify\.com\/track\/([A-Za-z0-9]{15,30})/i);
  const spotifyUrl = spMatch ? `https://open.spotify.com/track/${spMatch[1]}` : '';

  // 5. Extract opening description blurb (first ~500 chars before video/crew credit sections)
  const beforeCredits = desc.split(
    /(?:^|\n)\s*(?:Video\s+Credits?|Presented\s+by\b|Audio\s+Credits?|Produced\s*,?\s*Mixed|Recording\s+Engineer|Stream\s+Now|Listen\s+on|Connect\s+with|Follow\s+us|Subscribe|Cast\s*:|Starring\s*:|Directed\s+by\s*[-:]|Lyrics\s*:)/im
  )[0] || desc;
  const openingDescription = beforeCredits
    .replace(/https?:\/\/\S+/gi, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^Auto-generated by YouTube/i.test(l) && !/^Provided to YouTube by/i.test(l))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);

  const descriptionContext = [
    openingDescription,
    ...credits.slice(0, 5)
  ]
    .filter(Boolean)
    .join(' | ')
    .slice(0, 800);

  return {
    artist: extractedArtist,
    releaseDate,
    era,
    spotifyUrl,
    filmHint,
    credits,
    openingDescription,
    descriptionContext,
    lyricsExcerpt
  };
}

function parseIsoDurationToSec(iso = '') {
  const m = String(iso || '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

async function fetchYouTubePlayerApiContext(ytId, clientConfig) {
  const res = await fetchJsonWithTimeout(
    'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      body: JSON.stringify({
        videoId: ytId,
        context: { client: clientConfig }
      })
    },
    2500
  );
  const vd = res.ok ? res.data?.videoDetails : null;
  if (!vd || (!vd.shortDescription && !vd.lengthSeconds && !vd.title)) return null;
  const pubRaw =
    res.data?.microformat?.playerMicroformatRenderer?.publishDate ||
    res.data?.microformat?.playerMicroformatRenderer?.uploadDate ||
    '';
  return {
    ...vd,
    _microformatPublishDate: String(pubRaw || '').slice(0, 10)
  };
}

export async function fetchYouTubeWatchContext(ytId, { fastMode = false } = {}) {
  if (!ytId) return null;

  // 1. Official YouTube Data API v3 when YOUTUBE_API_KEY is available
  if (process.env.YOUTUBE_API_KEY) {
    const apiRes = await fetchJsonWithTimeout(
      `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${encodeURIComponent(ytId)}&key=${encodeURIComponent(process.env.YOUTUBE_API_KEY)}`,
      { headers: { Accept: 'application/json' } },
      2500
    );
    const item = apiRes.ok ? apiRes.data?.items?.[0] : null;
    if (item?.snippet) {
      const lengthSec = parseIsoDurationToSec(item.contentDetails?.duration || '');
      const topicDetails = extractYouTubeTopicDetails(item.snippet.description || '');
      const ytPublishDate = String(item.snippet.publishedAt || '').slice(0, 10);
      const pubEra = !topicDetails.era ? eraFromReleaseDate(ytPublishDate) : '';
      return {
        title: String(item.snippet.title || '').trim(),
        author: String(item.snippet.channelTitle || '').trim(),
        targetDurationSec: lengthSec,
        duration: lengthSec > 0 ? formatDurationMs(lengthSec * 1000) : '',
        ytPublishDate,
        ...topicDetails,
        era: topicDetails.era || pubEra
      };
    }
  }

  // 2. Fast Innertube player JSON (avoids HTML GDPR consent walls on datacenter IPs)
  let videoDetails = await fetchYouTubePlayerApiContext(ytId, {
    clientName: 'WEB',
    clientVersion: '2.20240726.00.00',
    hl: 'en',
    gl: 'US'
  });
  if (!fastMode && !videoDetails?.shortDescription) {
    const embedDetails = await fetchYouTubePlayerApiContext(ytId, {
      clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
      clientVersion: '2.0',
      hl: 'en',
      gl: 'US'
    });
    if (embedDetails) {
      videoDetails = {
        ...(videoDetails || {}),
        ...embedDetails,
        shortDescription: embedDetails.shortDescription || videoDetails?.shortDescription || '',
        lengthSeconds: embedDetails.lengthSeconds || videoDetails?.lengthSeconds || '',
        title: embedDetails.title || videoDetails?.title || '',
        _microformatPublishDate:
          videoDetails?._microformatPublishDate || embedDetails._microformatPublishDate || ''
      };
    }
  }

  // 3. Last-resort watch HTML scrape with CONSENT bypass cookie (skipped in fastMode)
  if (!fastMode && !videoDetails?.shortDescription) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(ytId)}&bpctr=9999999999&has_verified=1`, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
          Cookie: 'CONSENT=YES+cb; SOCS=CAI'
        },
        signal: controller.signal
      });
      if (res.ok) {
        const html = await res.text();
        const marker = 'var ytInitialPlayerResponse = ';
        const idx = html.indexOf(marker);
        if (idx >= 0) {
          const jsonStr = extractBalancedJsonObject(html, idx + marker.length);
          if (jsonStr) {
            try {
              const parsed = JSON.parse(jsonStr);
              if (parsed?.videoDetails) videoDetails = parsed.videoDetails;
            } catch {
              // ignore JSON parse failure
            }
          }
        }
        if (!videoDetails?.shortDescription) {
          const descMatch = html.match(/"shortDescription":"((?:\\.|[^"\\])*)"/);
          const lenMatch = html.match(/"lengthSeconds":"(\d+)"/);
          const titleMatch = html.match(/"title":"((?:\\.|[^"\\])*)"/);
          const unescapeJson = (s) => {
            try {
              return JSON.parse(`"${s}"`);
            } catch {
              return '';
            }
          };
          if (descMatch || lenMatch) {
            videoDetails = {
              ...(videoDetails || {}),
              shortDescription: descMatch ? unescapeJson(descMatch[1]) : videoDetails?.shortDescription || '',
              lengthSeconds: lenMatch ? lenMatch[1] : videoDetails?.lengthSeconds || '',
              title: titleMatch ? unescapeJson(titleMatch[1]) : videoDetails?.title || ''
            };
          }
        }
      }
    } catch {
      // non-fatal
    } finally {
      clearTimeout(timer);
    }
  }

  if (!videoDetails) return null;
  const lengthSec = Number(videoDetails?.lengthSeconds || 0);
  const topicDetails = extractYouTubeTopicDetails(videoDetails?.shortDescription || '');
  return {
    title: String(videoDetails?.title || '').trim(),
    author: String(videoDetails?.author || '').trim(),
    targetDurationSec: Number.isFinite(lengthSec) && lengthSec > 0 ? lengthSec : 0,
    duration: Number.isFinite(lengthSec) && lengthSec > 0 ? formatDurationMs(lengthSec * 1000) : '',
    ytPublishDate: String(videoDetails?._microformatPublishDate || '').slice(0, 10),
    ...topicDetails
  };
}

export async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 6000) {
  const useAbortTimeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function';
  const controller = useAbortTimeout ? null : new AbortController();
  const timer = useAbortTimeout ? null : setTimeout(() => controller.abort(), timeoutMs);
  const signal = useAbortTimeout ? AbortSignal.timeout(timeoutMs) : controller.signal;
  try {
    const res = await fetch(url, {
      ...options,
      signal
    });
    const retryRaw = Number(res.headers?.get?.('retry-after') || 0);
    const retryAfterSec = Number.isFinite(retryRaw) && retryRaw > 0 ? Math.min(60, Math.max(5, Math.ceil(retryRaw))) : 0;
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, retryAfterSec, data: json, rawText: text };
  } catch (err) {
    return { ok: false, status: 0, retryAfterSec: 0, data: null, error: err?.message || 'Network error' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchOembedTitleArtist(rawUrl = '') {
  const ytId = extractYouTubeId(rawUrl);
  if (ytId) {
    const canonical = `https://www.youtube.com/watch?v=${ytId}`;
    const ytRes = await fetchJsonWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`,
      {},
      2500
    );
    if (ytRes.ok && ytRes.data?.title) {
      return {
        source: 'YouTube',
        youtubeUrl: canonical,
        rawAuthorName: ytRes.data.author_name || '',
        ...cleanRawTrackTitleAndArtist(ytRes.data.title, ytRes.data.author_name || '')
      };
    }
  }

  if (/open\.spotify\.com/i.test(rawUrl)) {
    const spRes = await fetchJsonWithTimeout(
      `https://open.spotify.com/oembed?url=${encodeURIComponent(rawUrl)}`,
      {},
      2500
    );
    if (spRes.ok && spRes.data?.title) {
      return {
        source: 'Spotify',
        spotifyUrl: rawUrl,
        ...cleanRawTrackTitleAndArtist(spRes.data.title, spRes.data.author_name || '')
      };
    }
  }

  const noRes = await fetchJsonWithTimeout(
    `https://noembed.com/embed?url=${encodeURIComponent(rawUrl)}`,
    {},
    2500
  );
  if (noRes.ok && noRes.data?.title && !noRes.data.error) {
    return {
      source: ytId ? 'YouTube' : /spotify\.com/i.test(rawUrl) ? 'Spotify' : '',
      ...cleanRawTrackTitleAndArtist(noRes.data.title, noRes.data.author_name || '')
    };
  }
  return null;
}

function scoreItunesCandidate(hit, targetTitle, targetArtist, targetDurationSec = 0, { targetVariant = '' } = {}) {
  if (!hit || !hit.trackName) return -1;
  const norm = (s) =>
    String(s || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const hitTitle = norm(hit.trackName);
  const hitArtist = norm(hit.artistName);
  const tTitle = norm(targetTitle);
  const tArtist = norm(targetArtist);

  let score = 0;
  let titleStrength = 0;
  if (tTitle && hitTitle === tTitle) {
    score += 60;
    titleStrength = 60;
  } else if (tTitle && (hitTitle.includes(tTitle) || tTitle.includes(hitTitle))) {
    score += 35;
    titleStrength = 35;
  } else if (tTitle) {
    const tWords = tTitle.split(' ').filter((w) => w.length >= 2);
    const matches = tWords.filter((w) => hitTitle.includes(w)).length;
    titleStrength = tWords.length ? Math.round((matches / tWords.length) * 30) : 0;
    score += titleStrength;
  }

  let artistMatched = false;
  if (tArtist) {
    if (hitArtist === tArtist) {
      score += 35;
      artistMatched = true;
    } else if (hitArtist.includes(tArtist) || tArtist.includes(hitArtist)) {
      score += 22;
      artistMatched = true;
    } else {
      const aWords = tArtist.split(' ').filter((w) => w.length >= 2);
      const matches = aWords.filter((w) => hitArtist.includes(w)).length;
      if (matches > 0) artistMatched = true;
      score += aWords.length ? Math.round((matches / aWords.length) * 18) : 0;
    }
  }

  const hitVariant = detectTrackVariantKind(hit.trackName || '');
  if (targetVariant) {
    if (hitVariant === targetVariant) score += 25;
    else if (!hitVariant) score -= 28;
    else score -= 35;
  } else if (hitVariant) {
    // Original track should prefer original studio release over acoustic/lofi/remix/vocals-only reissues
    score -= 28;
  }

  const hitSec = Number(hit.trackTimeMillis) > 0 ? Math.round(Number(hit.trackTimeMillis) / 1000) : 0;
  if (targetDurationSec > 0 && hitSec > 0) {
    const diff = Math.abs(hitSec - targetDurationSec);
    if (diff <= 3) score += 22;
    else if (diff <= 8) score += 12;
    else if (diff <= 15) score += 4;
    else if (diff > 35 && !artistMatched) score -= 50;
    else if (diff > 45) score -= 22;
  }

  if (/\b(?:karaoke|tribute|ringtone|8-bit|cover\s+version)\b/i.test(hit.trackName) && !/karaoke|cover|lofi/i.test(targetTitle)) {
    score -= 40;
  }
  if (hit.previewUrl) score += 4;
  if (tArtist && !artistMatched && titleStrength < 35) score -= 25;
  return score;
}

export async function searchItunesSong(
  title,
  artist = '',
  { targetDurationSec = 0, country = 'IN', timeoutMs = 2800, fastMode = false } = {}
) {
  const cleaned = cleanRawTrackTitleAndArtist(title, artist);
  const cleanTitle = cleaned.title || String(title || '').trim();
  const cleanArtist = cleaned.artist || formatArtistsPipe(artist);
  if (!cleanTitle) return null;

  const targetVariant = detectTrackVariantKind(cleanTitle);
  const searchArtist = cleanArtist.split(' | ')[0] || '';
  const term = searchArtist ? `${cleanTitle} ${searchArtist}` : cleanTitle;
  const cacheKey = `${country}::${fastMode ? '1' : '0'}::${term.toLowerCase()}::${targetDurationSec ? Math.round(targetDurationSec / 5) : 0}`;
  const cached = getCached(itunesSearchCache, cacheKey);
  if (cached !== null) return cached;

  let transientError = false;
  const queryTerm = async (q, ctry = 'IN') => {
    const okSlot = await waitForItunesSlot({ maxWaitMs: fastMode ? 800 : 2000 });
    if (!okSlot) {
      transientError = true;
      return [];
    }
    const countryParam = ctry ? `&country=${encodeURIComponent(ctry)}` : '';
    const res = await fetchJsonWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song${countryParam}&limit=10`,
      { headers: { Accept: 'application/json' } },
      timeoutMs
    );
    if (!res.ok && (res.status === 0 || res.status === 429 || res.status >= 500)) {
      transientError = true;
    }
    return res.ok && Array.isArray(res.data?.results) ? res.data.results : [];
  };

  const evaluateResults = (list) => {
    const scored = [];
    for (const hit of list) {
      const s = scoreItunesCandidate(hit, cleanTitle, cleanArtist.replace(/\s*\|\s*/g, ' '), targetDurationSec, { targetVariant });
      scored.push({ hit, score: s });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored;
  };

  let results = await queryTerm(term, country);
  let scored = evaluateResults(results);
  let best = scored[0] || null;

  // Retry global US store only if India store had no valid match (and skip in fastMode when IN already responded)
  if ((!best || best.score < 28) && country && !transientError && !(fastMode && results.length > 0)) {
    const globalRes = await queryTerm(term, '');
    const merged = [...results, ...globalRes];
    scored = evaluateResults(merged);
    best = scored[0] || null;
  }

  // Retry title-only when artist spelling / duo credit differs (skip in fastMode if IN already gave a match)
  if ((!best || best.score < 28) && searchArtist && !transientError && !(fastMode && results.length > 0)) {
    const titleOnlyRes = await queryTerm(cleanTitle, country);
    const merged = [...results, ...titleOnlyRes];
    scored = evaluateResults(merged);
    best = scored[0] || null;
  }

  const bestHit = best && best.score >= 28 ? best.hit : null;
  let mapped = null;
  if (bestHit) {
    const minEarliestScore = Math.max(28, best.score - 18);
    const comparableDates = scored
      .filter(
        (entry) =>
          entry.score >= minEarliestScore &&
          detectTrackVariantKind(entry.hit?.trackName || '') === targetVariant &&
          entry.hit?.releaseDate
      )
      .map((entry) => String(entry.hit.releaseDate).slice(0, 10))
      .filter(Boolean);
    comparableDates.sort(compareReleaseDatesEarliestFirst);

    const bestRelDate = String(bestHit.releaseDate || '').slice(0, 10);
    const earliestRelDate = comparableDates[0] || bestRelDate;
    mapped = {
      trackName: bestHit.trackName || '',
      artistName: bestHit.artistName || '',
      collectionName: bestHit.collectionName || '',
      primaryGenreName: bestHit.primaryGenreName || '',
      duration: formatDurationMs(bestHit.trackTimeMillis),
      releaseDate: bestRelDate,
      earliestReleaseDate: earliestRelDate,
      era: eraFromReleaseDate(earliestRelDate || bestRelDate),
      previewUrl: bestHit.previewUrl || '',
      trackViewUrl: bestHit.trackViewUrl || ''
    };
  }

  if (mapped || !transientError) {
    setCached(itunesSearchCache, cacheKey, mapped);
  }
  return mapped;
}

const musicBrainzCache = new Map();
const filmYearCache = new Map();
let musicBrainzCooldownUntil = 0;

export async function lookupMusicBrainzEarliestRelease(
  title = '',
  primaryArtist = '',
  { variantKind = '', timeoutMs = 2500 } = {}
) {
  const cleanTitle = String(title || '').trim();
  const cleanArtist = String(primaryArtist || '').split(' | ')[0].trim();
  if (!cleanTitle) return '';
  if (Date.now() < musicBrainzCooldownUntil) return '';
  const cacheKey = `${cleanTitle.toLowerCase()}::${cleanArtist.toLowerCase()}::${variantKind}`;
  const cached = getCached(musicBrainzCache, cacheKey);
  if (cached !== null) return cached;

  const q = cleanArtist
    ? `recording:"${cleanTitle}" AND artist:"${cleanArtist}"`
    : `recording:"${cleanTitle}"`;
  const res = await fetchJsonWithTimeout(
    `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(q)}&fmt=json&limit=8`,
    {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'WedHubMusic/1.0 (https://music.wedhubhq.com)'
      }
    },
    timeoutMs
  );
  if (res.status === 429 || res.status === 503) {
    musicBrainzCooldownUntil = Date.now() + 20_000;
    return '';
  }
  if (!res.ok) return '';
  const recs = Array.isArray(res.data?.recordings) ? res.data.recordings : [];
  const normCmp = (s) =>
    String(s || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const targetCmp = normCmp(cleanTitle);
  const artTokens = normCmp(cleanArtist).split(' ').filter((w) => w.length >= 3);

  const dates = [];
  for (const r of recs) {
    const rTitle = String(r?.title || '').trim();
    const rDate = String(r?.['first-release-date'] || '').trim();
    if (!rTitle || !rDate) continue;
    const rCmp = normCmp(rTitle);
    const titleOk = rCmp === targetCmp || rCmp.includes(targetCmp) || targetCmp.includes(rCmp);
    if (!titleOk) continue;
    if (detectTrackVariantKind(rTitle) !== variantKind) continue;
    if (artTokens.length) {
      const creditStr = normCmp((r['artist-credit'] || []).map((c) => c?.name || c?.artist?.name || '').join(' '));
      if (creditStr && !artTokens.some((tok) => creditStr.includes(tok))) continue;
    }
    dates.push(rDate);
  }
  dates.sort(compareReleaseDatesEarliestFirst);
  const earliest = dates[0] || '';
  setCached(musicBrainzCache, cacheKey, earliest);
  return earliest;
}

export function extractFilmContextFromAlbumOrHint({
  album = '',
  title = '',
  filmHint = '',
  ytFilmHint = '',
  explicitFilmHint = false
} = {}) {
  const sources = [String(album || ''), String(title || '')];
  for (const src of sources) {
    const fromMatch = src.match(/from\s+["“']([^"”']{2,60})["”']/i);
    if (fromMatch?.[1]) return { filmName: fromMatch[1].trim(), explicitSoundtrack: true };
    const ostMatch = src.match(/^(.+?)\s*\((?:Original\s+Motion\s+Picture\s+Soundtrack|Soundtrack|OST)\b/i);
    if (ostMatch?.[1]) return { filmName: ostMatch[1].trim(), explicitSoundtrack: true };
  }
  if (ytFilmHint) {
    return { filmName: String(ytFilmHint).trim(), explicitSoundtrack: true };
  }
  if (filmHint && explicitFilmHint) {
    return { filmName: String(filmHint).trim(), explicitSoundtrack: true };
  }
  if (filmHint) {
    return { filmName: String(filmHint).trim(), explicitSoundtrack: false };
  }
  return { filmName: '', explicitSoundtrack: false };
}

export function extractFilmNameFromAlbumOrHint(opts = {}) {
  return extractFilmContextFromAlbumOrHint(opts).filmName;
}

export async function lookupSoundtrackFilmReleaseYear(
  filmName = '',
  { languageHint = '', artistContext = [], explicitSoundtrack = false, timeoutMs = 2500 } = {}
) {
  const cleanFilm = String(filmName || '').replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleanFilm || cleanFilm.length < 2) return '';

  const artistList = (Array.isArray(artistContext) ? artistContext : [artistContext])
    .flatMap((a) => String(a || '').split(/\s*(?:\||,|&)\s*/))
    .map((s) => s.trim())
    .filter(Boolean);
  const artistTokens = Array.from(
    new Set(
      artistList
        .flatMap((a) =>
          a
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .split(/\s+/)
        )
        .filter((tok) => tok.length >= 4 && !['feat', 'featuring', 'with', 'music', 'official'].includes(tok))
    )
  );

  // Never query Wikipedia to backdate an unlabelled single sharing a generic movie title unless we have soundtrack context OR artist tokens to cross-check
  if (!explicitSoundtrack && !artistTokens.length) return '';

  const cacheKey = `${cleanFilm.toLowerCase()}::${String(languageHint || '').toLowerCase()}::${explicitSoundtrack ? '1' : '0'}::${artistTokens.slice(0, 4).join(',')}`;
  const cached = getCached(filmYearCache, cacheKey);
  if (cached !== null) return cached;

  const q = languageHint ? `${cleanFilm} ${languageHint} film` : `${cleanFilm} film`;
  const res = await fetchJsonWithTimeout(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=4&format=json`,
    { headers: { Accept: 'application/json', 'User-Agent': 'WedHubMusic/1.0 (https://music.wedhubhq.com)' } },
    timeoutMs
  );
  if (!res.ok) return '';
  const items = Array.isArray(res.data?.query?.search) ? res.data.query.search : [];
  const normFilm = cleanFilm
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let fallbackExplicitYear = '';
  let matchedArtistYear = '';
  for (const it of items) {
    const wTitle = String(it?.title || '').trim();
    const wTitleNorm = wTitle
      .replace(/\s*\([^)]*\)\s*/g, ' ')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!wTitleNorm || wTitleNorm !== normFilm) continue;
    const snippet = String(it?.snippet || '').replace(/<[^>]+>/g, ' ');
    if (!/\bfilm\b/i.test(`${wTitle} ${snippet}`)) continue;

    const titleYear = wTitle.match(/\(((?:19|20)\d{2})\s+film\)/i);
    const snipYear = snippet.match(
      /\bis\s+(?:a|an)\s+((?:19|20)\d{2})\s+(?:Indian\s+)?(?:[A-Za-z-]+\s+){0,3}(?:film|drama|comedy|action|romance|thriller)\b/i
    );
    const year = titleYear?.[1] || snipYear?.[1] || '';
    if (!year) continue;

    const snippetNorm = snippet
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    const hasArtistInSnippet = artistTokens.some((tok) => snippetNorm.includes(tok));
    const hasLangInSnippet = languageHint
      ? snippetNorm.includes(String(languageHint || '').toLowerCase())
      : false;

    if (hasArtistInSnippet || hasLangInSnippet) {
      matchedArtistYear = year;
      break;
    }
    if (explicitSoundtrack && !fallbackExplicitYear) {
      fallbackExplicitYear = year;
    }
  }
  const foundYear = matchedArtistYear || fallbackExplicitYear;
  setCached(filmYearCache, cacheKey, foundYear);
  return foundYear;
}

export function resolveEarliestReleaseDate({
  spotify = null,
  itunes = null,
  deezer = null,
  musicbrainzDate = '',
  filmYear = '',
  ytTopicDate = '',
  ytPublishDate = '',
  variantKind = ''
} = {}) {
  const officialDates = [];
  const addDate = (d) => {
    const clean = String(d || '').trim().slice(0, 10);
    if (parseReleaseDateParts(clean)) officialDates.push(clean);
  };

  addDate(spotify?.earliestReleaseDate);
  addDate(spotify?.releaseDate);
  addDate(itunes?.earliestReleaseDate);
  addDate(itunes?.releaseDate);
  addDate(deezer?.releaseDate);
  addDate(musicbrainzDate);

  // Film release year anchors classic movie soundtracks against later streaming/YouTube reissues
  // (e.g., 2009 film vs 2013 streaming EP), without overriding a day-accurate OST drop within 0-1 year (festival premiere vs OST release).
  const filmYearNum = !variantKind && /^\d{4}$/.test(String(filmYear || '').trim()) ? Number(filmYear) : 0;

  if (officialDates.length) {
    officialDates.sort(compareReleaseDatesEarliestFirst);
    const earliestOfficial = officialDates[0];
    const earliestYearNum = Number(earliestOfficial.slice(0, 4)) || 0;
    if (filmYearNum && earliestYearNum - filmYearNum >= 2) {
      return String(filmYearNum);
    }
    // If YouTube Topic has a FULL day-level explicit "Released on: YYYY-MM-DD" earlier than official DBs (rare indie day-0 drop), keep it;
    // otherwise ignore YouTube re-upload/Topic reissue dates.
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(ytTopicDate || '').trim())) {
      const candidates = [earliestOfficial, String(ytTopicDate).trim()].sort(compareReleaseDatesEarliestFirst);
      return candidates[0];
    }
    return earliestOfficial;
  }

  if (filmYearNum) {
    return String(filmYearNum);
  }

  // Fallback to YouTube Topic or microformat publishDate only when music databases haven't indexed the release
  const ytTopicClean = String(ytTopicDate || '').trim().slice(0, 10);
  if (parseReleaseDateParts(ytTopicClean)) return ytTopicClean;
  const ytPubClean = String(ytPublishDate || '').trim().slice(0, 10);
  if (parseReleaseDateParts(ytPubClean)) return ytPubClean;
  return '';
}

let spotifyTokenCache = { token: '', expiresAt: 0 };
let spotifyCooldownUntil = 0;

export async function getSpotifyAppAccessTokenWithStatus() {
  const clientId = String(process.env.SPOTIFY_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.SPOTIFY_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    return { token: '', status: 'auth_error', httpStatus: 0, retryAfterSec: 0 };
  }

  if (Date.now() < spotifyCooldownUntil) {
    return {
      token: '',
      status: 'rate_limited_429',
      httpStatus: 429,
      retryAfterSec: Math.max(1, Math.ceil((spotifyCooldownUntil - Date.now()) / 1000))
    };
  }

  if (spotifyTokenCache.token && Date.now() < spotifyTokenCache.expiresAt - 60_000) {
    return { token: spotifyTokenCache.token, status: 'ok', httpStatus: 200, retryAfterSec: 0 };
  }

  const creds = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const res = await fetchJsonWithTimeout(
    'https://accounts.spotify.com/api/token',
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${creds}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials'
    },
    3500
  );
  if (res.status === 429) {
    const retrySec = res.retryAfterSec || 30;
    spotifyCooldownUntil = Date.now() + retrySec * 1000;
    return { token: '', status: 'rate_limited_429', httpStatus: 429, retryAfterSec: retrySec };
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    spotifyTokenCache = { token: '', expiresAt: 0 };
    return { token: '', status: 'auth_error', httpStatus: res.status, retryAfterSec: 0 };
  }
  if (res.status === 0) {
    return { token: '', status: 'timeout', httpStatus: 0, retryAfterSec: 0 };
  }
  const accessToken = res.data?.access_token || '';
  const expiresInSec = Number(res.data?.expires_in || 3600);
  if (res.ok && accessToken) {
    spotifyTokenCache = {
      token: accessToken,
      expiresAt: Date.now() + expiresInSec * 1000
    };
    return { token: accessToken, status: 'ok', httpStatus: 200, retryAfterSec: 0 };
  }
  return { token: '', status: 'http_error', httpStatus: res.status || 500, retryAfterSec: 0 };
}

async function getSpotifyAppAccessToken() {
  const res = await getSpotifyAppAccessTokenWithStatus();
  return res.token || '';
}

export async function spotifyApiGet(url, { timeoutMs = 3500 } = {}) {
  const tok = await getSpotifyAppAccessTokenWithStatus();
  if (!tok.token) {
    return { ok: false, status: tok.status, httpStatus: tok.httpStatus, retryAfterSec: tok.retryAfterSec, data: null };
  }
  const res = await fetchJsonWithTimeout(
    url,
    { headers: { Authorization: `Bearer ${tok.token}`, Accept: 'application/json' } },
    timeoutMs
  );
  if (res.status === 429) {
    const retrySec = res.retryAfterSec || 30;
    spotifyCooldownUntil = Date.now() + retrySec * 1000;
    return { ok: false, status: 'rate_limited_429', httpStatus: 429, retryAfterSec: retrySec, data: res.data };
  }
  if (res.status === 401 || res.status === 403) {
    spotifyTokenCache = { token: '', expiresAt: 0 };
    return { ok: false, status: 'auth_error', httpStatus: res.status, retryAfterSec: 0, data: res.data };
  }
  if (res.status === 0) {
    return { ok: false, status: 'timeout', httpStatus: 0, retryAfterSec: 0, data: null };
  }
  if (!res.ok) {
    return { ok: false, status: 'http_error', httpStatus: res.status, retryAfterSec: 0, data: res.data };
  }
  return { ok: true, status: 'ok', httpStatus: res.status, retryAfterSec: 0, data: res.data };
}

async function verifySpotifyTrackOembed(candidateUrl, expectedTitle = '') {
  const match = String(candidateUrl || '').match(/open\.spotify\.com\/track\/([A-Za-z0-9]{15,30})/i);
  if (!match) return '';
  const canonical = `https://open.spotify.com/track/${match[1]}`;
  const res = await fetchJsonWithTimeout(
    `https://open.spotify.com/oembed?url=${encodeURIComponent(canonical)}`,
    { headers: { Accept: 'application/json' } },
    3200
  );
  if (!res.ok || !res.data?.title) return '';
  if (expectedTitle) {
    const norm = (s) =>
      String(s || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const oTitle = norm(res.data.title);
    const tTitle = norm(expectedTitle);
    const tWords = tTitle.split(' ').filter((w) => w.length >= 2);
    const matched = oTitle === tTitle || oTitle.includes(tTitle) || tTitle.includes(oTitle) || (tWords.length > 0 && tWords.every((w) => oTitle.includes(w)));
    if (!matched) return '';
  }
  return canonical;
}

function extractSpotifyTrackCandidatesFromHtml(html = '') {
  const found = [];
  const addId = (id) => {
    if (!id || id.length < 15 || id.length > 30) return;
    const url = `https://open.spotify.com/track/${id}`;
    if (!found.includes(url)) found.push(url);
  };

  for (const m of html.matchAll(/open\.spotify\.com(?:%2F|\/)track(?:%2F|\/)([A-Za-z0-9]{15,30})/gi)) {
    addId(m[1]);
  }
  for (const m of html.matchAll(/[?&]u=a1([A-Za-z0-9_-]+)/g)) {
    try {
      const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const decoded = Buffer.from(padded, 'base64').toString('utf8');
      const sp = decoded.match(/open\.spotify\.com\/track\/([A-Za-z0-9]{15,30})/i);
      if (sp) addId(sp[1]);
    } catch {
      // ignore invalid base64
    }
  }
  return found.slice(0, 4);
}

function stripSyncedLyricsTimestamps(synced = '') {
  return String(synced || '')
    .split('\n')
    .map((line) => line.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').trim())
    .filter(Boolean)
    .join('\n');
}

function isReasonableTrackMatch(candidateTitle, candidateArtist, candidateDurationSec, targetTitle, targetArtist, targetDurationSec = 0) {
  const fakeHit = {
    trackName: candidateTitle || '',
    artistName: candidateArtist || '',
    trackTimeMillis: Number(candidateDurationSec) > 0 ? Number(candidateDurationSec) * 1000 : 0
  };
  return scoreItunesCandidate(fakeHit, targetTitle, targetArtist, targetDurationSec);
}

export async function fetchLrclibLyrics(title, artist = '', { targetDurationSec = 0 } = {}) {
  const cleaned = cleanRawTrackTitleAndArtist(title, artist);
  const cleanTitle = cleaned.title;
  const cleanArtist = cleaned.artist;
  if (!cleanTitle) return null;

  const cacheKey = `${cleanTitle.toLowerCase()}::${cleanArtist.toLowerCase()}::${targetDurationSec ? Math.round(targetDurationSec / 5) : 0}`;
  const cached = getCached(lrclibCache, cacheKey);
  if (cached !== null) return cached;

  const lrcHeaders = {
    'User-Agent': 'WedHubMusic/1.0 (https://music.wedhubhq.com)',
    Accept: 'application/json'
  };

  let matched = null;
  if (cleanArtist) {
    const getParams = new URLSearchParams({
      track_name: cleanTitle,
      artist_name: cleanArtist
    });
    if (targetDurationSec > 0) getParams.set('duration', String(Math.round(targetDurationSec)));
    const getRes = await fetchJsonWithTimeout(
      `https://lrclib.net/api/get?${getParams.toString()}`,
      { headers: lrcHeaders },
      2500
    );
    if (getRes.ok && getRes.data && (getRes.data.trackName || getRes.data.plainLyrics || getRes.data.syncedLyrics || typeof getRes.data.instrumental === 'boolean')) {
      const dur = Number(getRes.data.duration || 0);
      if (targetDurationSec <= 0 || dur <= 0 || Math.abs(dur - targetDurationSec) <= 60) {
        matched = getRes.data;
      }
    }
  }

  if (!matched && (cleanArtist || targetDurationSec > 0)) {
    const searchParams = new URLSearchParams({ track_name: cleanTitle });
    if (cleanArtist) searchParams.set('artist_name', cleanArtist);
    const searchRes = await fetchJsonWithTimeout(
      `https://lrclib.net/api/search?${searchParams.toString()}`,
      { headers: lrcHeaders },
      2500
    );
    const list = searchRes.ok && Array.isArray(searchRes.data) ? searchRes.data : [];
    let bestScore = -1;
    for (const item of list.slice(0, 8)) {
      const s = isReasonableTrackMatch(
        item?.trackName || '',
        item?.artistName || '',
        Number(item?.duration || 0),
        cleanTitle,
        cleanArtist,
        targetDurationSec
      );
      if (s > bestScore) {
        bestScore = s;
        matched = item;
      }
    }
    if (bestScore < 28) matched = null;
  }

  const lyricsText = matched
    ? String(matched.plainLyrics || '').trim() || stripSyncedLyricsTimestamps(matched.syncedLyrics || '')
    : '';
  const out = matched
    ? {
        trackName: matched.trackName || '',
        artistName: matched.artistName || '',
        durationSec: Number(matched.duration || 0) || 0,
        instrumental: Boolean(matched.instrumental),
        plainLyrics: lyricsText
      }
    : null;

  setCached(lrclibCache, cacheKey, out);
  return out;
}

export async function fetchDeezerTrackMeta(title, artist = '', { targetDurationSec = 0 } = {}) {
  const cleaned = cleanRawTrackTitleAndArtist(title, artist);
  const cleanTitle = cleaned.title;
  const cleanArtist = cleaned.artist;
  if (!cleanTitle) return null;

  const cacheKey = `${cleanTitle.toLowerCase()}::${cleanArtist.toLowerCase()}::${targetDurationSec ? Math.round(targetDurationSec / 5) : 0}`;
  const cached = getCached(deezerSearchCache, cacheKey);
  if (cached !== null) return cached;

  const runSearch = async (q) => {
    const res = await fetchJsonWithTimeout(
      `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=5`,
      { headers: { Accept: 'application/json' } },
      2500
    );
    return res.ok && Array.isArray(res.data?.data) ? res.data.data : [];
  };

  let results = cleanArtist
    ? await runSearch(`track:"${cleanTitle}" artist:"${cleanArtist}"`)
    : await runSearch(cleanTitle);
  if (!results.length && cleanArtist) {
    results = await runSearch(`${cleanTitle} ${cleanArtist}`);
  }
  if (!results.length && targetDurationSec > 0) {
    results = await runSearch(cleanTitle);
  }

  let bestHit = null;
  let bestScore = -1;
  for (const hit of results) {
    const s = isReasonableTrackMatch(
      hit?.title || '',
      hit?.artist?.name || '',
      Number(hit?.duration || 0),
      cleanTitle,
      cleanArtist,
      targetDurationSec
    );
    if (s > bestScore) {
      bestScore = s;
      bestHit = hit;
    }
  }

  let mapped = null;
  if (bestHit && bestScore >= 24 && bestHit.id) {
    const detailRes = await fetchJsonWithTimeout(
      `https://api.deezer.com/track/${encodeURIComponent(String(bestHit.id))}`,
      { headers: { Accept: 'application/json' } },
      2500
    );
    const detail = detailRes.ok && detailRes.data ? detailRes.data : {};
    const bpmNum = Number(detail.bpm || bestHit.bpm || 0);
    const durSec = Number(detail.duration || bestHit.duration || 0);
    const releaseDate = String(detail.release_date || '').trim();
    mapped = {
      deezerId: String(bestHit.id),
      trackName: detail.title || bestHit.title || '',
      artistName: detail.artist?.name || bestHit.artist?.name || '',
      album: detail.album?.title || bestHit.album?.title || '',
      duration: durSec > 0 ? formatDurationMs(durSec * 1000) : '',
      durationSec: durSec,
      releaseDate,
      era: eraFromReleaseDate(releaseDate),
      bpm: Number.isFinite(bpmNum) && bpmNum > 0 ? Math.round(bpmNum) : 0,
      previewUrl: detail.preview || bestHit.preview || ''
    };
  }

  setCached(deezerSearchCache, cacheKey, mapped);
  return mapped;
}

async function unwrapGroundingRedirectUrl(uri = '') {
  if (!/^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//i.test(uri)) {
    return uri;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(uri, { method: 'HEAD', redirect: 'manual', signal: controller.signal });
    const loc = res.headers.get('location') || '';
    if (loc) return loc;
    const getRes = await fetch(uri, { method: 'GET', redirect: 'manual', signal: controller.signal });
    return getRes.headers.get('location') || uri;
  } catch {
    return uri;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveSpotifyViaGeminiSearch({ title = '', artist = '', apiKey = '', modelName = GEMINI_PRIMARY_MODEL }) {
  if (!apiKey || !title) {
    return { spotifyUrl: '', inputTokens: 0, outputTokens: 0, groundingCalls: 0 };
  }
  const prompt = [
    `Search site:open.spotify.com/track for the song:`,
    `Title: "${title}"`,
    artist ? `Artist: "${artist}"` : '',
    `Return ONLY the exact https://open.spotify.com/track/<id> URL if found in search results, otherwise "".`
  ]
    .filter(Boolean)
    .join('\n');

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
  const res = await fetchJsonWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0 }
      })
    },
    9500
  );

  const inputTokens = Number(res.data?.usageMetadata?.promptTokenCount || 0);
  const outputTokens = Number(res.data?.usageMetadata?.candidatesTokenCount || 0);
  const groundingCalls = res.ok ? 1 : 0;
  if (!res.ok) {
    return { spotifyUrl: '', inputTokens, outputTokens, groundingCalls: 0 };
  }

  const candIds = [];
  const collectMatches = (text = '') => {
    for (const m of String(text || '').matchAll(/https?:\/\/open\.spotify\.com\/track\/([A-Za-z0-9]{15,30})/gi)) {
      const url = `https://open.spotify.com/track/${m[1]}`;
      if (!candIds.includes(url)) candIds.push(url);
    }
  };

  const candObj = res.data?.candidates?.[0] || {};
  for (const part of candObj?.content?.parts || []) {
    if (part?.text) collectMatches(part.text);
  }
  const redirectUris = [];
  for (const chunk of candObj?.groundingMetadata?.groundingChunks || []) {
    const wUri = chunk?.web?.uri || '';
    const wTitle = chunk?.web?.title || '';
    if (wUri) collectMatches(wUri);
    if (wTitle) collectMatches(wTitle);
    if (/^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//i.test(wUri)) {
      // Prioritize chunks whose title/domain indicates Spotify
      if (/spotify/i.test(`${wTitle} ${chunk?.web?.domain || ''}`)) {
        redirectUris.unshift(wUri);
      } else {
        redirectUris.push(wUri);
      }
    }
  }

  if (redirectUris.length) {
    const unwrapped = await Promise.all(redirectUris.slice(0, 5).map(unwrapGroundingRedirectUrl));
    unwrapped.forEach(collectMatches);
  }

  for (const cand of candIds.slice(0, 5)) {
    const verified = await verifySpotifyTrackOembed(cand, title);
    if (verified) {
      return { spotifyUrl: verified, inputTokens, outputTokens, groundingCalls };
    }
  }
  return { spotifyUrl: '', inputTokens, outputTokens, groundingCalls };
}

/**
 * Queries Spotify Web API first (by URL track ID or search) so we obtain official track.name,
 * track.artists array, release_date, duration_ms, and external_urls.spotify before Gemini runs.
 */
export async function lookupSpotifyTrackWithStatus({
  title = '',
  artist = '',
  primaryArtist = '',
  targetDurationSec = 0,
  spotifyUrl = '',
  requireStrongMatch = false,
  maxQueries = 4
} = {}) {
  const tokInfo = await getSpotifyAppAccessTokenWithStatus();
  if (!tokInfo.token) {
    return {
      ok: false,
      status: tokInfo.status,
      httpStatus: tokInfo.httpStatus,
      retryAfterSec: tokInfo.retryAfterSec,
      match: null
    };
  }

  const canonicalizeSpotifyTrackUrl = (u = '') => {
    const m = String(u || '').match(/open\.spotify\.com\/track\/([A-Za-z0-9]{15,30})/i);
    return m ? `https://open.spotify.com/track/${m[1]}` : '';
  };

  const mapSpotifyItem = (item) => {
    const artistsRaw = Array.isArray(item?.artists)
      ? item.artists.map((a) => String(a?.name || '').trim()).filter(Boolean)
      : [];
    const formattedArtists = formatArtistsPipe(artistsRaw);
    const firstArtist = formattedArtists.split(' | ')[0] || artistsRaw[0] || '';
    const releaseDate = String(item?.album?.release_date || '').trim();
    const durMs = Number(item?.duration_ms || 0);
    return {
      spotifyUrl: canonicalizeSpotifyTrackUrl(item?.external_urls?.spotify || ''),
      rawTrackName: String(item?.name || '').trim(),
      trackName: cleanSpotifyTrackTitle(item?.name || ''),
      artistsRaw,
      formattedArtist: formattedArtists,
      primaryArtist: firstArtist,
      album: String(item?.album?.name || '').trim(),
      albumType: String(item?.album?.album_type || '').trim().toLowerCase() || null,
      isrc: String(item?.external_ids?.isrc || '').trim(),
      releaseDate,
      releaseDatePrecision: String(item?.album?.release_date_precision || '').trim(),
      earliestReleaseDate: releaseDate,
      earliestReleaseDatePrecision: String(item?.album?.release_date_precision || '').trim(),
      era: eraFromReleaseDate(releaseDate),
      previewUrl: String(item?.preview_url || '').trim(),
      durationMs: durMs,
      duration: formatDurationMs(durMs)
    };
  };

  // Direct track ID lookup if user pasted a Spotify track URL
  const directMatch = String(spotifyUrl || '').match(/open\.spotify\.com\/track\/([A-Za-z0-9]{15,30})/i);
  if (directMatch) {
    const idRes = await spotifyApiGet(
      `https://api.spotify.com/v1/tracks/${encodeURIComponent(directMatch[1])}`,
      { timeoutMs: 3200 }
    );
    if (!idRes.ok && (idRes.status === 'rate_limited_429' || idRes.status === 'auth_error')) {
      return { ok: false, status: idRes.status, httpStatus: idRes.httpStatus, retryAfterSec: idRes.retryAfterSec, match: null };
    }
    if (idRes.ok && idRes.data?.name) {
      return { ok: true, status: 'ok', httpStatus: 200, retryAfterSec: 0, match: mapSpotifyItem(idRes.data) };
    }
  }

  const cleanTitle = String(title || '').trim();
  const cleanArtist = String(artist || '').trim();
  const searchArtist = String(primaryArtist || cleanArtist.split(' | ')[0] || '').trim();
  if (!cleanTitle) {
    return { ok: false, status: 'not_found', httpStatus: 0, retryAfterSec: 0, match: null };
  }

  const queries = [];
  const allArtistsList = cleanArtist.split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
  if (searchArtist) {
    queries.push({ q: `track:${cleanTitle} artist:${searchArtist}`, market: 'IN' });
    queries.push({ q: `${cleanTitle} ${searchArtist}`, market: 'IN' });
    queries.push({ q: `${cleanTitle} ${searchArtist}`, market: '' });
  }
  if (cleanArtist && cleanArtist !== searchArtist) {
    queries.push({ q: `${cleanTitle} ${cleanArtist.replace(/\s*\|\s*/g, ' ')}`, market: 'IN' });
    if (allArtistsList[1]) {
      queries.push({ q: `track:${cleanTitle} artist:${allArtistsList[1]}`, market: 'IN' });
    }
  }
  queries.push({ q: `track:${cleanTitle}`, market: 'IN' });
  queries.push({ q: cleanTitle, market: '' });

  const candidateItems = [];
  const seenIds = new Set();
  let lastErrorStatus = '';
  let lastHttpStatus = 200;
  let sawOkResponse = false;

  for (const entry of queries.slice(0, maxQueries)) {
    const urlParams = new URLSearchParams({ q: entry.q, type: 'track', limit: '5' });
    if (entry.market) urlParams.set('market', entry.market);
    const spRes = await spotifyApiGet(`https://api.spotify.com/v1/search?${urlParams.toString()}`, { timeoutMs: 3200 });
    if (!spRes.ok) {
      lastErrorStatus = spRes.status;
      lastHttpStatus = spRes.httpStatus;
      if (spRes.status === 'rate_limited_429' || spRes.status === 'auth_error') {
        return {
          ok: false,
          status: spRes.status,
          httpStatus: spRes.httpStatus,
          retryAfterSec: spRes.retryAfterSec,
          match: null
        };
      }
      continue;
    }
    sawOkResponse = true;
    const items = Array.isArray(spRes.data?.tracks?.items) ? spRes.data.tracks.items : [];
    for (const it of items) {
      if (it?.id && !seenIds.has(it.id)) {
        seenIds.add(it.id);
        candidateItems.push(it);
      }
    }
    if (items.length) {
      const hasStrong = items.some((item) => {
        const fakeHit = {
          trackName: cleanSpotifyTrackTitle(item?.name || ''),
          artistName: Array.isArray(item?.artists) ? item.artists.map((a) => a?.name || '').join(' ') : '',
          trackTimeMillis: item?.duration_ms || 0
        };
        return scoreItunesCandidate(fakeHit, cleanTitle, searchArtist, targetDurationSec) >= 50;
      });
      if (hasStrong) break;
    }
  }

  const targetVariant = detectTrackVariantKind(cleanTitle);
  let bestItem = null;
  let bestScore = -1;
  const scoredMatches = [];
  const normCmp = (s) =>
    String(s || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const targetTitleCmp = normCmp(cleanTitle);
  const targetArtistCmp = normCmp(cleanArtist.replace(/\s*\|\s*/g, ' '));
  const targetPrimaryArtistCmp = normCmp(searchArtist);
  const targetArtistTokens = Array.from(
    new Set(`${targetPrimaryArtistCmp} ${targetArtistCmp}`.split(' ').filter((w) => w.length >= 2))
  );

  for (const item of candidateItems) {
    const cleanedItemTitle = cleanSpotifyTrackTitle(item?.name || '');
    const joinedItemArtist = Array.isArray(item?.artists) ? item.artists.map((a) => a?.name || '').join(' ') : '';
    const fakeHit = {
      trackName: cleanedItemTitle,
      artistName: joinedItemArtist,
      trackTimeMillis: item?.duration_ms || 0
    };
    const scorePrimary = scoreItunesCandidate(fakeHit, cleanTitle, searchArtist, targetDurationSec, { targetVariant });
    const scoreFull =
      cleanArtist && cleanArtist !== searchArtist
        ? scoreItunesCandidate(fakeHit, cleanTitle, cleanArtist.replace(/\s*\|\s*/g, ' '), targetDurationSec, { targetVariant })
        : scorePrimary;
    const score = Math.max(scorePrimary, scoreFull);

    const hitTitleCmp = normCmp(cleanedItemTitle);
    const hitArtistCmp = normCmp(joinedItemArtist);
    const titleWords = targetTitleCmp.split(' ').filter((w) => w.length >= 2);
    const titleMatched =
      Boolean(targetTitleCmp && hitTitleCmp) &&
      (hitTitleCmp === targetTitleCmp ||
        hitTitleCmp.includes(targetTitleCmp) ||
        (targetTitleCmp.includes(hitTitleCmp) && hitTitleCmp.length >= Math.max(4, Math.ceil(targetTitleCmp.length * 0.7))) ||
        (titleWords.length >= 2 &&
          titleWords.filter((w) => hitTitleCmp.includes(w)).length / titleWords.length >= 0.75));
    const artistMatched =
      !targetArtistTokens.length ||
      Boolean(targetPrimaryArtistCmp && (hitArtistCmp.includes(targetPrimaryArtistCmp) || targetPrimaryArtistCmp.includes(hitArtistCmp))) ||
      targetArtistTokens.some((tok) => tok.length >= 3 && hitArtistCmp.includes(tok));

    const passesThreshold = requireStrongMatch
      ? score >= 52 && titleMatched && artistMatched
      : score >= 28;

    if (passesThreshold && item?.external_urls?.spotify) {
      scoredMatches.push({ item, score, variant: detectTrackVariantKind(item?.name || '') });
      if (score > bestScore) {
        bestScore = score;
        bestItem = item;
      }
    }
  }

  if (!bestItem) {
    return {
      ok: false,
      status: sawOkResponse ? 'not_found' : lastErrorStatus || 'not_found',
      httpStatus: sawOkResponse ? 200 : lastHttpStatus,
      retryAfterSec: 0,
      match: null
    };
  }

  const mappedBest = mapSpotifyItem(bestItem);
  const minEarliestScore = Math.max(40, bestScore - 15);
  const comparable = scoredMatches
    .filter((entry) => entry.score >= minEarliestScore && entry.variant === targetVariant)
    .map((entry) => ({
      releaseDate: String(entry.item?.album?.release_date || '').trim(),
      releaseDatePrecision: String(entry.item?.album?.release_date_precision || '').trim(),
      previewUrl: String(entry.item?.preview_url || '').trim()
    }))
    .filter((entry) => entry.releaseDate);

  if (comparable.length > 1) {
    comparable.sort((x, y) => compareReleaseDatesEarliestFirst(x.releaseDate, y.releaseDate));
    if (comparable[0]?.releaseDate) {
      mappedBest.earliestReleaseDate = comparable[0].releaseDate;
      mappedBest.earliestReleaseDatePrecision = comparable[0].releaseDatePrecision;
      mappedBest.era = eraFromReleaseDate(comparable[0].releaseDate) || mappedBest.era;
    }
  }
  if (!mappedBest.previewUrl) {
    const withPrev = scoredMatches.find((entry) => entry.score >= minEarliestScore && entry.item?.preview_url);
    if (withPrev) mappedBest.previewUrl = String(withPrev.item.preview_url).trim();
  }
  return { ok: true, status: 'ok', httpStatus: 200, retryAfterSec: 0, match: mappedBest };
}

export async function lookupSpotifyTrackDirect(opts = {}) {
  const res = await lookupSpotifyTrackWithStatus(opts);
  return res?.match || null;
}

async function resolveSpotifyTrackUrl({
  title = '',
  artist = '',
  primaryArtist = '',
  targetDurationSec = 0,
  descriptionSpotifyUrl = '',
  preMatchedSpotifyUrl = '',
  tierUsed = 'free',
  apiKey = ''
}) {
  let usage = { inputTokens: 0, outputTokens: 0, groundingCalls: 0 };
  if (preMatchedSpotifyUrl) {
    return { spotifyUrl: preMatchedSpotifyUrl, usage };
  }

  const cleanTitle = String(title || '').trim();
  const cleanArtist = String(artist || '').trim();
  const searchArtist = String(primaryArtist || cleanArtist.split(' | ')[0] || '').trim();
  if (!cleanTitle) return { spotifyUrl: '', usage };

  // Priority 1 fallback if not pre-resolved
  const direct = await lookupSpotifyTrackDirect({
    title: cleanTitle,
    artist: cleanArtist,
    primaryArtist: searchArtist,
    targetDurationSec
  });
  if (direct?.spotifyUrl) {
    return { spotifyUrl: direct.spotifyUrl, usage };
  }

  // Priority 2: Direct Spotify track URL inside YouTube description (verified via oEmbed)
  if (descriptionSpotifyUrl) {
    const verifiedDesc = await verifySpotifyTrackOembed(descriptionSpotifyUrl, cleanTitle);
    if (verifiedDesc) return { spotifyUrl: verifiedDesc, usage };
  }

  // Priority 3: Paid grounded Gemini Search fallback + redirect unwrap + open.spotify.com/oembed verify
  if (tierUsed === 'paid' && apiKey) {
    const gemSp = await resolveSpotifyViaGeminiSearch({
      title: cleanTitle,
      artist: searchArtist || cleanArtist,
      apiKey,
      modelName: GEMINI_PRIMARY_MODEL
    });
    usage.inputTokens += gemSp.inputTokens || 0;
    usage.outputTokens += gemSp.outputTokens || 0;
    usage.groundingCalls += gemSp.groundingCalls || 0;
    if (gemSp.spotifyUrl) {
      return { spotifyUrl: gemSp.spotifyUrl, usage };
    }
  }

  return { spotifyUrl: '', usage };
}

export async function searchYouTubeVideoUrl(title = '', artist = '') {
  const cleanTitle = String(title || '').trim();
  const cleanArtist = String(artist || '').split(' | ')[0].trim();
  if (!cleanTitle) return '';
  const ytQ = cleanArtist ? `${cleanTitle} ${cleanArtist} official` : cleanTitle;

  if (process.env.YOUTUBE_API_KEY) {
    const ytSearch = await fetchJsonWithTimeout(
      `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=1&q=${encodeURIComponent(ytQ)}&key=${encodeURIComponent(process.env.YOUTUBE_API_KEY)}`,
      {},
      4000
    );
    const vid = ytSearch.data?.items?.[0]?.id?.videoId;
    if (vid) return `https://www.youtube.com/watch?v=${vid}`;
  }

  // Innertube search fallback when YOUTUBE_API_KEY isn't configured on Vercel
  const searchRes = await fetchJsonWithTimeout(
    'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
      },
      body: JSON.stringify({
        query: cleanArtist ? `${cleanTitle} ${cleanArtist}` : cleanTitle,
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20240726.00.00',
            hl: 'en',
            gl: 'US'
          }
        }
      })
    },
    3500
  );
  if (searchRes.ok && searchRes.rawText) {
    const idMatches = [...searchRes.rawText.matchAll(/"videoId":"([A-Za-z0-9_-]{11})"/g)];
    if (idMatches[0]?.[1]) {
      return `https://www.youtube.com/watch?v=${idMatches[0][1]}`;
    }
  }
  return '';
}

async function resolveMissingPlatformLinks({
  url = '',
  youtubeUrl = '',
  spotifyUrl = '',
  title = '',
  artist = '',
  primaryArtist = '',
  targetDurationSec = 0,
  descriptionSpotifyUrl = '',
  preMatchedSpotifyUrl = '',
  tierUsed = 'free',
  apiKey = ''
}) {
  let nextYt = youtubeUrl || (extractYouTubeId(url) ? `https://www.youtube.com/watch?v=${extractYouTubeId(url)}` : '');
  let nextSp = spotifyUrl || preMatchedSpotifyUrl || (/open\.spotify\.com\/track\//i.test(url) ? url : '');
  let spotifyUsage = { inputTokens: 0, outputTokens: 0, groundingCalls: 0 };

  if (!nextSp) {
    const spRes = await resolveSpotifyTrackUrl({
      title,
      artist,
      primaryArtist,
      targetDurationSec,
      descriptionSpotifyUrl,
      preMatchedSpotifyUrl,
      tierUsed,
      apiKey
    });
    nextSp = spRes.spotifyUrl || '';
    spotifyUsage = spRes.usage || spotifyUsage;
  }

  if (nextYt && nextSp) {
    return { youtubeUrl: nextYt, spotifyUrl: nextSp, usage: spotifyUsage };
  }

  if (!nextYt && title) {
    nextYt = await searchYouTubeVideoUrl(title, primaryArtist || artist);
  }

  return { youtubeUrl: nextYt, spotifyUrl: nextSp, usage: spotifyUsage };
}

function isAllowedPreviewAudioUrl(rawUrl = '') {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return (
      host.endsWith('.mzstatic.com') ||
      host === 'itunes.apple.com' ||
      host.endsWith('.itunes.apple.com') ||
      host.endsWith('.dzcdn.net')
    );
  } catch {
    return false;
  }
}

async function fetchAudioInlinePart(previewUrl = '') {
  if (!previewUrl || !isAllowedPreviewAudioUrl(previewUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetch(previewUrl, { method: 'GET', signal: controller.signal });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') || 'audio/mp4').split(';')[0].trim();
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 4 * 1024 * 1024) return null;
    return {
      inline_data: {
        mime_type: contentType.startsWith('audio/') ? contentType : 'audio/mp4',
        data: buf.toString('base64')
      }
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function mergeAllowedOptions(overrides = {}) {
  const cleanArr = (list, fallback) => {
    if (!Array.isArray(list) || !list.length) return [...fallback];
    const cleaned = Array.from(new Set(list.map((v) => String(v ?? '').trim()).filter(Boolean)));
    return cleaned.length ? cleaned : [...fallback];
  };
  return {
    language: cleanArr(overrides.language, ALLOWED_CURATOR_OPTIONS.language),
    events: cleanArr(overrides.events, ALLOWED_CURATOR_OPTIONS.events),
    feels: cleanArr(overrides.feels, ALLOWED_CURATOR_OPTIONS.feels),
    genres: cleanArr(overrides.genres, ALLOWED_CURATOR_OPTIONS.genres),
    paces: cleanArr(overrides.paces, ALLOWED_CURATOR_OPTIONS.paces),
    eras: cleanArr(overrides.eras, ALLOWED_CURATOR_OPTIONS.eras),
    vocalGenders: cleanArr(overrides.vocalGenders, ALLOWED_CURATOR_OPTIONS.vocalGenders).filter(
      (v) => !/^n\/?a$/i.test(v)
    ),
    vocalTypes: cleanArr(overrides.vocalTypes, ALLOWED_CURATOR_OPTIONS.vocalTypes),
    instruments: cleanArr(overrides.instruments, ALLOWED_CURATOR_OPTIONS.instruments),
    catalogStyles: [...ALLOWED_CURATOR_OPTIONS.catalogStyles]
  };
}

function findBestOptionMatch(rawValue, allowedList, aliasMap = {}) {
  if (!rawValue || !Array.isArray(allowedList) || !allowedList.length) return '';
  const clean = String(rawValue).trim();
  if (!clean) return '';

  const exact = allowedList.find((opt) => opt.toLowerCase() === clean.toLowerCase());
  if (exact) return exact;

  const lower = clean.toLowerCase();
  const mappedAlias = aliasMap[lower];
  if (mappedAlias) {
    const aliasMatch = allowedList.find((opt) => opt.toLowerCase() === mappedAlias.toLowerCase());
    if (aliasMatch) return aliasMatch;
  }

  for (const [needle, target] of Object.entries(aliasMap)) {
    if (lower.includes(needle)) {
      const m = allowedList.find((opt) => opt.toLowerCase() === target.toLowerCase());
      if (m) return m;
    }
  }

  const partial = allowedList.find(
    (opt) => opt.toLowerCase().includes(lower) || lower.includes(opt.toLowerCase())
  );
  return partial || '';
}

function mapMultiToAllowed(values, allowedList, aliasMap = {}, maxItems = 4) {
  const arr = Array.isArray(values)
    ? values
    : String(values || '')
        .split(/[,;|]+/)
        .map((s) => s.trim())
        .filter(Boolean);

  const out = [];
  const seen = new Set();
  for (const v of arr) {
    const matched = findBestOptionMatch(v, allowedList, aliasMap);
    if (matched && !seen.has(matched)) {
      seen.add(matched);
      out.push(matched);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

const PACE_ALIASES = {
  slow: 'Slow',
  'slow / ballad': 'Slow',
  ballad: 'Slow',
  mid: 'Mid',
  medium: 'Mid',
  'mid-tempo': 'Mid',
  moderate: 'Mid',
  fast: 'Fast',
  'fast / high-energy': 'Fast',
  'build-up / drop': 'Fast',
  upbeat: 'Fast',
  high: 'Fast'
};

const GENRE_ALIASES = {
  filmi: 'Bollywood',
  hindi: 'Bollywood',
  'hindi soundtrack': 'Bollywood',
  soundtrack: 'Cinematic / Score',
  score: 'Cinematic / Score',
  orchestral: 'Cinematic / Score',
  cinematic: 'Cinematic / Score',
  'indie / acoustic': 'Acoustic / Unplugged',
  acoustic: 'Acoustic / Unplugged',
  unplugged: 'Acoustic / Unplugged',
  sufi: 'Classical / Sufi',
  classical: 'Classical / Sufi',
  hindustani: 'Classical / Sufi',
  ghazal: 'Classical / Sufi',
  punjabi: 'Punjabi / Bhangra',
  bhangra: 'Punjabi / Bhangra',
  folk: 'Folk / Traditional',
  traditional: 'Folk / Traditional',
  jazz: 'Jazz / Vintage',
  vintage: 'Jazz / Vintage',
  lofi: 'Lo-Fi / Chill',
  'lo-fi': 'Lo-Fi / Chill',
  chill: 'Lo-Fi / Chill',
  'r&b': 'R&B / Soul',
  soul: 'R&B / Soul',
  'electronic / edm': 'Electronic',
  electronic: 'Electronic',
  house: 'Electronic / House',
  ambient: 'Ambient / Minimal',
  minimal: 'Ambient / Minimal',
  rock: 'Rock / Alternative',
  alternative: 'Rock / Alternative',
  qawwali: 'Qawwali / Devotional',
  devotional: 'Qawwali / Devotional',
  edm: 'EDM',
  dance: 'EDM'
};

const FEEL_ALIASES = {
  love: 'Romantic',
  romance: 'Romantic',
  emotional: 'Emotional',
  heartfelt: 'Emotional',
  soulful: 'Soulful / Intimate',
  intimate: 'Soulful / Intimate',
  uplifting: 'Uplifting',
  inspiring: 'Uplifting',
  happy: 'Happy / Joyful',
  joyful: 'Happy / Joyful',
  cheerful: 'Happy / Joyful',
  energetic: 'Energetic / Party',
  party: 'Energetic / Party',
  dance: 'Energetic / Party',
  upbeat: 'Energetic / Party',
  cinematic: 'Cinematic / Epic',
  epic: 'Cinematic / Epic',
  grand: 'Cinematic / Epic',
  dreamy: 'Dreamy / Ethereal',
  ethereal: 'Dreamy / Ethereal',
  nostalgic: 'Nostalgic',
  warm: 'Nostalgic',
  playful: 'Playful / Fun',
  fun: 'Playful / Fun',
  dramatic: 'Dramatic / Intense',
  intense: 'Dramatic / Intense'
};

const EVENT_ALIASES = {
  mehendi: 'Mehndi',
  ceremony: 'Wedding',
  pheras: 'Wedding',
  'bridal entry': 'Wedding',
  vidai: 'Vidhai',
  vidaai: 'Vidhai',
  'pre wedding': 'Pre-Wedding',
  prewedding: 'Pre-Wedding',
  cocktail: 'Reception',
  'first dance': 'Reception',
  teaser: 'Pre-Wedding'
};

const INSTRUMENT_ALIASES = {
  keys: 'Piano',
  piano: 'Piano',
  synth: 'Synth / Pads',
  synthesizer: 'Synth / Pads',
  pads: 'Synth / Pads',
  harmonium: 'Harmonium',
  guitar: 'Acoustic Guitar',
  'acoustic guitar': 'Acoustic Guitar',
  'electric guitar': 'Electric Guitar',
  violin: 'Violin',
  cello: 'Cello',
  strings: 'Orchestral Strings',
  'orchestral strings': 'Orchestral Strings',
  harp: 'Harp',
  ukulele: 'Ukulele',
  sitar: 'Sitar',
  santoor: 'Santoor',
  sarangi: 'Sarangi',
  sarod: 'Sarod',
  flute: 'Flute / Bansuri',
  bansuri: 'Flute / Bansuri',
  shehnai: 'Shehnai',
  sax: 'Saxophone',
  saxophone: 'Saxophone',
  brass: 'Brass / Horns',
  horns: 'Brass / Horns',
  trumpet: 'Brass / Horns',
  tabla: 'Tabla',
  dhol: 'Dhol / Dholak',
  dholak: 'Dhol / Dholak',
  drums: 'Drums / Percussion',
  percussion: 'Drums / Percussion',
  claps: 'Claps / Snaps',
  snaps: 'Claps / Snaps'
};

function normalizeCatalogStyle(raw = '') {
  const lower = String(raw || '').trim().toLowerCase();
  if (lower === 'western') return 'western';
  if (lower === 'south_asian' || lower === 'indian' || lower.includes('south asian')) return 'south_asian';
  if (lower === 'both' || lower.includes('both')) return 'both';
  return 'both';
}

const MOOD_REJECT_BREAKUP_RE =
  /(?:\b(?:heartbreak|breakup|broken\s*heart|bewafa|judai|alvida|tanhai|dard\s*e|dil\s*toota|dil\s*toda|chhod\s*ke\s*(?:chale|gaye|mat\s*ja)|goodbye\s+my\s+love|lost\s+love|unrequited|grief|mourning|funeral|rest\s+in\s+peace|teri\s+yaad\s+sata(?:ve|ye|ti)|kaise\s+kate\s+din[\s-]*raat|tere\s+bina\s+ab\s+kaise\s+jiye|teri\s+kami\s+ki|birha|virah|bichhad\s+(?:gaye|gaya|gayi|ke|kar))\b|तेरी\s+याद\s+सता|कैसे\s+कटे\s+दिन|जुदाई|बेवफ़ा|बेवफा|अलविदा|तन्हाई|दिल\s+टूटा|विरह|बिछड़\s*(?:गए|गया|गई|के|कर))/i;

const MOOD_CAUTION_MIXED_RE =
  /(?:\b(?:theher\s*jao+\s*na|thahar\s*jao+\s*na|tarsao+\s*na|tarsaao+\s*na|rijhaa?un|manaa?un|samjhaa?un|rooth[aei]?|khafa|maan\s*jao?|please\s+stay|don'?t\s+leave|need\s+(?:some\s+)?space|meet\s+in\s+the\s+middle|arguing|fight\s+with\s+you|making\s+up|plead(?:ing)?|begging\s+you|forgive\s+me|tere\s+bina\b[^\n]{0,45}\b(?:khafa|rooth|tanha|akela|akele|aansu|dard|neend|nindiya|kaise\s+jiye)|adhoori\s+(?:si\s+)?(?:hai\s+)?kahani)\b|तेरे\s+बिना[^\n]{0,45}(?:ख़फ़ा|खफा|रूठ|तन्हा|अकेल|आँसू|दर्द|निंदिया|नींद|कैसे\s+जिय)|ठहर\s+जाओ\s+ना|तरसाओ\s+ना|रिझाऊँ|मनाऊँ|समझाऊँ|रूठे|ख़फ़ा|खफा|मान\s+जाओ|अधूरी\s+(?:सी\s+)?(?:है\s+)?कहानी|पानी\s+में\s+डूबे\s+(?:हुए\s+)?ख़्वाब)/i;

export function screenLyricsAndTitleForMood({ title = '', lyrics = '', openingDescription = '', descriptionContext = '' } = {}) {
  const combined = `${title}\n${lyrics}\n${openingDescription}\n${descriptionContext}`.normalize('NFKC').trim();
  if (!combined) return { moodVerdict: 'happy_wedding_safe', moodWarningReason: '' };
  if (MOOD_REJECT_BREAKUP_RE.test(combined)) {
    return {
      moodVerdict: 'reject_sad_breakup',
      moodWarningReason: 'Sad / heartbreak / breakup theme detected in lyrics or description.'
    };
  }
  if (MOOD_CAUTION_MIXED_RE.test(combined)) {
    return {
      moodVerdict: 'caution_mixed_tone',
      moodWarningReason: 'Not pure happy wedding tone — pleading, conflict, or reconciliation lyrics detected.'
    };
  }
  return { moodVerdict: 'happy_wedding_safe', moodWarningReason: '' };
}

function buildGeminiStructuredSchema(allowed) {
  return {
    type: 'OBJECT',
    properties: {
      cleanTitle: { type: 'STRING' },
      cleanArtists: { type: 'ARRAY', items: { type: 'STRING' } },
      moodVerdict: { type: 'STRING', enum: ['happy_wedding_safe', 'caution_mixed_tone', 'reject_sad_breakup'] },
      moodWarningReason: { type: 'STRING' },
      sadWarning: { type: 'BOOLEAN' },
      sadReason: { type: 'STRING' },
      vocalType: { type: 'STRING', enum: allowed.vocalTypes },
      vocals: { type: 'STRING' },
      language: { type: 'ARRAY', items: { type: 'STRING' } },
      era: { type: 'STRING' },
      pace: { type: 'STRING', enum: allowed.paces },
      instruments: { type: 'ARRAY', items: { type: 'STRING' } },
      genres: { type: 'ARRAY', items: { type: 'STRING' } },
      feels: { type: 'ARRAY', items: { type: 'STRING' } },
      events: { type: 'ARRAY', items: { type: 'STRING' } },
      catalogStyle: { type: 'STRING', enum: allowed.catalogStyles },
      hiddenKeywords: { type: 'ARRAY', items: { type: 'STRING' } }
    },
    required: [
      'cleanTitle',
      'cleanArtists',
      'moodVerdict',
      'moodWarningReason',
      'sadWarning',
      'sadReason',
      'vocalType',
      'vocals',
      'language',
      'era',
      'pace',
      'instruments',
      'genres',
      'feels',
      'events',
      'catalogStyle',
      'hiddenKeywords'
    ]
  };
}

async function callGeminiWithFallback({ apiKey, prompt, audioPart, allowed, useGrounding = false, tierUsed = 'free' }) {
  if (!apiKey) {
    return {
      ok: false,
      reason: 'missing_api_key',
      modelUsed: null,
      data: null,
      inputTokens: 0,
      outputTokens: 0,
      groundingCalls: 0
    };
  }

  const parts = [];
  if (audioPart) parts.push(audioPart);
  parts.push({ text: prompt });

  const buildPayload = ({ structured = true, grounding = false } = {}) => {
    const payload = {
      contents: [{ role: 'user', parts }],
      generationConfig: structured
        ? {
            temperature: 0.2,
            responseMimeType: 'application/json',
            responseSchema: buildGeminiStructuredSchema(allowed)
          }
        : {
            temperature: 0.2
          }
    };
    if (grounding) {
      payload.tools = [{ google_search: {} }];
    }
    return JSON.stringify(payload);
  };

  let accInputTokens = 0;
  let accOutputTokens = 0;
  let accGroundingCalls = 0;

  const invokeModel = async (modelName, { structured = true, grounding = false } = {}) => {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const res = await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: buildPayload({ structured, grounding })
      },
      14_000
    );
    accInputTokens += Number(res.data?.usageMetadata?.promptTokenCount || 0);
    accOutputTokens += Number(res.data?.usageMetadata?.candidatesTokenCount || 0);
    if (res.ok && grounding) accGroundingCalls += 1;

    if (!res.ok) {
      return { ok: false, status: res.status, error: res.data?.error?.message || `HTTP ${res.status}` };
    }
    const rawText = res.data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || '').join('') || '';
    const parsed = extractJsonObjectFromText(rawText);
    if (parsed && typeof parsed === 'object') {
      return {
        ok: true,
        status: res.status,
        modelUsed: modelName,
        data: parsed,
        inputTokens: accInputTokens,
        outputTokens: accOutputTokens,
        groundingCalls: accGroundingCalls
      };
    }
    return { ok: false, status: res.status, error: 'Invalid JSON from Gemini' };
  };

  const invokeWithGroundingHandling = async (modelName) => {
    if (useGrounding) {
      let res = await invokeModel(modelName, { structured: true, grounding: true });
      if (res.ok) return res;
      // Some models reject responseSchema combined with google_search grounding (HTTP 400); retry keeping grounding enabled
      if (res.status === 400 || res.error === 'Invalid JSON from Gemini') {
        const groundedText = await invokeModel(modelName, { structured: false, grounding: true });
        if (groundedText.ok) return groundedText;
        res = groundedText;
      }
      return res;
    }
    return invokeModel(modelName, { structured: true, grounding: false });
  };

  // On paid tier, lock to gemini-3.8-flash and only fall back to flash-lite if the paid call itself errors
  const modelOrder = [GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL];
  let lastErr = null;
  for (let i = 0; i < modelOrder.length; i++) {
    const modelName = modelOrder[i];
    let res = await invokeWithGroundingHandling(modelName);
    if (!res.ok && (res.status === 429 || res.status === 503 || res.status === 0) && modelName === GEMINI_FALLBACK_MODEL) {
      await sleep(1000);
      res = await invokeWithGroundingHandling(modelName);
    }
    if (res.ok) return res;
    lastErr = { ...res, modelUsed: modelName };
    if (res.status !== 0 && res.status !== 429 && res.status !== 404 && res.status !== 503 && res.status !== 500 && res.status !== 400) {
      return {
        ok: false,
        reason: 'gemini_error',
        modelUsed: modelName,
        error: res.error,
        inputTokens: accInputTokens,
        outputTokens: accOutputTokens,
        groundingCalls: accGroundingCalls
      };
    }
    if (tierUsed === 'paid' && i === 0) {
      // Paid error -> explicit error fallback to flash-lite only after logging error
      continue;
    }
  }

  return {
    ok: false,
    reason: lastErr?.status === 429 ? 'rate_limited' : 'gemini_error',
    modelUsed: lastErr?.modelUsed || GEMINI_PRIMARY_MODEL,
    error: lastErr?.error || 'Gemini request failed',
    inputTokens: accInputTokens,
    outputTokens: accOutputTokens,
    groundingCalls: accGroundingCalls
  };
}

/**
 * Layer 2: Audio + Lyrics + BPM + Metadata analysis via Gemini.
 */
async function runLayer2GeminiAnalysis({ layer1, allowed, apiKey, useGrounding = false, tierUsed = 'free' }) {
  if (!apiKey) {
    return {
      usedGemini: false,
      modelUsed: null,
      fallbackReason: 'no_api_key',
      raw: null,
      inputTokens: 0,
      outputTokens: 0,
      groundingCalls: 0
    };
  }

  const audioPart = layer1.previewUrl ? await fetchAudioInlinePart(layer1.previewUrl) : null;
  const lyricsExcerpt = String(layer1.lyrics || '').trim().slice(0, 1400);
  const prompt = [
    'You are a wedding film music supervisor tagging tracks for Indian & Western wedding editors.',
    audioPart
      ? 'Listen closely to the attached 30-second audio preview AND review all track details, lyrics, and BPM below.'
      : 'No audio preview is attached; classify carefully from the track details, lyrics, BPM, and credits below.',
    useGrounding
      ? 'Web search grounding is enabled: if artist, era, language, or genre details are sparse or unclear, search for the song details before returning JSON.'
      : '',
    '',
    `Track Title: ${layer1.title || 'Unknown'}`,
    `Artist: ${layer1.artist || 'Unknown'}`,
    layer1.rawYoutubeTitle ? `Raw YouTube Title: ${layer1.rawYoutubeTitle}` : undefined,
    layer1.youtubeChannel ? `YouTube Channel: ${layer1.youtubeChannel}` : undefined,
    `Track Duration: ${layer1.duration || 'Unknown'}`,
    `Deezer BPM Reference: ${layer1.bpm ? String(layer1.bpm) : 'Unknown'}`,
    `LRCLIB Instrumental Flag: ${layer1.lyricsInstrumental ? 'true (verified instrumental)' : 'false / unknown'}`,
    `Album / Film: ${layer1.album || 'Unknown'}`,
    `iTunes Genre Hint: ${layer1.itunesGenre || 'Unknown'}`,
    `Release Year: ${layer1.releaseDate ? String(layer1.releaseDate).slice(0, 4) : 'Unknown'}`,
    `Release Era: ${layer1.era || 'Unknown'}`,
    layer1.openingDescription ? `Opening YouTube Description:\n${layer1.openingDescription}` : 'Opening YouTube Description: None',
    `YouTube Context / Credits: ${layer1.descriptionContext || 'None'}`,
    lyricsExcerpt ? `Lyrics Excerpt:\n${lyricsExcerpt}` : 'Lyrics Excerpt: Unavailable',
    '',
    'CRITICAL TAGGING DISCIPLINE:',
    '- Always extract `cleanTitle` (pure song title, never studio/label names) and `cleanArtists` (array of singer/composer names from Raw YouTube Title and Audio Credits, excluding label/studio channel names).',
    '- Always return a JSON object matching the schema keys below (never leave language or filter arrays empty when a track can be classified).',
    '- Pay close attention to the Opening YouTube Description and Credits for explicit musical cues (e.g., "shimmering duet", "70s/80s disco-inspired beat", "pulsing bassline", synth/electronic vs acoustic ballad) so Genre, Instrument, Vocals, Pace, and Hidden Keywords reflect the actual production rather than defaulting to acoustic clichés.',
    '- EVENT PRECISION (NO PADDING): Returning 1 or 2 `events` tags is preferred when a song fits a specific occasion. NEVER pad `events` to 3–4 items just to fill slots.',
    '- STRICT NON-WEDDING MILESTONE ISOLATION: If the title or lyrics explicitly celebrate a non-wedding milestone (such as "Happy Birthday", newborn/baby/child lyrics like "when you crawl", first steps, or baby celebration), lock `events` strictly to matching milestone events ("Birthday", "Baby Shower") and FORBID adding ANY couple-wedding events ("Pre-Wedding", "Engagement", "Wedding", "Reception", "Sangeet", "Haldi", "Mehndi", "Baraat", "Nikah", "Afterparty", "Vidhai") or wedding-couple keywords ("first dance", "reception montage", "couple portrait", "wedding highlights").',
    '- EXPLICIT RITUAL & LYRIC MAPPING RULES:',
    '  * Lyrics or title referencing colors, rang, gulal, Holi, or playful daytime color celebration -> MUST include "Haldi".',
    '  * Lyrics or title referencing mehndi or henna -> MUST include "Mehndi".',
    '  * High-energy dhol or groom procession -> "Baraat".',
    '  * Emotional bride farewell / leaving home -> "Vidhai".',
    '- pace: Choose "Fast" ONLY if the track clearly has a driving high-BPM dance/bhangra/EDM/club beat. Disco/synth-groove tracks with a steady pulsing bassline are usually "Mid" or "Fast". Slow acoustic, ambient, devotional, indie, or romantic melodies MUST be "Slow" (or "Mid" only if there is a steady rhythmic groove). Use Deezer BPM as a guide, recognizing half-time slow ballads.',
    '- Mood & Events discipline: Do NOT use "Energetic / Party", "Afterparty", or "Baraat" unless upbeat dance energy is explicitly present. Slow romantic/soulful/devotional ballads belong to grounded feels ("Romantic", "Soulful / Intimate", "Emotional", "Dreamy / Ethereal", "Nostalgic").',
    '- WEDDING-MOOD VERDICT (`moodVerdict`, 3 states — check lyrics, title, and song description closely):',
    '  * "happy_wedding_safe": Genuinely joyful, warm, celebratory, or pure secure love/devotion without conflict or pleading.',
    '  * "caution_mixed_tone": Contains pleading, trying to pacify/persuade an upset partner, relationship conflict, reconciliation after a fight ("meet in the middle"), emotional tension, longing "without you / tere bina" bridges inside an otherwise sweet song, wistful/dreamy escapism about feeling lost ("adhoori si kahani", drifting away), or bittersweet undertone—do NOT tag wistful escapism songs as pure "Haldi".',
    '  * "reject_sad_breakup": Sadness, heartbreak, breakup, betrayal, virah/separation, yearning/pining ("kaise kate din-raat", "teri yaad satave"), loss, grieving, loneliness, or mourning unsuitable for happy weddings.',
    '- sadWarning: Return true ONLY when `moodVerdict` is "reject_sad_breakup"; otherwise false.',
    '- moodWarningReason / sadReason: Short 1-sentence reason explaining the pleading/conflict/sad lyrics when `moodVerdict` is NOT "happy_wedding_safe", else "".',
    '- hiddenKeywords: Return 4 to 5 restrained, accurate lowercase search keywords STRICTLY aligned with the chosen `events` (exclude title/artist words). NEVER invent generic wedding terms ("first dance", "reception montage", "couple portrait", "wedding highlights") unless those matching events are selected. NEVER use generic deliverable words ("teaser", "trailer", "reel"). NEVER output "party anthem", "cocktail night", "sangeet entry", or "dance" unless upbeat dance energy is truly present.',
    '',
    'Strictly return ONLY a valid JSON object using ONLY these allowed options:',
    '- cleanTitle: string (pure song title only)',
    '- cleanArtists: array of strings (real performers/composers only, never studio/record labels)',
    '- moodVerdict: "happy_wedding_safe" | "caution_mixed_tone" | "reject_sad_breakup"',
    '- moodWarningReason: string (1 concise sentence if caution/reject, else "")',
    `- vocalType (Lyrics / Instrumental): ${JSON.stringify(allowed.vocalTypes)}`,
    `- vocals (if With Lyrics; return "" if Instrumental): ${JSON.stringify(allowed.vocalGenders)}`,
    `- language (return ["Instrumental"] if vocalType is "Instrumental"): ${JSON.stringify(allowed.language)}`,
    `- era (if Release Era above is known, echo it; else choose best fit from list or ""): ${JSON.stringify(allowed.eras)}`,
    `- pace (Pace / Tempo): ${JSON.stringify(allowed.paces)}`,
    `- instruments (choose 0-4 audible lead instruments): ${JSON.stringify(allowed.instruments)}`,
    `- genres (choose 1-3): ${JSON.stringify(allowed.genres)}`,
    `- feels (Feel / Mood, choose 1-3): ${JSON.stringify(allowed.feels)}`,
    `- events (Suggested Event, choose 1-2 preferred, max 3): ${JSON.stringify(allowed.events)}`,
    `- catalogStyle (Type of Wedding: "south_asian" = Indian, "western" = Western, "both" = works cleanly for both): ${JSON.stringify(allowed.catalogStyles)}`,
    '- sadWarning: boolean (true if reject_sad_breakup)',
    '- sadReason: short 1-sentence reason when sad/caution detected, else "".',
    '- hiddenKeywords: array of 4-5 lowercase occasion-matched search terms (e.g. "birthday tribute", "haldi celebration", "first dance", "bridal entry" — never use "teaser", "trailer", or "reel").'
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  let gem = await callGeminiWithFallback({ apiKey, prompt, audioPart, allowed, useGrounding, tierUsed });
  let totalIn = gem.inputTokens || 0;
  let totalOut = gem.outputTokens || 0;
  let totalGround = gem.groundingCalls || 0;

  // If audio attachment caused an error, guarantee text-only retry
  if (!gem.ok && audioPart) {
    gem = await callGeminiWithFallback({ apiKey, prompt, audioPart: null, allowed, useGrounding, tierUsed });
    totalIn += gem.inputTokens || 0;
    totalOut += gem.outputTokens || 0;
    totalGround += gem.groundingCalls || 0;
  }
  if (!gem.ok) {
    return {
      usedGemini: false,
      modelUsed: gem.modelUsed,
      fallbackReason: gem.reason,
      fallbackError: gem.error || '',
      raw: null,
      inputTokens: totalIn,
      outputTokens: totalOut,
      groundingCalls: totalGround
    };
  }

  return {
    usedGemini: true,
    modelUsed: gem.modelUsed,
    hasAudioPreview: Boolean(audioPart),
    raw: gem.data,
    inputTokens: totalIn,
    outputTokens: totalOut,
    groundingCalls: totalGround
  };
}

/**
 * Layer 3: Strict mapping & validation against Curator Console allowed options.
 */
export function mapEnrichmentToCuratorValues({ layer1, geminiRaw, allowed }) {
  const safeTitle = layer1.title || '';
  const safeArtist = layer1.artist || '';

  // Infer conservative Layer 1 fallback defaults when Gemini isn't available
  const rawGenreHint = String(layer1.itunesGenre || '').toLowerCase();
  const titleArtistText = `${safeTitle} ${safeArtist}`.toLowerCase();
  const guessedInstrumental = /\b(?:instrumental|karaoke|piano version|acoustic cover|cello cover|violin cover)\b/i.test(titleArtistText);

  const vocalType =
    findBestOptionMatch(geminiRaw?.vocalType, allowed.vocalTypes) ||
    (guessedInstrumental ? 'Instrumental' : '');

  const isInstrumental = vocalType === 'Instrumental';

  let language = isInstrumental
    ? ['Instrumental']
    : mapMultiToAllowed(geminiRaw?.language, allowed.language, {}, 3).filter(
        (l) => !/^instrumental$/i.test(l)
      );

  if (isInstrumental && allowed.language.includes('Instrumental')) {
    language = ['Instrumental'];
  }

  const vocals = isInstrumental
    ? ''
    : findBestOptionMatch(geminiRaw?.vocals, allowed.vocalGenders);

  const pace = findBestOptionMatch(geminiRaw?.pace, allowed.paces, PACE_ALIASES);

  const instruments = mapMultiToAllowed(geminiRaw?.instruments, allowed.instruments, INSTRUMENT_ALIASES, 4);

  const rawGenreInput = geminiRaw?.genres?.length
    ? geminiRaw.genres
    : layer1.itunesGenre
    ? [layer1.itunesGenre]
    : [];
  const genres = mapMultiToAllowed(rawGenreInput, allowed.genres, GENRE_ALIASES, 3);

  let feels = mapMultiToAllowed(geminiRaw?.feels, allowed.feels, FEEL_ALIASES, 3);
  let events = mapMultiToAllowed(geminiRaw?.events, allowed.events, EVENT_ALIASES, 3);

  const cueText = `${safeTitle} ${layer1.lyrics || ''} ${layer1.openingDescription || ''}`.toLowerCase();
  const hasHappyBirthday = /\bhappy\s+birthday\b/i.test(`${safeTitle} ${layer1.lyrics || ''}`);
  const hasBabyMilestone = /\b(?:when\s+you\s+crawl|baby\s+shower|newborn|first\s+steps)\b/i.test(cueText);
  const isMilestoneNonWedding =
    hasHappyBirthday ||
    hasBabyMilestone ||
    events.includes('Birthday') ||
    events.includes('Baby Shower');

  if (pace === 'Slow' && !isMilestoneNonWedding) {
    const slowFeels = feels.filter((f) => f !== 'Energetic / Party');
    feels = slowFeels.length
      ? slowFeels
      : mapMultiToAllowed(['Romantic', 'Soulful / Intimate'], allowed.feels, FEEL_ALIASES, 2);

    const slowEvents = events.filter((e) => e !== 'Afterparty' && e !== 'Baraat');
    events = slowEvents.length
      ? slowEvents
      : mapMultiToAllowed(['Wedding', 'Pre-Wedding'], allowed.events, EVENT_ALIASES, 2);
  }

  // Post-classification ritual & milestone guardrails
  if (hasHappyBirthday || (isMilestoneNonWedding && (events.includes('Birthday') || events.includes('Baby Shower')))) {
    const milestoneOnly = events.filter((e) => e === 'Birthday' || e === 'Baby Shower');
    if (hasHappyBirthday && allowed.events.includes('Birthday') && !milestoneOnly.includes('Birthday')) {
      milestoneOnly.unshift('Birthday');
    }
    if (hasBabyMilestone && allowed.events.includes('Baby Shower') && !milestoneOnly.includes('Baby Shower')) {
      milestoneOnly.push('Baby Shower');
    }
    if (milestoneOnly.length) {
      events = milestoneOnly;
    }
  } else {
    if (/\b(?:gulaal|gulal|holi|haldi|ubtan|rang\s+barse|rang\s+de|khele\s+holi)\b/i.test(cueText) && allowed.events.includes('Haldi') && !events.includes('Haldi')) {
      events = ['Haldi', ...events].slice(0, 3);
    }
    if (/\b(?:mehndi|mehendi|henna)\b/i.test(cueText) && allowed.events.includes('Mehndi') && !events.includes('Mehndi')) {
      events = ['Mehndi', ...events].slice(0, 3);
    }
  }

  const catalogStyle = geminiRaw?.catalogStyle
    ? normalizeCatalogStyle(geminiRaw.catalogStyle)
    : /bollywood|hindi|punjabi|indian|sufi|tollywood|kollywood/i.test(`${rawGenreHint} ${language.join(' ')}`)
    ? 'south_asian'
    : 'both';

  const formattedArtistFinal = formatArtistsPipe(safeArtist) || safeArtist;
  const titleArtistTokens = new Set(
    `${safeTitle} ${formattedArtistFinal}`
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );
  const hiddenKeywords = [];
  const seenKw = new Set();
  const isSlowBallad = pace === 'Slow';
  const onlyNonWeddingMilestones =
    events.length > 0 && events.every((e) => e === 'Birthday' || e === 'Baby Shower');
  const hasReceptionEvent = events.includes('Reception');
  const hasCoupleWeddingEvent = events.some((e) =>
    ['Pre-Wedding', 'Engagement', 'Wedding', 'Reception', 'Sangeet', 'Haldi', 'Mehndi', 'Baraat', 'Nikah', 'Vidhai'].includes(e)
  );

  for (const rawKw of Array.isArray(geminiRaw?.hiddenKeywords) ? geminiRaw.hiddenKeywords : []) {
    const clean = String(rawKw || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 2 || clean.length > 36 || seenKw.has(clean)) continue;
    // Never emit generic deliverable format words ("teaser", "trailer", "reel")
    if (/\b(?:teaser|trailer|reels?)\b/i.test(clean)) continue;
    if (
      onlyNonWeddingMilestones &&
      /\b(?:wedding|reception|first\s+dance|couple\s+portrait|bridal|groom|haldi|mehndi|sangeet|baraat|engagement|pre[- ]?wedding)\b/i.test(
        clean
      )
    ) {
      continue;
    }
    if (!hasReceptionEvent && /\b(?:reception|first\s+dance|cocktail)\b/i.test(clean)) continue;
    if (!hasCoupleWeddingEvent && /\b(?:wedding|couple\s+portrait|bridal)\b/i.test(clean)) continue;
    if (
      isSlowBallad &&
      (/(?:party\s*anthem|cocktail\s*night|sangeet\s*entry|afterparty|baraat|club\s*banger|dance\s*floor|rave)/i.test(clean) ||
        /^(?:dance|party|high\s*energy|upbeat)$/i.test(clean))
    ) {
      continue;
    }
    const words = clean.split(' ').filter((w) => w.length >= 2);
    if (!words.length || !words.some((w) => !titleArtistTokens.has(w))) continue;
    seenKw.add(clean);
    hiddenKeywords.push(clean);
    if (hiddenKeywords.length >= 6) break;
  }

  if (onlyNonWeddingMilestones && hiddenKeywords.length < 3) {
    const milestoneFallbacks = events.includes('Baby Shower')
      ? ['birthday tribute', 'baby milestone', 'family celebration', 'parent love song']
      : ['birthday celebration', 'family tribute', 'milestone film', 'parent dedication'];
    for (const kw of milestoneFallbacks) {
      if (!seenKw.has(kw)) {
        seenKw.add(kw);
        hiddenKeywords.push(kw);
      }
      if (hiddenKeywords.length >= 4) break;
    }
  }

  const era =
    findBestOptionMatch(layer1.era, allowed.eras) ||
    findBestOptionMatch(geminiRaw?.era, allowed.eras);

  const detScreen = screenLyricsAndTitleForMood({
    title: safeTitle,
    lyrics: layer1.lyrics || '',
    openingDescription: layer1.openingDescription || '',
    descriptionContext: layer1.descriptionContext || ''
  });
  const gemVerdictRaw = String(geminiRaw?.moodVerdict || '').trim();
  const gemReason = String(geminiRaw?.moodWarningReason || geminiRaw?.sadReason || '').trim();
  let moodVerdict =
    gemVerdictRaw === 'reject_sad_breakup' || geminiRaw?.sadWarning === true
      ? 'reject_sad_breakup'
      : gemVerdictRaw === 'caution_mixed_tone'
      ? 'caution_mixed_tone'
      : 'happy_wedding_safe';
  let moodWarningReason = gemReason;

  const rank = { happy_wedding_safe: 0, caution_mixed_tone: 1, reject_sad_breakup: 2 };
  if (rank[detScreen.moodVerdict] > rank[moodVerdict]) {
    moodVerdict = detScreen.moodVerdict;
    moodWarningReason = moodWarningReason || detScreen.moodWarningReason;
  }
  if (moodVerdict === 'caution_mixed_tone' && !moodWarningReason) {
    moodWarningReason = 'Not pure happy wedding tone — pleading, conflict, or bittersweet lyrics detected.';
  } else if (moodVerdict === 'reject_sad_breakup' && !moodWarningReason) {
    moodWarningReason = 'Sad, heartbreak, or breakup lyrics detected.';
  } else if (moodVerdict === 'happy_wedding_safe') {
    moodWarningReason = '';
  }

  return {
    title: safeTitle,
    artist: formattedArtistFinal,
    duration: layer1.duration || '',
    lengthBucket: computeLengthBucketFromDuration(layer1.duration || ''),
    releaseDate: layer1.releaseDate || '',
    earliestReleaseDate: layer1.earliestReleaseDate || layer1.releaseDate || '',
    era,
    platform: 'YouTube',
    primaryUrl: layer1.youtubeUrl || '',
    previewUrl: layer1.previewUrl || '',
    youtubeUrl: layer1.youtubeUrl || '',
    spotifyUrl: layer1.spotifyUrl || '',
    vocalType,
    vocals,
    language,
    pace,
    instruments,
    genres,
    feels,
    events,
    catalogStyle,
    hiddenKeywords,
    moodVerdict,
    moodWarningReason,
    cautionWarning: moodVerdict === 'caution_mixed_tone',
    sadWarning: moodVerdict === 'reject_sad_breakup',
    sadReason: moodWarningReason
  };
}

/**
 * Main 3-layer metadata enrichment entrypoint.
 */
export async function enrichTrackMetadata(
  input = {},
  {
    allowedOptions = null,
    bypassCache = false,
    tier = 'free',
    deepReleaseDateCheck = false,
    preResolved = null
  } = {}
) {
  const enrichStartedAt = Date.now();
  const useDeepDateCheck = Boolean(deepReleaseDateCheck);
  const requestedTier = tier === 'paid' ? 'paid' : 'free';
  let rawUrl = String(input.url || input.youtubeUrl || input.spotifyUrl || '').trim();
  const rawYtId = extractYouTubeId(rawUrl);
  if (rawYtId) {
    rawUrl = `https://www.youtube.com/watch?v=${rawYtId}`;
  }
  let title = String(input.title || '').trim();
  let artist = String(input.artist || '').trim();

  if (!rawUrl && !title) {
    throw new Error('Either url or title is required for track enrichment.');
  }

  const cacheKey = JSON.stringify({
    url: rawUrl,
    title: title.toLowerCase(),
    artist: artist.toLowerCase(),
    tier: requestedTier,
    deep: useDeepDateCheck ? 1 : 0
  });

  if (!bypassCache && !preResolved) {
    const cached = getCached(enrichmentResultCache, cacheKey);
    if (cached) return { ...cached, cached: true };
  }

  const timings = {
    ytMs: 0,
    spotifyMs: 0,
    itunesMs: 0,
    mbMs: 0,
    wikiMs: 0,
    lyricsMs: 0,
    geminiMs: 0,
    totalMs: 0
  };
  const timeCall = async (key, fn) => {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      timings[key] = Math.max(timings[key], Date.now() - t0);
    }
  };

  // Layer 1a: Resolve oEmbed + YouTube watch page context in parallel (or reuse preResolved ytWatch)
  const ytStartedAt = Date.now();
  const [oembedSettled, ytWatchSettled] = await Promise.allSettled([
    preResolved?.oembed
      ? Promise.resolve(preResolved.oembed)
      : rawUrl
      ? fetchOembedTitleArtist(rawUrl)
      : Promise.resolve(null),
    preResolved?.ytWatch
      ? Promise.resolve(preResolved.ytWatch)
      : rawYtId
      ? fetchYouTubeWatchContext(rawYtId, { fastMode: !useDeepDateCheck })
      : Promise.resolve(null)
  ]);
  const oembed = oembedSettled.status === 'fulfilled' ? oembedSettled.value : null;
  const ytWatch = ytWatchSettled.status === 'fulfilled' ? ytWatchSettled.value : null;
  if (!preResolved?.ytWatch && (rawUrl || rawYtId)) {
    timings.ytMs = Date.now() - ytStartedAt;
  }

  const rawYoutubeTitle = ytWatch?.title || oembed?.rawTitle || oembed?.title || '';
  const youtubeChannel = ytWatch?.author || oembed?.rawAuthorName || '';
  const ytCleaned = rawYoutubeTitle
    ? cleanRawTrackTitleAndArtist(rawYoutubeTitle, ytWatch?.artist || youtubeChannel || '')
    : null;

  // Prefer fresh YouTube parser output over noisy pre-filled studio/delimiter strings from legacy client pre-fetch
  const titleLooksNoisy =
    !title ||
    title.includes('|') ||
    /\s+[-–—]\s+/.test(title) ||
    isStudioOrLabelSegment(title) ||
    Boolean(ytCleaned?.title && rawYoutubeTitle && /[\(\[]\s*official|\s\|\s/i.test(rawYoutubeTitle) && isStudioOrLabelSegment(title));

  if (titleLooksNoisy && ytCleaned?.title) {
    title = ytCleaned.title;
  } else if (oembed?.title && !title) {
    title = oembed.title;
  }
  if ((titleLooksNoisy || !artist || isStudioOrLabelSegment(artist)) && (ytCleaned?.artist || ytWatch?.artist)) {
    artist = formatArtistsPipe([ytCleaned?.artist || '', ytWatch?.artist || '']);
  } else if (oembed?.artist && !artist) {
    artist = oembed.artist;
  }

  const cleaned = cleanRawTrackTitleAndArtist(title, artist);
  title = cleaned.title || title;
  artist = cleaned.artist || artist;
  if (!artist && ytWatch?.artist) {
    artist = formatArtistsPipe(ytWatch.artist);
  }
  const initialPrimaryArtist = cleaned.primaryArtist || artist.split(' | ')[0].trim() || artist;

  const parseMmSsToSec = (str = '') => {
    const parts = String(str || '').trim().split(':').map(Number);
    if (parts.length === 2 && parts.every(Number.isFinite)) return parts[0] * 60 + parts[1];
    if (parts.length === 3 && parts.every(Number.isFinite)) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  };
  let targetDurationSec = ytWatch?.targetDurationSec || parseMmSsToSec(input.duration) || 0;
  const unresolvedGenericTopic =
    !artist &&
    !targetDurationSec &&
    Boolean(oembed?.rawAuthorName && isGenericChannelArtist(oembed.rawAuthorName));

  // Layer 1a-Spotify: Query Spotify FIRST when credentials exist (preserving status diagnostics)
  const seedSpotifyUrl = input.spotifyUrl || oembed?.spotifyUrl || ytWatch?.spotifyUrl || '';
  let spotifyStatus = preResolved?.spotifyStatus || (preResolved?.spotifyMatch ? 'ok' : '');
  let spotifyMatch = preResolved?.spotifyMatch || null;
  if (!spotifyMatch && !preResolved?.spotifyStatus && title && !unresolvedGenericTopic) {
    const spLookup = await timeCall('spotifyMs', () =>
      lookupSpotifyTrackWithStatus({
        title,
        artist,
        primaryArtist: initialPrimaryArtist,
        targetDurationSec,
        spotifyUrl: seedSpotifyUrl
      }).catch(() => ({ ok: false, status: 'http_error', match: null }))
    );
    spotifyStatus = spLookup?.status || 'not_found';
    spotifyMatch = spLookup?.match || null;
  } else if (!spotifyStatus) {
    spotifyStatus = spotifyMatch ? 'ok' : 'not_found';
  }

  if (spotifyMatch?.durationMs && !targetDurationSec) {
    targetDurationSec = Math.round(spotifyMatch.durationMs / 1000);
  }

  // Prefer Spotify clean title when YouTube title has label/artist clutter, all-caps, or pipe/colon splits
  const hasClutterInYtTitle = /[:|()\[\]]|\s-\s|^[A-Z0-9\s]+$/.test(rawYoutubeTitle);
  const queryTitle =
    spotifyMatch?.trackName && (hasClutterInYtTitle || title.length > spotifyMatch.trackName.length)
      ? spotifyMatch.trackName
      : spotifyMatch?.trackName || title;
  const queryArtist = spotifyMatch?.formattedArtist || artist;
  const primarySearchArtist =
    spotifyMatch?.primaryArtist || initialPrimaryArtist || queryArtist.split(' | ')[0].trim() || '';

  const seedYoutubeUrl =
    input.youtubeUrl ||
    oembed?.youtubeUrl ||
    (rawYtId ? `https://www.youtube.com/watch?v=${rawYtId}` : '');
  const variantKind = detectTrackVariantKind(`${queryTitle} ${rawYoutubeTitle}`);
  const preFilmCtx = extractFilmContextFromAlbumOrHint({
    album: spotifyMatch?.album || '',
    title: rawYoutubeTitle || queryTitle,
    filmHint: ytCleaned?.filmHint || cleaned.filmHint || '',
    ytFilmHint: ytWatch?.filmHint || '',
    explicitFilmHint: Boolean(ytCleaned?.explicitFilmHint || cleaned.explicitFilmHint)
  });
  const preFilmName = preFilmCtx.filmName;
  const preFilmLangHint = ytCleaned?.filmLanguageHint || cleaned.filmLanguageHint || '';

  // Layer 1b: Query iTunes + LRCLIB + Deezer (+ MusicBrainz + Wiki ONLY when deepReleaseDateCheck is enabled) in parallel
  const hasPreItunes = Boolean(preResolved && Object.prototype.hasOwnProperty.call(preResolved, 'itunes'));
  const hasPreRelease = Boolean(preResolved?.releaseDate);
  const [itunesSettled, lrclibSettled, deezerSettled, mbSettled, preFilmYearSettled] =
    queryTitle && !unresolvedGenericTopic
      ? await Promise.allSettled([
          hasPreItunes
            ? Promise.resolve(preResolved.itunes)
            : timeCall('itunesMs', () =>
                searchItunesSong(queryTitle, primarySearchArtist, {
                  targetDurationSec,
                  fastMode: !useDeepDateCheck
                }).catch(() => null)
              ),
          timeCall('lyricsMs', () =>
            fetchLrclibLyrics(queryTitle, primarySearchArtist, { targetDurationSec }).catch(() => null)
          ),
          fetchDeezerTrackMeta(queryTitle, primarySearchArtist, { targetDurationSec }).catch(() => null),
          useDeepDateCheck && !hasPreRelease
            ? timeCall('mbMs', () =>
                lookupMusicBrainzEarliestRelease(queryTitle, primarySearchArtist, { variantKind }).catch(() => '')
              )
            : Promise.resolve(''),
          useDeepDateCheck && !hasPreRelease && !variantKind && preFilmName
            ? timeCall('wikiMs', () =>
                lookupSoundtrackFilmReleaseYear(preFilmName, {
                  languageHint: preFilmLangHint,
                  artistContext: [queryArtist, spotifyMatch?.formattedArtist || ''],
                  explicitSoundtrack: preFilmCtx.explicitSoundtrack
                }).catch(() => '')
              )
            : Promise.resolve('')
        ])
      : [
          { status: 'fulfilled', value: null },
          { status: 'fulfilled', value: null },
          { status: 'fulfilled', value: null },
          { status: 'fulfilled', value: '' },
          { status: 'fulfilled', value: '' }
        ];

  const itunes = itunesSettled.status === 'fulfilled' ? itunesSettled.value : null;
  const lrclib = lrclibSettled.status === 'fulfilled' ? lrclibSettled.value : null;
  const deezer = deezerSettled.status === 'fulfilled' ? deezerSettled.value : null;
  const musicbrainzDate = mbSettled.status === 'fulfilled' ? mbSettled.value : '';
  const preFilmYear = preFilmYearSettled.status === 'fulfilled' ? preFilmYearSettled.value : '';

  // If film name only became visible inside iTunes album ("Jogwa (Original Motion Picture Soundtrack)"), check Wikipedia film year only in deep mode
  let filmYear = preFilmYear || '';
  if (useDeepDateCheck && !hasPreRelease && !filmYear && !variantKind && itunes?.collectionName) {
    const itFilmCtx = extractFilmContextFromAlbumOrHint({
      album: itunes.collectionName,
      title: itunes.trackName || ''
    });
    if (itFilmCtx.filmName && (itFilmCtx.explicitSoundtrack || itFilmCtx.filmName.toLowerCase() !== preFilmName.toLowerCase())) {
      filmYear = await timeCall('wikiMs', () =>
        lookupSoundtrackFilmReleaseYear(itFilmCtx.filmName, {
          languageHint: preFilmLangHint,
          artistContext: [queryArtist, itunes?.artistName || ''],
          explicitSoundtrack: itFilmCtx.explicitSoundtrack
        }).catch(() => '')
      );
    }
  }

  let finalTitle =
    spotifyMatch?.trackName ||
    (itunes?.trackName && queryTitle.length > 50 ? itunes.trackName : queryTitle);
  let finalArtist = formatArtistsPipe(
    spotifyMatch?.artistsRaw?.length
      ? spotifyMatch.artistsRaw
      : queryArtist || itunes?.artistName || deezer?.artistName || ''
  );

  const lrclibDuration = lrclib?.durationSec ? formatDurationMs(lrclib.durationSec * 1000) : '';
  let duration = String(
    spotifyMatch?.duration ||
      itunes?.duration ||
      deezer?.duration ||
      ytWatch?.duration ||
      lrclibDuration ||
      input.duration ||
      ''
  ).trim();
  let releaseDate =
    preResolved?.releaseDate ||
    resolveEarliestReleaseDate({
      spotify: spotifyMatch,
      itunes,
      deezer,
      musicbrainzDate,
      filmYear,
      ytTopicDate: ytWatch?.releaseDate || '',
      ytPublishDate: ytWatch?.ytPublishDate || '',
      variantKind
    });
  let era =
    eraFromReleaseDate(releaseDate) ||
    spotifyMatch?.era ||
    itunes?.era ||
    ytWatch?.era ||
    deezer?.era ||
    String(input.era || '').trim() ||
    '';

  const freeKey = String(process.env.GEMINI_API_KEY || '').trim();
  const paidKey = String(process.env.GEMINI_API_KEY_PAID || '').trim();
  const usePaid = requestedTier === 'paid' && Boolean(paidKey);
  const apiKey = usePaid ? paidKey : freeKey;
  const tierUsed = usePaid ? 'paid' : 'free';

  const layer1 = {
    title: finalTitle,
    artist: finalArtist,
    rawYoutubeTitle,
    youtubeChannel,
    album: spotifyMatch?.album || itunes?.collectionName || deezer?.album || '',
    itunesGenre: itunes?.primaryGenreName || '',
    duration,
    releaseDate,
    earliestReleaseDate: releaseDate,
    era,
    bpm: deezer?.bpm || 0,
    lyrics: lrclib?.plainLyrics || ytWatch?.lyricsExcerpt || '',
    lyricsInstrumental: Boolean(lrclib?.instrumental),
    openingDescription: ytWatch?.openingDescription || '',
    descriptionContext: ytWatch?.descriptionContext || '',
    previewUrl: spotifyMatch?.previewUrl || itunes?.previewUrl || deezer?.previewUrl || '',
    youtubeUrl: seedYoutubeUrl,
    spotifyUrl: spotifyMatch?.spotifyUrl || seedSpotifyUrl
  };

  // Run Layer 1c (platform link resolution) and Layer 2 (Gemini analysis) concurrently.
  // Only enable Google Search grounding when lyrics OR rich artist/release context is missing (eliminating 10-15s grounding lag when context already exists).
  const hasLyricsContext = Boolean(layer1.lyrics || layer1.lyricsInstrumental);
  const hasRichTrackContext = Boolean(spotifyMatch?.spotifyUrl || (layer1.artist && layer1.releaseDate));
  const shouldUseGrounding = tierUsed === 'paid' && !(hasLyricsContext && hasRichTrackContext);

  const allowed = mergeAllowedOptions(allowedOptions || input.allowedOptions || {});
  const [linksSettled, layer2Settled] = await Promise.allSettled([
    preResolved
      ? Promise.resolve({ youtubeUrl: seedYoutubeUrl, spotifyUrl: layer1.spotifyUrl || seedSpotifyUrl, usage: {} })
      : resolveMissingPlatformLinks({
          url: rawUrl,
          youtubeUrl: seedYoutubeUrl,
          spotifyUrl: seedSpotifyUrl,
          preMatchedSpotifyUrl: spotifyMatch?.spotifyUrl || '',
          title: finalTitle,
          artist: finalArtist,
          primaryArtist: primarySearchArtist,
          targetDurationSec,
          descriptionSpotifyUrl: ytWatch?.spotifyUrl || '',
          tierUsed,
          apiKey
        }),
    timeCall('geminiMs', () =>
      runLayer2GeminiAnalysis({
        layer1,
        allowed,
        apiKey,
        useGrounding: shouldUseGrounding,
        tierUsed
      })
    )
  ]);
  const links = linksSettled.status === 'fulfilled' ? linksSettled.value : { youtubeUrl: seedYoutubeUrl, spotifyUrl: seedSpotifyUrl, usage: {} };
  const layer2 = layer2Settled.status === 'fulfilled' ? layer2Settled.value : { usedGemini: false, raw: null, inputTokens: 0, outputTokens: 0, groundingCalls: 0 };

  layer1.youtubeUrl = links.youtubeUrl || seedYoutubeUrl || '';
  layer1.spotifyUrl = links.spotifyUrl || seedSpotifyUrl || '';

  // If Spotify missed initially AND Gemini extracted cleaner title/artists from YouTube/credits, re-verify on Spotify
  if (!spotifyMatch && layer2.usedGemini && layer2.raw) {
    const gemTitle = String(layer2.raw.cleanTitle || '').trim();
    const gemArtists = formatArtistsPipe(layer2.raw.cleanArtists || []);
    if (gemTitle && !isStudioOrLabelSegment(gemTitle)) {
      const retrySpotify = await lookupSpotifyTrackDirect({
        title: gemTitle,
        artist: gemArtists || finalArtist,
        primaryArtist: (gemArtists || finalArtist).split(' | ')[0] || '',
        targetDurationSec
      }).catch(() => null);
      if (retrySpotify) {
        spotifyMatch = retrySpotify;
        finalTitle = retrySpotify.trackName || gemTitle;
        finalArtist = retrySpotify.formattedArtist || gemArtists || finalArtist;
        layer1.title = finalTitle;
        layer1.artist = finalArtist;
        layer1.spotifyUrl = retrySpotify.spotifyUrl || layer1.spotifyUrl;
        layer1.album = retrySpotify.album || layer1.album;
        layer1.duration = retrySpotify.duration || layer1.duration;
        const recomputedEarliest = resolveEarliestReleaseDate({
          spotify: retrySpotify,
          itunes,
          deezer,
          musicbrainzDate,
          filmYear,
          ytTopicDate: ytWatch?.releaseDate || '',
          ytPublishDate: ytWatch?.ytPublishDate || '',
          variantKind
        });
        layer1.releaseDate = recomputedEarliest || retrySpotify.releaseDate || layer1.releaseDate;
        layer1.earliestReleaseDate = layer1.releaseDate;
        layer1.era = eraFromReleaseDate(layer1.releaseDate) || retrySpotify.era || layer1.era;
        layer1.previewUrl = retrySpotify.previewUrl || layer1.previewUrl;
      } else if (isStudioOrLabelSegment(layer1.title) || /\s+[-–—]\s+|\|/.test(layer1.title)) {
        layer1.title = gemTitle;
        if (gemArtists) layer1.artist = gemArtists;
      }
    }
  }

  const totalInputTokens = (layer2.inputTokens || 0) + (links.usage?.inputTokens || 0);
  const totalOutputTokens = (layer2.outputTokens || 0) + (links.usage?.outputTokens || 0);
  const totalGroundingCalls = (layer2.groundingCalls || 0) + (links.usage?.groundingCalls || 0);
  const estimatedCostInr = estimateGeminiCostInr({
    tierUsed,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    groundingCalls: totalGroundingCalls
  });

  // Layer 3: Strict Curator Console dropdown mapping
  const track = mapEnrichmentToCuratorValues({
    layer1,
    geminiRaw: layer2.raw,
    allowed
  });
  if (layer1.lyricsInstrumental && track.vocalType !== 'Instrumental') {
    track.vocalType = 'Instrumental';
    track.vocals = '';
    if (allowed.language.includes('Instrumental')) track.language = ['Instrumental'];
  }

  const hasAudioPreview = Boolean(layer2.hasAudioPreview);
  const hasLyrics = Boolean(layer1.lyrics || layer1.lyricsInstrumental);
  const hasBpm = Number(layer1.bpm || 0) > 0;
  const hasSpotifyMatch = Boolean(spotifyMatch?.spotifyUrl);
  const confidence =
    layer2.usedGemini && ((hasAudioPreview && (hasLyrics || hasBpm)) || (hasSpotifyMatch && (hasLyrics || hasBpm || hasAudioPreview)))
      ? 'verified'
      : 'spot_check';

  // Run Layer 1 (Spotify + MusicBrainz) & Layer 2 (iTunes) release year verification without redundant Spotify/iTunes calls.
  const preYearResolved = {};
  const spYr = extractYearInt(spotifyMatch?.releaseDate);
  if (spYr) preYearResolved.spotifyYear = spYr;
  if (spotifyMatch?.albumType) preYearResolved.spotifyAlbumType = spotifyMatch.albumType;
  if (spotifyMatch?.isrc) preYearResolved.isrc = spotifyMatch.isrc;
  if (spotifyMatch?.album) preYearResolved.albumName = spotifyMatch.album;
  const itYr = extractYearInt(itunes?.releaseDate);
  if (itYr) preYearResolved.itunesYear = itYr;
  const mbYr = extractYearInt(musicbrainzDate);
  if (mbYr) preYearResolved.musicbrainzYear = mbYr;
  const ytYr = extractYearInt(ytWatch?.ytPublishDate);
  if (ytYr) preYearResolved.youtubeYear = ytYr;

  const yearVerification = await verifyTrackReleaseYear(
    {
      title: finalTitle,
      artist: finalArtist,
      url: seedYoutubeUrl || seedSpotifyUrl || '',
      spotifyUrl: spotifyMatch?.spotifyUrl || seedSpotifyUrl || '',
      youtubeUrl: seedYoutubeUrl || '',
      contentType: 'music'
    },
    {
      useGemini: false,
      mbTimeoutMs: 2500,
      itunesTimeoutMs: 2500,
      preResolved: preYearResolved
    }
  ).catch(() => ({
    release_year: extractYearInt(layer1.earliestReleaseDate || layer1.releaseDate),
    release_year_source: spotifyMatch ? 'spotify' : itunes ? 'itunes' : null,
    year_status: extractYearInt(layer1.earliestReleaseDate || layer1.releaseDate) ? 'needs_review' : 'missing',
    spotify_year: spYr,
    spotify_album_type: spotifyMatch?.albumType || null,
    musicbrainz_year: mbYr,
    itunes_year: itYr
  }));

  track.releaseYear = yearVerification.release_year;
  track.releaseYearSource = yearVerification.release_year_source;
  track.yearStatus = yearVerification.year_status;
  track.spotifyYear = yearVerification.spotify_year;
  track.spotifyAlbumType = yearVerification.spotify_album_type;
  track.musicbrainzYear = yearVerification.musicbrainz_year;
  track.itunesYear = yearVerification.itunes_year;
  if (yearVerification.release_year) {
    track.era = eraFromReleaseDate(String(yearVerification.release_year)) || track.era;
  }

  timings.totalMs = Date.now() - enrichStartedAt;

  const result = {
    ok: true,
    tierRequested: requestedTier,
    tierUsed,
    groundingUsed: shouldUseGrounding,
    spotifyStatus,
    deepReleaseDateCheck: useDeepDateCheck,
    timings,
    enrichedBy: layer2.usedGemini ? 'gemini_3_layer' : 'layer1_metadata_only',
    modelUsed: layer2.usedGemini ? layer2.modelUsed : null,
    inputTokens: totalInputTokens,
    outputTokens: totalOutputTokens,
    estimatedCostInr,
    confidence,
    signals: {
      hasAudioPreview,
      hasLyrics,
      lyricsInstrumental: layer1.lyricsInstrumental,
      hasBpm,
      bpm: layer1.bpm || null,
      hasSpotifyMatch
    },
    hasAudioPreview,
    fallbackReason: layer2.usedGemini ? null : layer2.fallbackReason || 'no_api_key',
    fallbackError: layer2.usedGemini ? null : layer2.fallbackError || null,
    releaseDate: layer1.releaseDate || '',
    earliestReleaseDate: layer1.earliestReleaseDate || layer1.releaseDate || '',
    releaseYear: yearVerification.release_year,
    releaseYearSource: yearVerification.release_year_source,
    yearStatus: yearVerification.year_status,
    spotifyYear: yearVerification.spotify_year,
    spotifyAlbumType: yearVerification.spotify_album_type,
    musicbrainzYear: yearVerification.musicbrainz_year,
    itunesYear: yearVerification.itunes_year,
    moodVerdict: track.moodVerdict,
    moodWarningReason: track.moodWarningReason,
    cautionWarning: track.cautionWarning,
    sadWarning: track.sadWarning,
    sadReason: track.sadReason,
    previewUrl: track.previewUrl,
    track,
    allowedOptions: allowed
  };

  setCached(enrichmentResultCache, cacheKey, result);
  return { ...result, cached: false };
}
