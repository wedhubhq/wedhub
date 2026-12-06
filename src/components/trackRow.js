import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';

export function renderTrackRow(track) {
  const isNowPlaying = store.state.nowPlayingTrackId === track.id;
  const isActivelyPlaying = isNowPlaying && !store.state.nowPlayingPaused;
  const isLiked = store.state.likedTrackIds.includes(track.id);
  const isSfx = track.contentType === 'sfx';
  const usages = isSfx ? [] : store.getClientUsageForTrack(track);

  return `
    <div class="track-row ${isNowPlaying ? 'is-playing' : ''}" data-track-id="${track.id}">
      <div class="track-row-left">
        <button class="play-circle-btn" data-action="play-track" data-track-id="${track.id}" title="${isActivelyPlaying ? 'Pause' : 'Play in Now Playing'}">
          ${isActivelyPlaying ? icons.pause : icons.play}
        </button>
        <div class="track-main-info">
          <div class="track-title-line">
            <span class="track-title">${escapeHtml(track.title)}</span>
            ${isSfx ? `<span class="mini-tag mini-tag--sfx">SFX</span>` : ''}
            ${!isSfx && usages.length > 0 && store.getLimits().repeatAvoidance ? `<span class="mini-tag mini-tag--repeat">Used ${usages.length}x</span>` : ''}
          </div>
          <div class="track-artist">
            ${
              isSfx
                ? `${track.artist ? `<span>${escapeHtml(track.artist)}</span>` : ''}${track.artist && track.sfxCategory ? '<span class="track-artist-sep" aria-hidden="true">·</span>' : ''}${track.sfxCategory ? `<span class="track-event-pill">${escapeHtml(track.sfxCategory)}</span>` : ''}`
                : `<span>${escapeHtml(track.artist)}</span>${track.events?.length ? `<span class="track-artist-sep" aria-hidden="true">·</span><span class="track-event-pill">${escapeHtml(track.events[0])}</span>` : ''}`
            }
          </div>
        </div>
      </div>
      <div class="track-row-right">
        <span class="track-duration">${escapeHtml(track.duration)}</span>
        <button class="use-track-btn" data-action="use-track" data-track-id="${track.id}" title="${isSfx ? 'Open SFX link in new tab' : 'Log usage & unlock track'}">
          ${icons.checkCircle}
          <span>USE</span>
        </button>
        ${
          isSfx
            ? ''
            : `<button class="icon-action-btn" data-action="add-to-couple" data-track-id="${track.id}" title="Add to Couple's List">
                ${icons.coupleAdd}
              </button>`
        }
        <button class="icon-action-btn" data-action="add-to-playlist" data-track-id="${track.id}" title="Add to playlist">
          ${icons.plusCircle}
        </button>
        <button class="icon-action-btn ${isLiked ? 'is-liked' : ''}" data-action="toggle-like" data-track-id="${track.id}" title="${isLiked ? 'Unlike' : 'Like'}">
          ${icons.heart(isLiked)}
        </button>
        <button class="icon-action-btn" data-action="open-source-link" data-track-id="${track.id}" title="Open player">
          ${icons.external}
        </button>
      </div>
    </div>
  `;
}

export function escapeHtml(str = '') {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
