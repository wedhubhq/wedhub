import { RELEASE_YEAR_BUCKETS } from '../utils/searchMatcher.js';

export const FONT_OPTIONS = [
  { id: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", label: 'Plus Jakarta Sans (Default)' },
  { id: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", label: 'Inter' },
  { id: "'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", label: 'DM Sans' },
  { id: "'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", label: 'Manrope' },
  { id: "Georgia, 'Times New Roman', serif", label: 'Editorial Serif' }
];

export const SEO_LANDING_TITLE = 'WedHub Music';
export const SEO_LANDING_DESCRIPTION =
  'Discover curated wedding music and SFX across Spotify, SoundCloud and YouTube. Build studio playlists, keep track of songs used for every client, and collaborate with couples through PIN-protected portals.';

export const GENRE_OPTIONS = [
  'Bollywood',
  'Indie',
  'Acoustic / Unplugged',
  'Cinematic / Score',
  'Pop',
  'Classical / Sufi',
  'Punjabi / Bhangra',
  'Folk / Traditional',
  'Jazz / Vintage',
  'Lo-Fi / Chill',
  'R&B / Soul',
  'Electronic / House',
  'Ambient / Minimal',
  'Rock / Alternative',
  'Qawwali / Devotional'
];

export const FEEL_OPTIONS = [
  'Romantic',
  'Emotional',
  'Soulful / Intimate',
  'Uplifting',
  'Happy / Joyful',
  'Energetic / Party',
  'Cinematic / Epic',
  'Dreamy / Ethereal',
  'Nostalgic',
  'Playful / Fun',
  'Dramatic / Intense'
];

export const LYRICS_INSTRUMENTAL_OPTIONS = ['With Lyrics', 'Instrumental'];

export const VOCAL_GENDER_OPTIONS = ['Male', 'Female', 'Duet'];

export const SFX_CATEGORIES = [
  'Transitions & Whooshes',
  'Risers & Impacts',
  'Live Audio',
  'Foley',
  'Ambience',
  'Camera & Film',
  'Cinematic & Drones'
];

export const DEFAULT_SITE_CONFIG = {
  tagline: 'curated wedding music for wedding filmmakers',
  landingBrief: SEO_LANDING_DESCRIPTION,
  featureChips: [
    'Curated Wedding Tracks',
    'Client Track History',
    'Team & Personal Playlists',
    'Couple Music Portals'
  ],
  footerLeft: 'ESTD. 2026',
  footerRightTop: 'BUILT BY ARTISTS',
  footerRightBottom: 'FOR ARTISTS',
  onboardingVideoUrl: '',
  customLogoUrl: '',
  darkLogoUrl: '',
  faviconUrl: '',
  fontFamily: FONT_OPTIONS[0].id,
  homeInitialCount: 4,
  repeatRedDays: 30,
  repeatAmberDays: 90,
  maxBetaIndividualPro: 25,
  maxBetaStudioPro: 25,
  freeLimits: {
    maxFilters: 0,
    maxPlaylists: 2,
    maxTracksPerPlaylist: 10,
    maxClients: 0,
    maxCouplesPerClient: 0
  }
};

export const BETA_UNLIMITED_STUDIO_SEATS = true;
export const STUDIO_INCLUDED_SEATS = 3;

export function buildPlans(freeLimits = DEFAULT_SITE_CONFIG.freeLimits) {
  const freePlaylists = Number(freeLimits?.maxPlaylists ?? 2);
  const freeTracksPerPl = Number(freeLimits?.maxTracksPerPlaylist ?? 10);
  return {
    individual_free: {
      id: 'individual_free',
      name: 'Individual (Free)',
      shortLabel: 'INDIVIDUAL · FREE',
      limits: {
        maxFilters: 0,
        maxPlaylists: freePlaylists > 0 ? freePlaylists : 2,
        maxTracksPerPlaylist: freeTracksPerPl > 0 ? freeTracksPerPl : 10,
        maxClients: 0,
        maxCouplesPerClient: 0,
        maxTotalCouples: 0,
        searchTitleArtistOnly: true,
        filtersAccess: false,
        homeEventCards: false,
        prebuiltPlaylists: false,
        sharedPlaylists: false,
        clientTracking: false,
        couplePortal: false,
        repeatAvoidance: false,
        studioTeam: false,
        teamSeatsIncluded: 1
      },
      summary: `Full Music & SFX catalog access, title and artist search, and up to ${freePlaylists > 0 ? freePlaylists : 2} personal playlists (${freeTracksPerPl > 0 ? freeTracksPerPl : 10} tracks each).`
    },
    individual_paid: {
      id: 'individual_paid',
      name: 'Individual (Pro)',
      shortLabel: 'INDIVIDUAL · PRO',
      limits: {
        maxFilters: Infinity,
        maxPlaylists: Infinity,
        maxTracksPerPlaylist: Infinity,
        maxClients: 3,
        maxCouplesPerClient: 2,
        maxTotalCouples: 6,
        searchTitleArtistOnly: false,
        filtersAccess: true,
        homeEventCards: true,
        prebuiltPlaylists: true,
        sharedPlaylists: false,
        clientTracking: true,
        couplePortal: false,
        repeatAvoidance: true,
        studioTeam: false,
        teamSeatsIncluded: 1
      },
      summary:
        'Everything in Individual (Free), plus full tag and mood search, all Music & SFX filters, handcrafted playlists, unlimited personal playlists, and client song tracking (up to 3 clients, 2 couples each).'
    },
    studio_trial: {
      id: 'studio_trial',
      name: 'Studio',
      shortLabel: 'STUDIO · TRIAL',
      hiddenInBilling: true,
      limits: {
        maxFilters: Infinity,
        maxPlaylists: Infinity,
        maxTracksPerPlaylist: Infinity,
        maxClients: Infinity,
        maxCouplesPerClient: Infinity,
        maxTotalCouples: Infinity,
        searchTitleArtistOnly: false,
        filtersAccess: true,
        homeEventCards: true,
        prebuiltPlaylists: true,
        sharedPlaylists: true,
        clientTracking: true,
        couplePortal: true,
        repeatAvoidance: true,
        studioTeam: true,
        teamSeatsIncluded: STUDIO_INCLUDED_SEATS,
        betaUnlimitedSeats: BETA_UNLIMITED_STUDIO_SEATS
      },
      summary:
        'Everything in Individual (Pro), plus unlimited clients and couples, shared song history with repeat warnings, PIN-protected couple portals, shared playlists, and 3 studio seats included (unlimited during Beta).'
    },
    studio_paid: {
      id: 'studio_paid',
      name: 'Studio',
      shortLabel: 'STUDIO · PRO',
      limits: {
        maxFilters: Infinity,
        maxPlaylists: Infinity,
        maxTracksPerPlaylist: Infinity,
        maxClients: Infinity,
        maxCouplesPerClient: Infinity,
        maxTotalCouples: Infinity,
        searchTitleArtistOnly: false,
        filtersAccess: true,
        homeEventCards: true,
        prebuiltPlaylists: true,
        sharedPlaylists: true,
        clientTracking: true,
        couplePortal: true,
        repeatAvoidance: true,
        studioTeam: true,
        teamSeatsIncluded: STUDIO_INCLUDED_SEATS,
        betaUnlimitedSeats: BETA_UNLIMITED_STUDIO_SEATS
      },
      summary:
        'Everything in Individual (Pro), plus unlimited clients and couples, shared song history with repeat warnings, PIN-protected couple portals, shared playlists, and 3 studio seats included (unlimited during Beta).'
    }
  };
}

export const ROLES = [
  { id: 'individual_editor', label: 'Individual Editor' },
  { id: 'studio_admin', label: 'Studio Manager' },
  { id: 'studio_editor', label: 'Studio Editor' },
  { id: 'wedhub_admin', label: 'WedHub Admin' },
  { id: 'wedhub_team', label: 'WedHub Team' }
];

export const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

export const YEARS = ['2025', '2026', '2027', '2028', '2029'];

export const DEFAULT_TAXONOMIES = {
  events: [
    {
      id: 'Engagement',
      label: 'ENGAGEMENT',
      catalogStyle: 'both',
      thumbnail: '/assets/thumbnails/ev-engagement.jpg',
      gradient: 'linear-gradient(135deg, #5d4f49 0%, #9b7f6e 52%, #2f2622 100%)',
      subtitle: 'Ring exchange & intimate vows'
    },
    {
      id: 'Pre-Wedding',
      label: 'PRE-WEDDING',
      catalogStyle: 'both',
      thumbnail: '/assets/thumbnails/ev-prewedding.jpg',
      gradient: 'linear-gradient(135deg, #4b5c6b 0%, #8ea4b8 55%, #2b343e 100%)',
      subtitle: 'Golden hour & destination reels'
    },
    {
      id: 'Haldi',
      label: 'HALDI',
      catalogStyle: 'south_asian',
      thumbnail: '/assets/thumbnails/ev-haldi.jpg',
      gradient: 'linear-gradient(135deg, #c2851a 0%, #e5b84b 52%, #6e450c 100%)',
      subtitle: 'Vibrant sunlit folk & playful beats'
    },
    {
      id: 'Sangeet',
      label: 'SANGEET',
      catalogStyle: 'south_asian',
      thumbnail: '/assets/thumbnails/ev-sangeet.jpg',
      gradient: 'linear-gradient(135deg, #482348 0%, #8f3d67 52%, #1d1024 100%)',
      subtitle: 'High-energy choreography & drops'
    },
    {
      id: 'Mehendi',
      label: 'MEHENDI',
      catalogStyle: 'south_asian',
      thumbnail: '/assets/thumbnails/ev-mehendi.jpg',
      gradient: 'linear-gradient(135deg, #275943 0%, #5ca37d 52%, #153124 100%)',
      subtitle: 'Breezy acoustic & afternoon grooves'
    },
    {
      id: 'Baraat',
      label: 'BARAAT',
      catalogStyle: 'south_asian',
      thumbnail: '/assets/thumbnails/ev-baraat.jpg',
      gradient: 'linear-gradient(135deg, #8b2635 0%, #d45d48 52%, #3b1018 100%)',
      subtitle: 'Dhol bangers & grand processions'
    },
    {
      id: 'Ceremony',
      label: 'PHERAS / CEREMONY',
      catalogStyle: 'both',
      thumbnail: '/assets/thumbnails/ev-ceremony.jpg',
      gradient: 'linear-gradient(135deg, #6b4b3e 0%, #ba9377 52%, #33221c 100%)',
      subtitle: 'Sacred flutes, strings & bridal entry'
    },
    {
      id: 'Reception',
      label: 'RECEPTION',
      catalogStyle: 'both',
      thumbnail: '/assets/thumbnails/ev-reception.jpg',
      gradient: 'linear-gradient(135deg, #222e50 0%, #536aa6 52%, #111629 100%)',
      subtitle: 'Champagne toasts & first dance'
    },
    {
      id: 'Teaser',
      label: 'TEASER / TRAILER',
      catalogStyle: 'both',
      thumbnail: '/assets/thumbnails/ev-teaser.jpg',
      gradient: 'linear-gradient(135deg, #323643 0%, #68738d 52%, #171921 100%)',
      subtitle: 'Cinematic risers & narrative hooks'
    }
  ],
  feels: [...FEEL_OPTIONS],
  languages: ['Hindi', 'English', 'Punjabi', 'Marathi', 'Instrumental', 'Tamil'],
  sources: ['Spotify', 'SoundCloud', 'YouTube'],
  genres: [...GENRE_OPTIONS],
  cultures: ['Universal', 'Hindu', 'Sikh / Punjabi', 'Maharashtrian', 'South Indian', 'Sufi / Nikah', 'Western / Christian'],
  videoTypes: ['Teaser / Trailer', 'Highlight Film', 'Same-Day Edit', 'Reel / Vertical', 'Full Documentary'],
  paces: ['Slow / Ballad', 'Mid-Tempo', 'Fast / High-Energy', 'Build-Up / Drop'],
  eras: ['Classic / Retro', '90s & 2000s', '2010s', 'Modern'],
  releaseYearBuckets: [...RELEASE_YEAR_BUCKETS],
  vocalTypes: [...LYRICS_INSTRUMENTAL_OPTIONS],
  vocalGenders: [...VOCAL_GENDER_OPTIONS],
  lengthBuckets: ['Under 3:00', '3:00 - 3:45', '3:45 - 4:15', '4:15+']
};

export const DEFAULT_FILTER_SECTIONS = [
  { key: 'event', label: 'Suggested Event', contentType: 'music', isVisible: true, isBuiltin: true, sortOrder: 1, options: DEFAULT_TAXONOMIES.events.map((e) => e.id) },
  { key: 'feel', label: 'Feel / Mood', contentType: 'music', isVisible: true, isBuiltin: true, sortOrder: 2, options: [...FEEL_OPTIONS] },
  { key: 'genre', label: 'Genre', contentType: 'music', isVisible: true, isBuiltin: true, sortOrder: 3, options: [...GENRE_OPTIONS] },
  { key: 'language', label: 'Language', contentType: 'music', isVisible: true, isBuiltin: true, sortOrder: 4, options: [...DEFAULT_TAXONOMIES.languages] },
  { key: 'pace', label: 'Pace / Tempo', contentType: 'music', isVisible: true, isBuiltin: true, sortOrder: 5, options: [...DEFAULT_TAXONOMIES.paces] },
  { key: 'releaseYear', label: 'Release Year', contentType: 'music', isVisible: true, isBuiltin: true, sortOrder: 6, options: [...DEFAULT_TAXONOMIES.releaseYearBuckets] },
  { key: 'vocalType', label: 'Lyrics / Instrumental', contentType: 'music', isVisible: true, isBuiltin: true, sortOrder: 7, options: [...LYRICS_INSTRUMENTAL_OPTIONS] },
  { key: 'custom_vocal_gender', label: 'Vocals', contentType: 'music', isVisible: true, isBuiltin: false, sortOrder: 8, options: [...VOCAL_GENDER_OPTIONS] },
  { key: 'lengthBucket', label: 'Track Length', contentType: 'music', isVisible: true, isBuiltin: true, sortOrder: 9, options: [...DEFAULT_TAXONOMIES.lengthBuckets] },
  { key: 'source', label: 'Platform', contentType: 'music', isVisible: true, isBuiltin: true, sortOrder: 10, options: [...DEFAULT_TAXONOMIES.sources] },
  { key: 'sfxCategory', label: 'SFX Category', contentType: 'sfx', isVisible: true, isBuiltin: true, sortOrder: 1, options: [...SFX_CATEGORIES] },
  { key: 'source', label: 'Platform', contentType: 'sfx', isVisible: true, isBuiltin: true, sortOrder: 2, options: [...DEFAULT_TAXONOMIES.sources] }
];

export const SEED_CURATOR_TEAM = [
  {
    id: 'cur-1',
    name: 'Paritosh',
    email: 'paritosh@wedhub.in',
    role: 'wedhub_admin',
    status: 'Active'
  }
];

export const SEED_TRACKS = [];
export const SEED_PREBUILT_PLAYLISTS = [];
export const SEED_PLAYLISTS = [];
export const SEED_CLIENTS = [];
export const SEED_TEAM = [];
export const SEED_USAGE_HISTORY = [];
export const SEED_COUPLE_PORTALS = [];
