import { resetOnboardingDraft } from '../pages/onboarding.js';
import { store } from '../services/store.js';
import { supabase } from '../services/supabaseClient.js';
import { ANIMATED_CHARACTERS, renderUserAvatar } from '../utils/avatars.js';
import { icons } from '../utils/icons.js';
import { compressImageFile } from '../utils/imageCompress.js';
import { escapeHtml } from './trackRow.js';

const modalRoot = () => document.getElementById('modal-root');

export function closeModal() {
  const root = modalRoot();
  if (root) root.innerHTML = '';
  const landing = document.querySelector('.landing-page');
  if (landing) landing.classList.remove('is-blurred');
}

function mountModal(html, { blurLanding = false, dark = false, wide = false } = {}) {
  const root = modalRoot();
  if (!root) return;

  if (blurLanding) {
    const landing = document.querySelector('.landing-page');
    if (landing) landing.classList.add('is-blurred');
  }

  const existingBody = document.getElementById('modal-body');
  const existingCard = document.getElementById('modal-card');

  if (existingBody && existingCard) {
    existingCard.className = `modal-card modal-card--settled ${dark ? 'modal-card--dark' : 'modal-card--light'} ${wide ? 'modal-card--wide' : ''}`;
    existingBody.innerHTML = html;
    return;
  }

  root.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div id="modal-card" class="modal-card ${dark ? 'modal-card--dark' : 'modal-card--light'} ${wide ? 'modal-card--wide' : ''}" role="dialog" aria-modal="true">
        <button class="modal-close-btn" id="modal-close-x" aria-label="Close">✕</button>
        <div id="modal-body">${html}</div>
      </div>
    </div>
  `;
  document.getElementById('modal-close-x')?.addEventListener('click', closeModal);
  document.getElementById('modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });
}

export function openSignInModal({ staffMode = false, initialEmail = '' } = {}) {
  let otpSent = false;
  let sending = false;
  let typedEmail = initialEmail || (staffMode ? 'wedhubhq@gmail.com' : '');

  const renderInner = () => {
    mountModal(
      `
      <div style="text-align:center;margin-bottom:20px;">
        <h2 style="margin:0;font-size:22px;font-weight:700;letter-spacing:-0.02em;">
          ${staffMode ? 'WedHub Team Sign In' : 'Sign in to WedHub'}
        </h2>
        <p style="margin:6px 0 0;font-size:13px;opacity:0.75;">
          ${staffMode ? 'Enter your invited WedHub team email for a login code.' : 'Enter your email to receive a one-time code or login link.'}
        </p>
      </div>

      <form id="signin-form">
        <div class="field-group">
          <label class="field-label">Email Address</label>
          <div style="display:flex;gap:8px;">
            <input class="field-input" type="email" id="auth-email" value="${escapeHtml(typedEmail)}" placeholder="you@studio.com" required />
            ${
              otpSent
                ? `<button type="button" class="btn-pill-outline btn-sm" id="send-otp-btn" style="color:#fff;border-color:rgba(255,255,255,0.35);">Resend</button>`
                : ''
            }
          </div>
        </div>
        ${
          otpSent
            ? `
          <div class="field-group">
            <label class="field-label">One-Time Code</label>
            <input class="field-input" type="text" id="auth-otp" maxlength="8" placeholder="Enter code from email" autocomplete="one-time-code" required />
            <div style="font-size:11.5px;opacity:0.72;margin-top:6px;">
              Check your inbox (and spam folder) — enter the verification code from your email.
            </div>
          </div>`
            : ''
        }
        <button type="submit" class="btn-pill-dark" id="auth-submit-btn" style="width:100%;margin-top:6px;background:#ffffff;color:#14161b;border-color:#ffffff;" ${sending ? 'disabled' : ''}>
          ${sending ? 'Please wait...' : otpSent ? 'Verify & Continue' : 'Send Login Code'}
        </button>
      </form>
      `,
      { blurLanding: true, dark: true }
    );

    const requestOtp = async (email) => {
      if (!email || sending) return;
      sending = true;
      renderInner();
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: {
          shouldCreateUser: true,
          emailRedirectTo: window.location.origin
        }
      });
      sending = false;
      if (error) {
        store.toast(error.message || 'Could not send login email.');
        renderInner();
        return;
      }
      otpSent = true;
      store.toast(`Verification code sent to ${email}.`);
      renderInner();
    };

    document.getElementById('send-otp-btn')?.addEventListener('click', () => {
      typedEmail = document.getElementById('auth-email')?.value.trim() || typedEmail;
      requestOtp(typedEmail);
    });

    document.getElementById('signin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      typedEmail = document.getElementById('auth-email')?.value.trim() || '';
      if (!otpSent) {
        await requestOtp(typedEmail);
        return;
      }
      const token = document.getElementById('auth-otp')?.value.trim() || '';
      if (!token) return;
      sending = true;
      renderInner();
      let { data, error } = await supabase.auth.verifyOtp({
        email: typedEmail,
        token,
        type: 'email'
      });
      if (error || !data?.session) {
        const retry = await supabase.auth.verifyOtp({
          email: typedEmail,
          token,
          type: 'signup'
        });
        if (!retry.error && retry.data?.session) {
          data = retry.data;
          error = null;
        }
      }
      if (error || !data?.session) {
        sending = false;
        store.toast(error?.message || 'Invalid or expired code.');
        renderInner();
        return;
      }
      resetOnboardingDraft();
      const hydrated = await store.hydrateFromSupabase(data.session);
      sending = false;
      if (hydrated) {
        closeModal();
      } else {
        renderInner();
      }
    });
  };

  renderInner();
}

export function openAccountModal(initialTab = 'account') {
  let tab = initialTab;
  let draftAvatar = { ...(store.state.user.avatar || { type: 'character', value: 'char-director' }) };
  let couponPromptPlan = '';

  const render = () => {
    const { user } = store.state;
    const plan = store.getPlan();
    const plans = store.getAllPlans();

    mountModal(
      `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:18px;padding-right:32px;">
        <div>
          <h2 style="margin:0;font-size:20px;font-weight:700;">Account &amp; Plan</h2>
          <p style="margin:4px 0 0;font-size:12.5px;color:var(--ink-soft);">${escapeHtml(user.email)} · ${escapeHtml(store.getRoleLabel())}</p>
        </div>
      </div>

      <div class="segmented-tabs" style="margin-bottom:18px;">
        <button type="button" class="segmented-tab ${tab === 'account' ? 'is-active' : ''}" id="acc-tab-details">Account Details</button>
        <button type="button" class="segmented-tab ${tab === 'billing' ? 'is-active' : ''}" id="acc-tab-billing">Billing &amp; Plans</button>
      </div>

      ${
        tab === 'account'
          ? `
        <div style="display:flex;align-items:center;gap:14px;margin-bottom:14px;flex-wrap:wrap;">
          <div class="avatar-preview-ring">
            ${renderUserAvatar({ name: user.name, avatar: draftAvatar }, 56)}
          </div>
          <div style="flex:1;min-width:200px;">
            <label class="btn-pill-outline btn-sm" style="cursor:pointer;">
              Upload Photo
              <input type="file" id="acc-avatar-upload" accept="image/*" style="display:none;" />
            </label>
            <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">
              ${ANIMATED_CHARACTERS.map(
                (ch) => `
                <button type="button" class="char-mini-btn ${draftAvatar.type === 'character' && draftAvatar.value === ch.id ? 'is-selected' : ''}" data-char-id="${ch.id}">
                  <span class="avatar-char-wrap" style="width:32px;height:32px;background:${ch.bg};">${ch.svg}</span>
                </button>
              `
              ).join('')}
            </div>
          </div>
        </div>

        <form id="account-form">
          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Name</label>
              <input class="field-input" id="acc-name" value="${escapeHtml(user.name)}" required />
            </div>
            <div class="field-group">
              <label class="field-label">Phone Number</label>
              <input class="field-input" id="acc-phone" value="${escapeHtml(user.phone)}" />
            </div>
          </div>
          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Email</label>
              <input class="field-input" id="acc-email" value="${escapeHtml(user.email)}" required />
            </div>
            <div class="field-group">
              <label class="field-label">Studio / Brand</label>
              <input class="field-input" id="acc-agency" value="${escapeHtml(user.agency)}" />
            </div>
          </div>
          <div class="field-group">
            <label class="field-label">Current Plan</label>
            <input class="field-input" value="${escapeHtml(plan.name)}" disabled />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:8px;">
            <button type="submit" class="btn-pill-dark">Save Changes</button>
          </div>
        </form>
        `
          : `
        <div class="card-surface" style="margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div>
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--ink-soft);">Active Plan</div>
              <div style="font-size:17px;font-weight:700;margin-top:2px;">${escapeHtml(plan.name)} — ${escapeHtml(plan.price)}</div>
              <div style="font-size:12.5px;color:var(--ink-soft);margin-top:4px;">${escapeHtml(plan.summary)}</div>
            </div>
            <span class="mini-tag">${escapeHtml(user.billing?.status || plan.shortLabel)}</span>
          </div>
        </div>

        <div class="card-surface" id="coupon-redeem-box" style="margin-bottom:14px;${couponPromptPlan ? 'border-color:#14161b;background:rgba(255,255,255,0.88);' : ''}">
          <div style="font-weight:700;font-size:13.5px;margin-bottom:4px;">
            ${couponPromptPlan ? `Unlock ${escapeHtml(couponPromptPlan)} with a Beta Coupon` : 'Have a Team or Beta Coupon Code?'}
          </div>
          <div style="font-size:12px;color:var(--ink-soft);margin-bottom:10px;">
            Online card &amp; UPI checkout is launching soon. Enter your WedHub beta coupon code to unlock Pro features immediately.
          </div>
          <form id="coupon-redeem-form" style="display:flex;gap:8px;flex-wrap:wrap;">
            <input class="field-input" id="coupon-code-input" placeholder="Enter coupon code (e.g. VEDHASFNDS001)" style="flex:1;min-width:180px;text-transform:uppercase;" required />
            <button type="submit" class="btn-pill-dark btn-sm">Apply Coupon</button>
          </form>
        </div>

        <div style="display:flex;flex-direction:column;gap:10px;">
          ${Object.values(plans)
            .map((p) => {
              const isActive = user.plan === p.id;
              const isPaidTier = p.id === 'individual_paid' || p.id === 'studio_paid';
              return `
            <div class="card-surface" style="padding:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;${isActive ? 'border-color:#14161b;background:rgba(255,255,255,0.85);' : ''}">
              <div>
                <div style="font-weight:700;font-size:14px;">${escapeHtml(p.name)} <span style="font-weight:500;color:var(--ink-soft);font-size:12px;">(${escapeHtml(p.price)})</span></div>
                <div style="font-size:12px;color:var(--ink-soft);margin-top:2px;">${escapeHtml(p.summary)}</div>
              </div>
              <div style="display:flex;gap:6px;flex-shrink:0;">
                ${
                  isActive
                    ? `<button type="button" class="btn-pill-outline btn-sm" disabled>Active</button>`
                    : isPaidTier
                    ? `<button type="button" class="btn-pill-dark btn-sm buy-pro-btn" data-plan-name="${escapeHtml(p.name)}">Buy Pro</button>
                       ${store.isWedHubAdmin() ? `<button type="button" class="btn-pill-outline btn-sm switch-plan-btn" data-plan="${p.id}" title="Admin preview switch">Test</button>` : ''}`
                    : `<button type="button" class="btn-pill-outline btn-sm switch-plan-btn" data-plan="${p.id}">Select</button>`
                }
              </div>
            </div>
          `;
            })
            .join('')}
        </div>
        `
      }
      `,
      { wide: true }
    );

    document.getElementById('acc-tab-details')?.addEventListener('click', () => {
      tab = 'account';
      render();
    });
    document.getElementById('acc-tab-billing')?.addEventListener('click', () => {
      tab = 'billing';
      render();
    });

    document.querySelectorAll('.char-mini-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        draftAvatar = { type: 'character', value: btn.dataset.charId };
        render();
      });
    });

    document.getElementById('acc-avatar-upload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const compressed = await compressImageFile(file, 240, 0.8);
        draftAvatar = { type: 'upload', value: compressed };
        render();
      } catch {
        store.toast('Could not load image.');
      }
    });

    document.getElementById('account-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      store.updateAccount({
        name: document.getElementById('acc-name').value.trim(),
        phone: document.getElementById('acc-phone').value.trim(),
        email: document.getElementById('acc-email').value.trim(),
        agency: document.getElementById('acc-agency').value.trim(),
        avatar: draftAvatar
      });
      closeModal();
    });
    document.querySelectorAll('.switch-plan-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.switchPlanAndRole(btn.dataset.plan, store.state.user.role);
        render();
      });
    });

    document.querySelectorAll('.buy-pro-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        couponPromptPlan = btn.dataset.planName || 'Pro';
        render();
        requestAnimationFrame(() => {
          document.getElementById('coupon-code-input')?.focus();
        });
      });
    });

    document.getElementById('coupon-redeem-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = document.getElementById('coupon-code-input')?.value || '';
      const res = store.redeemCoupon(code);
      if (res?.error) {
        store.toast(res.error);
        return;
      }
      couponPromptPlan = '';
      render();
    });
  };

  render();
}

// Supports both catalogue tracks (trackId) AND client-added custom links (customTrack object)
export function openUseTrackModal(trackIdOrObj, presetClient = null) {
  const isCustom = typeof trackIdOrObj === 'object' && trackIdOrObj !== null;
  const track = isCustom
    ? {
        id: trackIdOrObj.id || `custom-${Date.now()}`,
        title: trackIdOrObj.title,
        artist: trackIdOrObj.meta?.artist || 'Couple Link',
        duration: trackIdOrObj.meta?.duration || '',
        source: trackIdOrObj.meta?.source || 'Link',
        url: trackIdOrObj.url,
        events: [trackIdOrObj.event || 'General']
      }
    : store.state.tracks.find((t) => t.id === trackIdOrObj);

  if (!track) return;

  let selectedClientId = presetClient?.clientId || store.state.clients[0]?.id || '';
  let selectedCoupleId = presetClient?.coupleId || store.state.clients[0]?.couples[0]?.id || '';
  let loggedEntry = null;

  const render = () => {
    const clients = store.state.clients;
    const events = store.state.taxonomies.events;
    const activeClient = clients.find((c) => c.id === selectedClientId);
    const couples = activeClient?.couples || [];
    if (!couples.some((cp) => cp.id === selectedCoupleId)) {
      selectedCoupleId = couples[0]?.id || '';
    }

    const clientUsages = selectedClientId
      ? store.getClientUsageForTrack(track, selectedClientId)
      : [];
    const allUsages = store.getClientUsageForTrack(track);
    const recentMatch = clientUsages.find((u) => store.isRecentRepeat(u.usedAt).isRecent);
    const limits = store.getLimits();

    const ytLink = track.youtubeUrl || (track.source === 'YouTube' ? track.url : '');
    const spLink = track.spotifyUrl || (track.source === 'Spotify' ? track.url : '');
    const scLink = track.soundcloudUrl || (track.source === 'SoundCloud' ? track.url : '');
    const fallbackLink = !ytLink && !spLink && !scLink ? track.url : '';

    mountModal(
      `
      <div style="padding-right:28px;">
        <h2 style="margin:0 0 2px;font-size:20px;font-weight:700;">${escapeHtml(track.title)}</h2>
        <div style="font-size:13px;color:var(--ink-soft);margin-bottom:16px;">${escapeHtml(track.artist)}${track.duration ? ` · ${escapeHtml(track.duration)}` : ''}</div>
      </div>

      ${
        !loggedEntry
          ? clients.length === 0
            ? `
          <div class="card-surface" style="text-align:center;padding:24px;">
            <p style="margin:0 0 12px;font-size:13.5px;color:var(--ink-soft);">Add a client in <strong>Studio</strong> first so we can log which project uses this track.</p>
            <button type="button" class="btn-pill-dark btn-sm" id="goto-studio-for-client">Go to Studio</button>
          </div>`
            : `
        <form id="use-track-form">
          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Client</label>
              <select class="field-select" id="use-client-select" required>
                ${clients.map((c) => `<option value="${c.id}" ${c.id === selectedClientId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">Couple</label>
              <select class="field-select" id="use-couple-select">
                ${
                  couples.length
                    ? couples.map((cp) => `<option value="${cp.id}" ${cp.id === selectedCoupleId ? 'selected' : ''}>${escapeHtml(cp.names)}</option>`).join('')
                    : '<option value="">General Project</option>'
                }
              </select>
            </div>
          </div>

          ${
            !limits.repeatAvoidance
              ? ''
              : recentMatch
              ? `
            <div class="alert-banner alert-banner--warn" style="margin-bottom:14px;">
              <div style="display:flex;gap:10px;align-items:flex-start;">
                <span style="margin-top:2px;">${icons.warn}</span>
                <div>
                  <strong>Used recently (${store.isRecentRepeat(recentMatch.usedAt).daysAgo} days ago) for ${escapeHtml(activeClient?.name || 'this client')}.</strong>
                  <div style="font-size:12px;margin-top:2px;">Logged by ${escapeHtml(recentMatch.usedBy)} on ${escapeHtml(recentMatch.usedAt)} (${escapeHtml(recentMatch.event)}).</div>
                </div>
              </div>
            </div>`
              : clientUsages.length > 0
              ? `
            <div class="alert-banner alert-banner--info" style="margin-bottom:14px;">
              <div>Previously used ${clientUsages.length} time(s) for <strong>${escapeHtml(activeClient?.name)}</strong>.</div>
            </div>`
              : `
            <div class="alert-banner alert-banner--success" style="margin-bottom:14px;">
              <div>Not used before for <strong>${escapeHtml(activeClient?.name || 'this client')}</strong>.</div>
            </div>`
          }

          ${
            allUsages.length > 0
              ? `
            <div class="card-surface" style="padding:12px;margin-bottom:14px;">
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:var(--ink-soft);margin-bottom:6px;">
                Previous Uses (${allUsages.length})
              </div>
              <div style="display:flex;flex-direction:column;gap:6px;max-height:120px;overflow-y:auto;">
                ${allUsages
                  .map((u) => {
                    const cl = clients.find((c) => c.id === u.clientId);
                    const cp = cl?.couples.find((x) => x.id === u.coupleId);
                    return `
                      <div style="font-size:12px;display:flex;justify-content:space-between;gap:8px;padding-bottom:5px;border-bottom:1px solid rgba(22,24,29,0.08);">
                        <div><strong>${escapeHtml(cl?.name || 'Client')}</strong>${cp ? ` · ${escapeHtml(cp.names)}` : ''} <span style="color:var(--ink-soft);">(${escapeHtml(u.event)})</span></div>
                        <div style="white-space:nowrap;color:var(--ink-muted);">${escapeHtml(u.usedAt)}</div>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            </div>`
              : ''
          }

          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label">Event</label>
              <select class="field-select" id="use-event-select">
                ${events.map((ev) => `<option value="${escapeHtml(ev.id)}" ${track.events.includes(ev.id) ? 'selected' : ''}>${escapeHtml(ev.id)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label class="field-label">Note (Optional)</label>
              <input class="field-input" id="use-note-input" placeholder="e.g. Teaser intro" />
            </div>
          </div>

          <button type="submit" class="btn-pill-dark" style="width:100%;margin-top:4px;">
            Log &amp; Get Track Links
          </button>
        </form>
        `
          : `
        <div class="alert-banner alert-banner--success" style="margin-bottom:16px;">
          <div>Logged for <strong>${escapeHtml(activeClient?.name || 'Client')}</strong> (${escapeHtml(loggedEntry.event)}).</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${[
            { label: 'Spotify', url: spLink },
            { label: 'SoundCloud', url: scLink },
            { label: 'YouTube', url: ytLink },
            { label: 'Track Link', url: fallbackLink }
          ]
            .filter((item) => Boolean(item.url))
            .map(
              (item) => `
            <div class="card-surface" style="padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;font-size:13px;">${item.label}</div>
                <div style="font-size:11.5px;color:var(--ink-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(item.url)}</div>
              </div>
              <div style="display:flex;gap:8px;">
                <a class="btn-pill-dark btn-sm" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">Open ${item.label} ${icons.external}</a>
                <button type="button" class="btn-pill-outline btn-sm copy-link-btn" data-url="${escapeHtml(item.url)}">${icons.copy} Copy</button>
              </div>
            </div>`
            )
            .join('')}
        </div>
        `
      }
      `,
      { wide: true }
    );

    document.getElementById('goto-studio-for-client')?.addEventListener('click', () => {
      closeModal();
      store.navigate('studio');
    });
    document.getElementById('use-client-select')?.addEventListener('change', (e) => {
      selectedClientId = e.target.value;
      render();
    });
    document.getElementById('use-couple-select')?.addEventListener('change', (e) => {
      selectedCoupleId = e.target.value;
    });
    document.getElementById('use-track-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      loggedEntry = store.logTrackUsage({
        trackId: track.id,
        trackObj: track,
        clientId: selectedClientId,
        coupleId: selectedCoupleId,
        event: document.getElementById('use-event-select')?.value,
        filmNote: document.getElementById('use-note-input')?.value
      });
      render();
    });
    document.querySelectorAll('.copy-link-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigator.clipboard?.writeText(btn.dataset.url).catch(() => {});
        store.toast('Track link copied.');
      });
    });
  };

  render();
}

export function openAddToPlaylistModal(trackId) {
  const track = store.state.tracks.find((t) => t.id === trackId);
  if (!track) return;

  let pendingDuplicate = null;

  const render = () => {
    const limits = store.getLimits();
    const isCurator = store.isCurator();
    const isAdmin = store.isWedHubAdmin();
    const available = store.state.playlists.filter(
      (p) => p.type === 'personal' || (p.type === 'shared' && limits.sharedPlaylists)
    );
    const prebuilt = isCurator ? store.state.prebuiltPlaylists : [];

    mountModal(`
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;">Add to Playlist</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">${escapeHtml(track.title)} — ${escapeHtml(track.artist)}</p>

      ${
        pendingDuplicate
          ? `
        <div class="alert-banner alert-banner--warn" style="margin-bottom:14px;">
          <div>
            <strong>Already in ${escapeHtml(pendingDuplicate.name)}:</strong> Do you want to add this track again?
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button type="button" class="btn-pill-dark btn-sm" id="confirm-dup-pl">Add Anyway</button>
              <button type="button" class="btn-pill-outline btn-sm" id="cancel-dup-pl">Cancel</button>
            </div>
          </div>
        </div>`
          : ''
      }

      ${
        available.length > 0
          ? `
        <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
          ${available
            .map((pl) => {
              const added = pl.trackIds.includes(track.id);
              return `
                <button type="button" class="card-surface add-pl-pick" data-kind="user" data-pl-id="${pl.id}" data-pl-name="${escapeHtml(pl.name)}" style="padding:11px 14px;display:flex;justify-content:space-between;align-items:center;text-align:left;width:100%;">
                  <div>
                    <div style="font-weight:700;font-size:13.5px;">${escapeHtml(pl.name)}</div>
                    <div style="font-size:11.5px;color:var(--ink-soft);text-transform:uppercase;">${pl.type} · ${pl.trackIds.length} tracks</div>
                  </div>
                  <span class="mini-tag ${added ? 'mini-tag--repeat' : ''}">${added ? 'Added' : '+ Add'}</span>
                </button>
              `;
            })
            .join('')}
        </div>`
          : ''
      }

      ${
        isCurator
          ? `
        <div style="margin-bottom:14px;">
          <div class="field-label" style="margin-bottom:8px;">Pre-Built Playlists (WedHub)</div>
          ${
            prebuilt.length === 0
              ? `<div style="font-size:12.5px;color:var(--ink-soft);margin-bottom:8px;">No pre-built playlists yet.</div>`
              : `<div style="display:flex;flex-direction:column;gap:8px;">
                  ${prebuilt
                    .map((pl) => {
                      const added = pl.trackIds.includes(track.id);
                      return `
                        <button type="button" class="card-surface add-pl-pick" data-kind="prebuilt" data-pl-id="${pl.id}" data-pl-name="${escapeHtml(pl.title)}" style="padding:11px 14px;display:flex;justify-content:space-between;align-items:center;text-align:left;width:100%;">
                          <div>
                            <div style="font-weight:700;font-size:13.5px;">${escapeHtml(pl.title)}</div>
                            <div style="font-size:11.5px;color:var(--ink-soft);">PRE-BUILT · ${pl.trackIds.length} tracks</div>
                          </div>
                          <span class="mini-tag ${added ? 'mini-tag--repeat' : ''}">${added ? 'Added' : '+ Add'}</span>
                        </button>
                      `;
                    })
                    .join('')}
                </div>`
          }
        </div>`
          : ''
      }

      <form id="quick-create-pl-form" style="border-top:1px solid var(--line-soft);padding-top:14px;">
        <label class="field-label">${isAdmin ? 'Create Personal or Pre-Built Playlist' : 'Create New Personal Playlist'}</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input class="field-input" id="quick-pl-name" placeholder="Playlist name..." style="flex:1;min-width:160px;" required />
          ${
            isAdmin
              ? `<select class="field-select" id="quick-pl-kind" style="width:auto;">
                  <option value="personal">Personal</option>
                  <option value="prebuilt">Pre-Built</option>
                </select>`
              : ''
          }
          <button type="submit" class="btn-pill-dark btn-sm">Create &amp; Add</button>
        </div>
      </form>
    `);

    document.querySelectorAll('.add-pl-pick').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.kind;
        const res =
          kind === 'prebuilt'
            ? store.addTrackToPrebuiltPlaylist(btn.dataset.plId, track.id)
            : store.addTrackToPlaylist(btn.dataset.plId, track.id);
        if (res.duplicate) {
          pendingDuplicate = { kind, id: btn.dataset.plId, name: btn.dataset.plName };
          render();
          return;
        }
        closeModal();
      });
    });

    document.getElementById('confirm-dup-pl')?.addEventListener('click', () => {
      if (!pendingDuplicate) return;
      if (pendingDuplicate.kind === 'prebuilt') {
        store.addTrackToPrebuiltPlaylist(pendingDuplicate.id, track.id, { allowRepeat: true });
      } else {
        store.addTrackToPlaylist(pendingDuplicate.id, track.id, { allowRepeat: true });
      }
      closeModal();
    });
    document.getElementById('cancel-dup-pl')?.addEventListener('click', () => {
      pendingDuplicate = null;
      render();
    });

    document.getElementById('quick-create-pl-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = document.getElementById('quick-pl-name').value;
      const kind = document.getElementById('quick-pl-kind')?.value || 'personal';
      if (kind === 'prebuilt' && isAdmin) {
        const res = store.curatePrebuiltPlaylist({ title: name, tag: 'CURATED', trackIds: [track.id] });
        if (res.playlist) closeModal();
      } else {
        const res = store.createPlaylist({ name, type: 'personal' });
        if (res.playlist) {
          store.addTrackToPlaylist(res.playlist.id, track.id);
          closeModal();
        }
      }
    });
  };

  render();
}

export function openAddToCoupleListModal(trackId) {
  const track = store.state.tracks.find((t) => t.id === trackId);
  if (!track) return;

  let pendingDuplicate = null;

  const render = () => {
    const portals = store.state.couplePortals;

    mountModal(`
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;">Send to Couple for Approval</h2>
      <p style="margin:0 0 14px;font-size:13px;color:var(--ink-soft);">${escapeHtml(track.title)} — ${escapeHtml(track.artist)}</p>

      ${
        pendingDuplicate
          ? `
        <div class="alert-banner alert-banner--warn" style="margin-bottom:14px;">
          <div>
            <strong>Already shared with ${escapeHtml(pendingDuplicate.coupleNames)}:</strong> Send it again anyway?
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button type="button" class="btn-pill-dark btn-sm" id="confirm-dup-cp">Send Anyway</button>
              <button type="button" class="btn-pill-outline btn-sm" id="cancel-dup-cp">Cancel</button>
            </div>
          </div>
        </div>`
          : ''
      }

      ${
        portals.length === 0
          ? `<div class="card-surface">No couple portals yet. Add a client &amp; couple in <strong>Studio</strong>, then create a portal in <strong>Couple Portal</strong>.</div>`
          : `
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${portals
            .map((cp) => {
              const inList =
                cp.wishlistTrackIds.includes(track.id) ||
                (cp.proposedTracks || []).some((p) => p.trackId === track.id);
              return `
                <button type="button" class="card-surface add-cp-pick" data-cp-id="${cp.id}" style="padding:12px 14px;display:flex;justify-content:space-between;align-items:center;text-align:left;width:100%;">
                  <div>
                    <div style="font-weight:700;font-size:14px;">${escapeHtml(cp.coupleNames)}</div>
                    <div style="font-size:11.5px;color:var(--ink-soft);">${escapeHtml(cp.clientName)} · PIN ${escapeHtml(cp.pin)}</div>
                  </div>
                  <span class="mini-tag ${inList ? 'mini-tag--repeat' : ''}">${inList ? 'Already Shared' : '+ Send'}</span>
                </button>
              `;
            })
            .join('')}
        </div>`
      }
    `);

    document.querySelectorAll('.add-cp-pick').forEach((btn) => {
      btn.addEventListener('click', () => {
        const res = store.proposeTrackForCouple(btn.dataset.cpId, track.id);
        if (res.duplicate) {
          pendingDuplicate = { id: btn.dataset.cpId, coupleNames: res.coupleNames };
          render();
          return;
        }
        closeModal();
      });
    });

    document.getElementById('confirm-dup-cp')?.addEventListener('click', () => {
      if (pendingDuplicate) {
        store.proposeTrackForCouple(pendingDuplicate.id, track.id, { allowRepeat: true });
        closeModal();
      }
    });
    document.getElementById('cancel-dup-cp')?.addEventListener('click', () => {
      pendingDuplicate = null;
      render();
    });
  };

  render();
}

export function openPrebuiltPlaylistModal(playlistId) {
  const pl = store.state.prebuiltPlaylists.find((p) => p.id === playlistId);
  if (!pl) return;

  const render = () => {
    const current = store.state.prebuiltPlaylists.find((p) => p.id === playlistId);
    if (!current) {
      closeModal();
      return;
    }
    const tracks = current.trackIds.map((id) => store.state.tracks.find((t) => t.id === id)).filter(Boolean);
    const isCurator = store.isCurator();

    mountModal(
      `
      <div style="display:flex;align-items:center;gap:16px;margin-bottom:18px;padding-right:28px;">
        <div style="width:76px;height:76px;border-radius:14px;background:${current.gradient};overflow:hidden;flex-shrink:0;">
          ${current.thumbnail ? `<img src="${escapeHtml(current.thumbnail)}" alt="" style="width:100%;height:100%;object-fit:cover;" />` : ''}
        </div>
        <div>
          <span class="mini-tag">${escapeHtml(current.tag)}</span>
          <h2 style="margin:6px 0 2px;font-size:20px;font-weight:700;">${escapeHtml(current.title)}</h2>
          <div style="font-size:12.5px;color:var(--ink-soft);">${tracks.length} track(s)</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">
        ${
          tracks.length === 0
            ? `<div class="card-surface" style="font-size:13px;color:var(--ink-soft);">No tracks in this playlist yet.${isCurator ? ' Add songs from Explore Tracks using the + button.' : ''}</div>`
            : tracks
                .map(
                  (t) => `
              <div class="card-surface" style="padding:10px 14px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
                <div>
                  <div style="font-weight:700;font-size:13.5px;">${escapeHtml(t.title)}</div>
                  <div style="font-size:12px;color:var(--ink-soft);">${escapeHtml(t.artist)} · ${escapeHtml(t.duration)}</div>
                </div>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="btn-pill-outline btn-sm prebuilt-play-btn" data-track-id="${t.id}">Play</button>
                  <button type="button" class="btn-pill-dark btn-sm prebuilt-use-btn" data-track-id="${t.id}">Use</button>
                  ${isCurator ? `<button type="button" class="btn-pill-outline btn-sm prebuilt-rem-btn" data-track-id="${t.id}" style="color:var(--danger);">✕</button>` : ''}
                </div>
              </div>
            `
                )
                .join('')
        }
      </div>
    `,
      { wide: true }
    );

    document.querySelectorAll('.prebuilt-play-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeModal();
        store.openNowPlaying(btn.dataset.trackId);
      });
    });

    document.querySelectorAll('.prebuilt-use-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        openUseTrackModal(btn.dataset.trackId);
      });
    });

    document.querySelectorAll('.prebuilt-rem-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.removeTrackFromPrebuiltPlaylist(playlistId, btn.dataset.trackId);
        render();
      });
    });
  };

  render();
}
