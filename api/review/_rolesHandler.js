import crypto from 'node:crypto';
import { jsonResponse } from '../_lib/curatorAuth.js';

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
  'version_uploaded',
  'submitted_for_qc',
  'promoted_to_couple_draft',
  'couple_viewed',
  'couple_requested_changes',
  'couple_approved_cut',
  'feedback_closed',
  'feedback_reopened',
  'pin_changed',
  'role_changed'
]);

export const ROLE_ACTIONS = new Set([
  'get_my_capabilities',
  'list_team_and_roles',
  'assign_member_role',
  'save_role',
  'delete_role',
  'invite_team_member',
  'submit_for_qc',
  'promote_to_couple_draft',
  'delete_deliverable',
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

  let role = assign?.role_id ? roles.find((r) => r.id === assign.role_id) || null : null;
  if (!role && (isOwner || prof.role === 'wedhub_admin')) {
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
  if (!entry?.workspace_id || !entry?.project_id || !ALLOWED_ACTIVITY_EVENTS.has(entry.event_type)) {
    return null;
  }
  const actorName = String(entry.actor_name || 'System').trim().slice(0, 160) || 'System';
  const res = await helpers.restInsert(config, 'review_activity_log', {
    workspace_id: entry.workspace_id,
    project_id: entry.project_id,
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
  const [membersProfRes, assignRes, invitesRes] = await Promise.all([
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
      `invites?studio_id=eq.${encodeURIComponent(wsId)}&accepted_at=is.null&select=id,invited_name,invited_email,role,created_at,expires_at&order=created_at.desc&limit=100`
    )
  ]);

  const profs = Array.isArray(membersProfRes.data) ? membersProfRes.data : [];
  const assigns = Array.isArray(assignRes.data) ? assignRes.data : [];
  const invites = Array.isArray(invitesRes.data) ? invitesRes.data : [];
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
    return {
      userId: p.id,
      name: p.name || p.email || 'Member',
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

export async function handleRoleAction(action, body, auth, config, helpers) {
  const { restGet, restPatch, restInsert, adminHeaders } = helpers;
  const uid = auth.user.id;
  const caps = await resolveMemberCapabilities(config, uid, helpers);
  const wsId = caps.workspaceId;
  const actorName = caps.profile?.name || auth.user.email || 'Team Member';

  if (action === 'get_my_capabilities') {
    return jsonResponse({
      ok: true,
      workspaceId: caps.workspaceId,
      roleId: caps.roleId,
      roleName: caps.roleName,
      isSystemOwner: caps.isSystemOwner,
      permissions: caps.permissions
    });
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
    const nextPayload = await buildTeamPayload(config, caps, helpers);
    return jsonResponse({
      ok: true,
      invite: ins.data[0],
      inviteUrl: `https://review.wedhubhq.com/?invite=${encodeURIComponent(token)}`,
      ...nextPayload
    }, 201);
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
    return jsonResponse({ ok: true, version: patchRes.data[0], event });
  }

  if (action === 'delete_deliverable') {
    if (!caps.permissions.can_delete_content) {
      return jsonResponse({ ok: false, error: 'You need Delete Deliverables / Cuts permission.' }, 403);
    }
    const projectId = String(body?.projectId || '').trim();
    if (!UUID_RE.test(projectId)) return jsonResponse({ ok: false, error: 'Invalid projectId.' }, 400);
    const del = await restDelete(
      config,
      `review_projects?id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}`,
      adminHeaders
    );
    if (!del.ok) return jsonResponse({ ok: false, error: 'Could not delete deliverable.' }, 502);
    return jsonResponse({ ok: true, deletedId: projectId });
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

  if (action === 'list_activity') {
    const projectId = String(body?.projectId || '').trim();
    if (!UUID_RE.test(projectId)) return jsonResponse({ ok: false, error: 'Invalid projectId.' }, 400);
    const res = await restGet(
      config,
      `review_activity_log?project_id=eq.${encodeURIComponent(projectId)}&workspace_id=eq.${encodeURIComponent(wsId)}&select=id,version_id,event_type,actor_type,actor_name,actor_role,metadata,created_at&order=created_at.desc&limit=200`
    );
    if (!res.ok) return jsonResponse({ ok: false, error: 'Could not load activity log.' }, 502);
    return jsonResponse({ ok: true, events: Array.isArray(res.data) ? res.data : [] });
  }

  return jsonResponse({ ok: false, error: 'Unsupported role action.' }, 400);
}
