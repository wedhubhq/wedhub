export function getYouTubeId(url = '') {
  const match = String(url || '').match(/(?:[?&]v=|youtu\.be\/|embed\/|shorts\/|live\/)([A-Za-z0-9_-]{6,})/);
  return match ? match[1] : null;
}

export function getSpotifyTrackId(url = '') {
  const match = String(url || '').match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]+)/i);
  return match ? match[1] : null;
}

export function resolveNowPlayingContext(track, nowPlayingPlatform = 'auto') {
  if (!track || typeof track !== 'object') {
    return {
      ytUrl: '',
      spUrl: '',
      scUrl: '',
      ytId: null,
      spId: null,
      mode: 'auto',
      isPreview: false
    };
  }

  const primaryUrl = String(track.url || track.primaryUrl || track.primary_url || '').trim();
  const explicitYt = String(track.youtubeUrl || track.youtube_url || '').trim();
  const explicitSp = String(track.spotifyUrl || track.spotify_url || '').trim();
  const explicitSc = String(track.soundcloudUrl || track.soundcloud_url || '').trim();

  const ytUrl = explicitYt || (getYouTubeId(primaryUrl) ? primaryUrl : '');
  const spUrl = explicitSp || (getSpotifyTrackId(primaryUrl) ? primaryUrl : '');
  const scUrl = explicitSc || (/soundcloud\.com/i.test(primaryUrl) ? primaryUrl : '');

  const ytId = getYouTubeId(ytUrl);
  const spId = getSpotifyTrackId(spUrl);
  const isPreview = Boolean(track.isPreview);

  const pickDefaultMode = () => {
    if (ytId) return 'youtube';
    if (spId) return 'spotify';
    if (scUrl) return 'soundcloud';
    return 'auto';
  };

  const requested = String(nowPlayingPlatform || 'auto').toLowerCase();
  let mode;
  if (requested === 'youtube') mode = ytId ? 'youtube' : pickDefaultMode();
  else if (requested === 'spotify') mode = spId ? 'spotify' : pickDefaultMode();
  else if (requested === 'soundcloud') mode = scUrl ? 'soundcloud' : pickDefaultMode();
  else mode = pickDefaultMode();

  return { ytUrl, spUrl, scUrl, ytId, spId, mode, isPreview };
}
