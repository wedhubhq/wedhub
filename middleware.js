export const config = {
  matcher: '/'
};

export default function middleware(request) {
  const host = (request.headers.get('host') || '').toLowerCase().split(':')[0];
  if (host === 'review.wedhubhq.com') {
    const dest = new URL('/review.html', request.url);
    return new Response(null, {
      headers: {
        'x-middleware-rewrite': dest.toString()
      }
    });
  }
  return new Response(null, {
    headers: {
      'x-middleware-next': '1'
    }
  });
}
