// Supabase Client Configuration for WedHub
// Reads public URL & publishable/anon key injected at deploy time via Vercel env vars (src/env.js)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const runtimeEnv =
  typeof window !== 'undefined' && window.__WEDHUB_ENV__
    ? window.__WEDHUB_ENV__
    : {};

function normalizeSupabaseUrl(raw = '') {
  const trimmed = String(raw || '').trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed) return '';
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

export const DEFAULT_PRODUCTION_SITE_URL = 'https://music.wedhubhq.com';
export const SUPABASE_URL = normalizeSupabaseUrl(runtimeEnv.SUPABASE_URL);
export const SUPABASE_PUBLISHABLE_KEY = String(runtimeEnv.SUPABASE_PUBLISHABLE_KEY || '').trim().replace(/^['"]|['"]$/g, '');
export const SITE_URL = normalizeSupabaseUrl(runtimeEnv.SITE_URL) || DEFAULT_PRODUCTION_SITE_URL;
export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);

export function getAppOrigin() {
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return window.location.origin;
  }
  return SITE_URL || DEFAULT_PRODUCTION_SITE_URL;
}

const SUPABASE_FETCH_TIMEOUT_MS = 18000;

function fetchWithNoStoreAndTimeout(input, init) {
  const nextInit = init ? { ...init, cache: 'no-store' } : { cache: 'no-store' };
  if (typeof AbortController === 'undefined') {
    return fetch(input, nextInit);
  }
  const controller = new AbortController();
  const extSignal = nextInit.signal;
  if (extSignal) {
    if (extSignal.aborted) {
      controller.abort(extSignal.reason);
    } else {
      extSignal.addEventListener('abort', () => controller.abort(extSignal.reason), { once: true });
    }
  }
  nextInit.signal = controller.signal;
  const timer = setTimeout(() => {
    try {
      controller.abort(new DOMException('Supabase request timed out.', 'TimeoutError'));
    } catch {
      controller.abort();
    }
  }, SUPABASE_FETCH_TIMEOUT_MS);
  return fetch(input, nextInit).finally(() => clearTimeout(timer));
}

export const supabase = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      },
      global: {
        fetch: fetchWithNoStoreAndTimeout
      }
    })
  : {
      auth: {
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
        getSession: async () => ({ data: { session: null }, error: null }),
        refreshSession: async () => ({ data: { session: null }, error: null }),
        signInWithOtp: async () => ({ error: new Error('Supabase environment variables are not configured.') }),
        verifyOtp: async () => ({ error: new Error('Supabase environment variables are not configured.') }),
        signOut: async () => ({ error: null })
      },
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }), order: async () => ({ data: [], error: null }) }), order: async () => ({ data: [], error: null }) })
      }),
      rpc: async () => ({ data: null, error: new Error('Supabase environment variables are not configured.') }),
      functions: {
        invoke: async () => ({ data: null, error: new Error('Supabase environment variables are not configured.') })
      },
      storage: {
        from: () => ({
          upload: async () => ({ error: new Error('Supabase environment variables are not configured.') }),
          getPublicUrl: () => ({ data: { publicUrl: '' } })
        })
      }
    };

export {
  SESSION_REVOKED_MESSAGE,
  buildDeviceHint,
  clearLocalSessionId,
  clearPendingFreshLogin,
  createSessionController,
  getLocalSessionId,
  hasAuthCallbackInUrl,
  markPendingFreshLogin,
  setLocalSessionId
} from './sessionGuard.js';

/**
 * Headers that prove the signed-in user to WedHub's own /api routes.
 * Returns {} when nobody is signed in (the route will then answer 401).
 */
export async function getAuthHeaders() {
  try {
    let { data } = await supabase.auth.getSession();
    let token = data?.session?.access_token || '';
    if (!token) {
      const { data: refreshed } = await supabase.auth.refreshSession();
      token = refreshed?.session?.access_token || '';
    }
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}
