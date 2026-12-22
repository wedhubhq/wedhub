import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';
import { normalizeLanguages, normalizeVocalTypeValue, parseReleaseYearInt, splitMultiValue } from '../utils/searchMatcher.js';

function extractCompactMetaValue(val) {
  return splitMultiValue(val)[0] || '';
}

export function formatLanguagePill(track, activeLanguageFilter = []) {
  const rawList = normalizeLanguages(track?.languages?.length ? track.languages : track?.language);
  const rawLangs = rawList.filter((l) => !/^instrumental$/i.test(l));
  if (!rawLangs.length) return null;

  const activeSet = new Set(normalizeLanguages(activeLanguageFilter).map((l) => l.toLowerCase()));
  const ordered = activeSet.size
    ? [
        ...rawLangs.filter((l) => activeSet.has(l.toLowerCase())),
        ...rawLangs.filter((l) => !activeSet.has(l.toLowerCase()))
      ]
    : rawLangs;

  if (ordered.length === 1) {
    return { text: ordered[0], title: ordered[0], fullList: '' };
  }
  if (ordered.length === 2) {
    const joined = `${ordered[0]} / ${ordered[1]}`;
    return { text: joined, title: joined, fullList: '' };
  }
  const extraCount = ordered.length - 2;
  return {
    text: `${ordered[0]} / ${ordered[1]} +${extraCount}`,
    title: ordered.join(' / '),
    fullList: ordered.join(', ')
  };
}

export function getTrackMetadataPillItems(track, { activeLanguages = null } = {}) {
  if (!track) return [];
  if (track.contentType === 'sfx') {
    return ['SFX', extractCompactMetaValue(track.sfxCategory)]
      .filter(Boolean)
      .slice(0, 4)
      .map((label) => ({ text: label, title: label, fullList: '' }));
  }

  const rawList = normalizeLanguages(track?.languages?.length ? track.languages : track?.language);
  const hasInstrumentalLang = rawList.some((l) => /^instrumental$/i.test(l));
  const normVocalType = normalizeVocalTypeValue(track.vocalType || '');
  const isInstrumental = normVocalType === 'Instrumental' || hasInstrumentalLang;

  const langPill = formatLanguagePill(track, activeLanguages);

  const rawVocals = extractCompactMetaValue(track.customFilters?.custom_vocal_gender);
  const cleanVocals = rawVocals && !/^n\/?a$/i.test(rawVocals) ? rawVocals : '';
  let vocalsText = '';
  if (isInstrumental) {
    vocalsText = 'Instrumental';
  } else if (cleanVocals) {
    vocalsText = /^duet$/i.test(cleanVocals) ? 'Duet' : `${cleanVocals} Vocals`;
  } else if (normVocalType === 'With Lyrics') {
    vocalsText = 'Lyrics';
  }

  const tempoText = extractCompactMetaValue(track.pace);
  const releaseYearInt = parseReleaseYearInt(track.releaseYear ?? track.release_year);
  const items = [];
  if (langPill) items.push(langPill);
  if (vocalsText) items.push({ text: vocalsText, title: vocalsText, fullList: '' });
  if (tempoText) items.push({ text: tempoText, title: tempoText, fullList: '' });
  if (releaseYearInt) items.push({ text: String(releaseYearInt), title: `Released ${releaseYearInt}`, fullList: '' });
  return items;
}

export function getTrackMetadataPills(track, opts = {}) {
  return getTrackMetadataPillItems(track, opts).map((item) => item.text);
}

export function renderTrackSublineHtml(track, { activeLanguages = null } = {}) {
  const artistName = String(track?.artist ?? '').trim();
  const resolvedActiveLanguages =
    activeLanguages !== null && activeLanguages !== undefined
      ? activeLanguages
      : store.state.currentRoute === 'explore'
      ? store.state.filters?.language
      : [];
  const pills = getTrackMetadataPillItems(track, { activeLanguages: resolvedActiveLanguages });
  if (!artistName && !pills.length) return '';
  const pillsHtml = pills.length
    ? `<span class="track-meta-pills">${pills
        .map(
          (p) =>
            `<span class="track-event-pill" title="${escapeHtml(p.title)}"${
              p.fullList ? ` data-lang-tooltip="${escapeHtml(p.fullList)}"` : ''
            }>${escapeHtml(p.text)}</span>`
        )
        .join('<span class="track-meta-sep" aria-hidden="true">·</span>')}</span>`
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
