import { escapeHtml } from '../components/trackRow.js';
import { store } from '../services/store.js';
import { ANIMATED_CHARACTERS, renderUserAvatar } from '../utils/avatars.js';
import { brandLogo, icons } from '../utils/icons.js';
import { compressImageFile } from '../utils/imageCompress.js';

let step = 1;
let draft = {
  workspaceType: 'individual',
  role: 'individual_editor',
  plan: 'individual_free',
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
    name: u.name || '',
    phone: u.phone || '',
    agency: u.agency || '',
    avatar: u.avatar || { type: 'character', value: 'char-director' }
  };
}

function getEmbedVideoHtml(url = '') {
  if (!url) return '';
  const yt = url.match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{6,})/);
  if (yt) {
    return `<iframe src="https://www.youtube-nocookie.com/embed/${yt[1]}?rel=0" style="width:100%;height:300px;border:none;border-radius:14px;" allowfullscreen></iframe>`;
  }
  if (url.endsWith('.mp4') || url.endsWith('.webm')) {
    return `<video src="${escapeHtml(url)}" controls style="width:100%;max-height:320px;border-radius:14px;"></video>`;
  }
  return `<iframe src="${escapeHtml(url)}" style="width:100%;height:300px;border:none;border-radius:14px;" allowfullscreen></iframe>`;
}

export function renderOnboardingPage() {
  const videoUrl = store.state.siteConfig.onboardingVideoUrl;
  const isInvited = Boolean(store.state.user?.isInvited);
  if (isInvited && step === 2) step = 3;
  const displaySteps = isInvited ? [1, 3] : [1, 2, 3];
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
        <div class="onboard-steps">${stepDots}</div>
      </div>

      <div class="card-surface onboarding-card">
        ${
          step === 1
            ? `
          <div style="text-align:center;margin-bottom:20px;">
            <h1 style="margin:0 0 6px;font-size:24px;font-weight:700;">How WedHub Works</h1>
          </div>

          ${
            videoUrl
              ? `<div style="margin-bottom:22px;">${getEmbedVideoHtml(videoUrl)}</div>`
              : `
            <div class="onboard-video-box" style="margin-bottom:22px;padding:64px 24px;">
              <div class="onboard-video-pulse">▶</div>
              <div style="font-weight:700;font-size:15px;">Intro Video</div>
              <div style="font-size:12.5px;opacity:0.75;margin-top:4px;">Walkthrough video can be linked anytime from Site Settings.</div>
            </div>`
          }

          <div style="display:flex;justify-content:flex-end;">
            <button class="btn-pill-dark" id="ob-next-1">Continue ${icons.arrowRight}</button>
          </div>
          `
            : step === 2
            ? `
          <div style="text-align:center;margin-bottom:20px;">
            <h1 style="margin:0 0 6px;font-size:24px;font-weight:700;">How will you use WedHub?</h1>
            <p style="margin:0;font-size:13.5px;color:var(--ink-soft);">Choose your workspace to get started.</p>
          </div>

          <div class="grid-2" style="gap:14px;margin-bottom:20px;">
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

          <div style="display:flex;justify-content:space-between;">
            <button class="btn-pill-outline" id="ob-back-2">← Back</button>
            <button class="btn-pill-dark" id="ob-next-2">Continue ${icons.arrowRight}</button>
          </div>
          `
            : `
          <div style="text-align:center;margin-bottom:18px;">
            <h1 style="margin:0 0 6px;font-size:24px;font-weight:700;">Personalize your profile</h1>
            <p style="margin:0;font-size:13.5px;color:var(--ink-soft);">Pick a character or upload your own photo.</p>
          </div>

          <div style="display:flex;align-items:center;gap:16px;justify-content:center;margin-bottom:16px;flex-wrap:wrap;">
            <div class="avatar-preview-ring">
              ${renderUserAvatar({ name: draft.name || 'You', avatar: draft.avatar }, 64)}
            </div>
            <div>
              <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
                Upload Photo
                <input type="file" id="ob-avatar-upload" accept="image/*" style="display:none;" />
              </label>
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
                <div>Joining <strong>${escapeHtml(store.state.user.agency || 'Your Studio')}</strong> as <strong>${escapeHtml(store.getRoleLabel())}</strong>.</div>
              </div>`
                : draft.workspaceType === 'studio'
                ? `
              <div class="field-group">
                <label class="field-label">Your Role in the Studio</label>
                <div class="grid-2" style="gap:10px;">
                  <button type="button" class="card-surface ob-role-pick ${draft.role === 'studio_admin' ? 'is-selected' : ''}" data-role-pick="studio_admin" style="padding:12px;text-align:left;">
                    <div style="font-weight:700;font-size:13.5px;">Studio Admin</div>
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
              <input class="field-input" id="ob-agency" value="${escapeHtml(draft.agency)}" placeholder="${draft.workspaceType === 'studio' ? 'e.g. Knot & Frame Studios' : 'e.g. Freelance Filmmaker'}" />
            </div>`
            }

            <div style="display:flex;justify-content:space-between;margin-top:8px;">
              <button type="button" class="btn-pill-outline" id="ob-back-3">← Back</button>
              <button type="submit" class="btn-pill-dark">Enter WedHub ${icons.arrowRight}</button>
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
    step = store.state.user?.isInvited ? 3 : 2;
    store.notify();
  });

  document.getElementById('ob-back-2')?.addEventListener('click', () => {
    step = 1;
    store.notify();
  });
  document.getElementById('ob-next-2')?.addEventListener('click', () => {
    step = 3;
    store.notify();
  });
  document.getElementById('ob-back-3')?.addEventListener('click', () => {
    step = store.state.user?.isInvited ? 1 : 2;
    store.notify();
  });

  // Preserve typed text in draft immediately so avatar/role switches never reset inputs!
  document.getElementById('ob-name')?.addEventListener('input', (e) => {
    draft.name = e.target.value;
  });
  document.getElementById('ob-phone')?.addEventListener('input', (e) => {
    draft.phone = e.target.value;
  });
  document.getElementById('ob-agency')?.addEventListener('input', (e) => {
    draft.agency = e.target.value;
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

  document.getElementById('ob-avatar-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file, 240, 0.8);
      draft.avatar = { type: 'upload', value: compressed };
      store.notify();
    } catch {
      store.toast('Could not load image.');
    }
  });

  document.getElementById('ob-finish-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    store.completeOnboarding({
      name: document.getElementById('ob-name').value.trim(),
      phone: document.getElementById('ob-phone').value.trim(),
      agency: document.getElementById('ob-agency').value.trim(),
      role: draft.role,
      plan: draft.plan,
      avatar: draft.avatar
    });
  });
}
