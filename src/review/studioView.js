import {
  assignStudioMemberRole,
  createWorkspaceClientChecked,
  createWorkspaceCoupleChecked,
  deleteStudioRole,
  deleteWorkspaceClientChecked,
  deleteWorkspaceCoupleChecked,
  fetchStudioTeamAndRoles,
  inviteStudioMember,
  removeStudioMember,
  resendStudioInvite,
  revokeStudioInvite,
  saveStudioRole,
  updateWorkspaceClient,
  updateWorkspaceCouple
} from './api.js';
import { closeReviewModal, mountReviewModal, reviewIcons, showToast } from './components.js';
import { emitStorageChanged } from './r2Upload.js';
import { escapeHtml, preserveScroll } from './utils.js';

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YEAR_OPTIONS = ['2025', '2026', '2027', '2028', '2029', '2030'];

const CAPABILITY_LABELS = [
  { key: 'can_upload_cuts', label: 'Upload & Submit Cuts', desc: 'Add internal versions and submit cuts for internal review.' },
  { key: 'can_internal_notes', label: 'Internal Notes & Markers', desc: 'Post, reply, and resolve internal team notes and markers.' },
  { key: 'can_approve_for_couple', label: 'Approve for Couple', desc: 'Promote internal cuts to couple-facing drafts (Draft 01, 02).' },
  { key: 'can_manage_links_pins', label: 'Manage Links & PINs', desc: 'Change share PINs, link modes, and close or reopen feedback.' },
  { key: 'can_manage_clients_deliverables', label: 'Manage Clients & Deliverables', desc: 'Create or edit clients, couples, and new deliverables.' },
  { key: 'can_delete_content', label: 'Delete Deliverables / Cuts', desc: 'Permanently delete deliverables, clients, or couples.' },
  { key: 'can_manage_team_roles', label: 'Manage Team & Roles', desc: 'Invite members, assign roles, and edit custom permissions.' }
];

let activeStudioTab = 'clients'; // clients | team
let studioSearchQuery = '';
let studioFilterClientId = '';
let studioFilterYear = '';
let studioFilterMonth = '';
const studioCollapsedClientIds = new Set();

const teamState = {
  workspaceId: '',
  loaded: false,
  loading: false,
  error: '',
  members: [],
  roles: [],
  invites: [],
  inviting: false,
  busyUserId: '',
  busyInviteId: '',
  busyInviteAction: ''
};

function canManageStudio(profile, capabilities = null) {
  if (capabilities?.permissions) return Boolean(capabilities.permissions.can_manage_clients_deliverables);
  const role = String(profile?.role || '');
  return role !== 'studio_editor';
}

function canManageTeam(profile, capabilities = null) {
  if (capabilities?.permissions) return Boolean(capabilities.permissions.can_manage_team_roles);
  return String(profile?.role || '') === 'studio_admin' || String(profile?.role || '') === 'wedhub_admin';
}

function formatJoinedDate(raw = '') {
  if (!raw) return '-';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function openManageRolesModal({ onUpdated }) {
  let selectedRoleId = teamState.roles[0]?.id || '';
  let creatingNew = false;
  let draftName = '';
  let draftPerms = {};
  let busy = false;
  let errMsg = '';

  const loadRoleIntoDraft = (role) => {
    creatingNew = false;
    selectedRoleId = role?.id || '';
    draftName = role?.name || '';
    draftPerms = {};
    for (const c of CAPABILITY_LABELS) draftPerms[c.key] = Boolean(role?.permissions?.[c.key]);
    errMsg = '';
  };

  if (teamState.roles[0]) loadRoleIntoDraft(teamState.roles[0]);

  const renderModal = () => {
    const activeRole = !creatingNew ? teamState.roles.find((r) => r.id === selectedRoleId) || null : null;
    const isLocked = Boolean(activeRole?.is_system_owner);
    const assignedCount = Number(activeRole?.memberCount) || 0;

    mountReviewModal(
      `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:14px;padding-right:32px;flex-wrap:wrap;">
        <div>
          <h2 style="margin:0;font-size:20px;font-weight:700;color:var(--ink,#f5f5f5);">Manage Roles</h2>
          <p style="margin:4px 0 0;font-size:12.5px;color:#9a9a9a;">Customize capability switches for your Studio team.</p>
        </div>
        <button type="button" class="review-ss-btn-outline" id="rmr-new-role-btn" ${busy ? 'disabled' : ''}>+ Create Custom Role</button>
      </div>

      ${errMsg ? `<div class="review-ss-error" style="margin-bottom:12px;">${escapeHtml(errMsg)}</div>` : ''}

      <div class="review-roles-layout">
        <div class="review-roles-sidebar">
          ${teamState.roles
            .map(
              (r) => `
            <button type="button" class="review-roles-item ${!creatingNew && r.id === selectedRoleId ? 'is-active' : ''}" data-rmr-role-id="${escapeHtml(r.id)}">
              <span>${escapeHtml(r.name)}</span>
              ${
                r.is_system_owner
                  ? `<span class="review-roles-lock">Locked</span>`
                  : `<span class="review-roles-count">${Number(r.memberCount) || 0}</span>`
              }
            </button>`
            )
            .join('')}
        </div>

        <form class="review-roles-editor" id="rmr-form">
          <div class="review-ss-field" style="margin-bottom:12px;">
            <label class="review-ss-label" for="rmr-name">ROLE NAME</label>
            <input class="review-input" id="rmr-name" type="text" maxlength="80" value="${escapeHtml(draftName)}" placeholder="e.g. Team Lead" ${isLocked ? 'disabled' : 'required'} />
          </div>

          <div class="review-roles-toggles">
            ${CAPABILITY_LABELS.map(
              (c) => `
              <label class="review-role-toggle-row ${isLocked ? 'is-disabled' : ''}">
                <div style="min-width:0;">
                  <div class="review-role-toggle-label">${escapeHtml(c.label)}</div>
                  <div class="review-role-toggle-desc">${escapeHtml(c.desc)}</div>
                </div>
                <input type="checkbox" data-rmr-perm="${escapeHtml(c.key)}" ${draftPerms[c.key] ? 'checked' : ''} ${isLocked ? 'disabled' : ''} />
              </label>`
            ).join('')}
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:14px;flex-wrap:wrap;">
            ${
              !creatingNew && activeRole && !isLocked
                ? `<button type="button" class="review-acc-btn-dark is-danger" id="rmr-delete-btn" ${busy || assignedCount > 0 ? 'disabled' : ''} title="${assignedCount > 0 ? 'Reassign all members before deleting this role' : 'Delete role'}">Delete Role</button>`
                : `<span></span>`
            }
            <div style="display:flex;gap:8px;">
              <button type="button" class="review-acc-btn-dark" id="rmr-close-btn" ${busy ? 'disabled' : ''}>Close</button>
              ${
                !isLocked
                  ? `<button type="submit" class="review-acc-btn-gold" id="rmr-save-btn" ${busy ? 'disabled' : ''}>${busy ? 'Saving...' : creatingNew ? 'Create Role' : 'Save Role'}</button>`
                  : ''
              }
            </div>
          </div>
        </form>
      </div>
      `,
      { wide: true }
    );

    document.getElementById('rmr-close-btn')?.addEventListener('click', closeReviewModal);
    document.getElementById('rmr-new-role-btn')?.addEventListener('click', () => {
      creatingNew = true;
      selectedRoleId = '';
      draftName = '';
      draftPerms = {
        can_upload_cuts: true,
        can_internal_notes: true,
        can_approve_for_couple: false,
        can_manage_links_pins: false,
        can_manage_clients_deliverables: false,
        can_delete_content: false,
        can_manage_team_roles: false
      };
      errMsg = '';
      renderModal();
      document.getElementById('rmr-name')?.focus();
    });

    document.querySelectorAll('[data-rmr-role-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = teamState.roles.find((item) => item.id === btn.dataset.rmrRoleId);
        if (r) {
          loadRoleIntoDraft(r);
          renderModal();
        }
      });
    });

    document.querySelectorAll('[data-rmr-perm]').forEach((cb) => {
      cb.addEventListener('change', (e) => {
        draftPerms[cb.dataset.rmrPerm] = Boolean(e.target.checked);
      });
    });

    document.getElementById('rmr-delete-btn')?.addEventListener('click', async () => {
      if (!activeRole || busy) return;
      busy = true;
      errMsg = '';
      renderModal();
      const res = await deleteStudioRole(activeRole.id);
      busy = false;
      if (!res.ok) {
        errMsg = res.error || 'Could not delete role.';
        renderModal();
        return;
      }
      teamState.roles = res.roles || [];
      teamState.members = res.members || [];
      if (teamState.roles[0]) loadRoleIntoDraft(teamState.roles[0]);
      showToast('Role deleted.', 'success');
      onUpdated?.(res.myCapabilities);
      renderModal();
    });

    document.getElementById('rmr-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (isLocked || busy) return;
      const cleanName = String(document.getElementById('rmr-name')?.value || draftName).trim();
      if (!cleanName) {
        errMsg = 'Role name is required.';
        renderModal();
        return;
      }
      draftName = cleanName;
      busy = true;
      errMsg = '';
      renderModal();
      const res = await saveStudioRole({
        roleId: creatingNew ? '' : selectedRoleId,
        name: cleanName,
        permissions: draftPerms
      });
      busy = false;
      if (!res.ok) {
        errMsg = res.error || 'Could not save role.';
        renderModal();
        return;
      }
      teamState.roles = res.roles || [];
      teamState.members = res.members || [];
      const saved = teamState.roles.find((r) => r.name.toLowerCase() === cleanName.toLowerCase()) || teamState.roles[0];
      if (saved) loadRoleIntoDraft(saved);
      showToast(creatingNew ? 'Custom role created.' : 'Role saved.', 'success');
      onUpdated?.(res.myCapabilities);
      renderModal();
    });
  };

  renderModal();
}

function renderTeamTabHtml({ canManageTeamFlag, currentUserId = '' }) {
  if (teamState.loading && !teamState.loaded) {
    return `<div class="review-ss-empty">Loading team members and roles...</div>`;
  }
  return `
    ${teamState.error ? `<div class="review-ss-error">${escapeHtml(teamState.error)}</div>` : ''}
    <div class="review-ss-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
        <div style="font-weight:700;font-size:14px;color:var(--ink,#f2f2f2);">Studio Members (${teamState.members.length})</div>
        ${
          canManageTeamFlag
            ? `<button type="button" class="review-ss-btn-outline" id="rst-manage-roles-btn">Manage Roles</button>`
            : ''
        }
      </div>

      ${
        teamState.members.length === 0
          ? `<div style="font-size:13px;color:#9a9a9a;padding:8px 0;">No studio members found yet.</div>`
          : `<div class="review-ss-list">
              ${teamState.members
                .map((m) => {
                  const disableSelect = !canManageTeamFlag || m.isWorkspaceOwner || teamState.busyUserId === m.userId;
                  const canRemoveMember =
                    canManageTeamFlag && !m.isWorkspaceOwner && m.userId !== currentUserId;
                  return `
                    <div class="review-ss-row">
                      <div class="review-ss-row-main">
                        <div class="review-ss-row-title-line">
                          <span class="review-ss-row-title">${escapeHtml(m.name)}</span>
                          ${m.isWorkspaceOwner ? `<span class="review-roles-lock">Owner</span>` : ''}
                        </div>
                        <div class="review-ss-row-meta">${escapeHtml(m.email)}${m.joinedAt ? ` · Joined ${escapeHtml(formatJoinedDate(m.joinedAt))}` : ''}</div>
                      </div>
                      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                        <select
                          class="review-select"
                          style="width:auto;min-width:190px;"
                          data-rst-member-role="${escapeHtml(m.userId)}"
                          ${disableSelect ? 'disabled' : ''}
                          aria-label="Role for ${escapeHtml(m.name)}"
                        >
                          ${teamState.roles
                            .map((r) => `<option value="${escapeHtml(r.id)}" ${r.id === m.roleId ? 'selected' : ''}>${escapeHtml(r.name)}</option>`)
                            .join('')}
                        </select>
                        ${
                          canRemoveMember
                            ? `<button type="button" class="review-studio-link is-danger" data-rst-remove-member="${escapeHtml(m.userId)}" ${teamState.busyUserId === m.userId ? 'disabled' : ''}>Remove</button>`
                            : ''
                        }
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>`
      }

      ${
        teamState.invites.length > 0
          ? `<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line,#2A2A2A);">
              <div class="review-ss-label" style="margin-bottom:8px;">PENDING INVITES (${teamState.invites.length})</div>
              <div class="review-ss-list">
                ${teamState.invites
                  .map((inv) => {
                    const isBusy = teamState.busyInviteId === inv.id;
                    const isResending = isBusy && teamState.busyInviteAction === 'resend';
                    const isRevoking = isBusy && teamState.busyInviteAction === 'revoke';
                    return `
                  <div class="review-ss-row">
                    <div class="review-ss-row-main">
                      <div class="review-ss-row-title">${escapeHtml(inv.invited_name || inv.invited_email)}</div>
                      <div class="review-ss-row-meta">${escapeHtml(inv.invited_email)} · Default role: Editor · Pending</div>
                    </div>
                    ${
                      canManageTeamFlag
                        ? `<div class="review-team-invite-actions">
                            <button type="button" class="review-studio-link" data-rst-copy-invite="${escapeHtml(inv.inviteUrl || '')}" ${!inv.inviteUrl ? 'disabled' : ''}>Copy Link</button>
                            <button type="button" class="review-studio-link" data-rst-resend-invite="${escapeHtml(inv.id)}" ${isBusy ? 'disabled' : ''}>${isResending ? 'Resending...' : 'Resend'}</button>
                            <button type="button" class="review-studio-link is-danger" data-rst-revoke-invite="${escapeHtml(inv.id)}" ${isBusy ? 'disabled' : ''}>${isRevoking ? 'Removing...' : 'Remove'}</button>
                          </div>`
                        : ''
                    }
                  </div>`;
                  })
                  .join('')}
              </div>
            </div>`
          : ''
      }

      ${
        canManageTeamFlag
          ? `<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line,#2A2A2A);">
              <div style="font-weight:700;font-size:13.5px;color:var(--ink,#f0f0f0);margin-bottom:4px;">Invite Team Member</div>
              <div style="font-size:12px;color:#9a9a9a;margin-bottom:10px;">New invites default to the <strong>Editor</strong> role. You can reassign roles anytime.</div>
              <form id="rst-invite-form" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <input class="review-input" id="rst-inv-name" type="text" placeholder="Member name" style="flex:1;min-width:140px;" required />
                <input class="review-input" id="rst-inv-email" type="email" placeholder="editor@studio.com" style="flex:1.5;min-width:180px;" required />
                <button type="submit" class="review-ss-btn-outline" id="rst-inv-submit" ${teamState.inviting ? 'disabled' : ''}>${teamState.inviting ? 'Inviting...' : '+ Send Invite'}</button>
              </form>
            </div>`
          : `<div style="margin-top:14px;font-size:12px;color:#7c7c84;">Only members with Manage Team &amp; Roles permission can invite members or edit roles.</div>`
      }
    </div>
  `;
}

function openAddClientModal({ profile, onSaved }) {
  mountReviewModal(`
    <h2 class="review-modal-title">Add Client</h2>
    <p class="review-modal-sub">Photographer or filmmaking studio added to your shared directory.</p>
    <form id="rev-st-add-client-form">
      <div class="review-modal-rows">
        <div class="review-modal-row">
          <label class="review-modal-label" for="rst-cli-name">Name</label>
          <div class="review-modal-control">
            <input class="field-input review-modal-input-inline" id="rst-cli-name" placeholder="e.g. Knot &amp; Frame Studio" maxlength="160" required />
          </div>
        </div>
        <div class="review-modal-row">
          <label class="review-modal-label" for="rst-cli-email">Email</label>
          <div class="review-modal-control">
            <input class="field-input review-modal-input-inline" type="email" id="rst-cli-email" placeholder="Optional - hello@studio.com" maxlength="200" />
          </div>
        </div>
      </div>
      <div id="rst-cli-err" style="display:none;color:#f87171;font-size:12.5px;margin-top:10px;"></div>
      <div class="review-modal-footer">
        <button type="button" class="review-btn" id="rst-cli-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="rst-cli-submit">Add Client</button>
      </div>
    </form>
  `);
  document.getElementById('rst-cli-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rst-cli-name')?.focus();
  document.getElementById('rev-st-add-client-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('rst-cli-err');
    const btn = document.getElementById('rst-cli-submit');
    const name = String(document.getElementById('rst-cli-name')?.value || '').trim();
    const contactEmail = String(document.getElementById('rst-cli-email')?.value || '').trim();
    if (btn) btn.disabled = true;
    const res = await createWorkspaceClientChecked({
      name,
      contactEmail
    });
    if (btn) btn.disabled = false;
    if (!res?.ok || res.error || !res.client) {
      if (errEl) {
        errEl.textContent = res?.error || 'Could not add client.';
        errEl.style.display = 'block';
      }
      return;
    }
    closeReviewModal();
    showToast(`Added client "${res.client.name}".`, 'success');
    onSaved?.(res.client);
  });
}

function openEditClientModal({ client, onSaved }) {
  mountReviewModal(`
    <h2 class="review-modal-title">Edit Client</h2>
    <p class="review-modal-sub">Updates reflect across your shared Studio directory.</p>
    <form id="rev-st-edit-client-form">
      <div class="review-modal-rows">
        <div class="review-modal-row">
          <label class="review-modal-label" for="rst-ecli-name">Name</label>
          <div class="review-modal-control">
            <input class="field-input review-modal-input-inline" id="rst-ecli-name" value="${escapeHtml(client.name)}" maxlength="160" required />
          </div>
        </div>
        <div class="review-modal-row">
          <label class="review-modal-label" for="rst-ecli-email">Email</label>
          <div class="review-modal-control">
            <input class="field-input review-modal-input-inline" type="email" id="rst-ecli-email" value="${escapeHtml(client.contact_email || '')}" placeholder="Optional - hello@studio.com" maxlength="200" />
          </div>
        </div>
      </div>
      <div id="rst-ecli-err" style="display:none;color:#f87171;font-size:12.5px;margin-top:10px;"></div>
      <div class="review-modal-footer">
        <button type="button" class="review-btn" id="rst-ecli-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="rst-ecli-submit">Save Changes</button>
      </div>
    </form>
  `);
  document.getElementById('rst-ecli-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rev-st-edit-client-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('rst-ecli-err');
    const btn = document.getElementById('rst-ecli-submit');
    const name = String(document.getElementById('rst-ecli-name')?.value || '').trim();
    const contactEmail = String(document.getElementById('rst-ecli-email')?.value || '').trim();
    if (btn) btn.disabled = true;
    const res = await updateWorkspaceClient(client.id, { name, contactEmail });
    if (btn) btn.disabled = false;
    if (res.error) {
      if (errEl) {
        errEl.textContent = res.error;
        errEl.style.display = 'block';
      }
      return;
    }
    closeReviewModal();
    showToast(`Updated client "${res.client.name}".`, 'success');
    onSaved?.();
  });
}

function openDeleteClientModal({ client, coupleCount, deliverableCount, onDeleted }) {
  const delLabel = deliverableCount === 1 ? 'deliverable' : 'deliverables';
  const cpLabel = coupleCount === 1 ? 'couple' : 'couples';
  mountReviewModal(`
    <h2 style="margin:0 0 8px;font-size:19px;font-weight:700;color:var(--ink,#f0f0f0);">Delete ${escapeHtml(client.name)}?</h2>
    <p style="margin:0 0 18px;font-size:13px;color:#b5b5b5;line-height:1.55;">
      Delete <strong>${escapeHtml(client.name)}</strong> and its ${deliverableCount} ${delLabel}${coupleCount ? ` (${coupleCount} ${cpLabel})` : ''}?
      This will permanently delete all linked couples, deliverables, versions, comments, and uploaded media. This cannot be undone.
    </p>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button type="button" class="review-btn" id="rst-dcli-cancel">Cancel</button>
      <button type="button" class="review-btn review-btn--danger-solid" id="rst-dcli-confirm">Delete Client</button>
    </div>
  `);
  document.getElementById('rst-dcli-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rst-dcli-confirm')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Deleting...';
    const res = await deleteWorkspaceClientChecked(client.id);
    if (!res?.ok || res.error) {
      btn.disabled = false;
      btn.textContent = 'Delete Client';
      showToast(res?.error || 'Could not delete client.', 'error');
      return;
    }
    emitStorageChanged(res.quota || null);
    closeReviewModal();
    showToast(`Deleted "${client.name}".`, 'success');
    onDeleted?.(res);
  });
}

function openAddCoupleModal({ profile, client, onSaved }) {
  mountReviewModal(`
    <h2 class="review-modal-title">Add Couple</h2>
    <p class="review-modal-sub">Under <strong>${escapeHtml(client.name)}</strong></p>
    <form id="rev-st-add-couple-form">
      <div class="review-modal-rows">
        <div class="review-modal-row">
          <label class="review-modal-label" for="rst-cp-names">Names</label>
          <div class="review-modal-control">
            <input class="field-input review-modal-input-inline" id="rst-cp-names" placeholder="e.g. Asha &amp; Dev" maxlength="160" required />
          </div>
        </div>
        <div class="review-modal-row">
          <label class="review-modal-label" for="rst-cp-month">Wedding</label>
          <div class="review-modal-control">
            <select class="field-select review-modal-select-fit" id="rst-cp-month" aria-label="Wedding month">
              ${MONTH_LABELS.map((m) => `<option value="${m}" ${m === 'Dec' ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
            <select class="field-select review-modal-select-fit" id="rst-cp-year" aria-label="Wedding year">
              ${YEAR_OPTIONS.map((y) => `<option value="${y}" ${y === '2026' ? 'selected' : ''}>${y}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>
      <div id="rst-cp-err" style="display:none;color:#f87171;font-size:12.5px;margin-top:10px;"></div>
      <div class="review-modal-footer">
        <button type="button" class="review-btn" id="rst-cp-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="rst-cp-submit">Add Couple</button>
      </div>
    </form>
  `);
  document.getElementById('rst-cp-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rst-cp-names')?.focus();
  document.getElementById('rev-st-add-couple-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('rst-cp-err');
    const btn = document.getElementById('rst-cp-submit');
    const names = String(document.getElementById('rst-cp-names')?.value || '').trim();
    const weddingMonth = String(document.getElementById('rst-cp-month')?.value || '');
    const weddingYear = String(document.getElementById('rst-cp-year')?.value || '');
    if (btn) btn.disabled = true;
    const res = await createWorkspaceCoupleChecked({
      clientId: client.id,
      names,
      weddingMonth,
      weddingYear
    });
    if (btn) btn.disabled = false;
    if (!res?.ok || res.error) {
      if (errEl) {
        errEl.textContent = res?.error || 'Could not add couple.';
        errEl.style.display = 'block';
      }
      return;
    }
    studioCollapsedClientIds.delete(client.id);
    closeReviewModal();
    const pinSuffix = res.reviewPortal?.pin && res.reviewPortal.pin !== '****' ? ` (Portal PIN ${res.reviewPortal.pin})` : '';
    showToast(`Added "${res.couple?.names || names}"${pinSuffix}.`, 'success');
    onSaved?.(res.couple, res.reviewPortal || null);
  });
}

function openEditCoupleModal({ client, couple, onSaved }) {
  const curMonth = couple.weddingMonth || 'Dec';
  const curYear = couple.weddingYear || '2026';
  mountReviewModal(`
    <h2 class="review-modal-title">Edit Couple</h2>
    <p class="review-modal-sub">Under <strong>${escapeHtml(client.name)}</strong></p>
    <form id="rev-st-edit-couple-form">
      <div class="review-modal-rows">
        <div class="review-modal-row">
          <label class="review-modal-label" for="rst-ecp-names">Names</label>
          <div class="review-modal-control">
            <input class="field-input review-modal-input-inline" id="rst-ecp-names" value="${escapeHtml(couple.names)}" maxlength="160" required />
          </div>
        </div>
        <div class="review-modal-row">
          <label class="review-modal-label" for="rst-ecp-month">Wedding</label>
          <div class="review-modal-control">
            <select class="field-select review-modal-select-fit" id="rst-ecp-month" aria-label="Wedding month">
              ${MONTH_LABELS.map((m) => `<option value="${m}" ${m === curMonth ? 'selected' : ''}>${m}</option>`).join('')}
            </select>
            <select class="field-select review-modal-select-fit" id="rst-ecp-year" aria-label="Wedding year">
              ${YEAR_OPTIONS.map((y) => `<option value="${y}" ${y === curYear ? 'selected' : ''}>${y}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>
      <div id="rst-ecp-err" style="display:none;color:#f87171;font-size:12.5px;margin-top:10px;"></div>
      <div class="review-modal-footer">
        <button type="button" class="review-btn" id="rst-ecp-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="rst-ecp-submit">Save Changes</button>
      </div>
    </form>
  `);
  document.getElementById('rst-ecp-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rev-st-edit-couple-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('rst-ecp-err');
    const btn = document.getElementById('rst-ecp-submit');
    const names = String(document.getElementById('rst-ecp-names')?.value || '').trim();
    const weddingMonth = String(document.getElementById('rst-ecp-month')?.value || '');
    const weddingYear = String(document.getElementById('rst-ecp-year')?.value || '');
    if (btn) btn.disabled = true;
    const res = await updateWorkspaceCouple(couple.id, { names, weddingMonth, weddingYear });
    if (btn) btn.disabled = false;
    if (res.error) {
      if (errEl) {
        errEl.textContent = res.error;
        errEl.style.display = 'block';
      }
      return;
    }
    closeReviewModal();
    showToast(`Updated "${res.couple.names}".`, 'success');
    onSaved?.();
  });
}

function openDeleteCoupleModal({ couple, deliverableCount = 0, onDeleted }) {
  const delLabel = deliverableCount === 1 ? 'deliverable' : 'deliverables';
  mountReviewModal(`
    <h2 style="margin:0 0 8px;font-size:19px;font-weight:700;color:var(--ink,#f0f0f0);">Delete ${escapeHtml(couple.names)}?</h2>
    <p style="margin:0 0 18px;font-size:13px;color:#b5b5b5;line-height:1.55;">
      Delete <strong>${escapeHtml(couple.names)}</strong> and its ${deliverableCount} ${delLabel}?
      This will permanently delete all linked deliverables, versions, comments, portal links, and uploaded media. This cannot be undone.
    </p>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      <button type="button" class="review-btn" id="rst-dcp-cancel">Cancel</button>
      <button type="button" class="review-btn review-btn--danger-solid" id="rst-dcp-confirm">Delete Couple</button>
    </div>
  `);
  document.getElementById('rst-dcp-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rst-dcp-confirm')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Deleting...';
    const res = await deleteWorkspaceCoupleChecked(couple.id);
    if (!res?.ok || res.error) {
      btn.disabled = false;
      btn.textContent = 'Delete Couple';
      showToast(res?.error || 'Could not delete couple.', 'error');
      return;
    }
    emitStorageChanged(res.quota || null);
    closeReviewModal();
    showToast(`Deleted "${couple.names}".`, 'success');
    onDeleted?.(res);
  });
}

export function renderStudioView({ profile, bundle, capabilities = null }) {
  const { clients = [], couples = [], projects = [], reviewCouplePortals = [] } = bundle;
  const canManage = canManageStudio(profile, capabilities);
  const canManageTeamFlag = canManageTeam(profile, capabilities);
  const canManageLinks = capabilities?.permissions
    ? Boolean(capabilities.permissions.can_manage_links_pins)
    : profile?.role !== 'studio_editor';
  const portalByCoupleId = new Map(reviewCouplePortals.map((rp) => [rp.couple_id, rp]));
  if (teamState.workspaceId !== (profile?.workspace_id || '')) {
    teamState.workspaceId = profile?.workspace_id || '';
    teamState.loaded = false;
    teamState.loading = false;
    teamState.error = '';
    teamState.members = [];
    teamState.roles = [];
    teamState.invites = [];
  }

  const couplesByClient = new Map();
  for (const cp of couples) {
    if (!couplesByClient.has(cp.client_id)) couplesByClient.set(cp.client_id, []);
    couplesByClient.get(cp.client_id).push(cp);
  }

  const deliverablesByCouple = new Map();
  for (const proj of projects) {
    if (!proj.couple_id) continue;
    deliverablesByCouple.set(proj.couple_id, (deliverablesByCouple.get(proj.couple_id) || 0) + 1);
  }

  const yearsSet = new Set();
  for (const cp of couples) {
    if (cp.weddingYear) yearsSet.add(cp.weddingYear);
  }
  const yearsList = Array.from(yearsSet).sort();

  const q = studioSearchQuery.trim().toLowerCase();
  const hasFilter = Boolean(q || studioFilterClientId || studioFilterYear || studioFilterMonth);

  const visibleEntries = clients
    .filter((cli) => !studioFilterClientId || cli.id === studioFilterClientId)
    .map((cli) => {
      const cliCouples = couplesByClient.get(cli.id) || [];
      const cliMatchesQ =
        !q ||
        String(cli.name || '').toLowerCase().includes(q) ||
        String(cli.contact_email || '').toLowerCase().includes(q);

      const filteredCouples = cliCouples.filter((cp) => {
        const moIdx = MONTH_LABELS.findIndex((m) => m.toLowerCase() === String(cp.weddingMonth || '').toLowerCase());
        const moNum = moIdx >= 0 ? String(moIdx + 1) : '';
        if (studioFilterYear && cp.weddingYear !== studioFilterYear) return false;
        if (studioFilterMonth && moNum !== studioFilterMonth) return false;
        if (q && !cliMatchesQ) {
          return String(cp.names || '').toLowerCase().includes(q);
        }
        return true;
      });

      if (hasFilter && filteredCouples.length === 0 && !cliMatchesQ) return null;
      if ((studioFilterYear || studioFilterMonth) && filteredCouples.length === 0) return null;
      return {
        client: cli,
        totalCouples: cliCouples.length,
        couples: q && cliMatchesQ && !studioFilterYear && !studioFilterMonth ? cliCouples : filteredCouples
      };
    })
    .filter(Boolean);

  const clientCardsHtml =
    clients.length === 0
      ? `
        <div class="review-flat-empty">
          <div style="font-weight:700;font-size:15px;margin-bottom:6px;color:var(--ink,#f0f0f0);">No clients added yet</div>
          <div style="font-size:13px;color:var(--ink-soft);margin-bottom:16px;">
            Create your shared Clients &amp; Couples directory here - every WedHub app uses this list automatically.
          </div>
          ${canManage ? `<button type="button" class="review-cta-primary" id="rst-empty-add-client">+ Add Client</button>` : ''}
        </div>`
      : visibleEntries.length === 0
        ? `<div class="review-flat-empty">No clients or couples match your current search or filters.</div>`
        : visibleEntries
            .map(({ client, totalCouples, couples: list }) => {
              const isExpanded = hasFilter || !studioCollapsedClientIds.has(client.id);
              const showList = list.length > 0 && isExpanded;
              return `
                <div class="review-studio-client-card" data-studio-client-card="${escapeHtml(client.id)}">
                  <div class="review-studio-client-head">
                    <button type="button" class="cp-client-toggle review-studio-client-toggle" data-rst-toggle-client="${escapeHtml(client.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
                      <h3 class="review-studio-client-name">${escapeHtml(client.name)}</h3>
                      <span class="review-studio-meta">· ${totalCouples} ${totalCouples === 1 ? 'Couple' : 'Couples'}</span>
                      ${client.contact_email ? `<span class="review-studio-meta">· ${escapeHtml(client.contact_email)}</span>` : ''}
                    </button>
                    ${
                      canManage
                        ? `<div class="review-studio-actions">
                            <button type="button" class="review-btn-subtle rst-add-couple-btn" data-client-id="${escapeHtml(client.id)}">+ Add Couple</button>
                            <button type="button" class="review-studio-link rst-edit-client-btn" data-client-id="${escapeHtml(client.id)}">Edit</button>
                            <button type="button" class="review-studio-link is-danger rst-delete-client-btn" data-client-id="${escapeHtml(client.id)}">Delete</button>
                          </div>`
                        : ''
                    }
                  </div>
                  ${
                    showList
                      ? `<div class="review-studio-couple-list">
                          ${list
                            .map((cp) => {
                              const dateLabel = [cp.weddingMonth, cp.weddingYear].filter(Boolean).join(' ') || cp.wedding_date || '';
                              const delCount = deliverablesByCouple.get(cp.id) || 0;
                              const portal = portalByCoupleId.get(cp.id) || null;
                              const portalUrl = portal?.slug ? `${window.location.origin}/${portal.slug}` : '';
                              const visiblePin = canManageLinks && portal?.pin && portal.pin !== '****' ? portal.pin : '';
                              return `
                                <div class="review-studio-couple-row" data-studio-couple-row="${escapeHtml(cp.id)}">
                                  <div class="review-studio-couple-info">
                                    <strong class="review-studio-couple-name">${escapeHtml(cp.names)}</strong>
                                    ${dateLabel ? `<span class="review-studio-meta">· ${escapeHtml(dateLabel)}</span>` : ''}
                                    ${visiblePin ? `<span class="review-studio-meta">· PIN ${escapeHtml(visiblePin)}</span>` : ''}
                                    ${
                                      portalUrl
                                        ? `<span class="review-studio-meta">·</span><a class="review-studio-portal-link" href="${escapeHtml(portalUrl)}" target="_blank" rel="noopener noreferrer" title="Open Couple Portal">Open Portal →</a>`
                                        : delCount > 0
                                          ? `<span class="review-studio-meta">·</span><button type="button" class="review-studio-portal-link rst-open-couple-portal-btn" data-client-id="${escapeHtml(client.id)}" data-couple-names="${escapeHtml(cp.names)}" title="View this couple in Projects">${delCount} Deliverable${delCount === 1 ? '' : 's'} →</button>`
                                          : ''
                                    }
                                  </div>
                                  ${
                                    canManage
                                      ? `<div class="review-studio-actions">
                                          <button type="button" class="review-studio-link rst-edit-couple-btn" data-client-id="${escapeHtml(client.id)}" data-couple-id="${escapeHtml(cp.id)}">Edit</button>
                                          <button type="button" class="review-studio-link is-danger rst-delete-couple-btn" data-client-id="${escapeHtml(client.id)}" data-couple-id="${escapeHtml(cp.id)}">Delete</button>
                                        </div>`
                                      : ''
                                  }
                                </div>
                              `;
                            })
                            .join('')}
                        </div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('');

  return `
    <div>
      <div class="section-header" style="margin-bottom:18px;flex-wrap:wrap;gap:12px;">
        <div style="display:flex;align-items:center;gap:18px;flex-wrap:wrap;">
          <div>
            <h2 class="section-title" style="font-size:20px;color:var(--ink,#f0f0f0);">Studio</h2>
            <div style="font-size:12.5px;color:#9a9a9a;margin-top:2px;font-variant-numeric:tabular-nums;">
              ${
                activeStudioTab === 'team'
                  ? `${teamState.members.length} Member${teamState.members.length === 1 ? '' : 's'} · ${teamState.roles.length || 4} Roles`
                  : `${clients.length} Client${clients.length === 1 ? '' : 's'} · ${couples.length} Couple${couples.length === 1 ? '' : 's'}`
              }
            </div>
          </div>
          <div class="review-ss-tabs" role="tablist" aria-label="Studio sections">
            <button type="button" role="tab" aria-selected="${activeStudioTab === 'clients' ? 'true' : 'false'}" class="review-ss-tab ${activeStudioTab === 'clients' ? 'is-active' : ''}" data-rst-tab="clients">Clients &amp; Couples</button>
            <button type="button" role="tab" aria-selected="${activeStudioTab === 'team' ? 'true' : 'false'}" class="review-ss-tab ${activeStudioTab === 'team' ? 'is-active' : ''}" data-rst-tab="team">Team${teamState.loaded ? ` (${teamState.members.length})` : ''}</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
          <button type="button" class="review-btn-subtle" id="rst-goto-portals">Projects →</button>
          ${activeStudioTab === 'clients' && canManage ? `<button type="button" class="review-cta-primary" id="rst-add-client-btn">+ Add Client</button>` : ''}
        </div>
      </div>

      ${
        activeStudioTab === 'team'
          ? renderTeamTabHtml({ canManageTeamFlag, currentUserId: profile?.id || '' })
          : `
      ${
        clients.length > 0
          ? `
        <div class="review-flat-filter-bar">
          <div class="search-pill-wrap review-filter-search">
            ${reviewIcons.search}
            <input
              class="search-pill-input"
              id="rst-client-search"
              type="text"
              placeholder="Search client, email, or couple..."
              value="${escapeHtml(studioSearchQuery)}"
            />
            ${studioSearchQuery ? `<button type="button" class="search-clear-btn" id="rst-clear-search">✕</button>` : ''}
          </div>
          <div class="review-filter-controls">
            <select class="field-select review-toolbar-select" id="rst-flt-client" aria-label="Filter by client">
              <option value="">All Clients</option>
              ${clients.map((c) => `<option value="${escapeHtml(c.id)}" ${studioFilterClientId === c.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
            </select>
            <select class="field-select review-toolbar-select" id="rst-flt-year" aria-label="Filter by year">
              <option value="">All Years</option>
              ${yearsList.map((yr) => `<option value="${escapeHtml(yr)}" ${studioFilterYear === yr ? 'selected' : ''}>${escapeHtml(yr)}</option>`).join('')}
            </select>
            <select class="field-select review-toolbar-select" id="rst-flt-month" aria-label="Filter by month">
              <option value="">All Months</option>
              ${MONTH_LABELS.map((lbl, idx) => `<option value="${idx + 1}" ${studioFilterMonth === String(idx + 1) ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
          </div>
        </div>`
          : ''
      }

      ${clientCardsHtml}
      `
      }
    </div>
  `;
}

export function bindStudioEvents({ profile, bundle, capabilities = null, onCapabilitiesUpdated, onNavigateProjects, onNavigatePortals, onOpenCoupleInPortal, onClientDeleted, onCoupleDeleted, onReload }) {
  const { clients = [], couples = [], projects = [] } = bundle;
  const clientById = new Map(clients.map((c) => [c.id, c]));
  const coupleById = new Map(couples.map((cp) => [cp.id, cp]));

  const loadTeam = async (force = false) => {
    if (teamState.loading || (teamState.loaded && !force)) return;
    teamState.loading = true;
    teamState.error = '';
    onReload({ localOnly: true });
    const res = await fetchStudioTeamAndRoles();
    teamState.loading = false;
    teamState.loaded = true;
    if (!res.ok) {
      teamState.error = res.error || 'Could not load team & roles.';
    } else {
      teamState.members = Array.isArray(res.members) ? res.members : [];
      teamState.roles = Array.isArray(res.roles) ? res.roles : [];
      teamState.invites = Array.isArray(res.invites) ? res.invites : [];
      if (res.myCapabilities) onCapabilitiesUpdated?.(res.myCapabilities);
    }
    onReload({ localOnly: true });
  };

  document.querySelectorAll('[data-rst-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.rstTab;
      if (!next || next === activeStudioTab) return;
      activeStudioTab = next;
      onReload({ localOnly: true });
      if (next === 'team') loadTeam(false);
    });
  });

  if (activeStudioTab === 'team' && !teamState.loaded && !teamState.loading && !teamState.error) {
    loadTeam(false);
  }

  document.getElementById('rst-manage-roles-btn')?.addEventListener('click', () => {
    openManageRolesModal({
      onUpdated: (nextCaps) => {
        if (nextCaps) onCapabilitiesUpdated?.(nextCaps);
        onReload({ localOnly: true });
      }
    });
  });

  document.querySelectorAll('[data-rst-member-role]').forEach((sel) => {
    sel.addEventListener('change', async (e) => {
      const userId = sel.dataset.rstMemberRole;
      const roleId = e.target.value;
      if (!userId || !roleId) return;
      teamState.busyUserId = userId;
      preserveScroll(() => onReload({ localOnly: true }));
      const res = await assignStudioMemberRole({ userId, roleId });
      teamState.busyUserId = '';
      if (!res.ok) {
        showToast(res.error || 'Could not update role.', 'error');
        onReload({ localOnly: true });
        return;
      }
      teamState.members = res.members || teamState.members;
      teamState.roles = res.roles || teamState.roles;
      if (res.myCapabilities) onCapabilitiesUpdated?.(res.myCapabilities);
      showToast('Member role updated.', 'success');
      onReload({ localOnly: true });
    });
  });

  document.getElementById('rst-invite-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = String(document.getElementById('rst-inv-name')?.value || '').trim();
    const email = String(document.getElementById('rst-inv-email')?.value || '').trim();
    if (!name || !email) return;
    teamState.inviting = true;
    onReload({ localOnly: true });
    const res = await inviteStudioMember({ name, email });
    teamState.inviting = false;
    if (!res.ok) {
      showToast(res.error || 'Could not invite member.', 'error');
      onReload({ localOnly: true });
      return;
    }
    teamState.invites = res.invites || teamState.invites;
    try {
      if (res.inviteUrl) await navigator.clipboard.writeText(res.inviteUrl);
    } catch {
      // ignore clipboard errors
    }
    if (res.sent) {
      showToast(`Invite emailed to ${email} (link also copied).`, 'success');
    } else {
      showToast(
        `Invite created & link copied - email not sent (${res.emailError || 'mailer unavailable'}).`,
        'info'
      );
    }
    onReload({ localOnly: true });
  });

  document.querySelectorAll('[data-rst-copy-invite]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = btn.dataset.rstCopyInvite || '';
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Invite link copied.', 'success');
      } catch {
        showToast('Could not copy invite link.', 'error');
      }
    });
  });

  document.querySelectorAll('[data-rst-resend-invite]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const inviteId = btn.dataset.rstResendInvite || '';
      if (!inviteId || teamState.busyInviteId) return;
      const inv = teamState.invites.find((item) => item.id === inviteId);
      teamState.busyInviteId = inviteId;
      teamState.busyInviteAction = 'resend';
      preserveScroll(() => onReload({ localOnly: true }));
      const res = await resendStudioInvite(inviteId);
      teamState.busyInviteId = '';
      teamState.busyInviteAction = '';
      if (!res.ok) {
        showToast(res.error || 'Could not resend invite.', 'error');
        preserveScroll(() => onReload({ localOnly: true }));
        return;
      }
      teamState.invites = Array.isArray(res.invites) ? res.invites : teamState.invites;
      if (res.sent) {
        showToast(`Invite resent to ${inv?.invited_email || 'member'}.`, 'success');
      } else {
        showToast(
          `Invite refreshed - email not sent (${res.emailError || 'mailer unavailable'}). Use Copy Link instead.`,
          'info'
        );
      }
      preserveScroll(() => onReload({ localOnly: true }));
    });
  });

  document.querySelectorAll('[data-rst-revoke-invite]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const inviteId = btn.dataset.rstRevokeInvite || '';
      if (!inviteId || teamState.busyInviteId) return;
      teamState.busyInviteId = inviteId;
      teamState.busyInviteAction = 'revoke';
      preserveScroll(() => onReload({ localOnly: true }));
      const res = await revokeStudioInvite(inviteId);
      teamState.busyInviteId = '';
      teamState.busyInviteAction = '';
      if (!res.ok) {
        showToast(res.error || 'Could not remove pending invite.', 'error');
        preserveScroll(() => onReload({ localOnly: true }));
        return;
      }
      teamState.invites = Array.isArray(res.invites)
        ? res.invites
        : teamState.invites.filter((item) => item.id !== inviteId);
      showToast('Pending invite removed.', 'success');
      preserveScroll(() => onReload({ localOnly: true }));
    });
  });

  document.querySelectorAll('[data-rst-remove-member]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const userId = btn.dataset.rstRemoveMember || '';
      const member = teamState.members.find((m) => m.userId === userId);
      if (!member) return;
      const safeName = escapeHtml(member.name || member.email || 'this member');
      mountReviewModal(`
        <h2 class="review-modal-title">Remove &ldquo;${safeName}&rdquo;?</h2>
        <p style="margin:6px 0 0;font-size:13px;line-height:1.55;color:#a1a1aa;">
          They will immediately lose access to this studio workspace and its deliverables. Their personal login remains intact.
        </p>
        <div id="rst-rm-err" style="display:none;color:#f87171;font-size:12.5px;margin-top:10px;"></div>
        <div class="review-modal-footer">
          <button type="button" class="review-btn" id="rst-rm-cancel">Cancel</button>
          <button type="button" class="review-btn review-btn--danger" id="rst-rm-confirm">Remove Member</button>
        </div>
      `);
      document.getElementById('rst-rm-cancel')?.addEventListener('click', closeReviewModal);
      document.getElementById('rst-rm-confirm')?.addEventListener('click', async () => {
        const confirmBtn = document.getElementById('rst-rm-confirm');
        const errEl = document.getElementById('rst-rm-err');
        if (confirmBtn) {
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Removing...';
        }
        teamState.busyUserId = userId;
        const res = await removeStudioMember(userId);
        teamState.busyUserId = '';
        if (!res.ok) {
          if (confirmBtn) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Remove Member';
          }
          if (errEl) {
            errEl.textContent = res.error || 'Could not remove member.';
            errEl.style.display = 'block';
          }
          return;
        }
        closeReviewModal();
        teamState.members = Array.isArray(res.members) ? res.members : teamState.members.filter((m) => m.userId !== userId);
        teamState.invites = Array.isArray(res.invites) ? res.invites : teamState.invites;
        teamState.roles = Array.isArray(res.roles) ? res.roles : teamState.roles;
        if (res.myCapabilities) onCapabilitiesUpdated?.(res.myCapabilities);
        showToast(`Removed ${member.name || member.email} from studio.`, 'success');
        preserveScroll(() => onReload({ localOnly: true }));
      });
    });
  });

  document.getElementById('rst-goto-portals')?.addEventListener('click', () => {
    if (typeof onNavigateProjects === 'function') onNavigateProjects();
    else onNavigatePortals?.();
  });
  document.querySelectorAll('.rst-open-couple-portal-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (typeof onOpenCoupleInPortal === 'function') {
        onOpenCoupleInPortal({
          clientId: btn.dataset.clientId || '',
          coupleNames: btn.dataset.coupleNames || ''
        });
      } else {
        onNavigatePortals?.();
      }
    });
  });

  const openAdd = () => openAddClientModal({ profile, onSaved: () => onReload() });
  document.getElementById('rst-add-client-btn')?.addEventListener('click', openAdd);
  document.getElementById('rst-empty-add-client')?.addEventListener('click', openAdd);

  document.querySelectorAll('[data-rst-toggle-client]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.dataset.rstToggleClient;
      if (!cid) return;
      if (studioCollapsedClientIds.has(cid)) studioCollapsedClientIds.delete(cid);
      else studioCollapsedClientIds.add(cid);
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('.rst-add-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = clientById.get(btn.dataset.clientId);
      if (client) openAddCoupleModal({ profile, client, onSaved: () => onReload() });
    });
  });

  document.querySelectorAll('.rst-edit-client-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = clientById.get(btn.dataset.clientId);
      if (client) openEditClientModal({ client, onSaved: () => onReload() });
    });
  });

  document.querySelectorAll('.rst-delete-client-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = clientById.get(btn.dataset.clientId);
      if (!client) return;
      const coupleCount = couples.filter((cp) => cp.client_id === client.id).length;
      const deliverableCount = projects.filter((p) => p.client_id === client.id).length;
      openDeleteClientModal({
        client,
        coupleCount,
        deliverableCount,
        onDeleted: (res) => {
          if (typeof onClientDeleted === 'function') onClientDeleted({ clientId: client.id, res });
          else onReload();
        }
      });
    });
  });

  document.querySelectorAll('.rst-edit-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const client = clientById.get(btn.dataset.clientId);
      const couple = coupleById.get(btn.dataset.coupleId);
      if (client && couple) openEditCoupleModal({ client, couple, onSaved: () => onReload() });
    });
  });

  document.querySelectorAll('.rst-delete-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const couple = coupleById.get(btn.dataset.coupleId);
      if (!couple) return;
      const deliverableCount = projects.filter((p) => p.couple_id === couple.id).length;
      openDeleteCoupleModal({
        couple,
        deliverableCount,
        onDeleted: (res) => {
          if (typeof onCoupleDeleted === 'function') onCoupleDeleted({ coupleId: couple.id, res });
          else onReload();
        }
      });
    });
  });

  const searchInput = document.getElementById('rst-client-search');
  searchInput?.addEventListener('input', (e) => {
    studioSearchQuery = e.target.value;
    onReload({ localOnly: true, focusId: 'rst-client-search', caret: studioSearchQuery.length });
  });
  document.getElementById('rst-clear-search')?.addEventListener('click', () => {
    studioSearchQuery = '';
    onReload({ localOnly: true });
  });
  document.getElementById('rst-flt-client')?.addEventListener('change', (e) => {
    studioFilterClientId = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('rst-flt-year')?.addEventListener('change', (e) => {
    studioFilterYear = e.target.value;
    onReload({ localOnly: true });
  });
  document.getElementById('rst-flt-month')?.addEventListener('change', (e) => {
    studioFilterMonth = e.target.value;
    onReload({ localOnly: true });
  });
}
