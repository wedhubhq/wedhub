// Supabase Edge Function: check-auth-provider (verify_jwt = false)
// Rate-limited server check preventing Email OTP sign-in for emails already
// registered via Google OAuth, without exposing auth.users data to the client.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const WINDOW_MS = 10 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;
const MAX_PER_IP = 30;
const MAX_PER_EMAIL = 10;

const GOOGLE_ONLY_MESSAGE = 'This email is registered with Google. Please continue with Google instead.';
const RATE_LIMIT_MESSAGE = 'Too many sign-in checks from this connection. Please wait a few minutes and try again.';

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function getClientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for') || req.headers.get('cf-connecting-ip') || '';
  return fwd.split(',')[0].trim() || 'unknown';
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

async function consumeRateLimitBucket(admin: any, keyHash: string, limit: number): Promise<boolean> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const { data: existing } = await admin
    .from('auth_provider_check_attempts')
    .select('attempt_count, window_started_at, blocked_until')
    .eq('key_hash', keyHash)
    .maybeSingle();

  if (existing?.blocked_until && new Date(existing.blocked_until).getTime() > now) {
    return false;
  }

  const windowStart = existing?.window_started_at ? new Date(existing.window_started_at).getTime() : 0;
  const expiredWindow = !windowStart || now - windowStart > WINDOW_MS;
  const nextCount = expiredWindow ? 1 : (existing?.attempt_count || 0) + 1;
  const blockedUntil = nextCount > limit ? new Date(now + BLOCK_MS).toISOString() : null;

  await admin.from('auth_provider_check_attempts').upsert(
    {
      key_hash: keyHash,
      attempt_count: nextCount,
      window_started_at: expiredWindow ? nowIso : existing.window_started_at,
      blocked_until: blockedUntil,
      updated_at: nowIso
    },
    { onConflict: 'key_hash' }
  );

  return nextCount <= limit;
}

async function findAuthUserByEmail(admin: any, email: string): Promise<any | null> {
  const { data: profiles } = await admin
    .from('profiles')
    .select('id')
    .ilike('email', escapeLikePattern(email))
    .limit(5);

  if (Array.isArray(profiles)) {
    for (const profile of profiles) {
      if (!profile?.id) continue;
      const { data, error } = await admin.auth.admin.getUserById(profile.id);
      if (!error && data?.user?.email?.trim().toLowerCase() === email) {
        return data.user;
      }
    }
  }

  for (let page = 1; page <= 25; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) {
      throw new Error(error.message || 'Auth user lookup failed');
    }
    const users = Array.isArray(data?.users) ? data.users : [];
    const match = users.find((u: any) => typeof u?.email === 'string' && u.email.trim().toLowerCase() === email);
    if (match) return match;
    if (users.length < 1000) break;
  }

  return null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ allowOtp: false, message: 'Method not allowed.' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    if (!supabaseUrl || !serviceKey) {
      return new Response(JSON.stringify({ allowOtp: false, message: 'Authentication check unavailable.' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const body = await req.json().catch(() => ({}));
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return new Response(JSON.stringify({ allowOtp: false, message: 'Please enter a valid email address.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const admin = createClient(supabaseUrl, serviceKey);
    const clientIp = getClientIp(req);
    const ipHash = await sha256Hex(`ip:${clientIp}`);
    const emailHash = await sha256Hex(`email:${email}`);

    const ipAllowed = await consumeRateLimitBucket(admin, ipHash, MAX_PER_IP);
    const emailAllowed = ipAllowed ? await consumeRateLimitBucket(admin, emailHash, MAX_PER_EMAIL) : false;

    if (!ipAllowed || !emailAllowed) {
      return new Response(
        JSON.stringify({ allowOtp: false, rateLimited: true, message: RATE_LIMIT_MESSAGE }),
        { status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const existingUser = await findAuthUserByEmail(admin, email);
    if (existingUser) {
      const providers = Array.isArray(existingUser.app_metadata?.providers)
        ? existingUser.app_metadata.providers
        : existingUser.app_metadata?.provider
          ? [existingUser.app_metadata.provider]
          : [];
      if (providers.includes('google') && !providers.includes('email')) {
        return new Response(
          JSON.stringify({ allowOtp: false, message: GOOGLE_ONLY_MESSAGE }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    return new Response(JSON.stringify({ allowOtp: true }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    console.error('[check-auth-provider] error:', err instanceof Error ? err.message : String(err));
    return new Response(JSON.stringify({ allowOtp: false, message: 'Unable to verify sign-in method right now.' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
