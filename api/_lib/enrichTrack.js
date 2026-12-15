/**
 * Server-side 3-layer track metadata enrichment helper for WedHub Music.
 * Strictly reads process.env.GEMINI_API_KEY on the server and maps all
 * outputs to exact Curator Console dropdown options.
 */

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
const enrichmentResultCache = new Map();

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

async function waitForItunesSlot() {
  const run = async () => {
    const now = Date.now();
    while (itunesRequestTimestamps.length && now - itunesRequestTimestamps[0] >= ITUNES_WINDOW_MS) {
      itunesRequestTimestamps.shift();
    }
    if (itunesRequestTimestamps.length >= ITUNES_MAX_RPM) {
      const waitMs = Math.max(250, ITUNES_WINDOW_MS - (now - itunesRequestTimestamps[0]) + 150);
      await sleep(waitMs);
      const after = Date.now();
      while (itunesRequestTimestamps.length && after - itunesRequestTimestamps[0] >= ITUNES_WINDOW_MS) {
        itunesRequestTimestamps.shift();
      }
    } else if (itunesRequestTimestamps.length > 0) {
      const sinceLast = now - itunesRequestTimestamps[itunesRequestTimestamps.length - 1];
      if (sinceLast < ITUNES_MIN_GAP_MS) {
        await sleep(ITUNES_MIN_GAP_MS - sinceLast);
      }
    }
    itunesRequestTimestamps.push(Date.now());
  };

  itunesQueue = itunesQueue.then(run, run);
  return itunesQueue;
}

export function clearEnrichmentCachesForTesting() {
  itunesSearchCache.clear();
  enrichmentResultCache.clear();
  itunesRequestTimestamps.length = 0;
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

export function cleanRawTrackTitleAndArtist(rawTitle = '', rawArtist = '') {
  let title = String(rawTitle || '').trim();
  let artist = String(rawArtist || '').replace(/\s*-\s*Topic$/i, '').trim();

  // Handle quoted YouTube titles like `"Kesariya" Full Song`
  title = title.replace(/^["']([^"']+)["']\s*/g, '$1 ');

  // Strip noise before splitting pipes/dashes
  const stripParentheticalNoise = (s) =>
    s
      .replace(/\((?:official|full|lyrical|lyric|video|audio|music\s*video|hd|4k|uhd|visualizer|unplugged\s*video)[^)]*\)/gi, '')
      .replace(/\[(?:official|full|lyrical|lyric|video|audio|music\s*video|hd|4k|uhd|visualizer)[^\]]*\]/gi, '')
      .replace(/\s*\|\s*(?:t-series|zee\s*music(?:\s*company)?|sony\s*music(?:\s*india)?|yrf|tips\s*official|saregama|speed\s*records|shemaroo|vevo|official\s*video|full\s*song|lyrical|video\s*song|4k|hd).*$/gi, '')
      .replace(/\b(?:official\s+music\s+video|official\s+lyric\s+video|official\s+lyrical\s+video|official\s+video|official\s+audio|full\s+video\s+song|full\s+song\s+with\s+lyrics|full\s+song|video\s+song|lyrical\s+video|4k\s+video|hd\s+video)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

  title = stripParentheticalNoise(title);

  // Split leading "Artist - Song Title" if pipe/dash separation makes sense
  if (title.includes(' | ')) {
    const firstSeg = title.split(' | ')[0].trim();
    if (firstSeg.length >= 2) title = firstSeg;
  }

  if (title.includes(' - ')) {
    const [left, right] = title.split(/\s+-\s+/, 2).map((p) => p.trim());
    if (left && right) {
      if (!artist || /^(?:various\s+artists|t-series|sony\s+music|zee\s+music|yrf|tips|saregama|vevo)/i.test(artist)) {
        artist = left;
        title = right;
      } else if (artist.toLowerCase() === left.toLowerCase()) {
        title = right;
      } else if (title.toLowerCase().startsWith(artist.toLowerCase())) {
        title = right;
      }
    }
  }

  // Strip trailing movie / album credit after pipe or em-dash
  title = title.replace(/\s*[|–—]\s*$/, '').replace(/\s+/g, ' ').trim();
  artist = artist
    .replace(/\b(?:official|vevo|music\s*india|t-series|records)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  return { title, artist };
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, data: json, rawText: text };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: err?.message || 'Network error' };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOembedTitleArtist(rawUrl = '') {
  const ytId = extractYouTubeId(rawUrl);
  if (ytId) {
    const canonical = `https://www.youtube.com/watch?v=${ytId}`;
    const ytRes = await fetchJsonWithTimeout(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`
    );
    if (ytRes.ok && ytRes.data?.title) {
      return {
        source: 'YouTube',
        youtubeUrl: canonical,
        ...cleanRawTrackTitleAndArtist(ytRes.data.title, ytRes.data.author_name || '')
      };
    }
  }

  if (/open\.spotify\.com/i.test(rawUrl)) {
    const spRes = await fetchJsonWithTimeout(
      `https://open.spotify.com/oembed?url=${encodeURIComponent(rawUrl)}`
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
    `https://noembed.com/embed?url=${encodeURIComponent(rawUrl)}`
  );
  if (noRes.ok && noRes.data?.title && !noRes.data.error) {
    return {
      source: ytId ? 'YouTube' : /spotify\.com/i.test(rawUrl) ? 'Spotify' : '',
      ...cleanRawTrackTitleAndArtist(noRes.data.title, noRes.data.author_name || '')
    };
  }
  return null;
}

function scoreItunesCandidate(hit, targetTitle, targetArtist) {
  if (!hit || !hit.trackName) return -1;
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const hitTitle = norm(hit.trackName);
  const hitArtist = norm(hit.artistName);
  const tTitle = norm(targetTitle);
  const tArtist = norm(targetArtist);

  let score = 0;
  if (tTitle && hitTitle === tTitle) score += 60;
  else if (tTitle && (hitTitle.includes(tTitle) || tTitle.includes(hitTitle))) score += 35;
  else if (tTitle) {
    const tWords = tTitle.split(' ').filter((w) => w.length >= 2);
    const matches = tWords.filter((w) => hitTitle.includes(w)).length;
    score += tWords.length ? Math.round((matches / tWords.length) * 30) : 0;
  }

  if (tArtist) {
    if (hitArtist === tArtist) score += 35;
    else if (hitArtist.includes(tArtist) || tArtist.includes(hitArtist)) score += 22;
    else {
      const aWords = tArtist.split(' ').filter((w) => w.length >= 2);
      const matches = aWords.filter((w) => hitArtist.includes(w)).length;
      score += aWords.length ? Math.round((matches / aWords.length) * 18) : 0;
    }
  }

  if (/\b(?:karaoke|tribute|ringtone|8-bit|cover\s+version)\b/i.test(hit.trackName) && !/karaoke|cover|lofi/i.test(targetTitle)) {
    score -= 40;
  }
  if (hit.previewUrl) score += 4;
  return score;
}

export async function searchItunesSong(title, artist = '') {
  const cleaned = cleanRawTrackTitleAndArtist(title, artist);
  const cleanTitle = cleaned.title;
  const cleanArtist = cleaned.artist;
  if (!cleanTitle) return null;

  const term = cleanArtist ? `${cleanTitle} ${cleanArtist}` : cleanTitle;
  const cacheKey = term.toLowerCase();
  const cached = getCached(itunesSearchCache, cacheKey);
  if (cached !== null) return cached;

  const queryTerm = async (q) => {
    await waitForItunesSlot();
    const res = await fetchJsonWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=5`,
      { headers: { Accept: 'application/json' } },
      5500
    );
    return res.ok && Array.isArray(res.data?.results) ? res.data.results : [];
  };

  let results = await queryTerm(term);
  if (!results.length && cleanArtist) {
    results = await queryTerm(cleanTitle);
  }

  let bestHit = null;
  let bestScore = -1;
  for (const hit of results) {
    const s = scoreItunesCandidate(hit, cleanTitle, cleanArtist);
    if (s > bestScore) {
      bestScore = s;
      bestHit = hit;
    }
  }

  const mapped = bestHit && bestScore >= 12
    ? {
        trackName: bestHit.trackName || '',
        artistName: bestHit.artistName || '',
        collectionName: bestHit.collectionName || '',
        primaryGenreName: bestHit.primaryGenreName || '',
        duration: formatDurationMs(bestHit.trackTimeMillis),
        releaseDate: bestHit.releaseDate || '',
        era: eraFromReleaseDate(bestHit.releaseDate || ''),
        previewUrl: bestHit.previewUrl || '',
        trackViewUrl: bestHit.trackViewUrl || ''
      }
    : null;

  setCached(itunesSearchCache, cacheKey, mapped);
  return mapped;
}

async function resolveMissingPlatformLinks({ url = '', youtubeUrl = '', spotifyUrl = '', title = '', artist = '', itunesUrl = '' }) {
  let nextYt = youtubeUrl || (extractYouTubeId(url) ? `https://www.youtube.com/watch?v=${extractYouTubeId(url)}` : '');
  let nextSp = spotifyUrl || (/open\.spotify\.com\/track\//i.test(url) ? url : '');

  if (nextYt && nextSp) {
    return { youtubeUrl: nextYt, spotifyUrl: nextSp };
  }

  const cleanSeed = itunesUrl
    ? itunesUrl.replace(/&uo=\d+/i, '')
    : nextSp || nextYt || url;
  if (cleanSeed) {
    const songlink = await fetchJsonWithTimeout(
      `https://api.song.link/v1-alpha.1/links?url=${encodeURIComponent(cleanSeed)}&userCountry=US`,
      { headers: { Accept: 'application/json' } },
      2800
    );
    const byPlatform = songlink.data?.linksByPlatform;
    if (byPlatform && typeof byPlatform === 'object') {
      if (!nextYt && byPlatform.youtube?.url) {
        nextYt = byPlatform.youtube.url;
      } else if (!nextYt && byPlatform.youtubeMusic?.url) {
        nextYt = byPlatform.youtubeMusic.url;
      }
      if (!nextSp && byPlatform.spotify?.url) {
        nextSp = byPlatform.spotify.url;
      }
    }
  }

  if (!nextYt && title && process.env.YOUTUBE_API_KEY) {
    const ytQ = artist ? `${title} ${artist} official audio` : title;
    const ytSearch = await fetchJsonWithTimeout(
      `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=1&q=${encodeURIComponent(ytQ)}&key=${encodeURIComponent(process.env.YOUTUBE_API_KEY)}`,
      {},
      4500
    );
    const vid = ytSearch.data?.items?.[0]?.id?.videoId;
    if (vid) nextYt = `https://www.youtube.com/watch?v=${vid}`;
  }

  return { youtubeUrl: nextYt, spotifyUrl: nextSp };
}

function isAllowedPreviewAudioUrl(rawUrl = '') {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return (
      host.endsWith('.mzstatic.com') ||
      host === 'itunes.apple.com' ||
      host.endsWith('.itunes.apple.com')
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

function buildGeminiStructuredSchema(allowed) {
  return {
    type: 'OBJECT',
    properties: {
      sadWarning: { type: 'BOOLEAN' },
      sadReason: { type: 'STRING' },
      vocalType: { type: 'STRING', enum: allowed.vocalTypes },
      vocals: { type: 'STRING' },
      language: { type: 'ARRAY', items: { type: 'STRING' } },
      pace: { type: 'STRING', enum: allowed.paces },
      instruments: { type: 'ARRAY', items: { type: 'STRING' } },
      genres: { type: 'ARRAY', items: { type: 'STRING' } },
      feels: { type: 'ARRAY', items: { type: 'STRING' } },
      events: { type: 'ARRAY', items: { type: 'STRING' } },
      catalogStyle: { type: 'STRING', enum: allowed.catalogStyles },
      hiddenKeywords: { type: 'ARRAY', items: { type: 'STRING' } }
    },
    required: [
      'sadWarning',
      'sadReason',
      'vocalType',
      'vocals',
      'language',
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

async function callGeminiWithFallback({ apiKey, prompt, audioPart, allowed }) {
  if (!apiKey) return { ok: false, reason: 'missing_api_key', modelUsed: null, data: null };

  const parts = [];
  if (audioPart) parts.push(audioPart);
  parts.push({ text: prompt });

  const body = JSON.stringify({
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: buildGeminiStructuredSchema(allowed)
    }
  });

  const invokeModel = async (modelName) => {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const res = await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body
      },
      24_000
    );
    if (!res.ok) {
      return { ok: false, status: res.status, error: res.data?.error?.message || `HTTP ${res.status}` };
    }
    const rawText = res.data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    try {
      const parsed = JSON.parse(rawText);
      return { ok: true, status: res.status, modelUsed: modelName, data: parsed };
    } catch {
      return { ok: false, status: res.status, error: 'Invalid JSON from Gemini' };
    }
  };

  const modelOrder = [GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL];
  let lastErr = null;
  for (let i = 0; i < modelOrder.length; i++) {
    const modelName = modelOrder[i];
    let res = await invokeModel(modelName);
    if (!res.ok && (res.status === 429 || res.status === 503 || res.status === 0) && modelName === GEMINI_FALLBACK_MODEL) {
      await sleep(1200);
      res = await invokeModel(modelName);
    }
    if (res.ok) return res;
    lastErr = { ...res, modelUsed: modelName };
    if (res.status !== 0 && res.status !== 429 && res.status !== 404 && res.status !== 503 && res.status !== 500) {
      return { ok: false, reason: 'gemini_error', modelUsed: modelName, error: res.error };
    }
  }

  return {
    ok: false,
    reason: lastErr?.status === 429 ? 'rate_limited' : 'gemini_error',
    modelUsed: lastErr?.modelUsed || GEMINI_PRIMARY_MODEL,
    error: lastErr?.error || 'Gemini request failed'
  };
}

/**
 * Layer 2: Audio + Track Metadata analysis via Gemini structured JSON output.
 */
async function runLayer2GeminiAnalysis({ layer1, allowed, apiKey }) {
  if (!apiKey) {
    return { usedGemini: false, modelUsed: null, fallbackReason: 'no_api_key', raw: null };
  }

  const audioPart = layer1.previewUrl ? await fetchAudioInlinePart(layer1.previewUrl) : null;
  const prompt = [
    'You are a wedding film music supervisor tagging tracks for Indian & Western wedding editors.',
    audioPart
      ? 'Listen closely to the attached 30-second audio preview AND review the track details below.'
      : 'Audio preview could not be fetched; classify conservatively from the track details below.',
    '',
    `Track Title: ${layer1.title || 'Unknown'}`,
    `Artist: ${layer1.artist || 'Unknown'}`,
    `Album / Film: ${layer1.album || 'Unknown'}`,
    `iTunes Genre Hint: ${layer1.itunesGenre || 'Unknown'}`,
    `Release Era: ${layer1.era || 'Unknown'}`,
    '',
    'Strictly return JSON using ONLY these allowed options:',
    `- vocalType (Lyrics / Instrumental): ${JSON.stringify(allowed.vocalTypes)}`,
    `- vocals (if With Lyrics; return "" if Instrumental): ${JSON.stringify(allowed.vocalGenders)}`,
    `- language (return ["Instrumental"] if vocalType is "Instrumental"): ${JSON.stringify(allowed.language)}`,
    `- pace (Pace / Tempo): ${JSON.stringify(allowed.paces)}`,
    `- instruments (choose 0-4 audible lead instruments): ${JSON.stringify(allowed.instruments)}`,
    `- genres (choose 1-3): ${JSON.stringify(allowed.genres)}`,
    `- feels (Feel / Mood, choose 1-3): ${JSON.stringify(allowed.feels)}`,
    `- events (Suggested Event, choose 1-4): ${JSON.stringify(allowed.events)}`,
    `- catalogStyle (Type of Wedding: "south_asian" = Indian, "western" = Western, "both" = works cleanly for both): ${JSON.stringify(allowed.catalogStyles)}`,
    '- sadWarning: true ONLY if lyrics or theme clearly express heartbreak, breakup, betrayal, separation, or mourning unsuitable for happy wedding vows/romance; otherwise false.',
    '- sadReason: short 1-sentence reason when sadWarning is true, else "".',
    '- hiddenKeywords: 4-8 lowercase wedding filmmaker search terms (e.g. "teaser", "bridal entry", "first dance", "haldi", "varmala", "sunset reel", etc. — exclude track title/artist words).'
  ].join('\n');

  const gem = await callGeminiWithFallback({ apiKey, prompt, audioPart, allowed });
  if (!gem.ok) {
    return {
      usedGemini: false,
      modelUsed: gem.modelUsed,
      fallbackReason: gem.reason,
      fallbackError: gem.error || '',
      raw: null
    };
  }

  return {
    usedGemini: true,
    modelUsed: gem.modelUsed,
    hasAudioPreview: Boolean(audioPart),
    raw: gem.data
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

  const feels = mapMultiToAllowed(geminiRaw?.feels, allowed.feels, FEEL_ALIASES, 3);
  const events = mapMultiToAllowed(geminiRaw?.events, allowed.events, EVENT_ALIASES, 4);

  const catalogStyle = geminiRaw?.catalogStyle
    ? normalizeCatalogStyle(geminiRaw.catalogStyle)
    : /bollywood|hindi|punjabi|indian|sufi|tollywood|kollywood/i.test(`${rawGenreHint} ${language.join(' ')}`)
    ? 'south_asian'
    : 'both';

  const titleArtistTokens = new Set(
    `${safeTitle} ${safeArtist}`
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2)
  );
  const hiddenKeywords = [];
  const seenKw = new Set();
  for (const rawKw of Array.isArray(geminiRaw?.hiddenKeywords) ? geminiRaw.hiddenKeywords : []) {
    const clean = String(rawKw || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 2 || clean.length > 36 || seenKw.has(clean)) continue;
    const words = clean.split(' ').filter((w) => w.length >= 2);
    if (!words.length || !words.some((w) => !titleArtistTokens.has(w))) continue;
    seenKw.add(clean);
    hiddenKeywords.push(clean);
    if (hiddenKeywords.length >= 10) break;
  }

  const era = findBestOptionMatch(layer1.era, allowed.eras);

  return {
    title: safeTitle,
    artist: safeArtist,
    duration: layer1.duration || '',
    lengthBucket: computeLengthBucketFromDuration(layer1.duration || ''),
    era,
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
    sadWarning: Boolean(geminiRaw?.sadWarning),
    sadReason: geminiRaw?.sadWarning ? String(geminiRaw?.sadReason || 'Sad or breakup lyrics detected.').trim() : ''
  };
}

/**
 * Main 3-layer metadata enrichment entrypoint.
 */
export async function enrichTrackMetadata(input = {}, { allowedOptions = null, bypassCache = false } = {}) {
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
    artist: artist.toLowerCase()
  });

  if (!bypassCache) {
    const cached = getCached(enrichmentResultCache, cacheKey);
    if (cached) return { ...cached, cached: true };
  }

  // Layer 1a: Resolve oEmbed title/artist when only URL is given
  let oembed = null;
  if (rawUrl && (!title || !artist)) {
    oembed = await fetchOembedTitleArtist(rawUrl);
    if (oembed) {
      if (!title && oembed.title) title = oembed.title;
      if (!artist && oembed.artist) artist = oembed.artist;
    }
  }

  const cleaned = cleanRawTrackTitleAndArtist(title, artist);
  title = cleaned.title || title;
  artist = cleaned.artist || artist;

  // Layer 1b: Query throttled & cached iTunes Search API (top 5 scored)
  const itunes = title ? await searchItunesSong(title, artist) : null;

  const finalTitle = itunes?.trackName && title.length > 50 ? itunes.trackName : title;
  const finalArtist =
    itunes?.artistName && (!artist || /^(?:various artists|music|t-series|zee music|sony music)/i.test(artist))
      ? itunes.artistName
      : artist || itunes?.artistName || '';

  // Layer 1c: Resolve missing YouTube & Spotify links
  const links = await resolveMissingPlatformLinks({
    url: rawUrl,
    youtubeUrl: input.youtubeUrl || oembed?.youtubeUrl || '',
    spotifyUrl: input.spotifyUrl || oembed?.spotifyUrl || '',
    title: finalTitle,
    artist: finalArtist,
    itunesUrl: itunes?.trackViewUrl || ''
  });

  const duration = String(itunes?.duration || input.duration || '').trim();
  const era = itunes?.era || '';

  const layer1 = {
    title: finalTitle,
    artist: finalArtist,
    album: itunes?.collectionName || '',
    itunesGenre: itunes?.primaryGenreName || '',
    duration,
    releaseDate: itunes?.releaseDate || '',
    era,
    previewUrl: itunes?.previewUrl || '',
    youtubeUrl: links.youtubeUrl || '',
    spotifyUrl: links.spotifyUrl || ''
  };

  // Layer 2: Gemini Audio + Metadata analysis (with 429 fallback + no-key Layer 1 fallback)
  const allowed = mergeAllowedOptions(allowedOptions || input.allowedOptions || {});
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const layer2 = await runLayer2GeminiAnalysis({ layer1, allowed, apiKey });

  // Layer 3: Strict Curator Console dropdown mapping
  const track = mapEnrichmentToCuratorValues({
    layer1,
    geminiRaw: layer2.raw,
    allowed
  });

  const result = {
    ok: true,
    enrichedBy: layer2.usedGemini ? 'gemini_3_layer' : 'layer1_metadata_only',
    modelUsed: layer2.usedGemini ? layer2.modelUsed : null,
    hasAudioPreview: Boolean(layer2.hasAudioPreview),
    fallbackReason: layer2.usedGemini ? null : layer2.fallbackReason || 'no_api_key',
    fallbackError: layer2.usedGemini ? null : layer2.fallbackError || null,
    sadWarning: track.sadWarning,
    sadReason: track.sadReason,
    previewUrl: track.previewUrl,
    track,
    allowedOptions: allowed
  };

  setCached(enrichmentResultCache, cacheKey, result);
  return { ...result, cached: false };
}
