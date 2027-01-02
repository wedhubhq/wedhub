import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getYouTubeId,
  getSpotifyTrackId,
  resolveNowPlayingContext
} from '../../src/utils/playbackPlatform.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const panelSrc = fs.readFileSync(path.join(root, 'src/components/nowPlayingPanel.js'), 'utf8');

test('dual-link track always resolves to YouTube on auto (even with source=Spotify or empty source)', () => {
  const withSpotifySource = resolveNowPlayingContext(
    {
      title: 'Dual Track',
      source: 'Spotify',
      url: 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh',
      spotifyUrl: 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh',
      youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      soundcloudUrl: 'https://soundcloud.com/artist/dual-track'
    },
    'auto'
  );
  assert.equal(withSpotifySource.mode, 'youtube');
  assert.equal(withSpotifySource.ytId, 'dQw4w9WgXcQ');
  assert.equal(withSpotifySource.spId, '4iV5W9uYEdYUVa79Axb7Rh');

  const withEmptySource = resolveNowPlayingContext(
    {
      title: 'Dual Track No Source',
      source: '',
      url: 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh',
      spotifyUrl: 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh',
      youtubeUrl: 'https://youtu.be/abc123XYZ99'
    },
    'auto'
  );
  assert.equal(withEmptySource.mode, 'youtube');
  assert.equal(withEmptySource.ytId, 'abc123XYZ99');
});

test('Spotify-only track falls back to Spotify on auto', () => {
  const ctx = resolveNowPlayingContext(
    {
      title: 'Spotify Only',
      source: '',
      url: 'https://open.spotify.com/intl-en/track/6rqhFgbbKwnb9MLmUQDhG6',
      spotifyUrl: 'https://open.spotify.com/intl-en/track/6rqhFgbbKwnb9MLmUQDhG6',
      youtubeUrl: ''
    },
    'auto'
  );
  assert.equal(ctx.mode, 'spotify');
  assert.equal(ctx.spId, '6rqhFgbbKwnb9MLmUQDhG6');
  assert.equal(ctx.ytId, null);
});

test('SoundCloud-only track falls back to SoundCloud on auto', () => {
  const ctx = resolveNowPlayingContext(
    {
      title: 'SC Only',
      source: '',
      url: 'https://soundcloud.com/wedhub/test-track'
    },
    'auto'
  );
  assert.equal(ctx.mode, 'soundcloud');
  assert.equal(ctx.ytId, null);
  assert.equal(ctx.spId, null);
  assert.equal(ctx.scUrl, 'https://soundcloud.com/wedhub/test-track');
});

test('fresh non-curator RPC row shapes resolve to YouTube first', () => {
  // Raw snake_case row from _project_catalog_track (no `source` column projected)
  const rawRpcRow = {
    id: 't-rpc-1',
    title: 'Fresh RPC Track',
    url: 'https://open.spotify.com/intl-en/track/4iV5W9uYEdYUVa79Axb7Rh',
    spotify_url: 'https://open.spotify.com/intl-en/track/4iV5W9uYEdYUVa79Axb7Rh',
    youtube_url: 'https://music.youtube.com/watch?v=xYz987_abCD',
    soundcloud_url: ''
  };
  const ctxRaw = resolveNowPlayingContext(rawRpcRow);
  assert.equal(ctxRaw.mode, 'youtube');
  assert.equal(ctxRaw.ytId, 'xYz987_abCD');
  assert.equal(ctxRaw.spId, '4iV5W9uYEdYUVa79Axb7Rh');

  // dbToTrack-equivalent shape (source === '')
  const mappedNonCurator = {
    id: 't-rpc-2',
    title: 'Mapped RPC Track',
    source: '',
    url: 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh',
    spotifyUrl: 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh',
    youtubeUrl: 'https://youtu.be/AbCdEf12345',
    soundcloudUrl: ''
  };
  assert.equal(resolveNowPlayingContext(mappedNonCurator, 'auto').mode, 'youtube');
  assert.equal(getYouTubeId('https://www.youtube.com/live/LiveVid999?feature=share'), 'LiveVid999');
  assert.equal(getSpotifyTrackId('https://open.spotify.com/intl-en/track/6rqhFgbbKwnb9MLmUQDhG6?si=1'), '6rqhFgbbKwnb9MLmUQDhG6');
});

test('manual platform tab switches are honored when available and fall back safely', () => {
  const dual = {
    youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    spotifyUrl: 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh',
    soundcloudUrl: 'https://soundcloud.com/artist/track'
  };
  assert.equal(resolveNowPlayingContext(dual, 'spotify').mode, 'spotify');
  assert.equal(resolveNowPlayingContext(dual, 'soundcloud').mode, 'soundcloud');
  assert.equal(resolveNowPlayingContext(dual, 'youtube').mode, 'youtube');

  const ytOnly = { youtubeUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };
  assert.equal(resolveNowPlayingContext(ytOnly, 'spotify').mode, 'youtube');
  assert.equal(resolveNowPlayingContext(null, 'auto').mode, 'auto');
});

test('nowPlayingPanel.js renders YouTube tab first with active state and preserves queue on tab switch', () => {
  const fnStart = panelSrc.indexOf('export function renderNowPlayingPlatformSwitcherHtml');
  const fnEnd = panelSrc.indexOf('export function renderNowPlayingEmbedBoxHtml', fnStart);
  const switcher = panelSrc.slice(fnStart, fnEnd);
  const ytIdx = switcher.indexOf('data-np-mode="youtube"');
  const spIdx = switcher.indexOf('data-np-mode="spotify"');
  const scIdx = switcher.indexOf('data-np-mode="soundcloud"');
  assert.ok(ytIdx > -1 && spIdx > ytIdx && scIdx > spIdx, 'Expected YouTube -> Spotify -> SoundCloud tab order');
  assert.match(switcher, /np-mode-btn \$\{mode === 'youtube' \? 'is-active' : ''\}/);
  assert.match(panelSrc, /handcraftedPlaylistId:\s*store\.state\.nowPlayingQueuePlaylistId/);
});
