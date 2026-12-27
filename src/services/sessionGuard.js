// Single active session controller (1 active session per user account, no IP locking).
// Pure vanilla JS with injectable dependencies so it can be unit-tested cleanly in Node.

export const SESSION_REVOKED_MESSAGE =
  'Signed out — this account was opened on another device.';

const LOCAL_SESSION_KEY_PREFIX = 'wedhub_active_session_id:';
const PENDING_FRESH_LOGIN_KEY = 'wedhub_pending_fresh_login';
const PENDING_FRESH_LOGIN_TTL_MS = 5 * 60 * 1000;

function defaultLocalStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function defaultSessionStorage() {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function defaultGenerateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `sess-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function getLocalSessionKey(userId) {
  return `${LOCAL_SESSION_KEY_PREFIX}${String(userId || '').trim()}`;
}

export function getLocalSessionId(userId, storage = defaultLocalStorage()) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId || !storage) return '';
  try {
    return String(storage.getItem(getLocalSessionKey(cleanUserId)) || '').trim();
  } catch {
    return '';
  }
}

export function setLocalSessionId(userId, sessionId, storage = defaultLocalStorage()) {
  const cleanUserId = String(userId || '').trim();
  const cleanSessionId = String(sessionId || '').trim();
  if (!cleanUserId || !cleanSessionId || !storage) return;
  try {
    storage.setItem(getLocalSessionKey(cleanUserId), cleanSessionId);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function clearLocalSessionId(userId, storage = defaultLocalStorage()) {
  const cleanUserId = String(userId || '').trim();
  if (!cleanUserId || !storage) return;
  try {
    storage.removeItem(getLocalSessionKey(cleanUserId));
  } catch {
    // Ignore
  }
}

export function markPendingFreshLogin(sessionStore = defaultSessionStorage()) {
  if (!sessionStore) return;
  try {
    sessionStore.setItem(PENDING_FRESH_LOGIN_KEY, String(Date.now()));
  } catch {
    // Ignore
  }
}

export function clearPendingFreshLogin(sessionStore = defaultSessionStorage()) {
  if (!sessionStore) return;
  try {
    sessionStore.removeItem(PENDING_FRESH_LOGIN_KEY);
  } catch {
    // Ignore
  }
}

export function consumePendingFreshLogin(sessionStore = defaultSessionStorage()) {
  if (!sessionStore) return false;
  try {
    const raw = sessionStore.getItem(PENDING_FRESH_LOGIN_KEY);
    if (!raw) return false;
    sessionStore.removeItem(PENDING_FRESH_LOGIN_KEY);
    const ts = Number(raw);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    return Date.now() - ts <= PENDING_FRESH_LOGIN_TTL_MS;
  } catch {
    return false;
  }
}

export function hasAuthCallbackInUrl(loc = typeof window !== 'undefined' ? window.location : null) {
  if (!loc) return false;
  const hash = String(loc.hash || '');
  const search = String(loc.search || '');
  return hash.includes('access_token=') || /[?&]code=/.test(search);
}

export function buildDeviceHint(nav = typeof navigator !== 'undefined' ? navigator : null) {
  const ua = String(nav?.userAgent || '');
  if (!ua) return 'Browser';

  let browser = 'Browser';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(ua)) browser = 'Opera';
  else if (/Chrome\//.test(ua) && !/Edg\//.test(ua)) browser = 'Chrome';
  else if (/Firefox\//.test(ua)) browser = 'Firefox';
  else if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) browser = 'Safari';

  let os = '';
  if (/iPhone|iPad|iPod/.test(ua)) os = 'iOS';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/Macintosh|Mac OS X/.test(ua)) os = 'macOS';
  else if (/Windows/.test(ua)) os = 'Windows';
  else if (/Linux/.test(ua)) os = 'Linux';

  return (os ? `${browser} · ${os}` : browser).slice(0, 160);
}

export function createSessionController({
  supabase,
  isConfigured = true,
  storage = defaultLocalStorage(),
  sessionStore = defaultSessionStorage(),
  generateId = defaultGenerateId,
  getDeviceHint = buildDeviceHint,
  onKickedOut = null,
  minVerifyIntervalMs = 3000,
  now = () => Date.now()
} = {}) {
  let _claimingPromise = null;
  let _verifyingPromise = null;
  let _lastVerifiedAt = 0;
  let _lastVerifiedUserId = '';
  let _kickedForUserId = '';

  async function claimForUser(userId, { forceNew = true } = {}) {
    const cleanUserId = String(userId || '').trim();
    if (!cleanUserId || !isConfigured || !supabase?.rpc) {
      return { ok: false, skipped: true, sessionId: '' };
    }

    if (_claimingPromise) {
      return _claimingPromise;
    }

    _kickedForUserId = '';
    const existing = getLocalSessionId(cleanUserId, storage);
    const sid = !forceNew && existing ? existing : String(generateId()).trim();
    setLocalSessionId(cleanUserId, sid, storage);

    _claimingPromise = (async () => {
      try {
        const hint = String(getDeviceHint?.() || '').trim().slice(0, 160) || null;
        const { error } = await supabase.rpc('claim_active_session', {
          p_session_id: sid,
          p_device_hint: hint
        });
        if (error) {
          return { ok: false, sessionId: sid, error };
        }
        _lastVerifiedAt = now();
        _lastVerifiedUserId = cleanUserId;
        return { ok: true, sessionId: sid };
      } catch (err) {
        return { ok: false, sessionId: sid, error: err };
      } finally {
        _claimingPromise = null;
      }
    })();

    return _claimingPromise;
  }

  async function verifyActiveSession(userId, { force = false } = {}) {
    const cleanUserId = String(userId || '').trim();
    if (!cleanUserId || !isConfigured || !supabase?.rpc) {
      return { active: true, skipped: true };
    }

    if (_claimingPromise) {
      await _claimingPromise;
    }

    if (_kickedForUserId === cleanUserId) {
      return { active: false, kicked: true, alreadyHandled: true };
    }

    const ts = now();
    if (!force && _lastVerifiedUserId === cleanUserId && ts - _lastVerifiedAt < minVerifyIntervalMs) {
      return { active: true, throttled: true };
    }

    if (_verifyingPromise) {
      return _verifyingPromise;
    }

    _verifyingPromise = (async () => {
      try {
        const localSessionId = getLocalSessionId(cleanUserId, storage) || '';
        const { data, error } = await supabase.rpc('is_active_session', {
          p_session_id: localSessionId
        });
        _lastVerifiedAt = now();
        _lastVerifiedUserId = cleanUserId;

        // Fail open on transient network/offline/timeout errors or before migration is applied
        if (error) {
          return { active: true, error };
        }

        if (data === false) {
          _kickedForUserId = cleanUserId;
          clearLocalSessionId(cleanUserId, storage);
          try {
            await supabase.auth.signOut({ scope: 'local' });
          } catch {
            // Proceed to clear local UI state regardless
          }
          onKickedOut?.(SESSION_REVOKED_MESSAGE);
          return { active: false, kicked: true };
        }

        return { active: true };
      } catch (err) {
        return { active: true, error: err };
      } finally {
        _verifyingPromise = null;
      }
    })();

    return _verifyingPromise;
  }

  async function handleSessionEstablished(userId, { isFreshLogin = false } = {}) {
    const cleanUserId = String(userId || '').trim();
    if (!cleanUserId || !isConfigured || !supabase?.rpc) {
      return { status: 'noop' };
    }

    const pendingFresh = consumePendingFreshLogin(sessionStore);
    if (isFreshLogin || pendingFresh) {
      const claimRes = await claimForUser(cleanUserId, { forceNew: true });
      return { status: claimRes.ok ? 'claimed' : 'claim_error', ...claimRes };
    }

    // Reload, second tab in same browser, or silent auth refresh:
    // Share localStorage session_id and verify without stealing another device's slot.
    const existingLocal = getLocalSessionId(cleanUserId, storage);
    if (existingLocal) {
      const verifyRes = await verifyActiveSession(cleanUserId, { force: true });
      return { status: verifyRes.kicked ? 'kicked' : 'verified', ...verifyRes };
    }

    // No local session_id (e.g., pre-rollout browser session or cleared storage).
    // Only claim if no server-side active session row exists yet; otherwise kick out cleanly.
    try {
      const { data, error } = await supabase
        .from('user_active_sessions')
        .select('session_id')
        .eq('user_id', cleanUserId)
        .maybeSingle();

      if (error) {
        return { status: 'error_ignored', error };
      }
      if (!data) {
        const claimRes = await claimForUser(cleanUserId, { forceNew: true });
        return { status: claimRes.ok ? 'claimed' : 'claim_error', ...claimRes };
      }
      const verifyRes = await verifyActiveSession(cleanUserId, { force: true });
      return { status: verifyRes.kicked ? 'kicked' : 'verified', ...verifyRes };
    } catch (err) {
      return { status: 'error_ignored', error: err };
    }
  }

  function clearForUser(userId) {
    const cleanUserId = String(userId || '').trim();
    if (cleanUserId) {
      clearLocalSessionId(cleanUserId, storage);
    }
    if (_lastVerifiedUserId === cleanUserId) {
      _lastVerifiedAt = 0;
      _lastVerifiedUserId = '';
    }
    if (_kickedForUserId === cleanUserId) {
      _kickedForUserId = '';
    }
  }

  return {
    claimForUser,
    verifyActiveSession,
    handleSessionEstablished,
    clearForUser
  };
}
