import crypto from 'node:crypto';
import {
  ALLOWED_CURATOR_OPTIONS,
  GEMINI_FALLBACK_MODEL,
  GEMINI_PRIMARY_MODEL,
  cleanRawTrackTitleAndArtist,
  cleanSpotifyTrackTitle,
  detectTrackVariantKind,
  enrichTrackMetadata,
  estimateGeminiCostInr,
  extractFilmContextFromAlbumOrHint,
  extractFilmNameFromAlbumOrHint,
  extractJsonObjectFromText,
  extractYouTubeId,
  fetchYouTubeWatchContext,
  formatArtistsPipe,
  isShortOrClipVideo,
  lookupMusicBrainzEarliestRelease,
  lookupSoundtrackFilmReleaseYear,
  lookupSpotifyTrackDirect,
  resolveEarliestReleaseDate,
  searchItunesSong,
  searchYouTubeVideoUrl
} from '../_lib/enrichTrack.js';

export const maxDuration = 300;

const TARGET_QUEUE_COUNT = 10;
const SECOND_PASS_THRESHOLD = 6;
const MAX_CANDIDATES_TO_PROCESS = 28;
const ENRICH_CONCURRENCY = 3;
const FRESH_WINDOW_DAYS = 60; // ~2 months window balances true freshness with distributor/Spotify/YT indexing lag
const HARD_BUDGET_MS = 160_000; // Leave generous buffer before Vercel 300s / client 240s limits
const SECOND_PASS_BUDGET_MS = 85_000;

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

  // Reject reactions / tutorials / karaoke / slowed / ringtones unless in the official track title itself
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
    // Very short single-word titles require exact word boundary + artist alignment
    const reShort = new RegExp(`(?:^|\\s)${tClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
    return reShort.test(ytClean) && artistOk;
  }

  if (ytClean.includes(tClean)) return true;

  const titleTokens = tClean.split(' ').filter((w) => w.length >= 2);
  if (!titleTokens.length) return false;
  const matched = titleTokens.filter((tok) => ytClean.includes(tok)).length;
  return matched / titleTokens.length >= 0.75 && (titleTokens.length >= 2 || artistOk);
}

async function fetchJsonBrief(url, options = {}, timeoutMs = 2800) {
  const useAbortTimeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function';
  const controller = useAbortTimeout ? null : new AbortController();
  const timer = useAbortTimeout ? null : setTimeout(() => controller.abort(), timeoutMs);
  const signal = useAbortTimeout ? AbortSignal.timeout(timeoutMs) : controller.signal;
  try {
    const res = await fetch(url, { ...options, signal });
    const rawText = await res.text().catch(() => '');
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, rawText };
  } catch {
    return { ok: false, status: 0, data: null, rawText: '' };
  } finally {
    if (timer) clearTimeout(timer);
  }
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
  const res = await fetchJsonBrief(oembedUrl, { headers: { Accept: 'application/json' } }, 2500);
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

export async function verifyYouTubeWatchOembed(
  videoId = '',
  trackTitle = '',
  primaryArtist = '',
  opts = {}
) {
  const res = await verifyYouTubeWatchOembedDetailed(videoId, trackTitle, primaryArtist, opts);
  return res?.ok ? res : null;
}

async function resolveVerifiedYouTubeWatchUrl({ title = '', artist = '', primaryArtist = '', apiKey = '' }) {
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

  // 1. Official YouTube Data API v3 search (embeddable videos only, maxResults=5)
  if (process.env.YOUTUBE_API_KEY) {
    const q = leadArtist ? `"${cleanTitle}" ${leadArtist}` : cleanTitle;
    const ytApiRes = await fetchJsonBrief(
      `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=5&q=${encodeURIComponent(q)}&key=${encodeURIComponent(process.env.YOUTUBE_API_KEY)}`,
      {},
      2800
    );
    const items = Array.isArray(ytApiRes.data?.items) ? ytApiRes.data.items : [];
    for (const it of items) {
      if (/#shorts\b/i.test(it?.snippet?.title || '')) continue;
      pushCandidateUrlOrId(it?.id?.videoId || '');
    }
  }

  // 2. YouTube Innertube web search (collect multiple watch candidates; skip Shorts blocks)
  const ytQuery = leadArtist ? `${cleanTitle} ${leadArtist} official audio` : cleanTitle;
  const innertubeRes = await fetchJsonBrief(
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

  // 3. Shared helper fallback if empty so far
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

  // 4. Last-resort Gemini Google Search restricted strictly to site:youtube.com/watch?v=
  if (apiKey) {
    const searchPrompt = [
      `Find the official YouTube watch URL (site:youtube.com/watch?v=) for the song "${cleanTitle}" by "${leadArtist || artist}".`,
      'Return ONLY full https://www.youtube.com/watch?v=<ID> URLs (NEVER youtube.com/shorts/).',
      'Query: site:youtube.com/watch?v= "' + cleanTitle + '" "' + (leadArtist || artist) + '"'
    ].join('\n');
    const gemRes = await fetchJsonBrief(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_PRIMARY_MODEL)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: searchPrompt }] }],
          tools: [{ google_search: {} }],
          generationConfig: { temperature: 0.1 }
        })
      },
      6500
    );
    const gemIds = [];
    const txt = gemRes.data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || '').join(' ') || '';
    const chunks = gemRes.data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const combined = `${txt} ${chunks.map((c) => `${c?.web?.uri || ''} ${c?.web?.title || ''}`).join(' ')}`;
    for (const m of combined.matchAll(/https?:\/\/(?:www\.|m\.)?youtube\.com\/watch\?(?:[^&\s"'<>]+&)*v=([A-Za-z0-9_-]{11})/gi)) {
      if (!seenIds.has(m[1])) {
        seenIds.add(m[1]);
        gemIds.push(m[1]);
      }
    }
    for (const vid of gemIds.slice(0, 4)) {
      const verified = await verifyYouTubeWatchOembedDetailed(vid, cleanTitle, leadArtist);
      if (verified?.ok) return verified;
      if (verified?.reason === 'clip_short') sawShort = true;
      else if (verified?.reason === 'oembed_fail') sawOembedFail = true;
    }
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
  // Allow +2 UTC days so brand-new timezone drops / staggered midnight releases aren't rejected as future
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
    const isPrevMonthJanWrap = curMonth === 1 && yr === curYear - 1 && mo === 12;
    return (yr === curYear && (mo === curMonth || mo === curMonth - 1)) || isPrevMonthJanWrap;
  }

  if (prec === 'year' || /^\d{4}$/.test(raw)) {
    const yr = Number(raw.slice(0, 4));
    return Number.isFinite(yr) && yr >= curYear && yr <= curYear + 1;
  }

  return false;
}

export const isWithinSevenDayWindow = isWithinFreshnessWindow;

const DISCOVERY_LANES = [
  {
    id: 'hindi_indie_romantic',
    label: 'Hindi Indie / Romantic',
    focus: 'modern Hindi indie acoustic, soulful heartfelt romantic songs, and fresh non-cliché Hindi wedding film gems'
  },
  {
    id: 'marathi',
    label: 'Marathi',
    focus: 'modern Marathi romantic songs, contemporary Marathi indie tracks, and uplifting Marathi Haldi/Sangeet celebrations'
  },
  {
    id: 'english_indie',
    label: 'English Indie',
    focus: 'warm English indie-folk, acoustic pop, dreamy modern love songs, and joyful indie celebration tracks'
  },
  {
    id: 'south_indian',
    label: 'South Indian (Tamil / Telugu / Malayalam)',
    focus: 'modern Tamil, Telugu, and Malayalam melodic love songs, joyful celebrations, and soulful indie/film gems'
  }
];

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

function getRotatedLanes(dateObj = new Date()) {
  const startOfYear = Date.UTC(dateObj.getUTCFullYear(), 0, 1);
  const dayOfYear = Math.floor((dateObj.getTime() - startOfYear) / 86_400_000);
  const shift = dayOfYear % DISCOVERY_LANES.length;
  return [...DISCOVERY_LANES.slice(shift), ...DISCOVERY_LANES.slice(0, shift)];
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
    length: spMatch?.duration || t.duration || '',
    primary_url: canonicalYtUrl,
    youtube_url: canonicalYtUrl,
    spotify_url: spMatch?.spotifyUrl || '',
    preview_url: t.previewUrl || enrichRes?.previewUrl || spMatch?.previewUrl || '',
    suggested_event: Array.isArray(t.events) ? t.events : [],
    feel_mood: Array.isArray(t.feels) ? t.feels : [],
    genre: Array.isArray(t.genres) ? t.genres : [],
    pace_tempo: t.pace || '',
    era: t.era || spMatch?.era || '',
    release_date: resolvedReleaseDate,
    vocals: t.vocals || '',
    lyrics_instrumental: t.vocalType || '',
    instrument: Array.isArray(t.instruments) ? t.instruments : [],
    type_of_wedding: t.catalogStyle || 'both',
    hidden_keywords: Array.isArray(t.hiddenKeywords) ? t.hiddenKeywords : [],
    confidence: enrichRes?.confidence || 'spot_check',
    tier_used: enrichRes?.tierUsed || 'paid',
    estimated_cost_inr: Number(enrichRes?.estimatedCostInr || 0),
    discovery_reason: cand.discoveryReason || '',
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

  // Otherwise validate authenticated Supabase JWT belonging to an admin or curator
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

function parseCandidateArray(rawText = '') {
  const txt = String(rawText || '').trim();
  if (!txt) return [];
  const parsedObj = extractJsonObjectFromText(txt);
  if (Array.isArray(parsedObj)) return parsedObj;
  if (parsedObj && Array.isArray(parsedObj.candidates)) return parsedObj.candidates;
  if (parsedObj && Array.isArray(parsedObj.tracks)) return parsedObj.tracks;

  const startArr = txt.indexOf('[');
  const endArr = txt.lastIndexOf(']');
  if (startArr >= 0 && endArr > startArr) {
    try {
      const arr = JSON.parse(txt.slice(startArr, endArr + 1));
      if (Array.isArray(arr)) return arr;
    } catch {
      // ignore
    }
  }
  return [];
}

async function proposeFreshDiscoveryCandidates({
  apiKey,
  rotatedLanes,
  existingTitlesSample = [],
  now = new Date(),
  countHint = 28,
  passNote = ''
}) {
  const leadLane = rotatedLanes[0];
  const windowEnd = now.toISOString().slice(0, 10);
  const windowStart = new Date(now.getTime() - FRESH_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const recentWindowStart = new Date(now.getTime() - 21 * 86_400_000).toISOString().slice(0, 10);
  const curYear = now.getUTCFullYear();
  const prompt = [
    `You are a music curator discovering fresh wedding-appropriate songs released in the PAST 2–6 WEEKS (prioritizing ${recentWindowStart}..${windowEnd}, and extending up to ${windowStart}..${windowEnd} across late ${curYear}).`,
    `Today's date: ${windowEnd}. Lead spotlight lane: ${leadLane.label} (${leadLane.focus}).`,
    `Use Google Search grounding to find brand-new singles, soundtrack songs, and independent releases across these 4 lanes (propose ${countHint} candidates total, balancing ~8–10 from lead lane and ~5–6 from each other lane):`,
    ...rotatedLanes.map((l, idx) => `${idx + 1}. ${l.label}: ${l.focus}`),
    passNote ? `\nSECOND-PASS FOCUS: ${passNote}` : '',
    '',
    'OFFICIAL RELEASE DATE VERIFICATION (GOOGLE SEARCH GROUNDING):',
    `- Verify each track's ORIGINAL official release date via Google Search on Apple Music, Genius, MusicBrainz, Spotify, or official artist/label announcements (${windowStart} to ${windowEnd}, late ${curYear}).`,
    `- NEVER rely on YouTube video/lyric upload dates, compilations, deluxe reissues, cover versions, lo-fi/slowed versions, or old catalog classics re-uploaded recently.`,
    '- Return the verified official `releaseDate` (YYYY-MM-DD when available, else YYYY-MM) for every track.',
    '',
    'STRICT MOOD & CONTENT RULES:',
    '- ONLY suggest positive, joyful, warm romantic, celebratory, or uplifting couple/family/occasion songs.',
    '- STRICTLY REJECT any song centered on longing, missing someone, pining, heartbreak, breakup, unrequited love, sorrow, or bittersweet separation (no "missing you", "lost love", or melancholic longing tracks).',
    existingTitlesSample.length
      ? `- Exclude these already-known or already-tried tracks: ${existingTitlesSample.slice(0, 80).join(', ')}`
      : '',
    '',
    'Return ONLY JSON matching the schema.'
  ]
    .filter(Boolean)
    .join('\n');

  const proposalSchema = {
    type: 'OBJECT',
    properties: {
      candidates: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            title: { type: 'STRING' },
            artist: { type: 'STRING' },
            lane: { type: 'STRING' },
            releaseDate: { type: 'STRING' },
            discoveryReason: { type: 'STRING' }
          },
          required: ['title', 'artist', 'lane', 'discoveryReason']
        }
      }
    },
    required: ['candidates']
  };

  let accIn = 0;
  let accOut = 0;
  let accGround = 0;

  const invokeProposal = async (modelName, { grounding = false, structured = true, timeoutMs = 24_000 } = {}) => {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const payload = {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: structured
          ? {
              temperature: 0.4,
              responseMimeType: 'application/json',
              responseSchema: proposalSchema
            }
          : { temperature: 0.4 }
      };
      if (grounding) payload.tools = [{ google_search: {} }];

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const data = await res.json().catch(() => null);
      accIn += Number(data?.usageMetadata?.promptTokenCount || 0);
      accOut += Number(data?.usageMetadata?.candidatesTokenCount || 0);
      if (res.ok && grounding) accGround += 1;

      if (!res.ok) {
        return { ok: false, status: res.status, error: `HTTP ${res.status}: ${data?.error?.message || 'Request failed'}` };
      }
      const rawText = data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || '').join('') || '';
      const candidates = parseCandidateArray(rawText);
      if (candidates.length > 0) {
        return { ok: true, candidates };
      }
      return { ok: false, status: res.status, error: 'Proposal returned 0 parsed candidates.' };
    } catch (err) {
      const isAbort = err?.name === 'AbortError' || /abort/i.test(err?.message || '');
      return {
        ok: false,
        status: 0,
        error: isAbort ? `Timed out after ${Math.round(timeoutMs / 1000)}s` : err?.message || 'Network error'
      };
    } finally {
      clearTimeout(timer);
    }
  };

  // 1. Primary: gemini-3.8-flash with google_search + structured schema (35s cap for 7-day web search)
  let attempt = await invokeProposal(GEMINI_PRIMARY_MODEL, { grounding: true, structured: true, timeoutMs: 35_000 });
  if (!attempt.ok && attempt.status === 400) {
    attempt = await invokeProposal(GEMINI_PRIMARY_MODEL, { grounding: true, structured: false, timeoutMs: 28_000 });
  }
  // 2. Fast fallback if search tool stalled: gemini-3.8-flash structured without search (15s) -> flash-lite (12s)
  if (!attempt.ok) {
    attempt = await invokeProposal(GEMINI_PRIMARY_MODEL, { grounding: false, structured: true, timeoutMs: 15_000 });
  }
  if (!attempt.ok) {
    attempt = await invokeProposal(GEMINI_FALLBACK_MODEL, { grounding: false, structured: true, timeoutMs: 12_000 });
  }

  if (attempt.ok) {
    return {
      ok: true,
      candidates: attempt.candidates,
      inputTokens: accIn,
      outputTokens: accOut,
      groundingCalls: accGround
    };
  }
  return {
    ok: false,
    error: `Gemini discovery proposal failed: ${attempt.error || 'Unknown error'}`,
    candidates: [],
    inputTokens: accIn,
    outputTokens: accOut,
    groundingCalls: accGround
  };
}

async function handleDiscoveryRun(request) {
  const startedAt = Date.now();
  const supabaseUrl = (process.env.SUPABASE_URL || 'https://auth.wedhubhq.com').trim().replace(/\/+$/, '');
  const publishableKey = String(process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const paidApiKey = String(process.env.GEMINI_API_KEY_PAID || '').trim();

  const auth = await authenticateRequest(request, supabaseUrl, publishableKey, serviceKey);
  if (!auth.ok) {
    return jsonResponse({ ok: false, error: 'Unauthorized' }, 401);
  }

  if (!serviceKey) {
    return jsonResponse({ ok: false, error: 'Missing SUPABASE_SERVICE_ROLE_KEY configuration.' }, 500);
  }
  if (!paidApiKey) {
    return jsonResponse({ ok: false, error: 'Missing GEMINI_API_KEY_PAID configuration.' }, 500);
  }

  const reqUrl = new URL(request.url);
  let reqBody = {};
  if (request.method === 'POST') {
    reqBody = await request.json().catch(() => ({})) || {};
  }
  const force =
    auth.mode === 'curator' &&
    (reqUrl.searchParams.get('force') === 'true' || reqBody?.force === true);

  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);

  // Idempotency guard against duplicate automatic Vercel cron deliveries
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

  // Load deduplication corpus & live taxonomies concurrently
  const [tracksRes, queueRes, allowedOptions] = await Promise.all([
    supabaseRest(supabaseUrl, serviceKey, 'tracks?select=title,artist,spotify_url,youtube_url,url'),
    supabaseRest(supabaseUrl, serviceKey, 'discovery_queue?select=title,artist,spotify_url,youtube_url,primary_url,status'),
    buildLiveAllowedOptionsFromDb(supabaseUrl, serviceKey)
  ]);

  const dedupCorpus = buildDedupCorpus(tracksRes.ok ? tracksRes.data : [], queueRes.ok ? queueRes.data : []);
  const { seenSpotifyIds, seenYoutubeIds, seenTitleArtist, existingTitlesSample } = dedupCorpus;

  const rotatedLanes = getRotatedLanes(now);
  const proposal = await proposeFreshDiscoveryCandidates({
    apiKey: paidApiKey,
    rotatedLanes,
    existingTitlesSample,
    now,
    countHint: 24
  });
  if (!proposal.ok || !proposal.candidates.length) {
    return jsonResponse(
      {
        ok: false,
        error: proposal.error || 'Discovery proposal returned zero candidates.'
      },
      502
    );
  }

  let totalCostInr = estimateGeminiCostInr({
    tierUsed: 'paid',
    inputTokens: proposal.inputTokens,
    outputTokens: proposal.outputTokens,
    groundingCalls: proposal.groundingCalls
  });

  const insertedRows = [];
  let pendingInsertSlots = 0;
  let droppedSadCount = 0;
  let skippedDuplicateCount = 0;
  let skippedStaleCount = 0;
  let skippedUnverifiedSpotifyCount = 0;
  let youtubeMiss = 0;
  let oembedFail = 0;
  let clipShort = 0;
  let failedCount = 0;
  let timedOut = false;
  let firstInsertError = '';
  const stageTimings = {
    ytMs: 0,
    spotifyMs: 0,
    itunesMs: 0,
    mbMs: 0,
    wikiMs: 0,
    lyricsMs: 0,
    geminiMs: 0,
    totalMs: 0
  };

  const proposedBatchKeys = new Set();
  const deduplicateProposalBatch = (candidatesList = []) => {
    const out = [];
    for (const item of candidatesList) {
      const cleanPair = cleanRawTrackTitleAndArtist(item?.title || '', item?.artist || '');
      const t = cleanPair.title || String(item?.title || '').trim();
      const a = cleanPair.artist || String(item?.artist || '').trim();
      if (!t || !a) continue;
      if (!existingTitlesSample.includes(t)) existingTitlesSample.push(t);
      const key = normTitleArtistKey(t, a);
      if (key && (seenTitleArtist.has(key) || proposedBatchKeys.has(key))) {
        skippedDuplicateCount += 1;
        continue;
      }
      if (key) proposedBatchKeys.add(key);
      out.push({
        title: t,
        artist: a,
        primaryArtist: cleanPair.primaryArtist || a.split(' | ')[0].trim(),
        lane: String(item?.lane || rotatedLanes[0].label).trim(),
        releaseDate: String(item?.releaseDate || '').trim(),
        discoveryReason: String(item?.discoveryReason || '').trim()
      });
      if (out.length >= MAX_CANDIDATES_TO_PROCESS) break;
    }
    return out;
  };

  let proposedTotalCount = proposal.candidates.length;
  const uniqueProposals = deduplicateProposalBatch(proposal.candidates);

  const isOverBudget = () => Date.now() - startedAt >= HARD_BUDGET_MS;

  const processAndInsertCandidate = async (cand) => {
    if (!cand || insertedRows.length + pendingInsertSlots >= TARGET_QUEUE_COUNT) return;
    if (isOverBudget()) {
      timedOut = true;
      return;
    }
    try {
      // Pre-enrichment longing/sad screen before hitting Spotify/Gemini
      if (isSadOrLongingCandidate(cand)) {
        droppedSadCount += 1;
        return;
      }

      // If Gemini reported a structured older releaseDate, drop before calling Spotify/enrich
      const candReportedDate = String(cand.releaseDate || '').trim();
      if (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(candReportedDate) && !isWithinFreshnessWindow(candReportedDate, '', now)) {
        skippedStaleCount += 1;
        return;
      }

      // 1. Verify on Spotify first (require high-confidence title + artist match; discard unverified LLM tracks)
      const spT0 = Date.now();
      const spMatch = await lookupSpotifyTrackDirect({
        title: cand.title,
        artist: cand.artist,
        primaryArtist: cand.primaryArtist,
        requireStrongMatch: true
      }).catch(() => null);
      stageTimings.spotifyMs += Date.now() - spT0;

      if (!spMatch || !spMatch.spotifyUrl || !spMatch.trackName) {
        skippedUnverifiedSpotifyCount += 1;
        return;
      }

      // 2a. Check Spotify primary release date FIRST; skip iTunes/MB/Wiki if already stale
      const primaryOk = isWithinFreshnessWindow(spMatch.releaseDate, spMatch.releaseDatePrecision, now);
      if (!primaryOk) {
        skippedStaleCount += 1;
        return;
      }

      const spId = extractSpotifyTrackId(spMatch.spotifyUrl);
      const resolvedTitle = spMatch.trackName;
      const resolvedArtist = spMatch.formattedArtist || formatArtistsPipe(cand.artist);
      const resolvedPrimaryArtist = spMatch.primaryArtist || cand.primaryArtist || resolvedArtist.split(' | ')[0] || '';
      const variantKind = detectTrackVariantKind(resolvedTitle);
      const filmCtx = extractFilmContextFromAlbumOrHint({ album: spMatch.album || '', title: resolvedTitle });

      const itT0 = Date.now();
      const itunesCheck = await searchItunesSong(resolvedTitle, resolvedPrimaryArtist, {
        targetDurationSec: spMatch.durationMs ? Math.round(spMatch.durationMs / 1000) : 0,
        timeoutMs: 2600,
        fastMode: true
      }).catch(() => null);
      stageTimings.itunesMs += Date.now() - itT0;

      const itunesDate = itunesCheck?.earliestReleaseDate || itunesCheck?.releaseDate || '';
      if (itunesDate && !isWithinFreshnessWindow(itunesDate, '', now)) {
        skippedStaleCount += 1;
        return;
      }

      // 2b. Gate deep MusicBrainz + Wikipedia lookups ONLY when Spotify + iTunes look recent enough to survive freshness
      let mbDate = '';
      let filmYear = '';
      const mbWikiT0 = Date.now();
      const [mbSettled, wikiSettled] = await Promise.race([
        Promise.allSettled([
          lookupMusicBrainzEarliestRelease(resolvedTitle, resolvedPrimaryArtist, {
            variantKind,
            timeoutMs: 2400
          }),
          !variantKind && filmCtx.filmName
            ? lookupSoundtrackFilmReleaseYear(filmCtx.filmName, {
                artistContext: [resolvedArtist, resolvedPrimaryArtist],
                explicitSoundtrack: filmCtx.explicitSoundtrack,
                timeoutMs: 2400
              })
            : Promise.resolve('')
        ]),
        new Promise((resolve) =>
          setTimeout(() => resolve([{ status: 'fulfilled', value: '' }, { status: 'fulfilled', value: '' }]), 3000)
        )
      ]);
      const mbWikiElapsed = Date.now() - mbWikiT0;
      stageTimings.mbMs += mbWikiElapsed;
      if (!variantKind && filmCtx.filmName) stageTimings.wikiMs += mbWikiElapsed;
      mbDate = mbSettled?.status === 'fulfilled' ? mbSettled.value || '' : '';
      filmYear = wikiSettled?.status === 'fulfilled' ? wikiSettled.value || '' : '';

      const resolvedReleaseDate =
        resolveEarliestReleaseDate({
          spotify: spMatch,
          itunes: itunesCheck,
          musicbrainzDate: mbDate,
          filmYear,
          variantKind
        }) ||
        (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(candReportedDate) ? candReportedDate : '');

      const earliestOk = resolvedReleaseDate
        ? isWithinFreshnessWindow(resolvedReleaseDate, '', now)
        : primaryOk;
      if (!earliestOk) {
        skippedStaleCount += 1;
        return;
      }

      const resolvedKey = normTitleArtistKey(resolvedTitle, resolvedArtist);
      if (isCatalogDuplicate(dedupCorpus, { spotifyUrl: spMatch.spotifyUrl, title: resolvedTitle, artist: resolvedArtist })) {
        skippedDuplicateCount += 1;
        return;
      }

      // 3. Resolve & oEmbed-verify real YouTube watch URL (no /shorts/, <90s rejected, 200 OK + title match)
      const ytT0 = Date.now();
      const ytVerified = await resolveVerifiedYouTubeWatchUrl({
        title: resolvedTitle,
        artist: resolvedArtist,
        primaryArtist: resolvedPrimaryArtist,
        apiKey: paidApiKey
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
      if (spId) seenSpotifyIds.add(spId);
      if (ytId) seenYoutubeIds.add(ytId);
      if (resolvedKey) seenTitleArtist.add(resolvedKey);

      if (isOverBudget()) {
        timedOut = true;
        return;
      }

      // Pass preResolved Spotify/iTunes/releaseDate/ytWatch so enrichTrackMetadata skips duplicate fetches
      const enrichRes = await enrichTrackMetadata(
        {
          url: ytVerified.youtubeUrl,
          youtubeUrl: ytVerified.youtubeUrl,
          spotifyUrl: spMatch.spotifyUrl,
          title: resolvedTitle,
          artist: resolvedArtist,
          duration: spMatch.duration || '',
          era: spMatch.era || (resolvedReleaseDate ? 'Modern' : '')
        },
        {
          allowedOptions,
          bypassCache: true,
          deepReleaseDateCheck: false,
          preResolved: {
            spotifyMatch: spMatch,
            itunes: itunesCheck,
            releaseDate: resolvedReleaseDate,
            ytWatch: ytVerified.ytWatch || null
          },
          tier: 'paid'
        }
      );

      if (enrichRes?.timings) {
        stageTimings.lyricsMs += Number(enrichRes.timings.lyricsMs || 0);
        stageTimings.geminiMs += Number(enrichRes.timings.geminiMs || 0);
      }
      totalCostInr += Number(enrichRes?.estimatedCostInr || 0);

      // Automatically drop any sad / breakup / pleading / conflict-heavy song from entering the queue
      const enrichMoodVerdict = String(enrichRes?.moodVerdict || enrichRes?.track?.moodVerdict || '');
      if (
        enrichRes?.sadWarning === true ||
        enrichRes?.cautionWarning === true ||
        enrichRes?.confidence === 'sad_lyrics' ||
        enrichRes?.track?.sadWarning === true ||
        enrichMoodVerdict === 'reject_sad_breakup' ||
        enrichMoodVerdict === 'caution_mixed_tone'
      ) {
        droppedSadCount += 1;
        return;
      }

      if (insertedRows.length + pendingInsertSlots >= TARGET_QUEUE_COUNT) return;
      pendingInsertSlots += 1;

      const row = buildDiscoveryQueueRow({
        todayUtc,
        resolvedTitle,
        resolvedArtist,
        spMatch,
        ytVerified,
        resolvedReleaseDate,
        enrichRes,
        cand
      });

      // Insert immediately as each track completes so partial progress is never lost
      let insertRes;
      try {
        insertRes = await supabaseRest(supabaseUrl, serviceKey, 'discovery_queue', {
          method: 'POST',
          body: row,
          prefer: 'resolution=ignore-duplicates,return=representation'
        });
      } finally {
        pendingInsertSlots = Math.max(0, pendingInsertSlots - 1);
      }

      if (!insertRes.ok) {
        failedCount += 1;
        if (!firstInsertError) {
          firstInsertError = insertRes.data?.message || insertRes.rawText || `Insert HTTP ${insertRes.status}`;
        }
        return;
      }

      const savedRow = Array.isArray(insertRes.data) ? insertRes.data[0] : null;
      if (savedRow && insertedRows.length < TARGET_QUEUE_COUNT) {
        insertedRows.push(savedRow);
      } else if (!savedRow) {
        skippedDuplicateCount += 1;
      }
    } catch (err) {
      failedCount += 1;
      if (!firstInsertError) {
        firstInsertError = err?.message || 'Track enrichment error';
      }
    }
  };

  for (let start = 0; start < uniqueProposals.length && insertedRows.length < TARGET_QUEUE_COUNT; start += ENRICH_CONCURRENCY) {
    if (isOverBudget()) {
      timedOut = true;
      break;
    }
    const wave = uniqueProposals.slice(start, start + ENRICH_CONCURRENCY);
    await Promise.allSettled(wave.map((cand) => processAndInsertCandidate(cand)));
  }

  // Second pass if Pass 1 left fewer than SECOND_PASS_THRESHOLD queued tracks and within elapsed budget
  let ranSecondPass = false;
  if (insertedRows.length < SECOND_PASS_THRESHOLD && Date.now() - startedAt < SECOND_PASS_BUDGET_MS) {
    ranSecondPass = true;
    const secondPass = await proposeFreshDiscoveryCandidates({
      apiKey: paidApiKey,
      rotatedLanes,
      existingTitlesSample,
      now,
      countHint: 22,
      passNote: `First pass yielded only ${insertedRows.length} track(s). Find additional verified late-${now.getUTCFullYear()} singles & indie/soundtrack releases from the past 2–6 weeks across regional Hindi indie, Marathi, English indie, and Tamil/Telugu/Malayalam.`
    });
    if (secondPass.ok && Array.isArray(secondPass.candidates) && secondPass.candidates.length) {
      proposedTotalCount += secondPass.candidates.length;
      totalCostInr += estimateGeminiCostInr({
        tierUsed: 'paid',
        inputTokens: secondPass.inputTokens,
        outputTokens: secondPass.outputTokens,
        groundingCalls: secondPass.groundingCalls
      });
      const secondBatch = deduplicateProposalBatch(secondPass.candidates);
      for (let start = 0; start < secondBatch.length && insertedRows.length < TARGET_QUEUE_COUNT; start += ENRICH_CONCURRENCY) {
        if (isOverBudget()) {
          timedOut = true;
          break;
        }
        const wave = secondBatch.slice(start, start + ENRICH_CONCURRENCY);
        await Promise.allSettled(wave.map((cand) => processAndInsertCandidate(cand)));
      }
    }
  } else if (insertedRows.length < TARGET_QUEUE_COUNT && isOverBudget()) {
    timedOut = true;
  }

  const elapsedMs = Date.now() - startedAt;
  stageTimings.totalMs = elapsedMs;
  const skippedUnverifiedYoutubeCount = youtubeMiss + oembedFail + clipShort;
  const funnel = {
    proposed: proposedTotalCount,
    dup: skippedDuplicateCount,
    spotifyMiss: skippedUnverifiedSpotifyCount,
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
        error: `Daily Discovery enrichment/insert failed: ${firstInsertError}`,
        timedOut,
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
    rotatedLanes: rotatedLanes.map((l) => l.label),
    proposedCount: proposedTotalCount,
    ranSecondPass,
    insertedCount: insertedRows.length,
    droppedSadCount,
    skippedStaleCount,
    skippedUnverifiedSpotifyCount,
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
