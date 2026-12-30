import { DEFAULT_FILTER_SECTIONS, DEFAULT_SITE_CONFIG, DEFAULT_TAXONOMIES, FEEL_OPTIONS, GENRE_OPTIONS, LYRICS_INSTRUMENTAL_OPTIONS, SFX_CATEGORIES, VOCAL_GENDER_OPTIONS } from '../data/seed.js';
import {
  ERA_BUCKETS,
  RELEASE_YEAR_BUCKETS,
  durationToLengthBucket,
  normalizeEraValue,
  normalizeEventLabel,
  normalizeLanguages,
  normalizeVocalTypeValue,
  parseCommaTags,
  parseReleaseYearInt,
  splitMultiValue,
  yearToEraBucket
} from '../utils/searchMatcher.js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, isSupabaseConfigured, supabase } from './supabaseClient.js';

export const PUBLIC_TRACK_SELECT =
  'id, title, artist, source, duration, length_bucket, url, spotify_url, soundcloud_url, youtube_url, language, genre, culture, pace, vocal_type, era, events, feels, video_types, trending, created_at, catalog_style, content_type, sfx_category, custom_filters, release_year';

export function genUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function isUuid(val) {
  return typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
}

export function dbToTrack(row) {
  const genres = splitMultiValue(row.genre);
  const events = Array.isArray(row.events) ? row.events.map(normalizeEventLabel).filter(Boolean) : [];
  const languages = normalizeLanguages(row.languages?.length ? row.languages : row.language);
  const rawVocalType = normalizeVocalTypeValue(row.vocal_type || '');
  const cleanCustomFilters =
    row.custom_filters && typeof row.custom_filters === 'object' ? { ...row.custom_filters } : {};
  if (rawVocalType !== 'Instrumental' && row.vocals && !cleanCustomFilters.custom_vocal_gender && !/^n\/?a$/i.test(String(row.vocals))) {
    cleanCustomFilters.custom_vocal_gender = String(row.vocals).trim();
  }
  if (rawVocalType === 'Instrumental' || /^n\/?a$/i.test(String(cleanCustomFilters.custom_vocal_gender || ''))) {
    delete cleanCustomFilters.custom_vocal_gender;
  }
  return {
    id: row.id,
    title: row.title || '',
    artist: row.artist || '',
    source: row.source || '',
    duration: row.duration !== null && row.duration !== undefined ? String(row.duration).trim() : '',
    lengthBucket: durationToLengthBucket(row.duration) || row.length_bucket || '',
    url: row.url || '',
    spotifyUrl: row.spotify_url || '',
    soundcloudUrl: row.soundcloud_url || '',
    youtubeUrl: row.youtube_url || '',
    language: languages,
    genre: genres.join(', '),
    genres,
    culture: row.culture || '',
    pace: row.pace || '',
    vocalType: rawVocalType,
    era: normalizeEraValue(row.era || ''),
    releaseYear: row.content_type === 'sfx' ? null : parseReleaseYearInt(row.release_year),
    releaseYearSource: row.content_type === 'sfx' ? null : (row.release_year_source || null),
    yearStatus: row.content_type === 'sfx' ? null : (row.year_status || 'missing'),
    spotifyYear: row.content_type === 'sfx' ? null : parseReleaseYearInt(row.spotify_year),
    spotifyAlbumType: row.content_type === 'sfx' ? null : (row.spotify_album_type || null),
    musicbrainzYear: row.content_type === 'sfx' ? null : parseReleaseYearInt(row.musicbrainz_year),
    itunesYear: row.content_type === 'sfx' ? null : parseReleaseYearInt(row.itunes_year),
    geminiSuggestedYear: row.content_type === 'sfx' ? null : parseReleaseYearInt(row.gemini_suggested_year),
    geminiSourceUrl: row.content_type === 'sfx' ? null : (row.gemini_source_url || null),
    geminiReason: row.content_type === 'sfx' ? null : (row.gemini_reason || null),
    events,
    isDanceEvent: Boolean(row.is_dance_event ?? row.isDanceEvent),
    feels: Array.isArray(row.feels) ? row.feels.filter(Boolean) : [],
    videoTypes: Array.isArray(row.video_types) ? row.video_types : [],
    notes: row.notes || '',
    trending: row.trending !== false,
    catalogStyle: row.catalog_style || '',
    hiddenTags: parseCommaTags(row.hidden_tags),
    contentType: row.content_type === 'sfx' ? 'sfx' : 'music',
    sfxCategory: row.sfx_category || '',
    customFilters: cleanCustomFilters
  };
}

export function trackToDb(track, userId = null) {
  const isSfx = track.contentType === 'sfx';
  const cleanEvents = splitMultiValue(track.events?.length ? track.events : track.event).map(normalizeEventLabel);
  const cleanFeels = splitMultiValue(track.feels?.length ? track.feels : track.feel);
  const cleanGenres = splitMultiValue(track.genres?.length ? track.genres : track.genre);
  const cleanLanguages = isSfx ? [] : normalizeLanguages(track.languages?.length ? track.languages : track.language);
  const cleanVocalType = isSfx ? '' : normalizeVocalTypeValue(track.vocalType || '');
  const cleanCustomFilters =
    track.customFilters && typeof track.customFilters === 'object' ? { ...track.customFilters } : {};
  if (!isSfx && (cleanVocalType === 'Instrumental' || /^n\/?a$/i.test(String(cleanCustomFilters.custom_vocal_gender || '')))) {
    delete cleanCustomFilters.custom_vocal_gender;
  }
    const releaseYear = isSfx ? null : parseReleaseYearInt(track.releaseYear ?? track.release_year);
    const derivedEra = isSfx ? '' : (releaseYear ? yearToEraBucket(releaseYear) : normalizeEraValue(track.era || ''));
    const row = {
    id: track.id,
    title: track.title,
    artist: track.artist,
    source: track.source || '',
    duration: track.duration ?? '',
    length_bucket: durationToLengthBucket(track.duration) || track.lengthBucket || '',
    url: track.url,
    spotify_url: track.spotifyUrl || '',
    soundcloud_url: track.soundcloudUrl || '',
    youtube_url: track.youtubeUrl || '',
    language: cleanLanguages,
    genre: isSfx ? '' : cleanGenres.join(', '),
    culture: track.culture || '',
    pace: isSfx ? '' : track.pace || '',
    vocal_type: cleanVocalType,
    era: derivedEra,
    release_year: releaseYear,
    release_year_source: isSfx ? null : (track.releaseYearSource ?? track.release_year_source ?? null),
    year_status: isSfx ? null : (track.yearStatus ?? track.year_status ?? (releaseYear ? 'needs_review' : 'missing')),
    spotify_year: isSfx ? null : parseReleaseYearInt(track.spotifyYear ?? track.spotify_year),
    spotify_album_type: isSfx ? null : (track.spotifyAlbumType ?? track.spotify_album_type ?? null),
    musicbrainz_year: isSfx ? null : parseReleaseYearInt(track.musicbrainzYear ?? track.musicbrainz_year),
    itunes_year: isSfx ? null : parseReleaseYearInt(track.itunesYear ?? track.itunes_year),
    gemini_suggested_year: isSfx ? null : parseReleaseYearInt(track.geminiSuggestedYear ?? track.gemini_suggested_year),
    gemini_source_url: isSfx ? null : (track.geminiSourceUrl ?? track.gemini_source_url ?? null),
    gemini_reason: isSfx ? null : (track.geminiReason ?? track.gemini_reason ?? null),
    events: isSfx ? [] : cleanEvents,
    feels: isSfx ? [] : cleanFeels,
    video_types: Array.isArray(track.videoTypes) ? track.videoTypes : [],
    notes: track.notes || '',
    trending: track.trending !== false,
    catalog_style: isSfx ? 'both' : track.catalogStyle || 'both',
    hidden_tags: parseCommaTags(track.hiddenTags),
    content_type: isSfx ? 'sfx' : 'music',
    sfx_category: isSfx ? track.sfxCategory || '' : null,
    custom_filters: cleanCustomFilters
  };
  if (isUuid(userId)) row.created_by = userId;
  return row;
}

export function dbToPrebuilt(row, idx = 0) {
  const gradients = [
    'linear-gradient(135deg, #2d4c54 0%, #6396a3 55%, #18292e 100%)',
    'linear-gradient(135deg, #5e3852 0%, #9c5b82 55%, #2b1625 100%)'
  ];
  const trackIds = row.track_ids || row.trackIds || [];
  const trackCount = typeof row.track_count === 'number' ? row.track_count : trackIds.length;
  const rawThumb = row.thumbnail || '/assets/thumbnails/ev-teaser.jpg';
  const normalizedThumb = rawThumb.startsWith('./assets/') ? `/${rawThumb.slice(2)}` : rawThumb;
  return {
    id: row.id,
    title: row.title || '',
    tag: row.tag || 'WEDDING',
    catalogStyle: row.catalog_style || 'both',
    thumbnail: normalizedThumb,
    gradient: gradients[idx % gradients.length],
    subtitle: `Curated by WedHub · ${trackCount} tracks`,
    trackIds,
    trackCount,
    locked: Boolean(row.locked)
  };
}

export function dbToPlaylist(row, fallbackOwner = 'You', items = [], memberNameMap = null) {
  const orderedItems = (items || [])
    .slice()
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const mappedItems = orderedItems.map((it) => ({
    id: it.id,
    trackId: it.track_id,
    addedBy: it.added_by || null,
    addedByName: it.added_by ? (memberNameMap?.get(it.added_by) || 'Studio Member') : 'Former Member'
  }));
  return {
    id: row.id,
    name: row.title || row.name || '',
    type: row.scope || row.type || 'personal',
    ownerId: row.owner_id || null,
    owner: fallbackOwner,
    catalogStyle: row.catalog_style || 'both',
    collaborators: [],
    trackItems: mappedItems,
    trackIds: mappedItems.length ? mappedItems.map((m) => m.trackId) : row.track_ids || [],
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: (row.created_at || new Date().toISOString()).slice(0, 10)
  };
}

export function dbToUsage(row, tracks = []) {
  const matched = row.track_id ? tracks.find((t) => t.id === row.track_id) : null;
  return {
    id: row.id,
    trackId: row.track_id || '',
    customTitle: row.custom_title || matched?.title || '',
    urls: row.custom_urls || [],
    normalizedTitle: row.normalized_title || '',
    clientId: row.client_id,
    coupleId: row.couple_id || '',
    event: row.event || 'Highlight',
    filmNote: row.film_note || '',
    usedBy: row.logged_by || 'Former Member',
    usedAt: row.used_at || new Date().toISOString().slice(0, 10)
  };
}

export function dbToClientsList(clientsRows = [], couplesRows = [], plan = 'individual_free') {
  return (clientsRows || []).map((c) => ({
    id: c.id,
    name: c.name,
    contact: c.contact_email || '',
    couples: (couplesRows || [])
      .filter((cp) => cp.client_id === c.id)
      .map((cp) => {
        const parts = String(cp.wedding_date || 'Dec 2026').split(' ');
        return {
          id: cp.id,
          names: cp.names,
          weddingMonth: parts[0] || 'Dec',
          weddingYear: parts[1] || '2026',
          lockedOnFree: plan === 'individual_free'
        };
      })
  }));
}

export function dbToPortal(row, clients = []) {
  const cli = clients.find((c) => c.id === row.client_id);
  const cpl = cli?.couples?.find((cp) => cp.id === row.couple_id);
  return {
    id: row.id,
    slug: row.slug,
    clientId: row.client_id,
    coupleId: row.couple_id,
    clientName: row.client_name || row.clientName || cli?.name || 'Studio',
    coupleNames: row.coupleNames || cpl?.names || 'Couple',
    catalogStyle: row.catalog_style || row.catalogStyle || 'western',
    weddingMonth: Number(row.wedding_month || row.weddingMonth) || (cpl ? Number(new Date(`1 ${cpl.weddingMonth} 2000`).getMonth() + 1) || 12 : 12),
    weddingYear: Number(row.wedding_year || row.weddingYear || cpl?.weddingYear) || 2026,
    pin: row.pin || '',
    editorMessage: row.editor_message ?? row.editorMessage ?? '',
    proposedTracks: row.proposed_tracks ?? row.proposedTracks ?? [],
    wishlistTrackIds: row.wishlist_track_ids ?? row.wishlistTrackIds ?? [],
    customLinks: row.custom_links ?? row.customLinks ?? [],
    updatedAt: (row.created_at || new Date().toISOString()).slice(0, 10)
  };
}

export function normalizeTaxonomies(rawTax = {}) {
  const merged = { ...DEFAULT_TAXONOMIES, ...(rawTax || {}) };
  const defaultById = new Map(
    (DEFAULT_TAXONOMIES.events || []).map((ev) => [String(ev.id || '').toLowerCase(), ev])
  );
  const southAsianHints = new Set(['haldi', 'sangeet', 'mehendi', 'mehndi', 'baraat', 'roka', 'chooda', 'vidai', 'vidaai']);
  const westernHints = new Set(['first look', 'vows', 'rehearsal dinner', 'ceremony aisle', 'grand exit']);

  if (Array.isArray(merged.events)) {
    const seenComposite = new Set();
    const cleaned = [];
    merged.events.forEach((ev) => {
      const rawId = String(ev?.id || '').trim();
      const hadSouthAsianBracket = /\(\s*(?:south\s*asian|indian)\s*\)/i.test(rawId);
      const hadWesternBracket = /\(\s*western\s*\)/i.test(rawId);
      const id = normalizeEventLabel(rawId);
      if (!id) return;
      const lower = id.toLowerCase();
      const def = defaultById.get(lower);
      let catalogStyle = ev?.catalogStyle;
      if (hadSouthAsianBracket) catalogStyle = 'south_asian';
      else if (hadWesternBracket) catalogStyle = 'western';
      else if (!['western', 'south_asian', 'both'].includes(catalogStyle)) {
        if (def?.catalogStyle) catalogStyle = def.catalogStyle;
        else if (southAsianHints.has(lower)) catalogStyle = 'south_asian';
        else if (westernHints.has(lower)) catalogStyle = 'western';
        else catalogStyle = 'both';
      }
      const compositeKey = `${lower}::${catalogStyle}`;
      if (seenComposite.has(compositeKey)) return;
      seenComposite.add(compositeKey);
      const rawThumb = ev?.thumbnail || def?.thumbnail || '/assets/thumbnails/ev-teaser.jpg';
      const thumbnail = rawThumb.startsWith('./assets/') ? `/${rawThumb.slice(2)}` : rawThumb;
      cleaned.push({
        ...ev,
        id,
        label: id.toUpperCase(),
        catalogStyle,
        thumbnail,
        gradient: ev?.gradient || def?.gradient || 'linear-gradient(135deg, #323643 0%, #68738d 52%, #171921 100%)',
        subtitle: String(ev?.subtitle || '')
      });
    });
    merged.events = cleaned;
  }
  return merged;
}

export const BUILTIN_TAX_KEY_MAP = {
  music: {
    event: 'events',
    feel: 'feels',
    genre: 'genres',
    language: 'languages',
    pace: 'paces',
    releaseYear: 'releaseYearBuckets',
    vocalType: 'vocalTypes',
    lengthBucket: 'lengthBuckets',
    source: 'sources'
  },
  sfx: {
    sfxCategory: 'sfxCategories',
    source: 'sources'
  }
};

const REMOVED_MUSIC_SECTION_KEYS = new Set(['culture', 'videoType']);

export function dbToFilterSection(row) {
  return {
    id: row.id || null,
    key: String(row.key || '').trim(),
    label: String(row.label || row.key || '').trim(),
    contentType: row.content_type === 'sfx' ? 'sfx' : row.contentType === 'sfx' ? 'sfx' : 'music',
    isVisible: row.is_visible !== undefined ? row.is_visible !== false : row.isVisible !== false,
    isBuiltin: row.is_builtin !== undefined ? Boolean(row.is_builtin) : Boolean(row.isBuiltin),
    sortOrder: Number(row.sort_order ?? row.sortOrder ?? 0) || 0,
    options: Array.isArray(row.options) ? row.options.map((v) => String(v ?? '').trim()).filter(Boolean) : []
  };
}

export function normalizeFilterSections(rawRows = [], taxonomies = DEFAULT_TAXONOMIES) {
  const normalizedRows = (Array.isArray(rawRows) ? rawRows : [])
    .map(dbToFilterSection)
    .filter((s) => s.key && !(s.contentType === 'music' && REMOVED_MUSIC_SECTION_KEYS.has(s.key)));

  const byComposite = new Map();
  normalizedRows.forEach((s) => {
    const next = { ...s };
    if (next.contentType === 'music' && next.key === 'event') {
      if (/^event$/i.test(next.label)) next.label = 'Suggested Event';
      next.options = Array.from(new Set(next.options.map(normalizeEventLabel).filter(Boolean)));
    }
    if (next.contentType === 'music' && (next.key === 'era' || next.key === 'releaseYear')) {
      next.key = 'releaseYear';
      next.label = 'Release Year';
      next.options = [...RELEASE_YEAR_BUCKETS];
    }
    if (next.contentType === 'music' && next.key === 'vocalType') {
      if (/^vocal\s*\/?\s*instrumental$/i.test(next.label)) {
        next.label = 'Lyrics / Instrumental';
      }
      const hasLegacyVocalOpts = next.options.some((opt) =>
        /^(?:vocals|pure instrumental|acapella|unplugged \/ lo-fi|mashup \/ remix)$/i.test(opt)
      );
      if (hasLegacyVocalOpts) {
        next.options = [...LYRICS_INSTRUMENTAL_OPTIONS];
      }
    }
    if (next.contentType === 'music' && next.key === 'custom_vocal_gender') {
      if (/^vocal(?:\s*gender)?$/i.test(next.label)) {
        next.label = 'Vocals';
      }
      next.options = next.options.filter((o) => !/^n\/?a$/i.test(o));
    }
    byComposite.set(`${next.contentType}:${next.key}`, next);
  });

  // Only backfill missing built-in sections when DB rows already exist (so deleted custom sections stay deleted);
  // seed all defaults only when DB table hasn't been loaded or seeded yet.
  const hasDbRows = normalizedRows.length > 0;
  for (const def of DEFAULT_FILTER_SECTIONS) {
    if (hasDbRows && !def.isBuiltin) continue;
    const composite = `${def.contentType}:${def.key}`;
    if (!byComposite.has(composite)) {
      let opts = def.options;
      const taxKey = BUILTIN_TAX_KEY_MAP[def.contentType]?.[def.key];
      if (def.key === 'releaseYear') {
        opts = [...RELEASE_YEAR_BUCKETS];
      } else if (def.key === 'era') {
        opts = [...ERA_BUCKETS];
      } else if (taxKey === 'events' && Array.isArray(taxonomies?.events)) {
        opts = Array.from(new Set(taxonomies.events.map((e) => normalizeEventLabel(e.id)).filter(Boolean)));
      } else if (taxKey && Array.isArray(taxonomies?.[taxKey])) {
        opts = taxonomies[taxKey].map((v) => String(v ?? '').trim()).filter(Boolean);
      } else if (def.key === 'sfxCategory') {
        opts = [...SFX_CATEGORIES];
      }
      byComposite.set(composite, {
        ...def,
        id: null,
        options: opts
      });
    }
  }

  return Array.from(byComposite.values()).sort((a, b) => {
    if (a.contentType !== b.contentType) return a.contentType === 'music' ? -1 : 1;
    return (a.sortOrder - b.sortOrder) || a.label.localeCompare(b.label);
  });
}

export function syncTaxonomiesFromFilterSections(taxonomies = {}, filterSections = []) {
  const next = { ...DEFAULT_TAXONOMIES, ...(taxonomies || {}) };
  for (const sec of filterSections || []) {
    if (sec.contentType === 'music' && sec.key === 'custom_vocal_gender') {
      next.vocalGenders = (sec.options || []).filter((o) => !/^n\/?a$/i.test(o));
      continue;
    }
    if (!sec.isBuiltin) continue;
    const taxKey = BUILTIN_TAX_KEY_MAP[sec.contentType]?.[sec.key];
    if (!taxKey) continue;
    if (sec.contentType === 'music' && sec.key === 'event') {
      // Event cards have extra metadata (thumbnail, gradient, catalogStyle) managed in taxonomies.events;
      // keep existing order & event objects, only preserve taxonomies.events if present.
      continue;
    }
    if (sec.contentType === 'sfx' && sec.key === 'source') {
      // Keep taxonomies.sources anchored to Music platforms if Music source exists
      const hasMusicSource = (filterSections || []).some((m) => m.contentType === 'music' && m.key === 'source');
      if (hasMusicSource) continue;
    }
    next[taxKey] = [...(sec.options || [])];
  }
  return next;
}

export async function fetchPublicSiteBranding() {
  try {
    const { data, error } = await supabase.rpc('get_public_site_branding');
    if (error || !data || typeof data !== 'object') return null;
    const rawCfg = { ...data };
    if (rawCfg.tagline === 'helping wedding filmmakers tell stories better') {
      rawCfg.tagline = DEFAULT_SITE_CONFIG.tagline;
    }
    return {
      siteConfig: { ...DEFAULT_SITE_CONFIG, ...rawCfg },
      taxonomies: normalizeTaxonomies({}),
      filterSections: normalizeFilterSections([], DEFAULT_TAXONOMIES)
    };
  } catch {
    return null;
  }
}

export async function searchCatalogTracksRpc({
  query = '',
  contentType = 'music',
  focus = 'both',
  filters = {},
  likedOnly = false,
  limit = 20,
  offset = 0,
  seed = '',
  sort = 'seeded'
} = {}) {
  const safeLimit = Math.max(1, Math.min(25, Number(limit) || 20));
  const safeOffset = Math.max(0, Math.min(500, Number(offset) || 0));
  const { data, error } = await supabase.rpc('search_catalog_tracks', {
    p_query: String(query || '').trim().slice(0, 120),
    p_content_type: contentType || 'music',
    p_focus: focus || 'both',
    p_filters: filters && typeof filters === 'object' ? filters : {},
    p_liked_only: Boolean(likedOnly),
    p_limit: safeLimit,
    p_offset: safeOffset,
    p_seed: String(seed || '').slice(0, 120),
    p_sort: sort === 'recent' ? 'recent' : 'seeded'
  });
  if (error) {
    return { ok: false, tracks: [], total: 0, limit: safeLimit, offset: safeOffset, hasMore: false, error: error.message };
  }
  if (!data || data.ok === false) {
    return {
      ok: false,
      rateLimited: Boolean(data?.rate_limited),
      retryAfterSeconds: Number(data?.retry_after_seconds || 0),
      tracks: [],
      total: 0,
      limit: safeLimit,
      offset: safeOffset,
      hasMore: false,
      error: data?.error || 'Could not load catalog tracks.'
    };
  }
  return {
    ok: true,
    tier: data.tier || 'free',
    tracks: Array.isArray(data.tracks) ? data.tracks : [],
    total: typeof data.total === 'number' ? data.total : 0,
    limit: Number(data.limit || safeLimit),
    offset: Number(data.offset || safeOffset),
    hasMore: Boolean(data.hasMore)
  };
}

export async function getTracksByIdsRpc(ids = []) {
  const cleanIds = Array.from(new Set((Array.isArray(ids) ? ids : []).filter((id) => isUuid(id))));
  if (!cleanIds.length) return { ok: true, tracks: [] };
  const merged = [];
  for (let i = 0; i < cleanIds.length; i += 50) {
    const chunk = cleanIds.slice(i, i + 50);
    const { data, error } = await supabase.rpc('get_tracks_by_ids', { p_ids: chunk });
    if (error) {
      return { ok: false, tracks: merged, error: error.message };
    }
    if (!data || data.ok === false) {
      return {
        ok: false,
        rateLimited: Boolean(data?.rate_limited),
        tracks: merged,
        error: data?.error || 'Could not load tracks.'
      };
    }
    if (Array.isArray(data.tracks)) {
      merged.push(...data.tracks);
    }
  }
  return { ok: true, tracks: merged };
}

export async function getPrebuiltPlaylistsForUserRpc() {
  const { data, error } = await supabase.rpc('get_prebuilt_playlists_for_user');
  if (error) return { ok: false, playlists: [], error: error.message };
  if (!data || data.ok === false) {
    return { ok: false, playlists: [], error: data?.error || 'Could not load handcrafted playlists.' };
  }
  return {
    ok: true,
    tier: data.tier || 'free',
    playlists: Array.isArray(data.playlists) ? data.playlists : []
  };
}

export async function fetchGlobalConfig({ isAuthenticated = true } = {}) {
  if (!isAuthenticated) {
    return fetchPublicSiteBranding();
  }
  const [cfgRes, fsRes] = await Promise.all([
    supabase.from('app_config').select('site_config, taxonomies').eq('id', 'global').maybeSingle(),
    supabase
      .from('filter_sections')
      .select('id, key, label, content_type, is_visible, is_builtin, sort_order, options')
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true })
  ]);
  const data = cfgRes?.data;
  if ((cfgRes?.error || !data) && (fsRes?.error || !fsRes?.data?.length)) return null;
  const rawCfg = { ...(data?.site_config || {}) };
  if (rawCfg.tagline === 'helping wedding filmmakers tell stories better') {
    rawCfg.tagline = DEFAULT_SITE_CONFIG.tagline;
  }
  delete rawCfg.coupons;
  delete rawCfg.planPricing;
  const baseTax = normalizeTaxonomies(data?.taxonomies || {});
  const filterSections = normalizeFilterSections(fsRes?.data || [], baseTax);
  const syncedTax = syncTaxonomiesFromFilterSections(baseTax, filterSections);
  return {
    siteConfig: { ...DEFAULT_SITE_CONFIG, ...rawCfg },
    taxonomies: syncedTax,
    filterSections
  };
}

export async function upsertFilterSectionDb(section) {
  return supabase
    .from('filter_sections')
    .upsert(
      {
        key: section.key,
        label: section.label,
        content_type: section.contentType === 'sfx' ? 'sfx' : 'music',
        is_visible: section.isVisible !== false,
        is_builtin: Boolean(section.isBuiltin),
        sort_order: Number(section.sortOrder) || 0,
        options: Array.isArray(section.options) ? section.options : [],
        updated_at: new Date().toISOString()
      },
      { onConflict: 'content_type,key' }
    )
    .select('id, key, label, content_type, is_visible, is_builtin, sort_order, options')
    .maybeSingle();
}

export async function upsertFilterSectionsBatchDb(sections = []) {
  const list = (Array.isArray(sections) ? sections : []).filter((s) => s?.key);
  if (!list.length) return { data: [], error: null };
  const nowIso = new Date().toISOString();
  const payload = list.map((section) => ({
    key: section.key,
    label: section.label,
    content_type: section.contentType === 'sfx' ? 'sfx' : 'music',
    is_visible: section.isVisible !== false,
    is_builtin: Boolean(section.isBuiltin),
    sort_order: Number(section.sortOrder) || 0,
    options: Array.isArray(section.options) ? section.options : [],
    updated_at: nowIso
  }));
  return supabase
    .from('filter_sections')
    .upsert(payload, { onConflict: 'content_type,key' })
    .select('id, key, label, content_type, is_visible, is_builtin, sort_order, options');
}

export async function deleteFilterSectionDb(contentType, key) {
  return supabase
    .from('filter_sections')
    .delete()
    .eq('content_type', contentType === 'sfx' ? 'sfx' : 'music')
    .eq('key', key);
}

export async function upsertGlobalConfig(siteConfig, taxonomies) {
  const cleanCfg = { ...(siteConfig || {}) };
  delete cleanCfg.coupons;
  delete cleanCfg.planPricing;
  return supabase.from('app_config').upsert({
    id: 'global',
    site_config: cleanCfg,
    taxonomies,
    updated_at: new Date().toISOString()
  });
}

async function fetchProfileWithRetry(userId) {
  let lastError = null;
  for (let i = 0; i < 4; i++) {
    const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
    if (error) lastError = error;
    if (data) return { profile: data, error: null };
    await new Promise((r) => setTimeout(r, 350));
  }
  // Self-heal missing profile via RPC if available
  const rpcRes = await supabase.rpc('ensure_my_profile');
  if (!rpcRes.error && rpcRes.data) {
    const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
    if (data) return { profile: data, error: null };
    if (error) lastError = error;
  }
  return { profile: null, error: lastError || rpcRes.error || new Error('Profile row missing in public.profiles') };
}

export async function acceptInviteTokenRpc(token) {
  if (!token) return { error: 'Missing invite token.' };
  const { data, error } = await supabase.rpc('accept_invite', { p_token: String(token).trim() });
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function completeOnboardingRpc(payload) {
  const { data, error } = await supabase.rpc('complete_user_onboarding', payload);
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function getTrackHistoryRpc(trackId, clientId) {
  if (!isUuid(trackId) || !isUuid(clientId)) return null;
  const { data, error } = await supabase.rpc('get_track_history', {
    p_track_id: trackId,
    p_client_id: clientId
  });
  if (error) return null;
  return data || null;
}

export async function uploadStudioLogoDataUrl(dataUrl, workspaceId) {
  if (!dataUrl || !dataUrl.startsWith('data:') || !isUuid(workspaceId)) return dataUrl;
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const ext = blob.type.includes('png') ? 'png' : 'jpg';
    const path = `${workspaceId}/logo-${genUuid()}.${ext}`;
    const { error } = await supabase.storage
      .from('studio-logos')
      .upload(path, blob, { contentType: blob.type, upsert: true });
    if (error) return { error: error.message };
    const { data } = supabase.storage.from('studio-logos').getPublicUrl(path);
    return { url: data?.publicUrl || dataUrl };
  } catch (err) {
    return { error: String(err) };
  }
}

export async function fetchUserBundle(session, pendingInviteToken = '', options = {}) {
  const authUser = session?.user;
  if (!authUser) return { error: 'Missing authenticated user session.' };

  const {
    configPromise = null,
    prebuiltPromise = null,
    recentPromise = null,
    cachedFocus = '',
    deferFullCuratorTracks = false
  } = options || {};

  // Wave 1: run profile lookup + maintenance RPCs in parallel instead of 4 sequential round-trips
  const [profileRes, syncInvRes, syncPlanRes, pendingInvRes] = await Promise.allSettled([
    fetchProfileWithRetry(authUser.id),
    supabase.rpc('sync_my_pending_invites'),
    supabase.rpc('sync_my_plan_entitlement'),
    supabase.rpc('get_pending_invite_details', { p_token: pendingInviteToken || '' })
  ]);

  const profileOutcome = profileRes.status === 'fulfilled' ? profileRes.value : { profile: null, error: profileRes.reason };
  let profile = profileOutcome?.profile || null;
  if (!profile) {
    return { error: profileOutcome?.error?.message || 'Profile could not be loaded.' };
  }

  let inviteResult = null;
  let pendingStudioInvite = null;
  let needsProfileRefetch = false;

  if (syncInvRes.status === 'fulfilled') {
    const syncInvData = syncInvRes.value?.data;
    if (syncInvData?.role || syncInvData?.workspaceId || syncInvData?.accepted) {
      needsProfileRefetch = true;
    }
  }
  if (syncPlanRes.status === 'fulfilled') {
    if (syncPlanRes.value?.data?.downgraded === true) {
      needsProfileRefetch = true;
    }
  }

  if (pendingInvRes.status === 'fulfilled') {
    const pendingData = pendingInvRes.value?.data;
    if (pendingData?.mismatchError) {
      inviteResult = { error: pendingData.mismatchError };
    } else if (pendingData?.pending) {
      const inv = pendingData.pending;
      if (!profile.needs_onboarding && (inv.role === 'wedhub_admin' || inv.role === 'wedhub_team')) {
        try {
          inviteResult = await acceptInviteTokenRpc(inv.token);
          if (inviteResult?.ok) {
            needsProfileRefetch = true;
          }
        } catch {
          // Ignore invite accept error; UI can retry
        }
      } else {
        // Explicit invite acceptance during streamlined onboarding (new users) or confirmation modal (existing users)
        pendingStudioInvite = inv;
      }
    }
  }

  if (needsProfileRefetch) {
    try {
      const { data: refreshedProfile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', authUser.id)
        .maybeSingle();
      if (refreshedProfile) profile = refreshedProfile;
    } catch {
      // Keep initial profile snapshot
    }
  }

  const wsId = profile.workspace_id;
  const isCurator = profile.role === 'wedhub_admin' || profile.role === 'wedhub_team';

  const tracksQueryPromise = isCurator
    ? deferFullCuratorTracks
      ? supabase.from('tracks').select('*').order('created_at', { ascending: false }).limit(20)
      : supabase.from('tracks').select('*').order('created_at', { ascending: false })
    : Promise.resolve({ data: null });

  const resolvedConfigPromise = configPromise
    ? configPromise.catch(() => null)
    : fetchGlobalConfig({ isAuthenticated: true }).catch(() => null);

  const resolvedPrebuiltPromise = isCurator
    ? supabase.from('prebuilt_playlists').select('*').order('created_at', { ascending: false })
    : prebuiltPromise
    ? prebuiltPromise.catch(() => ({ ok: false, playlists: [] }))
    : getPrebuiltPlaylistsForUserRpc();

  const [
    wsRes,
    tracksRes,
    preRes,
    plRes,
    likedRes,
    clientsRes,
    couplesRes,
    usageRes,
    portalsRes,
    studioRes,
    invitesRes,
    curatorRes,
    plItemsRes,
    wsProfilesRes,
    cfg
  ] = await Promise.all([
    wsId ? supabase.from('workspaces').select('*').eq('id', wsId).maybeSingle() : Promise.resolve({ data: null }),
    tracksQueryPromise,
    resolvedPrebuiltPromise,
    supabase.from('playlists').select('*').order('created_at', { ascending: true }),
    supabase.from('liked_tracks').select('track_id').eq('user_id', authUser.id),
    wsId ? supabase.from('clients').select('*').eq('workspace_id', wsId).order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
    wsId ? supabase.from('couples').select('*').eq('workspace_id', wsId).order('created_at', { ascending: true }) : Promise.resolve({ data: [] }),
    wsId ? supabase.from('usage_history').select('*').eq('workspace_id', wsId).order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
    wsId ? supabase.rpc('get_workspace_couple_portals') : Promise.resolve({ data: [] }),
    wsId ? supabase.from('studio_members').select('*').eq('workspace_id', wsId).order('created_at', { ascending: true }) : Promise.resolve({ data: [] }),
    wsId || isCurator ? supabase.from('invites').select('id, token, invited_email, role, accepted_at, expires_at').order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
    isCurator ? supabase.from('curator_team').select('*').order('created_at', { ascending: true }) : Promise.resolve({ data: [] }),
    supabase.from('playlist_items').select('*').order('position', { ascending: true }),
    wsId ? supabase.from('profiles').select('id, name').eq('workspace_id', wsId) : Promise.resolve({ data: [] }),
    resolvedConfigPromise
  ]);

  const rawPrebuiltRows = isCurator
    ? (preRes?.data || [])
    : (Array.isArray(preRes?.playlists) ? preRes.playlists : []);

  const userFocus = ['western', 'south_asian', 'both'].includes(profile.wedding_focus) ? profile.wedding_focus : 'both';
  let tracks = [];
  let homeRecentTracks = [];
  let homeRecentTotal = 0;
  let homeRecentFocus = '';
  const needsFullCuratorTracks = Boolean(isCurator && deferFullCuratorTracks);

  if (isCurator) {
    tracks = (tracksRes?.data || []).map(dbToTrack);
    const focusMusic = tracks.filter((t) => {
      if (t.contentType === 'sfx') return false;
      if (userFocus === 'both') return true;
      const style = t.catalogStyle || 'both';
      return style === 'both' || style === (userFocus === 'south_asian' ? 'south_asian' : 'western');
    });
    homeRecentTracks = focusMusic.slice(0, 10);
    homeRecentTotal = focusMusic.length;
    homeRecentFocus = userFocus;
  } else {
    const referencedIds = new Set();
    (plItemsRes?.data || []).forEach((it) => { if (it?.track_id) referencedIds.add(it.track_id); });
    (likedRes?.data || []).forEach((l) => { if (l?.track_id) referencedIds.add(l.track_id); });
    (usageRes?.data || []).forEach((u) => { if (u?.track_id) referencedIds.add(u.track_id); });
    (portalsRes?.data || []).forEach((p) => {
      (Array.isArray(p?.proposed_tracks) ? p.proposed_tracks : []).forEach((it) => {
        if (it?.trackId) referencedIds.add(it.trackId);
      });
      (Array.isArray(p?.wishlist_track_ids) ? p.wishlist_track_ids : []).forEach((id) => {
        if (id) referencedIds.add(id);
      });
    });
    rawPrebuiltRows.forEach((p) => {
      if (!p?.locked && Array.isArray(p?.track_ids)) {
        p.track_ids.forEach((id) => { if (id) referencedIds.add(id); });
      }
    });

    const canReuseRecent = Boolean(recentPromise && cachedFocus === userFocus);
    const [byIdsRes, recentRes] = await Promise.all([
      referencedIds.size ? getTracksByIdsRpc(Array.from(referencedIds)) : Promise.resolve({ ok: true, tracks: [] }),
      canReuseRecent
        ? recentPromise.catch(() => ({ ok: false, tracks: [], total: 0 }))
        : searchCatalogTracksRpc({ contentType: 'music', focus: userFocus, limit: 10, offset: 0, sort: 'recent' })
    ]);
    const recentMapped = Array.isArray(recentRes?.tracks) ? recentRes.tracks.map(dbToTrack) : [];
    if (recentRes?.ok) {
      homeRecentTracks = recentMapped;
      homeRecentTotal = typeof recentRes.total === 'number' ? recentRes.total : recentMapped.length;
      homeRecentFocus = userFocus;
    }
    const byIdMap = new Map();
    [...(byIdsRes?.tracks || []), ...(recentRes?.tracks || [])].forEach((row) => {
      if (row?.id && !byIdMap.has(row.id)) byIdMap.set(row.id, dbToTrack(row));
    });
    tracks = Array.from(byIdMap.values());
  }
  const clients = dbToClientsList(clientsRes.data || [], couplesRes.data || [], profile.plan);

  const inviteTokensByEmail = new Map();
  (invitesRes.data || []).forEach((inv) => {
    const em = String(inv.invited_email || '').toLowerCase();
    if (em && !inv.accepted_at && !inviteTokensByEmail.has(em)) {
      inviteTokensByEmail.set(em, inv.token);
    }
  });

  const team = (studioRes.data || []).map((m) => ({
    id: m.id,
    name: m.name,
    email: m.email,
    role: m.role === 'studio_admin' ? 'Studio Manager' : 'Studio Editor',
    status: m.status || 'Active',
    inviteToken: inviteTokensByEmail.get(String(m.email || '').toLowerCase()) || ''
  }));

  const curatorTeam = (curatorRes.data || []).map((m) => ({
    ...m,
    inviteToken: inviteTokensByEmail.get(String(m.email || '').toLowerCase()) || ''
  }));

  const memberNameMap = new Map();
  (wsProfilesRes?.data || []).forEach((wp) => {
    if (wp?.id) memberNameMap.set(wp.id, wp.name || 'Studio Member');
  });

  const itemsByPl = new Map();
  (plItemsRes?.data || []).forEach((it) => {
    const arr = itemsByPl.get(it.playlist_id) || [];
    arr.push(it);
    itemsByPl.set(it.playlist_id, arr);
  });

  const playlists = (plRes.data || []).map((row) => ({
    ...dbToPlaylist(
      row,
      row.scope === 'shared' ? profile.agency || wsRes.data?.name || 'Studio' : profile.name || 'You',
      itemsByPl.get(row.id) || [],
      memberNameMap
    ),
    collaborators: row.scope === 'shared' ? team.map((m) => m.name).filter(Boolean) : []
  }));

  const emailLower = String(profile.email || authUser.email || '').trim().toLowerCase();
  const rawPlan = wsRes.data?.plan || profile.plan || 'individual_free';
  const rawPlanExpiresAt = wsRes.data?.plan_expires_at ?? profile.plan_expires_at ?? null;
  const isPlanExpired = Boolean(
    !isCurator &&
    ['individual_paid', 'studio_paid', 'studio_trial'].includes(rawPlan) &&
    rawPlanExpiresAt &&
    new Date(rawPlanExpiresAt).getTime() <= Date.now()
  );
  const effectivePlan = isPlanExpired ? 'individual_free' : rawPlan;
  const effectivePlanExpiresAt = isPlanExpired ? null : rawPlanExpiresAt;
  const activeMemberRow = (studioRes.data || []).find(
    (m) => String(m.email || '').trim().toLowerCase() === emailLower
  );
  const isWorkspaceOwner = Boolean(wsRes.data && wsRes.data.owner_id === authUser.id);
  const isIndividualWorkspace =
    wsRes.data?.kind === 'individual' ||
    effectivePlan === 'individual_free' ||
    effectivePlan === 'individual_paid';

  let derivedRole = profile.role || 'individual_editor';
  if (!isCurator) {
    if (isIndividualWorkspace) {
      derivedRole = 'individual_editor';
    } else if (activeMemberRow?.role) {
      derivedRole = activeMemberRow.role === 'studio_admin' ? 'studio_admin' : 'studio_editor';
    } else if (!isWorkspaceOwner && (derivedRole === 'studio_editor' || derivedRole === 'studio_admin')) {
      derivedRole = 'individual_editor';
    }
  }

  const rawAgency = profile.agency || wsRes.data?.name || '';
  const derivedAgency =
    !isCurator && derivedRole === 'individual_editor' && rawAgency === 'Wedding Studio'
      ? (wsRes.data?.name && wsRes.data.name !== 'Wedding Studio' ? wsRes.data.name : 'Freelance Filmmaker')
      : rawAgency;

  const isInvitedMember =
    ['studio_editor', 'wedhub_admin', 'wedhub_team'].includes(derivedRole) ||
    Boolean(inviteResult?.ok) ||
    Boolean(wsRes.data && wsRes.data.owner_id && wsRes.data.owner_id !== authUser.id);

  return {
    inviteResult,
    pendingStudioInvite,
    workspace: wsRes.data,
    config: cfg,
    profile: {
      name: profile.name || authUser.email?.split('@')[0] || 'User',
      email: profile.email || authUser.email || '',
      phone: profile.phone || '',
      agency: derivedAgency,
      studioLogoUrl: wsRes.data?.logo_url || '',
      role: derivedRole,
      plan: effectivePlan,
      currentPlan: effectivePlan,
      billingCycle: isPlanExpired
        ? 'free'
        : wsRes.data?.billing_cycle || profile.billing_cycle || 'free',
      planStartedAt: wsRes.data?.plan_started_at || profile.plan_started_at || null,
      planExpiresAt: effectivePlanExpiresAt,
      planStatus: isPlanExpired
        ? (wsRes.data?.plan_status && wsRes.data.plan_status !== 'active'
            ? wsRes.data.plan_status
            : 'expired')
        : wsRes.data?.plan_status || profile.plan_status || 'active',
      extraSeats: Number(wsRes.data?.extra_seats ?? profile.extra_seats ?? 0) || 0,
      lastPlanName: wsRes.data?.last_plan_name || profile.last_plan_name || null,
      lastPlanEndedAt: wsRes.data?.last_plan_ended_at || profile.last_plan_ended_at || null,
      gracePeriodEndsAt: wsRes.data?.grace_period_ends_at || null,
      joinedAt: profile.joined_at || profile.created_at || null,
      betaStartedAt: profile.beta_started_at || null,
      betaEndedAt: profile.beta_ended_at || null,
      betaCodeUsed: profile.beta_code_used || profile.coupon_code_used || '',
      betaFeedbackSubmitted: Boolean(profile.beta_feedback_submitted),
      betaEndedModalDismissedAt: profile.beta_ended_modal_dismissed_at || null,
      workspaceKind: wsRes.data?.kind || (isIndividualWorkspace ? 'individual' : 'studio'),
      weddingFocus: ['western', 'south_asian', 'both'].includes(profile.wedding_focus)
        ? profile.wedding_focus
        : ['western', 'south_asian', 'both'].includes(wsRes.data?.wedding_focus)
        ? wsRes.data.wedding_focus
        : 'both',
      termsAcceptedAt: profile.terms_accepted_at || null,
      pendingManualRefund: Boolean(profile.pending_manual_refund),
      couponCodeUsed: profile.coupon_code_used || '',
      invoiceRefs: profile.invoice_refs || [],
      isInvited: isInvitedMember,
      avatar: profile.avatar || { type: 'character', value: 'char-director' },
      billing: !isPlanExpired && wsRes.data?.billing
        ? wsRes.data.billing
        : {
            status:
              effectivePlan === 'studio_paid'
                ? 'Studio Pro Active'
                : effectivePlan === 'studio_trial'
                ? 'Trial Active'
                : effectivePlan === 'individual_paid'
                ? 'Solo (Pro) Active'
                : 'Solo (Basic)'
          }
    },
    needsOnboarding: Boolean(profile.needs_onboarding),
    tracks,
    needsFullCuratorTracks,
    homeRecentTracks,
    homeRecentTotal,
    homeRecentFocus,
    prebuiltPlaylists: rawPrebuiltRows.map((r, i) => dbToPrebuilt(r, i)),
    playlists,
    likedTrackIds: (likedRes.data || []).map((l) => l.track_id),
    clients,
    team,
    curatorTeam,
    usageHistory: (usageRes.data || []).map((u) => dbToUsage(u, tracks)),
    couplePortals: (portalsRes.data || []).map((p) => dbToPortal(p, clients))
  };
}

export async function uploadThumbnailDataUrl(dataUrl, prefix = 'cover') {
  if (!dataUrl || !dataUrl.startsWith('data:')) return dataUrl;
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const mime = String(blob.type || '').toLowerCase();
    const ext = mime.includes('svg')
      ? 'svg'
      : mime.includes('icon') || mime.includes('ico')
      ? 'ico'
      : mime.includes('webp')
      ? 'webp'
      : mime.includes('png')
      ? 'png'
      : 'jpg';
    const contentType =
      blob.type || (ext === 'svg' ? 'image/svg+xml' : ext === 'ico' ? 'image/x-icon' : `image/${ext}`);
    const path = `${prefix}/${Date.now()}-${genUuid()}.${ext}`;
    const opts = { contentType, upsert: true, cacheControl: '31536000' };

    let activeBucket = 'site-assets';
    let { error } = await supabase.storage.from(activeBucket).upload(path, blob, opts);
    if (error && /row-level security|bucket not found|not authorized/i.test(error.message || '')) {
      activeBucket = 'thumbnails';
      const fallbackRes = await supabase.storage.from(activeBucket).upload(path, blob, opts);
      error = fallbackRes.error;
    }
    if (error) {
      throw new Error(error.message || 'Asset upload failed.');
    }
    const { data } = supabase.storage.from(activeBucket).getPublicUrl(path);
    return data?.publicUrl || '';
  } catch (err) {
    console.warn('[WedHub image upload]', err);
    return { error: err?.message || 'Could not upload image to storage.' };
  }
}

async function invokeCouplePortalEdge(payload) {
  if (!isSupabaseConfigured) return { error: 'Supabase not configured' };
  const res = await fetch(`${SUPABASE_URL}/functions/v1/couple-portal`, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  return { ...data, status: res.status };
}

export async function checkAuthProviderForOtp(email) {
  if (!isSupabaseConfigured || !email) return { allowOtp: true };
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/check-auth-provider`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`
      },
      body: JSON.stringify({ email: String(email).trim().toLowerCase() })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        allowOtp: false,
        rateLimited: res.status === 429,
        message: data?.message || 'Unable to verify sign-in method right now. Please try again.'
      };
    }
    return {
      allowOtp: data?.allowOtp !== false,
      message: data?.message || ''
    };
  } catch {
    return {
      allowOtp: false,
      message: 'Unable to verify sign-in method right now. Please check your connection and try again.'
    };
  }
}

export async function fetchPublicCoupleHeader(slug) {
  if (!slug) return null;
  try {
    const data = await invokeCouplePortalEdge({ action: 'header', slug });
    return data?.portal || null;
  } catch {
    return null;
  }
}

export async function unlockPublicCoupleRpc(slug, pin) {
  const data = await invokeCouplePortalEdge({ action: 'unlock', slug, pin });
  return data || { ok: false };
}

export async function searchPublicCoupleCatalogRpc(slug, pin, { query = '', limit = 20, offset = 0 } = {}) {
  const data = await invokeCouplePortalEdge({
    action: 'search',
    slug,
    pin,
    query: String(query || '').trim(),
    limit,
    offset
  });
  return data || { ok: false, tracks: [], total: 0, hasMore: false };
}

export async function mutatePublicCoupleRpc(slug, pin, mutation, payload) {
  const data = await invokeCouplePortalEdge({
    action: 'mutate',
    slug,
    pin,
    mutation,
    payload
  });
  return data || {};
}

export async function checkStaffLoginRouteRpc(email) {
  if (!isSupabaseConfigured || !email) return { is_staff: false };
  const { data, error } = await supabase.rpc('check_staff_login_route', {
    p_email: String(email).trim().toLowerCase()
  });
  if (error) return { is_staff: false, error: error.message };
  return data || { is_staff: false };
}

export function isAuthExpiredError(err) {
  if (!err) return false;
  const status = Number(err.status || err.statusCode || 0);
  if (status === 401 || status === 403) return true;
  const code = String(err.code || '').toUpperCase();
  if (code === 'PGRST301' || code === 'PGRST302' || code === 'PGRST303') return true;
  const msg = String(err.message || err.error || err || '').toLowerCase();
  return (
    msg.includes('jwt expired') ||
    msg.includes('invalid jwt') ||
    msg.includes('token is expired') ||
    msg.includes('session_not_found') ||
    msg.includes('refresh_token_not_found') ||
    msg.includes('auth session missing') ||
    msg.includes('not authenticated') ||
    msg.includes('session expired')
  );
}

export async function ensureFreshSession({ forceRefresh = false } = {}) {
  if (!isSupabaseConfigured) return { ok: false, session: null };
  try {
    if (!forceRefresh) {
      const { data, error } = await supabase.auth.getSession();
      const session = data?.session || null;
      if (!error && session?.access_token) {
        const expiresAtMs = Number(session.expires_at || 0) * 1000;
        if (!expiresAtMs || expiresAtMs - Date.now() > 60000) {
          return { ok: true, session };
        }
      }
    }
    const { data: refreshed, error: refreshErr } = await supabase.auth.refreshSession();
    if (!refreshErr && refreshed?.session?.access_token) {
      return { ok: true, session: refreshed.session };
    }
    return { ok: false, session: null, error: refreshErr || null };
  } catch (err) {
    return { ok: false, session: null, error: err };
  }
}

async function ensureFreshAdminSession() {
  const res = await ensureFreshSession();
  return res.ok;
}

async function runAdminRpcWithSessionRetry(rpcName, args) {
  const sessionCheck = await ensureFreshSession();
  if (!sessionCheck.ok) {
    return { error: 'Session expired — please sign in again.', authExpired: true };
  }
  let res = await supabase.rpc(rpcName, args);
  if (res?.error && isAuthExpiredError(res.error)) {
    const retried = await ensureFreshSession({ forceRefresh: true });
    if (!retried.ok) {
      return { error: 'Session expired — please sign in again.', authExpired: true };
    }
    res = await supabase.rpc(rpcName, args);
  }
  if (res?.error) {
    if (isAuthExpiredError(res.error)) {
      return { error: 'Session expired — please sign in again.', authExpired: true };
    }
    return { error: res.error.message || 'Request failed.' };
  }
  return { data: res?.data };
}

export async function fetchBetaCouponStatsRpc() {
  const res = await runAdminRpcWithSessionRetry('get_beta_coupon_stats');
  if (res.error) return { error: res.error, authExpired: Boolean(res.authExpired) };
  return res.data || { individualClaimed: 0, studioClaimed: 0, coupons: [] };
}

export async function upsertBetaCouponRpc({
  code,
  planUnlocked,
  maxUses,
  label,
  active = true,
  durationDays = 30
}) {
  const cleanDuration =
    durationDays === null || durationDays === undefined || durationDays === ''
      ? null
      : Number(durationDays);
  const { data, error } = await supabase.rpc('upsert_beta_coupon', {
    p_code: String(code || ''),
    p_plan_unlocked: planUnlocked,
    p_max_uses: Number(maxUses) || 25,
    p_label: String(label || ''),
    p_active: Boolean(active),
    p_duration_days: Number.isFinite(cleanDuration) ? cleanDuration : null
  });
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function toggleBetaCouponRpc(id, active) {
  const { data, error } = await supabase.rpc('toggle_beta_coupon', {
    p_id: id,
    p_active: Boolean(active)
  });
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function deleteBetaCouponRpc(id) {
  const { data, error } = await supabase.rpc('delete_beta_coupon', {
    p_id: id
  });
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function redeemCouponRpc({ code, studioName = '', weddingFocus = '' }) {
  const { data, error } = await supabase.rpc('redeem_coupon_code', {
    p_code: String(code || '').trim().toUpperCase(),
    p_studio_name: String(studioName || '').trim(),
    p_wedding_focus: weddingFocus || ''
  });
  if (error) return { error: error.message };
  return data || { error: 'Invalid or inactive coupon code.' };
}

export async function submitFeedbackRpc({ userId, comment, pageUrl }) {
  const { error } = await supabase.from('feedback').insert({
    user_id: userId,
    page_url: String(pageUrl || '').slice(0, 260),
    comment: String(comment || '').trim()
  });
  if (error) return { error: error.message };
  return { ok: true };
}

export async function submitSongRequestRpc({ title, artist, referenceUrl, notes, searchQuery }) {
  const { data, error } = await supabase.rpc('submit_song_request', {
    p_title: title,
    p_artist: artist || null,
    p_reference_url: referenceUrl || null,
    p_notes: notes || null,
    p_search_query: searchQuery || null
  });
  if (error) return { ok: false, error: error.message };
  if (data && data.ok === false) {
    return {
      ok: false,
      rateLimited: Boolean(data.rate_limited),
      error: data.error || 'Could not submit song request.'
    };
  }
  return { ok: true, id: data?.id || null };
}

export async function fetchSongRequestsDb() {
  const { data, error } = await supabase
    .from('song_requests')
    .select('id, user_id, workspace_id, title, artist, reference_url, notes, search_query, status, created_at')
    .order('created_at', { ascending: false });
  return {
    items: Array.isArray(data) ? data : [],
    error: error?.message || ''
  };
}

export async function updateSongRequestStatusDb(id, status) {
  if (!id) return { item: null, error: 'Missing request ID.' };
  const cleanStatus = String(status || '').trim().toLowerCase();
  if (!['pending', 'added', 'rejected'].includes(cleanStatus)) {
    return { item: null, error: 'Invalid status.' };
  }
  const { data, error } = await supabase
    .from('song_requests')
    .update({ status: cleanStatus })
    .eq('id', id)
    .select('id, status')
    .single();
  return {
    item: data || null,
    error: error?.message || ''
  };
}

export async function deleteSongRequestDb(id) {
  if (!id) return { ok: false, error: 'Missing request ID.' };
  const { error } = await supabase
    .from('song_requests')
    .delete()
    .eq('id', id);
  return {
    ok: !error,
    error: error?.message || ''
  };
}

export async function adminListUsersRpc() {
  const res = await runAdminRpcWithSessionRetry('admin_list_users');
  if (res.error) return { error: res.error, authExpired: Boolean(res.authExpired) };
  return { users: Array.isArray(res.data) ? res.data : [] };
}

export async function adminListFeedbackRpc() {
  const res = await runAdminRpcWithSessionRetry('admin_list_feedback');
  if (res.error) return { error: res.error, authExpired: Boolean(res.authExpired) };
  return { items: Array.isArray(res.data) ? res.data : [] };
}

export async function adminRevokeCouponRedemptionRpc(redemptionId) {
  const { data, error } = await supabase.rpc('admin_revoke_coupon_redemption', {
    p_redemption_id: redemptionId
  });
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function adminMarkRefundResolvedRpc(userId) {
  const { data, error } = await supabase.rpc('admin_mark_refund_resolved', {
    p_user_id: userId
  });
  if (error) return { error: error.message };
  return data || { ok: true };
}

export async function dismissBetaEndedModalRpc() {
  const { data, error } = await supabase.rpc('dismiss_beta_ended_modal');
  if (error) return { ok: false, error: error.message };
  return data || { ok: true };
}

export async function getMyPlanHistoryRpc() {
  const { data, error } = await supabase.rpc('get_my_plan_history');
  if (error) return { ok: false, error: error.message, events: [] };
  if (data && data.ok === false) {
    return { ok: false, error: data.error || 'Could not load plan history.', events: [] };
  }
  return {
    ok: true,
    snapshot: data?.snapshot || null,
    events: Array.isArray(data?.events) ? data.events : []
  };
}

export async function adminListCustomerHistoriesRpc() {
  const res = await runAdminRpcWithSessionRetry('admin_list_customer_histories');
  if (res.error) return { error: res.error, authExpired: Boolean(res.authExpired) };
  return { customers: Array.isArray(res.data) ? res.data : [] };
}

export async function adminRecordManualPlanEventRpc({
  userId,
  eventType,
  plan = null,
  billingCycle = null,
  durationDays = null,
  amountInr = null,
  paymentMethodType = null,
  gatewayPaymentId = null,
  discountCode = null,
  adminNote = null
} = {}) {
  const { data, error } = await supabase.rpc('admin_record_manual_plan_event', {
    p_user_id: userId,
    p_event_type: eventType,
    p_plan: plan || null,
    p_billing_cycle: billingCycle || null,
    p_duration_days: durationDays !== null && durationDays !== '' ? Number(durationDays) : null,
    p_amount_inr: amountInr !== null && amountInr !== '' ? Number(amountInr) : null,
    p_payment_method_type: paymentMethodType || null,
    p_gateway_payment_id: gatewayPaymentId || null,
    p_discount_code: discountCode || null,
    p_admin_note: adminNote || null
  });
  if (error) return { ok: false, error: error.message };
  if (data && data.ok === false) return { ok: false, error: data.error || 'Could not record plan event.' };
  return data || { ok: true };
}
