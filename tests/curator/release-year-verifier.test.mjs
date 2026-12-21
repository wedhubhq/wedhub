import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { verifyTrackReleaseYear } from '../../api/_lib/releaseYearVerifier.js';
import {
  RELEASE_YEAR_BUCKETS,
  matchesReleaseYearBucket,
  releaseYearToBucket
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

test('Release Year bucket matching covers all 5 buckets cleanly', () => {
  assert.deepEqual(RELEASE_YEAR_BUCKETS, ['2026', '2024–2025', '2020–2023', '2010–2019', 'Pre-2010']);
  assert.equal(releaseYearToBucket(2026), '2026');
  assert.equal(releaseYearToBucket(2025), '2024–2025');
  assert.equal(releaseYearToBucket(2024), '2024–2025');
  assert.equal(releaseYearToBucket(2020), '2020–2023');
  assert.equal(releaseYearToBucket(2015), '2010–2019');
  assert.equal(releaseYearToBucket(2009), 'Pre-2010');
  assert.equal(matchesReleaseYearBucket(2026, '2026'), true);
  assert.equal(matchesReleaseYearBucket(2025, '2024–2025'), true);
  assert.equal(matchesReleaseYearBucket(2021, '2020-2023'), true);
  assert.equal(matchesReleaseYearBucket(2011, '2010–2019'), true);
  assert.equal(matchesReleaseYearBucket(1998, 'Pre-2010'), true);
  assert.equal(matchesReleaseYearBucket(null, '2026'), false);
  assert.equal(matchesReleaseYearBucket(2019, '2020–2023'), false);
});
