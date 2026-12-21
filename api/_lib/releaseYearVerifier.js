/**
 * 3-layer Release Year verification funnel for WedHub music tracks (never run on SFX).
 *
 * Layer 1 (always):
 *   - Spotify GET /v1/tracks/{id} (per track, never deprecated batch endpoint) -> spotify_year, spotify_album_type, ISRC
 *   - MusicBrainz ISRC lookup (fallback to recording + artist search), User-Agent header, throttled <= 1 req/sec
 *   - If spotify_year === musicbrainz_year and spotify_album_type !== 'compilation' -> 'verified' ('spotify'), skip Layers 2 & 3
 *   - If YouTube-only (no Spotify ID) -> YouTube Data API v3 snippet.publishedAt as draft ('youtube', 'needs_review'), continue to Layer 2
 *
 * Layer 2 (only if still unverified/missing):
 *   - iTunes Search API (entity=song, limit=5, throttled <= ~20 req/min)
 *   - If itunes_year matches musicbrainz_year OR (spotify_year and not compilation mismatch) -> 'verified' ('itunes'), skip Layer 3
 *   - Otherwise keep earliest valid year across sources as draft ('needs_review')
 *
 * Layer 3 (optional, ONLY when useGemini === true and GEMINI_API_KEY is present, and still needs_review/missing):
 *   - gemini-3.5-flash-lite with google_search grounding tool
 *   - Stores gemini_suggested_year, gemini_source_url, gemini_reason; NEVER auto-marks 'verified'
 */

export const RELEASE_YEAR_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_MB_USER_AGENT = 'WedHubMusic/1.0 (contact@wedhubhq.com)';

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

export function extractYearInt(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const m = String(raw).trim().match(/\b((?:19|20)\d{2})\b/);
  if (!m) return null;
  const y = Number(m[1]);
  const maxYear = new Date().getFullYear() + 1;
  if (!Number.isInteger(y) || y < 1900 || y > maxYear) return null;
  return y;
}

export function extractSpotifyTrackId(url = '') {
  const m = String(url || '').match(/open\.spotify\.com\/track\/([A-Za-z0-9]{15,30})/i);
  return m ? m[1] : '';
}

export function extractYouTubeVideoId(url = '') {
  const m = String(url || '').match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{6,15})/i);
  return m ? m[1] : '';
}

function normCompare(str = '') {
  return String(str || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function primaryArtistName(artist = '') {
  return String(artist || '')
    .split(/\s*\|\s*|,\s*|\s+&\s+|\s+feat\.?\s+|\s+ft\.?\s+/i)[0]
    .trim();
}

function scoreCandidateMatch(candTitle = '', candArtist = '', targetTitle = '', targetArtist = '') {
  const ct = normCompare(candTitle);
  const ca = normCompare(candArtist);
  const tt = normCompare(targetTitle);
  const ta = normCompare(primaryArtistName(targetArtist));
  if (!ct || !tt) return -1;

  let score = 0;
  if (ct === tt) score += 100;
  else if (ct.includes(tt) || tt.includes(ct)) score += 60;
  else {
    const ttTokens = tt.split(' ').filter((w) => w.length >= 2);
    const hits = ttTokens.filter((w) => ct.includes(w)).length;
    if (!hits) return -1;
    score += Math.round((hits / Math.max(1, ttTokens.length)) * 45);
  }

  if (ta && ca) {
    if (ca === ta || ca.includes(ta) || ta.includes(ca)) score += 50;
    else {
      const aTokens = ta.split(' ').filter((w) => w.length >= 3);
      const aHits = aTokens.filter((w) => ca.includes(w)).length;
      if (aHits > 0) score += Math.round((aHits / Math.max(1, aTokens.length)) * 30);
    }
  }
  return score;
}

async function fetchJson(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const retryAfterSec = Number(res.headers?.get?.('retry-after') || 0) || 0;
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, retryAfterSec, data, text };
  } catch (err) {
    return { ok: false, status: 0, retryAfterSec: 0, data: null, text: '', error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

function pickEarliestYearWithSource(entries = []) {
  const valid = entries.filter((e) => Number.isInteger(e?.year) && e.year >= 1900);
  if (!valid.length) return { year: null, source: null };
  valid.sort((a, b) => a.year - b.year);
  return { year: valid[0].year, source: valid[0].source };
}

function extractEarliestYearFromMbRecordings(recordings = [], targetTitle = '', targetArtist = '', { skipTitleCheck = false } = {}) {
  const years = [];
  for (const rec of recordings || []) {
    if (!skipTitleCheck && targetTitle) {
      const recArtists = Array.isArray(rec?.['artist-credit'])
        ? rec['artist-credit'].map((ac) => ac?.name || ac?.artist?.name || '').join(' ')
        : '';
      if (scoreCandidateMatch(rec?.title || '', recArtists, targetTitle, targetArtist) < 40) {
        continue;
      }
    }
    const first = extractYearInt(rec?.['first-release-date']);
    if (first) years.push(first);
    if (Array.isArray(rec?.releases)) {
      for (const rel of rec.releases) {
        const relYr = extractYearInt(rel?.date);
        if (relYr) years.push(relYr);
      }
    }
  }
  if (!years.length) return null;
  return Math.min(...years);
}

/**
 * Fetch a single Spotify track via GET /v1/tracks/{id} (never batch /v1/tracks).
 */
export async function fetchSpotifyTrackById(
  trackId,
  { getToken, throttleFn = null, timeoutMs = 6000 } = {}
) {
  if (!trackId || typeof getToken !== 'function') {
    return { ok: false, status: 'skipped', spotifyYear: null, spotifyAlbumType: null, isrc: '' };
  }
  const token = await getToken();
  if (!token) {
    return { ok: false, status: 'auth_error', spotifyYear: null, spotifyAlbumType: null, isrc: '' };
  }
  if (typeof throttleFn === 'function') await throttleFn();

  let res = await fetchJson(
    `https://api.spotify.com/v1/tracks/${encodeURIComponent(trackId)}`,
    { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
    timeoutMs
  );
  if (res.status === 429) {
    const waitMs = Math.min(Math.max(1000, (res.retryAfterSec || 2) * 1000), 15000);
    await sleep(waitMs);
    if (typeof throttleFn === 'function') await throttleFn();
    res = await fetchJson(
      `https://api.spotify.com/v1/tracks/${encodeURIComponent(trackId)}`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      timeoutMs
    );
  }

  if (!res.ok || !res.data?.name) {
    return {
      ok: false,
      status: res.status === 429 ? 'rate_limited_429' : res.status === 404 ? 'not_found' : 'http_error',
      httpStatus: res.status,
      spotifyYear: null,
      spotifyAlbumType: null,
      isrc: ''
    };
  }

  const albumType = String(res.data?.album?.album_type || '').trim().toLowerCase() || null;
  const spotifyYear = extractYearInt(res.data?.album?.release_date);
  const isrc = String(res.data?.external_ids?.isrc || '').trim();
  const artists = Array.isArray(res.data?.artists) ? res.data.artists.map((a) => a?.name || '').filter(Boolean) : [];
  return {
    ok: true,
    status: 'ok',
    httpStatus: 200,
    spotifyYear,
    spotifyAlbumType: albumType,
    isrc,
    trackName: String(res.data.name || '').trim(),
    albumName: String(res.data?.album?.name || '').trim(),
    primaryArtist: artists[0] || ''
  };
}

/**
 * Cross-check MusicBrainz by ISRC first, falling back to recording + artist search.
 */
export async function lookupMusicBrainzYear({
  isrc = '',
  title = '',
  artist = '',
  userAgent = DEFAULT_MB_USER_AGENT,
  throttleFn = null,
  timeoutMs = 5000
} = {}) {
  const headers = { 'User-Agent': userAgent, Accept: 'application/json' };
  const cleanIsrc = String(isrc || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();

  if (cleanIsrc) {
    if (typeof throttleFn === 'function') await throttleFn();
    const isrcRes = await fetchJson(
      `https://musicbrainz.org/ws/2/isrc/${encodeURIComponent(cleanIsrc)}?fmt=json&inc=releases`,
      { headers },
      timeoutMs
    );
    if (isrcRes.ok && Array.isArray(isrcRes.data?.recordings) && isrcRes.data.recordings.length) {
      const yr = extractEarliestYearFromMbRecordings(isrcRes.data.recordings, title, artist, {
        skipTitleCheck: true
      });
      if (yr) return { musicbrainzYear: yr, method: 'isrc', status: 'ok' };
    }
  }

  const cleanTitle = String(title || '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/"/g, '').trim();
  const leadArtist = primaryArtistName(artist).replace(/"/g, '').trim();
  if (!cleanTitle) {
    return { musicbrainzYear: null, method: 'none', status: 'not_found' };
  }

  if (typeof throttleFn === 'function') await throttleFn();
  const query = leadArtist
    ? `recording:"${cleanTitle}" AND artist:"${leadArtist}"`
    : `recording:"${cleanTitle}"`;
  const searchRes = await fetchJson(
    `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(query)}&fmt=json&limit=5`,
    { headers },
    timeoutMs
  );
  if (searchRes.ok && Array.isArray(searchRes.data?.recordings) && searchRes.data.recordings.length) {
    const yr = extractEarliestYearFromMbRecordings(searchRes.data.recordings, cleanTitle, leadArtist, {
      skipTitleCheck: false
    });
    if (yr) return { musicbrainzYear: yr, method: 'search', status: 'ok' };
  }

  return {
    musicbrainzYear: null,
    method: 'none',
    status: searchRes.status === 503 || searchRes.status === 429 ? 'rate_limited' : 'not_found'
  };
}

/**
 * Fetch YouTube snippet.publishedAt year via YouTube Data API v3 (for YouTube-only tracks).
 */
export async function fetchYouTubePublishedYear(videoId, { apiKey = '', timeoutMs = 4500 } = {}) {
  const cleanId = String(videoId || '').trim();
  const key = String(apiKey || '').trim();
  if (!cleanId || !key) return { youtubeYear: null, status: 'skipped' };

  const res = await fetchJson(
    `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(cleanId)}&key=${encodeURIComponent(key)}`,
    { headers: { Accept: 'application/json' } },
    timeoutMs
  );
  if (!res.ok) return { youtubeYear: null, status: res.status === 429 ? 'rate_limited' : 'http_error' };
  const pubAt = res.data?.items?.[0]?.snippet?.publishedAt || '';
  const yr = extractYearInt(pubAt);
  return { youtubeYear: yr, status: yr ? 'ok' : 'not_found' };
}

/**
 * Layer 2: iTunes Search API (entity=song, limit=5).
 */
export async function lookupItunesReleaseYear({
  title = '',
  artist = '',
  throttleFn = null,
  timeoutMs = 5000
} = {}) {
  const cleanTitle = String(title || '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').trim();
  const leadArtist = primaryArtistName(artist);
  if (!cleanTitle) return { itunesYear: null, status: 'skipped' };

  if (typeof throttleFn === 'function') await throttleFn();
  const term = leadArtist ? `${cleanTitle} ${leadArtist}` : cleanTitle;
  const res = await fetchJson(
    `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=5`,
    { headers: { Accept: 'application/json' } },
    timeoutMs
  );
  if (!res.ok || !Array.isArray(res.data?.results)) {
    return { itunesYear: null, status: res.status === 429 ? 'rate_limited' : 'http_error' };
  }

  const scored = res.data.results
    .map((item) => ({
      item,
      year: extractYearInt(item?.releaseDate),
      score: scoreCandidateMatch(item?.trackName || '', item?.artistName || '', cleanTitle, leadArtist)
    }))
    .filter((entry) => entry.year && entry.score >= 40)
    .sort((a, b) => b.score - a.score || a.year - b.year);

  if (!scored.length) return { itunesYear: null, status: 'not_found' };
  const topScore = scored[0].score;
  // Among equally strong matches (within 15 points), pick earliest original release year.
  const strongYears = scored.filter((s) => s.score >= topScore - 15).map((s) => s.year);
  return { itunesYear: Math.min(...strongYears), status: 'ok' };
}

function parseJsonObjectFromText(text = '') {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Layer 3: Gemini 3.5 Flash Lite with Google Search grounding (always advisory; never auto-verifies).
 */
export async function lookupGeminiOriginalYear({
  title = '',
  artist = '',
  album = '',
  knownYears = {},
  apiKey = '',
  model = RELEASE_YEAR_GEMINI_MODEL,
  timeoutMs = 15000
} = {}) {
  if (!apiKey || !title) {
    return { geminiSuggestedYear: null, geminiSourceUrl: null, geminiReason: null, status: 'skipped' };
  }

  const prompt = [
    'Find the ORIGINAL release year of this song (NOT a remaster, compilation, deluxe edition, or YouTube re-upload year).',
    'Prioritize the original film soundtrack release year, official record label release date, or Wikipedia entry.',
    `Title: ${title}`,
    artist ? `Artist: ${artist}` : '',
    album ? `Album hint: ${album}` : '',
    `Already detected years (may be wrong/reissues): ${JSON.stringify(knownYears)}`,
    'Respond ONLY with strict JSON matching this exact shape (no markdown fences):',
    '{"original_year": 2011, "source_url": "https://...", "confidence": "high|medium|low", "reason": "One concise sentence naming the original film/album/label."}'
  ]
    .filter(Boolean)
    .join('\n');

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchJson(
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
        generationConfig: {
          temperature: 0.1
        }
      })
    },
    timeoutMs
  );

  if (!res.ok) {
    return {
      geminiSuggestedYear: null,
      geminiSourceUrl: null,
      geminiReason: null,
      status: res.status === 429 ? 'rate_limited' : 'http_error',
      httpStatus: res.status
    };
  }

  const cand = res.data?.candidates?.[0];
  const rawText = cand?.content?.parts?.map((p) => p?.text || '').join('') || '';
  const parsed = parseJsonObjectFromText(rawText);
  const year = extractYearInt(parsed?.original_year);

  const groundingChunkUrl =
    cand?.groundingMetadata?.groundingChunks?.find((c) => /^https?:\/\//i.test(c?.web?.uri || ''))?.web?.uri || '';
  const parsedUrl = /^https?:\/\//i.test(String(parsed?.source_url || '').trim())
    ? String(parsed.source_url).trim()
    : '';
  const sourceUrl = parsedUrl || groundingChunkUrl || null;
  const reason = parsed?.reason ? String(parsed.reason).trim().slice(0, 400) : null;

  return {
    geminiSuggestedYear: year,
    geminiSourceUrl: sourceUrl,
    geminiReason: reason,
    confidence: parsed?.confidence || null,
    status: year ? 'ok' : 'not_found'
  };
}

/**
 * Full 3-layer Release Year verification funnel for a single non-SFX music track.
 */
export async function verifyTrackReleaseYear(track = {}, opts = {}) {
  const {
    getSpotifyToken = null,
    spotifyThrottle = null,
    mbThrottle = null,
    itunesThrottle = null,
    youtubeApiKey = '',
    useGemini = false,
    geminiApiKey = '',
    mbUserAgent = DEFAULT_MB_USER_AGENT,
    mbTimeoutMs = 5000,
    itunesTimeoutMs = 5000,
    spotifyTimeoutMs = 6000,
    geminiTimeoutMs = 15000,
    preResolved = {}
  } = opts;

  if (track?.contentType === 'sfx' || track?.content_type === 'sfx') {
    return {
      release_year: null,
      release_year_source: null,
      year_status: null,
      spotify_year: null,
      spotify_album_type: null,
      musicbrainz_year: null,
      itunes_year: null,
      gemini_suggested_year: null,
      gemini_source_url: null,
      gemini_reason: null,
      layersRan: []
    };
  }

  const title = String(track.title || '').trim();
  const artist = String(track.artist || '').trim();
  const spotifyUrl = track.spotify_url || track.spotifyUrl || (String(track.url || '').includes('open.spotify.com') ? track.url : '');
  const youtubeUrl = track.youtube_url || track.youtubeUrl || (/(?:youtube\.com|youtu\.be)/i.test(String(track.url || '')) ? track.url : '');
  const spotifyId = extractSpotifyTrackId(spotifyUrl);
  const youtubeId = extractYouTubeVideoId(youtubeUrl);

  const layersRan = ['layer1'];
  let spotifyYear = extractYearInt(preResolved.spotifyYear);
  let spotifyAlbumType = preResolved.spotifyAlbumType ? String(preResolved.spotifyAlbumType).toLowerCase() : null;
  let isrc = String(preResolved.isrc || '').trim();
  let albumName = String(preResolved.albumName || track.album || '').trim();
  let musicbrainzYear = extractYearInt(preResolved.musicbrainzYear);
  let itunesYear = extractYearInt(preResolved.itunesYear);
  let youtubeYear = extractYearInt(preResolved.youtubeYear);
  let geminiSuggestedYear = extractYearInt(track.gemini_suggested_year ?? track.geminiSuggestedYear);
  let geminiSourceUrl = track.gemini_source_url ?? track.geminiSourceUrl ?? null;
  let geminiReason = track.gemini_reason ?? track.geminiReason ?? null;

  // --- Layer 1: Spotify + MusicBrainz ---
  if (spotifyId && !spotifyYear && typeof getSpotifyToken === 'function') {
    const spRes = await fetchSpotifyTrackById(spotifyId, {
      getToken: getSpotifyToken,
      throttleFn: spotifyThrottle,
      timeoutMs: spotifyTimeoutMs
    });
    if (spRes.ok) {
      spotifyYear = spRes.spotifyYear;
      spotifyAlbumType = spRes.spotifyAlbumType;
      isrc = isrc || spRes.isrc;
      albumName = albumName || spRes.albumName || '';
    }
  }

  if (!musicbrainzYear) {
    const mbRes = await lookupMusicBrainzYear({
      isrc,
      title,
      artist,
      userAgent: mbUserAgent,
      throttleFn: mbThrottle,
      timeoutMs: mbTimeoutMs
    });
    musicbrainzYear = mbRes.musicbrainzYear;
  }

  // Exact match between Spotify and MusicBrainz (non-compilation) -> verified! Skip Layers 2 & 3.
  if (spotifyYear && musicbrainzYear && spotifyYear === musicbrainzYear && spotifyAlbumType !== 'compilation') {
    return {
      release_year: spotifyYear,
      release_year_source: 'spotify',
      year_status: 'verified',
      spotify_year: spotifyYear,
      spotify_album_type: spotifyAlbumType,
      musicbrainz_year: musicbrainzYear,
      itunes_year: itunesYear,
      gemini_suggested_year: geminiSuggestedYear,
      gemini_source_url: geminiSourceUrl,
      gemini_reason: geminiReason,
      layersRan
    };
  }

  // YouTube-only track (no Spotify ID): check YouTube Data API v3 publishedAt as draft
  if (!spotifyId && youtubeId && !youtubeYear && youtubeApiKey) {
    const ytRes = await fetchYouTubePublishedYear(youtubeId, { apiKey: youtubeApiKey });
    youtubeYear = ytRes.youtubeYear;
  }

  // Layer 1 draft decision
  let draft = pickEarliestYearWithSource([
    { year: spotifyYear, source: 'spotify' },
    { year: musicbrainzYear, source: 'musicbrainz' },
    { year: youtubeYear, source: 'youtube' }
  ]);
  if (!spotifyId && youtubeYear && (!musicbrainzYear || youtubeYear <= musicbrainzYear)) {
    draft = { year: youtubeYear, source: 'youtube' };
  }

  // --- Layer 2: iTunes Search API (only if still unverified/missing) ---
  layersRan.push('layer2');
  if (!itunesYear && !Object.prototype.hasOwnProperty.call(preResolved, 'itunesYear')) {
    const itRes = await lookupItunesReleaseYear({
      title,
      artist,
      throttleFn: itunesThrottle,
      timeoutMs: itunesTimeoutMs
    });
    itunesYear = itRes.itunesYear;
  }

  const compilationMismatch =
    spotifyAlbumType === 'compilation' &&
    Boolean(itunesYear && spotifyYear && itunesYear === spotifyYear) &&
    (!musicbrainzYear || musicbrainzYear !== itunesYear);

  if (
    itunesYear &&
    ((musicbrainzYear && itunesYear === musicbrainzYear) ||
      (spotifyYear && itunesYear === spotifyYear && !compilationMismatch))
  ) {
    return {
      release_year: itunesYear,
      release_year_source: 'itunes',
      year_status: 'verified',
      spotify_year: spotifyYear,
      spotify_album_type: spotifyAlbumType,
      musicbrainz_year: musicbrainzYear,
      itunes_year: itunesYear,
      gemini_suggested_year: geminiSuggestedYear,
      gemini_source_url: geminiSourceUrl,
      gemini_reason: geminiReason,
      layersRan
    };
  }

  // Keep earliest valid year across all sources as unverified draft
  draft = pickEarliestYearWithSource([
    { year: musicbrainzYear, source: 'musicbrainz' },
    { year: itunesYear, source: 'itunes' },
    { year: spotifyYear, source: 'spotify' },
    { year: youtubeYear, source: 'youtube' }
  ]);

  let releaseYear = draft.year;
  let releaseYearSource = draft.source;
  let yearStatus = releaseYear ? 'needs_review' : 'missing';

  // --- Layer 3: Gemini with Google Search Grounding (optional, never auto-verifies) ---
  if (useGemini && geminiApiKey && (yearStatus === 'needs_review' || yearStatus === 'missing')) {
    layersRan.push('layer3');
    const gRes = await lookupGeminiOriginalYear({
      title,
      artist,
      album: albumName,
      knownYears: {
        spotify_year: spotifyYear,
        spotify_album_type: spotifyAlbumType,
        musicbrainz_year: musicbrainzYear,
        itunes_year: itunesYear,
        youtube_year: youtubeYear
      },
      apiKey: geminiApiKey,
      timeoutMs: geminiTimeoutMs
    });
    if (gRes.geminiSuggestedYear) geminiSuggestedYear = gRes.geminiSuggestedYear;
    if (gRes.geminiSourceUrl) geminiSourceUrl = gRes.geminiSourceUrl;
    if (gRes.geminiReason) geminiReason = gRes.geminiReason;
    if (!releaseYear && geminiSuggestedYear) {
      releaseYear = geminiSuggestedYear;
      releaseYearSource = 'gemini';
      yearStatus = 'needs_review';
    }
  }

  return {
    release_year: releaseYear,
    release_year_source: releaseYearSource,
    year_status: yearStatus,
    spotify_year: spotifyYear,
    spotify_album_type: spotifyAlbumType,
    musicbrainz_year: musicbrainzYear,
    itunes_year: itunesYear,
    gemini_suggested_year: geminiSuggestedYear,
    gemini_source_url: geminiSourceUrl,
    gemini_reason: geminiReason,
    layersRan
  };
}
