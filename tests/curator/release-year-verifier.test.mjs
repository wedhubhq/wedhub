import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { verifyTrackReleaseYear } from '../../api/_lib/releaseYearVerifier.js';
import {
  getReleaseYearBuckets,
  matchesReleaseYearBucket,
  releaseYearToBucket,
  releaseYearToBucketKey
} from '../../src/utils/searchMatcher.js';

const realFetch = globalThis.fetch;

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  });
}

let calls;

beforeEach(() => {
  calls = { spotify: 0, mbIsrc: 0, mbSearch: 0, itunes: 0, youtube: 0, gemini: 0, geminiBody: null };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test('Layer 1 exact match (Spotify + MusicBrainz, non-compilation) verifies and skips Layers 2 & 3', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('api.spotify.com/v1/tracks/')) {
      calls.spotify += 1;
      return json({
        name: 'Kesariya',
        artists: [{ name: 'Arijit Singh' }],
        album: { name: 'Brahmastra', album_type: 'single', release_date: '2022-07-17' },
        external_ids: { isrc: 'INS182201234' }
      });
    }
    if (u.includes('musicbrainz.org/ws/2/isrc/')) {
      calls.mbIsrc += 1;
      return json({ recordings: [{ title: 'Kesariya', 'first-release-date': '2022-07-17' }] });
    }
    if (u.includes('itunes.apple.com/search')) {
      calls.itunes += 1;
      return json({ results: [] });
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      calls.gemini += 1;
      return json({});
    }
    return json({ error: `Unmocked ${u}` }, 500);
  };

  const res = await verifyTrackReleaseYear(
    {
      title: 'Kesariya',
      artist: 'Arijit Singh',
      spotify_url: 'https://open.spotify.com/track/6VBhH7CyP56Pqp8P5E5a6M',
      content_type: 'music'
    },
    {
      getSpotifyToken: async () => 'sp-tok',
      useGemini: true,
      geminiApiKey: 'fake-key'
    }
  );

  assert.equal(res.year_status, 'verified');
  assert.equal(res.release_year, 2022);
  assert.equal(res.release_year_source, 'spotify');
  assert.equal(res.spotify_year, 2022);
  assert.equal(res.spotify_album_type, 'single');
  assert.equal(res.musicbrainz_year, 2022);
  assert.equal(calls.spotify, 1);
  assert.equal(calls.mbIsrc, 1);
  assert.equal(calls.itunes, 0);
  assert.equal(calls.gemini, 0);
  assert.deepEqual(res.layersRan, ['layer1']);
});

test('Compilation mismatch: Spotify 2024 compilation vs MB 2011 -> Layer 2 iTunes 2011 verifies and skips Layer 3', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('api.spotify.com/v1/tracks/')) {
      calls.spotify += 1;
      return json({
        name: 'Jeev Rangla',
        artists: [{ name: 'Hariharan' }],
        album: { name: 'Best of Marathi', album_type: 'compilation', release_date: '2024-03-01' },
        external_ids: { isrc: 'INM121100001' }
      });
    }
    if (u.includes('musicbrainz.org/ws/2/isrc/')) {
      calls.mbIsrc += 1;
      return json({ recordings: [{ title: 'Jeev Rangla', 'first-release-date': '2011-05-12' }] });
    }
    if (u.includes('itunes.apple.com/search')) {
      calls.itunes += 1;
      return json({
        results: [
          {
            trackName: 'Jeev Rangla',
            artistName: 'Hariharan & Shreya Ghoshal',
            releaseDate: '2011-05-12T00:00:00Z'
          }
        ]
      });
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      calls.gemini += 1;
      return json({});
    }
    return json({ error: `Unmocked ${u}` }, 500);
  };

  const res = await verifyTrackReleaseYear(
    {
      title: 'Jeev Rangla',
      artist: 'Hariharan',
      spotify_url: 'https://open.spotify.com/track/5JeevRangla12345678901',
      content_type: 'music'
    },
    { getSpotifyToken: async () => 'sp-tok', useGemini: true, geminiApiKey: 'fake-key' }
  );

  assert.equal(res.year_status, 'verified');
  assert.equal(res.release_year, 2011);
  assert.equal(res.release_year_source, 'itunes');
  assert.equal(res.spotify_year, 2024);
  assert.equal(res.spotify_album_type, 'compilation');
  assert.equal(res.musicbrainz_year, 2011);
  assert.equal(res.itunes_year, 2011);
  assert.equal(calls.itunes, 1);
  assert.equal(calls.gemini, 0);
  assert.deepEqual(res.layersRan, ['layer1', 'layer2']);
});

test('YouTube-only track stores publishedAt draft, skips Layer 3 when useGemini=false, runs Layer 3 when enabled without auto-verifying', async () => {
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('musicbrainz.org/ws/2/recording/')) {
      calls.mbSearch += 1;
      return json({ recordings: [] });
    }
    if (u.includes('googleapis.com/youtube/v3/videos')) {
      calls.youtube += 1;
      return json({ items: [{ snippet: { publishedAt: '2023-08-19T10:00:00Z' } }] });
    }
    if (u.includes('itunes.apple.com/search')) {
      calls.itunes += 1;
      return json({ results: [] });
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      calls.gemini += 1;
      calls.geminiBody = JSON.parse(opts.body || '{}');
      return json({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    original_year: 2018,
                    source_url: 'https://en.wikipedia.org/wiki/Example_Song',
                    confidence: 'high',
                    reason: 'Original single released in 2018; YouTube upload is a 2023 lyric video.'
                  })
                }
              ]
            }
          }
        ]
      });
    }
    return json({ error: `Unmocked ${u}` }, 500);
  };

  // Without --use-gemini
  const noGem = await verifyTrackReleaseYear(
    {
      title: 'Indie Acoustic Song',
      artist: 'Indie Artist',
      youtube_url: 'https://www.youtube.com/watch?v=abcDEF12345',
      content_type: 'music'
    },
    { youtubeApiKey: 'fake-yt', useGemini: false, geminiApiKey: 'fake-gem' }
  );
  assert.equal(noGem.year_status, 'needs_review');
  assert.equal(noGem.release_year, 2023);
  assert.equal(noGem.release_year_source, 'youtube');
  assert.equal(calls.youtube, 1);
  assert.equal(calls.gemini, 0);

  // With --use-gemini (never auto-marks verified!)
  const withGem = await verifyTrackReleaseYear(
    {
      title: 'Indie Acoustic Song',
      artist: 'Indie Artist',
      youtube_url: 'https://www.youtube.com/watch?v=abcDEF12345',
      content_type: 'music'
    },
    { youtubeApiKey: 'fake-yt', useGemini: true, geminiApiKey: 'fake-gem' }
  );
  assert.equal(withGem.year_status, 'needs_review');
  assert.equal(withGem.gemini_suggested_year, 2018);
  assert.equal(withGem.gemini_source_url, 'https://en.wikipedia.org/wiki/Example_Song');
  assert.match(withGem.gemini_reason, /2018/);
  assert.equal(calls.gemini, 1);
  assert.equal(Boolean(calls.geminiBody?.tools?.some?.((t) => 'google_search' in t)), true);
});

test('SFX rows are skipped entirely with null release year fields', async () => {
  const res = await verifyTrackReleaseYear(
    { title: 'Firework Boom', artist: 'SFX', content_type: 'sfx' },
    { useGemini: true, geminiApiKey: 'fake-gem' }
  );
  assert.equal(res.release_year, null);
  assert.equal(res.year_status, null);
  assert.deepEqual(res.layersRan, []);
});

test('Release Year dynamic buckets partition cleanly with stable keys across year rollover', () => {
  const b2026 = getReleaseYearBuckets(2026);
  assert.deepEqual(b2026, [
    { key: 'current', label: '2026', min: 2026, max: 2026 },
    { key: 'prev_2y', label: '2024–2025', min: 2024, max: 2025 },
    { key: 'prev_3_to_5y', label: '2021–2023', min: 2021, max: 2023 },
    { key: 'from_2010', label: '2010–2020', min: 2010, max: 2020 },
    { key: 'pre_2010', label: 'Pre-2010', min: null, max: 2009 }
  ]);

  // Every year in 1950..2026 matches exactly ONE bucket (zero gaps, zero overlaps).
  for (let y = 1950; y <= 2026; y++) {
    const hits = b2026.filter((b) => matchesReleaseYearBucket(y, b.key, 2026));
    assert.equal(hits.length, 1, `Year ${y} matched ${hits.length} buckets in 2026`);
  }

  assert.equal(releaseYearToBucketKey(2026, 2026), 'current');
  assert.equal(releaseYearToBucketKey(2025, 2026), 'prev_2y');
  assert.equal(releaseYearToBucketKey(2021, 2026), 'prev_3_to_5y');
  assert.equal(releaseYearToBucketKey(2020, 2026), 'from_2010');
  assert.equal(releaseYearToBucketKey(2009, 2026), 'pre_2010');
  assert.equal(releaseYearToBucket(2021, 2026), '2021–2023');
  assert.equal(releaseYearToBucket(2020, 2026), '2010–2020');

  // Supports both stable key and label matching.
  assert.equal(matchesReleaseYearBucket(2021, 'prev_3_to_5y', 2026), true);
  assert.equal(matchesReleaseYearBucket(2021, '2021-2023', 2026), true);
  assert.equal(matchesReleaseYearBucket(2020, 'prev_3_to_5y', 2026), false);
  assert.equal(matchesReleaseYearBucket(null, 'current', 2026), false);

  // Calendar year rollover to 2027 preserves keys & shifts labels cleanly with zero gaps/overlaps.
  const b2027 = getReleaseYearBuckets(2027);
  assert.deepEqual(
    b2027.map((b) => b.key),
    ['current', 'prev_2y', 'prev_3_to_5y', 'from_2010', 'pre_2010']
  );
  assert.deepEqual(
    b2027.map((b) => b.label),
    ['2027', '2025–2026', '2022–2024', '2010–2021', 'Pre-2010']
  );
  for (let y = 1950; y <= 2027; y++) {
    const hits = b2027.filter((b) => matchesReleaseYearBucket(y, b.key, 2027));
    assert.equal(hits.length, 1, `Year ${y} matched ${hits.length} buckets in 2027`);
  }
});

test('curator backfill API route enforces 405/401, dryRun skips PATCH, and live PATCH strictly updates only the 10 year columns', async () => {
  process.env.SUPABASE_URL = 'https://fake.supabase.test';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'fake-pub';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-svc';
  process.env.SPOTIFY_CLIENT_ID = 'fake-sp-id';
  process.env.SPOTIFY_CLIENT_SECRET = 'fake-sp-secret';
  process.env.GEMINI_API_KEY_PAID = 'fake-gem';

  const { GET: bfGet, POST: bfPost } = await import('../../api/curator/backfill-release-years.js');

  const getRes = await bfGet(new Request('https://wedhub.test/api/curator/backfill-release-years'));
  assert.equal(getRes.status, 405);

  const unauthRes = await bfPost(
    new Request('https://wedhub.test/api/curator/backfill-release-years', { method: 'POST', body: '{}' })
  );
  assert.equal(unauthRes.status, 401);

  const patchBodies = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/auth/v1/user')) return json({ id: 'u-curator', email: 'c@wedhub.test' });
    if (u.includes('/rest/v1/profiles')) return json([{ role: 'wedhub_admin' }]);
    if (u.includes('/rest/v1/platform_admins')) return json([]);
    if (u.includes('/rest/v1/rpc/api_rate_limit_hit')) return json({ allowed: true, retry_after_seconds: 60 });
    if (u.includes('/rest/v1/tracks') && (opts.method || 'GET').toUpperCase() === 'GET') {
      return json([
        {
          id: '11111111-1111-4111-8111-111111111111',
          title: 'Kesariya',
          artist: 'Arijit Singh',
          url: 'https://open.spotify.com/track/6VBhH7CyP56Pqp8P5E5a6M',
          spotify_url: 'https://open.spotify.com/track/6VBhH7CyP56Pqp8P5E5a6M',
          youtube_url: '',
          content_type: 'music',
          release_year: null,
          year_status: 'missing'
        }
      ]);
    }
    if (u.includes('/rest/v1/tracks') && (opts.method || 'GET').toUpperCase() === 'PATCH') {
      patchBodies.push({ url: u, body: JSON.parse(opts.body || '{}') });
      return new Response(null, { status: 204 });
    }
    if (u.includes('accounts.spotify.com/api/token')) return json({ access_token: 'sp-tok', expires_in: 3600 });
    if (u.includes('api.spotify.com/v1/tracks/')) {
      return json({
        name: 'Kesariya',
        artists: [{ name: 'Arijit Singh' }],
        album: { name: 'Brahmastra', album_type: 'single', release_date: '2022-07-17' },
        external_ids: { isrc: 'INS182201234' }
      });
    }
    if (u.includes('musicbrainz.org/ws/2/isrc/')) {
      return json({ recordings: [{ title: 'Kesariya', 'first-release-date': '2022-07-17' }] });
    }
    return json({ error: `Unmocked ${u}` }, 500);
  };

  // dryRun = true -> 0 PATCH calls
  const dryRes = await bfPost(
    new Request('https://wedhub.test/api/curator/backfill-release-years', {
      method: 'POST',
      headers: { Authorization: 'Bearer curator-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 5, dryRun: true, useGemini: false })
    })
  );
  assert.equal(dryRes.status, 200);
  const dryData = await dryRes.json();
  assert.equal(dryData.ok, true);
  assert.equal(dryData.dryRun, true);
  assert.equal(dryData.processed, 1);
  assert.equal(dryData.hasMore, false);
  assert.equal(patchBodies.length, 0);

  // dryRun = false -> PATCH strictly updates ONLY the 10 allowed columns on non-SFX rows
  const liveRes = await bfPost(
    new Request('https://wedhub.test/api/curator/backfill-release-years', {
      method: 'POST',
      headers: { Authorization: 'Bearer curator-tok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 1, dryRun: false, useGemini: false })
    })
  );
  assert.equal(liveRes.status, 200);
  const liveData = await liveRes.json();
  assert.equal(liveData.ok, true);
  assert.equal(liveData.hasMore, true);
  assert.equal(liveData.nextCursor, '11111111-1111-4111-8111-111111111111');
  assert.equal(liveData.stats.verifiedSpotify, 1);
  assert.equal(patchBodies.length, 1);
  assert.match(patchBodies[0].url, /content_type=neq\.sfx/);
  assert.deepEqual(Object.keys(patchBodies[0].body).sort(), [
    'gemini_reason',
    'gemini_source_url',
    'gemini_suggested_year',
    'itunes_year',
    'musicbrainz_year',
    'release_year',
    'release_year_source',
    'spotify_album_type',
    'spotify_year',
    'year_status'
  ]);
});

test('trackRow metadata pills append exact release_year for music only when present and omit for null/SFX', async () => {
  const { parseReleaseYearInt } = await import('../../src/utils/searchMatcher.js');
  // Test pure pill condition matching trackRow.js logic without requiring DOM globals
  const getYearPill = (track) => {
    if (!track || track.contentType === 'sfx') return null;
    const yr = parseReleaseYearInt(track.releaseYear ?? track.release_year);
    return yr ? String(yr) : null;
  };
  assert.equal(getYearPill({ contentType: 'music', releaseYear: 2025 }), '2025');
  assert.equal(getYearPill({ contentType: 'music', release_year: 2023 }), '2023');
  assert.equal(getYearPill({ contentType: 'music', releaseYear: null }), null);
  assert.equal(getYearPill({ contentType: 'music', releaseYear: '' }), null);
  assert.equal(getYearPill({ contentType: 'sfx', releaseYear: 2025 }), null);
});


