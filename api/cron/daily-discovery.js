import crypto from 'node:crypto';
import {
  ALLOWED_CURATOR_OPTIONS,
  GEMINI_FALLBACK_MODEL,
  GEMINI_PRIMARY_MODEL,
  cleanRawTrackTitleAndArtist,
  enrichTrackMetadata,
  estimateGeminiCostInr,
  extractJsonObjectFromText,
  extractYouTubeId,
  formatArtistsPipe,
  lookupSpotifyTrackDirect,
  searchYouTubeVideoUrl
} from '../_lib/enrichTrack.js';

export const maxDuration = 300;

const TARGET_QUEUE_COUNT = 10;
const SECOND_PASS_THRESHOLD = 8;
const MAX_CANDIDATES_TO_PROCESS = 28;
const ENRICH_CONCURRENCY = 4;
const FRESH_WINDOW_DAYS = 24; // ~3 weeks recent release window + slight indexing margin

const LONGING_OR_SAD_REGEX = /\b(?:heartbreak|breakup|broken\s*heart|longing|missing\s+you|miss\s+you|lost\s+love|unrequited|sorrow|melanchol(?:y|ic)|grief|betrayal|separation|tears|lonely|loneliness|farewell\s+to\s+love|pain\s+of\s+love|sad\s+song|bewafa|judai|dard|tanhai|alvida|yaad\s+aati)\b/i;

export function isSadOrLongingCandidate(cand = {}) {
  const txt = `${cand.title || ''} ${cand.discoveryReason || cand.reason || ''}`.trim();
  return Boolean(txt && LONGING_OR_SAD_REGEX.test(txt));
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

function normTitleArtistKey(title = '', artist = '') {
  const t = normStr(title);
  const firstArtist = String(artist || '').split(/\s*\|\s*|,/)[0] || '';
  const a = normStr(firstArtist);
  return t && a ? `${t}::${a}` : '';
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
  const windowStart = new Date(now.getTime() - 21 * 86_400_000).toISOString().slice(0, 10);
  const sevenDayStart = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  const curYear = now.getUTCFullYear();
  const prompt = [
    `You are a music curator discovering fresh wedding-appropriate songs released in the PAST 1–3 WEEKS (prioritizing ${sevenDayStart}..${windowEnd}, and extending cleanly across ${windowStart}..${windowEnd} / late ${curYear}).`,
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

    for (const u of [row.spotify_url, row.youtube_url, row[urlField]]) {
      const spId = extractSpotifyTrackId(u);
      if (spId) seenSpotifyIds.add(spId);
      const ytId = extractYouTubeId(u);
      if (ytId) seenYoutubeIds.add(ytId);
    }
  };

  if (tracksRes.ok && Array.isArray(tracksRes.data)) {
    tracksRes.data.forEach((r) => registerSeen(r, 'url'));
  }
  if (queueRes.ok && Array.isArray(queueRes.data)) {
    queueRes.data.forEach((r) => registerSeen(r, 'primary_url'));
  }

  const rotatedLanes = getRotatedLanes(now);
  const proposal = await proposeFreshDiscoveryCandidates({
    apiKey: paidApiKey,
    rotatedLanes,
    existingTitlesSample,
    now,
    countHint: 28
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

  const deduplicateProposalBatch = (candidatesList = []) => {
    const out = [];
    for (const item of candidatesList) {
      const cleanPair = cleanRawTrackTitleAndArtist(item?.title || '', item?.artist || '');
      const t = cleanPair.title || String(item?.title || '').trim();
      const a = cleanPair.artist || String(item?.artist || '').trim();
      if (!t || !a) continue;
      if (!existingTitlesSample.includes(t)) existingTitlesSample.push(t);
      const key = normTitleArtistKey(t, a);
      if (key && seenTitleArtist.has(key)) continue;
      if (key) seenTitleArtist.add(key);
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

  const insertedRows = [];
  let pendingInsertSlots = 0;
  let droppedSadCount = 0;
  let skippedDuplicateCount = 0;
  let skippedStaleCount = 0;
  let failedCount = 0;
  let firstInsertError = '';

  const processAndInsertCandidate = async (cand) => {
    if (!cand || insertedRows.length + pendingInsertSlots >= TARGET_QUEUE_COUNT) return;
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

      const spMatch = await lookupSpotifyTrackDirect({
        title: cand.title,
        artist: cand.artist,
        primaryArtist: cand.primaryArtist
      }).catch(() => null);

      // Verify release freshness BEFORE spending enrichment credits:
      // - If Spotify matched, check BOTH primary releaseDate and earliestReleaseDate across matches (rejecting reissues/compilations of older tracks).
      // - If Spotify didn't index the drop yet (spMatch === null), allow only if Google Search verified a recent releaseDate within the window.
      if (spMatch) {
        const primaryOk = isWithinFreshnessWindow(spMatch.releaseDate, spMatch.releaseDatePrecision, now);
        const earliestOk = spMatch.earliestReleaseDate
          ? isWithinFreshnessWindow(spMatch.earliestReleaseDate, spMatch.earliestReleaseDatePrecision, now)
          : primaryOk;
        if (!primaryOk || !earliestOk) {
          skippedStaleCount += 1;
          return;
        }
      } else if (!isWithinFreshnessWindow(candReportedDate, '', now)) {
        skippedStaleCount += 1;
        return;
      }

      const ytResolved = await searchYouTubeVideoUrl(
        spMatch?.trackName || cand.title,
        spMatch?.primaryArtist || cand.primaryArtist
      ).catch(() => '');

      const spId = spMatch?.spotifyUrl ? extractSpotifyTrackId(spMatch.spotifyUrl) : '';
      const ytId = ytResolved ? extractYouTubeId(ytResolved) : '';
      const resolvedTitle = spMatch?.trackName || cand.title;
      const resolvedArtist = spMatch?.formattedArtist || formatArtistsPipe(cand.artist);
      const resolvedKey = normTitleArtistKey(resolvedTitle, resolvedArtist);

      if ((spId && seenSpotifyIds.has(spId)) || (ytId && seenYoutubeIds.has(ytId))) {
        skippedDuplicateCount += 1;
        return;
      }
      if (spId) seenSpotifyIds.add(spId);
      if (ytId) seenYoutubeIds.add(ytId);
      if (resolvedKey) seenTitleArtist.add(resolvedKey);

      const resolvedReleaseDate =
        (spMatch?.earliestReleaseDate && /^\d{4}-\d{2}-\d{2}$/.test(spMatch.earliestReleaseDate)
          ? spMatch.earliestReleaseDate
          : spMatch?.releaseDate || spMatch?.earliestReleaseDate || '') ||
        (/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(candReportedDate) ? candReportedDate : '');

      const enrichRes = await enrichTrackMetadata(
        {
          url: ytResolved || spMatch?.spotifyUrl || '',
          youtubeUrl: ytResolved || '',
          spotifyUrl: spMatch?.spotifyUrl || '',
          title: resolvedTitle,
          artist: resolvedArtist,
          duration: spMatch?.duration || '',
          era: spMatch?.era || (resolvedReleaseDate ? 'Modern' : '')
        },
        {
          allowedOptions,
          bypassCache: true,
          tier: 'paid'
        }
      );

      totalCostInr += Number(enrichRes?.estimatedCostInr || 0);

      // Automatically drop any sad / breakup song from entering the queue
      if (
        enrichRes?.sadWarning === true ||
        enrichRes?.confidence === 'sad_lyrics' ||
        enrichRes?.track?.sadWarning === true
      ) {
        droppedSadCount += 1;
        return;
      }

      const t = enrichRes?.track;
      if (!t || !t.title) {
        failedCount += 1;
        return;
      }

      // YouTube is ALWAYS platform/primary_url; Spotify stays secondary metadata only
      const resolvedYoutubeUrl = t.youtubeUrl || ytResolved || '';
      const resolvedSpotifyUrl = t.spotifyUrl || spMatch?.spotifyUrl || '';
      if (!resolvedYoutubeUrl) {
        failedCount += 1;
        return;
      }

      if (insertedRows.length + pendingInsertSlots >= TARGET_QUEUE_COUNT) return;
      pendingInsertSlots += 1;

      const row = {
        batch_date: todayUtc,
        status: 'pending',
        title: t.title,
        artist: formatArtistsPipe(t.artist || resolvedArtist),
        platform: 'YouTube',
        language: Array.isArray(t.language) ? t.language : [],
        length: t.duration || '',
        primary_url: resolvedYoutubeUrl,
        youtube_url: resolvedYoutubeUrl,
        spotify_url: resolvedSpotifyUrl,
        preview_url: t.previewUrl || enrichRes?.previewUrl || spMatch?.previewUrl || '',
        suggested_event: Array.isArray(t.events) ? t.events : [],
        feel_mood: Array.isArray(t.feels) ? t.feels : [],
        genre: Array.isArray(t.genres) ? t.genres : [],
        pace_tempo: t.pace || '',
        era: t.era || '',
        release_date: resolvedReleaseDate,
        vocals: t.vocals || '',
        lyrics_instrumental: t.vocalType || '',
        instrument: Array.isArray(t.instruments) ? t.instruments : [],
        type_of_wedding: t.catalogStyle || 'both',
        hidden_keywords: Array.isArray(t.hiddenKeywords) ? t.hiddenKeywords : [],
        confidence: enrichRes.confidence || 'spot_check',
        tier_used: enrichRes.tierUsed || 'paid',
        estimated_cost_inr: Number(enrichRes.estimatedCostInr || 0),
        discovery_reason: cand.discoveryReason,
        discovery_lane: cand.lane
      };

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
    const wave = uniqueProposals.slice(start, start + ENRICH_CONCURRENCY);
    await Promise.allSettled(wave.map((cand) => processAndInsertCandidate(cand)));
  }

  // Second pass if Pass 1 left fewer than 8 queued tracks after filtering/deduplication
  let ranSecondPass = false;
  if (insertedRows.length < SECOND_PASS_THRESHOLD && Date.now() - startedAt < 110_000) {
    ranSecondPass = true;
    const secondPass = await proposeFreshDiscoveryCandidates({
      apiKey: paidApiKey,
      rotatedLanes,
      existingTitlesSample,
      now,
      countHint: 22,
      passNote: `First pass yielded only ${insertedRows.length} track(s). Find additional verified late-${now.getUTCFullYear()} singles & indie/soundtrack releases from the past 1–3 weeks across regional Hindi indie, Marathi, English indie, and Tamil/Telugu/Malayalam.`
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
        const wave = secondBatch.slice(start, start + ENRICH_CONCURRENCY);
        await Promise.allSettled(wave.map((cand) => processAndInsertCandidate(cand)));
      }
    }
  }

  const elapsedMs = Date.now() - startedAt;
  if (insertedRows.length === 0 && firstInsertError) {
    return jsonResponse(
      {
        ok: false,
        error: `Daily Discovery enrichment/insert failed: ${firstInsertError}`,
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
    skippedDuplicateCount,
    failedCount,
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
