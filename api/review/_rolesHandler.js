import crypto from 'node:crypto';
import { jsonResponse } from '../_lib/curatorAuth.js';
import {
  PLAYBACK_URL_TTL_SECONDS,
  deleteR2ObjectsForKeys,
  deleteR2ObjectsForProject,
  deleteR2ObjectsForVersion,
  resolveWorkspaceQuota,
  signR2GetUrl
} from './_r2Handler.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const CAPABILITY_KEYS = [
  'can_upload_cuts',
  'can_internal_notes',
  'can_approve_for_couple',
  'can_manage_links_pins',
  'can_manage_clients_deliverables',
  'can_delete_content',
  'can_manage_team_roles'
];

export const DEFAULT_ROLE_PRESETS = [
  {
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
  {
    name: 'Creative Director / Senior Editor',
    slug: 'creative_director',
    is_system_owner: false,
    is_default: true,
    permissions: {
      can_upload_cuts: true,
      can_internal_notes: true,
      can_approve_for_couple: true,
      can_manage_links_pins: true,
      can_manage_clients_deliverables: true,
      can_delete_content: false,
      can_manage_team_roles: false
    }
  },
  {
    name: 'Project Manager',
    slug: 'project_manager',
    is_system_owner: false,
    is_default: true,
    permissions: {
      can_upload_cuts: true,
      can_internal_notes: true,
      can_approve_for_couple: true,
      can_manage_links_pins: true,
      can_manage_clients_deliverables: true,
      can_delete_content: false,
      can_manage_team_roles: false
    }
  },
  {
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

const ALLOWED_ACTIVITY_EVENTS = new Set([
  'deliverable_created',
  'deliverable_deleted',
  'version_uploaded',
  'submitted_for_qc',
  'promoted_to_couple_draft',
  'recalled_from_couple',
  'couple_viewed',
  'couple_requested_changes',
  'couple_approved_cut',
  'feedback_closed',
  'feedback_reopened',
  'pin_changed',
  'role_changed',
  'version_deleted',
  'client_deleted',
  'couple_deleted'
]);

const ALLOWED_VERSION_STATUSES = new Set(['pending', 'changes_requested', 'approved']);
const ALLOWED_PROJECT_STATUSES = new Set(['pending', 'in_review', 'changes_requested', 'approved', 'archived']);
const PIN_4_RE = /^\d{4}$/;

function slugifySegment(raw = '') {
  return String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function generateFourDigitPin() {
  return String(crypto.randomInt(1000, 10000));
}

export function isEmailLikeName(name = '', email = '') {
  const clean = String(name || '').trim();
  if (!clean || clean.includes('@')) return true;
  const local = String(email || '').split('@')[0].trim().toLowerCase();
  return Boolean(local && clean.toLowerCase() === local);
}

export function resolveFullName({ profileName = '', invitedName = '', metaName = '', email = '', fallback = 'Team Member' } = {}) {
  for (const cand of [profileName, invitedName, metaName]) {
    if (!isEmailLikeName(cand, email)) return String(cand).trim();
  }
  const cleanProf = String(profileName || '').trim();
  if (cleanProf) return cleanProf;
  const cleanEmail = String(email || '').trim();
  return cleanEmail || fallback;
}

function canModerateWorkspaceComments(caps) {
  return Boolean(
    caps?.isSystemOwner ||
      caps?.permissions?.can_manage_team_roles ||
      caps?.permissions?.can_delete_content ||
      caps?.permissions?.can_manage_clients_deliverables ||
      caps?.profile?.role === 'studio_admin' ||
      caps?.profile?.role === 'wedhub_admin'
  );
}

export const ROLE_ACTIONS = new Set([
  'get_my_capabilities',
  'list_team_and_roles',
  'assign_member_role',
  'save_role',
  'delete_role',
  'invite_team_member',
  'resend_team_invite',
  'revoke_team_invite',
  'remove_team_member',
  'accept_team_invite',
  'create_client',
  'create_couple',
  'delete_couple',
  'delete_client',
  'create_deliverable',
  'add_version',
  'update_deliverable_settings',
  'submit_for_qc',
  'promote_to_couple_draft',
  'recall_from_couple',
  'delete_deliverable',
  'delete_version',
  'edit_comment',
  'delete_comment',
  'resolve_member_names',
  'log_activity',
  'list_activity'
]);

function normalizePermissions(raw = {}) {
  const out = {};
  for (const k of CAPABILITY_KEYS) {
    out[k] = Boolean(raw?.[k]);
  }
  return out;
}

function slugifyRole(name = '') {
  return (
    String(name || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'custom_role'
  );
}

async function restRpc(config, fn, args, adminHeaders) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: adminHeaders(config.serviceKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(args || {})
  }).catch(() => null);
  if (!res || !res.ok) return { ok: false, status: res?.status || 0, data: null };
  return { ok: true, status: res.status, data: await res.json().catch(() => null) };
}

async function restDelete(config, path, adminHeaders) {
  const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    method: 'DELETE',
    headers: adminHeaders(config.serviceKey, { Prefer: 'return=representation' })
  }).catch(() => null);
  const data = res ? await res.json().catch(() => null) : null;
  return { ok: Boolean(res?.ok), status: res?.status || 0, data };
}

async function ensureDefaultRoles(config, workspaceId, helpers) {
  const { restGet, restInsert, adminHeaders } = helpers;
  const existingRes = await restGet(
    config,
    `review_roles?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=id,workspace_id,name,slug,is_system_owner,is_default,project_scope,permissions,created_at,updated_at&order=is_system_owner.desc,is_default.desc,name.asc`
  );
  let roles = Array.isArray(existingRes.data) ? existingRes.data : [];
  if (roles.length >= 4) return roles;

  await restRpc(config, 'seed_default_review_roles', { p_workspace_id: workspaceId }, adminHeaders);

  const reloaded = await restGet(
    config,
    `review_roles?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=id,workspace_id,name,slug,is_system_owner,is_default,project_scope,permissions,created_at,updated_at&order=is_system_owner.desc,is_default.desc,name.asc`
  );
  roles = Array.isArray(reloaded.data) ? reloaded.data : roles;

  // In unit-test mocks without the RPC, insert missing presets via REST
  if (roles.length === 0) {
    for (const preset of DEFAULT_ROLE_PRESETS) {
      const ins = await restInsert(config, 'review_roles', {
        workspace_id: workspaceId,
        name: preset.name,
        slug: preset.slug,
        is_system_owner: preset.is_system_owner,
        is_default: preset.is_default,
        project_scope: 'all_studio',
        permissions: preset.permissions
      });
      if (ins.ok && Array.isArray(ins.data) && ins.data[0]) roles.push(ins.data[0]);
    }
  }
  return roles;
}

export async function resolveMemberCapabilities(config, uid, helpers) {
  const { restGet } = helpers;
  const profRes = await restGet(
    config,
    `profiles?id=eq.${encodeURIComponent(uid)}&select=id,name,email,role,workspace_id&limit=1`
  );
  const prof = Array.isArray(profRes.data) ? profRes.data[0] || null : null;
  if (!prof?.workspace_id) {
    const isAdmin = prof?.role === 'wedhub_admin';
    return {
      ok: true,
      workspaceId: '',
      profile: prof,
      roles: [],
      roleId: '',
      roleName: isAdmin ? 'Studio Owner' : 'Editor',
      isSystemOwner: isAdmin,
      permissions: isAdmin ? { ...DEFAULT_ROLE_PRESETS[0].permissions } : { ...DEFAULT_ROLE_PRESETS[3].permissions }
    };
  }

  const wsId = prof.workspace_id;
  const [wsRes, roles, assignRes] = await Promise.all([
    restGet(config, `workspaces?id=eq.${encodeURIComponent(wsId)}&select=id,name,owner_id&limit=1`),
    ensureDefaultRoles(config, wsId, helpers),
    restGet(
      config,
      `review_member_roles?workspace_id=eq.${encodeURIComponent(wsId)}&user_id=eq.${encodeURIComponent(uid)}&select=id,role_id&limit=1`
    )
  ]);

  const ws = Array.isArray(wsRes.data) ? wsRes.data[0] || null : null;
  const isOwner = Boolean(ws?.owner_id && ws.owner_id === uid);
  const assign = Array.isArray(assignRes.data) ? assignRes.data[0] || null : null;

  // Explicit assignment in review_member_roles always applies for non-owners,
  // even if profiles.role is 'wedhub_admin'. Only fall back when unassigned.
  let role = null;
  if (isOwner) {
    role =
      (assign?.role_id ? roles.find((r) => r.id === assign.role_id) || null : null) ||
      roles.find((r) => r.is_system_owner) ||
      DEFAULT_ROLE_PRESETS[0];
  } else if (assign?.role_id) {
    role = roles.find((r) => r.id === assign.role_id) || null;
  } else if (prof.role === 'wedhub_admin') {
    role = roles.find((r) => r.is_system_owner) || DEFAULT_ROLE_PRESETS[0];
  }
  if (!role) {
    role = roles.find((r) => r.slug === 'editor') || DEFAULT_ROLE_PRESETS[3];
  }

  const permissions = role?.is_system_owner
    ? { ...DEFAULT_ROLE_PRESETS[0].permissions }
    : normalizePermissions(role?.permissions);

  return {
    ok: true,
    workspaceId: wsId,
    workspace: ws,
    profile: prof,
    roles,
    roleId: role?.id || '',
    roleName: role?.name || 'Editor',
    isSystemOwner: Boolean(role?.is_system_owner),
    permissions
  };
}

function countManagers(members, rolesById, wsOwnerId) {
  let count = 0;
  for (const m of members) {
    const r = m.roleId ? rolesById.get(m.roleId) : null;
    const isOwner = wsOwnerId && m.userId === wsOwnerId;
    const canManage = isOwner || Boolean(r?.is_system_owner) || Boolean(r?.permissions?.can_manage_team_roles);
    if (canManage) count += 1;
  }
  return count;
}

export async function appendActivityLog(config, helpers, entry) {
  const needsProject =
    entry?.event_type !== 'client_deleted' &&
    entry?.event_type !== 'couple_deleted' &&
    entry?.event_type !== 'deliverable_deleted';
  if (!entry?.workspace_id || (needsProject && !entry?.project_id) || !ALLOWED_ACTIVITY_EVENTS.has(entry.event_type)) {
    return null;
  }
  const actorName = String(entry.actor_name || 'System').trim().slice(0, 160) || 'System';
  const res = await helpers.restInsert(config, 'review_activity_log', {
    workspace_id: entry.workspace_id,
    project_id: entry.project_id || null,
    version_id: entry.version_id || null,
    event_type: entry.event_type,
    actor_type: entry.actor_type || 'studio_member',
    actor_id: entry.actor_id || null,
    actor_name: actorName,
    actor_role: entry.actor_role ? String(entry.actor_role).slice(0, 80) : null,
    metadata: entry.metadata && typeof entry.metadata === 'object' ? entry.metadata : {}
  });
  return res.ok && Array.isArray(res.data) ? res.data[0] || null : null;
}

async function buildTeamPayload(config, caps, helpers) {
  const { restGet } = helpers;
  const wsId = caps.workspaceId;
  const [membersProfRes, assignRes, invitesRes, acceptedInvitesRes] = await Promise.all([
    restGet(
      config,
      `profiles?workspace_id=eq.${encodeURIComponent(wsId)}&select=id,name,email,role,created_at&order=created_at.asc&limit=200`
    ),
    restGet(
      config,
      `review_member_roles?workspace_id=eq.${encodeURIComponent(wsId)}&select=id,user_id,role_id,created_at&limit=200`
    ),
    restGet(
      config,
      `invites?studio_id=eq.${encodeURIComponent(wsId)}&accepted_at=is.null&select=id,token,invited_name,invited_email,role,created_at,expires_at&order=created_at.desc&limit=100`
    ),
    restGet(
      config,
      `invites?studio_id=eq.${encodeURIComponent(wsId)}&accepted_at=not.is.null&select=invited_name,invited_email,accepted_by&order=accepted_at.desc&limit=200`
    )
  ]);

  const profs = Array.isArray(membersProfRes.data) ? membersProfRes.data : [];
  const assigns = Array.isArray(assignRes.data) ? assignRes.data : [];
  const rawInvites = Array.isArray(invitesRes.data) ? invitesRes.data : [];
  const acceptedInvites = Array.isArray(acceptedInvitesRes.data) ? acceptedInvitesRes.data : [];
  const invitedNameByUser = new Map();
  const invitedNameByEmail = new Map();
  for (const inv of acceptedInvites) {
    const nm = String(inv?.invited_name || '').trim();
    if (!nm) continue;
    if (inv.accepted_by && !invitedNameByUser.has(inv.accepted_by)) invitedNameByUser.set(inv.accepted_by, nm);
    const em = String(inv?.invited_email || '').trim().toLowerCase();
    if (em && !invitedNameByEmail.has(em)) invitedNameByEmail.set(em, nm);
  }
  const canManage = Boolean(caps.permissions?.can_manage_team_roles);
  const invites = rawInvites.map((inv) => {
    const safeInv = {
      id: inv.id,
      invited_name: inv.invited_name,
      invited_email: inv.invited_email,
      role: inv.role,
      created_at: inv.created_at,
      expires_at: inv.expires_at
    };
    if (canManage && inv.token) {
      safeInv.inviteUrl = `https://review.wedhubhq.com/?invite=${encodeURIComponent(inv.token)}`;
    }
    return safeInv;
  });
  const roles = caps.roles || [];
  const rolesById = new Map(roles.map((r) => [r.id, r]));
  const assignByUser = new Map(assigns.map((a) => [a.user_id, a]));
  const ownerRole = roles.find((r) => r.is_system_owner) || null;
  const editorRole = roles.find((r) => r.slug === 'editor') || null;
  const wsOwnerId = caps.workspace?.owner_id || '';

  const members = profs.map((p) => {
    const a = assignByUser.get(p.id);
    const isOwner = Boolean(wsOwnerId && p.id === wsOwnerId);
    const resolvedRole =
      (a?.role_id ? rolesById.get(a.role_id) : null) ||
      (isOwner || p.role === 'wedhub_admin' ? ownerRole : editorRole);
    const invitedNm = invitedNameByUser.get(p.id) || invitedNameByEmail.get(String(p.email || '').trim().toLowerCase()) || '';
    const displayName = resolveFullName({
      profileName: p.name,
      invitedName: invitedNm,
      email: p.email,
      fallback: 'Member'
    });
    return {
      userId: p.id,
      name: displayName,
      email: p.email || '',
      joinedAt: p.created_at || '',
      isWorkspaceOwner: isOwner,
      roleId: resolvedRole?.id || '',
      roleName: resolvedRole?.name || 'Editor',
      isSystemOwner: Boolean(resolvedRole?.is_system_owner),
      permissions: resolvedRole?.is_system_owner
        ? { ...DEFAULT_ROLE_PRESETS[0].permissions }
        : normalizePermissions(resolvedRole?.permissions)
    };
  });

  const assignedCountByRole = new Map();
  for (const m of members) {
    if (m.roleId) assignedCountByRole.set(m.roleId, (assignedCountByRole.get(m.roleId) || 0) + 1);
  }

  return {
    workspaceId: wsId,
    roles: roles.map((r) => ({
      ...r,
      permissions: r.is_system_owner ? { ...DEFAULT_ROLE_PRESETS[0].permissions } : normalizePermissions(r.permissions),
      memberCount: assignedCountByRole.get(r.id) || 0
    })),
    members,
    invites,
    myCapabilities: {
      workspaceId: wsId,
      roleId: caps.roleId,
      roleName: caps.roleName,
      isSystemOwner: caps.isSystemOwner,
      permissions: caps.permissions
    }
  };
}

function escapeLikePattern(value = '') {
  return String(value || '').replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

const INVITE_TOKEN_RE = /^[a-zA-Z0-9_-]{8,128}$/;

async function dispatchReviewInviteEmail({ config, accessToken, inviteId }) {
  if (!config?.supabaseUrl || !config?.publishableKey || !accessToken || !inviteId) {
    return { sent: false, emailError: 'Invite email service is not configured.' };
  }
  try {
    const res = await fetch(`${config.supabaseUrl}/functions/v1/review-send-invite`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        apikey: config.publishableKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ inviteId })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        sent: false,
        emailError: String(data?.emailError || data?.error || `Email service returned HTTP ${res.status}.`)
      };
    }
    return {
      sent: Boolean(data?.sent),
      emailError: String(data?.emailError || data?.error || '')
    };
  } catch {
    return { sent: false, emailError: 'Could not reach invite email service.' };
  }
}

function isActiveStudioWorkspace(ws, excludeWsId, uid, nowMs) {
  if (!ws || ws.id === excludeWsId || ws.owner_id !== uid) return false;
  if (String(ws.plan_status || '').trim().toLowerCase() === 'cancelled') return false;
  if (ws.plan_expires_at && new Date(ws.plan_expires_at).getTime() <= nowMs) return false;
  const plan = String(ws.plan || '').trim().toLowerCase();
  const kind = String(ws.kind || '').trim().toLowerCase();
  return (
    plan === 'studio_paid' ||
    plan === 'studio_pro' ||
    plan === 'studio_trial' ||
    kind === 'studio'
  );
}

function isPaidIndividualPlanKey(raw = '') {
  const k = String(raw || '').trim().toLowerCase();
  return k === 'individual_paid' || k === 'freelancer_pro' || k === 'individual_pro';
}

function isActiveReviewCustomerPlan(cust, targetPlans, nowMs) {
  if (!cust || String(cust.status || 'active').trim().toLowerCase() !== 'active') return false;
  const isBetaExpired =
    String(cust.billing_cycle || '').trim().toLowerCase() === 'beta' &&
    cust.beta_end_at &&
    new Date(cust.beta_end_at).getTime() <= nowMs;
  if (isBetaExpired) return false;
  return targetPlans.has(String(cust.plan_key || '').trim().toLowerCase());
}

export async function handleRoleAction(action, body, auth, config, helpers) {
  const { restGet, restPatch, restInsert, adminHeaders } = helpers;
  const uid = auth.user.id;

  // Allow newly signed-up invitees without a workspace to accept an invite.
  if (action === 'accept_team_invite') {
    const token = String(body?.token || '').trim();
    if (!INVITE_TOKEN_RE.test(token)) {
      return jsonResponse({ ok: false, error: 'Invalid invite token.' }, 400);
    }

    const invRes = await restGet(
      config,
      `invites?token=eq.${encodeURIComponent(token)}&select=id,studio_id,token,role,invited_name,invited_email,accepted_at,accepted_by,expires_at&limit=1`
    );
    const inv = Array.isArray(invRes.data) ? invRes.data[0] || null : null;
    if (!inv) {
      return jsonResponse({ ok: false, code: 'invite_not_found', error: 'Invite link not found.' }, 404);
    }
    if (inv.accepted_at && inv.accepted_by && inv.accepted_by !== uid) {
      return jsonResponse(
        { ok: false, code: 'invite_claimed', error: 'This invite link has already been claimed.' },
        409
      );
    }
    const nowMs = Date.now();
    if (inv.expires_at && new Date(inv.expires_at).getTime() < nowMs) {
      return jsonResponse({ ok: false, code: 'invite_expired', error: 'This invite link has expired.' }, 410);
    }
    if (
      inv.invited_email &&
      String(inv.invited_email).trim().toLowerCase() !== String(auth.user.email || '').trim().toLowerCase()
    ) {
      return jsonResponse(
        { ok: false, code: 'email_mismatch', error: 'This invite was issued for a different email address.' },
        403
      );
    }

    const [targetWsRes, profCheck, custRes, ownedWsRes] = await Promise.all([
      restGet(
        config,
        `workspaces?id=eq.${encodeURIComponent(inv.studio_id)}&select=id,name,plan&limit=1`
      ),
      restGet(
        config,
        `profiles?id=eq.${encodeURIComponent(uid)}&select=id,email,name,role,plan,workspace_id&limit=1`
      ),
      restGet(
        config,
        `review_customers?user_id=eq.${encodeURIComponent(uid)}&select=id,plan_key,status,billing_cycle,beta_end_at&limit=1`
      ),
      restGet(
        config,
        `workspaces?owner_id=eq.${encodeURIComponent(uid)}&select=id,name,kind,plan,plan_status,plan_expires_at,owner_id&limit=10`
      )
    ]);

    const targetWs = Array.isArray(targetWsRes.data) ? targetWsRes.data[0] || null : null;
    const existingProf = Array.isArray(profCheck.data) ? profCheck.data[0] || null : null;
    const reviewCustomer = Array.isArray(custRes.data) ? custRes.data[0] || null : null;
    const ownedWorkspaces = Array.isArray(ownedWsRes.data) ? ownedWsRes.data : [];

    let currentWs = existingProf?.workspace_id
      ? ownedWorkspaces.find((w) => w.id === existingProf.workspace_id) || null
      : null;
    if (existingProf?.workspace_id && !currentWs) {
      const curWsRes = await restGet(
        config,
        `workspaces?id=eq.${encodeURIComponent(existingProf.workspace_id)}&select=id,name,kind,plan,plan_status,plan_expires_at,owner_id&limit=1`
      );
      currentWs = Array.isArray(curWsRes.data) ? curWsRes.data[0] || null : null;
    }

    const studioName = String(targetWs?.name || 'Studio').trim() || 'Studio';
    const roleLabel = inv.role === 'studio_admin' ? 'Studio Manager' : 'Editor';

    const ensureEditorRoleAssignment = async (studioId) => {
      if (!studioId) return;
      const roles = await ensureDefaultRoles(config, studioId, helpers);
      const editorRole = roles.find((r) => r.slug === 'editor') || roles[0] || null;
      const existingAssign = await restGet(
        config,
        `review_member_roles?workspace_id=eq.${encodeURIComponent(studioId)}&user_id=eq.${encodeURIComponent(uid)}&select=id&limit=1`
      );
      if (editorRole?.id && (!Array.isArray(existingAssign.data) || existingAssign.data.length === 0)) {
        await restInsert(config, 'review_member_roles', {
          workspace_id: studioId,
          user_id: uid,
          role_id: editorRole.id,
          assigned_by: uid
        });
      }
    };

    // Case D: Already a member of the same inviting workspace (idempotent)
    if (existingProf?.workspace_id && existingProf.workspace_id === inv.studio_id) {
      if (!inv.accepted_at) {
        await restPatch(config, `invites?id=eq.${encodeURIComponent(inv.id)}`, {
          accepted_at: new Date(nowMs).toISOString(),
          accepted_by: uid
        }).catch(() => null);
      }
      await ensureEditorRoleAssignment(inv.studio_id);
      return jsonResponse({
        ok: true,
        alreadyMember: true,
        studioName,
        role: inv.role || 'studio_editor',
        roleLabel,
        workspaceId: inv.studio_id
      });
    }

    // Case A: Active owner of a different Studio workspace
    const activeOwnedStudio =
      ownedWorkspaces.find((w) => isActiveStudioWorkspace(w, inv.studio_id, uid, nowMs)) || null;
    const ownedOtherWs = ownedWorkspaces.find((w) => w && w.id !== inv.studio_id) || null;
    const hasActiveReviewStudioPro =
      Boolean(ownedOtherWs) &&
      isActiveReviewCustomerPlan(reviewCustomer, new Set(['studio_pro', 'studio_paid']), nowMs);
    const isStudioAdminOnOwnedOtherWs =
      Boolean(ownedOtherWs) &&
      existingProf?.workspace_id === ownedOtherWs.id &&
      existingProf?.role === 'studio_admin';

    if (activeOwnedStudio || hasActiveReviewStudioPro || isStudioAdminOnOwnedOtherWs) {
      const conflictedWs = activeOwnedStudio || ownedOtherWs;
      return jsonResponse(
        {
          ok: false,
          code: 'studio_owner_conflict',
          studioName,
          currentStudioName: conflictedWs?.name || '',
          error:
            'This account already owns an active Studio workspace. To join another studio, either use a different email address or cancel your current Studio plan first.'
        },
        409
      );
    }

    // Case B: Already a non-owner member of another Studio workspace
    if (
      existingProf?.workspace_id &&
      existingProf.workspace_id !== inv.studio_id &&
      currentWs &&
      currentWs.owner_id !== uid
    ) {
      return jsonResponse(
        {
          ok: false,
          code: 'already_in_studio',
          studioName,
          currentStudioName: currentWs.name || '',
          error:
            'You are already a member of another studio workspace. Please leave your current studio before accepting a new invite.'
        },
        409
      );
    }

    // Case C: Active paid Individual / Freelancer Pro plan requires explicit confirmation
    const isIndividualProWs = Boolean(
      currentWs &&
        currentWs.owner_id === uid &&
        isPaidIndividualPlanKey(currentWs.plan) &&
        String(currentWs.plan_status || '').trim().toLowerCase() !== 'cancelled' &&
        (!currentWs.plan_expires_at || new Date(currentWs.plan_expires_at).getTime() > nowMs)
    );
    const isIndividualPro =
      isPaidIndividualPlanKey(existingProf?.plan) ||
      isIndividualProWs ||
      isActiveReviewCustomerPlan(
        reviewCustomer,
        new Set(['freelancer_pro', 'individual_pro', 'individual_paid']),
        nowMs
      );

    const confirmPlanCancel = body?.confirm_plan_cancel === true;
    if (isIndividualPro && !confirmPlanCancel) {
      return jsonResponse({
        ok: false,
        requiresConfirmation: true,
        code: 'confirm_plan_cancel',
        studioName,
        role: inv.role || 'studio_editor',
        roleLabel,
        currentPlanLabel: 'Individual Pro',
        message: `Accepting this invite joins ${studioName} as ${roleLabel}, cancels your active Individual Pro plan, and flags it for a manual pro-rata refund.`
      });
    }

    if (!existingProf) {
      const invName = String(inv.invited_name || '').trim();
      const metaName = String(
        auth.user.raw?.user_metadata?.full_name ||
          auth.user.raw?.user_metadata?.name ||
          ''
      ).trim();
      const initialName = resolveFullName({
        invitedName: invName,
        metaName,
        email: auth.user.email,
        fallback: ''
      });
      await restInsert(config, 'profiles', {
        id: uid,
        email: auth.user.email,
        name: (!isEmailLikeName(initialName, auth.user.email) ? initialName : '').slice(0, 120),
        agency: 'Studio',
        role: 'studio_editor',
        plan: 'individual_free',
        needs_onboarding: true
      });
    }

    const rpcRes = await fetch(`${config.supabaseUrl}/rest/v1/rpc/accept_invite`, {
      method: 'POST',
      headers: {
        apikey: config.publishableKey,
        Authorization: `Bearer ${auth.accessToken || ''}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ p_token: token })
    }).catch(() => null);
    const rpcData = rpcRes ? await rpcRes.json().catch(() => null) : null;
    if (!rpcRes || !rpcRes.ok || !rpcData?.ok || rpcData?.error) {
      return jsonResponse(
        { ok: false, error: rpcData?.error || rpcData?.message || 'Could not accept studio invite.' },
        400
      );
    }

    const resolvedStudioName = String(rpcData.studioName || studioName).slice(0, 120);
    const nowIso = new Date().toISOString();

    if (isIndividualPro && confirmPlanCancel) {
      await restPatch(config, `profiles?id=eq.${encodeURIComponent(uid)}`, {
        previous_plan: 'individual_paid',
        pending_manual_refund: true,
        cancelled_pro_at: nowIso
      }).catch(() => null);

      if (currentWs && currentWs.owner_id === uid && currentWs.id !== inv.studio_id) {
        await restPatch(config, `workspaces?id=eq.${encodeURIComponent(currentWs.id)}`, {
          plan: 'individual_free',
          billing: { status: 'Cancelled (Pending Manual Refund)' }
        }).catch(() => null);
      }

      if (reviewCustomer?.id) {
        await restPatch(config, `review_customers?id=eq.${encodeURIComponent(reviewCustomer.id)}`, {
          plan_key: 'freelancer_basic',
          billing_cycle: 'Free',
          last_plan_label: 'Individual Pro',
          last_plan_ended_at: nowIso,
          workspace_name: resolvedStudioName
        }).catch(() => null);
        await restInsert(config, 'review_customer_events', {
          customer_id: reviewCustomer.id,
          event_type: 'manual_refund_flagged',
          title: 'Individual Pro cancelled on Studio join',
          amount_inr: 0,
          plan_label: 'Individual Pro',
          note: `Joined ${resolvedStudioName} as ${roleLabel}; flagged for manual pro-rata refund.`,
          created_by: uid
        }).catch(() => null);
      }
    }

    const reloadedProfRes = await restGet(
      config,
      `profiles?id=eq.${encodeURIComponent(uid)}&select=workspace_id&limit=1`
    );
    const studioId = Array.isArray(reloadedProfRes.data) ? reloadedProfRes.data[0]?.workspace_id || '' : '';
    await ensureEditorRoleAssignment(studioId);

    if (!isIndividualPro && resolvedStudioName) {
      await restPatch(config, `review_customers?user_id=eq.${encodeURIComponent(uid)}`, {
        workspace_name: resolvedStudioName
      }).catch(() => null);
    }

    const cancelledPro = Boolean(isIndividualPro || rpcData.cancelledPro);
    return jsonResponse({
      ok: true,
      studioName: resolvedStudioName,
      invitedName: String(inv.invited_name || '').trim(),
      role: rpcData.role || inv.role || 'studio_editor',
      roleLabel,
      workspaceId: studioId,
      cancelledPro,
      pendingManualRefund: cancelledPro
    });
  }

  const caps = await resolveMemberCapabilities(config, uid, helpers);
  const wsId = caps.workspaceId;
  const actorName = resolveFullName({
    profileName: caps.profile?.name,
    metaName: auth.user.raw?.user_metadata?.full_name || auth.user.raw?.user_metadata?.name || '',
    email: auth.user.email,
    fallback: 'Team Member'
  });

  if (action === 'get_my_capabilities') {
    const memberNames = {};
    if (wsId) {
      const wsProfsRes = await restGet(
        config,
        `profiles?workspace_id=eq.${encodeURIComponent(wsId)}&select=id,name,email&limit=200`
      );
      for (const p of Array.isArray(wsProfsRes.data) ? wsProfsRes.data : []) {
        if (p?.id && !isEmailLikeName(p.name, p.email)) {
          memberNames[p.id] = String(p.name).trim();
        }
      }
    }
    return jsonResponse({
      ok: true,
      workspaceId: caps.workspaceId,
      roleId: caps.roleId,
      roleName: caps.roleName,
      isSystemOwner: caps.isSystemOwner,
      permissions: caps.permissions,
      memberNames
    });
  }

  // Edit & Delete work for both workspace members and external email-matched collaborators
  if (action === 'edit_comment') {
    const commentId = String(body?.commentId || '').trim();
    const cleanBody = String(body?.body ?? '').trim();
    if (!UUID_RE.test(commentId)) {
      return jsonResponse({ ok: false, error: 'Valid commentId is required.' }, 400);
    }
    if (!cleanBody) {
      return jsonResponse({ ok: false, error: 'Comment text cannot be empty.' }, 400);
    }
    if (cleanBody.length > 4000) {
      return jsonResponse({ ok: false, error: 'Comment text is too long (max 4000 characters).' }, 400);
    }

    const cRes = await restGet(
      config,
      `review_comments?id=eq.${encodeURIComponent(commentId)}&select=id,workspace_id,project_id,version_id,parent_id,author_user_id,author_type,body,is_locked&limit=1`
    );
    const comment = Array.isArray(cRes.data) ? cRes.data[0] || null : null;
    if (!comment) {
      return jsonResponse({ ok: false, error: 'Comment not found.' }, 404);
    }

    const inWorkspace = Boolean(wsId && comment.workspace_id === wsId);
    let isCollaborator = false;
    if (!inWorkspace) {
      const verifiedEmail =
        auth.user.raw?.email && auth.user.raw?.email_confirmed_at
          ? String(auth.user.raw.email).trim().toLowerCase()
          : '';
      if (verifiedEmail) {
        const colRes = await restGet(
          config,
          `review_collaborators?project_id=eq.${encodeURIComponent(comment.project_id)}&email=eq.${encodeURIComponent(verifiedEmail)}&select=id&limit=1`
        );
        isCollaborator = Array.isArray(colRes.data) && colRes.data.length > 0;
      }
      if (!isCollaborator) {
        return jsonResponse({ ok: false, error: 'Comment not found in your workspace.' }, 404);
      }
    }

    const isAuthor = Boolean(comment.author_user_id && comment.author_user_id === uid);
    const canModerate = inWorkspace && canModerateWorkspaceComments(caps);
    if (!isAuthor && !canModerate) {
      return jsonResponse(
        { ok: false, error: 'Only the comment author or a Studio Owner/Manager can edit this comment.' },
        403
      );
    }

    const up = await restPatch(
      config,
      `review_comments?id=eq.${encodeURIComponent(commentId)}`,
      { body: cleanBody }
    );
    if (!up.ok || !Array.isArray(up.data) || !up.data[0]) {
      return jsonResponse({ ok: false, error: up.data?.message || 'Could not update comment.' }, 502);
    }
    return jsonResponse({ ok: true, comment: up.data[0] });
  }

  if (action === 'delete_comment') {
    const commentId = String(body?.commentId || '').trim();
    if (!UUID_RE.test(commentId)) {
      return jsonResponse({ ok: false, error: 'Valid commentId is required.' }, 400);
    }

    const cRes = await restGet(
      config,
      `review_comments?id=eq.${encodeURIComponent(commentId)}&select=id,workspace_id,project_id,version_id,parent_id,author_user_id,voice_r2_key&limit=1`
    );
    const comment = Array.isArray(cRes.data) ? cRes.data[0] || null : null;
    if (!comment) {
      return jsonResponse({ ok: false, error: 'Comment not found.' }, 404);
    }

    const inWorkspace = Boolean(wsId && comment.workspace_id === wsId);
    let isCollaborator = false;
    if (!inWorkspace) {
      const verifiedEmail =
        auth.user.raw?.email && auth.user.raw?.email_confirmed_at
          ? String(auth.user.raw.email).trim().toLowerCase()
          : '';
      if (verifiedEmail) {
        const colRes = await restGet(
          config,
          `review_collaborators?project_id=eq.${encodeURIComponent(comment.project_id)}&email=eq.${encodeURIComponent(verifiedEmail)}&select=id&limit=1`
        );
        isCollaborator = Array.isArray(colRes.data) && colRes.data.length > 0;
      }
      if (!isCollaborator) {
        return jsonResponse({ ok: false, error: 'Comment not found in your workspace.' }, 404);
      }
    }

    const isAuthor = Boolean(comment.author_user_id && comment.author_user_id === uid);
    const canModerate = inWorkspace && canModerateWorkspaceComments(caps);
    if (!isAuthor && !canModerate) {
      return jsonResponse(
        { ok: false, error: 'Only the comment author or a Studio Owner/Manager can delete this comment.' },
        403
      );
    }

    const repliesRes = await restGet(
      config,
      `review_comments?parent_id=eq.${encodeURIComponent(commentId)}&select=id,voice_r2_key&limit=500`
    );
    const replies = Array.isArray(repliesRes.data) ? repliesRes.data : [];
    const voiceKeys = [
      comment.voice_r2_key,
      ...replies.map((r) => r?.voice_r2_key)
    ].filter(Boolean);

    if (replies.length > 0) {
      await restDelete(
        config,
        `review_comments?parent_id=eq.${encodeURIComponent(commentId)}`,
        adminHeaders
      );
    }
    const del = await restDelete(
      config,
      `review_comments?id=eq.${encodeURIComponent(commentId)}`,
      adminHeaders
    );
    if (!del.ok) {
      return jsonResponse({ ok: false, error: del.data?.message || 'Could not delete comment.' }, 502);
    }

    if (voiceKeys.length > 0) {
      await deleteR2ObjectsForKeys(
        config,
        { workspaceId: comment.workspace_id, objectKeys: voiceKeys },
        { restGet, restPatch }
      ).catch(() => null);
    }

    return jsonResponse({ ok: true, deletedId: commentId });
  }

  if (!wsId) {
    return jsonResponse({ ok: false, error: 'No workspace assigned to your account.' }, 403);
  }

  if (action === 'list_team_and_roles') {
    const payload = await buildTeamPayload(config, caps, helpers);
    return jsonResponse({ ok: true, ...payload });
  }

  if (action === 'assign_member_role') {
    if (!caps.permissions.can_manage_team_roles) {
      return jsonResponse({ ok: false, error: 'You need Manage Team & Roles permission to change member roles.' }, 403);
    }
    const targetUserId = String(body?.userId || '').trim();
    const targetRoleId = String(body?.roleId || '').trim();
    if (!UUID_RE.test(targetUserId) || !UUID_RE.test(targetRoleId)) {
      return jsonResponse({ ok: false, error: 'Valid userId and roleId are required.' }, 400);
    }

    const payload = await buildTeamPayload(config, caps, helpers);
    const targetMember = payload.members.find((m) => m.userId === targetUserId);
    const targetRole = payload.roles.find((r) => r.id === targetRoleId);
    if (!targetMember) return jsonResponse({ ok: false, error: 'Member not found in your workspace.' }, 404);
    if (!targetRole) return jsonResponse({ ok: false, error: 'Role not found in your workspace.' }, 404);

    if (targetMember.isWorkspaceOwner && !targetRole.is_system_owner) {
      return jsonResponse({ ok: false, error: 'Workspace owner must remain Studio Owner.' }, 400);
    }

    // Lockout guard: cannot demote the last remaining member with can_manage_team_roles
    const rolesById = new Map(payload.roles.map((r) => [r.id, r]));
    const simulated = payload.members.map((m) => (m.userId === targetUserId ? { ...m, roleId: targetRoleId } : m));
    if (countManagers(simulated, rolesById, caps.workspace?.owner_id) < 1) {
      return jsonResponse({ ok: false, error: 'Cannot remove Manage Team & Roles from the last studio manager.' }, 400);
    }

    const existingAssign = await restGet(
      config,
      `review_member_roles?workspace_id=eq.${encodeURIComponent(wsId)}&user_id=eq.${encodeURIComponent(targetUserId)}&select=id&limit=1`
    );
    const row = Array.isArray(existingAssign.data) ? existingAssign.data[0] : null;
    if (row?.id) {
      const up = await restPatch(config, `review_member_roles?id=eq.${encodeURIComponent(row.id)}`, {
        role_id: targetRoleId,
        assigned_by: uid
      });
      if (!up.ok) return jsonResponse({ ok: false, error: 'Could not update member role.' }, 502);
    } else {
      const ins = await restInsert(config, 'review_member_roles', {
        workspace_id: wsId,
        user_id: targetUserId,
        role_id: targetRoleId,
        assigned_by: uid
      });
      if (!ins.ok) return jsonResponse({ ok: false, error: 'Could not assign member role.' }, 502);
    }

    const nextPayload = await buildTeamPayload(config, caps, helpers);
    return jsonResponse({ ok: true, ...nextPayload });
  }

  if (action === 'save_role') {
    if (!caps.permissions.can_manage_team_roles) {
      return jsonResponse({ ok: false, error: 'You need Manage Team & Roles permission to edit roles.' }, 403);
    }
    const roleId = String(body?.roleId || '').trim();
    const name = String(body?.name || '').trim().slice(0, 80);
    if (!name) return jsonResponse({ ok: false, error: 'Role name is required.' }, 400);
    const permissions = normalizePermissions(body?.permissions);

    if (roleId) {
      if (!UUID_RE.test(roleId)) return jsonResponse({ ok: false, error: 'Invalid roleId.' }, 400);
      const existing = caps.roles.find((r) => r.id === roleId);
      if (!existing) return jsonResponse({ ok: false, error: 'Role not found in your workspace.' }, 404);
      if (existing.is_system_owner) {
        return jsonResponse({ ok: false, error: 'Studio Owner role is locked and cannot be modified.' }, 400);
      }

      // Lockout guard when disabling can_manage_team_roles
      if (existing.permissions?.can_manage_team_roles && !permissions.can_manage_team_roles) {
        const payload = await buildTeamPayload(config, caps, helpers);
        const rolesById = new Map(
          payload.roles.map((r) => [r.id, r.id === roleId ? { ...r, permissions } : r])
        );
        if (countManagers(payload.members, rolesById, caps.workspace?.owner_id) < 1) {
          return jsonResponse({ ok: false, error: 'At least one active member must keep Manage Team & Roles.' }, 400);
        }
      }

      const up = await restPatch(config, `review_roles?id=eq.${encodeURIComponent(roleId)}`, {
        name,
        slug: existing.is_default ? existing.slug : slugifyRole(name),
        permissions
      });
      if (up.status === 409 || up.data?.code === '23505') {
        return jsonResponse({ ok: false, error: `A role named "${name}" already exists.` }, 409);
      }
      if (!up.ok) return jsonResponse({ ok: false, error: 'Could not update role.' }, 502);
    } else {
      const ins = await restInsert(config, 'review_roles', {
        workspace_id: wsId,
        name,
        slug: slugifyRole(name),
        is_system_owner: false,
        is_default: false,
        project_scope: 'all_studio',
        permissions
      });
      if (ins.status === 409 || ins.data?.code === '23505') {
        return jsonResponse({ ok: false, error: `A role named "${name}" already exists.` }, 409);
      }
      if (!ins.ok || !Array.isArray(ins.data) || !ins.data[0]) {
        return jsonResponse({ ok: false, error: 'Could not create role.' }, 502);
      }
    }

    const nextCaps = await resolveMemberCapabilities(config, uid, helpers);
    const nextPayload = await buildTeamPayload(config, nextCaps, helpers);
    return jsonResponse({ ok: true, ...nextPayload }, roleId ? 200 : 201);
  }

  if (action === 'delete_role') {
    if (!caps.permissions.can_manage_team_roles) {
      return jsonResponse({ ok: false, error: 'You need Manage Team & Roles permission to delete roles.' }, 403);
    }
    const roleId = String(body?.roleId || '').trim();
    if (!UUID_RE.test(roleId)) return jsonResponse({ ok: false, error: 'Invalid roleId.' }, 400);
    const existing = caps.roles.find((r) => r.id === roleId);
    if (!existing) return jsonResponse({ ok: false, error: 'Role not found in your workspace.' }, 404);
    if (existing.is_system_owner) {
      return jsonResponse({ ok: false, error: 'Studio Owner role cannot be deleted.' }, 400);
    }

    const assignCheck = await restGet(
      config,
      `review_member_roles?workspace_id=eq.${encodeURIComponent(wsId)}&role_id=eq.${encodeURIComponent(roleId)}&select=id&limit=1`
    );
    if (Array.isArray(assignCheck.data) && assignCheck.data.length > 0) {
      return jsonResponse({ ok: false, error: 'Reassign all members before deleting this role.' }, 400);
    }

    const del = await restDelete(config, `review_roles?id=eq.${encodeURIComponent(roleId)}`, adminHeaders);
    if (!del.ok) return jsonResponse({ ok: false, error: 'Could not delete role.' }, 502);

    const nextCaps = await resolveMemberCapabilities(config, uid, helpers);
    const nextPayload = await buildTeamPayload(config, nextCaps, helpers);
    return jsonResponse({ ok: true, ...nextPayload });
  }

  if (action === 'invite_team_member') {
    if (!caps.permissions.can_manage_team_roles) {
      return jsonResponse({ ok: false, error: 'You need Manage Team & Roles permission to invite members.' }, 403);
    }
    const invitedName = String(body?.name || '').trim().slice(0, 120);
    const invitedEmail = String(body?.email || '').trim().toLowerCase();
    if (!invitedName || !EMAIL_RE.test(invitedEmail)) {
      return jsonResponse({ ok: false, error: 'Enter a valid name and email address.' }, 400);
    }

    const emailPattern = encodeURIComponent(escapeLikePattern(invitedEmail));
    const [existingProfRes, existingInvRes] = await Promise.all([
      restGet(
        config,
        `profiles?workspace_id=eq.${encodeURIComponent(wsId)}&email=ilike.${emailPattern}&select=id&limit=1`
      ),
      restGet(
        config,
        `invites?studio_id=eq.${encodeURIComponent(wsId)}&accepted_at=is.null&invited_email=ilike.${emailPattern}&select=id&limit=1`
      )
    ]);
    if (Array.isArray(existingProfRes.data) && existingProfRes.data.length > 0) {
      return jsonResponse({ ok: false, error: `${invitedEmail} is already a member of this studio.` }, 409);
    }
    if (Array.isArray(existingInvRes.data) && existingInvRes.data.length > 0) {
      return jsonResponse(
        { ok: false, error: `An invite for ${invitedEmail} is already pending. Use Resend or Copy Link instead.` },
        409
      );
    }

    const token = crypto.randomBytes(18).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
    const ins = await restInsert(config, 'invites', {
      studio_id: wsId,
      token,
      role: 'studio_editor',
      invited_name: invitedName,
      invited_email: invitedEmail,
      expires_at: expiresAt,
      created_by: uid
    });
    if (!ins.ok || !Array.isArray(ins.data) || !ins.data[0]) {
      return jsonResponse({ ok: false, error: 'Could not create invite.' }, 502);
    }
    const createdInvite = ins.data[0];
    const inviteUrl = `https://review.wedhubhq.com/?invite=${encodeURIComponent(token)}`;
    const mailRes = await dispatchReviewInviteEmail({
      config,
      accessToken: auth.accessToken,
      inviteId: createdInvite.id
    });
    const nextPayload = await buildTeamPayload(config, caps, helpers);
    return jsonResponse({
      ok: true,
      invite: { ...createdInvite, inviteUrl },
      inviteUrl,
      sent: mailRes.sent,
      emailError: mailRes.emailError,
      ...nextPayload
    }, 201);
  }

  if (action === 'resend_team_invite') {
    if (!caps.permissions.can_manage_team_roles) {
      return jsonResponse({ ok: false, error: 'You need Manage Team & Roles permission to resend invites.' }, 403);
    }
    const inviteId = String(body?.inviteId || '').trim();
    if (!UUID_RE.test(inviteId)) {
      return jsonResponse({ ok: false, error: 'Valid inviteId is required.' }, 400);
    }
    const invRes = await restGet(
      config,
      `invites?id=eq.${encodeURIComponent(inviteId)}&studio_id=eq.${encodeURIComponent(wsId)}&accepted_at=is.null&select=id,token,invited_email&limit=1`
    );
    const inv = Array.isArray(invRes.data) ? invRes.data[0] || null : null;
    if (!inv) return jsonResponse({ ok: false, error: 'Pending invite not found.' }, 404);

    const newExpiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
    await restPatch(
      config,
      `invites?id=eq.${encodeURIComponent(inviteId)}&studio_id=eq.${encodeURIComponent(wsId)}&accepted_at=is.null`,
      { expires_at: newExpiresAt }
    );

    const inviteUrl = `https://review.wedhubhq.com/?invite=${encodeURIComponent(inv.token)}`;
    const mailRes = await dispatchReviewInviteEmail({
      config,
      accessToken: auth.accessToken,
      inviteId: inv.id
    });
    const nextPayload = await buildTeamPayload(config, caps, helpers);
    return jsonResponse({
      ok: true,
      sent: mailRes.sent,
      emailError: mailRes.emailError,
      inviteUrl,
      ...nextPayload
    });
  }

  if (action === 'revoke_team_invite') {
    if (!caps.permissions.can_manage_team_roles) {
      return jsonResponse({ ok: false, error: 'You need Manage Team & Roles permission to remove invites.' }, 403);
    }
    const inviteId = String(body?.inviteId || '').trim();
    if (!UUID_RE.test(inviteId)) {
      return jsonResponse({ ok: false, error: 'Valid inviteId is required.' }, 400);
    }
    const invRes = await restGet(
      config,
      `invites?id=eq.${encodeURIComponent(inviteId)}&studio_id=eq.${encodeURIComponent(wsId)}&accepted_at=is.null&select=id&limit=1`
    );
    const inv = Array.isArray(invRes.data) ? invRes.data[0] || null : null;
    if (!inv) return jsonResponse({ ok: false, error: 'Pending invite not found.' }, 404);

    const del = await restDelete(
      config,
      `invites?id=eq.${encodeURIComponent(inviteId)}&studio_id=eq.${encodeURIComponent(wsId)}&accepted_at=is.null`,
      adminHeaders
    );
    if (!del.ok) return jsonResponse({ ok: false, error: 'Could not remove pending invite.' }, 502);

    const nextPayload = await buildTeamPayload(config, caps, helpers);
    return jsonResponse({ ok: true, ...nextPayload });
  }

  if (action === 'remove_team_member') {
    if (!caps.permissions.can_manage_team_roles) {
      return jsonResponse({ ok: false, error: 'You need Manage Team & Roles permission to remove members.' }, 403);
    }
    const targetUserId = String(body?.userId || '').trim();
    if (!UUID_RE.test(targetUserId)) {
      return jsonResponse({ ok: false, error: 'Valid userId is required.' }, 400);
    }

    const payload = await buildTeamPayload(config, caps, helpers);
    const targetMember = payload.members.find((m) => m.userId === targetUserId);
    if (!targetMember) return jsonResponse({ ok: false, error: 'Member not found in your workspace.' }, 404);
    if (targetMember.isWorkspaceOwner) {
      return jsonResponse({ ok: false, error: 'Workspace owner cannot be removed.' }, 400);
    }
    if (targetUserId === uid) {
      return jsonResponse({ ok: false, error: 'You cannot remove yourself from the studio.' }, 400);
    }

    const rolesById = new Map(payload.roles.map((r) => [r.id, r]));
    const remaining = payload.members.filter((m) => m.userId !== targetUserId);
    if (countManagers(remaining, rolesById, caps.workspace?.owner_id) < 1) {
      return jsonResponse({ ok: false, error: 'Cannot remove the last studio manager.' }, 400);
    }

    await restDelete(
      config,
      `review_member_roles?workspace_id=eq.${encodeURIComponent(wsId)}&user_id=eq.${encodeURIComponent(targetUserId)}`,
      adminHeaders
    );
    if (targetMember.email) {
      await restDelete(
        config,
        `invites?studio_id=eq.${encodeURIComponent(wsId)}&invited_email=ilike.${encodeURIComponent(escapeLikePattern(targetMember.email.toLowerCase()))}`,
        adminHeaders
      );
    }

    const ownWsRes = await restGet(
      config,
      `workspaces?owner_id=eq.${encodeURIComponent(targetUserId)}&id=neq.${encodeURIComponent(wsId)}&select=id,name&limit=1`
    );
    let ownWs = Array.isArray(ownWsRes.data) ? ownWsRes.data[0] || null : null;
    if (!ownWs?.id) {
      const wsName = `${String(targetMember.name || 'Freelance').trim().slice(0, 80)} Workspace`;
      const wsIns = await restInsert(config, 'workspaces', {
        name: wsName,
        kind: 'individual',
        plan: 'individual_free',
        owner_id: targetUserId
      });
      if (!wsIns.ok || !Array.isArray(wsIns.data) || !wsIns.data[0]?.id) {
        return jsonResponse({ ok: false, error: 'Could not detach member workspace.' }, 502);
      }
      ownWs = wsIns.data[0];
    }

    const profPatch = await restPatch(config, `profiles?id=eq.${encodeURIComponent(targetUserId)}`, {
      workspace_id: ownWs.id,
      role: 'individual_editor',
      plan: 'individual_free',
      agency: ownWs.name || 'Personal Workspace'
    });
    if (!profPatch.ok) return jsonResponse({ ok: false, error: 'Could not remove member from studio.' }, 502);

    await restPatch(config, `review_customers?user_id=eq.${encodeURIComponent(targetUserId)}`, {
      workspace_name: ownWs.name || 'Personal Workspace'
    }).catch(() => null);

    const nextPayload = await buildTeamPayload(config, caps, helpers);
    return jsonResponse({ ok: true, ...nextPayload });
  }

  if (action === 'create_deliverable') {
    if (!caps.permissions.can_manage_clients_deliverables) {
      return jsonResponse({ ok: false, error: 'You need Manage Clients & Deliverables permission.' }, 403);
    }
    const clientId = String(body?.client_id || body?.clientId || '').trim();
    const coupleId = String(body?.couple_id || body?.coupleId || '').trim() || null;
    const couplePortalId = String(body?.couple_portal_id || body?.couplePortalId || '').trim() || null;
    const title = String(body?.title || '').trim().slice(0, 180);
    const slug = String(body?.slug || '').trim().replace(/^\/+|\/+$/g, '').slice(0, 200);
    const description = String(body?.description || '').trim().slice(0, 4000);
    const rawPinMode = String(body?.pin_mode || body?.pinMode || 'custom').trim();
    const pinMode = ['none', 'custom', 'couple_portal'].includes(rawPinMode) ? rawPinMode : 'custom';
    const rawPin = String(body?.pin || '').trim();

    if (!UUID_RE.test(clientId)) return jsonResponse({ ok: false, error: 'Valid client_id is required.' }, 400);
    if (coupleId && !UUID_RE.test(coupleId)) return jsonResponse({ ok: false, error: 'Invalid couple_id.' }, 400);
    if (couplePortalId && !UUID_RE.test(couplePortalId)) {
      return jsonResponse({ ok: false, error: 'Invalid couple_portal_id.' }, 400);
    }
    if (!title || !slug) return jsonResponse({ ok: false, error: 'Title and slug are required.' }, 400);

    const projectPayload = {
      workspace_id: wsId,
      owner_id: uid,
      client_id: clientId,
      couple_id: coupleId,
      couple_portal_id: couplePortalId,
      title,
      slug,
      description,
      status: 'in_review',
      pin_mode: pinMode,
      share_role: 'team_view'
    };
    if (pinMode === 'custom') {
      let effectivePin = rawPin;
      if (!effectivePin && coupleId) {
        const portalRes = await restGet(
          config,
          `review_couple_portals?couple_id=eq.${encodeURIComponent(coupleId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=pin&limit=1`
        );
        const portalPin = Array.isArray(portalRes.data) ? String(portalRes.data[0]?.pin || '').trim() : '';
        if (PIN_4_RE.test(portalPin)) effectivePin = portalPin;
      }
      if (effectivePin) {
        if (!PIN_4_RE.test(effectivePin)) {
          return jsonResponse({ ok: false, error: 'PIN must be exactly 4 digits.' }, 400);
        }
        projectPayload.pin = effectivePin;
      }
    }

    const pIns = await restInsert(config, 'review_projects', projectPayload);
    if (!pIns.ok || !Array.isArray(pIns.data) || !pIns.data[0]) {
      return jsonResponse(
        { ok: false, error: pIns.data?.message || 'Could not create deliverable.' },
        pIns.status === 409 || pIns.data?.code === '23505' ? 409 : 502
      );
    }
    const createdProject = pIns.data[0];

    await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: createdProject.id,
      version_id: null,
      event_type: 'deliverable_created',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: { title: createdProject.title || title }
    });

    let createdVersion = null;
    let firstVersionError = '';
    const firstCut = body?.firstCut && typeof body.firstCut === 'object' ? body.firstCut : null;
    if (firstCut?.source_url && firstCut?.source_provider) {
      const sourceUrl = String(firstCut.source_url).trim();
      if (!/^https?:\/\//i.test(sourceUrl)) {
        firstVersionError = 'First cut URL must be http/https.';
      } else {
        const videoLabel = String(firstCut.video_label || title).trim().slice(0, 120) || title;
        const vIns = await restInsert(config, 'review_versions', {
          project_id: createdProject.id,
          workspace_id: wsId,
          uploaded_by: uid,
          draft_number: 1,
          version_number: 1,
          version_label: 'Draft-01v1',
          video_label: videoLabel,
          source_type: 'stream_link',
          source_provider: String(firstCut.source_provider).trim().slice(0, 40),
          source_url: sourceUrl,
          storage_key: '',
          status: 'pending',
          notes: ''
        });
        if (vIns.ok && Array.isArray(vIns.data) && vIns.data[0]) {
          createdVersion = vIns.data[0];
          await appendActivityLog(config, helpers, {
            workspace_id: wsId,
            project_id: createdProject.id,
            version_id: createdVersion.id,
            event_type: 'version_uploaded',
            actor_type: 'studio_member',
            actor_id: uid,
            actor_name: actorName,
            actor_role: caps.roleName,
            metadata: {
              versionLabel: createdVersion.version_label || 'Draft-01v1',
              videoLabel,
              provider: createdVersion.source_provider
            }
          });
        } else {
          firstVersionError = vIns.data?.message || 'Could not add first cut version.';
        }
      }
    }

    return jsonResponse(
      {
        ok: true,
        project: createdProject,
        version: createdVersion,
        ...(firstVersionError ? { firstVersionError } : {})
      },
      201
    );
  }

  if (action === 'add_version') {
    if (!caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'You need Upload & Submit Cuts permission.' }, 403);
    }
    const projectId = String(body?.projectId || body?.project_id || '').trim();
    if (!UUID_RE.test(projectId)) return jsonResponse({ ok: false, error: 'Invalid projectId.' }, 400);
    const sourceProvider = String(body?.source_provider || body?.sourceProvider || '').trim().slice(0, 40);
    const sourceUrl = String(body?.source_url || body?.sourceUrl || '').trim();
    if (!sourceProvider || !/^https?:\/\//i.test(sourceUrl)) {
      return jsonResponse({ ok: false, error: 'Valid stream provider and http/https URL are required.' }, 400);
    }

    const pRes = await restGet(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,title&limit=1`
    );
    const proj = Array.isArray(pRes.data) ? pRes.data[0] || null : null;
    if (!proj) return jsonResponse({ ok: false, error: 'Deliverable not found in your workspace.' }, 404);

    const draftNumber = Math.max(1, Number(body?.draft_number ?? body?.draftNumber) || 1);
    const versionNumber = Math.max(1, Number(body?.version_number ?? body?.versionNumber) || 1);
    const defaultLabel = `Draft-${String(draftNumber).padStart(2, '0')}v${versionNumber}`;
    const versionLabel = String(body?.version_label || body?.versionLabel || defaultLabel).trim().slice(0, 60) || defaultLabel;
    const videoLabel = String(body?.video_label || body?.videoLabel || proj.title || 'Film Cut').trim().slice(0, 120);
    const notes = String(body?.notes || '').trim().slice(0, 4000);

    const vIns = await restInsert(config, 'review_versions', {
      project_id: projectId,
      workspace_id: wsId,
      uploaded_by: uid,
      draft_number: draftNumber,
      version_number: versionNumber,
      version_label: versionLabel,
      video_label: videoLabel,
      source_type: 'stream_link',
      source_provider: sourceProvider,
      source_url: sourceUrl,
      storage_key: '',
      status: 'pending',
      notes
    });
    if (!vIns.ok || !Array.isArray(vIns.data) || !vIns.data[0]) {
      return jsonResponse({ ok: false, error: vIns.data?.message || 'Could not add version.' }, 502);
    }
    const version = vIns.data[0];

    const event = await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: projectId,
      version_id: version.id,
      event_type: 'version_uploaded',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: { versionLabel, videoLabel, provider: sourceProvider }
    });
    return jsonResponse({ ok: true, version, event }, 201);
  }

  if (action === 'update_deliverable_settings') {
    if (!caps.permissions.can_manage_links_pins) {
      return jsonResponse({ ok: false, error: 'You need Manage Links & PINs permission.' }, 403);
    }
    const projectId = String(body?.projectId || body?.project_id || '').trim();
    if (!UUID_RE.test(projectId)) return jsonResponse({ ok: false, error: 'Invalid projectId.' }, 400);

    const pRes = await restGet(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,title,status,pin,comments_enabled,feedback_closed_at&limit=1`
    );
    const existing = Array.isArray(pRes.data) ? pRes.data[0] || null : null;
    if (!existing) return jsonResponse({ ok: false, error: 'Deliverable not found in your workspace.' }, 404);

    const requestedStatus = body?.status !== undefined ? String(body.status || '').trim() : undefined;
    if (requestedStatus === 'approved' && !caps.permissions.can_approve_for_couple) {
      return jsonResponse({ ok: false, error: 'Approval permission required.' }, 403);
    }
    if (requestedStatus !== undefined && !ALLOWED_PROJECT_STATUSES.has(requestedStatus)) {
      return jsonResponse({ ok: false, error: 'Invalid status value.' }, 400);
    }

    const patch = {};
    if (body?.title !== undefined) {
      const nextTitle = String(body.title || '').trim().slice(0, 180);
      if (!nextTitle) return jsonResponse({ ok: false, error: 'Deliverable name cannot be empty.' }, 400);
      patch.title = nextTitle;
    }
    if (requestedStatus !== undefined) patch.status = requestedStatus;
    if (body?.comments_enabled !== undefined) patch.comments_enabled = Boolean(body.comments_enabled);
    if (body?.feedback_closed_at !== undefined) {
      patch.feedback_closed_at = body.feedback_closed_at ? String(body.feedback_closed_at) : null;
    }

    let pinChanged = false;
    if (body?.pin !== undefined) {
      const nextPin = String(body.pin || '').trim();
      if (nextPin && !PIN_4_RE.test(nextPin)) {
        return jsonResponse({ ok: false, error: 'PIN must be exactly 4 digits.' }, 400);
      }
      if (nextPin && nextPin !== String(existing.pin || '').trim()) {
        patch.pin = nextPin;
        pinChanged = true;
      }
    }

    let updatedProject = existing;
    if (Object.keys(patch).length > 0) {
      const upProj = await restPatch(config, `review_projects?id=eq.${encodeURIComponent(projectId)}`, patch);
      if (!upProj.ok || !Array.isArray(upProj.data) || !upProj.data[0]) {
        return jsonResponse({ ok: false, error: 'Could not save deliverable settings.' }, 502);
      }
      updatedProject = upProj.data[0];
    }

    let updatedVersion = null;
    const versionId = String(body?.versionId || body?.version_id || '').trim();
    if (versionId && requestedStatus !== undefined && ALLOWED_VERSION_STATUSES.has(requestedStatus)) {
      if (!UUID_RE.test(versionId)) return jsonResponse({ ok: false, error: 'Invalid versionId.' }, 400);
      const verPatch = {
        status: requestedStatus,
        approved_at: requestedStatus === 'approved' ? new Date().toISOString() : null,
        approved_by_name: requestedStatus === 'approved' ? actorName : ''
      };
      const upVer = await restPatch(
        config,
        `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        verPatch
      );
      if (upVer.ok && Array.isArray(upVer.data) && upVer.data[0]) {
        updatedVersion = upVer.data[0];
      }
    }

    if (body?.feedback_closed_at !== undefined) {
      const wasClosed = Boolean(existing.feedback_closed_at);
      const nowClosed = Boolean(patch.feedback_closed_at);
      if (wasClosed !== nowClosed) {
        await appendActivityLog(config, helpers, {
          workspace_id: wsId,
          project_id: projectId,
          version_id: versionId && UUID_RE.test(versionId) ? versionId : null,
          event_type: nowClosed ? 'feedback_closed' : 'feedback_reopened',
          actor_type: 'studio_member',
          actor_id: uid,
          actor_name: actorName,
          actor_role: caps.roleName,
          metadata: {}
        });
      }
    }
    if (pinChanged) {
      await appendActivityLog(config, helpers, {
        workspace_id: wsId,
        project_id: projectId,
        version_id: null,
        event_type: 'pin_changed',
        actor_type: 'studio_member',
        actor_id: uid,
        actor_name: actorName,
        actor_role: caps.roleName,
        metadata: {}
      });
    }

    return jsonResponse({ ok: true, project: updatedProject, version: updatedVersion });
  }

  if (action === 'submit_for_qc') {
    if (!caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'You need Upload & Submit Cuts permission.' }, 403);
    }
    const projectId = String(body?.projectId || '').trim();
    const versionId = String(body?.versionId || '').trim() || null;
    if (!UUID_RE.test(projectId)) return jsonResponse({ ok: false, error: 'Invalid projectId.' }, 400);
    const pRes = await restGet(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,status&limit=1`
    );
    if (!Array.isArray(pRes.data) || !pRes.data[0]) {
      return jsonResponse({ ok: false, error: 'Deliverable not found in your workspace.' }, 404);
    }
    await restPatch(config, `review_projects?id=eq.${encodeURIComponent(projectId)}`, { status: 'in_review' });
    const event = await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: projectId,
      version_id: versionId && UUID_RE.test(versionId) ? versionId : null,
      event_type: 'submitted_for_qc',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: body?.versionLabel ? { versionLabel: String(body.versionLabel).slice(0, 60) } : {}
    });
    return jsonResponse({ ok: true, status: 'in_review', event });
  }

  if (action === 'promote_to_couple_draft') {
    if (!caps.permissions.can_approve_for_couple) {
      return jsonResponse({ ok: false, error: 'Approval permission required to push a cut to the couple.' }, 403);
    }
    const projectId = String(body?.projectId || '').trim();
    const versionId = String(body?.versionId || '').trim();
    if (!UUID_RE.test(projectId) || !UUID_RE.test(versionId)) {
      return jsonResponse({ ok: false, error: 'Valid projectId and versionId are required.' }, 400);
    }
    const vRes = await restGet(
      config,
      `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=*&limit=1`
    );
    const ver = Array.isArray(vRes.data) ? vRes.data[0] || null : null;
    if (!ver) return jsonResponse({ ok: false, error: 'Version not found in your workspace.' }, 404);

    const nowIso = new Date().toISOString();
    const patchRes = await restPatch(config, `review_versions?id=eq.${encodeURIComponent(versionId)}`, {
      status: 'approved',
      approved_at: nowIso,
      approved_by_name: actorName,
      approved_for_client_at: nowIso,
      approved_for_couple_by: uid,
      approved_for_couple_by_name: actorName,
      approved_for_couple_by_role: caps.roleName,
      approved_for_couple_at: nowIso
    });
    if (!patchRes.ok || !Array.isArray(patchRes.data) || !patchRes.data[0]) {
      return jsonResponse({ ok: false, error: 'Could not approve cut for couple.' }, 502);
    }

    await restPatch(config, `review_projects?id=eq.${encodeURIComponent(projectId)}`, {
      status: 'approved',
      share_role: 'client_view'
    });

    const draftLabel = `Draft ${String(Math.max(1, Number(ver.draft_number) || 1)).padStart(2, '0')}`;
    const verLabel = `Draft-${String(Math.max(1, Number(ver.draft_number) || 1)).padStart(2, '0')}v${Math.max(1, Number(ver.version_number) || 1)}`;
    const event = await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: projectId,
      version_id: versionId,
      event_type: 'promoted_to_couple_draft',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: {
        draftLabel,
        versionLabel: verLabel,
        openTeamNotesCount: Number(body?.openTeamNotesCount) || 0
      }
    });
    const updatedVer = patchRes.data[0];
    const r2Key = updatedVer.r2_object_key || (updatedVer.storage_provider === 'r2' ? updatedVer.storage_key : '');
    const playbackUrl = r2Key ? signR2GetUrl(r2Key, PLAYBACK_URL_TTL_SECONDS) : '';
    return jsonResponse({ ok: true, version: playbackUrl ? { ...updatedVer, playback_url: playbackUrl } : updatedVer, event });
  }

  if (action === 'recall_from_couple') {
    if (!caps.permissions.can_approve_for_couple) {
      return jsonResponse({ ok: false, error: 'Approval permission required to recall a cut from the couple.' }, 403);
    }
    const projectId = String(body?.projectId || '').trim();
    const versionId = String(body?.versionId || '').trim();
    const reason = String(body?.reason || '').trim().slice(0, 300);
    if (!UUID_RE.test(projectId) || !UUID_RE.test(versionId)) {
      return jsonResponse({ ok: false, error: 'Valid projectId and versionId are required.' }, 400);
    }
    const vRes = await restGet(
      config,
      `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=*&limit=1`
    );
    const ver = Array.isArray(vRes.data) ? vRes.data[0] || null : null;
    if (!ver) return jsonResponse({ ok: false, error: 'Version not found in your workspace.' }, 404);

    const patchRes = await restPatch(config, `review_versions?id=eq.${encodeURIComponent(versionId)}`, {
      status: 'pending',
      approved_at: null,
      approved_by_name: '',
      approved_for_client_at: null,
      approved_for_couple_by: null,
      approved_for_couple_by_name: null,
      approved_for_couple_by_role: null,
      approved_for_couple_at: null
    });
    if (!patchRes.ok || !Array.isArray(patchRes.data) || !patchRes.data[0]) {
      return jsonResponse({ ok: false, error: 'Could not recall cut from couple.' }, 502);
    }

    // Keep share_role = 'client_view' so Couple Portal NEVER falls back to exposing internal cuts.
    await restPatch(config, `review_projects?id=eq.${encodeURIComponent(projectId)}`, {
      status: 'in_review',
      share_role: 'client_view'
    });

    const draftLabel = `Draft ${String(Math.max(1, Number(ver.draft_number) || 1)).padStart(2, '0')}`;
    const verLabel = `Draft-${String(Math.max(1, Number(ver.draft_number) || 1)).padStart(2, '0')}v${Math.max(1, Number(ver.version_number) || 1)}`;
    const event = await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: projectId,
      version_id: versionId,
      event_type: 'recalled_from_couple',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: {
        draftLabel,
        versionLabel: verLabel,
        ...(reason ? { reason } : {})
      }
    });

    const updatedRecalled = patchRes.data[0];
    const recalledKey = updatedRecalled.r2_object_key || (updatedRecalled.storage_provider === 'r2' ? updatedRecalled.storage_key : '');
    const recalledPlaybackUrl = recalledKey ? signR2GetUrl(recalledKey, PLAYBACK_URL_TTL_SECONDS) : '';
    return jsonResponse({
      ok: true,
      version: recalledPlaybackUrl ? { ...updatedRecalled, playback_url: recalledPlaybackUrl } : updatedRecalled,
      projectStatus: 'in_review',
      shareRole: 'client_view',
      event
    });
  }

  if (action === 'create_client') {
    if (!caps.permissions.can_manage_clients_deliverables) {
      return jsonResponse({ ok: false, error: 'You need Manage Clients & Deliverables permission.' }, 403);
    }
    const name = String(body?.name || '').trim().slice(0, 160);
    const contactEmail = String(body?.contactEmail || body?.contact_email || '').trim().slice(0, 200);
    if (!name) return jsonResponse({ ok: false, error: 'Client name is required.' }, 400);

    const ins = await restInsert(config, 'clients', {
      workspace_id: wsId,
      owner_id: uid,
      name,
      contact_email: contactEmail
    });
    if (!ins.ok || !Array.isArray(ins.data) || !ins.data[0]) {
      return jsonResponse({ ok: false, error: 'Could not create client.' }, 502);
    }
    return jsonResponse({ ok: true, client: ins.data[0] }, 201);
  }

  if (action === 'create_couple') {
    if (!caps.permissions.can_manage_clients_deliverables) {
      return jsonResponse({ ok: false, error: 'You need Manage Clients & Deliverables permission.' }, 403);
    }
    const clientId = String(body?.clientId || body?.client_id || '').trim();
    const names = String(body?.names || '').trim().slice(0, 160);
    const weddingMonth = String(body?.weddingMonth || '').trim();
    const weddingYear = String(body?.weddingYear || '').trim();
    const weddingDate =
      String(body?.weddingDate || '').trim() || [weddingMonth, weddingYear].filter(Boolean).join(' ');
    if (!UUID_RE.test(clientId)) return jsonResponse({ ok: false, error: 'Valid clientId is required.' }, 400);
    if (!names) return jsonResponse({ ok: false, error: 'Couple name is required.' }, 400);

    const cliRes = await restGet(
      config,
      `clients?id=eq.${encodeURIComponent(clientId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,name&limit=1`
    );
    const client = Array.isArray(cliRes.data) ? cliRes.data[0] || null : null;
    if (!client) return jsonResponse({ ok: false, error: 'Client not found in your workspace.' }, 404);

    const cpIns = await restInsert(config, 'couples', {
      workspace_id: wsId,
      owner_id: uid,
      client_id: clientId,
      names,
      wedding_date: weddingDate
    });
    if (!cpIns.ok || !Array.isArray(cpIns.data) || !cpIns.data[0]) {
      const rawErr = String(cpIns.data?.message || '').trim();
      const safeErr = /song tracking/i.test(rawErr) ? 'Could not create couple.' : rawErr || 'Could not create couple.';
      return jsonResponse({ ok: false, error: safeErr }, 502);
    }
    const couple = cpIns.data[0];

    const baseSlug = `${slugifySegment(client.name) || 'client'}/${slugifySegment(names) || 'couple'}`;
    const existingRes = await restGet(
      config,
      `review_couple_portals?slug=like.${encodeURIComponent(`${baseSlug}%`)}&select=slug&limit=100`
    );
    const existingSlugs = new Set(
      (Array.isArray(existingRes.data) ? existingRes.data : []).map((r) => String(r?.slug || '').toLowerCase())
    );
    let portalSlug = baseSlug;
    let suffix = 2;
    while (existingSlugs.has(portalSlug.toLowerCase())) {
      portalSlug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }

    const pin = generateFourDigitPin();
    const portalIns = await restInsert(config, 'review_couple_portals', {
      workspace_id: wsId,
      client_id: clientId,
      couple_id: couple.id,
      slug: portalSlug,
      pin
    });
    if (!portalIns.ok || !Array.isArray(portalIns.data) || !portalIns.data[0]) {
      return jsonResponse(
        { ok: false, error: portalIns.data?.message || 'Couple created, but could not create couple portal.' },
        502
      );
    }
    const reviewPortal = {
      id: portalIns.data[0].id,
      workspace_id: portalIns.data[0].workspace_id,
      client_id: portalIns.data[0].client_id,
      couple_id: portalIns.data[0].couple_id,
      slug: portalIns.data[0].slug,
      pin: caps.permissions.can_manage_links_pins ? portalIns.data[0].pin || pin : '****',
      created_at: portalIns.data[0].created_at
    };
    return jsonResponse({ ok: true, couple, reviewPortal }, 201);
  }

  if (action === 'delete_couple') {
    if (!caps.permissions.can_delete_content) {
      return jsonResponse({ ok: false, error: 'You need Delete Deliverables / Cuts permission.' }, 403);
    }
    const coupleId = String(body?.coupleId || body?.couple_id || '').trim();
    if (!UUID_RE.test(coupleId)) return jsonResponse({ ok: false, error: 'Invalid coupleId.' }, 400);

    const cpRes = await restGet(
      config,
      `couples?id=eq.${encodeURIComponent(coupleId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,client_id,names&limit=1`
    );
    const couple = Array.isArray(cpRes.data) ? cpRes.data[0] || null : null;
    if (!couple) return jsonResponse({ ok: false, error: 'Couple not found in your workspace.' }, 404);

    // 1. Collect all deliverables, versions, comments, and R2 media keys for this couple
    const projsRes = await restGet(
      config,
      `review_projects?couple_id=eq.${encodeURIComponent(coupleId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id&limit=500`
    );
    const projectIds = (Array.isArray(projsRes.data) ? projsRes.data : [])
      .map((p) => String(p?.id || '').trim())
      .filter((id) => UUID_RE.test(id));

    const storageObjectIds = [];
    const objectKeys = [];
    if (projectIds.length) {
      const idList = `in.(${projectIds.map((id) => encodeURIComponent(id)).join(',')})`;
      const [versRes, cmtsRes, objsRes] = await Promise.all([
        restGet(
          config,
          `review_versions?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,r2_object_key,storage_provider,storage_key&limit=1000`
        ),
        restGet(
          config,
          `review_comments?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}&select=voice_r2_key&limit=2000`
        ),
        restGet(
          config,
          `review_storage_objects?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}&status=in.(uploading,ready)&select=id,object_key&limit=1000`
        )
      ]);
      for (const v of Array.isArray(versRes.data) ? versRes.data : []) {
        const k = v?.r2_object_key || (v?.storage_provider === 'r2' ? v?.storage_key : '') || '';
        if (k) objectKeys.push(k);
      }
      for (const c of Array.isArray(cmtsRes.data) ? cmtsRes.data : []) {
        if (c?.voice_r2_key) objectKeys.push(c.voice_r2_key);
      }
      for (const o of Array.isArray(objsRes.data) ? objsRes.data : []) {
        if (o?.id) storageObjectIds.push(o.id);
        if (o?.object_key) objectKeys.push(o.object_key);
      }

      // 2. DB-first delete (zero zombies): unlink storage refs, remove comments, versions, deliverables
      //    (review_activity_log is append-only; ON DELETE SET NULL preserves audit rows cleanly).
      await restPatch(
        config,
        `review_storage_objects?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        { project_id: null, version_id: null }
      );
      await restDelete(
        config,
        `review_comments?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        adminHeaders
      );
      await restDelete(
        config,
        `review_versions?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        adminHeaders
      );
      const delProjs = await restDelete(
        config,
        `review_projects?couple_id=eq.${encodeURIComponent(coupleId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        adminHeaders
      );
      if (!delProjs.ok) {
        return jsonResponse(
          { ok: false, error: delProjs.data?.message || 'Could not delete couple deliverables. Media was kept intact.' },
          502
        );
      }
    }

    // 3. Delete couple row (cascades review_couple_portals) BEFORE deleting R2 objects
    const delCp = await restDelete(
      config,
      `couples?id=eq.${encodeURIComponent(coupleId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
      adminHeaders
    );
    if (!delCp.ok) {
      return jsonResponse(
        { ok: false, error: delCp.data?.message || 'Could not delete couple from database. Media was kept intact.' },
        502
      );
    }

    // 4. Delete all collected R2 video + voice-note objects & mark storage rows deleted
    const r2Cleanup = await deleteR2ObjectsForKeys(
      config,
      { workspaceId: wsId, storageObjectIds, objectKeys },
      { restGet, restPatch }
    ).catch(() => ({ deletedCount: 0 }));

    await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: null,
      version_id: null,
      event_type: 'couple_deleted',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: {
        coupleId,
        coupleName: couple.names || '',
        clientId: couple.client_id || null,
        deletedDeliverablesCount: projectIds.length,
        r2DeletedCount: r2Cleanup.deletedCount
      }
    }).catch(() => null);

    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, { restGet }).catch(() => null);
    return jsonResponse({
      ok: true,
      deletedCoupleId: coupleId,
      deletedDeliverableIds: projectIds,
      r2DeletedCount: r2Cleanup.deletedCount,
      quota
    });
  }

  if (action === 'delete_client') {
    if (!caps.permissions.can_delete_content) {
      return jsonResponse({ ok: false, error: 'You need Delete Deliverables / Cuts permission.' }, 403);
    }
    const clientId = String(body?.clientId || body?.client_id || '').trim();
    if (!UUID_RE.test(clientId)) return jsonResponse({ ok: false, error: 'Invalid clientId.' }, 400);

    const cliRes = await restGet(
      config,
      `clients?id=eq.${encodeURIComponent(clientId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,name&limit=1`
    );
    const client = Array.isArray(cliRes.data) ? cliRes.data[0] || null : null;
    if (!client) return jsonResponse({ ok: false, error: 'Client not found in your workspace.' }, 404);

    // 1. Collect all deliverables, versions, comments, and R2 media keys for this client
    const projsRes = await restGet(
      config,
      `review_projects?client_id=eq.${encodeURIComponent(clientId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id&limit=500`
    );
    const projectIds = (Array.isArray(projsRes.data) ? projsRes.data : [])
      .map((p) => String(p?.id || '').trim())
      .filter((id) => UUID_RE.test(id));

    const storageObjectIds = [];
    const objectKeys = [];
    if (projectIds.length) {
      const idList = `in.(${projectIds.map((id) => encodeURIComponent(id)).join(',')})`;
      const [versRes, cmtsRes, objsRes] = await Promise.all([
        restGet(
          config,
          `review_versions?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,r2_object_key,storage_provider,storage_key&limit=1000`
        ),
        restGet(
          config,
          `review_comments?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}&select=voice_r2_key&limit=2000`
        ),
        restGet(
          config,
          `review_storage_objects?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}&status=in.(uploading,ready)&select=id,object_key&limit=1000`
        )
      ]);
      for (const v of Array.isArray(versRes.data) ? versRes.data : []) {
        const k = v?.r2_object_key || (v?.storage_provider === 'r2' ? v?.storage_key : '') || '';
        if (k) objectKeys.push(k);
      }
      for (const c of Array.isArray(cmtsRes.data) ? cmtsRes.data : []) {
        if (c?.voice_r2_key) objectKeys.push(c.voice_r2_key);
      }
      for (const o of Array.isArray(objsRes.data) ? objsRes.data : []) {
        if (o?.id) storageObjectIds.push(o.id);
        if (o?.object_key) objectKeys.push(o.object_key);
      }

      // 2. DB-first delete (zero zombies): unlink storage refs, remove comments, versions, deliverables
      //    (review_activity_log is append-only; ON DELETE SET NULL preserves audit rows cleanly).
      await restPatch(
        config,
        `review_storage_objects?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        { project_id: null, version_id: null }
      );
      await restDelete(
        config,
        `review_comments?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        adminHeaders
      );
      await restDelete(
        config,
        `review_versions?project_id=${idList}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        adminHeaders
      );
      const delProjs = await restDelete(
        config,
        `review_projects?client_id=eq.${encodeURIComponent(clientId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
        adminHeaders
      );
      if (!delProjs.ok) {
        return jsonResponse(
          { ok: false, error: delProjs.data?.message || 'Could not delete client deliverables. Media was kept intact.' },
          502
        );
      }
    }

    // 3. Delete client row (cascades couples & review_couple_portals) BEFORE deleting R2 objects
    const delCli = await restDelete(
      config,
      `clients?id=eq.${encodeURIComponent(clientId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
      adminHeaders
    );
    if (!delCli.ok) {
      return jsonResponse(
        { ok: false, error: delCli.data?.message || 'Could not delete client from database. Media was kept intact.' },
        502
      );
    }

    // 4. Delete all collected R2 video + voice-note objects & mark storage rows deleted
    const r2Cleanup = await deleteR2ObjectsForKeys(
      config,
      { workspaceId: wsId, storageObjectIds, objectKeys },
      { restGet, restPatch }
    ).catch(() => ({ deletedCount: 0 }));

    await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: null,
      version_id: null,
      event_type: 'client_deleted',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: {
        clientId,
        clientName: client.name || '',
        deletedDeliverablesCount: projectIds.length,
        r2DeletedCount: r2Cleanup.deletedCount
      }
    }).catch(() => null);

    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, { restGet }).catch(() => null);
    return jsonResponse({
      ok: true,
      deletedClientId: clientId,
      deletedDeliverableIds: projectIds,
      r2DeletedCount: r2Cleanup.deletedCount,
      quota
    });
  }

  if (action === 'delete_deliverable') {
    if (!caps.permissions.can_delete_content) {
      return jsonResponse({ ok: false, error: 'You need Delete Deliverables / Cuts permission.' }, 403);
    }
    const projectId = String(body?.projectId || '').trim();
    if (!UUID_RE.test(projectId)) return jsonResponse({ ok: false, error: 'Invalid projectId.' }, 400);

    // 1. Verify project belongs to caller's workspace (blocks cross-workspace IDOR)
    const pCheck = await restGet(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,title,status&limit=1`
    );
    const proj = Array.isArray(pCheck.data) ? pCheck.data[0] || null : null;
    if (!proj) return jsonResponse({ ok: false, error: 'Deliverable not found in your workspace.' }, 404);

    // 2. Collect all R2 video & voice-note keys tied to this deliverable
    const [versRes, cmtsRes, objsRes] = await Promise.all([
      restGet(
        config,
        `review_versions?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,r2_object_key,storage_provider,storage_key&limit=1000`
      ),
      restGet(
        config,
        `review_comments?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=voice_r2_key&limit=2000`
      ),
      restGet(
        config,
        `review_storage_objects?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&status=in.(uploading,ready)&select=id,object_key&limit=1000`
      )
    ]);
    const storageObjectIds = [];
    const objectKeys = [];
    for (const v of Array.isArray(versRes.data) ? versRes.data : []) {
      const k = v?.r2_object_key || (v?.storage_provider === 'r2' ? v?.storage_key : '') || '';
      if (k) objectKeys.push(k);
    }
    for (const c of Array.isArray(cmtsRes.data) ? cmtsRes.data : []) {
      if (c?.voice_r2_key) objectKeys.push(c.voice_r2_key);
    }
    for (const o of Array.isArray(objsRes.data) ? objsRes.data : []) {
      if (o?.id) storageObjectIds.push(o.id);
      if (o?.object_key) objectKeys.push(o.object_key);
    }

    // 3. DB-first delete (zero zombies): unlink storage refs, remove comments, versions, and deliverable
    //    (review_activity_log is append-only; ON DELETE SET NULL preserves audit rows cleanly).
    await restPatch(
      config,
      `review_storage_objects?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
      { project_id: null, version_id: null }
    );
    await restDelete(
      config,
      `review_comments?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
      adminHeaders
    );
    await restDelete(
      config,
      `review_versions?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
      adminHeaders
    );
    const del = await restDelete(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
      adminHeaders
    );
    if (!del.ok) {
      return jsonResponse(
        { ok: false, error: del.data?.message || 'Could not delete deliverable from database. Media was kept intact.' },
        502
      );
    }

    // 4. Clean up R2 video + voice-note objects after DB delete succeeds (404 treated as success)
    const r2Cleanup = await deleteR2ObjectsForKeys(
      config,
      { workspaceId: wsId, storageObjectIds, objectKeys },
      { restGet, restPatch }
    ).catch(() => ({ deletedCount: 0 }));

    await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: null,
      version_id: null,
      event_type: 'deliverable_deleted',
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: {
        projectId,
        title: proj.title || '',
        status: proj.status || '',
        r2DeletedCount: r2Cleanup.deletedCount
      }
    }).catch(() => null);

    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, { restGet }).catch(() => null);
    return jsonResponse({ ok: true, deletedId: projectId, r2DeletedCount: r2Cleanup.deletedCount, quota });
  }

  if (action === 'delete_version') {
    if (!caps.permissions.can_delete_content) {
      return jsonResponse({ ok: false, error: 'You need Delete Deliverables / Cuts permission.' }, 403);
    }
    const projectId = String(body?.projectId || '').trim();
    const versionId = String(body?.versionId || '').trim();
    if (!UUID_RE.test(projectId) || !UUID_RE.test(versionId)) {
      return jsonResponse({ ok: false, error: 'Invalid projectId or versionId.' }, 400);
    }
    const vRes = await restGet(
      config,
      `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=*&limit=1`
    );
    const ver = Array.isArray(vRes.data) ? vRes.data[0] || null : null;
    if (!ver) return jsonResponse({ ok: false, error: 'Version not found.' }, 404);

    // Protect against deleting the last remaining version on a deliverable
    const allVersRes = await restGet(
      config,
      `review_versions?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id&limit=2`
    );
    const allVers = Array.isArray(allVersRes.data) ? allVersRes.data : [];
    if (allVers.length <= 1) {
      return jsonResponse(
        { ok: false, error: 'Cannot delete the last remaining version. Delete the deliverable instead.' },
        400
      );
    }

    // Collect any R2 voice-note objects tied to comments on this version
    const cmtRes = await restGet(
      config,
      `review_comments?version_id=eq.${encodeURIComponent(versionId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=voice_r2_key&limit=500`
    );
    const voiceKeys = (Array.isArray(cmtRes.data) ? cmtRes.data : [])
      .map((c) => c?.voice_r2_key)
      .filter(Boolean);

    const objKey = ver.r2_object_key || (ver.storage_provider === 'r2' ? ver.storage_key : '') || '';

    // 1. Delete review_versions in Postgres FIRST so if the DB ever rejects the
    //    delete, the R2 video stays intact and no zombie version can be created.
    const del = await restDelete(
      config,
      `review_versions?id=eq.${encodeURIComponent(versionId)}&project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
      adminHeaders
    );
    if (!del.ok) {
      return jsonResponse(
        { ok: false, error: del.data?.message || 'Could not delete version from database. Media was kept intact.' },
        502
      );
    }

    // 2. Clean up R2 video + comment voice-note objects after DB delete succeeds
    //    (404 / already-missing R2 objects are treated as success).
    const r2Cleanup = await deleteR2ObjectsForVersion(
      config,
      { versionId, objectKey: objKey, extraObjectKeys: voiceKeys, workspaceId: wsId },
      { restGet, restPatch }
    ).catch(() => ({ deletedCount: 0 }));

    const versionLabel = ver.version_label || `v${ver.version_number || 1}`;
    await appendActivityLog(
      config,
      { restInsert },
      {
        workspace_id: wsId,
        project_id: projectId,
        version_id: null,
        event_type: 'version_deleted',
        actor_type: 'studio_member',
        actor_id: uid,
        actor_name: actorName,
        actor_role: caps.roleName || '',
        metadata: { versionLabel, fileSizeBytes: Number(ver.file_size_bytes) || 0 }
      }
    ).catch(() => null);

    const quota = await resolveWorkspaceQuota(config, wsId, uid, caps.profile, { restGet }).catch(() => null);
    return jsonResponse({
      ok: true,
      deletedId: versionId,
      r2DeletedCount: r2Cleanup.deletedCount,
      quota
    });
  }

  if (action === 'log_activity') {
    const eventType = String(body?.eventType || '').trim();
    const projectId = String(body?.projectId || '').trim();
    const versionId = String(body?.versionId || '').trim() || null;
    if (!UUID_RE.test(projectId) || !ALLOWED_ACTIVITY_EVENTS.has(eventType)) {
      return jsonResponse({ ok: false, error: 'Valid projectId and eventType are required.' }, 400);
    }
    if (eventType === 'version_uploaded' && !caps.permissions.can_upload_cuts) {
      return jsonResponse({ ok: false, error: 'Upload permission required.' }, 403);
    }
    if (['feedback_closed', 'feedback_reopened', 'pin_changed'].includes(eventType) && !caps.permissions.can_manage_links_pins) {
      return jsonResponse({ ok: false, error: 'Links & PINs permission required.' }, 403);
    }
    const event = await appendActivityLog(config, helpers, {
      workspace_id: wsId,
      project_id: projectId,
      version_id: versionId && UUID_RE.test(versionId) ? versionId : null,
      event_type: eventType,
      actor_type: 'studio_member',
      actor_id: uid,
      actor_name: actorName,
      actor_role: caps.roleName,
      metadata: body?.metadata && typeof body.metadata === 'object' ? body.metadata : {}
    });
    return jsonResponse({ ok: true, event }, 201);
  }

  if (action === 'resolve_member_names') {
    const rawIds = Array.isArray(body?.userIds) ? body.userIds : [];
    const ids = [...new Set(rawIds.map((v) => String(v || '').trim()).filter((v) => UUID_RE.test(v)))].slice(0, 100);
    if (!ids.length) return jsonResponse({ ok: true, names: {} });

    const idsCsv = ids.map((id) => encodeURIComponent(id)).join(',');
    const [profsRes, cmtsRes] = await Promise.all([
      restGet(
        config,
        `profiles?id=in.(${idsCsv})&select=id,name,email,workspace_id&limit=100`
      ),
      restGet(
        config,
        `review_comments?workspace_id=eq.${encodeURIComponent(wsId)}&author_user_id=in.(${idsCsv})&select=author_user_id&limit=100`
      )
    ]);
    const allowedFromComments = new Set(
      (Array.isArray(cmtsRes.data) ? cmtsRes.data : []).map((c) => c?.author_user_id).filter(Boolean)
    );
    const names = {};
    for (const p of Array.isArray(profsRes.data) ? profsRes.data : []) {
      if (!p?.id) continue;
      if (p.workspace_id !== wsId && !allowedFromComments.has(p.id)) continue;
      if (!isEmailLikeName(p.name, p.email)) {
        names[p.id] = String(p.name).trim();
      }
    }
    return jsonResponse({ ok: true, names });
  }

  if (action === 'list_activity') {
    const projectId = String(body?.projectId || '').trim();
    if (!UUID_RE.test(projectId)) return jsonResponse({ ok: false, error: 'Invalid projectId.' }, 400);
    const [actRes, projRes, verRes] = await Promise.all([
      restGet(
        config,
        `review_activity_log?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,version_id,event_type,actor_type,actor_id,actor_name,actor_role,metadata,created_at&order=created_at.desc&limit=200`
      ),
      restGet(
        config,
        `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,title,created_at&limit=1`
      ),
      restGet(
        config,
        `review_versions?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,draft_number,version_number,version_label,created_at,approved_for_client_at,approved_for_couple_by_name,approved_for_couple_by_role,approved_by_name&order=created_at.desc&limit=100`
      )
    ]);
    if (!actRes.ok) return jsonResponse({ ok: false, error: 'Could not load activity log.' }, 502);

    const events = Array.isArray(actRes.data) ? [...actRes.data] : [];
    const actorIds = [...new Set(events.map((e) => e?.actor_id).filter((id) => UUID_RE.test(String(id || ''))))];
    if (actorIds.length) {
      const aCsv = actorIds.map((id) => encodeURIComponent(id)).join(',');
      const aRes = await restGet(config, `profiles?id=in.(${aCsv})&select=id,name,email&limit=100`);
      const nameById = new Map();
      for (const p of Array.isArray(aRes.data) ? aRes.data : []) {
        if (p?.id && !isEmailLikeName(p.name, p.email)) {
          nameById.set(p.id, String(p.name).trim());
        }
      }
      for (const ev of events) {
        if (ev?.actor_id && nameById.has(ev.actor_id)) {
          ev.actor_name = nameById.get(ev.actor_id);
        }
      }
    }
    const hasEventType = new Set(events.map((e) => e.event_type));
    const hasVersionUpload = new Set(
      events.filter((e) => e.event_type === 'version_uploaded' && e.version_id).map((e) => e.version_id)
    );
    const hasVersionPromote = new Set(
      events.filter((e) => e.event_type === 'promoted_to_couple_draft' && e.version_id).map((e) => e.version_id)
    );

    const proj = Array.isArray(projRes.data) ? projRes.data[0] || null : null;
    if (proj?.created_at && !hasEventType.has('deliverable_created')) {
      events.push({
        id: `syn-del-${proj.id}`,
        version_id: null,
        event_type: 'deliverable_created',
        actor_type: 'system',
        actor_name: 'Studio',
        actor_role: null,
        metadata: { title: proj.title || '' },
        created_at: proj.created_at,
        synthetic: true
      });
    }

    const vers = Array.isArray(verRes.data) ? verRes.data : [];
    for (const v of vers) {
      const dNum = Math.max(1, Number(v.draft_number) || 1);
      const vNum = Math.max(1, Number(v.version_number) || 1);
      const verLabel = v.version_label || `Draft-${String(dNum).padStart(2, '0')}v${vNum}`;
      const draftLabel = `Draft ${String(dNum).padStart(2, '0')}`;
      if (v.created_at && !hasVersionUpload.has(v.id)) {
        events.push({
          id: `syn-up-${v.id}`,
          version_id: v.id,
          event_type: 'version_uploaded',
          actor_type: 'system',
          actor_name: 'Studio',
          actor_role: null,
          metadata: { versionLabel: verLabel },
          created_at: v.created_at,
          synthetic: true
        });
      }
      if (v.approved_for_client_at && !hasVersionPromote.has(v.id)) {
        events.push({
          id: `syn-ap-${v.id}`,
          version_id: v.id,
          event_type: 'promoted_to_couple_draft',
          actor_type: 'studio_member',
          actor_name: v.approved_for_couple_by_name || v.approved_by_name || 'Studio',
          actor_role: v.approved_for_couple_by_role || null,
          metadata: { versionLabel: verLabel, draftLabel },
          created_at: v.approved_for_client_at,
          synthetic: true
        });
      }
    }

    events.sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
    return jsonResponse({ ok: true, events });
  }

  return jsonResponse({ ok: false, error: 'Unsupported role action.' }, 400);
}
