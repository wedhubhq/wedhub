import { openAccountModal } from '../components/modals.js';
import { escapeHtml } from '../components/trackRow.js';
import { MONTHS, YEARS } from '../data/seed.js';
import { store } from '../services/store.js';
import { icons } from '../utils/icons.js';

let editingCoupleKey = null;
let pendingFreeCouple = null;

export function renderStudioPage() {
  const { clients, team, user } = store.state;
  const limits = store.getLimits();
  const isFree = store.isFreePlan();
  const isStudioAdmin = user.role === 'studio_admin' || user.role === 'wedhub_admin';

  return `
    <div>
      <div class="section-header" style="margin-bottom:18px;">
        <h2 class="section-title" style="font-size:18px;">Studio</h2>
      </div>

      ${
        pendingFreeCouple
          ? `
        <div class="alert-banner alert-banner--warn" style="margin-bottom:18px;">
          <div>
            <strong>Confirm Couple Name:</strong> On Individual (Free), you can add up to ${limits.maxCouplesPerClient} couples per client and couple names cannot be edited or removed once saved. Add <strong>"${escapeHtml(pendingFreeCouple.names)}"</strong> (${escapeHtml(pendingFreeCouple.weddingMonth)} ${escapeHtml(pendingFreeCouple.weddingYear)})?
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button type="button" class="btn-pill-dark btn-sm" id="confirm-free-couple-btn">Confirm</button>
              <button type="button" class="btn-pill-outline btn-sm" id="cancel-free-couple-btn">Cancel</button>
            </div>
          </div>
        </div>`
          : ''
      }

      <div class="grid-2" style="margin-bottom:24px;align-items:start;">
        <div class="card-surface">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <h3 style="margin:0;font-size:15px;font-weight:700;">Team</h3>
            <span class="mini-tag">${limits.studioTeam ? `${team.length} Members` : 'Studio Plan'}</span>
          </div>

          ${
            !limits.studioTeam
              ? `
            <div class="alert-banner alert-banner--info">
              <div><strong>${icons.lock} Studio Team:</strong> Upgrade to <strong>Studio</strong> to add Studio Editors and share playlists.</div>
              <button class="btn-pill-dark btn-sm studio-upgrade-btn">Upgrade</button>
            </div>`
              : `
            ${
              team.length === 0
                ? `<div style="font-size:13px;color:var(--ink-soft);margin-bottom:12px;">No studio editors added yet.</div>`
                : `<div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
                    ${team
                      .map(
                        (m) => `
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:9px 12px;border-radius:12px;background:rgba(255,255,255,0.62);border:1px solid var(--line-soft);">
                        <div>
                          <div style="font-weight:700;font-size:13px;">${escapeHtml(m.name)} <span class="mini-tag">${escapeHtml(m.status || 'Active')}</span></div>
                          <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(m.email)}</div>
                        </div>
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                          <span class="mini-tag">${escapeHtml(m.role)}</span>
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
              <form id="invite-team-form" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                <input class="field-input" id="tm-name" placeholder="Name" style="flex:1;min-width:120px;" required />
                <input class="field-input" id="tm-email" type="email" placeholder="editor@studio.com" style="flex:1.4;min-width:150px;" required />
                <button type="submit" class="btn-pill-dark btn-sm">+ Add</button>
              </form>`
                : `<div style="font-size:12px;color:var(--ink-muted);">Only Studio Admins can add team members.</div>`
            }`
          }
        </div>

        <div class="card-surface">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <h3 style="margin:0;font-size:15px;font-weight:700;">Clients &amp; Couples</h3>
            <span class="mini-tag">${limits.maxClients === Infinity ? `${clients.length} Clients` : `${clients.length}/${limits.maxClients} Free`}</span>
          </div>

          <form id="add-client-form" style="display:flex;gap:8px;margin-bottom:14px;">
            <input class="field-input" id="cli-name" placeholder="Photographer / Studio name" style="flex:1;" required />
            <button type="submit" class="btn-pill-dark btn-sm">+ Client</button>
          </form>

          ${
            clients.length === 0
              ? `<div style="font-size:13px;color:var(--ink-soft);">No clients added yet. Add a photographer or studio above, then add their couples.</div>`
              : `
            <div style="display:flex;flex-direction:column;gap:10px;">
              ${clients
                .map(
                  (cli) => `
                <div style="padding:11px 13px;border-radius:12px;background:rgba(255,255,255,0.62);border:1px solid var(--line-soft);">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <strong style="font-size:13.5px;">${escapeHtml(cli.name)}</strong>
                    <span class="mini-tag">${cli.couples.length}${limits.maxCouplesPerClient === Infinity ? '' : `/${limits.maxCouplesPerClient}`} Couples</span>
                  </div>

                  ${
                    cli.couples.length > 0
                      ? `
                    <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:10px;">
                      ${cli.couples
                        .map((cp) => {
                          const key = `${cli.id}__${cp.id}`;
                          const isEditing = !isFree && editingCoupleKey === key;
                          if (isEditing) {
                            return `
                              <form class="edit-couple-form" data-client-id="${cli.id}" data-couple-id="${cp.id}" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px;border-radius:10px;background:rgba(255,255,255,0.85);border:1px solid var(--line-soft);">
                                <input class="field-input" name="names" value="${escapeHtml(cp.names)}" placeholder="Couple names" style="flex:1.4;min-width:120px;padding:5px 9px;font-size:12px;" required />
                                <select class="field-select" name="weddingMonth" style="width:auto;padding:5px 8px;font-size:12px;">
                                  ${MONTHS.map((m) => `<option value="${m}" ${cp.weddingMonth === m ? 'selected' : ''}>${m}</option>`).join('')}
                                </select>
                                <select class="field-select" name="weddingYear" style="width:auto;padding:5px 8px;font-size:12px;">
                                  ${YEARS.map((y) => `<option value="${y}" ${cp.weddingYear === y ? 'selected' : ''}>${y}</option>`).join('')}
                                </select>
                                <button type="submit" class="btn-pill-dark btn-sm">Save</button>
                                <button type="button" class="btn-pill-outline btn-sm cancel-edit-couple">Cancel</button>
                              </form>
                            `;
                          }
                          return `
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 10px;border-radius:999px;background:rgba(255,255,255,0.72);border:1px solid var(--line-soft);font-size:12px;">
                              <span><strong>${escapeHtml(cp.names)}</strong> · ${escapeHtml(cp.weddingMonth || 'Dec')} ${escapeHtml(cp.weddingYear || '2026')}</span>
                              ${
                                isFree
                                  ? `<span style="font-size:10.5px;color:var(--ink-muted);" title="Locked on Free plan">${icons.lock}</span>`
                                  : `<button type="button" class="icon-action-btn edit-couple-btn" data-edit-key="${key}" title="Edit couple" style="width:26px;height:26px;">${icons.edit}</button>`
                              }
                            </div>
                          `;
                        })
                        .join('')}
                    </div>`
                      : ''
                  }

                  <form class="add-couple-inline" data-client-id="${cli.id}" style="display:flex;flex-wrap:wrap;gap:6px;">
                    <input class="field-input" name="coupleNames" placeholder="Couple names" style="flex:1.4;min-width:120px;padding:6px 10px;font-size:12px;" required />
                    <select class="field-select" name="weddingMonth" style="width:auto;padding:6px 8px;font-size:12px;">
                      ${MONTHS.map((m) => `<option value="${m}" ${m === 'Dec' ? 'selected' : ''}>${m}</option>`).join('')}
                    </select>
                    <select class="field-select" name="weddingYear" style="width:auto;padding:6px 8px;font-size:12px;">
                      ${YEARS.map((y) => `<option value="${y}" ${y === '2026' ? 'selected' : ''}>${y}</option>`).join('')}
                    </select>
                    <button type="submit" class="btn-pill-outline btn-sm">+ Couple</button>
                  </form>
                </div>
              `
                )
                .join('')}
            </div>`
          }
        </div>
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
      const dbRole = btn.dataset.role === 'Studio Admin' ? 'studio_admin' : 'studio_editor';
      store.copyMemberInviteLink(btn.dataset.email, dbRole, false);
    });
  });

  document.querySelectorAll('.remove-tm-btn').forEach((btn) => {
    btn.addEventListener('click', () => store.removeTeamMember(btn.dataset.id));
  });

  document.getElementById('add-client-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const res = store.addClient({
      name: document.getElementById('cli-name').value,
      contact: ''
    });
    if (res.error) {
      store.toast(res.error);
      openAccountModal('billing');
    }
  });

  document.getElementById('confirm-free-couple-btn')?.addEventListener('click', () => {
    if (!pendingFreeCouple) return;
    const payload = pendingFreeCouple;
    pendingFreeCouple = null;
    const res = store.addCoupleToClient(payload.clientId, {
      names: payload.names,
      weddingMonth: payload.weddingMonth,
      weddingYear: payload.weddingYear
    });
    if (res.error) {
      store.toast(res.error);
      openAccountModal('billing');
    }
  });

  document.getElementById('cancel-free-couple-btn')?.addEventListener('click', () => {
    pendingFreeCouple = null;
    store.notify();
  });

  document.querySelectorAll('.edit-couple-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingCoupleKey = btn.dataset.editKey;
      store.notify();
    });
  });

  document.querySelectorAll('.cancel-edit-couple').forEach((btn) => {
    btn.addEventListener('click', () => {
      editingCoupleKey = null;
      store.notify();
    });
  });

  document.querySelectorAll('.edit-couple-form').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      editingCoupleKey = null;
      const res = store.updateCouple(form.dataset.clientId, form.dataset.coupleId, {
        names: fd.get('names'),
        weddingMonth: fd.get('weddingMonth'),
        weddingYear: fd.get('weddingYear')
      });
      if (res.error) store.toast(res.error);
    });
  });

  document.querySelectorAll('.add-couple-inline').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const names = String(fd.get('coupleNames') || '').trim();
      const weddingMonth = String(fd.get('weddingMonth') || 'Dec');
      const weddingYear = String(fd.get('weddingYear') || '2026');
      if (!names) return;

      if (store.isFreePlan()) {
        const cli = store.state.clients.find((c) => c.id === form.dataset.clientId);
        if (cli && cli.couples.length >= store.getLimits().maxCouplesPerClient) {
          store.toast(`Individual (Free) allows up to ${store.getLimits().maxCouplesPerClient} couples per client.`);
          openAccountModal('billing');
          return;
        }
        pendingFreeCouple = { clientId: form.dataset.clientId, names, weddingMonth, weddingYear };
        store.notify();
        return;
      }

      const res = store.addCoupleToClient(form.dataset.clientId, { names, weddingMonth, weddingYear });
      if (res.error) {
        store.toast(res.error);
        openAccountModal('billing');
      }
    });
  });
}
