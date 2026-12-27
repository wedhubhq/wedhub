import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SESSION_REVOKED_MESSAGE,
  buildDeviceHint,
  createSessionController,
  getLocalSessionId,
  hasAuthCallbackInUrl,
  markPendingFreshLogin
} from '../../src/services/sessionGuard.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

function createFakeBackend({ failRpc = false } = {}) {
  const rows = new Map();
  const signOutCalls = [];
  const rpcCalls = [];

  const supabase = {
    auth: {
      signOut: async (opts) => {
        signOutCalls.push(opts || null);
        return { error: null };
      }
    },
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      if (failRpc) return { data: null, error: new Error('Network offline') };
      if (name === 'claim_active_session') {
        rows.set('u1', { session_id: args.p_session_id, device_hint: args.p_device_hint });
        return { data: true, error: null };
      }
      if (name === 'is_active_session') {
        const stored = rows.get('u1')?.session_id || '';
        return { data: Boolean(stored && args.p_session_id && stored === args.p_session_id), error: null };
      }
      return { data: null, error: new Error(`Unknown RPC ${name}`) };
    },
    from: (table) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table !== 'user_active_sessions') return { data: null, error: null };
            return { data: rows.get('u1') || null, error: null };
          }
        })
      })
    })
  };

  return { supabase, rows, signOutCalls, rpcCalls };
}

test('Device A fresh login claims active session; same-browser Tab 2 shares session_id and stays active', async () => {
  const backend = createFakeBackend();
  const sharedLocalStorage = createMemoryStorage();
  let seq = 0;

  // Tab 1 fresh login on Device A
  const tab1SessionStore = createMemoryStorage();
  markPendingFreshLogin(tab1SessionStore);
  const tab1 = createSessionController({
    supabase: backend.supabase,
    storage: sharedLocalStorage,
    sessionStore: tab1SessionStore,
    generateId: () => `uuid-${++seq}`,
    getDeviceHint: () => 'Chrome · macOS',
    minVerifyIntervalMs: 0
  });

  const loginRes = await tab1.handleSessionEstablished('u1');
  assert.equal(loginRes.status, 'claimed');
  assert.equal(getLocalSessionId('u1', sharedLocalStorage), 'uuid-1');
  assert.equal(backend.rows.get('u1').session_id, 'uuid-1');

  // Tab 2 opens in the same browser (shares localStorage, no fresh login flag)
  const tab2 = createSessionController({
    supabase: backend.supabase,
    storage: sharedLocalStorage,
    sessionStore: createMemoryStorage(),
    generateId: () => `uuid-${++seq}`,
    getDeviceHint: () => 'Chrome · macOS',
    minVerifyIntervalMs: 0
  });

  const tab2Res = await tab2.handleSessionEstablished('u1', { isFreshLogin: false });
  assert.equal(tab2Res.status, 'verified');
  assert.equal(tab2Res.active, true);
  assert.equal(getLocalSessionId('u1', sharedLocalStorage), 'uuid-1');
  assert.equal(backend.signOutCalls.length, 0);
  // Tab 2 must NOT claim a new session
  assert.equal(backend.rpcCalls.filter((c) => c.name === 'claim_active_session').length, 1);
});

test('Device B login kicks out Device A with local sign-out and calm notice', async () => {
  const backend = createFakeBackend();
  const storageA = createMemoryStorage();
  const storageB = createMemoryStorage();
  const kickedMessagesA = [];
  let seq = 0;

  const deviceA = createSessionController({
    supabase: backend.supabase,
    storage: storageA,
    sessionStore: createMemoryStorage(),
    generateId: () => `uuid-${++seq}`,
    getDeviceHint: () => 'Chrome · macOS',
    onKickedOut: (msg) => kickedMessagesA.push(msg),
    minVerifyIntervalMs: 0
  });
  const deviceB = createSessionController({
    supabase: backend.supabase,
    storage: storageB,
    sessionStore: createMemoryStorage(),
    generateId: () => `uuid-${++seq}`,
    getDeviceHint: () => 'Safari · iOS',
    minVerifyIntervalMs: 0
  });

  await deviceA.handleSessionEstablished('u1', { isFreshLogin: true });
  assert.equal(backend.rows.get('u1').session_id, 'uuid-1');

  // Device B logs in with the same account
  await deviceB.handleSessionEstablished('u1', { isFreshLogin: true });
  assert.equal(backend.rows.get('u1').session_id, 'uuid-2');

  // Device A checks session (focus / visibilitychange / heartbeat)
  const checkA = await deviceA.verifyActiveSession('u1', { force: true });
  assert.equal(checkA.active, false);
  assert.equal(checkA.kicked, true);
  assert.deepEqual(backend.signOutCalls, [{ scope: 'local' }]);
  assert.equal(getLocalSessionId('u1', storageA), '');
  assert.deepEqual(kickedMessagesA, [SESSION_REVOKED_MESSAGE]);

  // Device B remains active
  const checkB = await deviceB.verifyActiveSession('u1', { force: true });
  assert.equal(checkB.active, true);
});

test('Pre-rollout session with no local ID claims only if server has no active row', async () => {
  const backend = createFakeBackend();
  const storageA = createMemoryStorage();
  const storageB = createMemoryStorage();
  const kickedB = [];

  const first = createSessionController({
    supabase: backend.supabase,
    storage: storageA,
    sessionStore: createMemoryStorage(),
    generateId: () => 'first-id',
    minVerifyIntervalMs: 0
  });
  const r1 = await first.handleSessionEstablished('u1', { isFreshLogin: false });
  assert.equal(r1.status, 'claimed');
  assert.equal(getLocalSessionId('u1', storageA), 'first-id');

  // Another device without local ID sees existing server row -> kicked locally
  const second = createSessionController({
    supabase: backend.supabase,
    storage: storageB,
    sessionStore: createMemoryStorage(),
    generateId: () => 'second-id',
    onKickedOut: (m) => kickedB.push(m),
    minVerifyIntervalMs: 0
  });
  const r2 = await second.handleSessionEstablished('u1', { isFreshLogin: false });
  assert.equal(r2.status, 'kicked');
  assert.equal(backend.rows.get('u1').session_id, 'first-id');
  assert.deepEqual(kickedB, [SESSION_REVOKED_MESSAGE]);
});

test('Transient RPC error fails open and unauthenticated public portal is a no-op', async () => {
  const offline = createFakeBackend({ failRpc: true });
  const kicked = [];
  const ctrl = createSessionController({
    supabase: offline.supabase,
    storage: createMemoryStorage(),
    sessionStore: createMemoryStorage(),
    onKickedOut: (m) => kicked.push(m),
    minVerifyIntervalMs: 0
  });

  const resOffline = await ctrl.verifyActiveSession('u1', { force: true });
  assert.equal(resOffline.active, true);
  assert.equal(kicked.length, 0);
  assert.equal(offline.signOutCalls.length, 0);

  const resGuest = await ctrl.verifyActiveSession('', { force: true });
  assert.equal(resGuest.skipped, true);
  assert.equal(resGuest.active, true);
});

test('Helpers detect auth callbacks and produce compact device hints', () => {
  assert.equal(hasAuthCallbackInUrl({ hash: '#access_token=abc', search: '' }), true);
  assert.equal(hasAuthCallbackInUrl({ hash: '', search: '?code=xyz' }), true);
  assert.equal(hasAuthCallbackInUrl({ hash: '#couple/foo', search: '' }), false);
  assert.equal(
    buildDeviceHint({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/159.0 Safari/537.36'
    }),
    'Chrome · macOS'
  );
  assert.equal(
    buildDeviceHint({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
    }),
    'Safari · iOS'
  );
});
