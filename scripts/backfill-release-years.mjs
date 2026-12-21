#!/usr/bin/env node
/**
 * One-time, resumable 3-layer Release Year backfill script for WedHub music tracks (excludes SFX).
 *
 * Usage:
 *   node scripts/backfill-release-years.mjs
 *   node scripts/backfill-release-years.mjs --use-gemini
 *   node scripts/backfill-release-years.mjs --limit=25 --dry-run
 *   node scripts/backfill-release-years.mjs --use-gemini --recheck-needs-review
 */
import fs from 'node:fs';
import path from 'node:path';
import { verifyTrackReleaseYear } from '../api/_lib/releaseYearVerifier.js';
import { yearToEraBucket } from '../src/utils/searchMatcher.js';

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!Object.prototype.hasOwnProperty.call(process.env, key)) {
      process.env[key] = val;
    }
  }
}

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
loadEnvFile(path.join(repoRoot, '.env.local'));
loadEnvFile(path.join(repoRoot, '.env'));

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`WedHub Release Year Backfill Script (3-Layer Funnel)

Usage:
  node scripts/backfill-release-years.mjs [options]

Options:
  --use-gemini             Enable Layer 3 (gemini-3.5-flash-lite + google_search grounding) for unresolved tracks
  --recheck-needs-review   Include tracks with year_status='needs_review' (and missing gemini_suggested_year)
  --limit=<N>              Process at most N tracks
  --dry-run                Verify and log results without updating Supabase
  --help                   Show this help message

Required env vars:
  SUPABASE_URL             Supabase project URL (e.g. https://ykydevkykmusjultutcm.supabase.co)
  SUPABASE_SERVICE_ROLE_KEY  Service role key for reading/updating tracks

Optional env vars:
  SPOTIFY_CLIENT_ID        For Layer 1 Spotify GET /v1/tracks/{id}
  SPOTIFY_CLIENT_SECRET    For Layer 1 Spotify GET /v1/tracks/{id}
  YOUTUBE_API_KEY          For Layer 1 YouTube-only snippet.publishedAt fallback
  GEMINI_API_KEY           Required only when --use-gemini is passed
`);
  process.exit(0);
}

const useGemini = args.includes('--use-gemini');
const dryRun = args.includes('--dry-run');
const recheckNeedsReview = args.includes('--recheck-needs-review') || useGemini;
const limitArg = args.find((a) => a.startsWith('--limit='));
const limit = limitArg ? Math.max(1, Number(limitArg.split('=')[1]) || 0) : 0;

const supabaseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const spotifyClientId = String(process.env.SPOTIFY_CLIENT_ID || '').trim();
const spotifyClientSecret = String(process.env.SPOTIFY_CLIENT_SECRET || '').trim();
const youtubeApiKey = String(process.env.YOUTUBE_API_KEY || '').trim();
const geminiApiKey = String(process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY_PAID || '').trim();

if (!supabaseUrl || !serviceKey) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}
if (useGemini && !geminiApiKey) {
  console.error('Missing GEMINI_API_KEY (required for --use-gemini).');
  process.exit(1);
}

function makeThrottle(minGapMs) {
  let lastRunAt = 0;
  return async () => {
    const wait = lastRunAt + minGapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRunAt = Date.now();
  };
}

const spotifyThrottle = makeThrottle(220);
const mbThrottle = makeThrottle(1100);     // Strictly <= 1 req/sec for MusicBrainz
const itunesThrottle = makeThrottle(3100); // Strictly <= ~19 req/min for iTunes Search API

let spTokenCache = { token: '', expiresAt: 0 };
async function getSpotifyToken() {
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
}

async function fetchPendingTracks() {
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
    order: 'created_at.desc'
  });
  if (limit > 0) qs.set('limit', String(limit));

  const res = await fetch(`${supabaseUrl}/rest/v1/tracks?${qs.toString()}`, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      Accept: 'application/json'
    }
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch tracks: HTTP ${res.status} ${await res.text()}`);
  }
  return res.json();
}

async function patchTrack(id, payload) {
  const res = await fetch(`${supabaseUrl}/rest/v1/tracks?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal'
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    throw new Error(`PATCH ${id} failed: HTTP ${res.status} ${await res.text()}`);
  }
}

async function main() {
  const tracks = await fetchPendingTracks();
  console.log(
    `Found ${tracks.length} music track(s) to check` +
      ` [useGemini=${useGemini}, dryRun=${dryRun}, spotify=${Boolean(spotifyClientId && spotifyClientSecret)}, youtube=${Boolean(youtubeApiKey)}]`
  );

  const stats = {
    total: tracks.length,
    verifiedSpotify: 0,
    verifiedItunes: 0,
    needsReview: 0,
    missing: 0,
    errors: 0
  };

  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i];
    const prefix = `[${i + 1}/${tracks.length}] ${tr.title} — ${tr.artist}`;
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
        useGemini,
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
      if (result.release_year) {
        const era = yearToEraBucket(result.release_year);
        if (era) patch.era = era;
      }

      if (!dryRun) {
        await patchTrack(tr.id, patch);
      }

      if (result.year_status === 'verified') {
        if (result.release_year_source === 'spotify') stats.verifiedSpotify += 1;
        else stats.verifiedItunes += 1;
      } else if (result.year_status === 'needs_review') {
        stats.needsReview += 1;
      } else {
        stats.missing += 1;
      }

      console.log(
        `${prefix} -> ${result.year_status.toUpperCase()} (${result.release_year ?? 'none'} via ${result.release_year_source ?? 'none'})` +
          ` [SP:${result.spotify_year ?? '-'}${result.spotify_album_type ? `/${result.spotify_album_type}` : ''}, MB:${result.musicbrainz_year ?? '-'}, iT:${result.itunes_year ?? '-'}${result.gemini_suggested_year ? `, Gem:${result.gemini_suggested_year}` : ''}]` +
          ` layers=${result.layersRan.join('>')}` +
          (dryRun ? ' (dry-run)' : '')
      );
    } catch (err) {
      stats.errors += 1;
      console.error(`${prefix} -> ERROR: ${err?.message || err}`);
    }
  }

  console.log('\nBackfill Summary:', stats);
}

main().catch((err) => {
  console.error('Fatal backfill error:', err?.message || err);
  process.exit(1);
});
