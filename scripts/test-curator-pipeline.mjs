#!/usr/bin/env node
/**
 * Repeatable two-tier automated test harness for WedHub's Curator Console enrichment
 * and Daily Discovery pipeline.
 *
 * Flags:
 *   --tier1-only   Skip Gemini Tier 2 even if GEMINI_API_KEY is set
 *   --tier2        Explicitly request Tier 2 Free (default runs Tier 2 Free when GEMINI_API_KEY exists)
 *   --paid         Also run 1 small batch (<= 4 gray-zone cases) on Gemini Paid tier (off by default)
 *   --json         Print JSON summary instead of Markdown table
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function loadEnvFilesSilently() {
  for (const name of ['.env', '.env.local', '.env.test']) {
    const fp = path.join(ROOT_DIR, name);
    if (!fs.existsSync(fp)) continue;
    const raw = fs.readFileSync(fp, 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

loadEnvFilesSilently();

const {
  cleanRawTrackTitleAndArtist,
  compareReleaseDatesEarliestFirst,
  detectTrackVariantKind,
  enrichTrackMetadata,
  eraFromReleaseDate,
  extractFilmContextFromAlbumOrHint,
  extractFilmNameFromAlbumOrHint,
  extractYouTubeId,
  fetchDeezerTrackMeta,
  fetchLrclibLyrics,
  fetchYouTubeWatchContext,
  formatArtistsPipe,
  isShortOrClipVideo,
  lookupMusicBrainzEarliestRelease,
  lookupSoundtrackFilmReleaseYear,
  lookupSpotifyTrackDirect,
  resolveEarliestReleaseDate,
  screenLyricsAndTitleForMood,
  searchItunesSong
} = await import('../api/_lib/enrichTrack.js');

const {
  buildDedupCorpus,
  buildDiscoveryQueueRow,
  doesYouTubeOembedTitleMatchTrack,
  isCatalogDuplicate,
  isWithinFreshnessWindow,
  normTitleArtistKey,
  verifyYouTubeWatchOembed
} = await import('../api/cron/daily-discovery.js');

const { buildDiscoveryPlayerTrack } = await import('../src/utils/discoveryPlayer.js');

const args = new Set(process.argv.slice(2));
const tier1Only = args.has('--tier1-only');
const wantPaid = args.has('--paid') && !tier1Only;
const asJson = args.has('--json');

const hasSpotifyEnv = Boolean(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);
const hasGeminiFree = Boolean(process.env.GEMINI_API_KEY);
const hasGeminiPaid = Boolean(process.env.GEMINI_API_KEY_PAID);
const hasSupabaseRead = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

function normCmp(s = '') {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function yearOf(dateStr = '') {
  const m = String(dateStr || '').match(/^(\d{4})/);
  return m ? Number(m[1]) : 0;
}

async function fetchLiveCatalogSample() {
  if (!hasSupabaseRead) return { rows: [], liveLoaded: false };
  try {
    const base = String(process.env.SUPABASE_URL).replace(/\/+$/, '');
    const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY);
    const res = await fetch(`${base}/rest/v1/tracks?select=id,title,artist,spotify_url,youtube_url,url&limit=1000`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: 'application/json'
      }
    });
    if (!res.ok) return { rows: [], liveLoaded: false };
    const data = await res.json().catch(() => null);
    return { rows: Array.isArray(data) ? data : [], liveLoaded: Array.isArray(data) };
  } catch {
    return { rows: [], liveLoaded: false };
  }
}

const GOLDEN_CASES = [
  {
    id: 'rijhaaun',
    label: 'rijhaaun',
    url: 'https://www.youtube.com/watch?v=EoRu-TsPNVM',
    kind: 'track',
    expectTitleExact: 'rijhaaun',
    expectArtistsIncludes: ['ANJANA', 'Nakul Chugh', 'Anchit Magee'],
    expectArtistsExcludes: ['rijhaaun', 'harswar'],
    checkDate: (d) => /^2026-09-(?:0[1-9]|1[0-7])$/.test(d),
    expectDateDesc: '2026-09-03..17',
    expectMood: 'caution_mixed_tone',
    allowPaidBatch: true
  },
  {
    id: 'sajni',
    label: 'Sajni',
    url: 'https://www.youtube.com/watch?v=k3g_WjLCsXM',
    kind: 'track',
    expectTitleExact: 'Sajni',
    expectArtistsIncludes: ['Arijit Singh'],
    expectArtistsExcludes: ['Laapataa Ladies', 'Sajni'],
    checkDate: (d) => d === '2024-02-12',
    expectDateDesc: '2024-02-12',
    expectFreshForDiscovery: false,
    expectMood: 'reject_sad_breakup',
    allowPaidBatch: true
  },
  {
    id: 'baarishein',
    label: 'Baarishein',
    url: 'https://www.youtube.com/watch?v=PJWemSzExXs',
    kind: 'track',
    expectTitleNorm: 'baarishein',
    expectArtistsIncludes: ['Anuv Jain'],
    checkDate: (d) => {
      const y = yearOf(d);
      return y > 0 && y <= 2018;
    },
    expectDateDesc: '<= 2018',
    expectFreshForDiscovery: false,
    expectMood: 'caution_mixed_tone',
    allowPaidBatch: true
  },
  {
    id: 'kho_gaye',
    label: 'Kho Gaye Hum Kahan',
    url: 'https://www.youtube.com/watch?v=vt4jX0iRgCg',
    kind: 'track',
    expectTitleExact: 'Kho Gaye Hum Kahan',
    expectArtistsIncludes: ['Jasleen'],
    checkDate: (d) => yearOf(d) === 2016,
    expectDateDesc: '2016',
    expectFreshForDiscovery: false,
    expectMood: 'caution_mixed_tone',
    forbidHaldiAutoTag: true,
    allowPaidBatch: true
  },
  {
    id: 'kasoor',
    label: 'Kasoor',
    url: 'https://www.youtube.com/watch?v=BmUe3-sfr7E',
    kind: 'track',
    expectTitleExact: 'Kasoor',
    expectArtistsIncludes: ['Prateek Kuhad'],
    checkDate: (d) => yearOf(d) === 2020,
    expectDateDesc: '2020',
    expectFreshForDiscovery: false,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'khoj',
    label: 'Khoj (Passing By)',
    url: 'https://www.youtube.com/watch?v=LMEdbBK4bk0',
    kind: 'track',
    expectTitleExact: 'Khoj (Passing By)',
    expectArtistsIncludes: ['When Chai Met Toast'],
    checkDate: (d) => yearOf(d) === 2018,
    expectDateDesc: '2018',
    expectFreshForDiscovery: false,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'jeev_rangla_2025',
    label: 'Jeev Rangla (2025 upload)',
    url: 'https://www.youtube.com/watch?v=eao4ZReiPTE',
    kind: 'track',
    expectTitleExact: 'Jeev Rangla',
    expectArtistsIncludes: ['Hariharan', 'Shreya Ghoshal'],
    expectArtistsExcludes: ['Jogwa', 'Mukta'],
    checkDate: (d) => yearOf(d) === 2009,
    expectDateDesc: '2009',
    expectFreshForDiscovery: false,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'jeev_rangla_2023',
    label: 'Jeev Rangla (2023 upload)',
    url: 'https://www.youtube.com/watch?v=en60_iC0u2M',
    kind: 'track',
    expectTitleExact: 'Jeev Rangla',
    expectArtistsIncludes: ['Hariharan', 'Shreya Ghoshal'],
    expectArtistsExcludes: ['Jogwa', 'Mukta Barve'],
    checkDate: (d) => yearOf(d) === 2009,
    expectDateDesc: '2009',
    expectFreshForDiscovery: false,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'saaj_hyo_main',
    label: 'Saaj Hyo Tuza (main)',
    url: 'https://www.youtube.com/watch?v=e25zWcOnrh8',
    kind: 'track',
    expectTitleExact: 'Saaj Hyo Tuza',
    expectArtistsIncludes: ['Onkarswaroop'],
    expectArtistsExcludes: ['Suhas Munde', 'Bhaurao'],
    checkDate: (d) => yearOf(d) === 2018,
    expectDateDesc: '2018',
    expectFreshForDiscovery: false,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'saaj_hyo_topic',
    label: 'Saaj Hyo Tuza (Topic)',
    url: 'https://www.youtube.com/watch?v=wuYs2BeaIf8',
    kind: 'track',
    expectTitleExact: 'Saaj Hyo Tuza',
    expectArtistsIncludes: ['Onkarswaroop'],
    checkDate: (d) => yearOf(d) === 2018,
    expectDateDesc: '2018',
    expectFreshForDiscovery: false,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'butta_bomma_remix',
    label: 'Butta Bomma Official Remix',
    url: 'https://www.youtube.com/watch?v=HuD3Ld-Rilc',
    kind: 'track',
    expectTitleExact: 'Butta Bomma Remix',
    expectArtistsIncludes: ['Armaan Malik', 'DJ Dalal'],
    expectArtistsExcludes: ['Allu Arjun', 'Pooja Hegde'],
    checkDate: (d) => yearOf(d) === 2024,
    expectDateDesc: '2024',
    expectFreshForDiscovery: false,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'butta_bomma_shorts',
    label: 'Butta Bomma Shorts (52s)',
    url: 'https://www.youtube.com/watch?v=Hb9mUUnPth4',
    kind: 'negative_shorts',
    expectRejected: true,
    expectDateDesc: 'N/A',
    expectMood: 'rejected_clip'
  },
  {
    id: 'hrudayam_main',
    label: 'Hrudayam Ekkadunnadi (main)',
    url: 'https://www.youtube.com/watch?v=mMvmAwnMBDk',
    kind: 'track',
    expectTitleExact: 'Hrudayam Ekkadunnadi',
    expectArtistsIncludes: ['Harish Raghavendra', 'Bombay Jayashri'],
    expectArtistsExcludes: ['Surya', 'Aasin', 'Ghajini'],
    checkDate: (d) => yearOf(d) === 2005,
    expectDateDesc: '2005',
    expectFreshForDiscovery: false,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'hrudayam_4k',
    label: 'Hrudayam Ekkadunnadi (4K)',
    url: 'https://www.youtube.com/watch?v=zJfOpe7AXwc',
    kind: 'track',
    expectTitleExact: 'Hrudayam Ekkadunnadi',
    expectArtistsIncludes: ['Harris Raghavendra', 'Bombay Jayasri'],
    expectArtistsExcludes: ['Surya', 'Aasin', '90sHD'],
    checkDate: (d) => yearOf(d) === 2005,
    expectDateDesc: '2005',
    expectFreshForDiscovery: false,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'eyes_wide_single',
    label: 'Eyes Wide Open (single)',
    url: 'https://www.youtube.com/watch?v=1f23Plyb5v4',
    kind: 'track',
    expectTitleExact: 'Eyes Wide Open',
    expectArtistsIncludes: ['Tyler Brown Williams'],
    checkDate: (d) => d === '2026-05-07',
    expectDateDesc: '2026-05-07',
    expectDuplicateInCatalog: true,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'eyes_wide_album',
    label: 'Eyes Wide Open (album)',
    url: 'https://www.youtube.com/watch?v=cLEcni0wWKY',
    kind: 'track',
    expectTitleExact: 'Eyes Wide Open',
    expectArtistsIncludes: ['Tyler Brown Williams'],
    checkDate: (d) => d === '2026-05-07',
    expectDateDesc: '2026-05-07',
    expectDuplicateInCatalog: true,
    expectMood: 'happy_wedding_safe'
  },
  {
    id: 'rangu_ramanuja',
    label: 'Rangu Ramanuja (no YT)',
    url: '',
    seedTitle: 'Rangu Ramanuja',
    seedArtist: 'Vivek-Mervin',
    kind: 'negative_unverified',
    expectRejected: true,
    expectDateDesc: 'N/A',
    expectMood: 'discarded'
  }
];

async function runCase(c, { dedupCorpus, liveCatalogLoaded, allowPaidNow }) {
  const failures = [];
  const notes = [];
  const now = new Date('2026-12-17T13:17:00Z');

  if (c.kind === 'negative_unverified') {
    const spMatch = hasSpotifyEnv
      ? await lookupSpotifyTrackDirect({
          title: c.seedTitle,
          artist: c.seedArtist,
          primaryArtist: 'Vivek-Mervin',
          requireStrongMatch: true
        }).catch(() => null)
      : null;
    const itunesMatch = await searchItunesSong(c.seedTitle, c.seedArtist).catch(() => null);
    const strongRejected = hasSpotifyEnv ? !spMatch : !itunesMatch;
    if (!strongRejected) {
      failures.push('Unverified negative track unexpectedly matched');
    }
    return {
      id: c.id,
      label: c.label,
      parsedTitle: c.seedTitle,
      parsedArtist: formatArtistsPipe(c.seedArtist),
      earliestDate: '—',
      spotifyStatus: hasSpotifyEnv ? (spMatch ? 'FAIL matched' : 'Verified Miss ✓') : 'No Env (iTunes Miss ✓)',
      oembedStatus: 'N/A (No YT)',
      shortsStatus: 'N/A',
      dedupStatus: 'Discarded ✓',
      tier1Mood: 'discarded',
      tier2Mood: '—',
      playerOk: 'N/A',
      passed: failures.length === 0,
      failures,
      notes
    };
  }

  const ytId = extractYouTubeId(c.url);
  if (!ytId) {
    return {
      id: c.id,
      label: c.label,
      parsedTitle: '',
      parsedArtist: '',
      earliestDate: '',
      spotifyStatus: 'ERR',
      oembedStatus: 'Bad YT ID',
      shortsStatus: 'ERR',
      dedupStatus: 'ERR',
      tier1Mood: 'ERR',
      tier2Mood: '—',
      playerOk: false,
      passed: false,
      failures: ['Could not extract YouTube ID'],
      notes
    };
  }

  // Fetch YouTube oEmbed + YouTube player context in parallel
  const [oembedRes, ytWatch] = await Promise.all([
    fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(c.url)}&format=json`, {
      headers: { Accept: 'application/json' }
    })
      .then(async (r) => ({ ok: r.ok, status: r.status, data: r.ok ? await r.json().catch(() => null) : null }))
      .catch(() => ({ ok: false, status: 0, data: null })),
    fetchYouTubeWatchContext(ytId).catch(() => null)
  ]);

  const rawYtTitle = ytWatch?.title || oembedRes?.data?.title || '';
  const rawYtAuthor = ytWatch?.author || oembedRes?.data?.author_name || '';
  const durationSec = Number(ytWatch?.targetDurationSec || 0);
  const parsed = cleanRawTrackTitleAndArtist(rawYtTitle, ytWatch?.artist || rawYtAuthor);

  if (c.kind === 'negative_shorts') {
    const clipCheck = isShortOrClipVideo({ url: c.url, title: rawYtTitle, durationSec });
    const verifiedObj = await verifyYouTubeWatchOembed(ytId, parsed.title || 'Butta Bomma', parsed.primaryArtist || 'Armaan Malik').catch(() => null);
    const titleMatched = doesYouTubeOembedTitleMatchTrack(oembedRes?.data?.title || '', rawYtAuthor, parsed.title || 'Butta Bomma', 'Armaan Malik');
    if (!clipCheck.rejected || verifiedObj !== null || titleMatched) {
      failures.push(`Shorts clip was not rejected cleanly (clip=${clipCheck.rejected}, verified=${Boolean(verifiedObj)})`);
    }
    const playerBlocked = buildDiscoveryPlayerTrack({ id: c.id, title: parsed.title, artist: parsed.artist, youtube_url: 'https://www.youtube.com/shorts/' + ytId });
    if (playerBlocked !== null) {
      failures.push('Player builder accepted /shorts/ URL');
    }
    return {
      id: c.id,
      label: c.label,
      parsedTitle: parsed.title || rawYtTitle,
      parsedArtist: parsed.artist || '',
      earliestDate: '—',
      spotifyStatus: 'Skipped (Clip)',
      oembedStatus: oembedRes.ok ? `200 Rejected ✓` : `HTTP ${oembedRes.status}`,
      shortsStatus: clipCheck.rejected ? `Rejected (${durationSec}s) ✓` : `FAIL (${durationSec}s)`,
      dedupStatus: 'N/A',
      tier1Mood: 'rejected_clip',
      tier2Mood: '—',
      playerOk: 'N/A',
      passed: failures.length === 0,
      failures,
      notes
    };
  }

  // Positive track checks
  const clipCheck = isShortOrClipVideo({ url: c.url, title: rawYtTitle, durationSec });
  if (clipCheck.rejected) {
    failures.push(`False shorts/clip rejection: ${clipCheck.reason}`);
  }

  if (!oembedRes.ok || !oembedRes.data?.title) {
    failures.push(`oEmbed failed (HTTP ${oembedRes.status})`);
  } else if (!doesYouTubeOembedTitleMatchTrack(oembedRes.data.title, rawYtAuthor, parsed.title, parsed.primaryArtist)) {
    failures.push(`doesYouTubeOembedTitleMatchTrack failed for "${parsed.title}"`);
  }

  if (c.expectTitleExact && parsed.title !== c.expectTitleExact) {
    failures.push(`Parsed title "${parsed.title}" !== "${c.expectTitleExact}"`);
  } else if (c.expectTitleNorm && normCmp(parsed.title) !== normCmp(c.expectTitleNorm)) {
    failures.push(`Parsed title "${parsed.title}" !~ "${c.expectTitleNorm}"`);
  }

  for (const inc of c.expectArtistsIncludes || []) {
    if (!normCmp(parsed.artist).includes(normCmp(inc))) {
      failures.push(`Parsed artist "${parsed.artist}" missing "${inc}"`);
    }
  }
  for (const exc of c.expectArtistsExcludes || []) {
    if (normCmp(parsed.artist).includes(normCmp(exc))) {
      failures.push(`Parsed artist "${parsed.artist}" leaked "${exc}"`);
    }
  }
  if (parsed.artist && parsed.artist.includes(',')) {
    failures.push(`Parsed artist "${parsed.artist}" still contains commas instead of " | "`);
  }

  const variantKind = detectTrackVariantKind(`${parsed.title} ${rawYtTitle}`);
  const spMatch = hasSpotifyEnv
    ? await lookupSpotifyTrackDirect({
        title: parsed.title,
        artist: parsed.artist,
        primaryArtist: parsed.primaryArtist,
        targetDurationSec: durationSec,
        requireStrongMatch: true
      }).catch(() => null)
    : null;

  if (hasSpotifyEnv && !spMatch) {
    failures.push('Spotify strong match failed');
  }

  const filmCtx = extractFilmContextFromAlbumOrHint({
    album: spMatch?.album || '',
    title: rawYtTitle || parsed.title,
    filmHint: parsed.filmHint || '',
    ytFilmHint: ytWatch?.filmHint || '',
    explicitFilmHint: Boolean(parsed.explicitFilmHint)
  });

  const [itunes, lrclib, deezer, mbDate, preFilmYear] = await Promise.all([
    searchItunesSong(parsed.title, parsed.primaryArtist, { targetDurationSec: durationSec }).catch(() => null),
    fetchLrclibLyrics(parsed.title, parsed.primaryArtist, { targetDurationSec: durationSec }).catch(() => null),
    fetchDeezerTrackMeta(parsed.title, parsed.primaryArtist, { targetDurationSec: durationSec }).catch(() => null),
    lookupMusicBrainzEarliestRelease(parsed.title, parsed.primaryArtist, { variantKind }).catch(() => ''),
    !variantKind && filmCtx.filmName
      ? lookupSoundtrackFilmReleaseYear(filmCtx.filmName, {
          languageHint: parsed.filmLanguageHint || '',
          artistContext: [parsed.artist, spMatch?.formattedArtist || ''],
          explicitSoundtrack: filmCtx.explicitSoundtrack
        }).catch(() => '')
      : Promise.resolve('')
  ]);

  let filmYear = preFilmYear || '';
  if (!filmYear && !variantKind && itunes?.collectionName) {
    const itFilmCtx = extractFilmContextFromAlbumOrHint({
      album: itunes.collectionName,
      title: itunes.trackName || ''
    });
    if (itFilmCtx.filmName && (itFilmCtx.explicitSoundtrack || itFilmCtx.filmName.toLowerCase() !== filmCtx.filmName.toLowerCase())) {
      filmYear = await lookupSoundtrackFilmReleaseYear(itFilmCtx.filmName, {
        languageHint: parsed.filmLanguageHint || '',
        artistContext: [parsed.artist, itunes?.artistName || ''],
        explicitSoundtrack: itFilmCtx.explicitSoundtrack
      }).catch(() => '');
    }
  }

  const earliestDate = resolveEarliestReleaseDate({
    spotify: spMatch,
    itunes,
    deezer,
    musicbrainzDate: mbDate,
    filmYear,
    ytTopicDate: ytWatch?.releaseDate || '',
    ytPublishDate: ytWatch?.ytPublishDate || '',
    variantKind
  });

  if (c.checkDate && !c.checkDate(earliestDate)) {
    failures.push(`Earliest date "${earliestDate}" did not match expected "${c.expectDateDesc}"`);
  }

  if (c.expectFreshForDiscovery === false && isWithinFreshnessWindow(earliestDate, '', now)) {
    failures.push(`Stale track "${earliestDate}" incorrectly passed freshness window`);
  }

  // Dedup check against corpus (live Supabase rows if loaded + fixture row for Tyler Brown Williams)
  const dupDetected = isCatalogDuplicate(dedupCorpus, {
    spotifyUrl: spMatch?.spotifyUrl || ytWatch?.spotifyUrl || '',
    youtubeUrl: c.url,
    title: spMatch?.trackName || parsed.title,
    artist: spMatch?.formattedArtist || parsed.artist
  });
  if (c.expectDuplicateInCatalog && !dupDetected) {
    failures.push('Expected catalog duplicate was NOT flagged');
  }

  // Player track contract check
  const queueRow = buildDiscoveryQueueRow({
    todayUtc: now.toISOString().slice(0, 10),
    resolvedTitle: spMatch?.trackName || parsed.title,
    resolvedArtist: spMatch?.formattedArtist || parsed.artist,
    spMatch,
    ytVerified: { youtubeUrl: c.url },
    resolvedReleaseDate: earliestDate,
    enrichRes: { track: { language: [], duration: ytWatch?.duration || '', events: [], feels: [], genres: [], pace: '', era: eraFromReleaseDate(earliestDate), vocals: '', vocalType: '', instruments: [], catalogStyle: 'both', hiddenKeywords: [] } },
    cand: {}
  });
  const playerTrack = buildDiscoveryPlayerTrack({ id: `test_${c.id}`, ...queueRow });
  const playerContractOk = Boolean(
    playerTrack &&
      playerTrack.id === `__preview_discovery_test_${c.id}` &&
      playerTrack.isPreview === true &&
      playerTrack.platform === 'YouTube' &&
      playerTrack.source === 'YouTube' &&
      /^https:\/\/www\.youtube\.com\/watch\?v=/.test(playerTrack.primary_url) &&
      playerTrack.primary_url === queueRow.youtube_url
  );
  if (!playerContractOk) {
    failures.push('Player track contract failed (platform/primary_url/youtube_url)');
  }

  // Tier 1 deterministic mood screen
  const lyricsText = lrclib?.plainLyrics || ytWatch?.lyricsExcerpt || '';
  const tier1Screen = screenLyricsAndTitleForMood({
    title: parsed.title,
    lyrics: lyricsText,
    openingDescription: ytWatch?.openingDescription || '',
    descriptionContext: ytWatch?.descriptionContext || ''
  });

  // Note Haldi guardrail in Tier 1
  if (c.forbidHaldiAutoTag && /\b(?:gulaal|gulal|holi|haldi|ubtan|rang\s+barse|rang\s+de|khele\s+holi)\b/i.test(`${parsed.title} ${lyricsText}`)) {
    failures.push('Haldi keyword heuristic unexpectedly matched non-Haldi song');
  }

  let tier2Mood = 'Skipped (no key)';
  if (!tier1Only && hasGeminiFree) {
    const enrichFree = await enrichTrackMetadata(
      { url: c.url },
      { tier: 'free', bypassCache: true, deepReleaseDateCheck: true }
    ).catch((err) => ({ ok: false, error: err?.message || 'error' }));
    if (enrichFree?.ok && enrichFree.enrichedBy === 'gemini_3_layer') {
      tier2Mood = `${enrichFree.moodVerdict}`;
      if (c.expectMood && enrichFree.moodVerdict !== c.expectMood) {
        failures.push(`Tier 2 Free mood "${enrichFree.moodVerdict}" !== "${c.expectMood}"`);
      }
      if (c.forbidHaldiAutoTag && (enrichFree.track?.events || []).includes('Haldi')) {
        failures.push('Tier 2 Free incorrectly tagged Haldi');
      }
    } else {
      tier2Mood = `Fallback (${enrichFree?.fallbackReason || 'err'})`;
    }
  } else if (tier1Only) {
    tier2Mood = 'Skipped (--tier1-only)';
  }

  if (allowPaidNow && hasGeminiPaid) {
    const enrichPaid = await enrichTrackMetadata(
      { url: c.url },
      { tier: 'paid', bypassCache: true, deepReleaseDateCheck: true }
    ).catch(() => null);
    if (enrichPaid?.ok && enrichPaid.enrichedBy === 'gemini_3_layer') {
      tier2Mood = `${tier2Mood} / Paid:${enrichPaid.moodVerdict}`;
      if (c.expectMood && enrichPaid.moodVerdict !== c.expectMood) {
        failures.push(`Tier 2 Paid mood "${enrichPaid.moodVerdict}" !== "${c.expectMood}"`);
      }
    }
  }

  if (!hasGeminiFree && c.expectMood && tier1Screen.moodVerdict !== c.expectMood) {
    // Only warn when an expectation relied purely on LLM semantic reading and lyrics didn't contain regex hit
    notes.push(`Tier1 heuristic: ${tier1Screen.moodVerdict} (expected ${c.expectMood}; needs Gemini for full semantic check)`);
    // Still enforce Tier 1 catches on cases that MUST be caught deterministically when Gemini is absent?
    // Wait: let's fail if deterministic screening failed on tracks that DO have clear lyric/desc markers!
    if (c.id === 'rijhaaun' || c.id === 'sajni' || c.id === 'baarishein' || c.id === 'kho_gaye') {
      failures.push(`Tier 1 deterministic mood "${tier1Screen.moodVerdict}" !== "${c.expectMood}"`);
    }
  }

  return {
    id: c.id,
    label: c.label,
    parsedTitle: parsed.title,
    parsedArtist: parsed.artist,
    earliestDate: earliestDate || 'missing',
    spotifyStatus: hasSpotifyEnv ? (spMatch ? `Match ✓ (${spMatch.releaseDate || ''})` : 'Miss ✗') : 'Skipped (no env)',
    oembedStatus: oembedRes.ok ? '200 Match ✓' : `HTTP ${oembedRes.status}`,
    shortsStatus: clipCheck.rejected ? 'Rejected ✗' : `${durationSec}s OK ✓`,
    dedupStatus: c.expectDuplicateInCatalog
      ? dupDetected
        ? `Dup Caught ✓${liveCatalogLoaded ? '' : ' (fixture)'}`
        : 'Missed Dup ✗'
      : dupDetected
      ? 'In Catalog'
      : 'Unique ✓',
    tier1Mood: tier1Screen.moodVerdict,
    tier2Mood,
    playerOk: playerContractOk ? 'YT ✓' : 'ERR ✗',
    passed: failures.length === 0,
    failures,
    notes
  };
}

async function main() {
  const { rows: liveRows, liveLoaded } = await fetchLiveCatalogSample();
  // Ensure Eyes Wide Open is present in corpus even offline/when RLS blocks or unseeded, while prioritizing live DB rows when present
  const fixtureSeed = [
    {
      title: 'Eyes Wide Open',
      artist: 'Tyler Brown Williams',
      youtube_url: 'https://www.youtube.com/watch?v=1f23Plyb5v4',
      url: 'https://www.youtube.com/watch?v=1f23Plyb5v4'
    }
  ];
  const dedupCorpus = buildDedupCorpus([...liveRows, ...fixtureSeed], []);

  const results = [];
  let paidBudget = wantPaid ? 4 : 0;

  for (const c of GOLDEN_CASES) {
    const usePaidHere = paidBudget > 0 && Boolean(c.allowPaidBatch);
    if (usePaidHere) paidBudget -= 1;
    const res = await runCase(c, {
      dedupCorpus,
      liveCatalogLoaded: liveLoaded,
      allowPaidNow: usePaidHere
    });
    results.push(res);
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.length - passedCount;

  // Hardening sanity assertions (zero AI cost): positive phrases & unlabelled same-name indie single
  const sanityFailures = [];
  for (const posSample of [
    'Tere bina besuadi ratiyan',
    'Hum kabhi na bichhde',
    'कभी न बिछड़ें',
    'Kesariya tera ishq hai piya'
  ]) {
    const resScreen = screenLyricsAndTitleForMood({ title: posSample, lyrics: posSample });
    if (resScreen.moodVerdict !== 'happy_wedding_safe') {
      sanityFailures.push(`Positive phrase "${posSample}" flagged as ${resScreen.moodVerdict}`);
    }
  }
  const fakeIndieBackdate = await lookupSoundtrackFilmReleaseYear('Ghajini', {
    artistContext: ['Tyler Brown Williams'],
    explicitSoundtrack: false
  }).catch(() => '');
  if (fakeIndieBackdate) {
    sanityFailures.push(`Same-name unlabelled 2026 single was falsely backdated to ${fakeIndieBackdate}`);
  }
  const totalFailed = failedCount + sanityFailures.length;

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          env: {
            spotifyCredsPresent: hasSpotifyEnv,
            geminiFreePresent: hasGeminiFree,
            geminiPaidPresent: hasGeminiPaid,
            supabaseLiveDedupLoaded: liveLoaded,
            liveCatalogRows: liveRows.length
          },
          summary: { total: results.length, passed: passedCount, failed: failedCount },
          results
        },
        null,
        2
      )
    );
    process.exit(failedCount === 0 ? 0 : 1);
  }

  console.log(
    `Environment: SpotifyCreds=${hasSpotifyEnv ? 'YES' : 'NO (skipped)'} | GeminiFree=${hasGeminiFree ? 'YES' : 'NO (skipped)'} | GeminiPaid=${wantPaid && hasGeminiPaid ? 'YES' : 'OFF/NO'} | LiveCatalogDedup=${liveLoaded ? `YES (${liveRows.length} rows)` : 'FIXTURE'}`
  );
  console.log('');
  console.log(
    '| Track | Parsed Title | Parsed Artists | Earliest Date | Spotify | oEmbed | Shorts/Dur | Dedup | Tier 1 Mood | Tier 2 Mood | Player | Result |'
  );
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const r of results) {
    const esc = (v) => String(v ?? '').replace(/\|/g, '\\|');
    console.log(
      `| ${esc(r.label)} | ${esc(r.parsedTitle)} | ${esc(r.parsedArtist)} | ${esc(r.earliestDate)} | ${esc(r.spotifyStatus)} | ${esc(r.oembedStatus)} | ${esc(r.shortsStatus)} | ${esc(r.dedupStatus)} | ${esc(r.tier1Mood)} | ${esc(r.tier2Mood)} | ${esc(r.playerOk)} | ${r.passed ? 'PASS' : 'FAIL'} |`
    );
  }

  const allFailures = results.filter((r) => !r.passed);
  if (allFailures.length || sanityFailures.length) {
    console.log('\nFailures:');
    for (const f of allFailures) {
      console.log(`- ${f.label}: ${f.failures.join('; ')}`);
    }
    for (const sf of sanityFailures) {
      console.log(`- Sanity check: ${sf}`);
    }
  }
  const allNotes = results.filter((r) => r.notes?.length);
  if (allNotes.length) {
    console.log('\nNotes:');
    for (const n of allNotes) {
      console.log(`- ${n.label}: ${n.notes.join('; ')}`);
    }
  }
  console.log(
    `\nSummary: ${passedCount}/${results.length} passed, ${failedCount} failed, sanity checks: ${sanityFailures.length === 0 ? 'ALL PASS' : `${sanityFailures.length} FAILED`}.`
  );
  process.exit(totalFailed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Harness error:', err?.message || err);
  process.exit(1);
});
