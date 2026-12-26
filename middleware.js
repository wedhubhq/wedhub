// TODO: remove X-Robots-Tag and Disallow on Jan 4, 2027 launch for music.wedhubhq.com
export const config = {
  matcher: [
    '/',
    '/review.html',
    '/index.html',
    '/robots.txt',
    '/sitemap.xml',
    '/supabase/:path*',
    '/docs/:path*',
    '/scripts/:path*',
    '/tests/:path*',
    '/extension/:path*',
    '/_backups/:path*',
    '/audit/:path*',
    '/NOTES.md',
    '/AGENTS.md',
    '/README.md'
  ]
};

const NOINDEX_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow, noarchive'
};

const BLOCKED_PREFIXES = [
  '/supabase/',
  '/docs/',
  '/scripts/',
  '/tests/',
  '/extension/',
  '/_backups/',
  '/audit/'
];

const BLOCKED_EXACT = new Set(['/NOTES.md', '/AGENTS.md', '/README.md']);

function notFoundResponse() {
  return new Response('Not Found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      ...NOINDEX_HEADERS
    }
  });
}

export default function middleware(request) {
  const url = new URL(request.url);
  const host = (
    request.headers.get('x-forwarded-host') ||
    request.headers.get('host') ||
    url.host ||
    ''
  )
    .toLowerCase()
    .split(',')[0]
    .trim()
    .split(':')[0];
  const isReviewHost = host === 'review.wedhubhq.com';
  const pathname = url.pathname || '/';

  if (
    BLOCKED_EXACT.has(pathname) ||
    BLOCKED_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    return notFoundResponse();
  }

  if (pathname === '/review.html' && !isReviewHost) {
    return notFoundResponse();
  }

  if (pathname === '/index.html' && isReviewHost) {
    return notFoundResponse();
  }

  if (pathname === '/sitemap.xml' && isReviewHost) {
    return notFoundResponse();
  }

  if (pathname === '/robots.txt') {
    // Host-aware robots.txt with no cross-domain references on review.wedhubhq.com
    // TODO: remove Disallow on music.wedhubhq.com on Jan 4, 2027 launch
    const body = isReviewHost
      ? 'User-agent: *\nDisallow: /\n'
      : 'User-agent: *\nDisallow: /\n';
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=3600, must-revalidate',
        ...NOINDEX_HEADERS
      }
    });
  }

  if (pathname === '/' && isReviewHost) {
    const dest = new URL('/review.html', request.url);
    return new Response(null, {
      headers: {
        'x-middleware-rewrite': dest.toString(),
        ...NOINDEX_HEADERS
      }
    });
  }

  return new Response(null, {
    headers: {
      'x-middleware-next': '1',
      ...NOINDEX_HEADERS
    }
  });
}
