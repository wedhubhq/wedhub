// Unit & handler tests for Phase 02 review API routes and utils (all network calls mocked).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://fake.supabase.test';
process.env.SUPABASE_PUBLISHABLE_KEY = 'fake-pub';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service';

const { POST: publicPost, GET: publicGet } = await import('../../api/review/public.js');
const { POST: adminPost, GET: adminGet } = await import('../../api/review/admin.js');
const { GET: accountGet, POST: sessionTouchPost } = await import('../../api/review/session-touch.js');
const accountPost = sessionTouchPost;
const { default: middleware } = await import('../../middleware.js');
const { resetMemoryRateLimitsForTesting } = await import('../../api/_lib/curatorAuth.js');
const {
  DEFAULT_DELIVERABLE_TYPES,
  buildDeliverableSlug,
  computeNextDraftVersion,
  escapeHtml,
  extractGalleryPrefix,
  formatClientDraftLabel,
  formatDeliverableTitle,
  formatDraftVersionLabel,
  formatExpiryInfo,
  formatShareRoleLabel,
  formatTimecode,
  formatTimecodeRange,
  generateFourDigitPin,
  getDeliverableTypesFromSettings,
  matchesExactQuery,
  normalizeDeliverableTypes,
  parseReviewPathname,
  parseStreamVideoUrl,
  parseTimecodeInput,
  preserveScroll,
  safeHttpUrl,
  sortVersionsByDraftDesc
} = await import('../../src/review/utils.js');
const {
  classifyPinDot,
  computeScrubberPercent,
  isEditableElement,
  renderVideoPlayerHtml
} = await import('../../src/review/player.js');
const { createHtml5Adapter } = await import('../../src/review/playerAdapters/html5Adapter.js');
const { createYouTubeAdapter } = await import('../../src/review/playerAdapters/youtubeAdapter.js');
const { createVimeoAdapter } = await import('../../src/review/playerAdapters/vimeoAdapter.js');
const { createDriveAdapter } = await import('../../src/review/playerAdapters/driveAdapter.js');

const PROJ_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const VER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const WS_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const IDS_25 = Array.from({ length: 25 }, (_, i) => `11111111-1111-4111-8111-${String(i + 1).padStart(12, '0')}`);

let world;
let calls;

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const req = (method, url, { token, body, ip = '2.2.2.2' } = {}) =>
  new Request(url, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'x-real-ip': ip, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });

beforeEach(() => {
  resetMemoryRateLimitsForTesting();
  calls = [];
  world = {
    pinVerdict: { ok: true, project_id: PROJ_ID, pin_mode: 'custom', share_role: 'client_view' },
    shareRole: 'client_view',
    expiresAt: new Date(Date.now() + 86400000 * 30).toISOString(),
    comments: [],
    manuallyEdited: false,
    requirePinForGuests: false,
    pinMode: 'custom',
    commentsEnabled: true,
    feedbackClosedAt: null,
    workspace: { plan: 'studio_paid', plan_status: 'active', plan_expires_at: null, last_plan_name: null, grace_period_ends_at: null },
    versions: null,
    galleryProjects: null,
    galleryVersions: null,
    galleryPinVerdict: { ok: true, couple_id: 'cp1', pin_source: 'couple_portal' },
    rateLimitVerdict: { allowed: true, retry_after_seconds: 10 },
    users: {
      'admin-ok': { id: 'u1', email: 'wedhubhq@gmail.com' },
      'admin-unlisted': { id: 'u2', email: 'unlisted@test.local' },
      'editor-tok': { id: 'u3', email: 'editor@test.local' }
    },
    roles: { u1: 'wedhub_admin', u2: 'wedhub_admin', u3: 'studio_editor' }
  };

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method || 'GET', body: opts.body });

    if (u.endsWith('/auth/v1/user')) {
      const tok = (opts.headers?.Authorization || '').replace('Bearer ', '');
      return world.users[tok] ? json(world.users[tok]) : json({ msg: 'bad' }, 401);
    }
    if (u.includes('/rest/v1/profiles?')) {
      if (u.includes('workspace_id=eq.') && world.teamProfiles) {
        return json(world.teamProfiles);
      }
      if (u.includes('select=id,name,email,role,workspace_id') && world.teamProfiles) {
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        if (idMatch) {
          const targetId = decodeURIComponent(idMatch[1]);
          return json(world.teamProfiles.filter((p) => p.id === targetId));
        }
      }
      if (u.includes('select=id,workspace_id')) {
        return json(world.adminProfiles || [{ id: 'u-cust-1', workspace_id: WS_ID }]);
      }
      if (u.includes('select=id,role,workspace_id,agency') || u.includes('select=id,name,email,workspace_id') || u.includes('select=id,name,email,role,workspace_id')) {
        if ((opts.method || 'GET') === 'PATCH') {
          const patch = JSON.parse(opts.body);
          world.accountProfile = { ...(world.accountProfile || {}), ...patch };
          return json([world.accountProfile]);
        }
        return json(world.accountProfile ? [world.accountProfile] : []);
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const patch = JSON.parse(opts.body);
        world.accountProfile = { ...(world.accountProfile || {}), ...patch };
        return json([world.accountProfile]);
      }
      if (u.includes('select=name,email,workspace_id')) {
        return json(world.touchProfile ? [world.touchProfile] : []);
      }
      const id = decodeURIComponent(u.match(/id=eq\.([^&]+)/)[1]);
      return json([{ role: world.roles[id] }]);
    }
    if (u.includes('/rest/v1/review_customers')) {
      world.reviewCustomers = world.reviewCustomers || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        if (world.reviewCustomers.some((c) => c.user_id === row.user_id)) {
          return json({ code: '23505', message: 'duplicate' }, 409);
        }
        const created = { id: `77777777-7777-4777-8777-${String(world.reviewCustomers.length + 1).padStart(12, '0')}`, total_paid_inr: 0, ...row };
        world.reviewCustomers.unshift(created);
        return json([created], 201);
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const patch = JSON.parse(opts.body);
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const uidMatch = u.match(/[?&]user_id=eq\.([^&]+)/);
        world.reviewCustomers = world.reviewCustomers.map((c) => {
          if (idMatch && c.id === decodeURIComponent(idMatch[1])) return { ...c, ...patch };
          if (uidMatch && c.user_id === decodeURIComponent(uidMatch[1])) return { ...c, ...patch };
          return c;
        });
        const matched = world.reviewCustomers.filter((c) => {
          if (idMatch) return c.id === decodeURIComponent(idMatch[1]);
          if (uidMatch) return c.user_id === decodeURIComponent(uidMatch[1]);
          return false;
        });
        return json(matched);
      }
      const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
      const uidMatch = u.match(/[?&]user_id=eq\.([^&]+)/);
      if (idMatch) return json(world.reviewCustomers.filter((c) => c.id === decodeURIComponent(idMatch[1])));
      if (uidMatch) return json(world.reviewCustomers.filter((c) => c.user_id === decodeURIComponent(uidMatch[1])));
      return json(world.reviewCustomers);
    }
    if (u.includes('/rest/v1/review_customer_events')) {
      world.reviewCustomerEvents = world.reviewCustomerEvents || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = { id: `66666666-6666-4666-8666-${String(world.reviewCustomerEvents.length + 1).padStart(12, '0')}`, created_at: '2026-12-31T02:00:00Z', ...row };
        world.reviewCustomerEvents.unshift(created);
        return json([created], 201);
      }
      return json(world.reviewCustomerEvents);
    }
    if (u.includes('/rest/v1/playlists?')) return json(world.musicPlaylists || []);
    if (u.includes('/rest/v1/usage_history?')) return json(world.musicUsage || []);
    if (u.includes('/rest/v1/couple_portals?')) return json(world.musicPortals || []);
    if (u.includes('/rest/v1/review_feedback')) {
      if ((opts.method || 'GET') === 'DELETE') {
        const id = decodeURIComponent(u.match(/id=eq\.([^&]+)/)[1]);
        world.adminFeedback = (world.adminFeedback || []).filter((f) => f.id !== id);
        return json([{ id }]);
      }
      return json(world.adminFeedback || []);
    }
    if (u.includes('/rest/v1/review_coupons')) {
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        if ((world.adminCoupons || []).some((c) => c.code === row.code)) {
          return json({ code: '23505', message: 'duplicate key value' }, 409);
        }
        const created = { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', redeemed_count: 0, created_at: '2026-12-31T00:00:00Z', ...row };
        world.adminCoupons = [created, ...(world.adminCoupons || [])];
        return json([created], 201);
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const id = decodeURIComponent(u.match(/id=eq\.([^&]+)/)[1]);
        const patch = JSON.parse(opts.body);
        world.adminCoupons = (world.adminCoupons || []).map((c) => (c.id === id ? { ...c, ...patch } : c));
        return json(world.adminCoupons.filter((c) => c.id === id));
      }
      if ((opts.method || 'GET') === 'DELETE') {
        const id = decodeURIComponent(u.match(/id=eq\.([^&]+)/)[1]);
        world.adminCoupons = (world.adminCoupons || []).filter((c) => c.id !== id);
        return json([{ id }]);
      }
      const codeMatch = u.match(/[?&]code=eq\.([^&]+)/);
      if (codeMatch) {
        const target = decodeURIComponent(codeMatch[1]).toUpperCase();
        return json((world.adminCoupons || []).filter((c) => String(c.code || '').toUpperCase() === target));
      }
      return json(world.adminCoupons || []);
    }
    if (u.includes('/rest/v1/review_coupon_redemptions')) {
      world.adminCouponRedemptions = world.adminCouponRedemptions || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = { id: 'red-1', ...row };
        world.adminCouponRedemptions.push(created);
        return json([created], 201);
      }
      const cMatch = u.match(/coupon_id=eq\.([^&]+)/);
      const uMatch = u.match(/user_id=eq\.([^&]+)/);
      if (cMatch && uMatch) {
        return json(
          world.adminCouponRedemptions.filter(
            (r) => r.coupon_id === decodeURIComponent(cMatch[1]) && r.user_id === decodeURIComponent(uMatch[1])
          )
        );
      }
      return json(world.adminCouponRedemptions);
    }
    if (u.includes('/storage/v1/object/review-assets/')) {
      return json({ Key: 'review-assets/uploaded.png' }, 200);
    }
    if (u.includes('/rest/v1/platform_admins?')) return json([]);
    if (u.includes('/rest/v1/rpc/api_rate_limit_hit')) return json(world.rateLimitVerdict || { allowed: true, retry_after_seconds: 10 });
    if (u.includes('/rest/v1/rpc/get_public_review_site_settings')) {
      return json({
        site_title: 'WedHub Review',
        visibility_toggles: { showGuestApprovalButton: true },
        feature_flags: { requirePinForGuests: Boolean(world.requirePinForGuests) }
      });
    }
    if (u.includes('/rest/v1/review_site_settings?')) {
      if ((opts.method || 'GET') === 'PATCH') {
        const parsed = JSON.parse(opts.body);
        return json([{ id: 'global', ...parsed }]);
      }
      return json([
        {
          id: 'global',
          site_title: 'WedHub Review',
          admin_allowlist_emails: ['wedhubhq@gmail.com'],
          manually_edited: world.manuallyEdited,
          visibility_toggles: { showLandingHero: true },
          feature_flags: { freeMaxProjects: 3 }
        }
      ]);
    }
    if (u.includes('/rest/v1/rpc/verify_review_project_pin')) {
      return json(world.pinVerdict);
    }
    if (u.includes('/rest/v1/rpc/verify_couple_gallery_pin')) {
      return json(world.galleryPinVerdict);
    }
    if (u.includes('/rest/v1/rpc/seed_default_review_roles')) {
      return json({ ok: true });
    }
    if (u.includes('/rest/v1/review_roles')) {
      world.reviewRoles = world.reviewRoles || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        if (world.reviewRoles.some((r) => r.workspace_id === row.workspace_id && r.name.toLowerCase() === row.name.toLowerCase())) {
          return json({ code: '23505', message: 'duplicate role name' }, 409);
        }
        const created = {
          id: `99999999-9999-4999-8999-${String(world.reviewRoles.length + 1).padStart(12, '0')}`,
          created_at: '2026-12-31T00:00:00Z',
          updated_at: '2026-12-31T00:00:00Z',
          ...row
        };
        world.reviewRoles.push(created);
        return json([created], 201);
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
        const patch = JSON.parse(opts.body);
        if (
          patch.name &&
          world.reviewRoles.some((r) => r.id !== id && r.name.toLowerCase() === String(patch.name).toLowerCase())
        ) {
          return json({ code: '23505', message: 'duplicate role name' }, 409);
        }
        world.reviewRoles = world.reviewRoles.map((r) => (r.id === id ? { ...r, ...patch } : r));
        return json(world.reviewRoles.filter((r) => r.id === id));
      }
      if ((opts.method || 'GET') === 'DELETE') {
        const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
        const removed = world.reviewRoles.filter((r) => r.id === id);
        world.reviewRoles = world.reviewRoles.filter((r) => r.id !== id);
        return json(removed);
      }
      const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
      let rows = [...world.reviewRoles];
      if (wsMatch) rows = rows.filter((r) => r.workspace_id === decodeURIComponent(wsMatch[1]));
      return json(rows);
    }
    if (u.includes('/rest/v1/review_member_roles')) {
      world.reviewMemberRoles = world.reviewMemberRoles || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = {
          id: `88888888-8888-4888-8888-${String(world.reviewMemberRoles.length + 1).padStart(12, '0')}`,
          created_at: '2026-12-31T00:00:00Z',
          ...row
        };
        world.reviewMemberRoles.push(created);
        return json([created], 201);
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
        const patch = JSON.parse(opts.body);
        world.reviewMemberRoles = world.reviewMemberRoles.map((m) => (m.id === id ? { ...m, ...patch } : m));
        return json(world.reviewMemberRoles.filter((m) => m.id === id));
      }
      let rows = [...world.reviewMemberRoles];
      const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
      const uMatch = u.match(/[?&]user_id=eq\.([^&]+)/);
      const rMatch = u.match(/[?&]role_id=eq\.([^&]+)/);
      if (wsMatch) rows = rows.filter((m) => m.workspace_id === decodeURIComponent(wsMatch[1]));
      if (uMatch) rows = rows.filter((m) => m.user_id === decodeURIComponent(uMatch[1]));
      if (rMatch) rows = rows.filter((m) => m.role_id === decodeURIComponent(rMatch[1]));
      return json(rows);
    }
    if (u.includes('/rest/v1/review_activity_log')) {
      world.activityLog = world.activityLog || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = {
          id: `77777777-1111-4111-8111-${String(world.activityLog.length + 1).padStart(12, '0')}`,
          created_at: new Date().toISOString(),
          ...row
        };
        world.activityLog.unshift(created);
        return json([created], 201);
      }
      if ((opts.method || 'GET') === 'DELETE') {
        const inMatch = u.match(/[?&]project_id=in\.\(([^)]+)\)/);
        if (inMatch) {
          const ids = new Set(decodeURIComponent(inMatch[1]).split(',').map((s) => s.trim()));
          world.activityLog = world.activityLog.filter((e) => !ids.has(e.project_id));
        }
        return json([]);
      }
      let rows = [...world.activityLog];
      const pMatch = u.match(/[?&]project_id=eq\.([^&]+)/);
      const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
      if (pMatch) rows = rows.filter((e) => e.project_id === decodeURIComponent(pMatch[1]));
      if (wsMatch) rows = rows.filter((e) => e.workspace_id === decodeURIComponent(wsMatch[1]));
      return json(rows);
    }
    if (u.includes('/rest/v1/invites')) {
      world.invites = world.invites || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = { id: `66666666-1111-4111-8111-${String(world.invites.length + 1).padStart(12, '0')}`, created_at: new Date().toISOString(), accepted_at: null, ...row };
        world.invites.unshift(created);
        return json([created], 201);
      }
      return json(world.invites);
    }
    if (u.includes('r2.cloudflarestorage.com')) {
      world.r2Calls = world.r2Calls || [];
      world.r2Calls.push({ url: u, method: opts.method || 'GET', body: opts.body });
      if ((opts.method || 'GET') === 'POST' && u.includes('uploads=')) {
        return new Response('<InitiateMultipartUploadResult><UploadId>up-r2-1</UploadId></InitiateMultipartUploadResult>', {
          status: 200,
          headers: { 'Content-Type': 'application/xml' }
        });
      }
      if ((opts.method || 'GET') === 'POST' && u.includes('uploadId=')) {
        return new Response('<CompleteMultipartUploadResult><ETag>"done"</ETag></CompleteMultipartUploadResult>', {
          status: 200,
          headers: { 'Content-Type': 'application/xml' }
        });
      }
      return new Response('', { status: 204 });
    }
    if (u.includes('/rest/v1/review_storage_objects')) {
      world.storageObjects = world.storageObjects || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = {
          id: `55555555-5555-4555-8555-${String(world.storageObjects.length + 1).padStart(12, '0')}`,
          created_at: new Date().toISOString(),
          ...row
        };
        world.storageObjects.push(created);
        return json([created], 201);
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const patch = JSON.parse(opts.body);
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const keyMatch = u.match(/[?&]object_key=eq\.([^&]+)/);
        const projInMatch = u.match(/[?&]project_id=in\.\(([^)]+)\)/);
        const projIds = projInMatch ? new Set(decodeURIComponent(projInMatch[1]).split(',').map((s) => s.trim())) : null;
        world.storageObjects = world.storageObjects.map((o) => {
          if (idMatch && o.id === decodeURIComponent(idMatch[1])) return { ...o, ...patch };
          if (keyMatch && o.object_key === decodeURIComponent(keyMatch[1])) return { ...o, ...patch };
          if (projIds && projIds.has(o.project_id)) return { ...o, ...patch };
          return o;
        });
        return json(
          world.storageObjects.filter((o) => {
            if (idMatch) return o.id === decodeURIComponent(idMatch[1]);
            if (keyMatch) return o.object_key === decodeURIComponent(keyMatch[1]);
            if (projIds) return false;
            return false;
          })
        );
      }
      let rows = [...world.storageObjects];
      const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
      const pMatch = u.match(/[?&]project_id=eq\.([^&]+)/);
      const vMatch = u.match(/[?&]version_id=eq\.([^&]+)/);
      const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
      const keyMatch = u.match(/[?&]object_key=eq\.([^&]+)/);
      const kindMatch = u.match(/[?&]asset_kind=eq\.([^&]+)/);
      if (wsMatch) rows = rows.filter((o) => o.workspace_id === decodeURIComponent(wsMatch[1]));
      if (pMatch) rows = rows.filter((o) => o.project_id === decodeURIComponent(pMatch[1]));
      if (vMatch) rows = rows.filter((o) => o.version_id === decodeURIComponent(vMatch[1]));
      if (idMatch) rows = rows.filter((o) => o.id === decodeURIComponent(idMatch[1]));
      if (keyMatch) rows = rows.filter((o) => o.object_key === decodeURIComponent(keyMatch[1]));
      if (kindMatch) rows = rows.filter((o) => o.asset_kind === decodeURIComponent(kindMatch[1]));
      if (u.includes('status=eq.uploading')) {
        rows = rows.filter((o) => o.status === 'uploading');
      }
      if (u.includes('status=in.(uploading,ready)')) {
        rows = rows.filter((o) => o.status === 'uploading' || o.status === 'ready');
      }
      const inMatch = u.match(/[?&]object_key=in\.([^&]+)/);
      if (inMatch) {
        const rawList = decodeURIComponent(inMatch[1]).replace(/^\(|\)$/g, '');
        const allowed = new Set(rawList.split(',').map((s) => s.replace(/^"|"$/g, '')));
        rows = rows.filter((o) => allowed.has(o.object_key));
      }
      return json(rows);
    }
    if (u.includes('/rest/v1/profiles') && world.bootstrapMode) {
      world.bootstrappedProfiles = world.bootstrappedProfiles || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        world.bootstrappedProfiles.push(row);
        return json([row], 201);
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const patch = JSON.parse(opts.body);
        world.bootstrappedProfiles = world.bootstrappedProfiles.map((p) => ({ ...p, ...patch }));
        return json(world.bootstrappedProfiles);
      }
      return json(world.bootstrappedProfiles);
    }
    if (u.includes('/rest/v1/workspaces') && world.bootstrapMode) {
      world.bootstrappedWorkspaces = world.bootstrappedWorkspaces || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = { id: '22222222-2222-4222-8222-000000000641', ...row };
        world.bootstrappedWorkspaces.push(created);
        return json([created], 201);
      }
      return json(world.bootstrappedWorkspaces);
    }
    if (u.includes('/rest/v1/workspaces?')) {
      if ((opts.method || 'GET') === 'PATCH') {
        world.lastWorkspacePatch = JSON.parse(opts.body);
        return json([{ id: WS_ID, ...world.lastWorkspacePatch }]);
      }
      if (u.includes('select=id,name,owner_id')) {
        return json([{ id: WS_ID, name: world.wsName || 'Aarav Studio', owner_id: world.wsOwnerId || 'u1' }]);
      }
      if (u.includes('select=id,name,plan')) {
        return json([{ id: WS_ID, name: world.wsName || 'Aarav Studio', plan: world.workspace?.plan || 'studio_paid', plan_status: 'active', owner_id: 'u-cust-1' }]);
      }
      return json(world.workspace ? [world.workspace] : []);
    }
    if (u.includes('/rest/v1/review_couple_portals')) {
      world.reviewCouplePortals = world.reviewCouplePortals || [];
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = {
          id: `44444444-4444-4444-8444-${String(world.reviewCouplePortals.length + 1).padStart(12, '0')}`,
          created_at: new Date().toISOString(),
          ...row
        };
        world.reviewCouplePortals.push(created);
        return json([created], 201);
      }
      let rows = [...world.reviewCouplePortals];
      const slugEq = u.match(/[?&]slug=eq\.([^&]+)/);
      const slugLike = u.match(/[?&]slug=like\.([^&]+)/);
      const coupleEq = u.match(/[?&]couple_id=eq\.([^&]+)/);
      const wsEq = u.match(/[?&]workspace_id=eq\.([^&]+)/);
      if (slugEq) rows = rows.filter((r) => r.slug === decodeURIComponent(slugEq[1]));
      if (slugLike) {
        const pref = decodeURIComponent(slugLike[1]).replace(/%$/, '').toLowerCase();
        rows = rows.filter((r) => String(r.slug || '').toLowerCase().startsWith(pref));
      }
      if (coupleEq) rows = rows.filter((r) => r.couple_id === decodeURIComponent(coupleEq[1]));
      if (wsEq) rows = rows.filter((r) => r.workspace_id === decodeURIComponent(wsEq[1]));
      return json(rows);
    }
    if (u.includes('/rest/v1/review_projects')) {
      if ((opts.method || 'GET') === 'DELETE') {
        if (world.customProjects) {
          const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
          const cliMatch = u.match(/[?&]client_id=eq\.([^&]+)/);
          const cpMatch = u.match(/[?&]couple_id=eq\.([^&]+)/);
          const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
          const ws = wsMatch ? decodeURIComponent(wsMatch[1]) : null;
          if (idMatch) {
            const pid = decodeURIComponent(idMatch[1]);
            const removed = world.customProjects.filter((p) => p.id === pid && (!ws || p.workspace_id === ws));
            world.customProjects = world.customProjects.filter((p) => !(p.id === pid && (!ws || p.workspace_id === ws)));
            return json(removed);
          }
          if (cpMatch) {
            const cpid = decodeURIComponent(cpMatch[1]);
            const removed = world.customProjects.filter((p) => p.couple_id === cpid && (!ws || p.workspace_id === ws));
            world.customProjects = world.customProjects.filter((p) => !(p.couple_id === cpid && (!ws || p.workspace_id === ws)));
            return json(removed);
          }
          if (cliMatch) {
            const cid = decodeURIComponent(cliMatch[1]);
            const removed = world.customProjects.filter((p) => p.client_id === cid && (!ws || p.workspace_id === ws));
            world.customProjects = world.customProjects.filter((p) => !(p.client_id === cid && (!ws || p.workspace_id === ws)));
            return json(removed);
          }
        }
        return json([{ id: PROJ_ID }]);
      }
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ...row
        };
        world.lastCreatedProject = created;
        return json([created], 201);
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const patch = JSON.parse(opts.body);
        world.lastProjectPatch = patch;
        return json([{ id: PROJ_ID, status: patch.status || 'approved', ...patch }]);
      }
      if (world.customProjects) {
        let rows = [...world.customProjects];
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const cliMatch = u.match(/[?&]client_id=eq\.([^&]+)/);
        const cpMatch = u.match(/[?&]couple_id=eq\.([^&]+)/);
        const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
        if (idMatch) rows = rows.filter((p) => p.id === decodeURIComponent(idMatch[1]));
        if (cliMatch) rows = rows.filter((p) => p.client_id === decodeURIComponent(cliMatch[1]));
        if (cpMatch) rows = rows.filter((p) => p.couple_id === decodeURIComponent(cpMatch[1]));
        if (wsMatch) rows = rows.filter((p) => p.workspace_id === decodeURIComponent(wsMatch[1]));
        return json(rows);
      }
      if (u.includes('slug=like.')) {
        return json(world.galleryProjects || []);
      }
      if (u.includes('slug=eq.missing')) return json([]);
      return json([
        {
          id: PROJ_ID,
          workspace_id: WS_ID,
          slug: 'asha-dev',
          title: 'Asha & Dev',
          description: '',
          status: 'in_review',
          pin_mode: world.pinMode || 'custom',
          share_role: world.shareRole,
          plan_tier: 'free',
          expires_at: world.expiresAt,
          max_voice_note_seconds: 60,
          allow_downloads: false,
          comments_enabled: world.commentsEnabled,
          feedback_closed_at: world.feedbackClosedAt,
          client_id: 'c1',
          couple_id: 'cp1'
        }
      ]);
    }
    if (u.includes('/rest/v1/clients')) {
      if (world.clients) {
        if ((opts.method || 'GET') === 'POST') {
          const row = JSON.parse(opts.body);
          const created = {
            id: `44444444-4444-4444-8444-${String(world.clients.length + 1).padStart(12, '0')}`,
            created_at: new Date().toISOString(),
            ...row
          };
          world.clients.push(created);
          return json([created], 201);
        }
        if ((opts.method || 'GET') === 'DELETE') {
          const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
          const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
          const id = idMatch ? decodeURIComponent(idMatch[1]) : '';
          const ws = wsMatch ? decodeURIComponent(wsMatch[1]) : null;
          const removed = world.clients.filter((c) => c.id === id && (!ws || c.workspace_id === ws));
          world.clients = world.clients.filter((c) => !(c.id === id && (!ws || c.workspace_id === ws)));
          return json(removed);
        }
        let rows = [...world.clients];
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
        if (idMatch) rows = rows.filter((c) => c.id === decodeURIComponent(idMatch[1]));
        if (wsMatch) rows = rows.filter((c) => c.workspace_id === decodeURIComponent(wsMatch[1]));
        return json(rows);
      }
      return json([{ name: 'Studio Client' }]);
    }
    if (u.includes('/rest/v1/couples') && !u.includes('/rest/v1/couple_portals')) {
      if (world.couples) {
        if ((opts.method || 'GET') === 'DELETE') {
          const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
          const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
          const id = idMatch ? decodeURIComponent(idMatch[1]) : '';
          const ws = wsMatch ? decodeURIComponent(wsMatch[1]) : null;
          const removed = world.couples.filter((c) => c.id === id && (!ws || c.workspace_id === ws));
          world.couples = world.couples.filter((c) => !(c.id === id && (!ws || c.workspace_id === ws)));
          return json(removed);
        }
        if ((opts.method || 'GET') === 'POST') {
          const row = JSON.parse(opts.body);
          const created = {
            id: `33333333-3333-4333-8333-${String(world.couples.length + 1).padStart(12, '0')}`,
            created_at: new Date().toISOString(),
            ...row
          };
          world.couples.push(created);
          return json([created], 201);
        }
        let rows = [...world.couples];
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const wsMatch = u.match(/[?&]workspace_id=eq\.([^&]+)/);
        if (idMatch) rows = rows.filter((c) => c.id === decodeURIComponent(idMatch[1]));
        if (wsMatch) rows = rows.filter((c) => c.workspace_id === decodeURIComponent(wsMatch[1]));
        return json(rows);
      }
      return json([{ names: 'Asha & Dev' }]);
    }
    if (u.includes('/rest/v1/review_versions')) {
      if ((opts.method || 'GET') === 'POST') {
        const row = JSON.parse(opts.body);
        const created = {
          id: `bbbbbbbb-bbbb-4bbb-8bbb-${String((world.createdVersions || []).length + 2).padStart(12, '0')}`,
          created_at: new Date().toISOString(),
          ...row
        };
        world.createdVersions = [...(world.createdVersions || []), created];
        return json([created], 201);
      }
      if ((opts.method || 'GET') === 'PATCH') {
        const p = JSON.parse(opts.body);
        world.lastVersionPatch = p;
        return json([{ id: VER_ID, project_id: PROJ_ID, version_label: 'v1', video_label: 'Highlight', ...p }]);
      }
      if ((opts.method || 'GET') === 'DELETE') {
        if (world.failVersionDelete) return json({ message: 'trigger rejected delete' }, 409);
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const delId = idMatch ? decodeURIComponent(idMatch[1]) : '';
        if (Array.isArray(world.versions)) {
          world.versions = world.versions.filter((v) => v.id !== delId);
        }
        return new Response(null, { status: 204 });
      }
      if (u.includes('project_id=in.')) {
        const list = world.galleryVersions || [];
        return json(u.includes('approved_for_client_at=not.is.null') ? list.filter((v) => Boolean(v.approved_for_client_at)) : list);
      }
      const defaultVers = [
        {
          id: VER_ID,
          project_id: PROJ_ID,
          draft_number: 1,
          version_number: 1,
          version_label: 'Draft-01v1',
          video_label: 'Highlight',
          default_fps: 23.976,
          timeline_start_tc: '01:00:00:00',
          source_type: 'stream_link',
          source_provider: 'vimeo',
          source_url: 'https://vimeo.com/123456',
          approved_for_client_at: '2026-12-20T00:00:00Z'
        }
      ];
      const base = world.versions || defaultVers;
      if (/[?&]id=eq\./.test(u)) {
        const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
        return json(base.filter((v) => v.id === id));
      }
      return json(u.includes('approved_for_client_at=not.is.null') ? base.filter((v) => Boolean(v.approved_for_client_at)) : base);
    }
    if (u.includes('/storage/v1/object/sign/review-voice-notes/')) {
      const encoded = u.split('/storage/v1/object/sign/review-voice-notes/')[1];
      return json({ signedURL: `/object/sign/review-voice-notes/${encoded}?token=signed123` });
    }
    if (u.includes('/rest/v1/review_comments')) {
      if ((opts.method || 'GET') === 'POST') return json([{ id: 'cm1', short_code: 'c1', ...JSON.parse(opts.body) }], 201);
      if ((opts.method || 'GET') === 'PATCH') {
        const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
        const idx = world.comments.findIndex((c) => c.id === id);
        const patch = JSON.parse(opts.body);
        if (idx >= 0) world.comments[idx] = { ...world.comments[idx], ...patch };
        return json(idx >= 0 ? [world.comments[idx]] : []);
      }
      if ((opts.method || 'GET') === 'DELETE') {
        const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
        const removed = world.comments.filter((c) => c.id === id);
        world.comments = world.comments.filter((c) => c.id !== id);
        return json(removed);
      }
      if (/[?&]id=eq\./.test(u)) {
        const id = decodeURIComponent(u.match(/[?&]id=eq\.([^&]+)/)[1]);
        const found = world.comments.find((c) => c.id === id);
        return json(found ? [found] : []);
      }
      if (u.includes('visibility=eq.public')) {
        return json(world.comments.filter((c) => c.visibility !== 'team_only'));
      }
      const vIdMatch = u.match(/[?&]version_id=eq\.([^&]+)/);
      if (vIdMatch) {
        const vid = decodeURIComponent(vIdMatch[1]);
        return json(world.comments.filter((c) => c.version_id === vid));
      }
      const vKeyInMatch = u.match(/[?&]voice_r2_key=in\.([^&]+)/);
      if (vKeyInMatch) {
        const rawList = decodeURIComponent(vKeyInMatch[1]).replace(/^\(|\)$/g, '');
        const allowed = new Set(rawList.split(',').map((s) => s.replace(/^"|"$/g, '')));
        return json(world.comments.filter((c) => c.voice_r2_key && allowed.has(c.voice_r2_key)));
      }
      return json(world.comments);
    }
    if (opts.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': '0-0/3' } });

    throw new Error('Unexpected fetch in test: ' + u);
  };
});

test('src/review/utils.js: stream URL parsing, timecodes, exact matching, XSS escaping', () => {
  const yt = parseStreamVideoUrl('https://youtu.be/dQw4w9WgXcQ');
  assert.equal(yt.ok, true);
  assert.equal(yt.provider, 'youtube');
  assert.equal(yt.supportsTimeSync, true);

  const vimeo = parseStreamVideoUrl('https://vimeo.com/123456789/abc123def');
  assert.equal(vimeo.ok, true);
  assert.equal(vimeo.provider, 'vimeo');
  assert.equal(vimeo.hash, 'abc123def');
  assert.ok(vimeo.embedUrl.includes('h=abc123def'));

  const drive = parseStreamVideoUrl('https://drive.google.com/file/d/1aBcDeFgHiJkLmNoPqR/view?usp=sharing');
  assert.equal(drive.ok, true);
  assert.equal(drive.provider, 'google_drive');
  assert.equal(drive.supportsTimeSync, true);
  assert.equal(drive.useHtml5Video, true);
  assert.equal(drive.directUrl, 'https://drive.usercontent.google.com/download?id=1aBcDeFgHiJkLmNoPqR&export=download&confirm=t');
  assert.equal(drive.fallbackEmbedUrl, 'https://drive.google.com/file/d/1aBcDeFgHiJkLmNoPqR/preview');

  const dbx = parseStreamVideoUrl('https://www.dropbox.com/scl/fi/abc123/film.mp4?rlkey=xyz987&dl=0');
  assert.equal(dbx.ok, true);
  assert.equal(dbx.provider, 'dropbox');
  assert.equal(dbx.supportsTimeSync, true);
  assert.equal(dbx.useHtml5Video, true);
  assert.ok(dbx.canonicalUrl.includes('raw=1'));
  assert.ok(dbx.canonicalUrl.includes('rlkey=xyz987'));
  assert.equal(dbx.canonicalUrl.includes('dl=0'), false);

  assert.equal(parseStreamVideoUrl('https://www.dropbox.com/scl/fo/folder123/abc?rlkey=xyz').ok, false);

  const mp4 = parseStreamVideoUrl('https://cdn.example.com/weddings/highlight.mp4');
  assert.equal(mp4.ok, true);
  assert.equal(mp4.provider, 'direct_mp4');
  assert.equal(mp4.useHtml5Video, true);

  assert.equal(formatShareRoleLabel('team_view'), 'Team Link');
  assert.equal(formatShareRoleLabel('client_view'), 'Client Link');
  assert.equal(formatExpiryInfo(new Date(Date.now() - 10000).toISOString()).isExpired, true);
  assert.equal(formatExpiryInfo(new Date(Date.now() + 86400000 * 10).toISOString()).label, 'Expires in 10d');

  assert.equal(parseStreamVideoUrl('javascript:alert(1)').ok, false);
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
  assert.equal(escapeHtml('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
  assert.equal(formatDeliverableTitle('Tamara & Rohil — Reel'), 'Tamara & Rohil - Reel');
  assert.equal(formatDeliverableTitle('Srishty & Tanay — Highlight Film'), 'Srishty & Tanay - Highlight Film');
  assert.equal(formatDeliverableTitle('Plain - Title'), 'Plain - Title');

  assert.equal(formatTimecode(125), '02:05');
  assert.equal(formatTimecode(3665), '1:01:05');
  assert.equal(parseTimecodeInput('02:05.5'), 125.5);
  assert.ok(Number.isNaN(parseTimecodeInput('02:99')));

  // Exact normalized matching — rejects loose substring matches
  assert.equal(matchesExactQuery(['Asha & Dev Highlight Film'], 'highlight film'), true);
  assert.equal(matchesExactQuery(['Year End Heart'], 'ear'), false);
  assert.equal(matchesExactQuery(['Asha & Dev', 'v2'], 'asha, v2'), true);
});

test('api/review/public: header 200/404, unlock 200/401/429, comment, approve', async () => {
  const hdrOk = await publicGet(req('GET', 'https://r.test/api/review/public?slug=asha-dev'));
  assert.equal(hdrOk.status, 200);
  const hdrMissing = await publicGet(req('GET', 'https://r.test/api/review/public?slug=missing'));
  assert.equal(hdrMissing.status, 404);

  const unlocked = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }));
  assert.equal(unlocked.status, 200);
  assert.equal((await unlocked.json()).versions.length, 1);

  world.pinVerdict = { ok: false, error: 'Incorrect PIN.', attempts_left: 3 };
  const badPin = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '0000' } }));
  assert.equal(badPin.status, 401);

  world.pinVerdict = { ok: false, locked: true, scope: 'visitor', retry_after_seconds: 900, error: 'Locked' };
  const locked = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }));
  assert.equal(locked.status, 429);
  assert.equal(locked.headers.get('Retry-After'), '900');

  world.pinVerdict = { ok: true, project_id: PROJ_ID, pin_mode: 'custom' };
  const cmt = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: VER_ID, authorName: 'Asha', timecodeSeconds: 12.5, body: 'Great shot' }
    })
  );
  assert.equal(cmt.status, 201);

  const appr = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'approve', slug: 'asha-dev', pin: '4821', versionId: VER_ID, status: 'approved', approverName: 'Asha' }
    })
  );
  assert.equal(appr.status, 200);
  assert.equal((await appr.json()).version.status, 'approved');
});

test('api/review/public V1: expired 410, client_view hides team_only & does not sign its voice note, team_view allows it', async () => {
  const TEAM_CMT_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
  world.comments = [
    {
      id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc9',
      version_id: VER_ID,
      project_id: PROJ_ID,
      short_code: 'c1',
      timecode_seconds: 12,
      author_name: 'Asha',
      visibility: 'public',
      body: 'Client note',
      voice_note_url: `${WS_ID}/${PROJ_ID}/pub.webm`
    },
    {
      id: TEAM_CMT_ID,
      version_id: VER_ID,
      project_id: PROJ_ID,
      short_code: 'c2',
      timecode_seconds: null,
      author_name: 'Lead Editor',
      visibility: 'team_only',
      body: 'Internal grade note',
      voice_note_url: `${WS_ID}/${PROJ_ID}/team.webm`
    }
  ];

  // Expired link returns 410 on GET header and POST unlock
  world.expiresAt = new Date(Date.now() - 60000).toISOString();
  const expGet = await publicGet(req('GET', 'https://r.test/api/review/public?slug=asha-dev'));
  assert.equal(expGet.status, 410);
  assert.equal((await expGet.json()).expired, true);

  world.pinVerdict = { ok: false, expired: true, error: 'This review link has expired.' };
  const expPost = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }));
  assert.equal(expPost.status, 410);

  // Restore active link for client_view isolation check
  world.expiresAt = new Date(Date.now() + 86400000 * 30).toISOString();
  world.pinVerdict = { ok: true, project_id: PROJ_ID, pin_mode: 'custom', share_role: 'client_view' };
  world.shareRole = 'client_view';
  calls = [];
  const clientUnlock = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }));
  assert.equal(clientUnlock.status, 200);
  const clientJson = await clientUnlock.json();
  assert.equal(clientJson.project.shareRole, 'client_view');
  assert.equal(clientJson.comments.length, 1);
  assert.equal(clientJson.comments[0].short_code, 'c1');
  assert.ok(clientJson.comments[0].voice_note_signed_url.includes('pub.webm'));
  assert.equal(calls.some((c) => c.url.includes('team.webm')), false, 'must NOT sign team_only voice note in client_view');

  // client_view cannot post team_only comment (forced public) and cannot reply to team_only parent (404)
  const forcedPub = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: {
        action: 'comment',
        slug: 'asha-dev',
        pin: '4821',
        versionId: VER_ID,
        authorName: 'Asha',
        guestEmail: 'asha@example.com',
        visibility: 'team_only',
        timecodeSeconds: null,
        body: 'General note'
      }
    })
  );
  assert.equal(forcedPub.status, 201);
  const forcedRow = (await forcedPub.json()).comment;
  assert.equal(forcedRow.visibility, 'public');
  assert.equal(forcedRow.guest_email, 'asha@example.com');
  assert.equal(forcedRow.author_type, 'guest');
  assert.equal(forcedRow.timecode_seconds, null);

  const blockedReply = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: {
        action: 'comment',
        slug: 'asha-dev',
        pin: '4821',
        versionId: VER_ID,
        parentId: TEAM_CMT_ID,
        authorName: 'Asha',
        body: 'Sneak reply'
      }
    })
  );
  assert.equal(blockedReply.status, 404);

  // team_view sees both comments, signs both voice notes, and accepts team_only notes
  world.shareRole = 'team_view';
  world.pinVerdict = { ok: true, project_id: PROJ_ID, pin_mode: 'custom', share_role: 'team_view' };
  const teamUnlock = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }));
  assert.equal(teamUnlock.status, 200);
  const teamJson = await teamUnlock.json();
  assert.equal(teamJson.comments.length, 2);
  assert.ok(teamJson.comments[1].voice_note_signed_url.includes('team.webm'));

  const teamCmt = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: {
        action: 'comment',
        slug: 'asha-dev',
        pin: '4821',
        versionId: VER_ID,
        authorName: 'Second Shooter',
        visibility: 'team_only',
        body: 'Fix horizon line'
      }
    })
  );
  assert.equal(teamCmt.status, 201);
  assert.equal((await teamCmt.json()).comment.visibility, 'team_only');
});

test('api/review/admin: auth guards, dryRun, manual lock 409, URL validation, bulk batching of 20', async () => {
  assert.equal((await adminGet(req('GET', 'https://r.test/api/review/admin'))).status, 401);
  assert.equal((await adminGet(req('GET', 'https://r.test/api/review/admin', { token: 'editor-tok' }))).status, 403);
  assert.equal((await adminGet(req('GET', 'https://r.test/api/review/admin', { token: 'admin-unlisted' }))).status, 403);

  const okGet = await adminGet(req('GET', 'https://r.test/api/review/admin', { token: 'admin-ok' }));
  assert.equal(okGet.status, 200);

  // Reject javascript: nav link URL
  const badUrl = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'save_settings', patch: { nav_links: [{ label: 'Bad', href: 'javascript:alert(1)' }] } }
    })
  );
  assert.equal(badUrl.status, 400);

  // Dry-run does not PATCH
  calls = [];
  const dry = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'save_settings', dryRun: true, patch: { tagline: 'New' } }
    })
  );
  assert.equal(dry.status, 200);
  assert.equal((await dry.json()).dryRun, true);
  assert.equal(calls.some((c) => c.method === 'PATCH'), false);

  // Automated source blocked when manually_edited = true
  world.manuallyEdited = true;
  const blockedAuto = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'save_settings', source: 'automated', patch: { tagline: 'Overwrite' } }
    })
  );
  assert.equal(blockedAuto.status, 409);

  // Bulk status defaults to dryRun=true and batches by 20
  const bulkDry = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'bulk_project_status', projectIds: IDS_25, status: 'archived' }
    })
  );
  const dryBody = await bulkDry.json();
  assert.equal(dryBody.dryRun, true);
  assert.equal(dryBody.batchSize, 20);
  assert.equal(dryBody.batchCount, 2);

  calls = [];
  const bulkRun = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'bulk_project_status', projectIds: IDS_25, status: 'archived', dryRun: false }
    })
  );
  const runBody = await bulkRun.json();
  assert.equal(runBody.processedCount, 25);
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 2);
});

test('src/review/player.js & adapters: safe Node imports, shell markup, pin dots, scrubber math, editable guard', () => {
  const html5 = createHtml5Adapter({ provider: 'dropbox', embedUrl: 'https://www.dropbox.com/scl/fi/a/b.mp4?raw=1' });
  const yt = createYouTubeAdapter({ provider: 'youtube', videoId: 'dQw4w9WgXcQ' });
  const vm = createVimeoAdapter({ provider: 'vimeo', videoId: '123456', hash: 'abc123' });
  const gd = createDriveAdapter({
    provider: 'google_drive',
    videoId: '1234567890ab',
    directUrl: 'https://drive.usercontent.google.com/download?id=1234567890ab&export=download&confirm=t',
    fallbackEmbedUrl: 'https://drive.google.com/file/d/1234567890ab/preview'
  });

  for (const adapter of [html5, yt, vm, gd]) {
    for (const fn of ['mount', 'play', 'pause', 'seekTo', 'setRate', 'setVolume', 'getCurrentTime', 'getDuration', 'destroy']) {
      assert.equal(typeof adapter[fn], 'function', `${adapter.provider}.${fn} must be a function`);
    }
    adapter.destroy();
  }
  assert.equal(html5.capabilities.customChrome, true);
  assert.equal(yt.capabilities.customChrome, true);
  assert.equal(vm.capabilities.customChrome, true);
  assert.equal(gd.capabilities.customChrome, true);
  assert.equal(gd.capabilities.timeSync, true);

  assert.ok(renderVideoPlayerHtml(null).includes('No video version yet'));
  const pendingR2Html = renderVideoPlayerHtml({ source_type: 'direct_upload', storage_key: '<script>x</script>' });
  assert.ok(pendingR2Html.includes('Preparing secure video playback...'));
  assert.ok(!pendingR2Html.includes('<script>'));
  assert.ok(!pendingR2Html.includes('arrives in a future step'));
  const signedR2Html = renderVideoPlayerHtml({ source_type: 'direct_upload', playback_url: 'https://acct.r2.cloudflarestorage.com/b/k?X-Amz-Signature=abc' });
  assert.ok(signedR2Html.includes('data-provider="cloudflare_r2"'));
  const dbxHtml = renderVideoPlayerHtml({ source_type: 'stream_link', source_url: 'https://www.dropbox.com/scl/fi/a/b.mp4?dl=0' });
  assert.ok(dbxHtml.includes('id="review-player-shell"'));
  assert.ok(dbxHtml.includes('data-provider="dropbox"'));
  assert.ok(renderVideoPlayerHtml({ source_type: 'stream_link', source_url: 'https://youtu.be/dQw4w9WgXcQ' }).includes('data-provider="youtube"'));
  assert.ok(renderVideoPlayerHtml({ source_type: 'stream_link', source_url: 'https://vimeo.com/123456/abcdef' }).includes('data-provider="vimeo"'));
  assert.ok(renderVideoPlayerHtml({ source_type: 'stream_link', source_url: 'https://drive.google.com/file/d/1aBcDeFgHiJkLmNoPqR/view' }).includes('data-provider="google_drive"'));

  assert.equal(classifyPinDot({ resolved: true, visibility: 'team_only' }), 'resolved');
  assert.equal(classifyPinDot({ resolved: false, visibility: 'team_only' }), 'team');
  assert.equal(classifyPinDot({ resolved: false, visibility: 'public' }), 'public');

  assert.equal(computeScrubberPercent(30, 120), 25);
  assert.equal(computeScrubberPercent(200, 120), 100);
  assert.equal(computeScrubberPercent(-5, 120), 0);
  assert.equal(computeScrubberPercent(30, 0), 0);

  assert.equal(isEditableElement({ tagName: 'INPUT' }), true);
  assert.equal(isEditableElement({ tagName: 'TEXTAREA' }), true);
  assert.equal(isEditableElement({ tagName: 'SELECT' }), true);
  assert.equal(isEditableElement({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditableElement({ tagName: 'BUTTON', isContentEditable: false }), false);
  assert.equal(isEditableElement(null), false);
});

test('deliverable types helpers, auto slug builder, 4-digit PIN generator', () => {
  assert.deepEqual(DEFAULT_DELIVERABLE_TYPES, [
    'Highlight Film',
    'Teaser',
    'Full Film',
    'Sangeet Film',
    'Reel',
    'Custom'
  ]);
  assert.deepEqual(normalizeDeliverableTypes(['  Teaser ', 'teaser', 'Pre-Wedding Film', '']), [
    'Teaser',
    'Pre-Wedding Film',
    'Custom'
  ]);
  assert.deepEqual(normalizeDeliverableTypes([]), DEFAULT_DELIVERABLE_TYPES);
  assert.deepEqual(
    getDeliverableTypesFromSettings({ feature_flags: { deliverableTypes: ['Sangeet', 'Custom'] } }),
    ['Sangeet', 'Custom']
  );
  assert.deepEqual(getDeliverableTypesFromSettings({}), DEFAULT_DELIVERABLE_TYPES);

  const pin = generateFourDigitPin();
  assert.match(pin, /^\d{4}$/);
  assert.ok(Number(pin) >= 1000 && Number(pin) <= 9999);

  const slug1 = buildDeliverableSlug({
    clientName: 'Ishan Wadke',
    coupleNames: 'Arjun & Ananya',
    year: 'Dec 2026',
    deliverableType: 'Highlight Film',
    existingSlugs: []
  });
  assert.equal(slug1, 'ishan-wadke/arjun-ananya/2026/highlightfilm');

  const slug2 = buildDeliverableSlug({
    clientName: 'Ishan Wadke',
    coupleNames: 'Arjun & Ananya',
    year: '2026',
    deliverableType: 'Highlight Film',
    existingSlugs: [slug1]
  });
  assert.equal(slug2, 'ishan-wadke/arjun-ananya/2026/highlightfilm-2');

  const slugCustom = buildDeliverableSlug({
    clientName: 'Ishan Wadke',
    coupleNames: 'Arjun & Ananya',
    year: '2026',
    deliverableType: 'Custom',
    customTitle: 'Haldi Aftermovie'
  });
  assert.equal(slugCustom, 'ishan-wadke/arjun-ananya/2026/haldiaftermovie');
});

test('api/review/admin: returns default deliverableTypes and sanitizes/saves updates into feature_flags', async () => {
  const getRes = await adminGet(req('GET', 'https://r.test/api/review/admin', { token: 'admin-ok' }));
  assert.equal(getRes.status, 200);
  const getBody = await getRes.json();
  assert.deepEqual(getBody.settings.feature_flags.deliverableTypes, DEFAULT_DELIVERABLE_TYPES);

  // Reject non-array deliverable_types
  const badTypes = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'save_settings', patch: { deliverable_types: 'Highlight Film' } }
    })
  );
  assert.equal(badTypes.status, 400);

  // Reject >25 items
  const tooMany = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'save_settings', patch: { deliverable_types: Array.from({ length: 26 }, (_, i) => `Type ${i}`) } }
    })
  );
  assert.equal(tooMany.status, 400);

  // Dry-run merges deliverable_types into feature_flags.deliverableTypes and forces Custom
  calls = [];
  const dryRes = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: {
        action: 'save_settings',
        dryRun: true,
        patch: { deliverable_types: ['Teaser', 'teaser', 'Pre-Wedding Film'] }
      }
    })
  );
  assert.equal(dryRes.status, 200);
  const dryBody = await dryRes.json();
  assert.equal(dryBody.patch.feature_flags.freeMaxProjects, 3, 'must preserve existing feature_flags keys');
  assert.deepEqual(dryBody.patch.feature_flags.deliverableTypes, ['Teaser', 'Pre-Wedding Film', 'Custom']);
  assert.equal(calls.some((c) => c.method === 'PATCH'), false);

  // Live save persists deliverableTypes in feature_flags
  const saveRes = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: {
        action: 'save_settings',
        dryRun: false,
        patch: { deliverable_types: ['Highlight Film', 'Pre-Wedding Film'] }
      }
    })
  );
  assert.equal(saveRes.status, 200);
  const saveBody = await saveRes.json();
  assert.deepEqual(saveBody.settings.feature_flags.deliverableTypes, ['Highlight Film', 'Pre-Wedding Film', 'Custom']);
});

test('REV-01: api/review/public refuses to sign cross-workspace, cross-project, or traversal voice_note_url paths', async () => {
  const OTHER_WS = '99999999-9999-4999-8999-999999999999';
  const OTHER_PROJ = '88888888-8888-4888-8888-888888888888';
  world.comments = [
    {
      id: 'cm-ok',
      version_id: VER_ID,
      project_id: PROJ_ID,
      short_code: 'c1',
      visibility: 'public',
      body: 'Valid note',
      voice_note_url: `${WS_ID}/${PROJ_ID}/${VER_ID}/ok.webm`
    },
    {
      id: 'cm-xws',
      version_id: VER_ID,
      project_id: PROJ_ID,
      short_code: 'c2',
      visibility: 'public',
      body: 'Cross WS attack',
      voice_note_url: `${OTHER_WS}/${PROJ_ID}/${VER_ID}/steal.webm`
    },
    {
      id: 'cm-xproj',
      version_id: VER_ID,
      project_id: PROJ_ID,
      short_code: 'c3',
      visibility: 'public',
      body: 'Cross project attack',
      voice_note_url: `${WS_ID}/${OTHER_PROJ}/${VER_ID}/steal2.webm`
    },
    {
      id: 'cm-trav',
      version_id: VER_ID,
      project_id: PROJ_ID,
      short_code: 'c4',
      visibility: 'public',
      body: 'Traversal attack',
      voice_note_url: `${WS_ID}/${PROJ_ID}/../${OTHER_PROJ}/steal3.webm`
    }
  ];

  calls = [];
  const res = await publicPost(
    req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  const byId = new Map(data.comments.map((c) => [c.id, c]));

  assert.ok(byId.get('cm-ok').voice_note_signed_url?.includes('ok.webm'));
  assert.equal(byId.get('cm-xws').voice_note_signed_url, undefined);
  assert.equal(byId.get('cm-xproj').voice_note_signed_url, undefined);
  assert.equal(byId.get('cm-trav').voice_note_signed_url, undefined);

  const signCalls = calls.filter((c) => c.url.includes('/storage/v1/object/sign/'));
  assert.equal(signCalls.length, 1);
  assert.ok(signCalls[0].url.includes('ok.webm'));
});

test('REV-03: api/review/public enforces shared rate limit and requirePinForGuests on approve', async () => {
  world.rateLimitVerdict = { allowed: false, retry_after_seconds: 120 };
  const rlRes = await publicGet(req('GET', 'https://r.test/api/review/public?slug=asha-dev'));
  assert.equal(rlRes.status, 429);
  assert.equal(rlRes.headers.get('Retry-After'), '120');

  world.rateLimitVerdict = { allowed: true, retry_after_seconds: 10 };
  world.requirePinForGuests = true;
  world.pinMode = 'none';
  world.pinVerdict = { ok: true, project_id: PROJ_ID, pin_mode: 'none' };
  const blocked = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'approve', slug: 'asha-dev', pin: '', versionId: VER_ID, status: 'approved', approverName: 'Guest' }
    })
  );
  assert.equal(blocked.status, 403);

  world.pinMode = 'custom';
  world.pinVerdict = { ok: true, project_id: PROJ_ID, pin_mode: 'custom' };
  const allowed = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'approve', slug: 'asha-dev', pin: '4821', versionId: VER_ID, status: 'approved', approverName: 'Asha' }
    })
  );
  assert.equal(allowed.status, 200);
});

test('REV-06: api/review/admin rejects SVG uploads and data:image/svg+xml URLs', async () => {
  const svgUpload = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: {
        action: 'upload_media',
        kind: 'logo',
        contentType: 'image/svg+xml',
        dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')
      }
    })
  );
  assert.equal(svgUpload.status, 400);

  const svgDataUrl = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: {
        action: 'save_settings',
        patch: { logo_url: 'data:image/svg+xml;base64,PHN2Zz4=' }
      }
    })
  );
  assert.equal(svgDataUrl.status, 400);
});

test('MUS-01/MUS-03/REV-02: middleware blocks repo files, cross-domain HTML/sitemap, and enforces noindex robots.txt', async () => {
  const callMw = (host, pathname) =>
    middleware(new Request(`https://${host}${pathname}`, { headers: { host } }));

  const sqlRes = callMw('music.wedhubhq.com', '/supabase/schema.sql');
  assert.equal(sqlRes.status, 404);
  assert.equal(sqlRes.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');

  const reviewOnMusic = callMw('music.wedhubhq.com', '/review.html');
  assert.equal(reviewOnMusic.status, 404);

  const indexOnReview = callMw('review.wedhubhq.com', '/index.html');
  assert.equal(indexOnReview.status, 404);

  const sitemapOnReview = callMw('review.wedhubhq.com', '/sitemap.xml');
  assert.equal(sitemapOnReview.status, 404);

  const robotsReview = callMw('review.wedhubhq.com', '/robots.txt');
  assert.equal(robotsReview.status, 200);
  const robotsReviewBody = await robotsReview.text();
  assert.ok(robotsReviewBody.includes('Disallow: /'));
  assert.equal(robotsReviewBody.includes('music.wedhubhq.com'), false);
  assert.equal(robotsReview.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');

  const robotsMusic = callMw('music.wedhubhq.com', '/robots.txt');
  assert.equal(robotsMusic.status, 200);
  assert.ok((await robotsMusic.text()).includes('Disallow: /'));
  assert.equal(robotsMusic.headers.get('X-Robots-Tag'), 'noindex, nofollow, noarchive');

  const rootReview = callMw('review.wedhubhq.com', '/');
  assert.ok(rootReview.headers.get('x-middleware-rewrite')?.endsWith('/review.html'));
});

test('MUS-02: send-invite allowlists origin and enforces 20/hr invite rate limit', async () => {
  const rawTs = fs.readFileSync(new URL('../../supabase/functions/send-invite/index.ts', import.meta.url), 'utf8');
  const withoutImport = rawTs.replace(/^import \{ createClient \} from .*$/m, 'const createClient = () => { throw new Error("unused"); };');
  const jsCode = stripTypeScriptTypes(withoutImport);
  const tmpFile = path.join(os.tmpdir(), `send-invite-test-${Date.now()}.mjs`);
  fs.writeFileSync(tmpFile, jsCode, 'utf8');

  const prevDeno = globalThis.Deno;
  globalThis.Deno = {
    env: {
      get: (k) =>
        ({
          SUPABASE_URL: 'https://fake.supabase.test',
          SUPABASE_SERVICE_ROLE_KEY: 'fake-service',
          RESEND_API_KEY: 'fake-resend'
        })[k]
    }
  };

  try {
    const mod = await import(pathToFileURL(tmpFile).href);
    assert.equal(mod.resolveAllowedInviteOrigin('https://evil.example.com'), 'https://music.wedhubhq.com');
    assert.equal(mod.resolveAllowedInviteOrigin('https://music.wedhubhq.com@evil.example.com'), 'https://music.wedhubhq.com');
    assert.equal(mod.resolveAllowedInviteOrigin('https://review.wedhubhq.com'), 'https://review.wedhubhq.com');
    assert.equal(mod.resolveAllowedInviteOrigin('https://wedhubhq.com/'), 'https://wedhubhq.com');

    let inviteInserted = false;
    let resendCalls = 0;
    let rlAllowed = true;
    let rlArgs = null;

    const makeMockAdmin = () => ({
      auth: {
        getUser: async () => ({ data: { user: { id: 'caller-1', email: 'owner@studio.test' } }, error: null })
      },
      rpc: async (fn, args) => {
        if (fn === 'api_rate_limit_hit') {
          rlArgs = args;
          return { data: { allowed: rlAllowed, retry_after_seconds: 1800 }, error: null };
        }
        return { data: null, error: null };
      },
      from: (table) => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          ilike: () => chain,
          limit: () => chain,
          insert: () => {
            if (table === 'invites') inviteInserted = true;
            return {
              select: () => ({
                single: async () => ({ data: { id: 'inv-1', token: 'tok123' }, error: null }),
                maybeSingle: async () => ({ data: { id: 'sm-1' }, error: null })
              })
            };
          },
          upsert: () => chain,
          update: () => chain,
          maybeSingle: async () => {
            if (table === 'profiles') {
              return { data: { id: 'caller-1', name: 'Owner', role: 'studio_admin', workspace_id: WS_ID, agency: 'My Studio' }, error: null };
            }
            if (table === 'platform_admins') return { data: null, error: null };
            return { data: null, error: null };
          }
        };
        return chain;
      }
    });

    const mockFetch = async (url) => {
      if (String(url).includes('api.resend.com')) resendCalls += 1;
      return json({ id: 'email-1' }, 200);
    };

    // Evil origin falls back to https://music.wedhubhq.com
    const resOk = await mod.handleSendInvite(
      new Request('https://edge.test/send-invite', {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'new@studio.test', name: 'New Ed', role: 'studio_editor', origin: 'https://evil.example.com' })
      }),
      { createAdminClient: makeMockAdmin, fetchFn: mockFetch }
    );
    assert.equal(resOk.status, 200);
    const bodyOk = await resOk.json();
    assert.ok(bodyOk.inviteUrl.startsWith('https://music.wedhubhq.com/?invite=tok123'));
    assert.equal(rlArgs.p_key, 'invite:caller-1');
    assert.equal(rlArgs.p_limit, 20);
    assert.equal(rlArgs.p_window_seconds, 3600);
    assert.equal(resendCalls, 1);

    // Rate limit denied -> 429, no invite insert, no Resend call
    rlAllowed = false;
    inviteInserted = false;
    resendCalls = 0;
    const resRl = await mod.handleSendInvite(
      new Request('https://edge.test/send-invite', {
        method: 'POST',
        headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'new2@studio.test', name: 'New Ed 2', role: 'studio_editor', origin: 'https://review.wedhubhq.com' })
      }),
      { createAdminClient: makeMockAdmin, fetchFn: mockFetch }
    );
    assert.equal(resRl.status, 429);
    assert.equal(resRl.headers.get('Retry-After'), '1800');
    assert.equal(inviteInserted, false);
    assert.equal(resendCalls, 0);
  } finally {
    globalThis.Deno = prevDeno;
    fs.rmSync(tmpFile, { force: true });
  }
});

test('Pass 2: Master Couple Gallery PIN + approved-only deliverables + no leaks', async () => {
  const P1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11';
  const P2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa22';
  const P_OTHER_COUPLE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa33';
  const P_EXPIRED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa44';

  world.galleryProjects = [
    {
      id: P1,
      workspace_id: WS_ID,
      client_id: 'c1',
      couple_id: 'cp1',
      slug: 'ishan-wadke/arjun-ananya/2026/highlightfilm',
      title: 'Highlight Film',
      expires_at: new Date(Date.now() + 86400000 * 30).toISOString(),
      updated_at: '2026-12-20T10:00:00Z'
    },
    {
      id: P2,
      workspace_id: WS_ID,
      client_id: 'c1',
      couple_id: 'cp1',
      slug: 'ishan-wadke/arjun-ananya/2026/teaser',
      title: 'Teaser (Internal Only)',
      expires_at: new Date(Date.now() + 86400000 * 30).toISOString(),
      updated_at: '2026-12-21T10:00:00Z'
    },
    {
      // Prefix collision guard: arjun-ananya-sharma must NEVER leak into arjun-ananya
      id: P_OTHER_COUPLE,
      workspace_id: WS_ID,
      client_id: 'c1',
      couple_id: 'cp9',
      slug: 'ishan-wadke/arjun-ananya-sharma/2026/highlightfilm',
      title: 'Wrong Couple Film',
      expires_at: new Date(Date.now() + 86400000 * 30).toISOString(),
      updated_at: '2026-12-22T10:00:00Z'
    },
    {
      id: P_EXPIRED,
      workspace_id: WS_ID,
      client_id: 'c1',
      couple_id: 'cp1',
      slug: 'ishan-wadke/arjun-ananya/2025/reel',
      title: 'Expired Reel',
      expires_at: new Date(Date.now() - 86400000).toISOString(),
      updated_at: '2025-12-22T10:00:00Z'
    }
  ];
  world.galleryVersions = [
    { id: 'v1', project_id: P1, draft_number: 1, version_number: 2, approved_for_client_at: '2026-12-20T09:00:00Z' },
    { id: 'v2', project_id: P1, draft_number: 2, version_number: 1, approved_for_client_at: '2026-12-22T09:00:00Z' },
    { id: 'v3', project_id: P1, draft_number: 3, version_number: 1, approved_for_client_at: null },
    { id: 'v4', project_id: P2, draft_number: 1, version_number: 1, approved_for_client_at: null },
    { id: 'v5', project_id: P_OTHER_COUPLE, draft_number: 1, version_number: 1, approved_for_client_at: '2026-12-22T09:00:00Z' }
  ];

  // Header only leaks zero deliverables
  const hdrRes = await publicGet(req('GET', 'https://r.test/api/review/public?gallery=ishan-wadke/arjun-ananya'));
  assert.equal(hdrRes.status, 200);
  const hdrJson = await hdrRes.json();
  assert.equal(hdrJson.gallery.path, '/ishan-wadke/arjun-ananya');
  assert.equal(hdrJson.gallery.pinRequired, true);
  assert.equal('deliverables' in hdrJson, false);

  // Reject wildcard / invalid gallery slugs
  const badSlug = await publicGet(req('GET', 'https://r.test/api/review/public?gallery=ishan-%25/arjun'));
  assert.equal(badSlug.status, 400);

  // Wrong PIN -> 401
  world.galleryPinVerdict = { ok: false, error: 'Incorrect PIN.', attempts_left: 4 };
  const badPin = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'gallery', gallerySlug: 'ishan-wadke/arjun-ananya', pin: '0000' }
    })
  );
  assert.equal(badPin.status, 401);

  // Locked -> 429
  world.galleryPinVerdict = { ok: false, locked: true, scope: 'visitor', retry_after_seconds: 900, error: 'Locked' };
  const locked = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'gallery', gallerySlug: 'ishan-wadke/arjun-ananya', pin: '0000' }
    })
  );
  assert.equal(locked.status, 429);

  // Valid PIN returns ONLY P1 with latestApprovedDraftNumber = 2 (unapproved Draft 3, P2, wrong couple, and expired excluded)
  world.galleryPinVerdict = { ok: true, couple_id: 'cp1', pin_source: 'couple_portal' };
  const okRes = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'gallery', gallerySlug: '/ishan-wadke/arjun-ananya/', pin: '7788' }
    })
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.deliverables.length, 1);
  assert.deepEqual(Object.keys(okJson.deliverables[0]).sort(), [
    'latestApprovedDraftNumber',
    'path',
    'slug',
    'title',
    'updatedAt'
  ]);
  assert.equal(okJson.deliverables[0].title, 'Highlight Film');
  assert.equal(okJson.deliverables[0].path, '/ishan-wadke/arjun-ananya/2026/highlightfilm');
  assert.equal(okJson.deliverables[0].latestApprovedDraftNumber, 2);
});

test('Pass 2: client_view filters to approved drafts only, blocks unapproved mutations, and enforces neutral 403 on closed/downgraded feedback', async () => {
  const V_D1_APP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb11';
  const V_D1_OLD = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb12';
  const V_D2_APP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb21';
  const V_D3_INT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb31';

  world.versions = [
    { id: V_D3_INT, project_id: PROJ_ID, draft_number: 3, version_number: 1, version_label: 'Draft-03v1', approved_for_client_at: null },
    { id: V_D2_APP, project_id: PROJ_ID, draft_number: 2, version_number: 1, version_label: 'Draft-02v1', approved_for_client_at: '2026-12-22T00:00:00Z' },
    { id: V_D1_APP, project_id: PROJ_ID, draft_number: 1, version_number: 2, version_label: 'Draft-01v2', approved_for_client_at: '2026-12-21T00:00:00Z' },
    { id: V_D1_OLD, project_id: PROJ_ID, draft_number: 1, version_number: 1, version_label: 'Draft-01v1', approved_for_client_at: '2026-12-20T00:00:00Z' }
  ];
  world.comments = [
    { id: 'c-pub-d2', version_id: V_D2_APP, project_id: PROJ_ID, visibility: 'public', body: 'Couple loves opening' },
    { id: 'c-team-d2', version_id: V_D2_APP, project_id: PROJ_ID, visibility: 'team_only', body: 'Fix LUT internally' },
    { id: 'c-pub-d3', version_id: V_D3_INT, project_id: PROJ_ID, visibility: 'public', body: 'Should stay hidden' }
  ];
  world.shareRole = 'client_view';
  world.pinVerdict = { ok: true, project_id: PROJ_ID, pin_mode: 'custom', share_role: 'client_view' };

  const unlock = await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }));
  assert.equal(unlock.status, 200);
  const body = await unlock.json();
  // Never exposes billing / planTier
  assert.equal('planTier' in body.project, false);
  assert.equal(body.project.commentsEnabled, true);
  // Only latest approved snapshot per draft_number (Draft 02, then Draft 01) — Draft 03 internal excluded
  assert.deepEqual(body.versions.map((v) => v.id), [V_D2_APP, V_D1_APP]);
  // Only public comments on approved cuts
  assert.deepEqual(body.comments.map((c) => c.id), ['c-pub-d2']);

  // Cannot comment on or approve unapproved internal cut Draft 03
  const intComment = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: V_D3_INT, authorName: 'Asha', body: 'Sneak' }
    })
  );
  assert.equal(intComment.status, 404);
  const intApprove = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'approve', slug: 'asha-dev', pin: '4821', versionId: V_D3_INT, status: 'approved', approverName: 'Asha' }
    })
  );
  assert.equal(intApprove.status, 404);

  // endTimeSeconds validation: valid range passes, invalid range returns 400
  const okRange = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: V_D2_APP, authorName: 'Asha', timecodeSeconds: 10, endTimeSeconds: 18, body: 'Trim here' }
    })
  );
  assert.equal(okRange.status, 201);
  assert.equal((await okRange.json()).comment.end_time_seconds, 18);

  const badRange = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: V_D2_APP, authorName: 'Asha', timecodeSeconds: 20, endTimeSeconds: 10, body: 'Bad range' }
    })
  );
  assert.equal(badRange.status, 400);

  // Neutral HTTP 403 guards for comments_enabled=false, feedback_closed_at set, and downgraded workspace
  const neutralCheck = async (label) => {
    const cRes = await publicPost(
      req('POST', 'https://r.test/api/review/public', {
        body: { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: V_D2_APP, authorName: 'Asha', body: 'Note' }
      })
    );
    assert.equal(cRes.status, 403, `${label}: comment must be 403`);
    const cJson = await cRes.json();
    assert.equal(cJson.feedbackClosed, true);
    assert.equal(/upgrade|billing|plan|downgrad|expired/i.test(cJson.error), false, `${label}: must not leak billing terms`);

    const aRes = await publicPost(
      req('POST', 'https://r.test/api/review/public', {
        body: { action: 'approve', slug: 'asha-dev', pin: '4821', versionId: V_D2_APP, status: 'approved', approverName: 'Asha' }
      })
    );
    assert.equal(aRes.status, 403, `${label}: approve must be 403`);
  };

  // Legacy comments_enabled=false and feedback_closed_at no longer lock deliverables;
  // downgraded workspace still returns neutral HTTP 403.
  world.commentsEnabled = false;
  world.feedbackClosedAt = '2026-12-20T00:00:00Z';
  const legacyOpenRes = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: V_D2_APP, authorName: 'Asha', body: 'Still allowed' }
    })
  );
  assert.equal(legacyOpenRes.status, 201, 'legacy comments_enabled/feedback_closed_at must not block comments');

  world.commentsEnabled = true;
  world.feedbackClosedAt = null;
  world.workspace = { plan: 'individual_free', plan_status: 'expired', last_plan_name: 'Studio Pro' };
  await neutralCheck('workspace downgraded');
  const hdrClosed = await publicGet(req('GET', 'https://r.test/api/review/public?slug=asha-dev'));
  assert.equal((await hdrClosed.json()).project.commentsEnabled, false);

  // Active grace period remains open for couple feedback
  world.workspace = {
    plan: 'studio_paid',
    plan_status: 'grace_period',
    plan_expires_at: new Date(Date.now() - 86400000).toISOString(),
    grace_period_ends_at: new Date(Date.now() + 86400000 * 3).toISOString()
  };
  const graceOk = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: V_D2_APP, authorName: 'Asha', body: 'Still open' }
    })
  );
  assert.equal(graceOk.status, 201);

  // Voice note attach via /api/review/public (allows empty body -> defaults to transcript or 'Voice note')
  const validPath = `${WS_ID}/${PROJ_ID}/${V_D2_APP}/note-1.webm`;
  const vOk = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: {
        action: 'comment',
        slug: 'asha-dev',
        pin: '4821',
        versionId: V_D2_APP,
        authorName: 'Asha',
        timecodeSeconds: 18,
        voiceNoteUrl: validPath,
        voiceNoteDurationSec: 4.5,
        voiceNoteTranscript: '',
        body: ''
      }
    })
  );
  assert.equal(vOk.status, 201);
  const vJson = await vOk.json();
  assert.equal(vJson.comment.body, 'Voice note');
  assert.equal(vJson.comment.voice_note_url, validPath);
  assert.equal(vJson.comment.voice_note_duration_sec, 4.5);

  // Reject cross-project voiceNoteUrl (REV-01)
  const vBad = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: {
        action: 'comment',
        slug: 'asha-dev',
        pin: '4821',
        versionId: V_D2_APP,
        authorName: 'Asha',
        voiceNoteUrl: `${WS_ID}/other-proj/${V_D2_APP}/steal.webm`,
        body: 'Steal'
      }
    })
  );
  assert.equal(vBad.status, 400);
});

test('Pass 2 Step 2: Draft-XXvY helpers, timecode ranges, and parseReviewPathname', () => {
  assert.equal(formatDraftVersionLabel({ draft_number: 1, version_number: 1 }), 'Draft-01v1');
  assert.equal(formatDraftVersionLabel({ draft_number: 2, version_number: 3 }), 'Draft-02v3');
  assert.equal(formatDraftVersionLabel({}), 'Draft-01v1');
  assert.equal(formatClientDraftLabel({ draft_number: 1 }), 'Draft 01');
  assert.equal(formatClientDraftLabel(3), 'Draft 03');

  // Empty -> Draft-01v1
  assert.deepEqual(computeNextDraftVersion([]), { draftNumber: 1, versionNumber: 1, label: 'Draft-01v1' });

  // Unapproved latest increments version_number inside active draft
  assert.deepEqual(
    computeNextDraftVersion([{ draft_number: 1, version_number: 2, approved_for_client_at: null }]),
    { draftNumber: 1, versionNumber: 3, label: 'Draft-01v3' }
  );

  // Approved latest auto-bumps to Draft-(XX+1)v1
  const versions = [
    { id: 'a', draft_number: 1, version_number: 2, approved_for_client_at: '2026-12-20T00:00:00Z' },
    { id: 'b', draft_number: 1, version_number: 1, approved_for_client_at: null }
  ];
  assert.deepEqual(computeNextDraftVersion(versions), {
    draftNumber: 2,
    versionNumber: 1,
    label: 'Draft-02v1'
  });

  // Draft-02v1 MUST sort newer than Draft-01v2
  const sorted = sortVersionsByDraftDesc([
    { id: 'd1v2', draft_number: 1, version_number: 2 },
    { id: 'd2v1', draft_number: 2, version_number: 1 },
    { id: 'd1v1', draft_number: 1, version_number: 1 }
  ]);
  assert.deepEqual(sorted.map((v) => v.id), ['d2v1', 'd1v2', 'd1v1']);

  // Timecode range formatting
  assert.equal(formatTimecodeRange(72, null), '01:12');
  assert.equal(formatTimecodeRange(72, 72), '01:12');
  assert.equal(formatTimecodeRange(72, 60), '01:12');
  assert.equal(formatTimecodeRange(72, 88), '01:12 - 01:28');

  // Gallery prefix extraction
  assert.equal(extractGalleryPrefix('ishan-wadke/arjun-ananya/2026/highlightfilm'), 'ishan-wadke/arjun-ananya');
  assert.equal(extractGalleryPrefix('/r/demo'), '');
  assert.equal(extractGalleryPrefix('projects/foo'), '');
  assert.equal(extractGalleryPrefix('solo-slug'), '');

  // Path routing
  assert.deepEqual(parseReviewPathname('/projects', ''), { route: 'projects' });
  assert.deepEqual(parseReviewPathname('/portals', ''), { route: 'projects' });
  assert.deepEqual(parseReviewPathname('/studio', ''), { route: 'studio' });
  assert.deepEqual(parseReviewPathname('/admin', ''), { route: 'admin' });
  assert.deepEqual(parseReviewPathname('/project/abc-123', ''), { route: 'project', projectId: 'abc-123' });
  assert.deepEqual(parseReviewPathname('/r/ishan-wadke/arjun-ananya/2026/film', ''), {
    route: 'public',
    publicSlug: 'ishan-wadke/arjun-ananya/2026/film',
    gallerySlug: 'ishan-wadke/arjun-ananya'
  });
  assert.deepEqual(parseReviewPathname('/ishan-wadke/arjun-ananya', ''), {
    route: 'gallery',
    gallerySlug: 'ishan-wadke/arjun-ananya'
  });
  assert.deepEqual(parseReviewPathname('/ishan-wadke/arjun-ananya/2026/highlightfilm', ''), {
    route: 'public',
    publicSlug: 'ishan-wadke/arjun-ananya/2026/highlightfilm',
    gallerySlug: 'ishan-wadke/arjun-ananya'
  });
  // Reserved 2-segment path must NOT become a gallery route
  assert.deepEqual(parseReviewPathname('/projects/something', ''), { route: 'projects' });
  assert.deepEqual(parseReviewPathname('/', '?review=ishan-wadke/arjun-ananya/2026/teaser'), {
    route: 'public',
    publicSlug: 'ishan-wadke/arjun-ananya/2026/teaser',
    gallerySlug: 'ishan-wadke/arjun-ananya'
  });
});

test('052 guest_token: unlock sets canEdit & strips token; edit_comment and delete_comment enforce ownership', async () => {
  const CM_OWN = '11111111-1111-4111-8111-aaaaaaaaaaa1';
  const CM_OTHER = '11111111-1111-4111-8111-aaaaaaaaaaa2';
  const CM_TEAM = '11111111-1111-4111-8111-aaaaaaaaaaa3';
  const MY_TOK = 'tok_couple_browser_1';
  const OTHER_TOK = 'tok_couple_browser_2';

  world.comments = [
    { id: CM_OWN, version_id: VER_ID, project_id: PROJ_ID, author_user_id: null, author_type: 'guest', author_role: 'couple', guest_token: MY_TOK, visibility: 'public', body: 'My note' },
    { id: CM_OTHER, version_id: VER_ID, project_id: PROJ_ID, author_user_id: null, author_type: 'guest', author_role: 'couple', guest_token: OTHER_TOK, visibility: 'public', body: 'Other note' },
    { id: CM_TEAM, version_id: VER_ID, project_id: PROJ_ID, author_user_id: 'u1', author_type: 'team', author_role: 'studio_admin', guest_token: MY_TOK, visibility: 'public', body: 'Team note' }
  ];

  // unlock returns canEdit flags and NEVER leaks guest_token
  const unlockRes = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'unlock', slug: 'asha-dev', pin: '4821', guestToken: MY_TOK }
    })
  );
  assert.equal(unlockRes.status, 200);
  const unlockJson = await unlockRes.json();
  for (const c of unlockJson.comments) {
    assert.equal('guest_token' in c, false, 'guest_token must never leak to client');
  }
  const byId = new Map(unlockJson.comments.map((c) => [c.id, c]));
  assert.equal(byId.get(CM_OWN).canEdit, true);
  assert.equal(byId.get(CM_OTHER).canEdit, false);
  assert.equal(byId.get(CM_TEAM).canEdit, false);

  // comment stores guest_token and returns sanitized comment with canEdit: true
  const createRes = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: VER_ID, authorName: 'Tanay', guestToken: MY_TOK, body: 'New note' }
    })
  );
  assert.equal(createRes.status, 201);
  const createJson = await createRes.json();
  assert.equal('guest_token' in createJson.comment, false);
  assert.equal(createJson.comment.canEdit, true);

  // edit_comment: missing / wrong token / team comment -> 403
  assert.equal(
    (await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'edit_comment', slug: 'asha-dev', pin: '4821', commentId: CM_OWN, body: 'Hack' } }))).status,
    403
  );
  assert.equal(
    (await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'edit_comment', slug: 'asha-dev', pin: '4821', commentId: CM_OTHER, guestToken: MY_TOK, body: 'Hack' } }))).status,
    403
  );
  assert.equal(
    (await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'edit_comment', slug: 'asha-dev', pin: '4821', commentId: CM_TEAM, guestToken: MY_TOK, body: 'Hack' } }))).status,
    403
  );

  // edit_comment with matching token -> 200
  const editOk = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'edit_comment', slug: 'asha-dev', pin: '4821', commentId: CM_OWN, guestToken: MY_TOK, body: 'Updated my note' }
    })
  );
  assert.equal(editOk.status, 200);
  const editJson = await editOk.json();
  assert.equal(editJson.comment.body, 'Updated my note');
  assert.equal(editJson.comment.canEdit, true);
  assert.equal('guest_token' in editJson.comment, false);

  // delete_comment with wrong token -> 403; matching token -> 200
  assert.equal(
    (await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'delete_comment', slug: 'asha-dev', pin: '4821', commentId: CM_OTHER, guestToken: MY_TOK } }))).status,
    403
  );
  const delOk = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'delete_comment', slug: 'asha-dev', pin: '4821', commentId: CM_OWN, guestToken: MY_TOK }
    })
  );
  assert.equal(delOk.status, 200);
  assert.equal((await delOk.json()).deletedId, CM_OWN);
  assert.equal(world.comments.some((c) => c.id === CM_OWN), false);
});

test('053 PIN lock & transcript_en: 4-digit PIN gate attributes + transcript_en persisted & returned', async () => {
  const componentsSrc = fs.readFileSync(path.resolve('src/review/components.js'), 'utf8');
  assert.ok(componentsSrc.includes('maxlength="4"'));
  assert.ok(componentsSrc.includes('inputmode="numeric"'));
  assert.ok(componentsSrc.includes('pattern="[0-9]{4}"'));
  assert.ok(componentsSrc.includes('autocomplete="one-time-code"'));
  assert.ok(componentsSrc.includes('export function bindFourDigitPinInput'));

  const res = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: {
        action: 'comment',
        slug: 'asha-dev',
        pin: '4821',
        versionId: VER_ID,
        authorName: 'Tanay',
        voiceNoteUrl: `${WS_ID}/${PROJ_ID}/${VER_ID}/vn.webm`,
        voiceNoteDurationSec: 5,
        voiceNoteTranscript: 'छोटा करो',
        transcriptEn: 'Make it shorter',
        body: 'छोटा करो'
      }
    })
  );
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.comment.transcript_en, 'Make it shorter');
});

test('054 Site Settings API: customers, feedback, coupons CRUD, logo_light/logo_dark uploads, General feature_flags', async () => {
  const FB_ID = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
  const CPN_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
  world.adminFeedback = [
    {
      id: FB_ID,
      user_name: 'Aarav',
      user_email: 'aarav@films.test',
      plan_label: 'Studio Pro',
      page_route: '/projects',
      message: 'Love the marker sync!',
      created_at: '2026-12-30T10:00:00Z'
    }
  ];
  world.adminCoupons = [];
  world.adminCouponRedemptions = [
    {
      id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd9',
      coupon_id: CPN_ID,
      user_name: 'Aarav',
      user_email: 'aarav@films.test',
      redeemed_at: '2026-12-31T01:00:00Z',
      expires_at: '2027-01-30T01:00:00Z'
    }
  ];

  const CUST_ID = '77777777-7777-4777-8777-000000000001';
  world.reviewCustomers = [
    {
      id: CUST_ID,
      user_id: 'u-cust-1',
      email: 'aarav@films.test',
      display_name: 'Aarav Films',
      workspace_name: 'Aarav Studio',
      status: 'active',
      plan_key: 'studio_pro',
      billing_cycle: 'Monthly',
      first_registered_site: 'music',
      first_review_login_at: '2026-12-20T10:00:00Z',
      last_review_login_at: '2026-12-30T10:00:00Z',
      total_paid_inr: 1999
    }
  ];
  world.reviewCustomerEvents = [];

  // list_customers
  const custRes = await adminPost(
    req('POST', 'https://r.test/api/review/admin', { token: 'admin-ok', body: { action: 'list_customers' } })
  );
  assert.equal(custRes.status, 200);
  const custJson = await custRes.json();
  assert.equal(custJson.customers.length, 1);
  assert.equal(custJson.customers[0].workspaceName, 'Aarav Studio');
  assert.equal(custJson.customers[0].deliverableCount, 1);
  assert.equal(custJson.customers[0].versionCount, 1);
  assert.equal(custJson.customers[0].storageLabel, 'R2 Ready');
  assert.equal(custJson.customers[0].firstRegisteredSite, 'music');
  assert.equal(custJson.customers[0].feedbackSubmitted, true);

  // Non-admin blocked from feedback/coupons
  assert.equal(
    (await adminPost(req('POST', 'https://r.test/api/review/admin', { token: 'editor-tok', body: { action: 'list_feedback' } }))).status,
    403
  );
  assert.equal(
    (await adminPost(req('POST', 'https://r.test/api/review/admin', { token: 'editor-tok', body: { action: 'list_coupons' } }))).status,
    403
  );

  // list_feedback & delete_feedback
  const fbRes = await adminPost(
    req('POST', 'https://r.test/api/review/admin', { token: 'admin-ok', body: { action: 'list_feedback' } })
  );
  assert.equal(fbRes.status, 200);
  assert.equal((await fbRes.json()).feedback.length, 1);

  assert.equal(
    (await adminPost(req('POST', 'https://r.test/api/review/admin', { token: 'admin-ok', body: { action: 'delete_feedback', id: 'not-a-uuid' } }))).status,
    400
  );
  const delFb = await adminPost(
    req('POST', 'https://r.test/api/review/admin', { token: 'admin-ok', body: { action: 'delete_feedback', id: FB_ID } })
  );
  assert.equal(delFb.status, 200);
  assert.equal(world.adminFeedback.length, 0);

  // create_coupon validation + 201 + 409 duplicate
  assert.equal(
    (await adminPost(req('POST', 'https://r.test/api/review/admin', { token: 'admin-ok', body: { action: 'create_coupon', code: 'x', plan_key: 'studio_pro' } }))).status,
    400
  );
  assert.equal(
    (await adminPost(req('POST', 'https://r.test/api/review/admin', { token: 'admin-ok', body: { action: 'create_coupon', code: 'VALID1', plan_key: 'bad_plan' } }))).status,
    400
  );

  const mkCpn = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'create_coupon', code: 'launch50', plan_key: 'studio_pro', max_redemptions: 5, duration_days: 30, note: 'Cohort A' }
    })
  );
  assert.equal(mkCpn.status, 201);
  assert.equal((await mkCpn.json()).coupon.code, 'LAUNCH50');

  const dupCpn = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: { action: 'create_coupon', code: 'LAUNCH50', plan_key: 'studio_pro', max_redemptions: 5, duration_days: 30 }
    })
  );
  assert.equal(dupCpn.status, 409);

  // list_coupons attaches redemptions
  const listCpn = await adminPost(
    req('POST', 'https://r.test/api/review/admin', { token: 'admin-ok', body: { action: 'list_coupons' } })
  );
  assert.equal(listCpn.status, 200);
  const cpnData = await listCpn.json();
  assert.equal(cpnData.coupons.length, 1);
  assert.equal(cpnData.coupons[0].redemptions.length, 1);

  // revoke_coupon & delete_coupon
  const revCpn = await adminPost(
    req('POST', 'https://r.test/api/review/admin', { token: 'admin-ok', body: { action: 'revoke_coupon', id: CPN_ID } })
  );
  assert.equal(revCpn.status, 200);
  assert.equal((await revCpn.json()).coupon.status, 'revoked');

  const delCpn = await adminPost(
    req('POST', 'https://r.test/api/review/admin', { token: 'admin-ok', body: { action: 'delete_coupon', id: CPN_ID } })
  );
  assert.equal(delCpn.status, 200);
  assert.equal(world.adminCoupons.length, 0);

  // logo_light and logo_dark uploads accepted
  const tinyPng = Buffer.from('iVBORw0KGgo=', 'base64').toString('base64');
  for (const kind of ['logo_light', 'logo_dark']) {
    const up = await adminPost(
      req('POST', 'https://r.test/api/review/admin', {
        token: 'admin-ok',
        body: { action: 'upload_media', kind, contentType: 'image/png', dataBase64: tinyPng }
      })
    );
    assert.equal(up.status, 200);
    assert.ok((await up.json()).url.includes(`review-assets/${kind}-`));
  }

  // General feature_flags persist without wiping freeMaxProjects or deliverableTypes
  const genSave = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: {
        action: 'save_settings',
        dryRun: true,
        patch: {
          deliverable_types: ['Highlight Film', 'Teaser'],
          feature_flags: {
            logoLightUrl: 'https://cdn.example.com/light.png',
            logoDarkUrl: 'https://cdn.example.com/dark.png',
            landingFeatureChips: ['Links', 'Timecodes'],
            footerLeft: 'ESTD. 2026',
            footerRightTop: 'BUILT BY',
            footerRightBottom: 'FILMMAKERS',
            defaultDraftExpiryDays: 45
          }
        }
      }
    })
  );
  assert.equal(genSave.status, 200);
  const savedFlags = (await genSave.json()).patch.feature_flags;
  assert.equal(savedFlags.freeMaxProjects, 3);
  assert.deepEqual(savedFlags.deliverableTypes, ['Highlight Film', 'Teaser', 'Custom']);
  assert.equal(savedFlags.logoLightUrl, 'https://cdn.example.com/light.png');
  assert.equal(savedFlags.logoDarkUrl, 'https://cdn.example.com/dark.png');
  assert.deepEqual(savedFlags.landingFeatureChips, ['Links', 'Timecodes']);
  assert.equal(savedFlags.defaultDraftExpiryDays, 45);
});

test('preserveScroll: Node-safe fallback, mocked DOM scroll restoration, and adminView in-place types', () => {
  // Node-safe when window/document are absent
  assert.equal(preserveScroll(() => 42), 42);

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;

  const nodes = {
    '#rev-page-slot': { scrollTop: 320, scrollLeft: 12 },
    '#rev-notes-list': { scrollTop: 185, scrollLeft: 0 }
  };
  let scrollToCalls = [];
  const rafQueue = [];

  globalThis.window = {
    scrollX: 4,
    scrollY: 540,
    scrollTo: (x, y) => scrollToCalls.push([x, y])
  };
  globalThis.document = {
    querySelector: (sel) => nodes[sel] || null
  };
  globalThis.requestAnimationFrame = (cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };

  try {
    const out = preserveScroll(() => {
      nodes['#rev-page-slot'].scrollTop = 0;
      nodes['#rev-notes-list'].scrollTop = 0;
      globalThis.window.scrollY = 0;
      return 'ok';
    });
    assert.equal(out, 'ok');
    assert.equal(nodes['#rev-page-slot'].scrollTop, 320);
    assert.equal(nodes['#rev-page-slot'].scrollLeft, 12);
    assert.equal(nodes['#rev-notes-list'].scrollTop, 185);
    assert.deepEqual(scrollToCalls[0], [4, 540]);

    // Simulate layout reset before rAF
    nodes['#rev-page-slot'].scrollTop = 0;
    rafQueue.forEach((cb) => cb());
    assert.equal(nodes['#rev-page-slot'].scrollTop, 320);
    assert.equal(scrollToCalls.length, 2);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.requestAnimationFrame = prevRaf;
  }

  const adminSrc = fs.readFileSync(path.resolve('src/review/adminView.js'), 'utf8');
  assert.ok(adminSrc.includes('function updateDeliverableTypesInPlace'));
  assert.ok(adminSrc.includes('id="ss-types-list"'));
  assert.ok(adminSrc.includes('renderDeliverableTypesRowsHtml'));
  assert.ok(adminSrc.includes('preventScroll: true'));
});

test('portals delete deliverable contract & search icon overlap CSS fix', () => {
  const dashSrc = fs.readFileSync(path.resolve('src/review/dashboardView.js'), 'utf8');
  assert.ok(dashSrc.includes('data-delete-project'));
  assert.ok(dashSrc.includes('Delete Deliverable'));
  assert.ok(dashSrc.includes('This will permanently delete this deliverable'));
  assert.equal(dashSrc.includes('window.confirm'), false);
  assert.equal(/\bconfirm\(/.test(dashSrc), false);

  const apiSrc = fs.readFileSync(path.resolve('src/review/api.js'), 'utf8');
  assert.ok(apiSrc.includes('export async function deleteReviewProject'));

  const cssSrc = fs.readFileSync(path.resolve('styles/review.css'), 'utf8');
  assert.ok(cssSrc.includes(':not(.search-pill-input)'));
  assert.ok(cssSrc.includes('padding-left: 38px;'));
  assert.ok(cssSrc.includes('.review-btn--danger-solid'));
});

test('055 session-touch & customer events: origin detection, immutable origin, and add_customer_event updates', async () => {
  // 401 without Bearer token
  assert.equal((await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch'))).status, 401);

  world.reviewCustomers = [];
  world.reviewCustomerEvents = [];
  world.musicPlaylists = [];
  world.musicUsage = [];
  world.musicPortals = [];

  // Fresh account created within 2 min and zero prior Music data -> 'review'
  world.users['fresh-rev'] = {
    id: 'u-fresh',
    email: 'fresh@review.test',
    created_at: new Date(Date.now() - 30_000).toISOString(),
    user_metadata: { name: 'Fresh User' }
  };
  const r1 = await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'fresh-rev' }));
  assert.equal(r1.status, 201);
  const j1 = await r1.json();
  assert.equal(j1.created, true);
  assert.equal(j1.customer.first_registered_site, 'review');

  // Repeat login NEVER overwrites first_registered_site even if Music data shows up later
  world.musicPlaylists = [{ id: 'pl-1' }];
  const r1Repeat = await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'fresh-rev' }));
  assert.equal(r1Repeat.status, 200);
  const j1Repeat = await r1Repeat.json();
  assert.equal(j1Repeat.created, false);
  assert.equal(j1Repeat.customer.first_registered_site, 'review');

  // Older account -> 'music'
  world.musicPlaylists = [];
  world.users['old-music'] = {
    id: 'u-old',
    email: 'old@music.test',
    created_at: new Date(Date.now() - 86400_000 * 30).toISOString(),
    user_metadata: { name: 'Music User' }
  };
  const r2 = await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'old-music' }));
  assert.equal(r2.status, 201);
  assert.equal((await r2.json()).customer.first_registered_site, 'music');

  // add_customer_event updates total_paid_inr, plan_key, last_plan_label, beta dates, and status
  const custId = j1.customer.id;
  const evRes = await adminPost(
    req('POST', 'https://r.test/api/review/admin', {
      token: 'admin-ok',
      body: {
        action: 'add_customer_event',
        customerId: custId,
        eventType: 'payment',
        title: 'Studio Pro Monthly',
        amountInr: 1499,
        planKey: 'studio_pro',
        billingCycle: 'Monthly',
        betaStartAt: '2026-12-01',
        betaEndAt: '2026-12-31',
        couponCode: 'beta30',
        note: 'UPI ref 123'
      }
    })
  );
  assert.equal(evRes.status, 201);
  const evJson = await evRes.json();
  assert.equal(evJson.customer.total_paid_inr, 1499);
  assert.equal(evJson.customer.plan_key, 'studio_pro');
  assert.equal(evJson.customer.last_plan_label, 'Freelancer (Basic)');
  assert.equal(evJson.customer.billing_cycle, 'Monthly');
  assert.equal(evJson.customer.coupon_code, 'BETA30');

  // Non-admin cannot add customer event
  assert.equal(
    (
      await adminPost(
        req('POST', 'https://r.test/api/review/admin', {
          token: 'editor-tok',
          body: { action: 'add_customer_event', customerId: custId, eventType: 'note', title: 'Nope' }
        })
      )
    ).status,
    403
  );
});

test('api/review/account: 401 guard, GET billing history, update_profile (strips agency for editor), redeem_coupon', async () => {
  assert.equal((await accountGet(req('GET', 'https://r.test/api/review/account'))).status, 401);
  assert.equal((await accountPost(req('POST', 'https://r.test/api/review/account', { body: { action: 'update_profile', name: 'X' } }))).status, 401);

  const CUST_ID = '77777777-7777-4777-8777-000000000099';
  world.reviewCustomers = [
    {
      id: CUST_ID,
      user_id: 'u3',
      email: 'editor@test.local',
      display_name: 'Editor',
      workspace_name: 'Orig Studio',
      status: 'active',
      plan_key: 'freelancer_basic',
      billing_cycle: 'Free',
      first_registered_site: 'review',
      total_paid_inr: 0
    }
  ];
  world.reviewCustomerEvents = [
    { id: 'ev-1', customer_id: CUST_ID, event_type: 'note', title: 'Joined', amount_inr: 0, created_at: '2026-12-30T00:00:00Z' }
  ];
  world.accountProfile = { id: 'u3', role: 'studio_editor', workspace_id: WS_ID, agency: 'Orig Studio', name: 'Editor', phone: '' };
  world.lastWorkspacePatch = null;

  // GET returns customer + events
  const getRes = await accountGet(req('GET', 'https://r.test/api/review/session-touch', { token: 'editor-tok' }));
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.customer.id, CUST_ID);
  assert.equal(getJson.events.length, 1);

  // update_profile rejects invalid avatar id
  assert.equal(
    (
      await accountPost(
        req('POST', 'https://r.test/api/review/account', {
          token: 'editor-tok',
          body: { action: 'update_profile', name: 'New Name', avatar: { type: 'character', value: 'bad-id' } }
        })
      )
    ).status,
    400
  );

  // update_profile for studio_editor ignores agency & does not patch workspace
  const upRes = await accountPost(
    req('POST', 'https://r.test/api/review/account', {
      token: 'editor-tok',
      body: {
        action: 'update_profile',
        name: 'Paritosh',
        phone: '+91 9999999999',
        agency: 'Hacked Studio',
        avatar: { type: 'character', value: 'char-editor' }
      }
    })
  );
  assert.equal(upRes.status, 200);
  const upJson = await upRes.json();
  assert.equal(upJson.profile.name, 'Paritosh');
  assert.equal(upJson.profile.agency, 'Orig Studio');
  assert.deepEqual(upJson.profile.avatar, { type: 'character', value: 'char-editor' });
  assert.equal(world.lastWorkspacePatch, null);
  assert.equal(world.reviewCustomers[0].display_name, 'Paritosh');

  // redeem_coupon against independent review_coupons
  world.adminCoupons = [
    { id: 'cpn-rev-1', code: 'PRO30', plan_key: 'studio_pro', max_redemptions: 2, redeemed_count: 0, duration_days: 30, status: 'active' }
  ];
  world.adminCouponRedemptions = [];

  assert.equal(
    (await accountPost(req('POST', 'https://r.test/api/review/account', { token: 'editor-tok', body: { action: 'redeem_coupon', code: 'NOPE' } }))).status,
    404
  );

  const redOk = await accountPost(
    req('POST', 'https://r.test/api/review/account', {
      token: 'editor-tok',
      body: { action: 'redeem_coupon', code: 'pro30' }
    })
  );
  assert.equal(redOk.status, 200);
  const redJson = await redOk.json();
  assert.equal(redJson.customer.plan_key, 'studio_pro');
  assert.equal(redJson.customer.last_plan_label, 'Solo (Basic)');
  assert.equal(redJson.customer.coupon_code, 'PRO30');
  assert.equal(redJson.event.event_type, 'coupon_redeemed');
  assert.equal(world.adminCoupons[0].redeemed_count, 1);

  // Duplicate redemption by same user -> 409
  assert.equal(
    (await accountPost(req('POST', 'https://r.test/api/review/account', { token: 'editor-tok', body: { action: 'redeem_coupon', code: 'PRO30' } }))).status,
    409
  );
});

test('056 Studio RBAC, custom roles, lockout guard, activity log, and Couple Portal regression', async () => {
  const UID_OWNER = '10000000-0000-4000-8000-000000000001';
  const UID_PM = '10000000-0000-4000-8000-000000000002';
  const UID_ED = '10000000-0000-4000-8000-000000000003';
  world.wsOwnerId = UID_OWNER;
  world.users['admin-ok'] = { id: UID_OWNER, email: 'wedhubhq@gmail.com' };
  world.users['pm-tok'] = { id: UID_PM, email: 'pm@test.local' };
  world.users['editor-tok'] = { id: UID_ED, email: 'editor@test.local' };
  world.roles[UID_OWNER] = 'wedhub_admin';
  world.roles[UID_PM] = 'studio_editor';
  world.roles[UID_ED] = 'studio_editor';
  world.teamProfiles = [
    { id: UID_OWNER, name: 'Owner User', email: 'wedhubhq@gmail.com', role: 'wedhub_admin', workspace_id: WS_ID, created_at: '2026-12-01T00:00:00Z' },
    { id: UID_PM, name: 'Priya PM', email: 'pm@test.local', role: 'studio_editor', workspace_id: WS_ID, created_at: '2026-12-02T00:00:00Z' },
    { id: UID_ED, name: 'Ravi Editor', email: 'editor@test.local', role: 'studio_editor', workspace_id: WS_ID, created_at: '2026-12-03T00:00:00Z' }
  ];
  world.reviewRoles = [];
  world.reviewMemberRoles = [];
  world.activityLog = [];
  world.invites = [];

  // Unauthenticated request returns 401
  assert.equal(
    (await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { body: { action: 'list_team_and_roles' } }))).status,
    401
  );

  // Owner lists team & auto-seeds 4 presets
  const listRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', { token: 'admin-ok', body: { action: 'list_team_and_roles' } })
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.roles.length, 4);
  assert.equal(listJson.members.length, 3);
  const pmRole = listJson.roles.find((r) => r.slug === 'project_manager');
  const edRole = listJson.roles.find((r) => r.slug === 'editor');
  const ownerRole = listJson.roles.find((r) => r.is_system_owner);
  assert.ok(pmRole && edRole && ownerRole);

  // Assign Priya to Project Manager, Ravi to Editor
  const assignPm = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'admin-ok',
      body: { action: 'assign_member_role', userId: UID_PM, roleId: pmRole.id }
    })
  );
  assert.equal(assignPm.status, 200);
  const assignEd = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'admin-ok',
      body: { action: 'assign_member_role', userId: UID_ED, roleId: edRole.id }
    })
  );
  assert.equal(assignEd.status, 200);

  // Editor (no can_approve_for_couple / can_delete_content) gets 403 on promote & delete
  assert.equal(
    (
      await sessionTouchPost(
        req('POST', 'https://r.test/api/review/session-touch', {
          token: 'editor-tok',
          body: { action: 'promote_to_couple_draft', projectId: PROJ_ID, versionId: VER_ID }
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await sessionTouchPost(
        req('POST', 'https://r.test/api/review/session-touch', {
          token: 'editor-tok',
          body: { action: 'delete_deliverable', projectId: PROJ_ID }
        })
      )
    ).status,
    403
  );

  // Project Manager promotes cut to Couple Draft -> 200 + immutable activity event
  const promoteRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'pm-tok',
      body: { action: 'promote_to_couple_draft', projectId: PROJ_ID, versionId: VER_ID, openTeamNotesCount: 2 }
    })
  );
  assert.equal(promoteRes.status, 200);
  const promoteJson = await promoteRes.json();
  assert.equal(promoteJson.version.approved_for_couple_by_name, 'Priya PM');
  assert.equal(promoteJson.version.approved_for_couple_by_role, 'Project Manager');
  assert.equal(promoteJson.event.event_type, 'promoted_to_couple_draft');
  assert.equal(world.activityLog[0].event_type, 'promoted_to_couple_draft');

  // Lockout guard: owner cannot be demoted away from Studio Owner
  assert.equal(
    (
      await sessionTouchPost(
        req('POST', 'https://r.test/api/review/session-touch', {
          token: 'admin-ok',
          body: { action: 'assign_member_role', userId: UID_OWNER, roleId: edRole.id }
        })
      )
    ).status,
    400
  );

  // Lockout guard: cannot edit a custom role to disable can_manage_team_roles if it leaves 0 managers
  const mkCustom = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'admin-ok',
      body: {
        action: 'save_role',
        name: 'Colorist Lead',
        permissions: {
          can_upload_cuts: true,
          can_internal_notes: true,
          can_approve_for_couple: false,
          can_manage_links_pins: false,
          can_manage_clients_deliverables: false,
          can_delete_content: false,
          can_manage_team_roles: true
        }
      }
    })
  );
  assert.equal(mkCustom.status, 201);
  const customRole = (await mkCustom.json()).roles.find((r) => r.name === 'Colorist Lead');
  assert.ok(customRole);

  // Assign Ravi to Colorist Lead; trying to delete assigned role returns 400
  await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'admin-ok',
      body: { action: 'assign_member_role', userId: UID_ED, roleId: customRole.id }
    })
  );
  assert.equal(
    (
      await sessionTouchPost(
        req('POST', 'https://r.test/api/review/session-touch', {
          token: 'admin-ok',
          body: { action: 'delete_role', roleId: customRole.id }
        })
      )
    ).status,
    400
  );

  // Also test lockout guard when owner_id is absent and customRole holder is the only manager
  world.wsOwnerId = 'none';
  world.teamProfiles[0].role = 'studio_editor';
  world.reviewMemberRoles = world.reviewMemberRoles.filter((m) => m.user_id !== UID_OWNER);
  const demoteLast = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'editor-tok',
      body: { action: 'assign_member_role', userId: UID_ED, roleId: edRole.id }
    })
  );
  assert.equal(demoteLast.status, 400);
  const stripLast = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'editor-tok',
      body: {
        action: 'save_role',
        roleId: customRole.id,
        name: 'Colorist Lead',
        permissions: { ...customRole.permissions, can_manage_team_roles: false }
      }
    })
  );
  assert.equal(stripLast.status, 400);

  // Restore owner so we can reassign & delete custom role cleanly
  world.wsOwnerId = UID_OWNER;
  world.teamProfiles[0].role = 'wedhub_admin';
  await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'admin-ok',
      body: { action: 'assign_member_role', userId: UID_ED, roleId: edRole.id }
    })
  );
  assert.equal(
    (
      await sessionTouchPost(
        req('POST', 'https://r.test/api/review/session-touch', {
          token: 'admin-ok',
          body: { action: 'delete_role', roleId: customRole.id }
        })
      )
    ).status,
    200
  );

  // Couple Portal regression: unlock with logView=true appends couple_viewed, approve stamps couple_signed_off_* & logs couple_approved_cut
  world.pinVerdict = { ok: true, project_id: PROJ_ID, pin_mode: 'custom', share_role: 'client_view' };
  world.shareRole = 'client_view';
  const unlockRes = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'unlock', slug: 'asha-dev', pin: '4821', logView: true }
    })
  );
  assert.equal(unlockRes.status, 200);
  assert.ok(world.activityLog.some((e) => e.event_type === 'couple_viewed'));

  const approveRes = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'approve', slug: 'asha-dev', pin: '4821', versionId: VER_ID, status: 'approved', approverName: 'Asha' }
    })
  );
  assert.equal(approveRes.status, 200);
  const approveJson = await approveRes.json();
  assert.equal(approveJson.version.couple_signed_off_by_name, 'Asha');
  assert.ok(approveJson.version.couple_signed_off_at);
  assert.ok(world.activityLog.some((e) => e.event_type === 'couple_approved_cut' && e.actor_name === 'Asha'));

  // Studio can read chronological activity log
  const actRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'admin-ok',
      body: { action: 'list_activity', projectId: PROJ_ID }
    })
  );
  assert.equal(actRes.status, 200);
  assert.ok((await actRes.json()).events.length >= 3);
});

test('057 RBAC lockdown, explicit Editor beats wedhub_admin, lifecycle logging, recall_from_couple, and fallback synthesis', async () => {
  const UID_OWNER = '20000000-0000-4000-8000-000000000001';
  const UID_ED_ADMIN = '20000000-0000-4000-8000-000000000002';
  const UID_PM = '20000000-0000-4000-8000-000000000003';
  const CLI_ID = '30000000-0000-4000-8000-000000000001';
  world.wsOwnerId = UID_OWNER;
  world.users['own-tok'] = { id: UID_OWNER, email: 'owner@test.local' };
  world.users['ed-admin-tok'] = { id: UID_ED_ADMIN, email: 'edadmin@test.local' };
  world.users['pm57-tok'] = { id: UID_PM, email: 'pm57@test.local' };
  world.teamProfiles = [
    { id: UID_OWNER, name: 'Studio Owner', email: 'owner@test.local', role: 'studio_admin', workspace_id: WS_ID, created_at: '2026-12-01T00:00:00Z' },
    // Non-owner whose profiles.role is wedhub_admin, but explicitly assigned Editor in review_member_roles
    { id: UID_ED_ADMIN, name: 'Demoted Admin', email: 'edadmin@test.local', role: 'wedhub_admin', workspace_id: WS_ID, created_at: '2026-12-02T00:00:00Z' },
    { id: UID_PM, name: 'Priya PM', email: 'pm57@test.local', role: 'studio_editor', workspace_id: WS_ID, created_at: '2026-12-03T00:00:00Z' }
  ];
  world.reviewRoles = [];
  world.reviewMemberRoles = [];
  world.activityLog = [];
  world.createdVersions = [];

  // Seed roles
  const seeded = await (
    await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'own-tok', body: { action: 'list_team_and_roles' } }))
  ).json();
  const edRole = seeded.roles.find((r) => r.slug === 'editor');
  const pmRole = seeded.roles.find((r) => r.slug === 'project_manager');

  await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'own-tok', body: { action: 'assign_member_role', userId: UID_ED_ADMIN, roleId: edRole.id } }));
  await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'own-tok', body: { action: 'assign_member_role', userId: UID_PM, roleId: pmRole.id } }));

  // Explicit Editor assignment wins even over profiles.role = wedhub_admin
  const edCaps = await (
    await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'ed-admin-tok', body: { action: 'get_my_capabilities' } }))
  ).json();
  assert.equal(edCaps.roleName, 'Editor');
  assert.equal(edCaps.permissions.can_approve_for_couple, false);

  // Editor gets 403 on create_deliverable, promote, recall, update_deliverable_settings, delete_deliverable
  for (const body of [
    { action: 'create_deliverable', client_id: CLI_ID, title: 'Nope', slug: 'c/p/2026/nope' },
    { action: 'promote_to_couple_draft', projectId: PROJ_ID, versionId: VER_ID },
    { action: 'recall_from_couple', projectId: PROJ_ID, versionId: VER_ID },
    { action: 'update_deliverable_settings', projectId: PROJ_ID, status: 'approved' },
    { action: 'delete_deliverable', projectId: PROJ_ID }
  ]) {
    const res = await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'ed-admin-tok', body }));
    assert.equal(res.status, 403, `Expected 403 for Editor on ${body.action}`);
  }

  // Custom role with can_manage_links_pins=true but can_approve_for_couple=false still gets 403 on status='approved'
  const linksOnly = await (
    await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'own-tok',
        body: {
          action: 'save_role',
          name: 'Links Manager',
          permissions: {
            can_upload_cuts: false,
            can_internal_notes: true,
            can_approve_for_couple: false,
            can_manage_links_pins: true,
            can_manage_clients_deliverables: false,
            can_delete_content: false,
            can_manage_team_roles: false
          }
        }
      })
    )
  ).json();
  const lmRole = linksOnly.roles.find((r) => r.name === 'Links Manager');
  await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'own-tok', body: { action: 'assign_member_role', userId: UID_ED_ADMIN, roleId: lmRole.id } }));
  const lmApprove = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'ed-admin-tok',
      body: { action: 'update_deliverable_settings', projectId: PROJ_ID, versionId: VER_ID, status: 'approved' }
    })
  );
  assert.equal(lmApprove.status, 403);

  // PM creates deliverable with firstCut, adds version, approves, recalls with reason
  const mkDel = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'pm57-tok',
      body: {
        action: 'create_deliverable',
        client_id: CLI_ID,
        title: 'Asha & Dev — Highlight',
        slug: 'cli/asha-dev/2026/highlight',
        pin_mode: 'custom',
        pin: '4821',
        firstCut: { source_provider: 'vimeo', source_url: 'https://vimeo.com/987654', video_label: 'Highlight' }
      }
    })
  );
  assert.equal(mkDel.status, 201);
  const mkJson = await mkDel.json();
  assert.equal(mkJson.project.title, 'Asha & Dev — Highlight');
  assert.equal(mkJson.version.version_label, 'Draft-01v1');

  const addVer = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'pm57-tok',
      body: {
        action: 'add_version',
        projectId: PROJ_ID,
        draft_number: 1,
        version_number: 2,
        version_label: 'Draft-01v2',
        source_provider: 'vimeo',
        source_url: 'https://vimeo.com/111222'
      }
    })
  );
  assert.equal(addVer.status, 201);
  assert.equal((await addVer.json()).event.event_type, 'version_uploaded');

  const prom = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'pm57-tok',
      body: { action: 'promote_to_couple_draft', projectId: PROJ_ID, versionId: VER_ID }
    })
  );
  assert.equal(prom.status, 200);

  const rec = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'pm57-tok',
      body: { action: 'recall_from_couple', projectId: PROJ_ID, versionId: VER_ID, reason: 'Audio sync fix' }
    })
  );
  assert.equal(rec.status, 200);
  const recJson = await rec.json();
  assert.equal(recJson.projectStatus, 'in_review');
  assert.equal(recJson.shareRole, 'client_view');
  assert.equal(recJson.event.event_type, 'recalled_from_couple');
  assert.equal(recJson.event.metadata.reason, 'Audio sync fix');
  assert.equal(world.lastVersionPatch.approved_for_client_at, null);
  assert.equal(world.lastVersionPatch.status, 'pending');

  // Couple Portal lockdown after recall: ZERO internal versions or video URLs leaked
  const prevShareRole = world.shareRole;
  const prevVersions = world.versions;
  world.shareRole = 'client_view';
  world.versions = [
    {
      id: VER_ID,
      project_id: PROJ_ID,
      draft_number: 1,
      version_number: 1,
      version_label: 'Draft-01v1',
      video_label: 'Highlight',
      default_fps: 23.976,
      timeline_start_tc: '01:00:00:00',
      source_type: 'direct_upload',
      storage_provider: 'r2',
      r2_object_key: 'workspaces/ws/videos/secret.mp4',
      approved_for_client_at: null
    }
  ];
  const recalledUnlock = await publicPost(
    req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } })
  );
  assert.equal(recalledUnlock.status, 200);
  const recalledUnlockJson = await recalledUnlock.json();
  assert.equal(recalledUnlockJson.ok, true);
  assert.equal(recalledUnlockJson.hasCoupleDraft, false);
  assert.equal(recalledUnlockJson.recalled, true);
  assert.deepEqual(recalledUnlockJson.versions, []);
  assert.deepEqual(recalledUnlockJson.comments, []);

  for (const blockedAction of [
    { action: 'r2_get_playback_url', slug: 'asha-dev', pin: '4821', versionId: VER_ID },
    { action: 'comment', slug: 'asha-dev', pin: '4821', versionId: VER_ID, authorName: 'Asha', body: 'Trying' },
    { action: 'approve', slug: 'asha-dev', pin: '4821', versionId: VER_ID, status: 'approved', approverName: 'Asha' }
  ]) {
    const blockedRes = await publicPost(req('POST', 'https://r.test/api/review/public', { body: blockedAction }));
    assert.equal(blockedRes.status, 403, `Expected 403 for ${blockedAction.action} on recalled cut`);
    const blockedJson = await blockedRes.json();
    assert.equal(blockedJson.recalled, true);
    assert.equal(blockedJson.hasCoupleDraft, false);
  }
  world.shareRole = prevShareRole;
  world.versions = prevVersions;

  // list_activity includes all logged events
  const actList = await (
    await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'own-tok', body: { action: 'list_activity', projectId: PROJ_ID } }))
  ).json();
  const types = new Set(actList.events.map((e) => e.event_type));
  assert.ok(types.has('version_uploaded'));
  assert.ok(types.has('promoted_to_couple_draft'));
  assert.ok(types.has('recalled_from_couple'));

  // Fallback synthesis for pre-056 deliverables with empty review_activity_log
  world.activityLog = [];
  const synList = await (
    await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'own-tok', body: { action: 'list_activity', projectId: PROJ_ID } }))
  ).json();
  assert.ok(synList.events.length >= 1);
  assert.ok(synList.events.every((e) => e.synthetic === true));
  assert.ok(synList.events.some((e) => e.event_type === 'promoted_to_couple_draft'));

  // Couple Portal regression check
  const hdr = await publicGet(req('GET', 'https://r.test/api/review/public?slug=asha-dev'));
  assert.equal(hdr.status, 200);
});

test('058 R2 direct multipart uploads, SigV4 presigning, 5GB Free / 100GB Pro quotas, abort/delete reclaim, and R2 + legacy voice notes', async () => {
  process.env.R2_ACCOUNT_ID = 'acct123';
  process.env.R2_ACCESS_KEY_ID = 'AKIA_TEST_KEY';
  process.env.R2_SECRET_ACCESS_KEY = 'SECRET_TEST_KEY';
  process.env.R2_BUCKET_NAME = 'wedhub-review-media';

  const { presignR2Url } = await import('../../api/review/_r2Handler.js');
  const sampleGet = presignR2Url({ method: 'GET', objectKey: 'workspaces/w1/test.mp4', expiresIn: 7200 });
  assert.ok(sampleGet.startsWith('https://acct123.r2.cloudflarestorage.com/wedhub-review-media/workspaces/w1/test.mp4?'));
  assert.ok(sampleGet.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
  assert.ok(sampleGet.includes('X-Amz-Signature='));

  const UID_ED = '30000000-0000-4000-8000-000000000010';
  const UID_OWN = '30000000-0000-4000-8000-000000000011';
  world.wsOwnerId = UID_OWN;
  world.wsName = 'Indie Studio';
  world.workspace = { plan: 'individual_free', plan_status: 'active' };
  world.users['r2-own'] = { id: UID_OWN, email: 'own@r2.test' };
  world.users['r2-ed'] = { id: UID_ED, email: 'ed@r2.test' };
  world.teamProfiles = [
    { id: UID_OWN, name: 'Owner', email: 'own@r2.test', role: 'studio_admin', workspace_id: WS_ID, created_at: '2026-12-01T00:00:00Z' },
    { id: UID_ED, name: 'Editor', email: 'ed@r2.test', role: 'studio_editor', workspace_id: WS_ID, created_at: '2026-12-02T00:00:00Z' }
  ];
  world.reviewRoles = [];
  world.reviewMemberRoles = [];
  world.storageObjects = [];
  world.r2Calls = [];
  world.activityLog = [];
  world.createdVersions = [];

  // Free tier quota: 5 GB + 90-day retention
  const freeUsage = await (
    await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'r2-own', body: { action: 'r2_get_storage_usage' } }))
  ).json();
  assert.equal(freeUsage.tier, 'free');
  assert.equal(freeUsage.limitBytes, 5 * 1024 * 1024 * 1024);
  assert.equal(freeUsage.retentionDays, 90);

  // Reject overflow > 5 GB on Free with HTTP 413
  const overflow = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-own',
      body: { action: 'r2_init_video_upload', projectId: PROJ_ID, mimeType: 'video/mp4', sizeBytes: 6 * 1024 * 1024 * 1024 }
    })
  );
  assert.equal(overflow.status, 413);

  // Editor (can_upload_cuts = true) initiates valid 20 MB upload on Free -> 201 + 90-day expiresAt
  const initEd = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-ed',
      body: { action: 'r2_init_video_upload', projectId: PROJ_ID, mimeType: 'video/mp4', sizeBytes: 20 * 1024 * 1024 }
    })
  );
  assert.equal(initEd.status, 201);
  const initJson = await initEd.json();
  assert.equal(initJson.uploadId, 'up-r2-1');
  assert.equal(initJson.partCount, 2);
  assert.ok(initJson.partUrls[0].url.startsWith('https://acct123.r2.cloudflarestorage.com/wedhub-review-media/workspaces/'));
  assert.ok(initJson.partUrls[0].url.includes('X-Amz-SignedHeaders=host'));
  assert.ok(initJson.partUrls[0].url.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
  // AWS SigV4 ASCII code-point order: uppercase X-Amz-* MUST precede lowercase partNumber & uploadId
  assert.ok(initJson.partUrls[0].url.indexOf('X-Amz-Algorithm=') < initJson.partUrls[0].url.indexOf('partNumber='));
  assert.ok(initJson.partUrls[0].url.indexOf('partNumber=') < initJson.partUrls[0].url.indexOf('uploadId='));
  assert.ok(initJson.expiresAt, 'Free uploads must have ~90-day expiresAt');
  const daysOut = (new Date(initJson.expiresAt).getTime() - Date.now()) / 86400_000;
  assert.ok(daysOut > 88 && daysOut < 92);

  // Abort reclaims quota immediately
  const abortRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-ed',
      body: { action: 'r2_abort_video_upload', objectKey: initJson.objectKey, uploadId: initJson.uploadId, storageObjectId: initJson.storageObjectId }
    })
  );
  assert.equal(abortRes.status, 200);
  assert.equal((await abortRes.json()).quota.usedBytes, 0);

  // Switch to Pro (100 GB, indefinite expiresAt = null)
  world.workspace = { plan: 'studio_paid', plan_status: 'active' };
  const proInit = await (
    await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'r2-ed',
        body: { action: 'r2_init_video_upload', projectId: PROJ_ID, mimeType: 'video/mp4', sizeBytes: 10 * 1024 * 1024 * 1024 }
      })
    )
  ).json();
  assert.equal(proInit.ok, true);
  assert.equal(proInit.expiresAt, null);

  // Complete multipart upload -> creates review_version with playback_url + activity log
  const doneRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-ed',
      body: {
        action: 'r2_complete_video_upload',
        projectId: PROJ_ID,
        objectKey: proInit.objectKey,
        uploadId: proInit.uploadId,
        storageObjectId: proInit.storageObjectId,
        parts: [{ PartNumber: 1, ETag: '"e1"' }],
        draft_number: 1,
        version_number: 1,
        version_label: 'Draft-01v1'
      }
    })
  );
  assert.equal(doneRes.status, 201);
  const doneJson = await doneRes.json();
  assert.equal(doneJson.version.storage_provider, 'r2');
  assert.ok(doneJson.playbackUrl.includes('X-Amz-Signature='));
  assert.ok(world.activityLog.some((e) => e.event_type === 'version_uploaded'));

  // Editor cannot delete deliverable (403); Owner deletes deliverable -> calls R2 DELETE & reclaims quota
  assert.equal(
    (await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'r2-ed', body: { action: 'delete_deliverable', projectId: PROJ_ID } }))).status,
    403
  );
  world.r2Calls = [];
  const delRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', { token: 'r2-own', body: { action: 'delete_deliverable', projectId: PROJ_ID } })
  );
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).r2DeletedCount, 1);
  assert.ok(world.r2Calls.some((c) => c.method === 'DELETE' && c.url.includes(proInit.objectKey)));

  // R2 voice note + legacy Supabase voice note both coexist cleanly on public unlock
  const guestVoiceInit = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'r2_init_voice_upload', slug: 'asha-dev', pin: '4821', mimeType: 'audio/webm', sizeBytes: 1024 }
    })
  );
  assert.equal(guestVoiceInit.status, 200);
  const gvJson = await guestVoiceInit.json();
  assert.ok(gvJson.uploadUrl.includes('X-Amz-Signature='));

  world.comments = [
    { id: 'c-r2', version_id: VER_ID, project_id: PROJ_ID, visibility: 'public', author_name: 'Asha', body: 'R2 voice', voice_r2_key: gvJson.objectKey },
    { id: 'c-leg', version_id: VER_ID, project_id: PROJ_ID, visibility: 'public', author_name: 'Dev', body: 'Legacy voice', voice_note_url: `${WS_ID}/${PROJ_ID}/old.webm` }
  ];
  const unl = await (
    await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }))
  ).json();
  const cR2 = unl.comments.find((c) => c.id === 'c-r2');
  const cLeg = unl.comments.find((c) => c.id === 'c-leg');
  assert.ok(cR2.voice_note_signed_url.includes('r2.cloudflarestorage.com'));
  assert.ok(cLeg.voice_note_signed_url.includes('review-voice-notes'));

  // Voice-only comment (empty body + voiceR2Key) persists and returns signed R2 GET URL
  const voiceOnlyPost = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: {
        action: 'comment',
        slug: 'asha-dev',
        pin: '4821',
        versionId: VER_ID,
        authorName: 'Asha',
        timecodeSeconds: 12,
        body: '',
        voiceR2Key: gvJson.objectKey,
        voiceSizeBytes: 1024,
        voiceNoteDurationSec: 12
      }
    })
  );
  assert.equal(voiceOnlyPost.status, 201);
  const voJson = await voiceOnlyPost.json();
  assert.equal(voJson.comment.body, 'Voice note');
  assert.equal(voJson.comment.voice_r2_key, gvJson.objectKey);
  assert.ok(voJson.comment.voice_note_signed_url.includes('r2.cloudflarestorage.com'));

  // Studio reload: r2_sign_voice_urls signs voice_r2_key cleanly
  const signBatch = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-own',
      body: { action: 'r2_sign_voice_urls', keys: [gvJson.objectKey] }
    })
  );
  assert.equal(signBatch.status, 200);
  const sbJson = await signBatch.json();
  assert.ok(sbJson.urls[gvJson.objectKey].includes('X-Amz-Signature='));

  // Voice notes excluded from visible storage quota:
  // Workspace at 100% Free video quota (5 GB) blocks new video (413), allows studio & guest voice notes (200),
  // tracks them as asset_kind='voice_note' with ~90-day expires_at, and keeps usedBytes at exactly 5 GB.
  const FIVE_GB = 5 * 1024 * 1024 * 1024;
  world.workspace = { plan: 'individual_free', plan_status: 'active' };
  world.storageObjects = [
    {
      id: '55555555-5555-4555-8555-999999999999',
      workspace_id: WS_ID,
      project_id: PROJ_ID,
      object_key: `workspaces/${WS_ID}/videos/full-quota.mp4`,
      asset_kind: 'video',
      size_bytes: FIVE_GB,
      status: 'ready'
    }
  ];
  const videoBlocked = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-own',
      body: { action: 'r2_init_video_upload', projectId: PROJ_ID, mimeType: 'video/mp4', sizeBytes: 1024 * 1024 }
    })
  );
  assert.equal(videoBlocked.status, 413);

  const studioVoiceAtCap = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-own',
      body: { action: 'r2_init_voice_upload', projectId: PROJ_ID, mimeType: 'audio/webm', sizeBytes: 256 * 1024 }
    })
  );
  assert.equal(studioVoiceAtCap.status, 200);
  const svCapJson = await studioVoiceAtCap.json();
  assert.ok(svCapJson.expiresAt, 'Free voice note must retain ~90-day expiresAt');

  const guestVoiceAtCap = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'r2_init_voice_upload', slug: 'asha-dev', pin: '4821', mimeType: 'audio/webm', sizeBytes: 128 * 1024 }
    })
  );
  assert.equal(guestVoiceAtCap.status, 200);
  const gvCapJson = await guestVoiceAtCap.json();
  assert.ok(gvCapJson.expiresAt, 'Free guest voice note must retain ~90-day expiresAt');

  const voiceRows = world.storageObjects.filter((o) => o.asset_kind === 'voice_note');
  assert.equal(voiceRows.length, 2);
  const usageAfterVoice = await (
    await sessionTouchPost(req('POST', 'https://r.test/api/review/session-touch', { token: 'r2-own', body: { action: 'r2_get_storage_usage' } }))
  ).json();
  assert.equal(usageAfterVoice.usedBytes, FIVE_GB);

  // delete_version: Editor rejected (403); nonexistent/IDOR rejected (404);
  // Owner deletes R2 version + comment voice note when 2 versions exist -> calls R2 DELETE for both, logs version_deleted, reclaims quota;
  // Deleting the last remaining version is blocked (400).
  const OLD_VER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000099';
  const NEW_VER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000100';
  const OLD_OBJ_KEY = `workspaces/${WS_ID}/videos/old-cut.mp4`;
  const OLD_VOICE_KEY = `workspaces/${WS_ID}/voice-notes/old-note.webm`;
  world.versions = [
    {
      id: OLD_VER_ID,
      project_id: PROJ_ID,
      workspace_id: WS_ID,
      draft_number: 1,
      version_number: 1,
      version_label: 'Draft-01v1',
      storage_provider: 'r2',
      r2_object_key: OLD_OBJ_KEY,
      file_size_bytes: 200 * 1024 * 1024
    },
    {
      id: NEW_VER_ID,
      project_id: PROJ_ID,
      workspace_id: WS_ID,
      draft_number: 1,
      version_number: 2,
      version_label: 'Draft-01v2',
      storage_provider: 'stream_link',
      file_size_bytes: 0
    }
  ];
  world.comments = [
    { id: 'c-del-ver', version_id: OLD_VER_ID, project_id: PROJ_ID, workspace_id: WS_ID, voice_r2_key: OLD_VOICE_KEY }
  ];
  world.storageObjects = [
    {
      id: '55555555-5555-4555-8555-888888888888',
      workspace_id: WS_ID,
      project_id: PROJ_ID,
      version_id: OLD_VER_ID,
      object_key: OLD_OBJ_KEY,
      asset_kind: 'video',
      size_bytes: 200 * 1024 * 1024,
      status: 'ready'
    },
    {
      id: '55555555-5555-4555-8555-888888888889',
      workspace_id: WS_ID,
      project_id: PROJ_ID,
      object_key: OLD_VOICE_KEY,
      asset_kind: 'voice_note',
      size_bytes: 64 * 1024,
      status: 'ready'
    }
  ];
  world.r2Calls = [];
  world.activityLog = [];

  const edDelVer = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-ed',
      body: { action: 'delete_version', projectId: PROJ_ID, versionId: OLD_VER_ID }
    })
  );
  assert.equal(edDelVer.status, 403);

  const idorDelVer = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-own',
      body: { action: 'delete_version', projectId: PROJ_ID, versionId: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000777' }
    })
  );
  assert.equal(idorDelVer.status, 404);

  // If Postgres DELETE fails, R2 MUST NOT be touched (zero zombie versions possible)
  world.failVersionDelete = true;
  world.r2Calls = [];
  const dbFailDel = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-own',
      body: { action: 'delete_version', projectId: PROJ_ID, versionId: OLD_VER_ID }
    })
  );
  assert.equal(dbFailDel.status, 502);
  assert.equal(world.r2Calls.filter((c) => c.method === 'DELETE').length, 0, 'R2 must not be deleted when Postgres delete fails');
  world.failVersionDelete = false;

  const ownDelVer = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-own',
      body: { action: 'delete_version', projectId: PROJ_ID, versionId: OLD_VER_ID }
    })
  );
  assert.equal(ownDelVer.status, 200);
  const delVerJson = await ownDelVer.json();
  assert.equal(delVerJson.ok, true);
  assert.equal(delVerJson.r2DeletedCount, 2);
  assert.equal(delVerJson.quota.usedBytes, 0);
  assert.ok(world.r2Calls.some((c) => c.method === 'DELETE' && c.url.includes(OLD_OBJ_KEY)));
  assert.ok(world.r2Calls.some((c) => c.method === 'DELETE' && c.url.includes(OLD_VOICE_KEY)));
  assert.equal(world.storageObjects[0].status, 'deleted');
  assert.equal(world.storageObjects[1].status, 'deleted');
  assert.ok(world.activityLog.some((e) => e.event_type === 'version_deleted'));

  // Deleting the last remaining version must be blocked with HTTP 400
  const lastDelVer = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'r2-own',
      body: { action: 'delete_version', projectId: PROJ_ID, versionId: NEW_VER_ID }
    })
  );
  assert.equal(lastDelVer.status, 400);
  world.versions = undefined;

  delete process.env.R2_ACCOUNT_ID;
  delete process.env.R2_ACCESS_KEY_ID;
  delete process.env.R2_SECRET_ACCESS_KEY;
  delete process.env.R2_BUCKET_NAME;
});

test('Security red-team: anti-IDOR R2 key verification, path traversal, 15m PUT TTL, unauth 401, recalled cut block, and non-admin 403', async () => {
  process.env.R2_ACCOUNT_ID = 'acct123';
  process.env.R2_ACCESS_KEY_ID = 'AKIA_TEST_KEY';
  process.env.R2_SECRET_ACCESS_KEY = 'SECRET_TEST_KEY';
  process.env.R2_BUCKET_NAME = 'wedhub-review-media';

  const { UPLOAD_PART_URL_TTL_SECONDS, PLAYBACK_URL_TTL_SECONDS } = await import('../../api/review/_r2Handler.js');
  const { POST: voiceNotePost } = await import('../../api/review/voice-note.js');
  assert.ok(UPLOAD_PART_URL_TTL_SECONDS <= 900, 'PUT presigned TTL must be <= 15 min');
  assert.ok(PLAYBACK_URL_TTL_SECONDS <= 7200, 'GET playback TTL must be <= 2 hours');

  const OTHER_WS = '99999999-9999-4999-8999-999999999999';
  const UID_OWN = '30000000-0000-4000-8000-000000000011';
  world.wsOwnerId = UID_OWN;
  world.wsName = 'Indie Studio';
  world.workspace = { plan: 'studio_paid', plan_status: 'active' };
  world.users['rt-own'] = { id: UID_OWN, email: 'own@rt.test' };
  world.teamProfiles = [
    { id: UID_OWN, name: 'Owner', email: 'own@rt.test', role: 'studio_admin', workspace_id: WS_ID, created_at: '2026-12-01T00:00:00Z' }
  ];
  world.storageObjects = [];
  world.comments = [];
  world.versions = [];

  // 1. Cross-tenant IDOR & arbitrary key signing blocked on r2_get_playback_url
  const idorOtherWs = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'rt-own',
      body: { action: 'r2_get_playback_url', objectKey: `workspaces/${OTHER_WS}/videos/secret.mp4` }
    })
  );
  assert.equal(idorOtherWs.status, 404);

  const idorUnverifiedKey = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'rt-own',
      body: { action: 'r2_get_playback_url', objectKey: `workspaces/${WS_ID}/videos/unverified.mp4` }
    })
  );
  assert.equal(idorUnverifiedKey.status, 404);

  // 2. Path traversal (.., %2e%2e, \) blocked
  for (const badKey of [
    `workspaces/${WS_ID}/../${OTHER_WS}/secret.mp4`,
    `workspaces/${WS_ID}/%2e%2e/${OTHER_WS}/secret.mp4`,
    `workspaces/${WS_ID}\\videos\\secret.mp4`
  ]) {
    const travRes = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'rt-own',
        body: { action: 'r2_sign_parts', objectKey: badKey, uploadId: 'up1', partNumbers: [1] }
      })
    );
    assert.equal(travRes.status, 400, `traversal key must be rejected: ${badKey}`);
  }

  // 3. r2_sign_parts rejects unverified / non-uploading object key
  const fakeSignParts = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'rt-own',
      body: { action: 'r2_sign_parts', objectKey: `workspaces/${WS_ID}/projects/${PROJ_ID}/versions/fake.mp4`, uploadId: 'up1', partNumbers: [1] }
    })
  );
  assert.equal(fakeSignParts.status, 404);

  // 4. r2_sign_voice_urls rejects video keys and unverified voice keys
  const batchVoice = await (
    await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'rt-own',
        body: {
          action: 'r2_sign_voice_urls',
          keys: [
            `workspaces/${WS_ID}/videos/full-cut.mp4`,
            `workspaces/${WS_ID}/voice-notes/unverified.webm`,
            `workspaces/${OTHER_WS}/voice-notes/victim.webm`
          ]
        }
      })
    )
  ).json();
  assert.deepEqual(batchVoice.urls, {});

  // 5. Unauthenticated caller blocked (401) on session-touch and voice-note
  const unauthTouch = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', { body: { action: 'r2_get_storage_usage' } })
  );
  assert.equal(unauthTouch.status, 401);

  const unauthVoiceNoCreds = await voiceNotePost(
    new Request('https://r.test/api/review/voice-note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'transcribe_only',
        projectId: PROJ_ID,
        versionId: VER_ID,
        mimeType: 'audio/webm',
        durationSec: 5,
        voiceR2Key: `workspaces/${WS_ID}/voice-notes/x.webm`
      })
    })
  );
  assert.ok(unauthVoiceNoCreds.status === 400 || unauthVoiceNoCreds.status === 401);

  const unauthVoiceBadTok = await voiceNotePost(
    new Request('https://r.test/api/review/voice-note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer invalid-tok' },
      body: JSON.stringify({
        mode: 'transcribe_only',
        projectId: PROJ_ID,
        versionId: VER_ID,
        mimeType: 'audio/webm',
        durationSec: 5,
        voiceR2Key: `workspaces/${WS_ID}/voice-notes/x.webm`
      })
    })
  );
  assert.equal(unauthVoiceBadTok.status, 401);

  // 6. Non-admin blocked (403) on /api/review/admin
  const nonAdminRes = await adminGet(req('GET', 'https://r.test/api/review/admin', { token: 'rt-own' }));
  assert.equal(nonAdminRes.status, 403);

  // 7. Recalled / unapproved cut blocked on Couple Portal unlock (zero playback URL returned)
  world.versions = [
    {
      id: VER_ID,
      project_id: PROJ_ID,
      draft_number: 1,
      version_number: 1,
      version_label: 'Draft-01v1',
      storage_provider: 'r2',
      r2_object_key: `workspaces/${WS_ID}/videos/internal-only.mp4`,
      approved_for_client_at: null
    }
  ];
  const recalledUnlock = await (
    await publicPost(req('POST', 'https://r.test/api/review/public', { body: { action: 'unlock', slug: 'asha-dev', pin: '4821' } }))
  ).json();
  assert.equal(recalledUnlock.recalled, true);
  assert.equal(recalledUnlock.hasCoupleDraft, false);
  assert.equal((recalledUnlock.versions || []).length, 0);

  world.versions = undefined;
  delete process.env.R2_ACCOUNT_ID;
  delete process.env.R2_ACCESS_KEY_ID;
  delete process.env.R2_SECRET_ACCESS_KEY;
  delete process.env.R2_BUCKET_NAME;
});

test('061 create_couple auto-creates portal link + 4-digit PIN and delete_client cascades R2 + quota', async () => {
  process.env.R2_ACCOUNT_ID = 'acct-061';
  process.env.R2_ACCESS_KEY_ID = 'ak-061';
  process.env.R2_SECRET_ACCESS_KEY = 'sk-061';
  process.env.R2_BUCKET_NAME = 'wedhub-review-test';

  const OWNER_ID = 'u-061-own';
  const EDITOR_ID = 'u-061-ed';
  const CLIENT_ID = 'cccccccc-cccc-4ccc-8ccc-000000000611';
  const OTHER_CLIENT_ID = 'cccccccc-cccc-4ccc-8ccc-000000000999';
  const DEL1_ID = 'dddddddd-dddd-4ddd-8ddd-000000000611';
  const DEL2_ID = 'dddddddd-dddd-4ddd-8ddd-000000000612';
  const VID_KEY_1 = `workspaces/${WS_ID}/projects/${DEL1_ID}/versions/cut1.mp4`;
  const VOICE_KEY_1 = `workspaces/${WS_ID}/voice-notes/vn1.webm`;

  world.wsOwnerId = OWNER_ID;
  world.users['o61-own'] = { id: OWNER_ID, email: 'owner@061.test', user_metadata: { name: 'Owner' } };
  world.users['o61-ed'] = { id: EDITOR_ID, email: 'ed@061.test', user_metadata: { name: 'Editor' } };
  world.teamProfiles = [
    { id: OWNER_ID, email: 'owner@061.test', name: 'Owner', role: 'studio_admin', workspace_id: WS_ID },
    { id: EDITOR_ID, email: 'ed@061.test', name: 'Editor', role: 'studio_editor', workspace_id: WS_ID }
  ];

  world.reviewRoles = [
    {
      id: '99999999-9999-4999-8999-000000000611',
      workspace_id: WS_ID,
      name: 'Studio Owner',
      slug: 'owner',
      is_system_owner: true,
      permissions: {
        can_upload_cuts: true,
        can_internal_notes: true,
        can_approve_for_couple: true,
        can_manage_links_pins: true,
        can_manage_clients_deliverables: true,
        can_delete_content: true,
        can_manage_team_roles: true
      }
    },
    {
      id: '99999999-9999-4999-8999-000000000612',
      workspace_id: WS_ID,
      name: 'Editor',
      slug: 'editor',
      is_system_owner: false,
      permissions: {
        can_upload_cuts: true,
        can_internal_notes: true,
        can_approve_for_couple: false,
        can_manage_links_pins: false,
        can_manage_clients_deliverables: false,
        can_delete_content: false,
        can_manage_team_roles: false
      }
    }
  ];
  world.reviewMemberRoles = [
    { id: 'mr-611', workspace_id: WS_ID, user_id: OWNER_ID, role_id: '99999999-9999-4999-8999-000000000611' },
    { id: 'mr-612', workspace_id: WS_ID, user_id: EDITOR_ID, role_id: '99999999-9999-4999-8999-000000000612' }
  ];
  world.clients = [
    { id: CLIENT_ID, workspace_id: WS_ID, name: 'M-Studios' },
    { id: OTHER_CLIENT_ID, workspace_id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000999', name: 'Other Studio' }
  ];
  world.couples = [];
  world.reviewCouplePortals = [];
  world.customProjects = [
    { id: DEL1_ID, workspace_id: WS_ID, client_id: CLIENT_ID, couple_id: null, slug: 'm-studios/one/2026/reel', title: 'One - Reel' },
    { id: DEL2_ID, workspace_id: WS_ID, client_id: CLIENT_ID, couple_id: null, slug: 'm-studios/two/2026/reel', title: 'Two - Reel' }
  ];
  world.storageObjects = [
    { id: '55555555-5555-4555-8555-000000000611', workspace_id: WS_ID, project_id: DEL1_ID, object_key: VID_KEY_1, asset_kind: 'video', size_bytes: 50_000_000, status: 'ready' },
    { id: '55555555-5555-4555-8555-000000000612', workspace_id: WS_ID, project_id: DEL1_ID, object_key: VOICE_KEY_1, asset_kind: 'voice_note', size_bytes: 200_000, status: 'ready' }
  ];
  world.versions = [
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000611', project_id: DEL1_ID, workspace_id: WS_ID, storage_provider: 'r2', r2_object_key: VID_KEY_1 }
  ];
  world.comments = [
    { id: 'cmt-611', project_id: DEL1_ID, workspace_id: WS_ID, voice_r2_key: VOICE_KEY_1 }
  ];
  world.activityLog = [];
  world.r2Calls = [];

  // 1. Editor gets 403 on create_couple
  const edCreate = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'o61-ed',
      body: { action: 'create_couple', clientId: CLIENT_ID, names: 'Sameeksha & Rohan', weddingMonth: 'Dec', weddingYear: '2026' }
    })
  );
  assert.equal(edCreate.status, 403);

  // 2. Cross-workspace clientId gets 404 on create_couple
  const idorCreate = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'o61-own',
      body: { action: 'create_couple', clientId: OTHER_CLIENT_ID, names: 'Ghost Couple' }
    })
  );
  assert.equal(idorCreate.status, 404);

  // 3. Owner creates couple -> automatically creates review_couple_portals row with slug + 4-digit PIN
  const okCreateRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'o61-own',
      body: { action: 'create_couple', clientId: CLIENT_ID, names: 'Sameeksha & Rohan', weddingMonth: 'Dec', weddingYear: '2026' }
    })
  );
  assert.equal(okCreateRes.status, 201);
  const okCreate = await okCreateRes.json();
  assert.equal(okCreate.ok, true);
  assert.equal(okCreate.reviewPortal.slug, 'm-studios/sameeksha-rohan');
  assert.match(okCreate.reviewPortal.pin, /^\d{4}$/);
  assert.equal(world.reviewCouplePortals.length, 1);

  // 4. Empty couple portal unlocks cleanly via /api/review/public with deliverables: []
  world.galleryPinVerdict = { ok: true, couple_id: okCreate.couple.id };
  const pubHeader = await publicGet(req('GET', 'https://r.test/api/review/public?gallery=m-studios/sameeksha-rohan'));
  assert.equal(pubHeader.status, 200);
  const pubHeaderJson = await pubHeader.json();
  assert.equal(pubHeaderJson.gallery.coupleNames, 'Sameeksha & Rohan');

  const pubUnlock = await publicPost(
    req('POST', 'https://r.test/api/review/public', {
      body: { action: 'gallery_unlock', gallerySlug: 'm-studios/sameeksha-rohan', pin: okCreate.reviewPortal.pin }
    })
  );
  assert.equal(pubUnlock.status, 200);
  const pubUnlockJson = await pubUnlock.json();
  assert.equal(pubUnlockJson.ok, true);
  assert.deepEqual(pubUnlockJson.deliverables, []);

  // 5. delete_client blocks Editor (403) and cross-workspace client (404)
  const edDel = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'o61-ed',
      body: { action: 'delete_client', clientId: CLIENT_ID }
    })
  );
  assert.equal(edDel.status, 403);

  const idorDel = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'o61-own',
      body: { action: 'delete_client', clientId: OTHER_CLIENT_ID }
    })
  );
  assert.equal(idorDel.status, 404);

  // 6. Owner deletes client -> cascades deliverables, deletes R2 video + voice note, reclaims quota, logs client_deleted
  const delRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'o61-own',
      body: { action: 'delete_client', clientId: CLIENT_ID }
    })
  );
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.ok, true);
  assert.equal(delJson.deletedClientId, CLIENT_ID);
  assert.deepEqual(delJson.deletedDeliverableIds.sort(), [DEL1_ID, DEL2_ID].sort());
  assert.equal(delJson.r2DeletedCount, 2);
  assert.equal(delJson.quota.usedBytes, 0);
  assert.equal(world.clients.some((c) => c.id === CLIENT_ID), false);
  assert.equal(world.customProjects.length, 0);
  assert.equal(world.storageObjects.every((o) => o.status === 'deleted'), true);
  const r2Deletes = world.r2Calls.filter((c) => c.method === 'DELETE');
  assert.equal(r2Deletes.length, 2);
  assert.equal(world.activityLog.some((e) => e.event_type === 'client_deleted' && e.project_id === null), true);

  world.clients = undefined;
  world.couples = undefined;
  world.customProjects = undefined;
  world.reviewCouplePortals = undefined;
  world.versions = undefined;
  world.comments = undefined;
  delete process.env.R2_ACCOUNT_ID;
  delete process.env.R2_ACCESS_KEY_ID;
  delete process.env.R2_SECRET_ACCESS_KEY;
  delete process.env.R2_BUCKET_NAME;
});

test('062 delete_couple cascades linked deliverables + R2 objects, reclaims quota, and blocks 403/404', async () => {
  process.env.R2_ACCOUNT_ID = 'acct-062';
  process.env.R2_ACCESS_KEY_ID = 'ak-062';
  process.env.R2_SECRET_ACCESS_KEY = 'sk-062';
  process.env.R2_BUCKET_NAME = 'wedhub-review-test';

  const OWNER_ID = 'u-062-own';
  const EDITOR_ID = 'u-062-ed';
  const CLIENT_ID = 'cccccccc-cccc-4ccc-8ccc-000000000621';
  const COUPLE_ID = '33333333-3333-4333-8333-000000000621';
  const OTHER_COUPLE_ID = '33333333-3333-4333-8333-000000000999';
  const DEL_ID = 'dddddddd-dddd-4ddd-8ddd-000000000621';
  const SIBLING_DEL_ID = 'dddddddd-dddd-4ddd-8ddd-000000000622';
  const VID_KEY = `workspaces/${WS_ID}/projects/${DEL_ID}/versions/cut1.mp4`;
  const VOICE_KEY = `workspaces/${WS_ID}/voice-notes/vn62.webm`;

  world.wsOwnerId = OWNER_ID;
  world.users['o62-own'] = { id: OWNER_ID, email: 'owner@062.test', user_metadata: { name: 'Owner' } };
  world.users['o62-ed'] = { id: EDITOR_ID, email: 'ed@062.test', user_metadata: { name: 'Editor' } };
  world.teamProfiles = [
    { id: OWNER_ID, email: 'owner@062.test', name: 'Owner', role: 'studio_admin', workspace_id: WS_ID },
    { id: EDITOR_ID, email: 'ed@062.test', name: 'Editor', role: 'studio_editor', workspace_id: WS_ID }
  ];
  world.reviewRoles = [
    {
      id: '99999999-9999-4999-8999-000000000621',
      workspace_id: WS_ID,
      name: 'Studio Owner',
      slug: 'owner',
      is_system_owner: true,
      permissions: {
        can_upload_cuts: true,
        can_internal_notes: true,
        can_approve_for_couple: true,
        can_manage_links_pins: true,
        can_manage_clients_deliverables: true,
        can_delete_content: true,
        can_manage_team_roles: true
      }
    },
    {
      id: '99999999-9999-4999-8999-000000000622',
      workspace_id: WS_ID,
      name: 'Editor',
      slug: 'editor',
      is_system_owner: false,
      permissions: {
        can_upload_cuts: true,
        can_internal_notes: true,
        can_approve_for_couple: false,
        can_manage_links_pins: false,
        can_manage_clients_deliverables: false,
        can_delete_content: false,
        can_manage_team_roles: false
      }
    }
  ];
  world.reviewMemberRoles = [
    { id: 'mr-621', workspace_id: WS_ID, user_id: OWNER_ID, role_id: '99999999-9999-4999-8999-000000000621' },
    { id: 'mr-622', workspace_id: WS_ID, user_id: EDITOR_ID, role_id: '99999999-9999-4999-8999-000000000622' }
  ];
  world.clients = [{ id: CLIENT_ID, workspace_id: WS_ID, name: 'M-Studios' }];
  world.couples = [
    { id: COUPLE_ID, workspace_id: WS_ID, client_id: CLIENT_ID, names: 'Asha & Dev' },
    { id: OTHER_COUPLE_ID, workspace_id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000999', client_id: 'other-cli', names: 'Other Couple' }
  ];
  world.customProjects = [
    { id: DEL_ID, workspace_id: WS_ID, client_id: CLIENT_ID, couple_id: COUPLE_ID, slug: 'm-studios/asha-dev/2026/reel', title: 'Asha & Dev - Reel' },
    { id: SIBLING_DEL_ID, workspace_id: WS_ID, client_id: CLIENT_ID, couple_id: null, slug: 'm-studios/other/2026/reel', title: 'Other - Reel' }
  ];
  world.storageObjects = [
    { id: '55555555-5555-4555-8555-000000000621', workspace_id: WS_ID, project_id: DEL_ID, object_key: VID_KEY, asset_kind: 'video', size_bytes: 40_000_000, status: 'ready' },
    { id: '55555555-5555-4555-8555-000000000622', workspace_id: WS_ID, project_id: DEL_ID, object_key: VOICE_KEY, asset_kind: 'voice_note', size_bytes: 150_000, status: 'ready' }
  ];
  world.versions = [
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000621', project_id: DEL_ID, workspace_id: WS_ID, storage_provider: 'r2', r2_object_key: VID_KEY }
  ];
  world.comments = [
    { id: 'cmt-621', project_id: DEL_ID, workspace_id: WS_ID, voice_r2_key: VOICE_KEY }
  ];
  world.activityLog = [];
  world.r2Calls = [];

  // 1. Editor blocked (403)
  const edRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'o62-ed',
      body: { action: 'delete_couple', coupleId: COUPLE_ID }
    })
  );
  assert.equal(edRes.status, 403);

  // 2. Cross-workspace IDOR blocked (404)
  const idorRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'o62-own',
      body: { action: 'delete_couple', coupleId: OTHER_COUPLE_ID }
    })
  );
  assert.equal(idorRes.status, 404);

  // 3. Owner deletes couple -> cascades linked deliverable only, leaves sibling untouched, deletes R2 objects, logs couple_deleted
  const delRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'o62-own',
      body: { action: 'delete_couple', coupleId: COUPLE_ID }
    })
  );
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.ok, true);
  assert.equal(delJson.deletedCoupleId, COUPLE_ID);
  assert.deepEqual(delJson.deletedDeliverableIds, [DEL_ID]);
  assert.equal(delJson.r2DeletedCount, 2);
  assert.equal(delJson.quota.usedBytes, 0);
  assert.equal(world.couples.some((c) => c.id === COUPLE_ID), false);
  assert.deepEqual(world.customProjects.map((p) => p.id), [SIBLING_DEL_ID]);
  assert.equal(world.storageObjects.every((o) => o.status === 'deleted'), true);
  assert.equal(world.r2Calls.filter((c) => c.method === 'DELETE').length, 2);
  assert.equal(world.activityLog.some((e) => e.event_type === 'couple_deleted' && e.project_id === null), true);

  world.clients = undefined;
  world.couples = undefined;
  world.customProjects = undefined;
  world.versions = undefined;
  world.comments = undefined;
  delete process.env.R2_ACCOUNT_ID;
  delete process.env.R2_ACCESS_KEY_ID;
  delete process.env.R2_SECRET_ACCESS_KEY;
  delete process.env.R2_BUCKET_NAME;
});

test('063 delete_deliverable deletes an Approved deliverable (with activity log + R2 cleanup + quota reclaim)', async () => {
  process.env.R2_ACCOUNT_ID = 'acct-063';
  process.env.R2_ACCESS_KEY_ID = 'ak-063';
  process.env.R2_SECRET_ACCESS_KEY = 'sk-063';
  process.env.R2_BUCKET_NAME = 'wedhub-review-test';

  const OWNER_ID = 'u-063-own';
  const EDITOR_ID = 'u-063-ed';
  const DEL_ID = 'dddddddd-dddd-4ddd-8ddd-000000000631';
  const OTHER_DEL_ID = 'dddddddd-dddd-4ddd-8ddd-000000000999';
  const VID_KEY = `workspaces/${WS_ID}/projects/${DEL_ID}/versions/approved-cut.mp4`;
  const VOICE_KEY = `workspaces/${WS_ID}/voice-notes/approved-vn.webm`;

  world.wsOwnerId = OWNER_ID;
  world.users['o63-own'] = { id: OWNER_ID, email: 'owner@063.test', user_metadata: { name: 'Owner' } };
  world.users['o63-ed'] = { id: EDITOR_ID, email: 'ed@063.test', user_metadata: { name: 'Editor' } };
  world.teamProfiles = [
    { id: OWNER_ID, email: 'owner@063.test', name: 'Owner', role: 'studio_admin', workspace_id: WS_ID },
    { id: EDITOR_ID, email: 'ed@063.test', name: 'Editor', role: 'studio_editor', workspace_id: WS_ID }
  ];
  world.reviewRoles = [
    {
      id: '99999999-9999-4999-8999-000000000631',
      workspace_id: WS_ID,
      name: 'Studio Owner',
      slug: 'owner',
      is_system_owner: true,
      permissions: {
        can_upload_cuts: true,
        can_internal_notes: true,
        can_approve_for_couple: true,
        can_manage_links_pins: true,
        can_manage_clients_deliverables: true,
        can_delete_content: true,
        can_manage_team_roles: true
      }
    },
    {
      id: '99999999-9999-4999-8999-000000000632',
      workspace_id: WS_ID,
      name: 'Editor',
      slug: 'editor',
      is_system_owner: false,
      permissions: {
        can_upload_cuts: true,
        can_internal_notes: true,
        can_approve_for_couple: false,
        can_manage_links_pins: false,
        can_manage_clients_deliverables: false,
        can_delete_content: false,
        can_manage_team_roles: false
      }
    }
  ];
  world.reviewMemberRoles = [
    { id: 'mr-631', workspace_id: WS_ID, user_id: OWNER_ID, role_id: '99999999-9999-4999-8999-000000000631' },
    { id: 'mr-632', workspace_id: WS_ID, user_id: EDITOR_ID, role_id: '99999999-9999-4999-8999-000000000632' }
  ];
  world.customProjects = [
    { id: DEL_ID, workspace_id: WS_ID, client_id: 'c1', couple_id: null, title: 'Srishty & Tanay - Reel', status: 'approved' },
    { id: OTHER_DEL_ID, workspace_id: 'aaaaaaaa-bbbb-4ccc-8ddd-000000000999', client_id: 'other', couple_id: null, title: 'Other', status: 'approved' }
  ];
  world.versions = [
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000631', project_id: DEL_ID, workspace_id: WS_ID, storage_provider: 'r2', r2_object_key: VID_KEY, approved_for_client_at: '2026-12-30T10:00:00Z' }
  ];
  world.comments = [
    { id: 'cmt-631', project_id: DEL_ID, workspace_id: WS_ID, voice_r2_key: VOICE_KEY }
  ];
  world.storageObjects = [
    { id: '55555555-5555-4555-8555-000000000631', workspace_id: WS_ID, project_id: DEL_ID, object_key: VID_KEY, asset_kind: 'video', size_bytes: 55_000_000, status: 'ready' },
    { id: '55555555-5555-4555-8555-000000000632', workspace_id: WS_ID, project_id: DEL_ID, object_key: VOICE_KEY, asset_kind: 'voice_note', size_bytes: 180_000, status: 'ready' }
  ];
  world.activityLog = [
    { id: 'act-631', workspace_id: WS_ID, project_id: DEL_ID, event_type: 'promoted_to_couple_draft', actor_name: 'Owner', created_at: '2026-12-30T10:00:00Z' }
  ];
  world.r2Calls = [];

  // 1. Editor blocked (403)
  const edRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', { token: 'o63-ed', body: { action: 'delete_deliverable', projectId: DEL_ID } })
  );
  assert.equal(edRes.status, 403);

  // 2. Cross-workspace IDOR blocked (404)
  const idorRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', { token: 'o63-own', body: { action: 'delete_deliverable', projectId: OTHER_DEL_ID } })
  );
  assert.equal(idorRes.status, 404);

  // 3. Owner deletes Approved deliverable cleanly (DB before R2, zero activity delete attempts)
  const delRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', { token: 'o63-own', body: { action: 'delete_deliverable', projectId: DEL_ID } })
  );
  assert.equal(delRes.status, 200);
  const delJson = await delRes.json();
  assert.equal(delJson.ok, true);
  assert.equal(delJson.deletedId, DEL_ID);
  assert.equal(delJson.r2DeletedCount, 2);
  assert.equal(delJson.quota.usedBytes, 0);
  assert.equal(world.customProjects.some((p) => p.id === DEL_ID), false);
  assert.equal(world.storageObjects.every((o) => o.status === 'deleted'), true);
  assert.equal(world.r2Calls.filter((c) => c.method === 'DELETE').length, 2);
  assert.equal(world.activityLog.some((e) => e.event_type === 'deliverable_deleted' && e.project_id === null), true);

  world.customProjects = undefined;
  world.versions = undefined;
  world.comments = undefined;
  delete process.env.R2_ACCOUNT_ID;
  delete process.env.R2_ACCESS_KEY_ID;
  delete process.env.R2_SECRET_ACCESS_KEY;
  delete process.env.R2_BUCKET_NAME;
});

test('Google OAuth CSP allows auth.wedhubhq.com + brand-new user session-touch bootstraps workspace', async () => {
  // 1. Static guard: vercel.json CSP for review.wedhubhq.com allows auth.wedhubhq.com
  const vercelCfg = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8'));
  const revHeaderBlock = vercelCfg.headers.find(
    (h) => Array.isArray(h.has) && h.has.some((c) => c.type === 'host' && c.value === 'review.wedhubhq.com')
  );
  assert.ok(revHeaderBlock, 'review.wedhubhq.com header block must exist');
  const cspHeader = revHeaderBlock.headers.find((h) => h.key === 'Content-Security-Policy')?.value || '';
  assert.ok(cspHeader.includes('connect-src') && cspHeader.includes('https://auth.wedhubhq.com') && cspHeader.includes('wss://auth.wedhubhq.com'));
  assert.ok(cspHeader.includes('media-src') && cspHeader.includes('https://auth.wedhubhq.com'));

  const apiSrc = fs.readFileSync(path.resolve('src/review/api.js'), 'utf8');
  assert.ok(apiSrc.includes('supabase.auth.setSession'));
  assert.ok(apiSrc.includes("rpc('ensure_my_profile')"));

  // 2. Brand-new authenticated user with zero profile/workspace/customer rows gets bootstrapped cleanly
  world.bootstrapMode = true;
  world.bootstrappedProfiles = [];
  world.bootstrappedWorkspaces = [];
  world.reviewCustomers = [];
  world.musicPlaylists = [];
  world.musicUsage = [];
  world.musicPortals = [];
  world.users['brand-new-oauth'] = {
    id: 'u-brand-new',
    email: 'newfilmmaker@review.test',
    created_at: new Date(Date.now() - 10_000).toISOString(),
    user_metadata: { full_name: 'New Filmmaker' }
  };

  const res = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', { token: 'brand-new-oauth' })
  );
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.created, true);
  assert.equal(body.bootstrappedWorkspace, true);
  assert.equal(body.workspaceId, '22222222-2222-4222-8222-000000000641');
  assert.equal(body.customer.first_registered_site, 'review');
  assert.equal(world.bootstrappedWorkspaces.length, 1);
  assert.equal(world.bootstrappedProfiles.length, 1);
  assert.equal(world.bootstrappedProfiles[0].workspace_id, '22222222-2222-4222-8222-000000000641');

  world.bootstrapMode = false;
  world.bootstrappedProfiles = undefined;
  world.bootstrappedWorkspaces = undefined;
});

test('Review HTML routes prevent 304 stale-CSP caching while keeping Music unchanged', () => {
  const vercelCfg = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8'));
  const reviewHtmlRule = vercelCfg.headers.find((h) => h.source === '/review.html' && !h.has);
  assert.ok(reviewHtmlRule, '/review.html header rule must exist');
  assert.equal(
    reviewHtmlRule.headers.find((h) => h.key === 'Cache-Control')?.value,
    'no-store, max-age=0'
  );

  const reviewSpaRule = vercelCfg.headers.find(
    (h) =>
      Array.isArray(h.has) &&
      h.has.some((c) => c.type === 'host' && c.value === 'review.wedhubhq.com') &&
      h.headers.some((hdr) => hdr.key === 'Cache-Control')
  );
  assert.ok(reviewSpaRule, 'review.wedhubhq.com SPA HTML Cache-Control rule must exist');
  assert.equal(
    reviewSpaRule.headers.find((h) => h.key === 'Cache-Control')?.value,
    'no-store, max-age=0'
  );

  const rootRule = vercelCfg.headers.find((h) => h.source === '/' && !h.has);
  assert.equal(
    rootRule?.headers.find((h) => h.key === 'Cache-Control')?.value,
    'public, max-age=0, must-revalidate'
  );
  const indexRule = vercelCfg.headers.find((h) => h.source === '/index.html' && !h.has);
  assert.equal(
    indexRule?.headers.find((h) => h.key === 'Cache-Control')?.value,
    'public, max-age=0, must-revalidate'
  );

  const revCspBlock = vercelCfg.headers.find(
    (h) =>
      Array.isArray(h.has) &&
      h.has.some((c) => c.type === 'host' && c.value === 'review.wedhubhq.com') &&
      h.headers.some((hdr) => hdr.key === 'Content-Security-Policy')
  );
  const cspHeader = revCspBlock?.headers.find((h) => h.key === 'Content-Security-Policy')?.value || '';
  assert.ok(cspHeader.includes('connect-src'));
  assert.ok(cspHeader.includes('https://auth.wedhubhq.com'));
  assert.ok(cspHeader.includes('wss://auth.wedhubhq.com'));

  const reviewHtml = fs.readFileSync(path.resolve('review.html'), 'utf8');
  assert.equal(/http-equiv=["']Content-Security-Policy["']/i.test(reviewHtml), false);
});

test('Review coupon decouples Studio Pro plan display and Client/Couple creation from Music individual_free', async () => {
  const UID_OWN = '10000000-0000-4000-8000-000000000901';
  const UID_ED = '10000000-0000-4000-8000-000000000902';
  const WS_FREE = '20000000-0000-4000-8000-000000000901';

  world.wsOwnerId = UID_OWN;
  world.workspace = {
    id: WS_FREE,
    name: 'Vedhas Films',
    owner_id: UID_OWN,
    plan: 'individual_free',
    plan_status: 'active',
    plan_expires_at: null
  };
  world.users['rev-coupon-own'] = { id: UID_OWN, email: 'owner@vedhas.test' };
  world.users['rev-coupon-ed'] = { id: UID_ED, email: 'editor@vedhas.test' };
  world.roles[UID_OWN] = 'individual_editor';
  world.roles[UID_ED] = 'studio_editor';
  world.teamProfiles = [
    { id: UID_OWN, name: 'Vedhas Owner', email: 'owner@vedhas.test', role: 'individual_editor', workspace_id: WS_FREE },
    { id: UID_ED, name: 'Vedhas Editor', email: 'editor@vedhas.test', role: 'studio_editor', workspace_id: WS_FREE }
  ];
  world.reviewRoles = [];
  world.reviewMemberRoles = [];
  world.clients = [];
  world.couples = [];
  world.reviewCouplePortals = [];
  world.storageObjects = [];
  world.reviewCustomers = [
    {
      id: '77777777-7777-4777-8777-000000000901',
      user_id: UID_OWN,
      email: 'owner@vedhas.test',
      display_name: 'Vedhas Owner',
      status: 'active',
      plan_key: 'freelancer_basic',
      billing_cycle: 'Free',
      beta_end_at: null,
      coupon_code: null
    }
  ];
  world.adminCoupons = [
    {
      id: 'cpn-vedhas-1',
      code: 'TEAMVEDHAS',
      plan_key: 'studio_pro',
      max_redemptions: 5,
      redeemed_count: 0,
      duration_days: 7,
      status: 'active'
    }
  ];
  world.adminCouponRedemptions = [];

  // 1. Redeem Review Studio Pro coupon while Music workspaces.plan === 'individual_free'
  const redRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'rev-coupon-own',
      body: { action: 'redeem_coupon', code: 'TEAMVEDHAS' }
    })
  );
  assert.equal(redRes.status, 200);
  const redJson = await redRes.json();
  assert.equal(redJson.ok, true);
  assert.equal(redJson.customer.plan_key, 'studio_pro');
  assert.equal(redJson.quota.tier, 'pro');
  assert.equal(redJson.quota.planKey, 'studio_pro');
  assert.equal(redJson.quota.planLabel, 'Studio Pro');
  assert.equal(redJson.quota.limitBytes, 100 * 1024 * 1024 * 1024);
  assert.equal(redJson.quota.retentionDays, null);

  // 2. r2_get_storage_usage resolves Studio Pro + 100 GB despite Music individual_free
  const usageRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'rev-coupon-own',
      body: { action: 'r2_get_storage_usage' }
    })
  );
  assert.equal(usageRes.status, 200);
  const usageJson = await usageRes.json();
  assert.equal(usageJson.tier, 'pro');
  assert.equal(usageJson.planKey, 'studio_pro');
  assert.equal(usageJson.planLabel, 'Studio Pro');
  assert.equal(usageJson.limitBytes, 100 * 1024 * 1024 * 1024);

  // 3. Owner creates Client & Couple via Review backend with zero Music plan errors
  const cliRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'rev-coupon-own',
      body: { action: 'create_client', name: 'M-Studios', contactEmail: 'hi@mstudios.test' }
    })
  );
  assert.equal(cliRes.status, 201);
  const cliJson = await cliRes.json();
  assert.equal(cliJson.ok, true);
  assert.equal(cliJson.client.name, 'M-Studios');

  const cpRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'rev-coupon-own',
      body: { action: 'create_couple', clientId: cliJson.client.id, names: 'Asha & Dev', weddingMonth: 'Dec', weddingYear: '2026' }
    })
  );
  assert.equal(cpRes.status, 201);
  const cpJson = await cpRes.json();
  assert.equal(cpJson.ok, true);
  assert.equal(cpJson.couple.names, 'Asha & Dev');

  // 4. Editor without can_manage_clients_deliverables still gets 403 on create_client
  const edRes = await sessionTouchPost(
    req('POST', 'https://r.test/api/review/session-touch', {
      token: 'rev-coupon-ed',
      body: { action: 'create_client', name: 'Forbidden Client' }
    })
  );
  assert.equal(edRes.status, 403);

  // 5. Static isolation guards: sidebar reads getEffectiveReviewPlanKey() and Review API never inserts clients directly
  const appSrc = fs.readFileSync(path.resolve('src/review/app.js'), 'utf8');
  assert.ok(appSrc.includes('getEffectiveReviewPlanKey()'));
  assert.ok(appSrc.includes('rev-sidebar-plan-label'));
  assert.ok(appSrc.includes("isFreeReviewPlan(getEffectiveReviewPlanKey()) ? 'Upgrade Plan' : 'Manage Plan'"));

  const apiSrc = fs.readFileSync(path.resolve('src/review/api.js'), 'utf8');
  assert.ok(apiSrc.includes("postSessionTouchAction('create_client'"));
  assert.equal(/\.from\('clients'\)\s*\.insert\(/.test(apiSrc), false);
});

test('Drive adapter cache-busts stream URLs, recovers mid-playback seek errors, and exposes retryCustomPlayer', async () => {
  const { createDriveAdapter } = await import('../../src/review/playerAdapters/driveAdapter.js');
  const { createHtml5Adapter } = await import('../../src/review/playerAdapters/html5Adapter.js');

  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const createdElements = [];

  const makeMockEl = (tag) => {
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      className: '',
      src: '',
      preload: '',
      playsInline: false,
      title: '',
      allow: '',
      allowFullscreen: false,
      _innerHTML: '',
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(val) {
        this._innerHTML = val;
        if (val === '') this.children = [];
      },
      children: [],
      duration: 120,
      currentTime: 0,
      readyState: 0,
      volume: 1,
      muted: false,
      playbackRate: 1,
      paused: true,
      ended: false,
      error: null,
      setAttribute(k, v) {
        this[k] = v;
      },
      appendChild(child) {
        this.children.push(child);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type) || [];
        listeners.set(type, list.filter((f) => f !== fn));
      },
      emit(type) {
        for (const fn of [...(listeners.get(type) || [])]) fn();
      },
      play() {
        this.paused = false;
        this.emit('play');
        return Promise.resolve();
      },
      pause() {
        this.paused = true;
      },
      removeAttribute(k) {
        delete this[k];
      },
      load() {}
    };
    createdElements.push(el);
    return el;
  };

  globalThis.document = { createElement: (tag) => makeMockEl(tag) };

  try {
    // 1. html5Adapter.seekTo clamps negative and > duration values cleanly
    const hContainer = makeMockEl('div');
    const html5 = createHtml5Adapter({ provider: 'google_drive', embedUrl: '/api/review/drive-stream?id=abc' });
    html5.mount(hContainer);
    const v0 = hContainer.children[0];
    assert.equal(v0.preload, 'metadata');
    assert.equal(html5.seekTo(-10), true);
    assert.equal(v0.currentTime, 0);
    assert.equal(html5.seekTo(999), true);
    assert.equal(v0.currentTime, 120);
    html5.destroy();

    // 2. Mid-playback seek error recovers in-place with fresh cache-busted URL & keeps customChrome=true
    createdElements.length = 0;
    const container = makeMockEl('div');
    const capEvents = [];
    const drive = createDriveAdapter({
      provider: 'google_drive',
      videoId: '1AbCdEfGhIjKlMnOp',
      fallbackEmbedUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/preview'
    });
    drive.mount(container, {
      onCapabilitiesChange: (c) => capEvents.push(c)
    });

    const firstVideo = container.children[0];
    assert.equal(firstVideo.tagName, 'VIDEO');
    assert.equal(firstVideo.preload, 'metadata');
    assert.match(firstVideo.src, /\/api\/review\/drive-stream\?id=1AbCdEfGhIjKlMnOp&t=\d+&a=1$/);

    firstVideo.readyState = 4;
    firstVideo.currentTime = 24;
    firstVideo.emit('loadedmetadata');
    firstVideo.emit('timeupdate');
    firstVideo.error = { code: 2 };
    firstVideo.emit('error');

    await new Promise((r) => setTimeout(r, 320));
    const recoveredVideo = container.children[0];
    assert.equal(recoveredVideo.tagName, 'VIDEO', 'must stay on custom <video>, not fall back to iframe on single seek error');
    assert.notEqual(recoveredVideo.src, firstVideo.src, 'must cache-bust recovery URL');
    assert.match(recoveredVideo.src, /retry=1&t=\d+&a=2$/);
    assert.equal(drive.capabilities.customChrome, true);
    recoveredVideo.emit('loadedmetadata');
    assert.equal(recoveredVideo.currentTime, 24, 'must resume at last clamped seek position');

    // 3. Initial 403 falls back to iframe, and retryCustomPlayer() restores custom <video>
    drive.destroy();
    const headCalls = [];
    globalThis.fetch = async (url, opts = {}) => {
      headCalls.push({ url: String(url), opts });
      return { ok: false, status: 403 };
    };
    const c2 = makeMockEl('div');
    const drive2 = createDriveAdapter({
      provider: 'google_drive',
      videoId: '1AbCdEfGhIjKlMnOp',
      fallbackEmbedUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/preview'
    });
    drive2.mount(c2);
    const vInit = c2.children[0];
    assert.equal(vInit.tagName, 'VIDEO');
    vInit.readyState = 0;
    vInit.emit('error');
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(headCalls.length, 1);
    assert.equal(headCalls[0].opts.method, 'HEAD');
    assert.equal(headCalls[0].opts.cache, 'no-store');
    assert.equal(c2.children[0].tagName, 'IFRAME');
    assert.equal(drive2.capabilities.customChrome, false);

    drive2.retryCustomPlayer();
    assert.equal(c2.children[0].tagName, 'VIDEO');
    assert.equal(drive2.capabilities.customChrome, true);
    assert.match(c2.children[0].src, /retry=1&t=\d+&a=/);
    drive2.destroy();
  } finally {
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
  }
});

test('Drive Proxy Worker + backend drive_stream_url + Review CSP', async () => {
  const {
    extractGoogleDriveFileId,
    signDriveStreamToken,
    buildSignedDriveProxyStreamUrl
  } = await import('../../api/review/_r2Handler.js');
  const workerMod = await import('../../workers/drive-proxy/src/index.js');
  const worker = workerMod.default;

  // 1. Google Drive fileId parsing across standard formats + invalid rejection
  assert.equal(extractGoogleDriveFileId('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view?usp=sharing'), '1AbCdEfGhIjKlMnOpQr');
  assert.equal(extractGoogleDriveFileId('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQr'), '1AbCdEfGhIjKlMnOpQr');
  assert.equal(extractGoogleDriveFileId('https://drive.google.com/uc?id=1AbCdEfGhIjKlMnOpQr&export=download'), '1AbCdEfGhIjKlMnOpQr');
  assert.equal(extractGoogleDriveFileId('1AbCdEfGhIjKlMnOpQr'), '1AbCdEfGhIjKlMnOpQr');
  assert.equal(extractGoogleDriveFileId('https://evil.example.com/file/d/1AbCdEfGhIjKlMnOpQr'), '');
  assert.equal(extractGoogleDriveFileId('not-a-valid-url', { allowBareId: false }), '');
  assert.equal(extractGoogleDriveFileId('bad!'), '');

  // 2. Signed stream token + Worker GET /stream (206 Range, 401 bad/expired, 403 quota_exceeded, 404 not_public)
  const secret = 'test-shared-secret-123456';
  const env = {
    ALLOWED_ORIGIN: 'https://review.wedhubhq.com',
    GOOGLE_DRIVE_API_KEY: 'test-drive-key',
    WORKER_SHARED_SECRET: secret,
    R2_BUCKET: {
      puts: [],
      async put(key, body, opts) {
        this.puts.push({ key, body, opts });
      }
    }
  };

  const validToken = signDriveStreamToken({ fileId: '1AbCdEfGhIjKlMnOpQr', secret, ttlSeconds: 300 });
  assert.ok(validToken.includes('.'));
  const expiredToken = signDriveStreamToken({
    fileId: '1AbCdEfGhIjKlMnOpQr',
    secret,
    ttlSeconds: 60,
    nowSec: Math.floor(Date.now() / 1000) - 600
  });

  const badTokRes = await worker.fetch(new Request(`https://proxy.workers.dev/stream?token=${expiredToken}`), env, {}, async () => {
    throw new Error('should not call Drive');
  });
  assert.equal(badTokRes.status, 401);

  const rangeRes = await worker.fetch(
    new Request(`https://proxy.workers.dev/stream?token=${encodeURIComponent(validToken)}`, {
      headers: { Origin: 'https://review.wedhubhq.com', Range: 'bytes=0-15' }
    }),
    env,
    {},
    async (url, opts) => {
      assert.ok(String(url).includes('googleapis.com/drive/v3/files/1AbCdEfGhIjKlMnOpQr?alt=media'));
      assert.equal(opts.headers.Range, 'bytes=0-15');
      return new Response('0123456789abcdef', {
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Range': 'bytes 0-15/100',
          'Content-Length': '16'
        }
      });
    }
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('Access-Control-Allow-Origin'), 'https://review.wedhubhq.com');
  assert.equal(rangeRes.headers.get('Accept-Ranges'), 'bytes');
  assert.equal(rangeRes.headers.get('Content-Range'), 'bytes 0-15/100');

  const quotaErrRes = await worker.fetch(
    new Request(`https://proxy.workers.dev/stream?token=${encodeURIComponent(validToken)}`),
    env,
    {},
    async () =>
      new Response(
        JSON.stringify({ error: { errors: [{ reason: 'downloadQuotaExceeded' }], message: 'Quota exceeded' } }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
  );
  assert.equal(quotaErrRes.status, 403);
  assert.equal((await quotaErrRes.json()).code, 'quota_exceeded');

  const notPubRes = await worker.fetch(
    new Request(`https://proxy.workers.dev/stream?token=${encodeURIComponent(validToken)}`),
    env,
    {},
    async () => new Response(JSON.stringify({ error: { message: 'File not found' } }), { status: 404 })
  );
  assert.equal(notPubRes.status, 404);
  assert.equal((await notPubRes.json()).code, 'not_public');

  // 3. Removed /import* routes return 404 cleanly on the Worker
  const impInit404 = await worker.fetch(
    new Request('https://proxy.workers.dev/import/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    }),
    env
  );
  assert.equal(impInit404.status, 404);
  const impLegacy404 = await worker.fetch(
    new Request('https://proxy.workers.dev/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    }),
    env
  );
  assert.equal(impLegacy404.status, 404);

  // 4. Backend session-touch drive_stream_url check
  const prevEnv = {
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: process.env.R2_BUCKET_NAME,
    DRIVE_PROXY_URL: process.env.DRIVE_PROXY_URL,
    DRIVE_PROXY_SECRET: process.env.DRIVE_PROXY_SECRET
  };
  process.env.R2_ACCOUNT_ID = 'acct-test';
  process.env.R2_ACCESS_KEY_ID = 'ak-test';
  process.env.R2_SECRET_ACCESS_KEY = 'sk-test';
  process.env.R2_BUCKET_NAME = 'bucket-test';
  process.env.DRIVE_PROXY_URL = 'https://wedhub-drive-proxy.example.workers.dev';
  process.env.DRIVE_PROXY_SECRET = secret;

  const UID_OWN = '10000000-0000-4000-8000-000000000951';
  const WS_ID_T = '20000000-0000-4000-8000-000000000951';
  try {
    world.wsOwnerId = UID_OWN;
    world.workspace = { id: WS_ID_T, name: 'Drive Studio', owner_id: UID_OWN, plan: 'individual_free', plan_status: 'active', plan_expires_at: null };
    world.users['dp-own'] = { id: UID_OWN, email: 'own@drive.test' };
    world.roles[UID_OWN] = 'individual_editor';
    world.teamProfiles = [
      { id: UID_OWN, name: 'Owner', email: 'own@drive.test', role: 'individual_editor', workspace_id: WS_ID_T }
    ];

    const sUrlRes = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'dp-own',
        body: { action: 'drive_stream_url', driveUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view' }
      })
    );
    assert.equal(sUrlRes.status, 200);
    const sUrlJson = await sUrlRes.json();
    assert.equal(sUrlJson.configured, true);
    assert.ok(sUrlJson.url.startsWith('https://wedhub-drive-proxy.example.workers.dev/stream?token='));
    assert.ok(buildSignedDriveProxyStreamUrl('1AbCdEfGhIjKlMnOpQr').includes('/stream?token='));

    // 5. vercel.json Review CSP allows Worker origins without affecting Music
    const vercelCfg = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8'));
    const revCspBlock = vercelCfg.headers.find(
      (h) =>
        Array.isArray(h.has) &&
        h.has.some((c) => c.type === 'host' && c.value === 'review.wedhubhq.com') &&
        h.headers.some((hdr) => hdr.key === 'Content-Security-Policy')
    );
    const cspHeader = revCspBlock?.headers.find((h) => h.key === 'Content-Security-Policy')?.value || '';
    assert.ok(cspHeader.includes('media-src') && cspHeader.includes('https://*.workers.dev'));
    assert.ok(cspHeader.includes('connect-src') && cspHeader.includes('https://*.workers.dev'));

    // 6. Worker bounded range rewriting + 403 rate-limit retry -> 206
    const { normalizeBoundedRange, fetchDriveWithRetry } = workerMod;
    assert.equal(normalizeBoundedRange(''), 'bytes=0-8388607');
    assert.equal(normalizeBoundedRange('bytes=0-'), 'bytes=0-8388607');
    assert.equal(normalizeBoundedRange('bytes=16777216-'), 'bytes=16777216-25165823');
    assert.equal(normalizeBoundedRange('bytes=0-104857600'), 'bytes=0-8388607');
    assert.equal(normalizeBoundedRange('bytes=0-1023'), 'bytes=0-1023');
    assert.equal(normalizeBoundedRange('bytes=-512'), 'bytes=-512');

    let retryCalls = 0;
    const retryRes = await worker.fetch(
      new Request(`https://proxy.workers.dev/stream?token=${encodeURIComponent(validToken)}`, {
        headers: { Origin: 'https://review.wedhubhq.com', Range: 'bytes=0-' }
      }),
      env,
      {},
      async (_url, opts) => {
        retryCalls += 1;
        assert.equal(opts.headers.Range, 'bytes=0-8388607');
        if (retryCalls === 1) {
          return new Response(
            JSON.stringify({ error: { errors: [{ reason: 'quotaExceeded' }], message: 'Rate limited' } }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('chunk-ok', {
          status: 206,
          headers: {
            'Content-Type': 'video/mp4',
            'Content-Range': 'bytes 0-7/100',
            'Content-Length': '8'
          }
        });
      }
    );
    assert.equal(retryRes.status, 206);
    assert.equal(retryCalls, 2);
    assert.equal(retryRes.headers.get('Content-Range'), 'bytes 0-7/100');

    // fetchDriveWithRetry stops immediately on non-retryable 404
    let missCalls = 0;
    const missRes = await fetchDriveWithRetry(
      'https://www.googleapis.com/drive/v3/files/x',
      {},
      async () => {
        missCalls += 1;
        return new Response(JSON.stringify({ error: { message: 'Not found' } }), { status: 404 });
      },
      4
    );
    assert.equal(missRes.res, null);
    assert.equal(missRes.error.code, 'not_public');
    assert.equal(missCalls, 1);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('Studio team invites: email dispatch, duplicate guards, resend, revoke, remove member, accept & token privacy', async () => {
  const WS_INV = '20000000-0000-4000-8000-000000000971';
  const UID_OWN = '10000000-0000-4000-8000-000000000971';
  const UID_ED = '10000000-0000-4000-8000-000000000972';
  const UID_NEW = '10000000-0000-4000-8000-000000000973';
  const ROLE_OWN = '30000000-0000-4000-8000-000000000971';
  const ROLE_ED = '30000000-0000-4000-8000-000000000972';

  const origFetch = globalThis.fetch;
  const mailCalls = [];
  const acceptCalls = [];

  world.users['inv-own'] = { id: UID_OWN, email: 'owner@inv.test' };
  world.users['inv-ed'] = { id: UID_ED, email: 'editor@inv.test' };
  world.users['inv-new'] = { id: UID_NEW, email: 'maya@inv.test' };
  world.roles[UID_OWN] = 'studio_admin';
  world.roles[UID_ED] = 'studio_editor';
  world.roles[UID_NEW] = 'studio_editor';
  world.wsOwnerId = UID_OWN;
  world.wsName = 'Vedhas Review Studio';
  world.teamProfiles = [
    { id: UID_OWN, name: 'Paritosh', email: 'owner@inv.test', role: 'studio_admin', workspace_id: WS_INV, created_at: '2026-01-01T00:00:00Z' },
    { id: UID_ED, name: 'Riya', email: 'editor@inv.test', role: 'studio_editor', workspace_id: WS_INV, created_at: '2026-01-02T00:00:00Z' }
  ];
  world.reviewRoles = [
    {
      id: ROLE_OWN,
      workspace_id: WS_INV,
      name: 'Studio Owner',
      slug: 'owner',
      is_system_owner: true,
      is_default: true,
      permissions: {
        can_upload_cuts: true,
        can_internal_notes: true,
        can_approve_for_couple: true,
        can_manage_links_pins: true,
        can_manage_clients_deliverables: true,
        can_delete_content: true,
        can_manage_team_roles: true
      }
    },
    { id: 'rr-cd', workspace_id: WS_INV, name: 'CD', slug: 'creative_director', is_system_owner: false, is_default: true, permissions: { can_manage_team_roles: false } },
    { id: 'rr-pm', workspace_id: WS_INV, name: 'PM', slug: 'project_manager', is_system_owner: false, is_default: true, permissions: { can_manage_team_roles: false } },
    {
      id: ROLE_ED,
      workspace_id: WS_INV,
      name: 'Editor',
      slug: 'editor',
      is_system_owner: false,
      is_default: true,
      permissions: {
        can_upload_cuts: true,
        can_internal_notes: true,
        can_approve_for_couple: false,
        can_manage_links_pins: false,
        can_manage_clients_deliverables: false,
        can_delete_content: false,
        can_manage_team_roles: false
      }
    }
  ];
  world.reviewMemberRoles = [
    { id: 'mr-own', workspace_id: WS_INV, user_id: UID_OWN, role_id: ROLE_OWN },
    { id: 'mr-ed', workspace_id: WS_INV, user_id: UID_ED, role_id: ROLE_ED }
  ];
  world.invites = [];

  try {
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = (opts.method || 'GET').toUpperCase();
      if (u.endsWith('/functions/v1/review-send-invite')) {
        mailCalls.push({ auth: opts.headers?.Authorization, body: JSON.parse(opts.body) });
        return json({ ok: true, sent: true, emailError: '' });
      }
      if (u.endsWith('/rest/v1/rpc/accept_invite')) {
        const parsed = JSON.parse(opts.body);
        acceptCalls.push(parsed);
        const target = world.invites.find((i) => i.token === parsed.p_token);
        if (!target) return json({ error: 'Invite link not found.' });
        target.accepted_at = new Date().toISOString();
        world.teamProfiles.push({ id: UID_NEW, name: 'Maya', email: 'maya@inv.test', role: 'studio_editor', workspace_id: WS_INV });
        return json({ ok: true, role: 'studio_editor', studioName: 'Vedhas Review Studio' });
      }
      if (u.includes('/rest/v1/invites')) {
        if (method === 'POST') {
          const row = JSON.parse(opts.body);
          const created = {
            id: `66666666-2222-4222-8222-${String(world.invites.length + 1).padStart(12, '0')}`,
            created_at: new Date().toISOString(),
            accepted_at: null,
            ...row
          };
          world.invites.unshift(created);
          return json([created], 201);
        }
        if (method === 'PATCH') {
          const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
          const patch = JSON.parse(opts.body);
          world.invites = world.invites.map((i) =>
            idMatch && i.id === decodeURIComponent(idMatch[1]) ? { ...i, ...patch } : i
          );
          return json(world.invites.filter((i) => idMatch && i.id === decodeURIComponent(idMatch[1])));
        }
        if (method === 'DELETE') {
          const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
          const emailMatch = u.match(/[?&]invited_email=ilike\.([^&]+)/);
          const removed = world.invites.filter((i) => {
            if (idMatch) return i.id === decodeURIComponent(idMatch[1]);
            if (emailMatch) return String(i.invited_email || '').toLowerCase() === decodeURIComponent(emailMatch[1]).toLowerCase();
            return false;
          });
          world.invites = world.invites.filter((i) => !removed.includes(i));
          return json(removed);
        }
        let rows = world.invites.filter((i) => !u.includes('accepted_at=is.null') || !i.accepted_at);
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const tokMatch = u.match(/[?&]token=eq\.([^&]+)/);
        const emailMatch = u.match(/[?&]invited_email=ilike\.([^&]+)/);
        if (idMatch) rows = rows.filter((i) => i.id === decodeURIComponent(idMatch[1]));
        if (tokMatch) rows = rows.filter((i) => i.token === decodeURIComponent(tokMatch[1]));
        if (emailMatch) rows = rows.filter((i) => String(i.invited_email || '').toLowerCase() === decodeURIComponent(emailMatch[1]).toLowerCase());
        return json(rows);
      }
      if (u.includes('/rest/v1/review_member_roles') && method === 'DELETE') {
        const uMatch = u.match(/[?&]user_id=eq\.([^&]+)/);
        if (uMatch) {
          world.reviewMemberRoles = world.reviewMemberRoles.filter((m) => m.user_id !== decodeURIComponent(uMatch[1]));
        }
        return json([]);
      }
      if (u.includes('/rest/v1/workspaces?owner_id=eq.') && method === 'GET') {
        return json([]);
      }
      if (u.includes('/rest/v1/workspaces') && method === 'POST') {
        const row = JSON.parse(opts.body);
        return json([{ id: '20000000-0000-4000-8000-000000000999', ...row }], 201);
      }
      if (u.includes('/rest/v1/profiles?') && method === 'GET' && u.includes('email=ilike.')) {
        const emailMatch = u.match(/[?&]email=ilike\.([^&]+)/);
        const targetEmail = emailMatch ? decodeURIComponent(emailMatch[1]).toLowerCase() : '';
        return json(world.teamProfiles.filter((p) => p.workspace_id === WS_INV && p.email.toLowerCase() === targetEmail));
      }
      if (u.includes('/rest/v1/profiles?') && method === 'GET' && u.includes('select=workspace_id')) {
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const targetId = idMatch ? decodeURIComponent(idMatch[1]) : '';
        return json(world.teamProfiles.filter((p) => p.id === targetId));
      }
      if (u.includes('/rest/v1/profiles?') && method === 'PATCH') {
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const patch = JSON.parse(opts.body);
        const targetId = idMatch ? decodeURIComponent(idMatch[1]) : '';
        world.teamProfiles = world.teamProfiles.map((p) => (p.id === targetId ? { ...p, ...patch } : p));
        return json(world.teamProfiles.filter((p) => p.id === targetId));
      }
      return origFetch(url, opts);
    };

    // 1. Invite member -> calls review-send-invite Edge Function with caller JWT
    const invRes = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-own',
        body: { action: 'invite_team_member', name: 'Maya', email: 'maya@inv.test' }
      })
    );
    assert.equal(invRes.status, 201);
    const invJson = await invRes.json();
    assert.equal(invJson.ok, true);
    assert.equal(invJson.sent, true);
    assert.ok(invJson.inviteUrl.startsWith('https://review.wedhubhq.com/?invite='));
    assert.equal(mailCalls.length, 1);
    assert.equal(mailCalls[0].auth, 'Bearer inv-own');
    assert.equal(mailCalls[0].body.inviteId, invJson.invite.id);

    // 2. Duplicate pending invite & existing member -> 409
    const dupInvRes = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-own',
        body: { action: 'invite_team_member', name: 'Maya', email: 'maya@inv.test' }
      })
    );
    assert.equal(dupInvRes.status, 409);
    const dupMemRes = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-own',
        body: { action: 'invite_team_member', name: 'Riya', email: 'editor@inv.test' }
      })
    );
    assert.equal(dupMemRes.status, 409);

    // 3. list_team_and_roles exposes inviteUrl to manager, hides from non-manager
    const ownList = await (
      await sessionTouchPost(
        req('POST', 'https://r.test/api/review/session-touch', {
          token: 'inv-own',
          body: { action: 'list_team_and_roles' }
        })
      )
    ).json();
    assert.ok(ownList.invites[0].inviteUrl.includes('https://review.wedhubhq.com/?invite='));
    assert.equal(ownList.invites[0].token, undefined);

    const edList = await (
      await sessionTouchPost(
        req('POST', 'https://r.test/api/review/session-touch', {
          token: 'inv-ed',
          body: { action: 'list_team_and_roles' }
        })
      )
    ).json();
    assert.equal(edList.invites[0].inviteUrl, undefined);
    assert.equal(edList.invites[0].token, undefined);

    // 4. Resend invite -> 403 for Editor, 200 for Owner (calls mailer again)
    const edResend = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-ed',
        body: { action: 'resend_team_invite', inviteId: invJson.invite.id }
      })
    );
    assert.equal(edResend.status, 403);

    const ownResend = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-own',
        body: { action: 'resend_team_invite', inviteId: invJson.invite.id }
      })
    );
    assert.equal(ownResend.status, 200);
    assert.equal((await ownResend.json()).sent, true);
    assert.equal(mailCalls.length, 2);

    // 5. Accept invite -> calls accept_invite RPC & assigns Editor role
    const invToken = world.invites[0].token;
    const accRes = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-new',
        body: { action: 'accept_team_invite', token: invToken }
      })
    );
    assert.equal(accRes.status, 200);
    const accJson = await accRes.json();
    assert.equal(accJson.ok, true);
    assert.equal(accJson.studioName, 'Vedhas Review Studio');
    assert.equal(acceptCalls.length, 1);
    assert.ok(world.reviewMemberRoles.some((m) => m.user_id === UID_NEW && m.role_id === ROLE_ED));

    // 6. Revoke pending invite -> 403 Editor, 200 Owner removes invite
    const tempInv = {
      id: '66666666-2222-4222-8222-000000000099',
      studio_id: WS_INV,
      token: 'tok-revoke-999999',
      invited_name: 'Temp',
      invited_email: 'temp@inv.test',
      role: 'studio_editor',
      accepted_at: null
    };
    world.invites.push(tempInv);
    const edRevoke = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-ed',
        body: { action: 'revoke_team_invite', inviteId: tempInv.id }
      })
    );
    assert.equal(edRevoke.status, 403);
    const ownRevoke = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-own',
        body: { action: 'revoke_team_invite', inviteId: tempInv.id }
      })
    );
    assert.equal(ownRevoke.status, 200);
    assert.equal(world.invites.some((i) => i.id === tempInv.id), false);

    // 7. Remove member guards: non-manager 403, owner 400, self 400, non-owner 200 detaches workspace
    const edRem = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-ed',
        body: { action: 'remove_team_member', userId: UID_NEW }
      })
    );
    assert.equal(edRem.status, 403);

    const remOwner = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-own',
        body: { action: 'remove_team_member', userId: UID_OWN }
      })
    );
    assert.equal(remOwner.status, 400);

    const remOk = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'inv-own',
        body: { action: 'remove_team_member', userId: UID_ED }
      })
    );
    assert.equal(remOk.status, 200);
    assert.equal(world.reviewMemberRoles.some((m) => m.user_id === UID_ED), false);
    const detachedProf = world.teamProfiles.find((p) => p.id === UID_ED);
    assert.equal(detachedProf.workspace_id, '20000000-0000-4000-8000-000000000999');
    assert.equal(detachedProf.role, 'individual_editor');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('review-send-invite HTML template matches dark mode Music layout with #FAC741 & escapes XSS', async () => {
  const rawTs = fs.readFileSync(new URL('../../supabase/functions/review-send-invite/index.ts', import.meta.url), 'utf8');
  const withoutImport = rawTs.replace(/^import \{ createClient \} from .*$/m, 'const createClient = () => { throw new Error("unused"); };');
  const jsCode = stripTypeScriptTypes(withoutImport);
  const tmpFile = path.join(os.tmpdir(), `review-send-invite-test-${Date.now()}.mjs`);
  fs.writeFileSync(tmpFile, jsCode, 'utf8');
  try {
    const { buildReviewInviteEmailHtml } = await import(pathToFileURL(tmpFile).href);
    const inviteUrl = 'https://review.wedhubhq.com/?invite=tok_abc123def456';
    const html = buildReviewInviteEmailHtml({
      workspaceName: 'Vedhas <script>alert(1)</script>',
      inviteeName: 'Maya',
      inviteeEmail: 'maya@studio.com',
      roleLabel: 'Editor',
      inviteUrl
    });

    assert.ok(html.includes('background-color:#0B0B0B'));
    assert.ok(html.includes('background-color:#141414'));
    assert.ok(html.includes('border:1px solid #262626'));
    assert.ok(html.includes('https://review.wedhubhq.com/assets/review-logo-white.png'));
    assert.ok(html.includes("You're invited to WedHub Review"));
    assert.ok(html.includes('background-color:#1E1A0F'));
    assert.ok(html.includes('background-color:#FAC741'));
    assert.ok(html.includes(`href="${inviteUrl}"`));
    assert.ok(html.includes('Accept Invite &amp; Sign In &rarr;'));
    assert.ok(html.includes('maya&#8203;@studio.com'));
    assert.ok(html.includes('WedHub Review &middot; Timecoded film review for wedding filmmakers'));
    assert.equal(/wedhub\s+music/i.test(html), false);
    assert.equal(html.includes('<script>'), false);
    assert.ok(html.includes('&lt;script&gt;'));

    // Ensure raw ?invite= URL only appears inside href="..." and never as visible body text
    const hrefMatches = html.match(/href="https:\/\/review\.wedhubhq\.com\/\?invite=[^"]+"/g) || [];
    const totalMatches = html.match(/\?invite=/g) || [];
    assert.equal(hrefMatches.length, 1);
    assert.equal(totalMatches.length, 1);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});

test('Studio invite acceptance guards: studio_owner_conflict, already_in_studio, Individual Pro confirm & refund flag, free & idempotent', async () => {
  const WS_INVITING = '20000000-0000-4000-8000-000000000801';
  const WS_OTHER_STUDIO = '20000000-0000-4000-8000-000000000802';
  const WS_IND_PRO = '20000000-0000-4000-8000-000000000803';
  const WS_OTHER_MEMBER = '20000000-0000-4000-8000-000000000804';
  const WS_FREE_OWN = '20000000-0000-4000-8000-000000000805';

  const UID_STUDIO_OWNER = '10000000-0000-4000-8000-000000000801';
  const UID_OTHER_MEMBER = '10000000-0000-4000-8000-000000000802';
  const UID_IND_PRO = '10000000-0000-4000-8000-000000000803';
  const UID_FREE = '10000000-0000-4000-8000-000000000804';
  const UID_ALREADY_SAME = '10000000-0000-4000-8000-000000000805';
  const UID_REV_STUDIO_PRO = '10000000-0000-4000-8000-000000000806';
  const WS_REV_STUDIO_PRO = '20000000-0000-4000-8000-000000000806';

  world.users['g-owner'] = { id: UID_STUDIO_OWNER, email: 'studioowner@test.local' };
  world.users['g-revowner'] = { id: UID_REV_STUDIO_PRO, email: 'revowner@test.local' };
  world.users['g-member'] = { id: UID_OTHER_MEMBER, email: 'member@test.local' };
  world.users['g-pro'] = { id: UID_IND_PRO, email: 'pro@test.local' };
  world.users['g-free'] = { id: UID_FREE, email: 'free@test.local' };
  world.users['g-same'] = { id: UID_ALREADY_SAME, email: 'same@test.local' };

  const profilesMap = new Map([
    [UID_STUDIO_OWNER, { id: UID_STUDIO_OWNER, email: 'studioowner@test.local', name: 'Owner One', role: 'studio_admin', plan: 'studio_paid', workspace_id: WS_OTHER_STUDIO }],
    [UID_REV_STUDIO_PRO, { id: UID_REV_STUDIO_PRO, email: 'revowner@test.local', name: 'Rev Pro Owner', role: 'individual_editor', plan: 'individual_free', workspace_id: WS_REV_STUDIO_PRO }],
    [UID_OTHER_MEMBER, { id: UID_OTHER_MEMBER, email: 'member@test.local', name: 'Member One', role: 'studio_editor', plan: 'studio_paid', workspace_id: WS_OTHER_MEMBER }],
    [UID_IND_PRO, { id: UID_IND_PRO, email: 'pro@test.local', name: 'Ind Pro', role: 'individual_editor', plan: 'individual_paid', workspace_id: WS_IND_PRO }],
    [UID_FREE, { id: UID_FREE, email: 'free@test.local', name: 'Free User', role: 'individual_editor', plan: 'individual_free', workspace_id: WS_FREE_OWN }],
    [UID_ALREADY_SAME, { id: UID_ALREADY_SAME, email: 'same@test.local', name: 'Already Same', role: 'studio_editor', plan: 'studio_paid', workspace_id: WS_INVITING }]
  ]);

  const workspaces = [
    { id: WS_INVITING, name: 'Inviting Studio', kind: 'studio', plan: 'studio_paid', plan_status: 'active', plan_expires_at: null, owner_id: 'owner-of-inviting' },
    { id: WS_OTHER_STUDIO, name: 'My Own Studio', kind: 'studio', plan: 'studio_paid', plan_status: 'active', plan_expires_at: null, owner_id: UID_STUDIO_OWNER },
    { id: WS_REV_STUDIO_PRO, name: 'Coupon Studio', kind: 'individual', plan: 'individual_free', plan_status: 'active', plan_expires_at: null, owner_id: UID_REV_STUDIO_PRO },
    { id: WS_OTHER_MEMBER, name: 'Other Team Studio', kind: 'studio', plan: 'studio_paid', plan_status: 'active', plan_expires_at: null, owner_id: 'someone-else' },
    { id: WS_IND_PRO, name: 'Ind Pro WS', kind: 'individual', plan: 'individual_paid', plan_status: 'active', plan_expires_at: null, owner_id: UID_IND_PRO },
    { id: WS_FREE_OWN, name: 'Free WS', kind: 'individual', plan: 'individual_free', plan_status: 'active', plan_expires_at: null, owner_id: UID_FREE }
  ];

  const customers = [
    { id: 'cust-revpro', user_id: UID_REV_STUDIO_PRO, plan_key: 'studio_pro', status: 'active', billing_cycle: 'Beta', beta_end_at: new Date(Date.now() + 86400_000 * 10).toISOString() },
    { id: 'cust-indpro', user_id: UID_IND_PRO, plan_key: 'freelancer_pro', status: 'active', billing_cycle: 'Monthly', beta_end_at: null }
  ];

  const invites = [
    { id: 'inv-1', studio_id: WS_INVITING, token: 'tok_studio_owner_1', role: 'studio_editor', invited_email: 'studioowner@test.local', accepted_at: null, accepted_by: null, expires_at: new Date(Date.now() + 86400_000).toISOString() },
    { id: 'inv-2', studio_id: WS_INVITING, token: 'tok_rev_owner_1', role: 'studio_editor', invited_email: 'revowner@test.local', accepted_at: null, accepted_by: null, expires_at: new Date(Date.now() + 86400_000).toISOString() },
    { id: 'inv-3', studio_id: WS_INVITING, token: 'tok_other_member_1', role: 'studio_editor', invited_email: 'member@test.local', accepted_at: null, accepted_by: null, expires_at: new Date(Date.now() + 86400_000).toISOString() },
    { id: 'inv-4', studio_id: WS_INVITING, token: 'tok_ind_pro_1234', role: 'studio_editor', invited_email: 'pro@test.local', accepted_at: null, accepted_by: null, expires_at: new Date(Date.now() + 86400_000).toISOString() },
    { id: 'inv-5', studio_id: WS_INVITING, token: 'tok_free_user_12', role: 'studio_editor', invited_email: 'free@test.local', accepted_at: null, accepted_by: null, expires_at: new Date(Date.now() + 86400_000).toISOString() },
    { id: 'inv-6', studio_id: WS_INVITING, token: 'tok_already_same', role: 'studio_editor', invited_email: 'same@test.local', accepted_at: null, accepted_by: null, expires_at: new Date(Date.now() + 86400_000).toISOString() }
  ];

  const rpcCalls = [];
  const profilePatches = [];
  const wsPatches = [];
  const customerPatches = [];
  const customerEvents = [];

  world.reviewRoles = [
    { id: 'r-inv-owner', workspace_id: WS_INVITING, name: 'Studio Owner', slug: 'owner', is_system_owner: true, is_default: true, permissions: {} },
    { id: 'r-inv-cd', workspace_id: WS_INVITING, name: 'CD', slug: 'creative_director', is_system_owner: false, is_default: true, permissions: {} },
    { id: 'r-inv-pm', workspace_id: WS_INVITING, name: 'PM', slug: 'project_manager', is_system_owner: false, is_default: true, permissions: {} },
    { id: 'r-inv-ed', workspace_id: WS_INVITING, name: 'Editor', slug: 'editor', is_system_owner: false, is_default: true, permissions: {} }
  ];
  world.reviewMemberRoles = [];

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = (opts.method || 'GET').toUpperCase();

      if (u.endsWith('/rest/v1/rpc/accept_invite')) {
        const body = JSON.parse(opts.body);
        rpcCalls.push(body.p_token);
        const target = invites.find((i) => i.token === body.p_token);
        const userEntry = [...profilesMap.values()].find((p) => p.email === target?.invited_email);
        if (userEntry && target) {
          userEntry.workspace_id = target.studio_id;
          userEntry.role = 'studio_editor';
          target.accepted_at = new Date().toISOString();
          target.accepted_by = userEntry.id;
        }
        return json({ ok: true, role: 'studio_editor', studioName: 'Inviting Studio', cancelledPro: false });
      }
      if (u.includes('/rest/v1/invites')) {
        if (method === 'PATCH') {
          const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
          const patch = JSON.parse(opts.body);
          const row = invites.find((i) => idMatch && i.id === decodeURIComponent(idMatch[1]));
          if (row) Object.assign(row, patch);
          return json(row ? [row] : []);
        }
        const tokMatch = u.match(/[?&]token=eq\.([^&]+)/);
        return json(tokMatch ? invites.filter((i) => i.token === decodeURIComponent(tokMatch[1])) : invites);
      }
      if (u.includes('/rest/v1/profiles?')) {
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const id = idMatch ? decodeURIComponent(idMatch[1]) : '';
        if (method === 'PATCH') {
          const patch = JSON.parse(opts.body);
          profilePatches.push({ id, patch });
          const cur = profilesMap.get(id);
          if (cur) Object.assign(cur, patch);
          return json(cur ? [cur] : []);
        }
        const cur = profilesMap.get(id);
        return json(cur ? [cur] : []);
      }
      if (u.includes('/rest/v1/workspaces?')) {
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        const ownerMatch = u.match(/[?&]owner_id=eq\.([^&]+)/);
        if (method === 'PATCH') {
          const patch = JSON.parse(opts.body);
          const id = idMatch ? decodeURIComponent(idMatch[1]) : '';
          wsPatches.push({ id, patch });
          const cur = workspaces.find((w) => w.id === id);
          if (cur) Object.assign(cur, patch);
          return json(cur ? [cur] : []);
        }
        if (idMatch) return json(workspaces.filter((w) => w.id === decodeURIComponent(idMatch[1])));
        if (ownerMatch) return json(workspaces.filter((w) => w.owner_id === decodeURIComponent(ownerMatch[1])));
        return json(workspaces);
      }
      if (u.includes('/rest/v1/review_customers')) {
        const uidMatch = u.match(/[?&]user_id=eq\.([^&]+)/);
        const idMatch = u.match(/[?&]id=eq\.([^&]+)/);
        if (method === 'PATCH') {
          const patch = JSON.parse(opts.body);
          customerPatches.push({ url: u, patch });
          return json([{ id: 'patched', ...patch }]);
        }
        if (uidMatch) return json(customers.filter((c) => c.user_id === decodeURIComponent(uidMatch[1])));
        if (idMatch) return json(customers.filter((c) => c.id === decodeURIComponent(idMatch[1])));
        return json(customers);
      }
      if (u.includes('/rest/v1/review_customer_events') && method === 'POST') {
        const row = JSON.parse(opts.body);
        customerEvents.push(row);
        return json([row], 201);
      }
      return origFetch(url, opts);
    };

    // Case A1: Active Studio Owner blocked with 409 studio_owner_conflict
    const a1 = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'g-owner',
        body: { action: 'accept_team_invite', token: 'tok_studio_owner_1' }
      })
    );
    assert.equal(a1.status, 409);
    const a1Json = await a1.json();
    assert.equal(a1Json.code, 'studio_owner_conflict');
    assert.match(a1Json.error, /already owns an active Studio workspace/i);

    // Case A2: Owner with active Review Studio Pro coupon blocked with 409 studio_owner_conflict
    const a2 = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'g-revowner',
        body: { action: 'accept_team_invite', token: 'tok_rev_owner_1' }
      })
    );
    assert.equal(a2.status, 409);
    assert.equal((await a2.json()).code, 'studio_owner_conflict');

    // Case B: Non-owner member of another studio blocked with 409 already_in_studio
    const b1 = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'g-member',
        body: { action: 'accept_team_invite', token: 'tok_other_member_1' }
      })
    );
    assert.equal(b1.status, 409);
    const b1Json = await b1.json();
    assert.equal(b1Json.code, 'already_in_studio');
    assert.match(b1Json.error, /already a member of another studio workspace/i);

    // Case C1: Individual Pro without confirm_plan_cancel returns preview, does NOT call accept_invite
    const c1 = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'g-pro',
        body: { action: 'accept_team_invite', token: 'tok_ind_pro_1234' }
      })
    );
    assert.equal(c1.status, 200);
    const c1Json = await c1.json();
    assert.equal(c1Json.ok, false);
    assert.equal(c1Json.requiresConfirmation, true);
    assert.equal(c1Json.code, 'confirm_plan_cancel');
    assert.match(c1Json.message, /manual pro-rata refund/i);
    assert.equal(rpcCalls.length, 0);

    // Case C2: Individual Pro WITH confirm_plan_cancel: true accepts & flags manual refund
    const c2 = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'g-pro',
        body: { action: 'accept_team_invite', token: 'tok_ind_pro_1234', confirm_plan_cancel: true }
      })
    );
    assert.equal(c2.status, 200);
    const c2Json = await c2.json();
    assert.equal(c2Json.ok, true);
    assert.equal(c2Json.cancelledPro, true);
    assert.equal(c2Json.pendingManualRefund, true);
    assert.equal(rpcCalls[0], 'tok_ind_pro_1234');
    const proPatch = profilePatches.find((p) => p.id === UID_IND_PRO)?.patch;
    assert.equal(proPatch?.previous_plan, 'individual_paid');
    assert.equal(proPatch?.pending_manual_refund, true);
    assert.ok(proPatch?.cancelled_pro_at);
    assert.equal(wsPatches.find((w) => w.id === WS_IND_PRO)?.patch?.plan, 'individual_free');
    assert.equal(customerEvents.length, 1);
    assert.equal(customerEvents[0].event_type, 'manual_refund_flagged');
    assert.ok(customerPatches.some((p) => p.patch.plan_key === 'freelancer_basic'));

    // Case D1: Normal free user accepts immediately
    const d1 = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'g-free',
        body: { action: 'accept_team_invite', token: 'tok_free_user_12' }
      })
    );
    assert.equal(d1.status, 200);
    const d1Json = await d1.json();
    assert.equal(d1Json.ok, true);
    assert.equal(d1Json.cancelledPro, false);
    assert.equal(rpcCalls[1], 'tok_free_user_12');

    // Case D2: Already in same inviting workspace succeeds idempotently without re-calling RPC
    const d2 = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'g-same',
        body: { action: 'accept_team_invite', token: 'tok_already_same' }
      })
    );
    assert.equal(d2.status, 200);
    const d2Json = await d2.json();
    assert.equal(d2Json.ok, true);
    assert.equal(d2Json.alreadyMember, true);
    assert.equal(rpcCalls.length, 2);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('edit_comment & delete_comment: author and Studio Owner/Manager allowed (incl. locked EDL imports); non-author Editor blocked 403', async () => {
  const WS_A = '11111111-1111-4111-8111-111111111111';
  const WS_B = '22222222-2222-4222-8222-222222222222';
  const UID_OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const UID_ED1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const UID_ED2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const PROJ_A = '33333333-3333-4333-8333-333333333333';
  const CMT_LOCKED_ED1 = '44444444-4444-4444-8444-444444444444';
  const CMT_REPLY_ED1 = '55555555-5555-4555-8555-555555555555';
  const CMT_WS_B = '66666666-6666-4666-8666-666666666666';

  const profiles = {
    [UID_OWNER]: { id: UID_OWNER, email: 'owner@studio.com', name: 'Paritosh', role: 'studio_admin', workspace_id: WS_A },
    [UID_ED1]: { id: UID_ED1, email: 'mayur.a.teamvedhas@gmail.com', name: 'Mayur Ambekar', role: 'studio_editor', workspace_id: WS_A },
    [UID_ED2]: { id: UID_ED2, email: 'other@studio.com', name: 'Rohan Editor', role: 'studio_editor', workspace_id: WS_A }
  };
  const tokens = {
    'tok-owner': { id: UID_OWNER, email: 'owner@studio.com', email_confirmed_at: '2026-01-01T00:00:00Z' },
    'tok-ed1': { id: UID_ED1, email: 'mayur.a.teamvedhas@gmail.com', email_confirmed_at: '2026-01-01T00:00:00Z' },
    'tok-ed2': { id: UID_ED2, email: 'other@studio.com', email_confirmed_at: '2026-01-01T00:00:00Z' }
  };
  const roles = [
    { id: '77777777-7777-4777-8777-777777777771', workspace_id: WS_A, name: 'Studio Owner', slug: 'owner', is_system_owner: true, is_default: true, permissions: { can_manage_team_roles: true, can_delete_content: true } },
    { id: '77777777-7777-4777-8777-777777777772', workspace_id: WS_A, name: 'Creative Director', slug: 'creative_director', is_system_owner: false, is_default: true, permissions: { can_approve_for_couple: true } },
    { id: '77777777-7777-4777-8777-777777777773', workspace_id: WS_A, name: 'Project Manager', slug: 'project_manager', is_system_owner: false, is_default: true, permissions: { can_manage_clients_deliverables: true } },
    { id: '77777777-7777-4777-8777-777777777774', workspace_id: WS_A, name: 'Editor', slug: 'editor', is_system_owner: false, is_default: true, permissions: { can_upload_cuts: true, can_internal_notes: true } }
  ];
  let comments = [
    { id: CMT_LOCKED_ED1, workspace_id: WS_A, project_id: PROJ_A, version_id: '88888888-8888-4888-8888-888888888888', parent_id: null, author_user_id: UID_ED1, author_name: 'Mayur Ambekar', author_type: 'editor_import', body: 'Imported marker', is_locked: true },
    { id: CMT_REPLY_ED1, workspace_id: WS_A, project_id: PROJ_A, version_id: '88888888-8888-4888-8888-888888888888', parent_id: CMT_LOCKED_ED1, author_user_id: UID_ED1, author_name: 'Mayur Ambekar', author_type: 'editor_import', body: 'Imported reply', is_locked: true },
    { id: CMT_WS_B, workspace_id: WS_B, project_id: '99999999-9999-4999-8999-999999999999', version_id: '88888888-8888-4888-8888-888888888889', parent_id: null, author_user_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', author_name: 'Other WS', author_type: 'team', body: 'Foreign note', is_locked: false }
  ];
  const activityRows = [
    { id: 'act-1', workspace_id: WS_A, project_id: PROJ_A, version_id: null, event_type: 'version_uploaded', actor_type: 'studio_member', actor_id: UID_ED1, actor_name: 'mayur.a.teamvedhas', actor_role: 'Editor', metadata: {}, created_at: '2026-12-30T00:00:00Z' }
  ];

  const origFetch = globalThis.fetch;
  const origEnv = { ...process.env };
  process.env.SUPABASE_URL = 'https://mock.supabase.co';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'pub';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'srv';

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();
    const authHeader = new Headers(init.headers || {}).get('authorization') || '';
    const tok = authHeader.replace(/^Bearer\s+/i, '').trim();

    if (u.endsWith('/auth/v1/user')) {
      const user = tokens[tok];
      return user ? new Response(JSON.stringify(user), { status: 200 }) : new Response('{}', { status: 401 });
    }
    if (u.includes('/rest/v1/profiles')) {
      const idM = u.match(/[?&]id=eq\.([^&]+)/);
      if (idM) {
        const p = profiles[decodeURIComponent(idM[1])];
        return new Response(JSON.stringify(p ? [p] : []), { status: 200 });
      }
      if (u.includes('workspace_id=eq.') || u.includes('id=in.(')) {
        return new Response(JSON.stringify(Object.values(profiles)), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (u.includes('/rest/v1/workspaces')) {
      return new Response(JSON.stringify([{ id: WS_A, name: 'Vedhas Studios', owner_id: UID_OWNER }]), { status: 200 });
    }
    if (u.includes('/rest/v1/review_roles')) {
      return new Response(JSON.stringify(roles), { status: 200 });
    }
    if (u.includes('/rest/v1/review_member_roles')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (u.includes('/rest/v1/review_comments')) {
      if (method === 'GET') {
        const idM = u.match(/id=eq\.([^&]+)/);
        const parentM = u.match(/parent_id=eq\.([^&]+)/);
        if (idM) return new Response(JSON.stringify(comments.filter((c) => c.id === decodeURIComponent(idM[1]))), { status: 200 });
        if (parentM) return new Response(JSON.stringify(comments.filter((c) => c.parent_id === decodeURIComponent(parentM[1]))), { status: 200 });
        return new Response(JSON.stringify(comments), { status: 200 });
      }
      if (method === 'PATCH') {
        const idM = u.match(/id=eq\.([^&]+)/);
        const patch = JSON.parse(init.body || '{}');
        const target = comments.find((c) => c.id === decodeURIComponent(idM?.[1] || ''));
        if (target) Object.assign(target, patch);
        return new Response(JSON.stringify(target ? [target] : []), { status: 200 });
      }
      if (method === 'DELETE') {
        const idM = u.match(/id=eq\.([^&]+)/);
        const parentM = u.match(/parent_id=eq\.([^&]+)/);
        if (parentM) comments = comments.filter((c) => c.parent_id !== decodeURIComponent(parentM[1]));
        if (idM) comments = comments.filter((c) => c.id !== decodeURIComponent(idM[1]));
        return new Response(JSON.stringify([]), { status: 200 });
      }
    }
    if (u.includes('/rest/v1/review_activity_log')) {
      return new Response(JSON.stringify(activityRows), { status: 200 });
    }
    if (u.includes('/rest/v1/review_projects') || u.includes('/rest/v1/review_versions') || u.includes('/rest/v1/review_collaborators')) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  try {
    // 1. Author (ED1) can edit their own locked EDL comment
    const ed1Edit = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok-ed1',
        body: { action: 'edit_comment', commentId: CMT_LOCKED_ED1, body: 'Edited by author' }
      })
    );
    assert.equal(ed1Edit.status, 200);
    assert.equal((await ed1Edit.json()).comment.body, 'Edited by author');

    // 2. Non-author regular Editor (ED2) gets 403 editing & deleting ED1's comment/reply
    const ed2Edit = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok-ed2',
        body: { action: 'edit_comment', commentId: CMT_LOCKED_ED1, body: 'Hacked' }
      })
    );
    assert.equal(ed2Edit.status, 403);
    const ed2Del = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok-ed2',
        body: { action: 'delete_comment', commentId: CMT_REPLY_ED1 }
      })
    );
    assert.equal(ed2Del.status, 403);

    // 3. Cross-workspace IDOR blocked (404)
    const idor = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok-owner',
        body: { action: 'edit_comment', commentId: CMT_WS_B, body: 'Cross ws' }
      })
    );
    assert.equal(idor.status, 404);

    // 4. Studio Owner can edit ED1's locked EDL comment and reply
    const ownerEdit = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok-owner',
        body: { action: 'edit_comment', commentId: CMT_REPLY_ED1, body: 'Edited by owner' }
      })
    );
    assert.equal(ownerEdit.status, 200);
    assert.equal((await ownerEdit.json()).comment.body, 'Edited by owner');

    // 5. Studio Owner can delete ED1's locked comment (cascading reply)
    const ownerDel = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok-owner',
        body: { action: 'delete_comment', commentId: CMT_LOCKED_ED1 }
      })
    );
    assert.equal(ownerDel.status, 200);
    assert.equal(comments.filter((c) => c.workspace_id === WS_A).length, 0);

    // 6. get_my_capabilities & list_activity resolve live Global Full Name (not email prefix)
    const capsRes = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok-owner',
        body: { action: 'get_my_capabilities' }
      })
    );
    const capsJson = await capsRes.json();
    assert.equal(capsJson.memberNames[UID_ED1], 'Mayur Ambekar');

    const actRes = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok-owner',
        body: { action: 'list_activity', projectId: PROJ_A }
      })
    );
    const actJson = await actRes.json();
    assert.equal(actJson.events[0].actor_name, 'Mayur Ambekar');
  } finally {
    globalThis.fetch = origFetch;
    process.env = origEnv;
  }
});

test('complete_core_profile: validates inputs, preserves needs_onboarding for Music, and backfills Full Name', async () => {
  const UID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const patches = [];
  const origFetch = globalThis.fetch;
  const origEnv = { ...process.env };
  process.env.SUPABASE_URL = 'https://mock.supabase.co';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'pub';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'srv';

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (u.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({ id: UID, email: 'mayur.a.teamvedhas@gmail.com' }), { status: 200 });
    }
    if (method === 'PATCH') {
      const body = JSON.parse(init.body || '{}');
      patches.push({ url: u, body });
      return new Response(JSON.stringify([{ id: UID, ...body }]), { status: 200 });
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  try {
    // Reject missing terms
    const badTerms = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok',
        body: { action: 'complete_core_profile', name: 'Mayur Ambekar', phone: '+91 9876543210', avatar: { type: 'character', value: 'char-editor' }, termsAccepted: false }
      })
    );
    assert.equal(badTerms.status, 400);

    // Reject email prefix as full name
    const badName = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok',
        body: { action: 'complete_core_profile', name: 'mayur.a.teamvedhas', phone: '+91 9876543210', avatar: { type: 'character', value: 'char-editor' }, termsAccepted: true }
      })
    );
    assert.equal(badName.status, 400);

    // Valid completion saves Core Profile WITHOUT touching needs_onboarding and backfills comments/activity
    const okRes = await sessionTouchPost(
      req('POST', 'https://r.test/api/review/session-touch', {
        token: 'tok',
        body: { action: 'complete_core_profile', name: 'Mayur Ambekar', phone: '+91 9876543210', avatar: { type: 'character', value: 'char-editor' }, termsAccepted: true }
      })
    );
    assert.equal(okRes.status, 200);
    const profPatch = patches.find((p) => p.url.includes('/rest/v1/profiles'));
    assert.equal(profPatch.body.name, 'Mayur Ambekar');
    assert.equal(profPatch.body.phone, '+91 9876543210');
    assert.deepEqual(profPatch.body.avatar, { type: 'character', value: 'char-editor' });
    assert.ok(profPatch.body.terms_accepted_at);
    assert.equal('needs_onboarding' in profPatch.body, false, 'Must not clear needs_onboarding so Music-specific onboarding still runs');
    assert.equal(patches.find((p) => p.url.includes('/rest/v1/review_comments'))?.body?.author_name, 'Mayur Ambekar');
    assert.equal(patches.find((p) => p.url.includes('/rest/v1/review_activity_log'))?.body?.actor_name, 'Mayur Ambekar');
    assert.equal(patches.find((p) => p.url.includes('/rest/v1/review_customers'))?.body?.display_name, 'Mayur Ambekar');
  } finally {
    globalThis.fetch = origFetch;
    process.env = origEnv;
  }
});
