import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { openAddToCoupleListModal, openAddToPlaylistModal, openUseTrackModal } from './modals.js';
import { escapeHtml } from './trackRow.js';

function getYouTubeId(url = '') {
  const match = url.match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{6,})/);
  return match ? match[1] : null;
}

function getSpotifyTrackId(url = '') {
  const match = url.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/);
  return match ? match[1] : null;
}

// Loads Spotify Embed IFrame API once and triggers EmbedController.play() when ready
let spotifyApiPromise = null;
let activeSpotifyController = null;
function loadSpotifyIframeApi() {
  if (window.SpotifyIframeApi) return Promise.resolve(window.SpotifyIframeApi);
  if (spotifyApiPromise) return spotifyApiPromise;

  spotifyApiPromise = new Promise((resolve) => {
    const prevReady = window.onSpotifyIframeApiReady;
    window.onSpotifyIframeApiReady = (IFrameAPI) => {
      window.SpotifyIframeApi = IFrameAPI;
      if (typeof prevReady === 'function') prevReady(IFrameAPI);
      resolve(IFrameAPI);
    };
    const script = document.createElement('script');
    script.src = 'https://open.spotify.com/embed/iframe-api/v1';
    script.async = true;
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
    setTimeout(() => resolve(window.SpotifyIframeApi || null), 2800);
  });
  return spotifyApiPromise;
}

export function mountSpotifyAutoPlayer(spId) {
  const host = document.getElementById('np-spotify-mount');
  activeSpotifyController = null;
  if (!host || !spId) return;

  loadSpotifyIframeApi().then((IFrameAPI) => {
    const stillHost = document.getElementById('np-spotify-mount');
    if (!stillHost) return;
    if (!IFrameAPI) {
      stillHost.innerHTML = `<iframe class="np-iframe np-iframe--spotify" src="https://open.spotify.com/embed/track/${escapeHtml(spId)}?utm_source=generator" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe>`;
      return;
    }
    stillHost.innerHTML = '';
    IFrameAPI.createController(
      stillHost,
      { uri: `spotify:track:${spId}`, height: '152' },
      (EmbedController) => {
        activeSpotifyController = EmbedController;
        try {
          if (!store.state.nowPlayingPaused) EmbedController.play();
        } catch {
          // Browser may require direct click on Spotify iframe depending on session
        }
      }
    );
  });
}

export function syncNowPlayingPauseState(paused) {
  if (activeSpotifyController) {
    try {
      if (paused) {
        if (typeof activeSpotifyController.pause === 'function') activeSpotifyController.pause();
        else if (typeof activeSpotifyController.togglePlay === 'function') activeSpotifyController.togglePlay();
      } else {
        if (typeof activeSpotifyController.resume === 'function') activeSpotifyController.resume();
        else if (typeof activeSpotifyController.play === 'function') activeSpotifyController.play();
        else if (typeof activeSpotifyController.togglePlay === 'function') activeSpotifyController.togglePlay();
      }
    } catch {
      // Ignore cross-origin embed controller issues
    }
  }
  const yt = document.getElementById('np-yt-iframe');
  if (yt?.contentWindow) {
    yt.contentWindow.postMessage(
      JSON.stringify({ event: 'command', func: paused ? 'pauseVideo' : 'playVideo', args: [] }),
      '*'
    );
  }
  const sc = document.getElementById('np-sc-iframe');
  if (sc?.contentWindow) {
    sc.contentWindow.postMessage(JSON.stringify({ method: paused ? 'pause' : 'play' }), '*');
  }
}

export function renderNowPlayingPanelHtml() {
  const { nowPlayingTrackId, nowPlayingPlatform, tracks, likedTrackIds } = store.state;
  if (!nowPlayingTrackId) return '';

  const track = tracks.find((t) => t.id === nowPlayingTrackId);
  if (!track) return '';

  const ytUrl = track.youtubeUrl || (track.source === 'YouTube' ? track.url : '');
  const spUrl = track.spotifyUrl || (track.source === 'Spotify' ? track.url : '');
  const scUrl = track.soundcloudUrl || (track.source === 'SoundCloud' ? track.url : '');

  const ytId = getYouTubeId(ytUrl);
  const spId = getSpotifyTrackId(spUrl);

  let mode = nowPlayingPlatform;
  if (mode === 'auto') {
    if (track.source === 'Spotify' && spId) mode = 'spotify';
    else if (track.source === 'SoundCloud' && scUrl) mode = 'soundcloud';
    else if (track.source === 'YouTube' && ytId) mode = 'youtube';
    else if (spId) mode = 'spotify';
    else if (scUrl) mode = 'soundcloud';
    else if (ytId) mode = 'youtube';
  }

  const isLiked = likedTrackIds.includes(track.id);

  return `
    <div class="now-playing-panel" aria-label="Now Playing" data-np-track="${track.id}" data-np-mode="${mode}" data-sp-id="${spId || ''}">
      <div class="now-playing-header">
        <span style="font-size:11px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:var(--ink-soft);">NOW PLAYING</span>
        <button class="icon-action-btn" id="close-now-playing" title="Close player" style="color:var(--ink);">✕</button>
      </div>

      <div style="margin-bottom:14px;">
        <h3 style="margin:0 0 4px;font-size:18px;font-weight:800;line-height:1.2;color:var(--ink);">${escapeHtml(track.title)}</h3>
        <div style="font-size:13px;color:var(--ink-soft);">${escapeHtml(track.artist)}</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">
          <span class="np-chip">${escapeHtml(track.duration)}</span>
          <span class="np-chip">${escapeHtml(track.language)}</span>
          ${track.genre ? `<span class="np-chip">${escapeHtml(track.genre)}</span>` : ''}
          ${track.pace ? `<span class="np-chip">${escapeHtml(track.pace)}</span>` : ''}
        </div>
      </div>

      <div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap;">
        ${spId ? `<button class="np-mode-btn ${mode === 'spotify' ? 'is-active' : ''}" data-np-mode="spotify">Spotify</button>` : ''}
        ${scUrl ? `<button class="np-mode-btn ${mode === 'soundcloud' ? 'is-active' : ''}" data-np-mode="soundcloud">SoundCloud</button>` : ''}
        ${ytId ? `<button class="np-mode-btn ${mode === 'youtube' ? 'is-active' : ''}" data-np-mode="youtube">YouTube</button>` : ''}
      </div>

      <div class="np-embed-box">
        ${
          mode === 'spotify' && spId
            ? `<div id="np-spotify-mount" style="min-height:152px;">
                <iframe class="np-iframe np-iframe--spotify" src="https://open.spotify.com/embed/track/${escapeHtml(spId)}?utm_source=generator" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe>
              </div>`
            : mode === 'soundcloud' && scUrl
            ? `
          <iframe
            id="np-sc-iframe"
            class="np-iframe np-iframe--spotify"
            scrolling="no"
            frameborder="no"
            allow="autoplay"
            src="https://w.soundcloud.com/player/?url=${encodeURIComponent(scUrl)}&color=%2316181d&auto_play=true&hide_related=true&show_comments=false&show_user=true&show_reposts=false&show_teaser=false"
          ></iframe>`
            : mode === 'youtube' && ytId
            ? `
          <iframe
            id="np-yt-iframe"
            class="np-iframe"
            src="https://www.youtube-nocookie.com/embed/${escapeHtml(ytId)}?autoplay=1&enablejsapi=1&rel=0"
            title="${escapeHtml(track.title)}"
            referrerpolicy="strict-origin-when-cross-origin"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowfullscreen
          ></iframe>
          <div style="font-size:11px;color:var(--ink-soft);padding:8px 10px;line-height:1.4;background:rgba(255,255,255,0.65);">
            Some music labels disable third-party YouTube embeds. If blocked, switch to Spotify/SoundCloud above or click <strong>Open on YouTube ↗</strong> below.
          </div>`
            : `
          <div style="padding:18px;text-align:center;font-size:12.5px;color:var(--ink-soft);">
            No embeddable preview link for this track. Open directly on the platform below.
          </div>`
        }
      </div>

      ${
        track.notes
          ? `
        <div style="margin-top:12px;padding:10px 12px;border-radius:12px;background:rgba(255,255,255,0.72);border:1px solid var(--line-soft);font-size:12px;line-height:1.45;color:var(--ink);">
          <strong style="display:block;font-size:10.5px;text-transform:uppercase;letter-spacing:0.05em;color:var(--ink-soft);margin-bottom:2px;">Editor Cue Note</strong>
          ${escapeHtml(track.notes)}
        </div>`
          : ''
      }

      <div style="margin-top:14px;display:flex;flex-direction:column;gap:8px;">
        <button class="btn-pill-dark" id="np-use-track" style="width:100%;">
          ${icons.checkCircle} USE THIS TRACK
        </button>
        <div style="display:flex;gap:8px;">
          <button class="btn-pill-outline btn-sm" id="np-add-couple" style="flex:1;">${icons.coupleAdd} Couple List</button>
          <button class="btn-pill-outline btn-sm" id="np-add-playlist" style="flex:1;">${icons.plusCircle} Playlist</button>
          <button class="icon-action-btn ${isLiked ? 'is-liked' : ''}" id="np-toggle-like" style="color:${isLiked ? '#dc2626' : 'var(--ink)'};border-color:rgba(22,24,29,0.2);" title="Like">${icons.heart(isLiked)}</button>
        </div>
      </div>

      <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line-soft);display:flex;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--ink-soft);font-weight:600;">
        ${spUrl ? `<a href="${escapeHtml(spUrl)}" target="_blank" rel="noopener noreferrer" style="opacity:0.85;text-decoration:underline;">Open on Spotify ↗</a>` : ''}
        ${scUrl ? `<a href="${escapeHtml(scUrl)}" target="_blank" rel="noopener noreferrer" style="opacity:0.85;text-decoration:underline;">Open on SoundCloud ↗</a>` : ''}
        ${ytUrl ? `<a href="${escapeHtml(ytUrl)}" target="_blank" rel="noopener noreferrer" style="opacity:0.85;text-decoration:underline;">Open on YouTube ↗</a>` : ''}
      </div>
    </div>
  `;
}

export function bindNowPlayingEvents() {
  const id = store.state.nowPlayingTrackId;
  if (!id) return;

  const panel = document.querySelector('.now-playing-panel');
  if (panel?.dataset.npMode === 'spotify' && panel?.dataset.spId) {
    mountSpotifyAutoPlayer(panel.dataset.spId);
  }

  document.getElementById('close-now-playing')?.addEventListener('click', () => {
    store.closeNowPlaying();
  });

  document.querySelectorAll('.np-mode-btn[data-np-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.openNowPlaying(id, btn.dataset.npMode);
    });
  });

  document.getElementById('np-use-track')?.addEventListener('click', () => openUseTrackModal(id));
  document.getElementById('np-add-couple')?.addEventListener('click', () => openAddToCoupleListModal(id));
  document.getElementById('np-add-playlist')?.addEventListener('click', () => openAddToPlaylistModal(id));
  document.getElementById('np-toggle-like')?.addEventListener('click', () => store.toggleLike(id));
}
