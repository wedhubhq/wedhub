import {
  OAUTH_INVITE_COOKIE,
  OAUTH_STATE_COOKIE,
  clearOAuthCookies,
  getRequestOrigin,
  parseCookies,
  redirectResponse,
  safeEqual,
  sanitizeInviteToken,
} from '../_helpers.js';

function escapeLikePattern(value) {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function decodeJwtPayload(jwt) {
  const parts = typeof jwt === 'string' ? jwt.split('.') : [];
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function validateGoogleIdTokenClaims(idToken, expectedClientId) {
  const payload = decodeJwtPayload(idToken);
  if (!payload || typeof payload !== 'object') {
    throw new Error('Malformed Google id_token payload');
  }
  const audMatches = Array.isArray(payload.aud)
    ? payload.aud.includes(expectedClientId)
    : payload.aud === expectedClientId;
  if (!audMatches) {
    throw new Error('Google id_token audience mismatch');
  }
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com') {
    throw new Error('Google id_token issuer mismatch');
  }
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now() - 60_000) {
    throw new Error('Google id_token expired');
  }
  const verified = payload.email_verified === true || payload.email_verified === 'true';
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!verified || !email || !email.includes('@')) {
    throw new Error('Google account email missing or unverified');
  }
  return email;
}

/**
 * Look up a Supabase Auth user by email without relying on a small single-page user cap.
 */
async function findAuthUserByEmail(supabaseUrl, serviceRoleKey, email) {
  const adminHeaders = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
  };

  // Fast O(1) lookup via public.profiles first, then verify exact user email in auth.users.
  const escaped = escapeLikePattern(email);
  const profileRes = await fetch(
    `${supabaseUrl}/rest/v1/profiles?email=ilike.${encodeURIComponent(escaped)}&select=id&limit=5`,
    { headers: adminHeaders }
  );
  if (profileRes.ok) {
    const profiles = await profileRes.json();
    if (Array.isArray(profiles)) {
      for (const profile of profiles) {
        if (!profile?.id) continue;
        const userRes = await fetch(
          `${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(profile.id)}`,
          { headers: adminHeaders }
        );
        if (!userRes.ok) continue;
        const userData = await userRes.json();
        const user = userData?.user || userData;
        if (typeof user?.email === 'string' && user.email.trim().toLowerCase() === email) {
          return user;
        }
      }
    }
  }

  // Fallback to paginated Admin Auth users listing if no profile row matched yet.
  const perPage = 1000;
  for (let page = 1; page <= 25; page++) {
    const listRes = await fetch(
      `${supabaseUrl}/auth/v1/admin/users?page=${page}&per_page=${perPage}`,
      { headers: adminHeaders }
    );
    if (!listRes.ok) {
      throw new Error(`Supabase admin user lookup failed (${listRes.status})`);
    }
    const listData = await listRes.json();
    const users = Array.isArray(listData?.users) ? listData.users : [];
    const match = users.find(
      (u) => typeof u?.email === 'string' && u.email.trim().toLowerCase() === email
    );
    if (match) return match;
    if (users.length < perPage) break;
  }

  return null;
}

/**
 * Complete custom Google OAuth login: verify state cookie, exchange code with Google,
 * block duplicate Email-OTP accounts, sign in with Supabase id_token, and hand tokens back.
 */
export async function GET(request) {
  const url = new URL(request.url);
  const origin = getRequestOrigin(request);
  const isHttps = origin.startsWith('https://');
  const clearedCookies = clearOAuthCookies(isHttps);
  const cookies = parseCookies(request.headers.get('cookie'));
  const inviteToken = sanitizeInviteToken(cookies[OAUTH_INVITE_COOKIE]);

  const errorRedirect = (errorCode) => {
    const dest = new URL('/', origin);
    dest.searchParams.set('auth_error', errorCode);
    if (inviteToken) dest.searchParams.set('invite', inviteToken);
    return redirectResponse(dest.toString(), clearedCookies);
  };

  const providerError = url.searchParams.get('error');
  if (providerError) {
    console.warn('[auth/google/callback] Google returned error:', providerError);
    return errorRedirect('google_oauth_denied');
  }

  const stateParam = url.searchParams.get('state') || '';
  const cookieState = cookies[OAUTH_STATE_COOKIE] || '';
  const code = url.searchParams.get('code') || '';
  if (!safeEqual(stateParam, cookieState) || !code) {
    console.warn('[auth/google/callback] Missing code or mismatched OAuth state cookie');
    return errorRedirect('google_oauth_invalid_state');
  }

  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const supabaseUrl = (process.env.SUPABASE_URL || 'https://auth.wedhubhq.com')
    .trim()
    .replace(/\/+$/, '');
  const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();
  const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!clientId || !clientSecret || !supabasePublishableKey || !supabaseServiceRoleKey) {
    console.error('[auth/google/callback] Missing required OAuth or Supabase env vars', {
      hasClientId: Boolean(clientId),
      hasClientSecret: Boolean(clientSecret),
      hasPublishableKey: Boolean(supabasePublishableKey),
      hasServiceRoleKey: Boolean(supabaseServiceRoleKey),
    });
    return errorRedirect('google_oauth_config');
  }

  try {
    const redirectUri = `${origin}/api/auth/google/callback`;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });

    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData?.id_token) {
      console.error(
        '[auth/google/callback] Google token exchange failed:',
        tokenRes.status,
        tokenData?.error || 'missing_id_token'
      );
      return errorRedirect('google_oauth_failed');
    }

    const googleEmail = validateGoogleIdTokenClaims(tokenData.id_token, clientId);
    const existingUser = await findAuthUserByEmail(
      supabaseUrl,
      supabaseServiceRoleKey,
      googleEmail
    );

    if (existingUser) {
      const providers = Array.isArray(existingUser.app_metadata?.providers)
        ? existingUser.app_metadata.providers
        : existingUser.app_metadata?.provider
          ? [existingUser.app_metadata.provider]
          : [];
      if (providers.includes('email') && !providers.includes('google')) {
        return errorRedirect('email_otp_exists');
      }
    }

    const supaRes = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=id_token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabasePublishableKey,
      },
      body: JSON.stringify({
        provider: 'google',
        id_token: tokenData.id_token,
      }),
    });

    const sessionData = await supaRes.json().catch(() => ({}));
    if (!supaRes.ok || !sessionData?.access_token || !sessionData?.refresh_token) {
      console.error(
        '[auth/google/callback] Supabase signInWithIdToken failed:',
        supaRes.status,
        sessionData?.error_code || sessionData?.error || sessionData?.msg || 'unknown'
      );
      return errorRedirect('google_oauth_failed');
    }

    const hashParams = new URLSearchParams({
      access_token: sessionData.access_token,
      refresh_token: sessionData.refresh_token,
      expires_in: String(sessionData.expires_in || 3600),
      token_type: sessionData.token_type || 'bearer',
      type: 'magiclink',
    });

    const dest = new URL('/', origin);
    if (inviteToken) dest.searchParams.set('invite', inviteToken);
    dest.hash = hashParams.toString();

    return redirectResponse(dest.toString(), clearedCookies);
  } catch (err) {
    console.error('[auth/google/callback] Unexpected error:', err?.message || err);
    return errorRedirect('google_oauth_failed');
  }
}
