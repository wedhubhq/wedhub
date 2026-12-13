import { openAccountModal } from '../components/modals.js';
import { escapeHtml } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';

export function renderStudioPage() {
  const { team, user } = store.state;
  const limits = store.getLimits();
  const isStudioAdmin = user.role === 'studio_admin' || user.role === 'wedhub_admin';

  return `
    <div style="max-width:740px;">
      <div class="section-header" style="margin-bottom:18px;">
        <div>
          <h2 class="section-title" style="font-size:18px;">Studio Team</h2>
          <div style="font-size:12.5px;color:var(--ink-soft);">Invite and manage Studio Editors for your workspace.</div>
        </div>
        <span class="mini-tag">${
          limits.studioTeam
            ? `${team.length} Members · ${limits.betaUnlimitedSeats ? `Beta Unlimited (${limits.teamSeatsIncluded || 3} included)` : `${limits.teamSeatsIncluded || 3} seats included`}`
            : 'Studio Plan'
        }</span>
      </div>

      <div class="card-surface">
        ${
          !limits.studioTeam
            ? `
          <div class="alert-banner alert-banner--info">
            <div><strong>${icons.lock} Studio Team:</strong> Upgrade to <strong>Studio</strong> to invite Studio Editors and share playlists.</div>
            <button class="btn-pill-dark btn-sm studio-upgrade-btn">Upgrade</button>
          </div>`
            : `
          ${
            team.length === 0
              ? `<div style="font-size:13px;color:var(--ink-soft);margin-bottom:14px;">No studio editors added yet.</div>`
              : `<div style="display:flex;flex-direction:column;gap:8px;margin-bottom:16px;">
                  ${team
                    .map(
                      (m) => `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;border-radius:9px;background:var(--surface-elevated);border:1px solid var(--line-soft);">
                      <div>
                        <div style="font-weight:700;font-size:13px;">${escapeHtml(m.name)} <span class="mini-tag">${escapeHtml(m.status || 'Active')}</span></div>
                        <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(m.email)}</div>
                      </div>
                      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <span class="mini-tag">${escapeHtml(m.role === 'Studio Admin' ? 'Studio Manager' : m.role)}</span>
                        ${
                          m.status === 'Active'
                            ? `<span class="mini-tag" style="color:var(--success);">Joined</span>`
                            : isStudioAdmin
                            ? `<button type="button" class="btn-pill-outline btn-sm copy-tm-invite-btn" data-email="${escapeHtml(m.email)}" data-role="${escapeHtml(m.role)}">${icons.copy} Invite Link</button>`
                            : `<span class="mini-tag">Pending</span>`
                        }
                        ${isStudioAdmin ? `<button type="button" class="btn-pill-outline btn-sm remove-tm-btn" data-id="${m.id}" style="color:var(--danger);">Remove</button>` : ''}
                      </div>
                    </div>
                  `
                    )
                    .join('')}
                </div>`
          }
          ${
            isStudioAdmin
              ? `
            <div style="border-top:1px solid var(--line-soft);padding-top:14px;">
              <div style="font-weight:700;font-size:13.5px;margin-bottom:4px;">Invite Studio Editor</div>
              <div style="font-size:12px;color:var(--ink-soft);margin-bottom:10px;">
                Invited users keep full confirmation before joining. Any existing Individual Pro plan is cancelled with a manual pro-rata refund notice upon acceptance.
              </div>
              <form id="invite-team-form" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                <input class="field-input" id="tm-name" placeholder="Editor name" style="flex:1;min-width:140px;" required />
                <input class="field-input" id="tm-email" type="email" placeholder="editor@studio.com" style="flex:1.5;min-width:170px;" required />
                <button type="submit" class="btn-pill-dark btn-sm">+ Send Invite</button>
              </form>
            </div>`
              : `<div style="font-size:12px;color:var(--ink-muted);">Only Studio Managers can invite or remove team members.</div>`
          }`
        }
      </div>
    </div>
  `;
}

export function bindStudioEvents() {
  document.querySelectorAll('.studio-upgrade-btn').forEach((btn) => {
    btn.addEventListener('click', () => openAccountModal('billing'));
  });

  document.getElementById('invite-team-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await store.inviteTeamMember({
      name: document.getElementById('tm-name').value,
      email: document.getElementById('tm-email').value,
      role: 'Studio Editor'
    });
    if (res.error) {
      store.toast(res.error);
      return;
    }
    e.target.reset();
  });

  document.querySelectorAll('.copy-tm-invite-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dbRole = btn.dataset.role === 'Studio Admin' || btn.dataset.role === 'Studio Manager' ? 'studio_admin' : 'studio_editor';
      store.copyMemberInviteLink(btn.dataset.email, dbRole);
    });
  });

  document.querySelectorAll('.remove-tm-btn').forEach((btn) => {
    btn.addEventListener('click', () => store.removeTeamMember(btn.dataset.id));
  });
}
