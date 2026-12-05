import crypto from 'node:crypto';
import {
  OAUTH_INVITE_COOKIE,
  OAUTH_STATE_COOKIE,
  buildCookieHeader,
  getRequestOrigin,
  redirectResponse,
  sanitizeInviteToken,
} from './_helpers.js';

/**
 * Start custom Google OAuth login so consent branding shows wedhubhq.com
 * and CSRF state is validated in /api/auth/google/callback.
 */
export async function GET(request) {
  const origin = getRequestOrigin(request);
  const isHttps = origin.startsWith('https://');
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();

  if (!clientId) {
    console.error('[auth/google] Missing GOOGLE_CLIENT_ID env var');
    return redirectResponse(`${origin}/?auth_error=google_oauth_config`);
  }

  const url = new URL(request.url);
  const inviteToken = sanitizeInviteToken(url.searchParams.get('invite'));
  const state = crypto.randomBytes(32).toString('base64url');
  const redirectUri = `${origin}/api/auth/google/callback`;

  const googleAuthUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  googleAuthUrl.searchParams.set('client_id', clientId);
  googleAuthUrl.searchParams.set('redirect_uri', redirectUri);
  googleAuthUrl.searchParams.set('response_type', 'code');
  googleAuthUrl.searchParams.set('scope', 'openid email profile');
  googleAuthUrl.searchParams.set('state', state);

  const cookies = [
    buildCookieHeader(OAUTH_STATE_COOKIE, state, { maxAge: 600, secure: isHttps }),
    inviteToken
      ? buildCookieHeader(OAUTH_INVITE_COOKIE, inviteToken, { maxAge: 600, secure: isHttps })
      : buildCookieHeader(OAUTH_INVITE_COOKIE, '', { maxAge: 0, secure: isHttps }),
  ];

  return redirectResponse(googleAuthUrl.toString(), cookies);
}
