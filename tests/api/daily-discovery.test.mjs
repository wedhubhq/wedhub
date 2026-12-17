// End-to-end mocked tests for /api/cron/daily-discovery and UI status banner formatting.
// All external network calls are faked in-memory; nothing touches Supabase, Spotify, Gemini, or YouTube.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://fake.supabase.test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'fake-publishable';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service';
process.env.GEMINI_API_KEY_PAID = 'fake-paid-gemini';
process.env.SPOTIFY_CLIENT_ID = 'fake-sp-id';
process.env.SPOTIFY_CLIENT_SECRET = 'fake-sp-secret';
process.env.CRON_SECRET = 'test-cron-secret-12345';

const { GET: discoveryGet, POST: discoveryPost } = await import('../../api/cron/daily-discovery.js');
const { clearEnrichmentCachesForTesting } = await import('../../api/_lib/enrichTrack.js');
const { formatDiscoveryRunSummary } = await import('../../src/utils/discoveryPlayer.js');

const realFetch = globalThis.fetch;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeReq(method, url, { token, body } = {}) {
  const headers = new Headers();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
}

let scenario;

beforeEach(() => {
  clearEnrichmentCachesForTesting();
  scenario = {
    mode: 'happy', // happy | zero_funnel | proposal_fail
    insertedPayloads: []
  };

  const todayIso = new Date().toISOString().slice(0, 10);
  const oldIso = '2022-01-15';

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);

    // Supabase Auth + Role check
    if (u.endsWith('/auth/v1/user')) {
      const tok = (opts.headers?.Authorization || opts.headers?.get?.('Authorization') || '').replace('Bearer ', '');
      if (tok === 'curator-token') return json({ id: 'u-curator', email: 'c@wedhub.test' });
      return json({ msg: 'Invalid JWT' }, 401);
    }
    if (u.includes('/rest/v1/profiles')) return json([{ role: 'wedhub_admin' }]);
    if (u.includes('/rest/v1/platform_admins')) return json([]);
    if (u.includes('/rest/v1/filter_sections')) return json([]);
    if (u.includes('/rest/v1/app_config')) return json([]);
    if (u.includes('/rest/v1/tracks')) {
      return json([{ title: 'Existing Dup Song', artist: 'Dup Artist', spotify_url: 'https://open.spotify.com/track/dup123456789012345' }]);
    }
    if (u.includes('/rest/v1/discovery_queue')) {
      if ((opts.method || 'GET').toUpperCase() === 'POST') {
        const parsed = JSON.parse(opts.body || '{}');
        scenario.insertedPayloads.push(parsed);
        return json([{ id: `dq-${scenario.insertedPayloads.length}`, ...parsed }], 201);
      }
      return json([]);
    }

    // Spotify Token & Search
    if (u.includes('accounts.spotify.com/api/token')) {
      return json({ access_token: 'sp-token', expires_in: 3600 });
    }
    if (u.includes('api.spotify.com/v1/search')) {
      const q = new URL(u).searchParams.get('q') || '';
      if (q.includes('Golden Joy Track')) {
        return json({
          tracks: {
            items: [
              {
                id: '5GoldenJoy123456789012',
                name: 'Golden Joy Track',
                artists: [{ name: 'Asha' }, { name: 'Rohan' }],
                album: { name: 'Golden Joy Single', release_date: todayIso, release_date_precision: 'day' },
                duration_ms: 205000,
                preview_url: '',
                external_urls: { spotify: 'https://open.spotify.com/track/5GoldenJoy123456789012' }
              }
            ]
          }
        });
      }
      if (q.includes('Old Classic')) {
        return json({
          tracks: {
            items: [
              {
                id: '5OldClassic12345678901',
                name: 'Old Classic',
                artists: [{ name: 'Vintage Singer' }],
                album: { name: 'Old Film', release_date: oldIso, release_date_precision: 'day' },
                duration_ms: 210000,
                preview_url: '',
                external_urls: { spotify: 'https://open.spotify.com/track/5OldClassic12345678901' }
              }
            ]
          }
        });
      }
      if (q.includes('Short Clip Song')) {
        return json({
          tracks: {
            items: [
              {
                id: '5ShortClip123456789012',
                name: 'Short Clip Song',
                artists: [{ name: 'Clip Artist' }],
                album: { name: 'Clip Single', release_date: todayIso, release_date_precision: 'day' },
                duration_ms: 195000,
                preview_url: '',
                external_urls: { spotify: 'https://open.spotify.com/track/5ShortClip123456789012' }
              }
            ]
          }
        });
      }
      return json({ tracks: { items: [] } });
    }

    // YouTube Innertube Search + Player Context + oEmbed
    if (u.includes('youtube.com/youtubei/v1/search')) {
      const parsed = JSON.parse(opts.body || '{}');
      const vid = String(parsed.query || '').includes('Short Clip Song') ? 'ShortVid999' : 'HappyVid111';
      return new Response(JSON.stringify({ videoId: vid }), { status: 200 });
    }
    if (u.includes('youtube.com/oembed')) {
      const target = new URL(u).searchParams.get('url') || '';
      if (target.includes('ShortVid999')) {
        return json({ title: 'Short Clip Song #shorts', author_name: 'Clip Artist' });
      }
      return json({ title: 'Golden Joy Track (Official Video)', author_name: 'Asha' });
    }
    if (u.includes('youtube.com/youtubei/v1/player')) {
      const parsed = JSON.parse(opts.body || '{}');
      if (parsed.videoId === 'ShortVid999') {
        return json({ videoDetails: { title: 'Short Clip Song #shorts', author: 'Clip Artist', lengthSeconds: '48' } });
      }
      return json({
        videoDetails: {
          title: 'Golden Joy Track (Official Video)',
          author: 'Asha',
          lengthSeconds: '205',
          shortDescription: 'A joyful romantic track celebrating togetherness.'
        }
      });
    }

    // iTunes / MusicBrainz / LRCLIB / Deezer / Wiki
    if (u.includes('itunes.apple.com/search')) return json({ results: [] });
    if (u.includes('musicbrainz.org/')) return json({ recordings: [] });
    if (u.includes('lrclib.net/')) return json([], 200);
    if (u.includes('api.deezer.com/')) return json({ data: [] });
    if (u.includes('wikipedia.org/')) return json({ query: { search: [] } });

    // Gemini Proposal + Gemini Track Enrichment
    if (u.includes('generativelanguage.googleapis.com')) {
      if (scenario.mode === 'proposal_fail') {
        return json({ error: { message: 'Upstream quota exceeded' } }, 429);
      }
      const bodyStr = String(opts.body || '');
      const isProposal = bodyStr.includes('Propose') || bodyStr.includes('proposeFresh') || bodyStr.includes('discovering fresh wedding-appropriate');
      if (isProposal) {
        const candidates =
          scenario.mode === 'happy'
            ? [
                {
                  title: 'Golden Joy Track',
                  artist: 'Asha, Rohan',
                  lane: 'Hindi Indie / Romantic',
                  releaseDate: todayIso,
                  discoveryReason: 'Warm joyful acoustic wedding track'
                },
                {
                  title: 'Golden Joy Track',
                  artist: 'Asha, Rohan',
                  lane: 'Hindi Indie / Romantic',
                  releaseDate: todayIso,
                  discoveryReason: 'Duplicate in same batch'
                },
                {
                  title: 'Missing On Spotify',
                  artist: 'Unknown Indie',
                  lane: 'Hindi Indie / Romantic',
                  releaseDate: todayIso,
                  discoveryReason: 'Joyful indie release'
                },
                {
                  title: 'Old Classic',
                  artist: 'Vintage Singer',
                  lane: 'Marathi',
                  releaseDate: todayIso,
                  discoveryReason: 'Happy song but old release'
                },
                {
                  title: 'Short Clip Song',
                  artist: 'Clip Artist',
                  lane: 'English Indie',
                  releaseDate: todayIso,
                  discoveryReason: 'Happy track'
                },
                {
                  title: 'Sad Heartbreak Tune',
                  artist: 'Blue Artist',
                  lane: 'Hindi Indie / Romantic',
                  releaseDate: todayIso,
                  discoveryReason: 'Heartbreak longing track'
                }
              ]
            : [
                {
                  title: 'Existing Dup Song',
                  artist: 'Dup Artist',
                  lane: 'Hindi Indie / Romantic',
                  releaseDate: todayIso,
                  discoveryReason: 'Duplicate of catalog'
                },
                {
                  title: 'Missing On Spotify',
                  artist: 'Ghost Singer',
                  lane: 'Marathi',
                  releaseDate: todayIso,
                  discoveryReason: 'Joyful song'
                },
                {
                  title: 'Old Classic',
                  artist: 'Vintage Singer',
                  lane: 'Marathi',
                  releaseDate: todayIso,
                  discoveryReason: 'Happy old track'
                },
                {
                  title: 'Short Clip Song',
                  artist: 'Clip Artist',
                  lane: 'English Indie',
                  releaseDate: todayIso,
                  discoveryReason: 'Happy clip'
                },
                {
                  title: 'Sad Heartbreak Tune',
                  artist: 'Blue Artist',
                  lane: 'Hindi Indie / Romantic',
                  releaseDate: todayIso,
                  discoveryReason: 'Separation longing sadness'
                }
              ];
        return json({
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 80 },
          candidates: [{ content: { parts: [{ text: JSON.stringify({ candidates }) }] } }]
        });
      }

      // Layer 2 track enrichment JSON
      return json({
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 60 },
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    cleanTitle: 'Golden Joy Track',
                    cleanArtists: ['Asha', 'Rohan'],
                    moodVerdict: 'happy_wedding_safe',
                    moodWarningReason: '',
                    sadWarning: false,
                    sadReason: '',
                    vocalType: 'With Lyrics',
                    vocals: 'Duet',
                    language: ['Hindi'],
                    era: 'Modern',
                    pace: 'Mid',
                    instruments: ['Acoustic Guitar'],
                    genres: ['Indie'],
                    feels: ['Romantic', 'Happy / Joyful'],
                    events: ['Wedding'],
                    catalogStyle: 'south_asian',
                    hiddenKeywords: ['bridal smile', 'warm vows', 'indie romance', 'family cheer']
                  })
                }
              ]
            }
          }
        ]
      });
    }

    return json({ error: `Unmocked URL ${u}` }, 500);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test('daily-discovery: rejects unauthorized requests with 401 and accepts CRON_SECRET Bearer', async () => {
  const unauthRes = await discoveryGet(makeReq('GET', 'https://wedhub.test/api/cron/daily-discovery'));
  assert.equal(unauthRes.status, 401);

  const cronRes = await discoveryGet(
    makeReq('GET', 'https://wedhub.test/api/cron/daily-discovery', { token: 'test-cron-secret-12345' })
  );
  assert.equal(cronRes.status, 200);
  const data = await cronRes.json();
  assert.equal(data.ok, true);
  assert.equal(data.queued, 1);
});

test('daily-discovery: happy path queues YT-first row, returns funnel + per-stage timings, and formats success banner', async () => {
  const res = await discoveryPost(
    makeReq('POST', 'https://wedhub.test/api/cron/daily-discovery', {
      token: 'curator-token',
      body: { force: true }
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.queued, 1);
  assert.equal(data.insertedCount, 1);
  assert.equal(data.dup >= 1, true);
  assert.equal(data.spotifyMiss, 1);
  assert.equal(data.tooOld, 1);
  assert.equal(data.clipShort, 1);
  assert.equal(data.moodRejected, 1);
  assert.equal(data.timedOut, false);
  for (const k of ['ytMs', 'spotifyMs', 'itunesMs', 'mbMs', 'wikiMs', 'lyricsMs', 'geminiMs', 'totalMs']) {
    assert.equal(typeof data.timings[k], 'number');
  }

  assert.equal(scenario.insertedPayloads.length, 1);
  const saved = scenario.insertedPayloads[0];
  assert.equal(saved.platform, 'YouTube');
  assert.equal(saved.primary_url, 'https://www.youtube.com/watch?v=HappyVid111');
  assert.equal(saved.youtube_url, 'https://www.youtube.com/watch?v=HappyVid111');
  assert.equal(saved.artist, 'Asha | Rohan');

  const banner = formatDiscoveryRunSummary(data);
  assert.equal(banner.tone, 'success');
  assert.match(banner.headline, /Queued 1 fresh track/);
});

test('daily-discovery: 0-track run returns explicit drop-off breakdown and formats empty banner (no silent reset)', async () => {
  scenario.mode = 'zero_funnel';
  const res = await discoveryPost(
    makeReq('POST', 'https://wedhub.test/api/cron/daily-discovery', {
      token: 'curator-token',
      body: { force: true }
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.queued, 0);
  assert.equal(data.dup >= 1, true);
  assert.equal(data.spotifyMiss >= 1, true);
  assert.equal(data.tooOld >= 1, true);
  assert.equal(data.clipShort >= 1, true);
  assert.equal(data.moodRejected >= 1, true);

  const banner = formatDiscoveryRunSummary(data);
  assert.equal(banner.tone, 'empty');
  assert.match(banner.headline, /0 new tracks queued/);
  assert.match(banner.detail, /missed Spotify/);
  assert.match(banner.detail, /too old/);
  assert.match(banner.detail, /mood-rejected/);
});

test('daily-discovery: non-2xx and timeout responses preserve visible error/timeout state in banner formatter', async () => {
  scenario.mode = 'proposal_fail';
  const res = await discoveryPost(
    makeReq('POST', 'https://wedhub.test/api/cron/daily-discovery', {
      token: 'curator-token',
      body: { force: true }
    })
  );
  assert.equal(res.status, 502);
  const data = await res.json();
  assert.equal(data.ok, false);
  assert.match(data.error, /Gemini discovery proposal failed/);

  const errBanner = formatDiscoveryRunSummary(data);
  assert.equal(errBanner.tone, 'error');
  assert.match(errBanner.detail, /Gemini discovery proposal failed/);

  const timeoutBanner = formatDiscoveryRunSummary({
    ok: false,
    timedOut: true,
    error: 'Discovery request timed out after 240s',
    proposed: 20,
    queued: 0,
    spotifyMiss: 8,
    tooOld: 7
  });
  assert.equal(timeoutBanner.tone, 'timeout');
  assert.match(timeoutBanner.headline, /time budget/);
  assert.match(timeoutBanner.detail, /8 missed Spotify, 7 too old/);
});
