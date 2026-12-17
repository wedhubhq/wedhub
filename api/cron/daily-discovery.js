import crypto from 'node:crypto';
import {
  ALLOWED_CURATOR_OPTIONS,
  GEMINI_FALLBACK_MODEL,
  GEMINI_PRIMARY_MODEL,
  cleanRawTrackTitleAndArtist,
  cleanSpotifyTrackTitle,
  detectTrackVariantKind,
  eraFromReleaseDate,
  estimateGeminiCostInr,
  extractFilmContextFromAlbumOrHint,
  extractJsonObjectFromText,
  extractYouTubeId,
  fetchJsonWithTimeout,
  fetchLrclibLyrics,
  fetchYouTubeWatchContext,
  formatArtistsPipe,
  formatDurationMs,
  getSpotifyAppAccessTokenWithStatus,
  isShortOrClipVideo,
  lookupMusicBrainzEarliestRelease,
  lookupSoundtrackFilmReleaseYear,
  lookupSpotifyTrackWithStatus,
  mapEnrichmentToCuratorValues,
  resolveEarliestReleaseDate,
  screenLyricsAndTitleForMood,
  searchItunesSong,
  searchYouTubeVideoUrl,
  spotifyApiGet
} from '../_lib/enrichTrack.js';

export const maxDuration = 300;

const TARGET_QUEUE_COUNT = 10;
const MAX_SURVIVING_FOR_GEMINI = 14;
const MAX_CANDIDATES_TO_PROCESS = 36;
const ENRICH_CONCURRENCY = 3;
const FRESH_WINDOW_DAYS = 60;
const HARD_BUDGET_MS = 140_000;

const APPLE_INDIA_RSS_URL = 'https://rss.marketingtools.apple.com/api/v2/in/music/most-played/50/songs.json';

// Configurable seed artists spanning WedHub's 4 discovery lanes (merged with live `tracks` artists)
const SEED_DISCOVERY_ARTISTS = [
  { artist: 'Anuv Jain', lane: 'Hindi Indie / Romantic' },
  { artist: 'Prateek Kuhad', lane: 'Hindi Indie / Romantic' },
  { artist: 'When Chai Met Toast', lane: 'English Indie' },
  { artist: 'Tyler Brown Williams', lane: 'English Indie' },
  { artist: 'Shreya Ghoshal', lane: 'Hindi Indie / Romantic' },
  { artist: 'Onkarswaroop', lane: 'Marathi' },
  { artist: 'Ajay-Atul', lane: 'Marathi' },
  { artist: 'Sid Sriram', lane: 'South Indian (Tamil / Telugu / Malayalam)' },
  { artist: 'Anirudh Ravichander', lane: 'South Indian (Tamil / Telugu / Malayalam)' },
  { artist: 'Jasleen Royal', lane: 'Hindi Indie / Romantic' }
];

// Optional curated YouTube channel RSS feeds (strictly fail-open; supports UULF Shorts-filtered playlists)
const CURATED_YOUTUBE_CHANNEL_FEEDS = [
  { channelId: 'UC_tyr6k2d9K3M4Q4hH_x1_w', label: 'Indie India', lane: 'Hindi Indie / Romantic' }
];

const LONGING_OR_SAD_REGEX = /\b(?:heartbreak|breakup|broken\s*heart|longing|missing\s+you|miss\s+you|lost\s+love|unrequited|sorrow|melanchol(?:y|ic)|grief|betrayal|separation|tears|lonely|loneliness|farewell\s+to\s+love|pain\s+of\s+love|sad\s+song|bewafa|judai|dard|tanhai|alvida|yaad\s+aati)\b/i;

export function isSadOrLongingCandidate(cand = {}) {
  const txt = `${cand.title || ''} ${cand.discoveryReason || cand.reason || ''}`.trim();
  return Boolean(txt && LONGING_OR_SAD_REGEX.test(txt));
}

function normVerifyStr(val = '') {
  return String(val || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function doesYouTubeOembedTitleMatchTrack(oembedTitle = '', oembedAuthor = '', trackTitle = '', primaryArtist = '') {
  const ytTitle = String(oembedTitle || '').trim();
  if (!ytTitle || /#shorts\b|\/shorts\//i.test(ytTitle)) return false;

  const coreTrackTitle = String(trackTitle || '')
    .replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|from\s+["']?[^)\]]*["']?|version|remix)[^)\]]*[\)\]]/gi, ' ')
    .replace(/\s+-\s+from\s+["']?.*$/i, '')
    .trim();
  const tClean = normVerifyStr(coreTrackTitle || trackTitle);
  const ytClean = normVerifyStr(ytTitle);
  if (!tClean || !ytClean) return false;

  const junkRe = /\b(?:reaction|tutorial|karaoke|8d\s*audio|slowed\s*(?:\+|and)?\s*reverb|ringtone|whatsapp\s*status)\b/i;
  if (junkRe.test(ytClean) && !junkRe.test(tClean)) return false;

  const aClean = normVerifyStr(primaryArtist);
  const ytPlusAuthor = `${ytClean} ${normVerifyStr(oembedAuthor)}`.trim();
  const artistTokens = aClean.split(' ').filter((w) => w.length >= 3);
  const artistOk =
    !artistTokens.length ||
    ytPlusAuthor.includes(aClean) ||
    artistTokens.some((tok) => ytPlusAuthor.includes(tok));

  if (tClean.length <= 4) {
    const reShort = new RegExp(`(?:^|\\s)${tClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
    return reShort.test(ytClean) && artistOk;
  }

  if (ytClean.includes(tClean)) return true;

  const titleTokens = tClean.split(' ').filter((w) => w.length >= 2);
  if (!titleTokens.length) return false;
  const matched = titleTokens.filter((tok) => ytClean.includes(tok)).length;
  return matched / titleTokens.length >= 0.75 && (titleTokens.length >= 2 || artistOk);
}

async function fetchBrief(url, options = {}, timeoutMs = 2800) {
  return fetchJsonWithTimeout(url, options, timeoutMs);
}

export async function verifyYouTubeWatchOembedDetailed(
  videoId = '',
  trackTitle = '',
  primaryArtist = '',
  { checkDuration = true } = {}
) {
  const cleanId = String(videoId || '').trim();
  if (!/^[A-Za-z0-9_-]{11}$/.test(cleanId)) return { ok: false, reason: 'youtube_miss' };
  const watchUrl = `https://www.youtube.com/watch?v=${cleanId}`;
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`;
  const res = await fetchBrief(oembedUrl, { headers: { Accept: 'application/json' } }, 2500);
  if (!res.ok || !res.data?.title) return { ok: false, reason: 'oembed_fail', youtubeUrl: watchUrl };

  const oembedTitle = String(res.data.title || '').trim();
  const preClipCheck = isShortOrClipVideo({ url: watchUrl, title: oembedTitle, durationSec: 0 });
  if (preClipCheck.rejected) {
    return { ok: false, reason: 'clip_short', youtubeUrl: watchUrl, oembedTitle };
  }
  if (!doesYouTubeOembedTitleMatchTrack(oembedTitle, res.data.author_name || '', trackTitle, primaryArtist)) {
    return { ok: false, reason: 'oembed_fail', youtubeUrl: watchUrl, oembedTitle };
  }

  let durationSec = 0;
  let ytWatch = null;
  if (checkDuration) {
    ytWatch = await fetchYouTubeWatchContext(cleanId, { fastMode: true }).catch(() => null);
    durationSec = Number(ytWatch?.targetDurationSec || 0);
    const clipCheck = isShortOrClipVideo({ url: watchUrl, title: oembedTitle, durationSec });
    if (clipCheck.rejected) {
      return { ok: false, reason: 'clip_short', youtubeUrl: watchUrl, oembedTitle, durationSec };
    }
  }

  return {
    ok: true,
    youtubeUrl: watchUrl,
    oembedTitle,
    oembedAuthor: String(res.data.author_name || '').trim(),
    durationSec,
    ytWatch
  };
}

export async function verifyYouTubeWatchOembed(videoId = '', trackTitle = '', primaryArtist = '', opts = {}) {
  const res = await verifyYouTubeWatchOembedDetailed(videoId, trackTitle, primaryArtist, opts);
  return res?.ok ? res : null;
}

async function resolveVerifiedYouTubeWatchUrl({
  title = '',
  artist = '',
  primaryArtist = '',
  seedVideoId = ''
}) {
  const cleanTitle = String(title || '').trim();
  const leadArtist = String(primaryArtist || String(artist || '').split(' | ')[0] || '').trim();
  if (!cleanTitle) return { ok: false, reason: 'youtube_miss' };

  const candidateIds = [];
  const seenIds = new Set();
  const pushCandidateUrlOrId = (raw = '') => {
    const s = String(raw || '').trim();
    if (!s || /\/shorts\//i.test(s)) return;
    const id = /^[A-Za-z0-9_-]{11}$/.test(s) ? s : extractYouTubeId(s);
    if (id && !seenIds.has(id)) {
      seenIds.add(id);
      candidateIds.push(id);
    }
  };

  if (seedVideoId) pushCandidateUrlOrId(seedVideoId);

  if (process.env.YOUTUBE_API_KEY && candidateIds.length < 2) {
    const q = leadArtist ? `"${cleanTitle}" ${leadArtist}` : cleanTitle;
    const ytApiRes = await fetchBrief(
      `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=5&q=${encodeURIComponent(q)}&key=${encodeURIComponent(process.env.YOUTUBE_API_KEY)}`,
      {},
      2600
    );
    const items = Array.isArray(ytApiRes.data?.items) ? ytApiRes.data.items : [];
    for (const it of items) {
      if (/#shorts\b/i.test(it?.snippet?.title || '')) continue;
      pushCandidateUrlOrId(it?.id?.videoId || '');
    }
  }

  if (candidateIds.length < 2) {
    const ytQuery = leadArtist ? `${cleanTitle} ${leadArtist} official audio` : cleanTitle;
    const innertubeRes = await fetchBrief(
      'https://www.youtube.com/youtubei/v1/search?prettyPrint=false',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
        },
        body: JSON.stringify({
          query: ytQuery,
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: '2.20240726.00.00',
              hl: 'en',
              gl: 'IN'
            }
          }
        })
      },
      2800
    );
    if (innertubeRes.ok && innertubeRes.rawText) {
      const sanitizedText = innertubeRes.rawText.replace(/"reelWatchEndpoint":\{[^}]*\}/g, '');
      for (const m of sanitizedText.matchAll(/"videoId":"([A-Za-z0-9_-]{11})"/g)) {
        pushCandidateUrlOrId(m[1]);
        if (candidateIds.length >= 5) break;
      }
    }
  }

  if (!candidateIds.length) {
    const fallbackYt = await searchYouTubeVideoUrl(cleanTitle, leadArtist).catch(() => '');
    pushCandidateUrlOrId(fallbackYt);
  }

  let sawShort = false;
  let sawOembedFail = false;
  for (const vid of candidateIds) {
    const verified = await verifyYouTubeWatchOembedDetailed(vid, cleanTitle, leadArtist);
    if (verified?.ok) return verified;
    if (verified?.reason === 'clip_short') sawShort = true;
    else if (verified?.reason === 'oembed_fail') sawOembedFail = true;
  }

  return {
    ok: false,
    reason: sawShort ? 'clip_short' : sawOembedFail ? 'oembed_fail' : 'youtube_miss'
  };
}

export function isWithinFreshnessWindow(releaseDate = '', precision = '', now = new Date()) {
  const raw = String(releaseDate || '').trim();
  const prec = String(precision || '').trim().toLowerCase();
  if (!raw) return false;

  const minAllowedDay = new Date(now.getTime() - FRESH_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const maxAllowedDay = new Date(now.getTime() + 2 * 86_400_000).toISOString().slice(0, 10);

  if (prec === 'day' || /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
    return raw >= minAllowedDay && raw <= maxAllowedDay;
  }

  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth() + 1;
  if (prec === 'month' || /^\d{4}-\d{2}$/.test(raw)) {
    const m = raw.match(/^(\d{4})-(\d{2})$/);
    if (!m) return false;
    const yr = Number(m[1]);
    const mo = Number(m[2]);
    const minYear = Number(minAllowedDay.slice(0, 4));
    const minMonth = Number(minAllowedDay.slice(5, 7));
    const ym = yr * 12 + mo;
    const minYm = minYear * 12 + minMonth;
    const maxYm = curYear * 12 + curMonth;
    return ym >= minYm && ym <= maxYm;
  }

  if (prec === 'year' || /^\d{4}$/.test(raw)) {
    const yr = Number(raw.slice(0, 4));
    return Number.isFinite(yr) && yr >= curYear && yr <= curYear + 1;
  }

  return false;
}

export const isWithinSevenDayWindow = isWithinFreshnessWindow;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function safeTimingEqual(a = '', b = '') {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractSpotifyTrackId(raw = '') {
  const m = String(raw || '').match(/open\.spotify\.com\/track\/([A-Za-z0-9]{15,30})/i);
  return m ? m[1] : '';
}

function normStr(val = '') {
  return String(val || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normTitleArtistKey(title = '', artist = '') {
  const stripped = cleanSpotifyTrackTitle(title || '') || String(title || '');
  const t = normStr(stripped);
  const firstArtist = String(artist || '').split(/\s*\|\s*|,/)[0] || '';
  const a = normStr(firstArtist);
  return t && a ? `${t}::${a}` : '';
}

export function buildDedupCorpus(tracksRows = [], queueRows = []) {
  const seenSpotifyIds = new Set();
  const seenYoutubeIds = new Set();
  const seenTitleArtist = new Set();
  const existingTitlesSample = [];

  const registerSeen = (row = {}, urlField = 'url') => {
    const t = String(row.title || '').trim();
    const a = String(row.artist || '').trim();
    if (t) existingTitlesSample.push(t);
    const key = normTitleArtistKey(t, a);
    if (key) seenTitleArtist.add(key);

    for (const u of [row.spotify_url, row.spotifyUrl, row.youtube_url, row.youtubeUrl, row[urlField], row.primary_url]) {
      const spId = extractSpotifyTrackId(u);
      if (spId) seenSpotifyIds.add(spId);
      const ytId = extractYouTubeId(u);
      if (ytId) seenYoutubeIds.add(ytId);
    }
  };

  if (Array.isArray(tracksRows)) tracksRows.forEach((r) => registerSeen(r, 'url'));
  if (Array.isArray(queueRows)) queueRows.forEach((r) => registerSeen(r, 'primary_url'));

  return { seenSpotifyIds, seenYoutubeIds, seenTitleArtist, existingTitlesSample };
}

export function isCatalogDuplicate(corpus, { spotifyUrl = '', youtubeUrl = '', primaryUrl = '', title = '', artist = '' } = {}) {
  if (!corpus) return false;
  for (const u of [spotifyUrl, youtubeUrl, primaryUrl]) {
    const spId = extractSpotifyTrackId(u);
    if (spId && corpus.seenSpotifyIds?.has(spId)) return true;
    const ytId = extractYouTubeId(u);
    if (ytId && corpus.seenYoutubeIds?.has(ytId)) return true;
  }
  const key = normTitleArtistKey(title, artist);
  return Boolean(key && corpus.seenTitleArtist?.has(key));
}

export function buildDiscoveryQueueRow({
  todayUtc,
  resolvedTitle,
  resolvedArtist,
  spMatch = null,
  ytVerified = null,
  resolvedReleaseDate = '',
  enrichRes = null,
  cand = {}
}) {
  const t = enrichRes?.track || {};
  const canonicalYtUrl = ytVerified?.youtubeUrl || '';
  return {
    batch_date: todayUtc,
    status: 'pending',
    title: resolvedTitle,
    artist: resolvedArtist,
    platform: 'YouTube',
    language: Array.isArray(t.language) ? t.language : [],
    length: spMatch?.duration || cand?.duration || t.duration || '',
    primary_url: canonicalYtUrl,
    youtube_url: canonicalYtUrl,
    spotify_url: spMatch?.spotifyUrl || '',
    preview_url: t.previewUrl || enrichRes?.previewUrl || spMatch?.previewUrl || cand?.previewUrl || '',
    suggested_event: Array.isArray(t.events) ? t.events : [],
    feel_mood: Array.isArray(t.feels) ? t.feels : [],
    genre: Array.isArray(t.genres) ? t.genres : [],
    pace_tempo: t.pace || '',
    era: t.era || spMatch?.era || eraFromReleaseDate(resolvedReleaseDate) || '',
    release_date: resolvedReleaseDate,
    vocals: t.vocals || '',
    lyrics_instrumental: t.vocalType || '',
    instrument: Array.isArray(t.instruments) ? t.instruments : [],
    type_of_wedding: t.catalogStyle || 'both',
    hidden_keywords: Array.isArray(t.hiddenKeywords) ? t.hiddenKeywords : [],
    confidence: enrichRes?.confidence || 'spot_check',
    tier_used: enrichRes?.tierUsed || 'paid',
    estimated_cost_inr: Number(enrichRes?.estimatedCostInr || 0),
    discovery_reason: t.discoveryReason || cand.discoveryReason || '',
    discovery_lane: cand.lane || ''
  };
}

async function supabaseRest(supabaseUrl, serviceKey, path, { method = 'GET', body = null, prefer = '' } = {}) {
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: 'application/json'
  };
  if (body !== null) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;

  const res = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data, rawText: text };
}

async function authenticateRequest(request, supabaseUrl, publishableKey, serviceKey) {
  const authHeader = request.headers.get('authorization') || request.headers.get('Authorization') || '';
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = bearerMatch ? bearerMatch[1].trim() : '';
  if (!token) return { ok: false, mode: null };

  const cronSecret = String(process.env.CRON_SECRET || '').trim();
  if (cronSecret && safeTimingEqual(token, cronSecret)) {
    return { ok: true, mode: 'cron', userId: null };
  }

  if (!supabaseUrl || !publishableKey || !serviceKey) {
    return { ok: false, mode: null };
  }
  const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: {
      apikey: publishableKey,
      Authorization: `Bearer ${token}`
    }
  }).catch(() => null);
  if (!userRes || !userRes.ok) return { ok: false, mode: null };
  const user = await userRes.json().catch(() => null);
  if (!user?.id) return { ok: false, mode: null };

  const profRes = await supabaseRest(
    supabaseUrl,
    serviceKey,
    `profiles?id=eq.${encodeURIComponent(user.id)}&select=role&limit=1`
  );
  const role = profRes.ok && Array.isArray(profRes.data) ? profRes.data[0]?.role : '';
  if (role === 'wedhub_admin' || role === 'wedhub_team') {
    return { ok: true, mode: 'curator', userId: user.id };
  }

  if (user.email) {
    const adminRes = await supabaseRest(
      supabaseUrl,
      serviceKey,
      `platform_admins?email=eq.${encodeURIComponent(user.email.toLowerCase())}&select=role&limit=1`
    );
    const paRole = adminRes.ok && Array.isArray(adminRes.data) ? adminRes.data[0]?.role : '';
    if (paRole === 'wedhub_admin') {
      return { ok: true, mode: 'curator', userId: user.id };
    }
  }

  return { ok: false, mode: null };
}

async function buildLiveAllowedOptionsFromDb(supabaseUrl, serviceKey) {
  const [secRes, cfgRes] = await Promise.all([
    supabaseRest(
      supabaseUrl,
      serviceKey,
      'filter_sections?content_type=eq.music&is_visible=eq.true&select=key,options'
    ),
    supabaseRest(supabaseUrl, serviceKey, 'app_config?select=taxonomies&limit=1')
  ]);

  const byKey = new Map();
  if (secRes.ok && Array.isArray(secRes.data)) {
    for (const row of secRes.data) {
      if (row?.key && Array.isArray(row.options) && row.options.length) {
        byKey.set(row.key, row.options.map((v) => String(v ?? '').trim()).filter(Boolean));
      }
    }
  }

  const taxEvents = [];
  const rawEvents = cfgRes.ok && Array.isArray(cfgRes.data) ? cfgRes.data[0]?.taxonomies?.events : null;
  if (Array.isArray(rawEvents)) {
    const seen = new Set();
    for (const ev of rawEvents) {
      const clean = String(ev?.id || '')
        .replace(/\s*\((?:south\s*asian|indian|western)\)\s*$/i, '')
        .trim();
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        taxEvents.push(clean);
      }
    }
  }

  return {
    language: byKey.get('language') || ALLOWED_CURATOR_OPTIONS.language,
    events: taxEvents.length ? taxEvents : byKey.get('event') || ALLOWED_CURATOR_OPTIONS.events,
    feels: byKey.get('feel') || ALLOWED_CURATOR_OPTIONS.feels,
    genres: byKey.get('genre') || ALLOWED_CURATOR_OPTIONS.genres,
    paces: byKey.get('pace') || ALLOWED_CURATOR_OPTIONS.paces,
    eras: byKey.get('era') || ALLOWED_CURATOR_OPTIONS.eras,
    vocalTypes: byKey.get('vocalType') || ALLOWED_CURATOR_OPTIONS.vocalTypes,
    vocalGenders: (byKey.get('custom_vocal_gender') || ALLOWED_CURATOR_OPTIONS.vocalGenders).filter(
      (v) => !/^n\/?a$/i.test(v)
    ),
    instruments: byKey.get('custom_instrument') || ALLOWED_CURATOR_OPTIONS.instruments
  };
}

function buildSpotifyMatchFromAlbumAndTrack(albumObj, trackObj) {
  const spUrl = trackObj?.external_urls?.spotify || '';
  const m = String(spUrl).match(/open\.spotify\.com\/track\/([A-Za-z0-9]{15,30})/i);
  const canonicalUrl = m ? `https://open.spotify.com/track/${m[1]}` : '';
  const rawArtists = Array.isArray(trackObj?.artists) && trackObj.artists.length
    ? trackObj.artists.map((a) => String(a?.name || '').trim()).filter(Boolean)
    : Array.isArray(albumObj?.artists)
    ? albumObj.artists.map((a) => String(a?.name || '').trim()).filter(Boolean)
    : [];
  const formattedArtist = formatArtistsPipe(rawArtists);
  const releaseDate = String(albumObj?.release_date || '').trim();
  const durMs = Number(trackObj?.duration_ms || 0);
  return {
    spotifyUrl: canonicalUrl,
    rawTrackName: String(trackObj?.name || '').trim(),
    trackName: cleanSpotifyTrackTitle(trackObj?.name || ''),
    artistsRaw: rawArtists,
    formattedArtist,
    primaryArtist: formattedArtist.split(' | ')[0] || rawArtists[0] || '',
    album: String(albumObj?.name || '').trim(),
    releaseDate,
    releaseDatePrecision: String(albumObj?.release_date_precision || '').trim(),
    earliestReleaseDate: releaseDate,
    earliestReleaseDatePrecision: String(albumObj?.release_date_precision || '').trim(),
    era: eraFromReleaseDate(releaseDate),
    previewUrl: String(trackObj?.preview_url || '').trim(),
    durationMs: durMs,
    duration: formatDurationMs(durMs)
  };
}

function inferLaneFromLanguageAndGenres(langs = [], genres = []) {
  const txt = `${langs.join(' ')} ${genres.join(' ')}`.toLowerCase();
  if (/marathi/.test(txt)) return 'Marathi';
  if (/tamil|telugu|malayalam|kannada|tollywood|kollywood/.test(txt)) return 'South Indian (Tamil / Telugu / Malayalam)';
  if (/english|western|indie pop|folk/.test(txt) && !/hindi|bollywood|punjabi|regional indian/.test(txt)) return 'English Indie';
  return 'Hindi Indie / Romantic';
}

function selectTrackedArtistSample(tracksRows = [], now = new Date()) {
  const pool = [];
  const seen = new Set();
  const add = (artist, lane) => {
    const first = String(artist || '').split(/\s*(?:\||,|&)\s*/)[0].trim();
    const key = first.toLowerCase();
    if (!first || first.length < 3 || seen.has(key)) return;
    if (/^(?:various artists|unknown|t-series|zee music|sony music|saregama)$/i.test(first)) return;
    seen.add(key);
    pool.push({ artist: first, lane });
  };

  for (const row of Array.isArray(tracksRows) ? tracksRows : []) {
    if (String(row?.content_type || '').toLowerCase() === 'sfx') continue;
    const langs = Array.isArray(row?.language) ? row.language : [row?.language || ''];
    const genres = Array.isArray(row?.genre) ? row.genre : [row?.genre || ''];
    add(row?.artist, inferLaneFromLanguageAndGenres(langs, genres));
  }
  for (const seed of SEED_DISCOVERY_ARTISTS) {
    add(seed.artist, seed.lane);
  }

  if (!pool.length) return [];
  const dayIdx = Math.floor(now.getTime() / 86_400_000);
  const start = (dayIdx * 3) % pool.length;
  const out = [];
  for (let i = 0; i < Math.min(5, pool.length); i++) {
    out.push(pool[(start + i) % pool.length]);
  }
  return out;
}

/**
 * Source A: Tracked catalog artists + seed indie artists (Spotify Artist -> Albums -> Tracks; iTunes fallback if throttled).
 */
async function fetchTrackedArtistCandidates({ tracksRows = [], now = new Date() }) {
  const selected = selectTrackedArtistSample(tracksRows, now);
  const candidates = [];
  let spotify429 = 0;
  let spotifyError = 0;
  let spotifyMs = 0;
  let itunesMs = 0;

  const spTok = await getSpotifyAppAccessTokenWithStatus();
  let canUseSpotify = spTok.status === 'ok';
  if (spTok.status === 'rate_limited_429') spotify429 += 1;
  else if (spTok.status !== 'ok') spotifyError += 1;

  for (const entry of selected) {
    if (canUseSpotify) {
      const t0 = Date.now();
      const searchRes = await spotifyApiGet(
        `https://api.spotify.com/v1/search?q=${encodeURIComponent(`artist:"${entry.artist}"`)}&type=artist&market=IN&limit=1`,
        { timeoutMs: 2800 }
      );
      spotifyMs += Date.now() - t0;
      if (!searchRes.ok) {
        if (searchRes.status === 'rate_limited_429') {
          spotify429 += 1;
          canUseSpotify = false;
        } else {
          spotifyError += 1;
          if (searchRes.status === 'auth_error') canUseSpotify = false;
        }
      } else {
        const artistObj = searchRes.data?.artists?.items?.[0];
        if (artistObj?.id) {
          const albT0 = Date.now();
          const albumsRes = await spotifyApiGet(
            `https://api.spotify.com/v1/artists/${encodeURIComponent(artistObj.id)}/albums?include_groups=single,album&market=IN&limit=3`,
            { timeoutMs: 2800 }
          );
          spotifyMs += Date.now() - albT0;
          if (!albumsRes.ok) {
            if (albumsRes.status === 'rate_limited_429') {
              spotify429 += 1;
              canUseSpotify = false;
            } else {
              spotifyError += 1;
            }
          } else {
            const freshAlbums = (albumsRes.data?.items || []).filter(
              (alb) =>
                alb?.id &&
                !/various\s+artists|compilation/i.test(alb?.album_type || '') &&
                isWithinFreshnessWindow(alb.release_date, alb.release_date_precision, now)
            );
            for (const alb of freshAlbums.slice(0, 2)) {
              const trT0 = Date.now();
              const trRes = await spotifyApiGet(
                `https://api.spotify.com/v1/albums/${encodeURIComponent(alb.id)}/tracks?market=IN&limit=3`,
                { timeoutMs: 2800 }
              );
              spotifyMs += Date.now() - trT0;
              if (!trRes.ok) {
                if (trRes.status === 'rate_limited_429') {
                  spotify429 += 1;
                  canUseSpotify = false;
                  break;
                }
                continue;
              }
              for (const tr of trRes.data?.items || []) {
                const spMatch = buildSpotifyMatchFromAlbumAndTrack(alb, tr);
                if (!spMatch.trackName || !spMatch.spotifyUrl) continue;
                candidates.push({
                  title: spMatch.trackName,
                  artist: spMatch.formattedArtist || entry.artist,
                  primaryArtist: spMatch.primaryArtist || entry.artist,
                  lane: entry.lane,
                  releaseDate: alb.release_date,
                  releaseDatePrecision: alb.release_date_precision || 'day',
                  durationMs: spMatch.durationMs,
                  duration: spMatch.duration,
                  spotifyMatch: spMatch,
                  sourceTag: 'tracked_artist',
                  itunesVerified: false
                });
              }
            }
          }
        }
      }
      if (canUseSpotify) continue;
    }

    // Light iTunes fallback when Spotify is unavailable or rate-limited (cap at first 3 artists)
    if (candidates.length < 8) {
      const itT0 = Date.now();
      const hit = await searchItunesSong(entry.artist, entry.artist, { fastMode: true, timeoutMs: 2600 }).catch(() => null);
      itunesMs += Date.now() - itT0;
      const rel = String(hit?.earliestReleaseDate || hit?.releaseDate || '').slice(0, 10);
      if (hit?.trackName && rel && isWithinFreshnessWindow(rel, 'day', now)) {
        candidates.push({
          title: hit.trackName,
          artist: formatArtistsPipe(hit.artistName || entry.artist),
          primaryArtist: String(hit.artistName || entry.artist).split(',')[0].trim(),
          lane: entry.lane,
          releaseDate: rel,
          releaseDatePrecision: 'day',
          duration: hit.duration || '',
          itunesPrefill: hit,
          itunesVerified: true,
          sourceTag: 'tracked_artist_itunes'
        });
      }
    }
  }

  return { candidates, spotify429, spotifyError, spotifyMs, itunesMs };
}

/**
 * Source B: Spotify `tag:new` album search across India market (never calling removed /browse/new-releases).
 */
async function fetchSpotifyTagNewCandidates({ now = new Date() }) {
  const candidates = [];
  let spotify429 = 0;
  let spotifyError = 0;
  let spotifyMs = 0;

  const tok = await getSpotifyAppAccessTokenWithStatus();
  if (tok.status !== 'ok') {
    if (tok.status === 'rate_limited_429') spotify429 += 1;
    else spotifyError += 1;
    return { candidates, spotify429, spotifyError, spotifyMs };
  }

  const regionalQueries = ['tag:new hindi', 'tag:new marathi', 'tag:new indie', 'tag:new tamil'];
  const dayIdx = Math.floor(now.getTime() / 86_400_000);
  const queries = ['tag:new', regionalQueries[dayIdx % regionalQueries.length]];

  const seenAlbums = new Set();
  const freshAlbums = [];

  for (const q of queries) {
    const t0 = Date.now();
    const res = await spotifyApiGet(
      `https://api.spotify.com/v1/search?q=${encodeURIComponent(q)}&type=album&market=IN&limit=10`,
      { timeoutMs: 3200 }
    );
    spotifyMs += Date.now() - t0;
    if (!res.ok) {
      if (res.status === 'rate_limited_429') {
        spotify429 += 1;
        break;
      }
      spotifyError += 1;
      if (res.status === 'auth_error') break;
      continue;
    }
    for (const alb of res.data?.albums?.items || []) {
      if (!alb?.id || seenAlbums.has(alb.id)) continue;
      if (/compilation/i.test(alb.album_type || '')) continue;
      if (!isWithinFreshnessWindow(alb.release_date, alb.release_date_precision, now)) continue;
      seenAlbums.add(alb.id);
      freshAlbums.push(alb);
    }
  }

  for (const alb of freshAlbums.slice(0, 5)) {
    const t0 = Date.now();
    const trRes = await spotifyApiGet(
      `https://api.spotify.com/v1/albums/${encodeURIComponent(alb.id)}/tracks?market=IN&limit=2`,
      { timeoutMs: 2800 }
    );
    spotifyMs += Date.now() - t0;
    if (!trRes.ok) {
      if (trRes.status === 'rate_limited_429') {
        spotify429 += 1;
        break;
      }
      spotifyError += 1;
      continue;
    }
    for (const tr of trRes.data?.items || []) {
      const spMatch = buildSpotifyMatchFromAlbumAndTrack(alb, tr);
      if (!spMatch.trackName || !spMatch.spotifyUrl) continue;
      candidates.push({
        title: spMatch.trackName,
        artist: spMatch.formattedArtist,
        primaryArtist: spMatch.primaryArtist,
        lane: inferLaneFromLanguageAndGenres([], []),
        releaseDate: alb.release_date,
        releaseDatePrecision: alb.release_date_precision || 'day',
        durationMs: spMatch.durationMs,
        duration: spMatch.duration,
        spotifyMatch: spMatch,
        sourceTag: 'spotify_tag_new',
        itunesVerified: false
      });
    }
  }

  return { candidates, spotify429, spotifyError, spotifyMs };
}

/**
 * Source C: Apple Music India RSS feed (no API key) + 1 single batched iTunes Lookup call.
 */
async function fetchAppleIndiaRssCandidates({ now = new Date() }) {
  const candidates = [];
  let itunesMs = 0;

  const rssT0 = Date.now();
  const rssRes = await fetchBrief(APPLE_INDIA_RSS_URL, { headers: { Accept: 'application/json' } }, 3800);
  itunesMs += Date.now() - rssT0;
  const results = rssRes.ok && Array.isArray(rssRes.data?.feed?.results) ? rssRes.data.feed.results : [];
  if (!results.length) return { candidates, itunesMs };

  const freshItems = [];
  for (const item of results) {
    if (!item?.name || !item?.artistName) continue;
    if (String(item?.contentAdvisoryRating || '').toLowerCase() === 'explicit') continue;
    const rel = String(item.releaseDate || '').trim().slice(0, 10);
    if (!rel || !isWithinFreshnessWindow(rel, 'day', now)) continue;
    freshItems.push(item);
    if (freshItems.length >= 25) break;
  }

  if (!freshItems.length) return { candidates, itunesMs };

  // Batch up to 25 track IDs into ONE iTunes Lookup request to get exact duration & previewUrl cleanly
  const ids = freshItems.map((it) => String(it.id || '').trim()).filter(Boolean).slice(0, 25);
  const lookupMap = new Map();
  if (ids.length) {
    const lkT0 = Date.now();
    const lkRes = await fetchBrief(
      `https://itunes.apple.com/lookup?id=${encodeURIComponent(ids.join(','))}&country=IN`,
      { headers: { Accept: 'application/json' } },
      3200
    );
    itunesMs += Date.now() - lkT0;
    const rows = lkRes.ok && Array.isArray(lkRes.data?.results) ? lkRes.data.results : [];
    for (const r of rows) {
      if (r?.trackId && r?.trackName) {
        lookupMap.set(String(r.trackId), r);
      }
    }
  }

  for (const item of freshItems) {
    const cleaned = cleanRawTrackTitleAndArtist(item.name, item.artistName);
    const title = cleaned.title || String(item.name || '').trim();
    const artist = cleaned.artist || formatArtistsPipe(item.artistName);
    if (!title || !artist) continue;

    const det = lookupMap.get(String(item.id || '')) || null;
    const durMs = Number(det?.trackTimeMillis || 0);
    const duration = durMs > 0 ? formatDurationMs(durMs) : '';
    const genresList = (Array.isArray(item.genres) ? item.genres.map((g) => g?.name || '') : [])
      .concat(det?.primaryGenreName ? [det.primaryGenreName] : [])
      .filter((g) => g && !/^music$/i.test(g));

    candidates.push({
      title,
      artist,
      primaryArtist: cleaned.primaryArtist || artist.split(' | ')[0].trim(),
      lane: inferLaneFromLanguageAndGenres([], genresList),
      releaseDate: String(det?.releaseDate || item.releaseDate || '').slice(0, 10),
      releaseDatePrecision: 'day',
      durationMs: durMs,
      duration,
      previewUrl: det?.previewUrl || '',
      album: det?.collectionName || '',
      genreHint: genresList.join(', '),
      itunesVerified: true,
      itunesPrefill: det
        ? {
            trackName: det.trackName || title,
            artistName: det.artistName || artist,
            collectionName: det.collectionName || '',
            primaryGenreName: det.primaryGenreName || '',
            duration,
            releaseDate: String(det.releaseDate || item.releaseDate || '').slice(0, 10),
            earliestReleaseDate: String(det.releaseDate || item.releaseDate || '').slice(0, 10),
            era: eraFromReleaseDate(det.releaseDate || item.releaseDate || ''),
            previewUrl: det.previewUrl || '',
            trackViewUrl: det.trackViewUrl || item.url || ''
          }
        : {
            trackName: title,
            artistName: artist,
            collectionName: '',
            primaryGenreName: genresList[0] || '',
            duration: '',
            releaseDate: String(item.releaseDate || '').slice(0, 10),
            earliestReleaseDate: String(item.releaseDate || '').slice(0, 10),
            era: eraFromReleaseDate(item.releaseDate || ''),
            previewUrl: '',
            trackViewUrl: item.url || ''
          },
      sourceTag: 'apple_rss'
    });
  }

  return { candidates, itunesMs };
}

function parseYouTubeRssEntries(xmlText = '', channelMeta = {}, now = new Date()) {
  const out = [];
  const entries = String(xmlText || '').match(/<entry>[\s\S]*?<\/entry>/gi) || [];
  for (const entry of entries) {
    const vid = (entry.match(/<yt:videoId>([A-Za-z0-9_-]{11})<\/yt:videoId>/i) || [])[1] || '';
    const rawTitle = ((entry.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();
    const author = ((entry.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>/i) || [])[1] || channelMeta.label || '')
      .replace(/&amp;/g, '&')
      .trim();
    const pubDate = ((entry.match(/<published>(\d{4}-\d{2}-\d{2})/i) || [])[1] || '').trim();
    if (!vid || !rawTitle || /#shorts?\b/i.test(rawTitle)) continue;
    if (pubDate && !isWithinFreshnessWindow(pubDate, 'day', now)) continue;
    const cleaned = cleanRawTrackTitleAndArtist(rawTitle, author);
    if (!cleaned.title) continue;
    out.push({
      title: cleaned.title,
      artist: cleaned.artist || formatArtistsPipe(author),
      primaryArtist: cleaned.primaryArtist || author,
      lane: channelMeta.lane || 'Hindi Indie / Romantic',
      releaseDate: pubDate,
      releaseDatePrecision: pubDate ? 'day' : '',
      seedVideoId: vid,
      itunesVerified: false,
      sourceTag: 'youtube_rss'
    });
  }
  return out;
}

/**
 * Source D: Optional YouTube channel RSS feeds (UULF Shorts-filtered playlist first, fallback to channel_id; strictly fail-open).
 */
async function fetchYouTubeChannelRssCandidates({ now = new Date() }) {
  const candidates = [];
  let ytMs = 0;

  for (const ch of CURATED_YOUTUBE_CHANNEL_FEEDS) {
    if (!ch?.channelId || !ch.channelId.startsWith('UC')) continue;
    const t0 = Date.now();
    const uulfPlaylistId = `UULF${ch.channelId.slice(2)}`;
    let xmlRes = await fetchBrief(
      `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(uulfPlaylistId)}`,
      { headers: { Accept: 'application/atom+xml,application/xml,text/xml' } },
      3000
    );
    if (!xmlRes.ok || !xmlRes.rawText) {
      xmlRes = await fetchBrief(
        `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(ch.channelId)}`,
        { headers: { Accept: 'application/atom+xml,application/xml,text/xml' } },
        3000
      );
    }
    ytMs += Date.now() - t0;
    if (xmlRes.ok && xmlRes.rawText) {
      candidates.push(...parseYouTubeRssEntries(xmlRes.rawText, ch, now));
    }
  }

  return { candidates, ytMs };
}

/**
 * Run Gemini LAST in ONE batched structured JSON call over ONLY the ~10-15 verified, fresh, YouTube-playable tracks.
 */
async function classifyDiscoveryBatchWithGemini({ survivingItems = [], allowedOptions, apiKey }) {
  if (!survivingItems.length || !apiKey) {
    return { ok: false, classifications: [], inputTokens: 0, outputTokens: 0, geminiMs: 0, modelUsed: null };
  }

  const tracksSummary = survivingItems.map((it, idx) => ({
    idx,
    title: it.resolvedTitle,
    artist: it.resolvedArtist,
    album: it.album || '',
    duration: it.duration || '',
    releaseDate: it.resolvedReleaseDate || '',
    genreHint: it.genreHint || '',
    lyricsSnippet: String(it.lyrics || '').slice(0, 750),
    descriptionSnippet: String(it.openingDescription || '').slice(0, 250)
  }));

  const prompt = [
    'You are a wedding film music supervisor tagging and screening pre-verified candidate tracks for Indian & Western wedding filmmakers.',
    'Every track below already has a verified real song release, date, and playable YouTube link. Tag each track cleanly and run strict 3-state wedding mood screening.',
    '',
    'WEDDING-MOOD SCREENING (`moodVerdict`, 3 states — check lyrics & theme closely):',
    '- "happy_wedding_safe": Genuinely joyful, warm, celebratory, or pure secure love/devotion suitable for happy wedding films.',
    '- "caution_mixed_tone": Contains pleading ("theher jao na", "rijhaaun", "manaaun"), conflict-to-reconciliation, sweet song with a longing "without you / tere bina" bridge, or wistful/dreamy escapism about feeling lost ("adhoori si kahani").',
    '- "reject_sad_breakup": Sadness, heartbreak, breakup, betrayal, virah/separation ("kaise kate din-raat", "teri yaad satave"), loss, grieving, or mourning.',
    '',
    'Return ONLY JSON matching the schema with an entry for every `idx`.',
    `Allowed values:`,
    `- language: ${JSON.stringify(allowedOptions.language)}`,
    `- events (1-2 preferred, max 3): ${JSON.stringify(allowedOptions.events)}`,
    `- feels (1-3): ${JSON.stringify(allowedOptions.feels)}`,
    `- genres (1-3): ${JSON.stringify(allowedOptions.genres)}`,
    `- pace: ${JSON.stringify(allowedOptions.paces)}`,
    `- vocalType: ${JSON.stringify(allowedOptions.vocalTypes)}`,
    `- vocals ("" if Instrumental): ${JSON.stringify(allowedOptions.vocalGenders)}`,
    `- instruments (0-4): ${JSON.stringify(allowedOptions.instruments)}`,
    `- catalogStyle: ["both", "western", "south_asian"]`,
    '',
    `Tracks JSON:\n${JSON.stringify(tracksSummary)}`
  ].join('\n');

  const batchSchema = {
    type: 'OBJECT',
    properties: {
      tracks: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            idx: { type: 'INTEGER' },
            moodVerdict: { type: 'STRING', enum: ['happy_wedding_safe', 'caution_mixed_tone', 'reject_sad_breakup'] },
            moodWarningReason: { type: 'STRING' },
            discoveryReason: { type: 'STRING' },
            vocalType: { type: 'STRING', enum: allowedOptions.vocalTypes },
            vocals: { type: 'STRING' },
            language: { type: 'ARRAY', items: { type: 'STRING' } },
            pace: { type: 'STRING', enum: allowedOptions.paces },
            instruments: { type: 'ARRAY', items: { type: 'STRING' } },
            genres: { type: 'ARRAY', items: { type: 'STRING' } },
            feels: { type: 'ARRAY', items: { type: 'STRING' } },
            events: { type: 'ARRAY', items: { type: 'STRING' } },
            catalogStyle: { type: 'STRING', enum: ['both', 'western', 'south_asian'] },
            hiddenKeywords: { type: 'ARRAY', items: { type: 'STRING' } }
          },
          required: [
            'idx',
            'moodVerdict',
            'moodWarningReason',
            'discoveryReason',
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
        }
      }
    },
    required: ['tracks']
  };

  let accIn = 0;
  let accOut = 0;
  const startT = Date.now();
  for (const modelName of [GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL]) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const res = await fetchBrief(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
            responseSchema: batchSchema
          }
        })
      },
      22_000
    );
    accIn += Number(res.data?.usageMetadata?.promptTokenCount || 0);
    accOut += Number(res.data?.usageMetadata?.candidatesTokenCount || 0);
    if (!res.ok) continue;
    const rawText = res.data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || '').join('') || '';
    const parsed = extractJsonObjectFromText(rawText);
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tracks) ? parsed.tracks : [];
    if (arr.length) {
      return {
        ok: true,
        classifications: arr,
        inputTokens: accIn,
        outputTokens: accOut,
        geminiMs: Date.now() - startT,
        modelUsed: modelName
      };
    }
  }

  return {
    ok: false,
    classifications: [],
    inputTokens: accIn,
    outputTokens: accOut,
    geminiMs: Date.now() - startT,
    modelUsed: null
  };
}

async function handleDiscoveryRun(request) {
  const startedAt = Date.now();
  const supabaseUrl = (process.env.SUPABASE_URL || 'https://auth.wedhubhq.com').trim().replace(/\/+$/, '');
  const publishableKey = String(process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const paidApiKey = String(process.env.GEMINI_API_KEY_PAID || '').trim();
  const freeApiKey = String(process.env.GEMINI_API_KEY || '').trim();
  const geminiApiKey = paidApiKey || freeApiKey;
  const geminiTierUsed = paidApiKey ? 'paid' : 'free';

  const auth = await authenticateRequest(request, supabaseUrl, publishableKey, serviceKey);
  if (!auth.ok) {
    return jsonResponse({ ok: false, error: 'Unauthorized' }, 401);
  }
  if (!serviceKey) {
    return jsonResponse({ ok: false, error: 'Missing SUPABASE_SERVICE_ROLE_KEY configuration.' }, 500);
  }

  const reqUrl = new URL(request.url);
  let reqBody = {};
  if (request.method === 'POST') {
    reqBody = (await request.json().catch(() => ({}))) || {};
  }
  const force =
    auth.mode === 'curator' &&
    (reqUrl.searchParams.get('force') === 'true' || reqBody?.force === true);

  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);

  if (!force) {
    const existingToday = await supabaseRest(
      supabaseUrl,
      serviceKey,
      `discovery_queue?batch_date=eq.${encodeURIComponent(todayUtc)}&status=eq.pending&select=id&limit=1`
    );
    if (existingToday.ok && Array.isArray(existingToday.data) && existingToday.data.length > 0) {
      return jsonResponse({
        ok: true,
        skipped: true,
        reason: 'already_ran_today',
        batchDate: todayUtc
      });
    }
  }

  // Load dedup corpus + live taxonomies concurrently
  const [tracksRes, queueRes, allowedOptions] = await Promise.all([
    supabaseRest(supabaseUrl, serviceKey, 'tracks?select=title,artist,spotify_url,youtube_url,url,language,genre,content_type'),
    supabaseRest(supabaseUrl, serviceKey, 'discovery_queue?select=title,artist,spotify_url,youtube_url,primary_url,status'),
    buildLiveAllowedOptionsFromDb(supabaseUrl, serviceKey)
  ]);

  const tracksRows = tracksRes.ok && Array.isArray(tracksRes.data) ? tracksRes.data : [];
  const queueRows = queueRes.ok && Array.isArray(queueRes.data) ? queueRes.data : [];
  const dedupCorpus = buildDedupCorpus(tracksRows, queueRows);
  const { seenSpotifyIds, seenYoutubeIds, seenTitleArtist } = dedupCorpus;

  // Stage 1: Gather real candidate pools in parallel (each source fail-open)
  const [srcArtistsSettled, srcTagNewSettled, srcAppleSettled, srcYtRssSettled] = await Promise.allSettled([
    fetchTrackedArtistCandidates({ tracksRows, now }),
    fetchSpotifyTagNewCandidates({ now }),
    fetchAppleIndiaRssCandidates({ now }),
    fetchYouTubeChannelRssCandidates({ now })
  ]);

  const srcArtists = srcArtistsSettled.status === 'fulfilled' ? srcArtistsSettled.value : { candidates: [], spotify429: 0, spotifyError: 0, spotifyMs: 0, itunesMs: 0 };
  const srcTagNew = srcTagNewSettled.status === 'fulfilled' ? srcTagNewSettled.value : { candidates: [], spotify429: 0, spotifyError: 0, spotifyMs: 0 };
  const srcApple = srcAppleSettled.status === 'fulfilled' ? srcAppleSettled.value : { candidates: [], itunesMs: 0 };
  const srcYtRss = srcYtRssSettled.status === 'fulfilled' ? srcYtRssSettled.value : { candidates: [], ytMs: 0 };

  const sourceStats = {
    trackedArtists: srcArtists.candidates.length,
    spotifyTagNew: srcTagNew.candidates.length,
    appleRss: srcApple.candidates.length,
    youtubeRss: srcYtRss.candidates.length
  };

  let spotify429 = Number(srcArtists.spotify429 || 0) + Number(srcTagNew.spotify429 || 0);
  let spotifyError = Number(srcArtists.spotifyError || 0) + Number(srcTagNew.spotifyError || 0);
  let spotifyMiss = 0;
  let skippedDuplicateCount = 0;
  let skippedStaleCount = 0;
  let youtubeMiss = 0;
  let oembedFail = 0;
  let clipShort = 0;
  let droppedSadCount = 0;
  let failedCount = 0;
  let timedOut = false;

  const stageTimings = {
    ytMs: Number(srcYtRss.ytMs || 0),
    spotifyMs: Number(srcArtists.spotifyMs || 0) + Number(srcTagNew.spotifyMs || 0),
    itunesMs: Number(srcArtists.itunesMs || 0) + Number(srcApple.itunesMs || 0),
    mbMs: 0,
    wikiMs: 0,
    lyricsMs: 0,
    geminiMs: 0,
    totalMs: 0
  };

  // Interleave sources so Apple RSS, Spotify New, Tracked Artists, and YouTube RSS get balanced slots
  const interleavedRaw = [];
  const queues = [
    srcApple.candidates,
    srcArtists.candidates,
    srcTagNew.candidates,
    srcYtRss.candidates
  ];
  let idxPtr = 0;
  while (interleavedRaw.length < MAX_CANDIDATES_TO_PROCESS * 2) {
    let pushedAny = false;
    for (const q of queues) {
      if (idxPtr < q.length) {
        interleavedRaw.push(q[idxPtr]);
        pushedAny = true;
      }
    }
    if (!pushedAny) break;
    idxPtr += 1;
  }

  const proposedBatchKeys = new Set();
  const candidatePool = [];
  for (const cand of interleavedRaw) {
    const key = normTitleArtistKey(cand.title, cand.artist);
    if (
      (key && (seenTitleArtist.has(key) || proposedBatchKeys.has(key))) ||
      (cand.spotifyMatch?.spotifyUrl && isCatalogDuplicate(dedupCorpus, { spotifyUrl: cand.spotifyMatch.spotifyUrl })) ||
      (cand.seedVideoId && seenYoutubeIds.has(cand.seedVideoId))
    ) {
      skippedDuplicateCount += 1;
      continue;
    }
    if (key) proposedBatchKeys.add(key);
    candidatePool.push(cand);
    if (candidatePool.length >= MAX_CANDIDATES_TO_PROCESS) break;
  }

  const proposedTotalCount = candidatePool.length + skippedDuplicateCount;
  const isOverBudget = () => Date.now() - startedAt >= HARD_BUDGET_MS;

  // Stage 2: Verify Spotify / Freshness / Earliest Date / YouTube Watch + oEmbed / Lyrics / Deterministic Mood BEFORE calling Gemini
  const survivingForGemini = [];

  const verifyCandidateBeforeGemini = async (cand) => {
    if (!cand || survivingForGemini.length >= MAX_SURVIVING_FOR_GEMINI) return;
    if (isOverBudget()) {
      timedOut = true;
      return;
    }
    try {
      if (isSadOrLongingCandidate(cand)) {
        droppedSadCount += 1;
        return;
      }

      // Check candidate initial date if already known
      if (cand.releaseDate && !isWithinFreshnessWindow(cand.releaseDate, cand.releaseDatePrecision || '', now)) {
        skippedStaleCount += 1;
        return;
      }

      // 2a. Spotify lookup (reuse if came from Spotify source; otherwise run lookupSpotifyTrackWithStatus)
      let spMatch = cand.spotifyMatch || null;
      let spotifyMatched = Boolean(spMatch?.spotifyUrl);

      if (!spMatch) {
        const spT0 = Date.now();
        const spRes = await lookupSpotifyTrackWithStatus({
          title: cand.title,
          artist: cand.artist,
          primaryArtist: cand.primaryArtist,
          targetDurationSec: cand.durationMs ? Math.round(cand.durationMs / 1000) : 0,
          requireStrongMatch: true,
          maxQueries: 2
        }).catch(() => ({ ok: false, status: 'http_error', match: null }));
        stageTimings.spotifyMs += Date.now() - spT0;

        if (spRes?.ok && spRes.match) {
          spMatch = spRes.match;
          spotifyMatched = true;
        } else {
          if (spRes?.status === 'rate_limited_429') spotify429 += 1;
          else if (spRes?.status === 'auth_error' || spRes?.status === 'timeout' || spRes?.status === 'http_error') spotifyError += 1;
          else spotifyMiss += 1;
        }
      }

      // Preserve iTunes-verified fresh tracks (e.g. Apple RSS) even when Spotify returns 429 or not_found
      let itunesCheck = cand.itunesPrefill || null;
      if (!spMatch && !cand.itunesVerified) {
        const itT0 = Date.now();
        itunesCheck = await searchItunesSong(cand.title, cand.primaryArtist, {
          fastMode: true,
          timeoutMs: 2600
        }).catch(() => null);
        stageTimings.itunesMs += Date.now() - itT0;
        if (!itunesCheck) {
          return;
        }
      } else if (spMatch && !itunesCheck) {
        const itT0 = Date.now();
        itunesCheck = await searchItunesSong(spMatch.trackName || cand.title, spMatch.primaryArtist || cand.primaryArtist, {
          targetDurationSec: spMatch.durationMs ? Math.round(spMatch.durationMs / 1000) : 0,
          fastMode: true,
          timeoutMs: 2600
        }).catch(() => null);
        stageTimings.itunesMs += Date.now() - itT0;
      }

      const resolvedTitle = spMatch?.trackName || cand.title;
      const resolvedArtist = spMatch?.formattedArtist || cand.artist;
      const resolvedPrimaryArtist = spMatch?.primaryArtist || cand.primaryArtist || resolvedArtist.split(' | ')[0] || '';

      // Initial freshness gate across Spotify + iTunes BEFORE touching MusicBrainz/Wiki
      const spOk = spMatch ? isWithinFreshnessWindow(spMatch.releaseDate, spMatch.releaseDatePrecision, now) : true;
      const itRel = String(itunesCheck?.earliestReleaseDate || itunesCheck?.releaseDate || '').slice(0, 10);
      const itOk = itRel ? isWithinFreshnessWindow(itRel, '', now) : true;
      if (!spOk || !itOk) {
        skippedStaleCount += 1;
        return;
      }

      // Gated deep release-date verification (MusicBrainz + Wiki) to block re-uploads/reissues of older songs
      const variantKind = detectTrackVariantKind(resolvedTitle);
      const filmCtx = extractFilmContextFromAlbumOrHint({
        album: spMatch?.album || itunesCheck?.collectionName || cand.album || '',
        title: resolvedTitle
      });
      const mbWikiT0 = Date.now();
      const [mbSettled, wikiSettled] = await Promise.race([
        Promise.allSettled([
          lookupMusicBrainzEarliestRelease(resolvedTitle, resolvedPrimaryArtist, {
            variantKind,
            timeoutMs: 2200
          }),
          !variantKind && filmCtx.filmName
            ? lookupSoundtrackFilmReleaseYear(filmCtx.filmName, {
                artistContext: [resolvedArtist, resolvedPrimaryArtist],
                explicitSoundtrack: filmCtx.explicitSoundtrack,
                timeoutMs: 2200
              })
            : Promise.resolve('')
        ]),
        new Promise((resolve) =>
          setTimeout(() => resolve([{ status: 'fulfilled', value: '' }, { status: 'fulfilled', value: '' }]), 2600)
        )
      ]);
      const mbWikiMs = Date.now() - mbWikiT0;
      stageTimings.mbMs += mbWikiMs;
      if (!variantKind && filmCtx.filmName) stageTimings.wikiMs += mbWikiMs;
      const mbDate = mbSettled?.status === 'fulfilled' ? mbSettled.value || '' : '';
      const filmYear = wikiSettled?.status === 'fulfilled' ? wikiSettled.value || '' : '';

      const resolvedReleaseDate = resolveEarliestReleaseDate({
        spotify: spMatch,
        itunes: itunesCheck,
        musicbrainzDate: mbDate,
        filmYear,
        ytTopicDate: cand.sourceTag === 'youtube_rss' ? '' : cand.releaseDate,
        variantKind
      }) || cand.releaseDate || '';

      if (!resolvedReleaseDate || !isWithinFreshnessWindow(resolvedReleaseDate, '', now)) {
        skippedStaleCount += 1;
        return;
      }

      const spId = extractSpotifyTrackId(spMatch?.spotifyUrl || '');
      const resolvedKey = normTitleArtistKey(resolvedTitle, resolvedArtist);
      if (isCatalogDuplicate(dedupCorpus, { spotifyUrl: spMatch?.spotifyUrl || '', title: resolvedTitle, artist: resolvedArtist })) {
        skippedDuplicateCount += 1;
        return;
      }

      // 2b. YouTube watch URL + oEmbed + <90s/Shorts verification
      const ytT0 = Date.now();
      const ytVerified = await resolveVerifiedYouTubeWatchUrl({
        title: resolvedTitle,
        artist: resolvedArtist,
        primaryArtist: resolvedPrimaryArtist,
        seedVideoId: cand.seedVideoId || ''
      }).catch(() => ({ ok: false, reason: 'youtube_miss' }));
      stageTimings.ytMs += Date.now() - ytT0;

      if (!ytVerified || !ytVerified.ok || !ytVerified.youtubeUrl) {
        if (ytVerified?.reason === 'clip_short') clipShort += 1;
        else if (ytVerified?.reason === 'oembed_fail') oembedFail += 1;
        else youtubeMiss += 1;
        return;
      }

      const ytId = extractYouTubeId(ytVerified.youtubeUrl);
      if (ytId && seenYoutubeIds.has(ytId)) {
        skippedDuplicateCount += 1;
        return;
      }

      // 2c. Lyrics + deterministic mood pre-screen (rejects clear sad/pleading tracks before Gemini batch)
      const targetDurSec = spMatch?.durationMs
        ? Math.round(spMatch.durationMs / 1000)
        : ytVerified.durationSec || (cand.durationMs ? Math.round(cand.durationMs / 1000) : 0);
      const lrcT0 = Date.now();
      const lrclib = await fetchLrclibLyrics(resolvedTitle, resolvedPrimaryArtist, {
        targetDurationSec: targetDurSec
      }).catch(() => null);
      stageTimings.lyricsMs += Date.now() - lrcT0;

      const lyrics = lrclib?.plainLyrics || ytVerified.ytWatch?.lyricsExcerpt || '';
      const openingDescription = ytVerified.ytWatch?.openingDescription || '';
      const descriptionContext = ytVerified.ytWatch?.descriptionContext || '';
      const preMood = screenLyricsAndTitleForMood({
        title: resolvedTitle,
        lyrics,
        openingDescription,
        descriptionContext
      });
      if (preMood.moodVerdict !== 'happy_wedding_safe') {
        droppedSadCount += 1;
        return;
      }

      if (survivingForGemini.length >= MAX_SURVIVING_FOR_GEMINI) return;
      if (spId) seenSpotifyIds.add(spId);
      if (ytId) seenYoutubeIds.add(ytId);
      if (resolvedKey) seenTitleArtist.add(resolvedKey);

      survivingForGemini.push({
        cand,
        resolvedTitle,
        resolvedArtist,
        resolvedPrimaryArtist,
        spMatch,
        spotifyMatched,
        itunesCheck,
        ytVerified,
        resolvedReleaseDate,
        album: spMatch?.album || itunesCheck?.collectionName || cand.album || '',
        duration: spMatch?.duration || cand.duration || ytVerified.ytWatch?.duration || itunesCheck?.duration || '',
        genreHint: itunesCheck?.primaryGenreName || cand.genreHint || '',
        lyrics,
        lyricsInstrumental: Boolean(lrclib?.instrumental),
        openingDescription,
        descriptionContext
      });
    } catch {
      failedCount += 1;
    }
  };

  for (
    let start = 0;
    start < candidatePool.length && survivingForGemini.length < MAX_SURVIVING_FOR_GEMINI;
    start += ENRICH_CONCURRENCY
  ) {
    if (isOverBudget()) {
      timedOut = true;
      break;
    }
    const wave = candidatePool.slice(start, start + ENRICH_CONCURRENCY);
    await Promise.allSettled(wave.map((cand) => verifyCandidateBeforeGemini(cand)));
  }

  // Stage 3: Run Gemini LAST in ONE batched structured call across surviving verified tracks
  let totalCostInr = 0;
  const geminiByIdx = new Map();
  if (survivingForGemini.length > 0 && geminiApiKey && !isOverBudget()) {
    const batchRes = await classifyDiscoveryBatchWithGemini({
      survivingItems: survivingForGemini,
      allowedOptions,
      apiKey: geminiApiKey
    });
    stageTimings.geminiMs += Number(batchRes.geminiMs || 0);
    totalCostInr += estimateGeminiCostInr({
      tierUsed: geminiTierUsed,
      inputTokens: batchRes.inputTokens,
      outputTokens: batchRes.outputTokens,
      groundingCalls: 0
    });
    for (const cls of batchRes.classifications || []) {
      const i = Number(cls?.idx);
      if (Number.isInteger(i) && i >= 0 && i < survivingForGemini.length) {
        geminiByIdx.set(i, { ...cls, _modelUsed: batchRes.modelUsed });
      }
    }
  } else if (survivingForGemini.length > 0 && isOverBudget()) {
    timedOut = true;
  }

  // Stage 4: Final mood filter + mapping + insert into discovery_queue
  const insertedRows = [];
  let firstInsertError = '';
  const perTrackCostInr =
    survivingForGemini.length > 0 && totalCostInr > 0
      ? Math.round((totalCostInr / survivingForGemini.length) * 100) / 100
      : 0;

  for (let i = 0; i < survivingForGemini.length && insertedRows.length < TARGET_QUEUE_COUNT; i++) {
    const item = survivingForGemini[i];
    const gemRaw = geminiByIdx.get(i) || null;
    const layer1 = {
      title: item.resolvedTitle,
      artist: item.resolvedArtist,
      duration: item.duration,
      releaseDate: item.resolvedReleaseDate,
      earliestReleaseDate: item.resolvedReleaseDate,
      era: eraFromReleaseDate(item.resolvedReleaseDate),
      album: item.album,
      itunesGenre: item.genreHint,
      lyrics: item.lyrics,
      lyricsInstrumental: item.lyricsInstrumental,
      openingDescription: item.openingDescription,
      descriptionContext: item.descriptionContext,
      previewUrl: item.spMatch?.previewUrl || item.itunesCheck?.previewUrl || item.cand?.previewUrl || '',
      youtubeUrl: item.ytVerified.youtubeUrl,
      spotifyUrl: item.spMatch?.spotifyUrl || ''
    };

    const mappedTrack = mapEnrichmentToCuratorValues({
      layer1,
      geminiRaw: gemRaw,
      allowed: allowedOptions
    });
    if (gemRaw?.discoveryReason) {
      mappedTrack.discoveryReason = String(gemRaw.discoveryReason).trim();
    }
    if (item.lyricsInstrumental && mappedTrack.vocalType !== 'Instrumental') {
      mappedTrack.vocalType = 'Instrumental';
      mappedTrack.vocals = '';
      if (allowedOptions.language.includes('Instrumental')) mappedTrack.language = ['Instrumental'];
    }

    if (
      mappedTrack.moodVerdict !== 'happy_wedding_safe' ||
      mappedTrack.sadWarning === true ||
      mappedTrack.cautionWarning === true
    ) {
      droppedSadCount += 1;
      continue;
    }

    const row = buildDiscoveryQueueRow({
      todayUtc,
      resolvedTitle: item.resolvedTitle,
      resolvedArtist: item.resolvedArtist,
      spMatch: item.spMatch,
      ytVerified: item.ytVerified,
      resolvedReleaseDate: item.resolvedReleaseDate,
      enrichRes: {
        confidence: item.spotifyMatched && gemRaw ? 'verified' : 'spot_check',
        tierUsed: gemRaw ? geminiTierUsed : 'free',
        estimatedCostInr: perTrackCostInr,
        track: mappedTrack
      },
      cand: item.cand
    });

    const insertRes = await supabaseRest(supabaseUrl, serviceKey, 'discovery_queue', {
      method: 'POST',
      body: row,
      prefer: 'resolution=ignore-duplicates,return=representation'
    });
    if (!insertRes.ok) {
      failedCount += 1;
      if (!firstInsertError) {
        firstInsertError = insertRes.data?.message || insertRes.rawText || `Insert HTTP ${insertRes.status}`;
      }
      continue;
    }
    const savedRow = Array.isArray(insertRes.data) ? insertRes.data[0] : null;
    if (savedRow) {
      insertedRows.push({
        ...savedRow,
        spotify_url: savedRow.spotify_url || null,
        spotifyMatched: Boolean(savedRow.spotify_url)
      });
    } else {
      skippedDuplicateCount += 1;
    }
  }

  const elapsedMs = Date.now() - startedAt;
  stageTimings.totalMs = elapsedMs;
  const skippedUnverifiedYoutubeCount = youtubeMiss + oembedFail + clipShort;
  const funnel = {
    proposed: proposedTotalCount,
    dup: skippedDuplicateCount,
    spotify429,
    spotifyError,
    spotifyMiss,
    tooOld: skippedStaleCount,
    youtubeMiss,
    oembedFail,
    clipShort,
    moodRejected: droppedSadCount,
    enrichError: failedCount,
    queued: insertedRows.length
  };

  if (insertedRows.length === 0 && firstInsertError) {
    return jsonResponse(
      {
        ok: false,
        error: `Daily Discovery insert failed: ${firstInsertError}`,
        timedOut,
        sources: sourceStats,
        ...funnel,
        funnel,
        timings: stageTimings,
        elapsedMs,
        elapsedSec: Math.round((elapsedMs / 1000) * 100) / 100
      },
      500
    );
  }

  return jsonResponse({
    ok: true,
    skipped: false,
    batchDate: todayUtc,
    elapsedMs,
    elapsedSec: Math.round((elapsedMs / 1000) * 100) / 100,
    sources: sourceStats,
    proposedCount: proposedTotalCount,
    insertedCount: insertedRows.length,
    droppedSadCount,
    skippedStaleCount,
    skippedUnverifiedSpotifyCount: spotifyMiss,
    skippedUnverifiedYoutubeCount,
    skippedDuplicateCount,
    failedCount,
    timedOut,
    error: null,
    ...funnel,
    funnel,
    timings: stageTimings,
    totalEstimatedCostInr: Math.round(totalCostInr * 100) / 100,
    items: insertedRows
  });
}

export async function GET(request) {
  return handleDiscoveryRun(request);
}

export async function POST(request) {
  return handleDiscoveryRun(request);
}
