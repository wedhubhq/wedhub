/**
 * Temporary Curator-protected endpoint to run the 3-layer Release Year backfill
 * directly on Vercel Production using server-side env vars.
 *
 * Strictly updates ONLY the 10 year-related columns on non-SFX tracks.
 * Never modifies SFX rows, schema, filters, or other track columns.
 */
import { guardCuratorRoute, jsonResponse } from '../_lib/curatorAuth.js';
import { verifyTrackReleaseYear } from '../_lib/releaseYearVerifier.js';

export const maxDuration = 300;

const RATE_LIMIT = { name: 'backfill-years', limit: 60, windowSeconds: 600 };
const SOFT_BUDGET_MS = 210_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeThrottle(minGapMs) {
  let lastRunAt = 0;
  return async () => {
    const wait = lastRunAt + minGapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRunAt = Date.now();
  };
}

export async function GET() {
  return jsonResponse({ ok: false, error: 'Method not allowed. Use POST.' }, 405);
}

export async function POST(request) {
  const guard = await guardCuratorRoute(request, RATE_LIMIT);
  if (guard.response) return guard.response;

  let body = {};
  try {
    const text = await request.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return jsonResponse({ ok: false, error: 'Invalid JSON request body.' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ ok: false, error: 'Expected a JSON object body.' }, 400);
  }

  const rawLimit = Number(body.limit ?? 20);
  const limit = Number.isFinite(rawLimit) ? Math.min(25, Math.max(1, Math.round(rawLimit))) : 20;
  const cursor = String(body.cursor || '').trim();
  if (cursor && !UUID_RE.test(cursor)) {
    return jsonResponse({ ok: false, error: 'Invalid cursor format (expected UUID).' }, 400);
  }
  const useGemini = body.useGemini !== false;
  const dryRun = Boolean(body.dryRun);
  const recheckNeedsReview = Boolean(body.recheckNeedsReview);

  const supabaseUrl = (process.env.SUPABASE_URL || 'https://auth.wedhubhq.com').trim().replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const spotifyClientId = String(process.env.SPOTIFY_CLIENT_ID || '').trim();
  const spotifyClientSecret = String(process.env.SPOTIFY_CLIENT_SECRET || '').trim();
  const youtubeApiKey = String(process.env.YOUTUBE_API_KEY || '').trim();
  const geminiApiKey = String(process.env.GEMINI_API_KEY_PAID || process.env.GEMINI_API_KEY || '').trim();

  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ ok: false, error: 'Missing Supabase server configuration.' }, 500);
  }

  const orClause = recheckNeedsReview
    ? '(release_year.is.null,year_status.eq.missing,and(year_status.eq.needs_review,gemini_suggested_year.is.null))'
    : '(release_year.is.null,year_status.eq.missing)';

  const selectCols = [
    'id',
    'title',
    'artist',
    'url',
    'spotify_url',
    'youtube_url',
    'content_type',
    'release_year',
    'release_year_source',
    'year_status',
    'spotify_year',
    'spotify_album_type',
    'musicbrainz_year',
    'itunes_year',
    'gemini_suggested_year',
    'gemini_source_url',
    'gemini_reason'
  ].join(',');

  const qs = new URLSearchParams({
    select: selectCols,
    content_type: 'neq.sfx',
    or: orClause,
    order: 'id.asc',
    limit: String(limit)
  });
  if (cursor) {
    qs.set('id', `gt.${cursor}`);
  }

  const listRes = await fetch(`${supabaseUrl}/rest/v1/tracks?${qs.toString()}`, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      Accept: 'application/json'
    }
  }).catch((err) => ({ ok: false, status: 0, text: async () => err?.message || 'fetch_failed' }));

  if (!listRes.ok) {
    const errText = await listRes.text().catch(() => '');
    return jsonResponse(
      { ok: false, error: `Failed to fetch pending tracks: HTTP ${listRes.status} ${errText.slice(0, 200)}` },
      502
    );
  }

  const rows = (await listRes.json().catch(() => [])) || [];
  const spotifyThrottle = makeThrottle(200);
  const mbThrottle = makeThrottle(1100);
  const itunesThrottle = makeThrottle(3100);

  let spTokenCache = { token: '', expiresAt: 0 };
  const getSpotifyToken = async () => {
    if (!spotifyClientId || !spotifyClientSecret) return '';
    if (spTokenCache.token && Date.now() < spTokenCache.expiresAt - 60_000) return spTokenCache.token;
    try {
      const basic = Buffer.from(`${spotifyClientId}:${spotifyClientSecret}`).toString('base64');
      const res = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: 'grant_type=client_credentials'
      });
      if (!res.ok) return '';
      const data = await res.json();
      spTokenCache = {
        token: String(data?.access_token || ''),
        expiresAt: Date.now() + Number(data?.expires_in || 3600) * 1000
      };
      return spTokenCache.token;
    } catch {
      return '';
    }
  };

  const startedAt = Date.now();
  const canUseGemini = Boolean(useGemini && geminiApiKey);
  let stoppedEarly = false;
  let lastProcessedId = '';
  let processed = 0;

  const stats = {
    verifiedSpotify: 0,
    verifiedItunes: 0,
    needsReview: 0,
    missing: 0,
    errors: 0
  };
  const items = [];

  for (const tr of rows) {
    if (Date.now() - startedAt >= SOFT_BUDGET_MS) {
      stoppedEarly = true;
      break;
    }
    if (tr?.content_type === 'sfx') {
      lastProcessedId = tr.id;
      continue;
    }

    try {
      const preResolved = {};
      if (tr.spotify_year) preResolved.spotifyYear = tr.spotify_year;
      if (tr.spotify_album_type) preResolved.spotifyAlbumType = tr.spotify_album_type;
      if (tr.musicbrainz_year) preResolved.musicbrainzYear = tr.musicbrainz_year;
      if (tr.itunes_year) preResolved.itunesYear = tr.itunes_year;

      const result = await verifyTrackReleaseYear(tr, {
        getSpotifyToken,
        spotifyThrottle,
        mbThrottle,
        itunesThrottle,
        youtubeApiKey,
        useGemini: canUseGemini,
        geminiApiKey,
        preResolved
      });

      const patch = {
        release_year: result.release_year,
        release_year_source: result.release_year_source,
        year_status: result.year_status,
        spotify_year: result.spotify_year,
        spotify_album_type: result.spotify_album_type,
        musicbrainz_year: result.musicbrainz_year,
        itunes_year: result.itunes_year,
        gemini_suggested_year: result.gemini_suggested_year,
        gemini_source_url: result.gemini_source_url,
        gemini_reason: result.gemini_reason
      };

      if (!dryRun) {
        const patchRes = await fetch(
          `${supabaseUrl}/rest/v1/tracks?id=eq.${encodeURIComponent(tr.id)}&content_type=neq.sfx`,
          {
            method: 'PATCH',
            headers: {
              apikey: serviceKey,
              Authorization: `Bearer ${serviceKey}`,
              'Content-Type': 'application/json',
              Prefer: 'return=minimal'
            },
            body: JSON.stringify(patch)
          }
        );
        if (!patchRes.ok) {
          throw new Error(`PATCH HTTP ${patchRes.status} ${(await patchRes.text().catch(() => '')).slice(0, 120)}`);
        }
      }

      if (result.year_status === 'verified') {
        if (result.release_year_source === 'spotify') stats.verifiedSpotify += 1;
        else stats.verifiedItunes += 1;
      } else if (result.year_status === 'needs_review') {
        stats.needsReview += 1;
      } else {
        stats.missing += 1;
      }

      items.push({
        id: tr.id,
        title: tr.title,
        artist: tr.artist,
        release_year: result.release_year,
        release_year_source: result.release_year_source,
        year_status: result.year_status,
        layersRan: result.layersRan
      });
    } catch (err) {
      stats.errors += 1;
      items.push({
        id: tr.id,
        title: tr.title,
        artist: tr.artist,
        error: err?.message || String(err)
      });
    }

    lastProcessedId = tr.id;
    processed += 1;
  }

  return jsonResponse({
    ok: true,
    dryRun,
    useGemini: canUseGemini,
    envSummary: {
      spotify: Boolean(spotifyClientId && spotifyClientSecret),
      youtube: Boolean(youtubeApiKey),
      gemini: Boolean(geminiApiKey)
    },
    fetched: rows.length,
    processed,
    nextCursor: lastProcessedId || null,
    hasMore: stoppedEarly || rows.length === limit,
    stoppedEarly,
    elapsedMs: Date.now() - startedAt,
    stats,
    items
  });
}
