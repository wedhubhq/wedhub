import { openLegalDocumentModal } from '../components/modals.js';
import { escapeHtml } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { ANIMATED_CHARACTERS, renderUserAvatar } from '../utils/avatars.js';
import { brandLogo, icons, renderThemeToggleBtn } from '../utils/icons.js';

let step = 1;
let draft = {
  workspaceType: 'individual',
  role: 'individual_editor',
  plan: 'individual_free',
  weddingFocus: 'western',
  termsAccepted: false,
  name: '',
  phone: '',
  agency: '',
  avatar: { type: 'character', value: 'char-director' }
};

export function resetOnboardingDraft() {
  step = 1;
  const u = store.state.user || {};
  draft = {
    workspaceType: u.role?.startsWith('studio') || u.isInvited ? 'studio' : 'individual',
    role: u.role || 'individual_editor',
    plan: u.plan || 'individual_free',
    weddingFocus: u.weddingFocus || 'western',
    termsAccepted: Boolean(u.termsAcceptedAt),
    name: u.name || '',
    phone: u.phone || '',
    agency: u.agency || '',
    avatar:
      u.avatar?.type === 'character' && u.avatar?.value
        ? u.avatar
        : { type: 'character', value: 'char-director' }
  };
}

export function renderOnboardingPage() {
  const pendingInvite = store.state.pendingStudioInvite;
  const isInvited = Boolean(pendingInvite?.token || store.state.user?.isInvited);
  if (isInvited && step === 1) step = 2;
  const displaySteps = isInvited ? [2] : [1, 2];
  const inviteRoleLabel = (() => {
    const r = pendingInvite?.role;
    if (r === 'wedhub_admin') return 'WedHub Admin';
    if (r === 'wedhub_team') return 'WedHub Team Curator';
    if (r === 'studio_admin') return 'Studio Manager';
    if (r === 'studio_editor') return 'Studio Editor';
    return store.getRoleLabel();
  })();
  const inviteOrgLabel = pendingInvite?.studioName || store.state.user.agency || 'Your Studio';
  const stepDots = displaySteps
    .map(
      (n, idx) => `<span class="onboard-step-dot ${step === n ? 'is-active' : step > n ? 'is-done' : ''}">${idx + 1}</span>`
    )
    .join('');

  return `
    <div class="onboarding-wrap">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:24px;">
        <button id="ob-logo-btn" style="background:none;border:none;padding:0;display:flex;align-items:center;">
          ${brandLogo('nav')}
        </button>
        <div style="display:flex;align-items:center;gap:10px;">
          ${renderThemeToggleBtn()}
          <div class="onboard-steps">${stepDots}</div>
        </div>
      </div>

      <div class="card-surface onboarding-card">
        ${
          step === 1
            ? `
          <div style="text-align:center;margin-bottom:20px;">
            <h1 style="margin:0 0 6px;font-size:24px;font-weight:700;">How will you use WedHub?</h1>
            <p style="margin:0;font-size:13.5px;color:var(--ink-soft);">Choose your workspace &amp; primary wedding style to tailor your feed.</p>
          </div>

          <div class="grid-2" style="gap:14px;margin-bottom:18px;">
            <button type="button" class="card-surface ob-choice-card ${draft.workspaceType === 'individual' ? 'is-selected' : ''}" data-ws="individual" style="text-align:left;">
              <span class="mini-tag">INDIVIDUAL · FREE</span>
              <h3 style="margin:10px 0 4px;font-size:17px;font-weight:700;">Solo / Individual Editor</h3>
              <p style="margin:0;font-size:12.5px;color:var(--ink-soft);line-height:1.5;">For freelance editors &amp; solo filmmakers organizing tracks and playlists.</p>
            </button>

            <button type="button" class="card-surface ob-choice-card ${draft.workspaceType === 'studio' ? 'is-selected' : ''}" data-ws="studio" style="text-align:left;">
              <span class="mini-tag">STUDIO · 14-DAY TRIAL</span>
              <h3 style="margin:10px 0 4px;font-size:17px;font-weight:700;">Wedding Studio / Team</h3>
              <p style="margin:0;font-size:12.5px;color:var(--ink-soft);line-height:1.5;">For studios sharing playlists across editors, clients, and couple portals.</p>
            </button>
          </div>

          <div class="field-group" style="margin-bottom:20px;">
            <label class="field-label">Primary Wedding Focus</label>
            <div class="grid-3" style="gap:12px;align-items:stretch;">
              <button type="button" class="card-surface ob-focus-card ${draft.weddingFocus === 'south_asian' ? 'is-selected' : ''}" data-focus="south_asian" aria-pressed="${draft.weddingFocus === 'south_asian' ? 'true' : 'false'}" style="padding:12px 14px;text-align:left;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <div style="font-weight:700;font-size:13.5px;">Indian Weddings</div>
                  ${draft.weddingFocus === 'south_asian' ? '<span class="mini-tag" style="background:var(--btn-dark-bg);color:var(--btn-dark-ink);border-color:var(--btn-dark-bg);">Selected ✓</span>' : ''}
                </div>
                <div style="font-size:11.5px;color:var(--ink-soft);margin-top:4px;">Indian ceremonies, sangeet, haldi &amp; multi-day celebrations</div>
              </button>
              <button type="button" class="card-surface ob-focus-card ${draft.weddingFocus === 'western' ? 'is-selected' : ''}" data-focus="western" aria-pressed="${draft.weddingFocus === 'western' ? 'true' : 'false'}" style="padding:12px 14px;text-align:left;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <div style="font-weight:700;font-size:13.5px;">Western Weddings</div>
                  ${draft.weddingFocus === 'western' ? '<span class="mini-tag" style="background:var(--btn-dark-bg);color:var(--btn-dark-ink);border-color:var(--btn-dark-bg);">Selected ✓</span>' : ''}
                </div>
                <div style="font-size:11.5px;color:var(--ink-soft);margin-top:4px;">US, UK, Europe, Australia, NZ &amp; Christian ceremonies</div>
              </button>
              <button type="button" class="card-surface ob-focus-card ${draft.weddingFocus === 'both' ? 'is-selected' : ''}" data-focus="both" aria-pressed="${draft.weddingFocus === 'both' ? 'true' : 'false'}" style="padding:12px 14px;text-align:left;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <div style="font-weight:700;font-size:13.5px;">Both (All)</div>
                  ${draft.weddingFocus === 'both' ? '<span class="mini-tag" style="background:var(--btn-dark-bg);color:var(--btn-dark-ink);border-color:var(--btn-dark-bg);">Selected ✓</span>' : ''}
                </div>
                <div style="font-size:11.5px;color:var(--ink-soft);margin-top:4px;">Show both Indian &amp; Western catalogs side by side</div>
              </button>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;">
            <button type="button" class="btn-pill-dark" id="ob-next-1">Continue ${icons.arrowRight}</button>
          </div>
          `
            : `
          <div style="text-align:center;margin-bottom:18px;">
            <h1 style="margin:0 0 6px;font-size:24px;font-weight:700;">${isInvited ? 'Accept Your Invite' : 'Personalize your profile'}</h1>
            <p style="margin:0;font-size:13.5px;color:var(--ink-soft);">${
              isInvited
                ? 'Confirm your details below to join your workspace immediately.'
                : 'Pick a character icon and complete your studio profile.'
            }</p>
          </div>

          <div style="display:flex;align-items:center;gap:16px;justify-content:center;margin-bottom:16px;flex-wrap:wrap;">
            <div class="avatar-preview-ring">
              ${renderUserAvatar({ name: draft.name || 'You', avatar: draft.avatar }, 64)}
            </div>
          </div>

          <div class="char-grid" style="margin-bottom:18px;">
            ${ANIMATED_CHARACTERS.map(
              (ch) => `
              <button type="button" class="char-pick-btn ${draft.avatar?.type === 'character' && draft.avatar?.value === ch.id ? 'is-selected' : ''}" data-char-id="${ch.id}">
                <span class="avatar-char-wrap" style="width:44px;height:44px;background:${ch.bg};">${ch.svg}</span>
              </button>
            `
            ).join('')}
          </div>

          <form id="ob-finish-form">
            ${
              isInvited
                ? `
              <div class="alert-banner alert-banner--info" style="margin-bottom:14px;">
                <div>You’ve been invited to join <strong>${escapeHtml(inviteOrgLabel)}</strong> as <strong>${escapeHtml(inviteRoleLabel)}</strong>.</div>
              </div>`
                : draft.workspaceType === 'studio'
                ? `
              <div class="field-group">
                <label class="field-label">Your Role in the Studio</label>
                <div class="grid-2" style="gap:10px;">
                  <button type="button" class="card-surface ob-role-pick ${draft.role === 'studio_admin' ? 'is-selected' : ''}" data-role-pick="studio_admin" style="padding:12px;text-align:left;">
                    <div style="font-weight:700;font-size:13.5px;">Studio Manager</div>
                    <div style="font-size:11.5px;color:var(--ink-soft);">Manages studio team, billing &amp; clients</div>
                  </button>
                  <button type="button" class="card-surface ob-role-pick ${draft.role === 'studio_editor' ? 'is-selected' : ''}" data-role-pick="studio_editor" style="padding:12px;text-align:left;">
                    <div style="font-weight:700;font-size:13.5px;">Studio Editor</div>
                    <div style="font-size:11.5px;color:var(--ink-soft);">Edits films, selects tracks &amp; playlists</div>
                  </button>
                </div>
              </div>`
                : ''
            }

            <div class="grid-2" style="gap:10px;">
              <div class="field-group">
                <label class="field-label">Your Name</label>
                <input class="field-input" id="ob-name" value="${escapeHtml(draft.name || store.state.user.name || '')}" placeholder="Full name" required />
              </div>
              <div class="field-group">
                <label class="field-label">Phone Number</label>
                <input class="field-input" id="ob-phone" value="${escapeHtml(draft.phone)}" placeholder="+91 98..." />
              </div>
            </div>
            ${
              isInvited
                ? `<input type="hidden" id="ob-agency" value="${escapeHtml(store.state.user.agency || '')}" />`
                : `
            <div class="field-group">
              <label class="field-label">${draft.workspaceType === 'studio' ? 'Studio Name' : 'Brand / Freelance Name'}</label>
              <input class="field-input" id="ob-agency" value="${escapeHtml(draft.agency)}" placeholder="${draft.workspaceType === 'studio' ? 'e.g. Knot & Frame Studios' : 'e.g. Freelance Filmmaker'}" required />
            </div>`
            }

            <div class="field-group" style="margin-top:8px;padding:10px 12px;border-radius:10px;background:var(--surface-subtle);border:1px solid var(--line-soft);">
              <label style="display:flex;align-items:flex-start;gap:10px;font-size:12.5px;line-height:1.45;cursor:pointer;">
                <input type="checkbox" id="ob-terms-checkbox" ${draft.termsAccepted ? 'checked' : ''} style="margin-top:2px;" required />
                <span>
                  I agree to WedHub’s
                  <button type="button" class="legal-inline-link" id="ob-open-terms" style="background:none;border:none;padding:0;font:inherit;font-weight:700;text-decoration:underline;color:var(--ink);">Terms &amp; Beta Agreement</button>
                  and
                  <button type="button" class="legal-inline-link" id="ob-open-privacy" style="background:none;border:none;padding:0;font:inherit;font-weight:700;text-decoration:underline;color:var(--ink);">Privacy Policy</button>.
                </span>
              </label>
            </div>

            <div style="display:flex;justify-content:space-between;margin-top:10px;">
              ${isInvited ? `<span></span>` : `<button type="button" class="btn-pill-outline" id="ob-back-2">← Back</button>`}
              <button type="submit" class="btn-pill-dark" id="ob-submit-btn">${isInvited ? 'Accept Invite &amp; Enter WedHub' : 'Enter WedHub'} ${icons.arrowRight}</button>
            </div>
          </form>
          `
        }
      </div>
    </div>
  `;
}

export function bindOnboardingEvents() {
  document.getElementById('ob-logo-btn')?.addEventListener('click', () => {
    store.signOut();
  });

  document.getElementById('ob-next-1')?.addEventListener('click', () => {
    step = 2;
    store.notify();
  });

  document.getElementById('ob-back-2')?.addEventListener('click', () => {
    step = 1;
    store.notify();
  });

  document.getElementById('ob-name')?.addEventListener('input', (e) => {
    draft.name = e.target.value;
  });
  document.getElementById('ob-phone')?.addEventListener('input', (e) => {
    draft.phone = e.target.value;
  });
  document.getElementById('ob-agency')?.addEventListener('input', (e) => {
    draft.agency = e.target.value;
  });
  document.getElementById('ob-focus-select')?.addEventListener('change', (e) => {
    draft.weddingFocus = e.target.value;
  });
  document.getElementById('ob-terms-checkbox')?.addEventListener('change', (e) => {
    draft.termsAccepted = Boolean(e.target.checked);
  });

  document.getElementById('ob-open-terms')?.addEventListener('click', () => {
    openLegalDocumentModal('terms');
  });
  document.getElementById('ob-open-privacy')?.addEventListener('click', () => {
    openLegalDocumentModal('privacy');
  });

  document.querySelectorAll('.ob-choice-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ws = btn.dataset.ws;
      draft.workspaceType = ws;
      if (ws === 'individual') {
        draft.role = 'individual_editor';
        draft.plan = 'individual_free';
      } else {
        draft.role = 'studio_admin';
        draft.plan = 'studio_trial';
      }
      store.notify();
    });
  });

  document.querySelectorAll('.ob-focus-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextFocus = btn.dataset.focus;
      draft.weddingFocus = ['western', 'south_asian', 'both'].includes(nextFocus) ? nextFocus : 'both';
      store.notify();
    });
  });

  document.querySelectorAll('.ob-role-pick').forEach((btn) => {
    btn.addEventListener('click', () => {
      draft.role = btn.dataset.rolePick;
      store.notify();
    });
  });

  document.querySelectorAll('.char-pick-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      draft.avatar = { type: 'character', value: btn.dataset.charId };
      store.notify();
    });
  });

  document.getElementById('ob-finish-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!draft.termsAccepted && !document.getElementById('ob-terms-checkbox')?.checked) {
      store.toast('Please accept the Terms & Beta Agreement and Privacy Policy to continue.');
      return;
    }
    const submitBtn = document.getElementById('ob-submit-btn');
    if (submitBtn) submitBtn.disabled = true;
    await store.completeOnboarding({
      name: document.getElementById('ob-name').value.trim(),
      phone: document.getElementById('ob-phone').value.trim(),
      agency: document.getElementById('ob-agency')?.value.trim() || '',
      role: draft.role,
      plan: draft.plan,
      avatar: draft.avatar,
      weddingFocus: document.getElementById('ob-focus-select')?.value || draft.weddingFocus,
      termsAccepted: true
    });
    if (submitBtn) submitBtn.disabled = false;
  });
}
