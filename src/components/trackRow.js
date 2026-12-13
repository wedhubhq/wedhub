import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { splitMultiValue } from '../utils/searchMatcher.js';

function extractCompactMetaValue(val) {
  return splitMultiValue(val)[0] || '';
}

export function getTrackMetadataPills(track) {
  if (!track) return [];
  if (track.contentType === 'sfx') {
    return ['SFX', extractCompactMetaValue(track.sfxCategory)].filter(Boolean).slice(0, 4);
  }
  const feelSource = track.feels?.length ? track.feels : track.moods || track.mood;
  const genreSource = track.genres?.length ? track.genres : track.genre;
  return [
    extractCompactMetaValue(track.events?.length ? track.events : track.event),
    extractCompactMetaValue(track.language),
    extractCompactMetaValue(feelSource),
    extractCompactMetaValue(genreSource)
  ]
    .filter(Boolean)
    .slice(0, 4);
}

export function renderTrackSublineHtml(track) {
  const artistName = String(track?.artist ?? '').trim();
  const pills = getTrackMetadataPills(track);
  if (!artistName && !pills.length) return '';
  const pillsHtml = pills.length
    ? `<span class="track-meta-pills">${pills
        .map((label) => `<span class="track-event-pill">${escapeHtml(label)}</span>`)
        .join('')}</span>`
    : '';
  return `<div class="track-artist">${
    artistName ? `<span class="track-artist-name">${escapeHtml(artistName)}</span>` : ''
  }${artistName && pills.length ? '<span class="track-artist-sep" aria-hidden="true">·</span>' : ''}${pillsHtml}</div>`;
}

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
            ${!isSfx && usages.length > 0 && store.getLimits().repeatAvoidance ? `<span class="mini-tag mini-tag--repeat">Used ${usages.length}x</span>` : ''}
          </div>
          ${renderTrackSublineHtml(track)}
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
            ? `<span class="track-action-spacer" aria-hidden="true"></span>`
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
