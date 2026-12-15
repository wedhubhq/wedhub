import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { openAddToCoupleListModal, openAddToPlaylistModal, openUseTrackModal, openWishlistNoteModal } from './modals.js';
import { escapeHtml } from './trackRow.js';
import { normalizeLanguages, splitMultiValue } from '../utils/searchMatcher.js';

export function isMobileInlineViewport() {
  return typeof window !== 'undefined' && window.innerWidth < 768;
}

export function getYouTubeId(url = '') {
  const match = url.match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([A-Za-z0-9_-]{6,})/);
  return match ? match[1] : null;
}

function getSpotifyTrackId(url = '') {
  const match = url.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/);
  return match ? match[1] : null;
}

// Loads Spotify Embed IFrame API once and triggers EmbedController.play() when ready
let spotifyApiPromise = null;
let activeSpotifyController = null;
let activeEmbedMountToken = 0;
let activeWindowMessageHandler = null;

function detachEmbedWindowListener() {
  if (activeWindowMessageHandler && typeof window !== 'undefined') {
    window.removeEventListener('message', activeWindowMessageHandler);
    activeWindowMessageHandler = null;
  }
}

export function cleanupNowPlayingEmbeds() {
  activeEmbedMountToken += 1;
  activeSpotifyController = null;
  detachEmbedWindowListener();
}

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
  detachEmbedWindowListener();
  const mountToken = ++activeEmbedMountToken;
  if (!host || !spId) return;

  let hasPlayed = false;
  let lastEmbedState = null;

  const handleSpotifyPayload = (d) => {
    if (mountToken !== activeEmbedMountToken || !d || typeof d !== 'object') return;
    const pos = Number(d.position || 0);
    const dur = Number(d.duration || 0);
    const pausedFlag = d.isPaused;
    if (pausedFlag === false) {
      hasPlayed = true;
      lastEmbedState = false;
      if (store.state.nowPlayingPaused) {
        store.setNowPlayingPaused(false, { fromEmbed: true });
      }
    } else if (pausedFlag === true) {
      const reachedEnd = dur > 0 && pos >= dur - 500;
      const endedAndReset = hasPlayed && pos === 0;
      if (hasPlayed || reachedEnd || endedAndReset || lastEmbedState === false) {
        hasPlayed = false;
        lastEmbedState = true;
        store.setNowPlayingPaused(true, { fromEmbed: true });
      }
    }
  };

  activeWindowMessageHandler = (event) => {
    if (mountToken !== activeEmbedMountToken) return;
    if (!String(event.origin || '').includes('spotify.com')) return;
    let payload = event.data;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch {
        return;
      }
    }
    if (!payload || typeof payload !== 'object') return;
    if (payload.type === 'playback_update' || payload.payload?.isPaused !== undefined || payload.data?.isPaused !== undefined) {
      handleSpotifyPayload(payload.payload || payload.data || payload);
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('message', activeWindowMessageHandler);
  }

  loadSpotifyIframeApi().then((IFrameAPI) => {
    if (mountToken !== activeEmbedMountToken) return;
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
        if (mountToken !== activeEmbedMountToken) return;
        activeSpotifyController = EmbedController;
        if (typeof EmbedController.addListener === 'function') {
          EmbedController.addListener('playback_update', (e) => {
            handleSpotifyPayload(e?.data || e);
          });
        }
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

export function resolveNowPlayingTrack(couplePortal = null) {
  const { nowPlayingTrackId, nowPlayingPreviewTrack, tracks } = store.state;
  if (!nowPlayingTrackId) return null;
  if (!couplePortal && nowPlayingPreviewTrack && nowPlayingPreviewTrack.id === nowPlayingTrackId) {
    return nowPlayingPreviewTrack;
  }
  const catalogMatch = tracks.find((t) => t.id === nowPlayingTrackId);
  if (catalogMatch) return catalogMatch;
  if (couplePortal && Array.isArray(couplePortal.customLinks)) {
    const cl = couplePortal.customLinks.find((l) => l.id === nowPlayingTrackId);
    if (cl) {
      return {
        id: cl.id,
        title: cl.title || 'Custom Song',
        artist: cl.meta?.artist || 'Shared Link',
        duration: cl.meta?.duration || '',
        language: cl.event || 'Custom',
        genre: cl.meta?.genre || '',
        pace: '',
        source: cl.url?.includes('spotify.com')
          ? 'Spotify'
          : cl.url?.includes('soundcloud.com')
          ? 'SoundCloud'
          : 'YouTube',
        url: cl.url || '',
        notes: cl.note || '',
        isCustomLink: true
      };
    }
  }
  return null;
}

export function resolveNowPlayingContext(track, nowPlayingPlatform = 'auto') {
  const ytUrl =
    track.youtubeUrl ||
    (track.source === 'YouTube' || getYouTubeId(track.url || '') ? track.url : '');
  const spUrl =
    track.spotifyUrl ||
    (track.source === 'Spotify' || getSpotifyTrackId(track.url || '') ? track.url : '');
  const scUrl =
    track.soundcloudUrl ||
    (track.source === 'SoundCloud' || /soundcloud\.com/i.test(track.url || '') ? track.url : '');

  const ytId = getYouTubeId(ytUrl);
  const spId = getSpotifyTrackId(spUrl);
  const isPreview = Boolean(track.isPreview);

  let mode = nowPlayingPlatform || 'auto';
  if (mode === 'auto') {
    if (track.source === 'Spotify' && spId) mode = 'spotify';
    else if (track.source === 'SoundCloud' && scUrl) mode = 'soundcloud';
    else if (track.source === 'YouTube' && ytId) mode = 'youtube';
    else if (spId) mode = 'spotify';
    else if (scUrl) mode = 'soundcloud';
    else if (ytId) mode = 'youtube';
  }

  return { ytUrl, spUrl, scUrl, ytId, spId, mode, isPreview };
}

export function renderNowPlayingMetaChipsHtml(track, { isPreview = false } = {}) {
  return `
    ${isPreview && track.contentType === 'sfx' ? '<span class="np-chip">SFX</span>' : ''}
    ${isPreview && track.contentType === 'sfx' && track.sfxCategory ? `<span class="np-chip">${escapeHtml(track.sfxCategory)}</span>` : ''}
    ${track.duration ? `<span class="np-chip">${escapeHtml(track.duration)}</span>` : ''}
    ${normalizeLanguages(track.language)
      .filter((l) => !/^instrumental$/i.test(l))
      .map((l) => `<span class="np-chip">${escapeHtml(l)}</span>`)
      .join('')}
    ${splitMultiValue(track.genres?.length ? track.genres : track.genre).slice(0, 2).map((g) => `<span class="np-chip">${escapeHtml(g)}</span>`).join('')}
    ${track.pace ? `<span class="np-chip">${escapeHtml(track.pace)}</span>` : ''}
  `.trim();
}

export function renderNowPlayingPlatformSwitcherHtml(ctx) {
  const { spId, scUrl, ytId, mode } = ctx;
  return `
    <div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap;">
      ${spId ? `<button type="button" class="np-mode-btn ${mode === 'spotify' ? 'is-active' : ''}" data-np-mode="spotify">Spotify</button>` : ''}
      ${scUrl ? `<button type="button" class="np-mode-btn ${mode === 'soundcloud' ? 'is-active' : ''}" data-np-mode="soundcloud">SoundCloud</button>` : ''}
      ${ytId ? `<button type="button" class="np-mode-btn ${mode === 'youtube' ? 'is-active' : ''}" data-np-mode="youtube">YouTube</button>` : ''}
    </div>
  `;
}

export function renderNowPlayingEmbedBoxHtml(track, ctx, nowPlayingPaused) {
  const { mode, spId, scUrl, ytId } = ctx;
  return `
    <div class="np-embed-box ${mode === 'spotify' && spId ? 'np-embed-box--spotify' : ''}">
      ${
        mode === 'spotify' && spId
          ? `<div id="np-spotify-mount">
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
          src="https://w.soundcloud.com/player/?url=${encodeURIComponent(scUrl)}&color=%2316181d&auto_play=${nowPlayingPaused ? 'false' : 'true'}&hide_related=true&show_comments=false&show_user=true&show_reposts=false&show_teaser=false"
        ></iframe>`
          : mode === 'youtube' && ytId
          ? `
        <iframe
          id="np-yt-iframe"
          class="np-iframe"
          src="https://www.youtube-nocookie.com/embed/${escapeHtml(ytId)}?autoplay=${nowPlayingPaused ? 0 : 1}&enablejsapi=1&rel=0"
          title="${escapeHtml(track.title)}"
          referrerpolicy="strict-origin-when-cross-origin"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowfullscreen
        ></iframe>
        <div style="font-size:11px;color:var(--ink-soft);padding:8px 10px;line-height:1.4;background:var(--surface-subtle);">
          Some music labels disable third-party YouTube embeds. If blocked, switch to Spotify/SoundCloud above or click <strong>Open on YouTube ↗</strong> below.
        </div>`
          : `
        <div style="padding:18px;text-align:center;font-size:12.5px;color:var(--ink-soft);">
          No embeddable preview link for this track. Open directly on the platform below.
        </div>`
      }
    </div>
  `;
}

export function renderNowPlayingCueNoteHtml(track, { couplePortal = null } = {}) {
  if (!track.notes) return '';
  return `
    <div style="margin-top:12px;padding:10px 12px;border-radius:12px;background:var(--surface-elevated);border:1px solid var(--line-soft);font-size:12px;line-height:1.45;color:var(--ink);">
      <strong style="display:block;font-size:10.5px;text-transform:uppercase;letter-spacing:0.05em;color:var(--ink-soft);margin-bottom:2px;">${couplePortal ? 'Note' : 'Editor Cue Note'}</strong>
      ${escapeHtml(track.notes)}
    </div>`;
}

export function renderNowPlayingActionsHtml(track, { couplePortal = null, isPreview = false, isLiked = false, inlineMobile = false } = {}) {
  if (couplePortal) {
    if (track.isCustomLink) return '';
    const inWish = (couplePortal.wishlistTrackIds || []).includes(track.id);
    return `
      <div style="margin-top:14px;display:flex;flex-direction:column;gap:8px;">
        <button type="button" class="${inWish ? 'btn-pill-outline' : 'btn-pill-dark'}" id="np-couple-wishlist-btn" data-in-wish="${inWish ? '1' : '0'}" style="width:100%;">
          ${inWish ? 'In Wishlist ✓ (Click to Remove)' : '+ Add to Wishlist'}
        </button>
      </div>`;
  }
  if (isPreview) {
    return `
      <div style="margin-top:12px;font-size:11.5px;color:var(--ink-soft);line-height:1.4;">
        Draft preview mode — publish this ${track.contentType === 'sfx' ? 'SFX' : 'track'} to enable catalogue actions.
      </div>`;
  }
  const coupleLabel = inlineMobile ? '+ COUPLE LIST' : 'Couple List';
  const playlistLabel = inlineMobile ? '+ PLAYLIST' : 'Playlist';
  return `
    <div style="margin-top:14px;display:flex;flex-direction:column;gap:8px;">
      <button type="button" class="btn-pill-dark" id="np-use-track" style="width:100%;">
        ${icons.checkCircle} ${track.contentType === 'sfx' ? 'USE SFX (OPEN LINK)' : 'USE THIS TRACK'}
      </button>
      <div style="display:flex;gap:8px;">
        ${
          track.contentType === 'sfx'
            ? ''
            : `<button type="button" class="btn-pill-outline btn-sm" id="np-add-couple" style="flex:1;">${inlineMobile ? coupleLabel : `${icons.coupleAdd} ${coupleLabel}`}</button>`
        }
        <button type="button" class="btn-pill-outline btn-sm" id="np-add-playlist" style="flex:1;">${inlineMobile ? playlistLabel : `${icons.plusCircle} ${playlistLabel}`}</button>
        <button type="button" class="icon-action-btn ${isLiked ? 'is-liked' : ''}" id="np-toggle-like" style="color:${isLiked ? '#dc2626' : 'var(--ink)'};border-color:rgba(22,24,29,0.2);" title="Like">${icons.heart(isLiked)}</button>
      </div>
    </div>`;
}

export function renderNowPlayingExternalLinksHtml(ctx) {
  const { spUrl, scUrl, ytUrl } = ctx;
  if (!spUrl && !scUrl && !ytUrl) return '';
  return `
    <div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line-soft);display:flex;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--ink-soft);font-weight:600;">
      ${spUrl ? `<a href="${escapeHtml(spUrl)}" target="_blank" rel="noopener noreferrer" style="opacity:0.85;text-decoration:underline;">Open on Spotify ↗</a>` : ''}
      ${scUrl ? `<a href="${escapeHtml(scUrl)}" target="_blank" rel="noopener noreferrer" style="opacity:0.85;text-decoration:underline;">Open on SoundCloud ↗</a>` : ''}
      ${ytUrl ? `<a href="${escapeHtml(ytUrl)}" target="_blank" rel="noopener noreferrer" style="opacity:0.85;text-decoration:underline;">Open on YouTube ↗</a>` : ''}
    </div>`;
}

export function renderNowPlayingPanelHtml({ couplePortal = null } = {}) {
  const {
    nowPlayingTrackId,
    nowPlayingPlatform,
    nowPlayingPaused,
    nowPlayingQueuePlaylistId,
    likedTrackIds,
    prebuiltPlaylists,
    tracks
  } = store.state;
  if (!nowPlayingTrackId) return '';

  const track = resolveNowPlayingTrack(couplePortal);
  if (!track) return '';

  const queuePl =
    !couplePortal && nowPlayingQueuePlaylistId
      ? (prebuiltPlaylists || []).find((p) => p.id === nowPlayingQueuePlaylistId)
      : null;
  const queueTracks = queuePl
    ? (queuePl.trackIds || []).map((tid) => (tracks || []).find((t) => t.id === tid)).filter(Boolean)
    : [];

  const ctx = resolveNowPlayingContext(track, nowPlayingPlatform);
  const { mode, spId, isPreview } = ctx;
  const isLiked = isPreview ? false : likedTrackIds.includes(track.id);

  return `
    <div class="now-playing-panel" aria-label="Now Playing" data-np-track="${track.id}" data-np-mode="${mode}" data-sp-id="${spId || ''}">
      <div class="now-playing-header">
        <span style="display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:800;letter-spacing:0.08em;text-transform:uppercase;color:var(--ink-soft);">
          <span>NOW PLAYING</span>
          ${isPreview ? '<span class="np-preview-badge">PREVIEW</span>' : ''}
        </span>
        <button class="icon-action-btn" id="close-now-playing" title="Close player" style="color:var(--ink);">✕</button>
      </div>

      <div style="margin-bottom:14px;">
        <h3 style="margin:0 0 4px;font-size:18px;font-weight:800;line-height:1.2;color:var(--ink);">${escapeHtml(track.title)}</h3>
        <div style="font-size:13px;color:var(--ink-soft);">${escapeHtml(track.artist)}</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">
          ${renderNowPlayingMetaChipsHtml(track, { isPreview })}
        </div>
      </div>

      ${renderNowPlayingPlatformSwitcherHtml(ctx)}
      ${renderNowPlayingEmbedBoxHtml(track, ctx, nowPlayingPaused)}
      ${renderNowPlayingCueNoteHtml(track, { couplePortal })}
      ${renderNowPlayingActionsHtml(track, { couplePortal, isPreview, isLiked })}
      ${renderNowPlayingExternalLinksHtml(ctx)}
    </div>
    ${
      queuePl
        ? `
      <div class="np-queue-panel" id="np-queue-panel" data-queue-pl="${escapeHtml(queuePl.id)}">
        <div class="np-queue-header">
          <div>
            <div style="font-size:10px;font-weight:800;letter-spacing:0.07em;text-transform:uppercase;color:var(--ink-soft);">HANDCRAFTED PLAYLIST</div>
            <div style="font-weight:800;font-size:14px;color:var(--ink);margin-top:2px;">${escapeHtml(queuePl.title)}</div>
          </div>
          <span class="mini-tag">${queueTracks.length} tracks</span>
        </div>
        <div class="np-queue-list" id="np-queue-list">
          ${
            queueTracks.length === 0
              ? `<div style="font-size:12px;color:var(--ink-soft);padding:8px 4px;">No tracks in this playlist yet.</div>`
              : queueTracks
                  .map((qt) => {
                    const isActive = qt.id === nowPlayingTrackId;
                    const isPlayingRow = isActive && !nowPlayingPaused;
                    return `
                      <div class="np-queue-row ${isActive ? 'is-playing' : ''}" data-queue-track-id="${qt.id}">
                        <button type="button" class="play-circle-btn np-queue-play-btn" data-np-queue-play="${qt.id}" title="${isPlayingRow ? 'Pause' : 'Play'}">
                          ${isPlayingRow ? icons.pause : icons.play}
                        </button>
                        <div style="min-width:0;flex:1;">
                          <div style="font-weight:700;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(qt.title)}</div>
                          <div style="font-size:11px;color:var(--ink-soft);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(qt.artist)}${qt.duration ? ` · ${escapeHtml(qt.duration)}` : ''}</div>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      </div>`
        : ''
    }
  `;
}

function bindEmbedPlaybackSync(trackId) {
  detachEmbedWindowListener();
  const yt = document.getElementById('np-yt-iframe');
  const sc = document.getElementById('np-sc-iframe');
  if (!yt && !sc) return;

  let ytHasStarted = false;
  const subscribeYt = () => {
    try {
      yt?.contentWindow?.postMessage(JSON.stringify({ event: 'listening' }), '*');
      yt?.contentWindow?.postMessage(
        JSON.stringify({ event: 'command', func: 'addEventListener', args: ['onStateChange'] }),
        '*'
      );
    } catch {
      // Ignore cross-origin frame post errors
    }
  };
  const subscribeSc = () => {
    try {
      sc?.contentWindow?.postMessage(JSON.stringify({ method: 'addEventListener', value: 'finish' }), '*');
      sc?.contentWindow?.postMessage(JSON.stringify({ method: 'addEventListener', value: 'pause' }), '*');
      sc?.contentWindow?.postMessage(JSON.stringify({ method: 'addEventListener', value: 'play' }), '*');
    } catch {
      // Ignore cross-origin frame post errors
    }
  };

  if (yt) {
    yt.addEventListener('load', subscribeYt);
    subscribeYt();
  }
  if (sc) {
    sc.addEventListener('load', subscribeSc);
    subscribeSc();
  }

  activeWindowMessageHandler = (event) => {
    if (store.state.nowPlayingTrackId !== trackId) return;
    let payload = event.data;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch {
        return;
      }
    }
    if (!payload || typeof payload !== 'object') return;

    const origin = String(event.origin || '');
    if (origin.includes('youtube.com') || origin.includes('youtube-nocookie.com')) {
      const playerState =
        typeof payload.info === 'number'
          ? payload.info
          : typeof payload.info?.playerState === 'number'
          ? payload.info.playerState
          : null;
      if (playerState === 1) {
        ytHasStarted = true;
        if (store.state.nowPlayingPaused) store.setNowPlayingPaused(false, { fromEmbed: true });
      } else if (playerState === 0 || (playerState === 2 && ytHasStarted)) {
        store.setNowPlayingPaused(true, { fromEmbed: true });
      }
    } else if (origin.includes('soundcloud.com')) {
      if (payload.event === 'play') {
        if (store.state.nowPlayingPaused) store.setNowPlayingPaused(false, { fromEmbed: true });
      } else if (payload.event === 'finish' || payload.event === 'pause') {
        store.setNowPlayingPaused(true, { fromEmbed: true });
      }
    }
  };

  window.addEventListener('message', activeWindowMessageHandler);
}

export function mountNowPlayingMedia(id, hostEl) {
  if (hostEl?.dataset.npMode === 'spotify' && hostEl?.dataset.spId) {
    mountSpotifyAutoPlayer(hostEl.dataset.spId);
  } else {
    activeEmbedMountToken += 1;
    activeSpotifyController = null;
    bindEmbedPlaybackSync(id);
  }
}

export function bindNowPlayingControlEvents(id, { couplePortal = null } = {}) {
  document.querySelectorAll('.np-mode-btn[data-np-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.openNowPlaying(id, btn.dataset.npMode);
    });
  });

  if (couplePortal) {
    document.getElementById('np-couple-wishlist-btn')?.addEventListener('click', () => {
      const inWish = (couplePortal.wishlistTrackIds || []).includes(id);
      if (inWish) {
        store.toggleCoupleWishlistTrack(couplePortal.slug, id);
        store.toast('Removed from wishlist.');
      } else {
        const track = store.state.tracks.find((t) => t.id === id);
        if (track) openWishlistNoteModal(couplePortal.slug, track);
      }
    });
    return;
  }

  if (store.state.nowPlayingPreviewTrack?.id === id) return;

  document.getElementById('np-use-track')?.addEventListener('click', () => openUseTrackModal(id));
  document.getElementById('np-add-couple')?.addEventListener('click', () => openAddToCoupleListModal(id));
  document.getElementById('np-add-playlist')?.addEventListener('click', () => openAddToPlaylistModal(id));
  document.getElementById('np-toggle-like')?.addEventListener('click', () => store.toggleLike(id));
}

export function bindNowPlayingEvents({ couplePortal = null } = {}) {
  const id = store.state.nowPlayingTrackId;
  if (!id) {
    cleanupNowPlayingEmbeds();
    return;
  }

  const panel = document.querySelector('.now-playing-panel');
  mountNowPlayingMedia(id, panel);

  document.querySelectorAll('.np-queue-play-btn[data-np-queue-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const queueId = document.getElementById('np-queue-panel')?.dataset.queuePl || null;
      store.togglePlayPauseTrack(btn.dataset.npQueuePlay, { handcraftedPlaylistId: queueId });
    });
  });

  document.getElementById('close-now-playing')?.addEventListener('click', () => {
    cleanupNowPlayingEmbeds();
    store.closeNowPlaying();
  });

  bindNowPlayingControlEvents(id, { couplePortal });
}
