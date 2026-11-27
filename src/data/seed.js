export const FONT_OPTIONS = [
  { id: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", label: 'Plus Jakarta Sans (Default)' },
  { id: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", label: 'Inter' },
  { id: "'DM Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", label: 'DM Sans' },
  { id: "'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", label: 'Manrope' },
  { id: "Georgia, 'Times New Roman', serif", label: 'Editorial Serif' }
];

export const DEFAULT_SITE_CONFIG = {
  tagline: 'helping wedding filmmakers tell better stories',
  landingBrief:
    'Curated wedding music across Spotify, SoundCloud & YouTube — organize studio playlists, keep track of songs used per client, and collaborate with couples via PIN-protected portals.',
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
  fontFamily: FONT_OPTIONS[0].id,
  homeInitialCount: 4,
  freeLimits: {
    maxFilters: 1,
    maxPlaylists: 3,
    maxClients: 2,
    maxCouplesPerClient: 2
  },
  planPricing: {
    individual_free: '$0 / mo',
    individual_paid: '$14 / mo',
    studio_trial: 'Free 14 days, then $39 / mo',
    studio_paid: '$39 / mo'
  },
  coupons: [
    {
      code: 'WEDHUBVIP',
      plan: 'studio_paid',
      label: 'Founders & Friends Beta (Studio Pro)',
      active: true
    },
    {
      code: 'FRIENDPRO',
      plan: 'individual_paid',
      label: 'Friends Beta (Individual Pro)',
      active: true
    }
  ]
};

export function buildPlans(freeLimits = DEFAULT_SITE_CONFIG.freeLimits, pricing = DEFAULT_SITE_CONFIG.planPricing) {
  const prices = { ...DEFAULT_SITE_CONFIG.planPricing, ...(pricing || {}) };
  return {
    individual_free: {
      id: 'individual_free',
      name: 'Individual (Free)',
      shortLabel: 'INDIVIDUAL · FREE',
      price: prices.individual_free || '$0 / mo',
      limits: {
        maxFilters: Number(freeLimits.maxFilters) || 1,
        maxPlaylists: Number(freeLimits.maxPlaylists) || 3,
        maxClients: Number(freeLimits.maxClients) || 2,
        maxCouplesPerClient: Number(freeLimits.maxCouplesPerClient) || 2,
        prebuiltPlaylists: false,
        sharedPlaylists: false,
        couplePortal: false,
        repeatAvoidance: false,
        studioTeam: false
      },
      summary: 'Explore all songs, 1 filter at once, up to 3 playlists, 2 clients, 2 couples per client.'
    },
    individual_paid: {
      id: 'individual_paid',
      name: 'Individual (Pro)',
      shortLabel: 'INDIVIDUAL · PRO',
      price: prices.individual_paid || '$14 / mo',
      limits: {
        maxFilters: Infinity,
        maxPlaylists: Infinity,
        maxClients: Infinity,
        maxCouplesPerClient: Infinity,
        prebuiltPlaylists: true,
        sharedPlaylists: false,
        couplePortal: true,
        repeatAvoidance: true,
        studioTeam: false
      },
      summary: 'Unlimited filters, playlists & clients, pre-built playlists, and synced Couple Portals.'
    },
    studio_trial: {
      id: 'studio_trial',
      name: 'Studio (14-Day Trial)',
      shortLabel: 'STUDIO · TRIAL',
      price: prices.studio_trial || 'Free 14 days, then $39 / mo',
      limits: {
        maxFilters: Infinity,
        maxPlaylists: Infinity,
        maxClients: Infinity,
        maxCouplesPerClient: Infinity,
        prebuiltPlaylists: true,
        sharedPlaylists: true,
        couplePortal: true,
        repeatAvoidance: true,
        studioTeam: true
      },
      summary: 'Full studio workspace: shared playlists, team members, repeat avoidance & couple portals.'
    },
    studio_paid: {
      id: 'studio_paid',
      name: 'Studio (Pro)',
      shortLabel: 'STUDIO · PRO',
      price: prices.studio_paid || '$39 / mo',
      limits: {
        maxFilters: Infinity,
        maxPlaylists: Infinity,
        maxClients: Infinity,
        maxCouplesPerClient: Infinity,
        prebuiltPlaylists: true,
        sharedPlaylists: true,
        couplePortal: true,
        repeatAvoidance: true,
        studioTeam: true
      },
      summary: 'Everything in Studio: unlimited editors, shared playlists, repeat avoidance & couple portals.'
    }
  };
}

export const ROLES = [
  { id: 'individual_editor', label: 'Individual Editor' },
  { id: 'studio_admin', label: 'Studio Admin' },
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
      thumbnail: './assets/thumbnails/ev-engagement.jpg',
      gradient: 'linear-gradient(135deg, #5d4f49 0%, #9b7f6e 52%, #2f2622 100%)',
      subtitle: 'Ring exchange & intimate vows'
    },
    {
      id: 'Pre-Wedding',
      label: 'PRE-WEDDING',
      thumbnail: './assets/thumbnails/ev-prewedding.jpg',
      gradient: 'linear-gradient(135deg, #4b5c6b 0%, #8ea4b8 55%, #2b343e 100%)',
      subtitle: 'Golden hour & destination reels'
    },
    {
      id: 'Haldi',
      label: 'HALDI',
      thumbnail: './assets/thumbnails/ev-haldi.jpg',
      gradient: 'linear-gradient(135deg, #c2851a 0%, #e5b84b 52%, #6e450c 100%)',
      subtitle: 'Vibrant sunlit folk & playful beats'
    },
    {
      id: 'Sangeet',
      label: 'SANGEET',
      thumbnail: './assets/thumbnails/ev-sangeet.jpg',
      gradient: 'linear-gradient(135deg, #482348 0%, #8f3d67 52%, #1d1024 100%)',
      subtitle: 'High-energy choreography & drops'
    },
    {
      id: 'Mehendi',
      label: 'MEHENDI',
      thumbnail: './assets/thumbnails/ev-mehendi.jpg',
      gradient: 'linear-gradient(135deg, #275943 0%, #5ca37d 52%, #153124 100%)',
      subtitle: 'Breezy acoustic & afternoon grooves'
    },
    {
      id: 'Baraat',
      label: 'BARAAT',
      thumbnail: './assets/thumbnails/ev-baraat.jpg',
      gradient: 'linear-gradient(135deg, #8b2635 0%, #d45d48 52%, #3b1018 100%)',
      subtitle: 'Dhol bangers & grand processions'
    },
    {
      id: 'Ceremony',
      label: 'PHERAS / CEREMONY',
      thumbnail: './assets/thumbnails/ev-ceremony.jpg',
      gradient: 'linear-gradient(135deg, #6b4b3e 0%, #ba9377 52%, #33221c 100%)',
      subtitle: 'Sacred flutes, strings & bridal entry'
    },
    {
      id: 'Reception',
      label: 'RECEPTION',
      thumbnail: './assets/thumbnails/ev-reception.jpg',
      gradient: 'linear-gradient(135deg, #222e50 0%, #536aa6 52%, #111629 100%)',
      subtitle: 'Champagne toasts & first dance'
    },
    {
      id: 'Teaser',
      label: 'TEASER / TRAILER',
      thumbnail: './assets/thumbnails/ev-teaser.jpg',
      gradient: 'linear-gradient(135deg, #323643 0%, #68738d 52%, #171921 100%)',
      subtitle: 'Cinematic risers & narrative hooks'
    }
  ],
  feels: ['Emotional', 'Happy', 'Upbeat', 'Romantic', 'Cinematic', 'Folk', 'Soulful'],
  languages: ['Hindi', 'English', 'Punjabi', 'Marathi', 'Instrumental', 'Tamil'],
  sources: ['Spotify', 'SoundCloud', 'YouTube'],
  genres: ['Bollywood', 'Indie / Acoustic', 'Electronic / EDM', 'Orchestral / Ambient', 'Folk / Traditional', 'Pop / Soul'],
  cultures: ['Universal', 'Hindu', 'Sikh / Punjabi', 'Maharashtrian', 'South Indian', 'Sufi / Nikah', 'Western / Christian'],
  videoTypes: ['Teaser / Trailer', 'Highlight Film', 'Same-Day Edit', 'Reel / Vertical', 'Full Documentary'],
  paces: ['Slow / Ballad', 'Mid-Tempo', 'Fast / High-Energy', 'Build-Up / Drop'],
  eras: ['2020s', '2010s', '2000s', 'Retro / Classic'],
  vocalTypes: ['Vocals', 'Pure Instrumental', 'Unplugged / Lo-Fi', 'Mashup / Remix'],
  lengthBuckets: ['Under 3:00', '3:00 - 3:45', '3:45 - 4:15', '4:15+']
};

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
