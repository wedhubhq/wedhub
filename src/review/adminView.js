import { runBulkProjectStatus, saveAdminSettings, uploadAdminMedia } from './api.js';
import { openReviewSignInModal, showToast } from './components.js';
import { escapeHtml, getDeliverableTypesFromSettings, normalizeDeliverableTypes } from './utils.js';

let dryRunPreview = '';
let bulkPreview = '';
let lastSettingsRef = null;
let deliverableTypesDraft = null;

function renderDeliverableTypesListHtml(list) {
  return list
    .map((label, idx) => {
      const isCustom = label.toLowerCase() === 'custom';
      return `
        <div class="review-type-row" data-type-idx="${idx}">
          <span>${escapeHtml(label)}${isCustom ? ' <span style="font-size:11px;color:#767676;">(always kept)</span>' : ''}</span>
          <div class="review-type-row-actions">
            <button type="button" class="review-type-btn" data-type-move="up" data-type-idx="${idx}" title="Move up" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="review-type-btn" data-type-move="down" data-type-idx="${idx}" title="Move down" ${idx === list.length - 1 ? 'disabled' : ''}>↓</button>
            ${
              isCustom
                ? `<button type="button" class="review-type-btn" disabled title="Custom cannot be removed">×</button>`
                : `<button type="button" class="review-type-btn" data-type-remove="${idx}" title="Remove">×</button>`
            }
          </div>
        </div>
      `;
    })
    .join('');
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });
}

function collectSettingsPatchFromForm() {
  let navLinks = [];
  let featuredSections = [];
  try {
    navLinks = JSON.parse(document.getElementById('adm-nav-json')?.value || '[]');
  } catch {
    return { error: 'Nav Links must be valid JSON.' };
  }
  try {
    featuredSections = JSON.parse(document.getElementById('adm-featured-json')?.value || '[]');
  } catch {
    return { error: 'Featured Sections must be valid JSON.' };
  }

  const allowlist = String(document.getElementById('adm-allowlist')?.value || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  return {
    patch: {
      site_title: String(document.getElementById('adm-title')?.value || '').trim(),
      tagline: String(document.getElementById('adm-tagline')?.value || '').trim(),
      hero_heading: String(document.getElementById('adm-hero-heading')?.value || '').trim(),
      hero_subheading: String(document.getElementById('adm-hero-sub')?.value || '').trim(),
      nav_links: navLinks,
      featured_sections: featuredSections,
      logo_url: String(document.getElementById('adm-logo-url')?.value || '').trim(),
      favicon_url: String(document.getElementById('adm-favicon-url')?.value || '').trim(),
      og_image_url: String(document.getElementById('adm-og-url')?.value || '').trim(),
      admin_allowlist_emails: allowlist,
      deliverable_types: normalizeDeliverableTypes(deliverableTypesDraft || []),
      visibility_toggles: {
        showLandingHero: Boolean(document.getElementById('adm-vis-hero')?.checked),
        showRecentShelf: Boolean(document.getElementById('adm-vis-recent')?.checked),
        showFeaturedShelf: Boolean(document.getElementById('adm-vis-featured')?.checked),
        showStatusFilters: Boolean(document.getElementById('adm-vis-filters')?.checked),
        showGuestApprovalButton: Boolean(document.getElementById('adm-vis-approve')?.checked),
        showDirectUploadBadge: Boolean(document.getElementById('adm-vis-badge')?.checked)
      },
      feature_flags: {
        freeMaxProjects: Number(document.getElementById('adm-flag-free-proj')?.value || 0),
        freeMaxVersionsPerProject: Number(document.getElementById('adm-flag-free-ver')?.value || 1),
        paidDirectUploadEnabled: Boolean(document.getElementById('adm-flag-direct')?.checked),
        paidCouplePortalPinReuse: Boolean(document.getElementById('adm-flag-portal-pin')?.checked),
        paidCustomBranding: Boolean(document.getElementById('adm-flag-branding')?.checked),
        requirePinForGuests: Boolean(document.getElementById('adm-flag-req-pin')?.checked)
      }
    }
  };
}

export function renderAdminView({ session, adminState }) {
  if (!session) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:22px;color:#f0f0f0;">Review Admin Console</h1>
          <p style="margin:0 0 18px;font-size:13px;color:#9a9a9a;">Sign in with an allowlisted WedHub Admin account to manage review site settings.</p>
          <button type="button" class="review-btn review-btn--primary" id="adm-signin-btn">Sign in as Admin</button>
        </div>
      </main>
    `;
  }

  if (adminState?.loading) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="review-empty">Verifying Review Admin access...</div>
      </main>
    `;
  }

  if (adminState?.error) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:22px;color:#f87171;">Access Denied</h1>
          <p style="margin:0 0 16px;font-size:13px;color:#9a9a9a;">${escapeHtml(adminState.error)}</p>
          <button type="button" class="review-btn" id="adm-back-btn">Back to Projects</button>
        </div>
      </main>
    `;
  }

  const s = adminState?.settings || {};
  if (s !== lastSettingsRef || !Array.isArray(deliverableTypesDraft)) {
    lastSettingsRef = s;
    deliverableTypesDraft = [...getDeliverableTypesFromSettings(s)];
  }
  const vis = s.visibility_toggles || {};
  const flags = s.feature_flags || {};
  const stats = adminState?.stats || { projects: 0, versions: 0, comments: 0 };

  return `
    <main class="review-shell">
      <div class="review-page-head">
        <div>
          <h1 class="review-page-title">Review Admin Console</h1>
          <p class="review-page-subtitle">
            Signed in as ${escapeHtml(adminState?.admin?.email || session.user.email)}
            ${s.manually_edited ? ' · Manual edit lock active' : ''}
          </p>
        </div>
        <button type="button" class="review-btn review-btn--sm" id="adm-back-btn">← Back to Projects</button>
      </div>

      <div class="review-stat-row">
        <div class="review-stat-card"><div class="review-stat-label">Review Projects</div><div class="review-stat-val">${stats.projects}</div></div>
        <div class="review-stat-card"><div class="review-stat-label">Versions</div><div class="review-stat-val">${stats.versions}</div></div>
        <div class="review-stat-card"><div class="review-stat-label">Comments</div><div class="review-stat-val">${stats.comments}</div></div>
      </div>

      <form id="adm-settings-form">
        <div class="review-panel">
          <h2 class="review-panel-title">Site Copy & Identity</h2>
          <div class="grid-2" style="gap:12px;">
            <div class="field-group">
              <label class="field-label" style="color:#b5b5b5;">Site Title</label>
              <input class="field-input" id="adm-title" value="${escapeHtml(s.site_title || 'WedHub Review')}" required />
            </div>
            <div class="field-group">
              <label class="field-label" style="color:#b5b5b5;">Tagline</label>
              <input class="field-input" id="adm-tagline" value="${escapeHtml(s.tagline || '')}" />
            </div>
          </div>
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Hero Heading</label>
            <input class="field-input" id="adm-hero-heading" value="${escapeHtml(s.hero_heading || '')}" />
          </div>
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Hero Subheading</label>
            <textarea class="review-textarea" id="adm-hero-sub">${escapeHtml(s.hero_subheading || '')}</textarea>
          </div>
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Admin Allowlist Emails (comma-separated)</label>
            <input class="field-input" id="adm-allowlist" value="${escapeHtml((s.admin_allowlist_emails || []).join(', '))}" />
          </div>
        </div>

        <div class="review-admin-grid">
          <div class="review-panel">
            <h2 class="review-panel-title">Visibility Toggles</h2>
            ${[
              ['adm-vis-hero', 'Show Landing Hero', vis.showLandingHero !== false],
              ['adm-vis-recent', 'Show Recent Cuts Shelf', vis.showRecentShelf !== false],
              ['adm-vis-featured', 'Show Awaiting Review Shelf', vis.showFeaturedShelf !== false],
              ['adm-vis-filters', 'Show Search & Status Filters', vis.showStatusFilters !== false],
              ['adm-vis-approve', 'Show Guest Approval Buttons', vis.showGuestApprovalButton !== false],
              ['adm-vis-badge', 'Show Direct Upload Step-4 Badge', vis.showDirectUploadBadge !== false]
            ]
              .map(
                ([id, label, checked]) => `
              <label class="review-toggle-row">
                <span>${escapeHtml(label)}</span>
                <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} />
              </label>`
              )
              .join('')}
          </div>

          <div class="review-panel">
            <h2 class="review-panel-title">Free vs Paid Feature Flags</h2>
            <div class="grid-2" style="gap:10px;margin-bottom:8px;">
              <div class="field-group" style="margin-bottom:0;">
                <label class="field-label" style="color:#b5b5b5;">Free Max Projects</label>
                <input class="field-input" type="number" min="0" id="adm-flag-free-proj" value="${Number(flags.freeMaxProjects ?? 3)}" />
              </div>
              <div class="field-group" style="margin-bottom:0;">
                <label class="field-label" style="color:#b5b5b5;">Free Max Versions</label>
                <input class="field-input" type="number" min="1" id="adm-flag-free-ver" value="${Number(flags.freeMaxVersionsPerProject ?? 2)}" />
              </div>
            </div>
            ${[
              ['adm-flag-direct', 'Paid Direct Upload (Step 4)', Boolean(flags.paidDirectUploadEnabled)],
              ['adm-flag-portal-pin', 'Paid Couple Portal PIN Reuse', flags.paidCouplePortalPinReuse !== false],
              ['adm-flag-branding', 'Paid Custom Branding', flags.paidCustomBranding !== false],
              ['adm-flag-req-pin', 'Require PIN for Guests', Boolean(flags.requirePinForGuests)]
            ]
              .map(
                ([id, label, checked]) => `
              <label class="review-toggle-row">
                <span>${escapeHtml(label)}</span>
                <input type="checkbox" id="${id}" ${checked ? 'checked' : ''} />
              </label>`
              )
              .join('')}
          </div>
        </div>

        <div class="review-admin-grid">
          <div class="review-panel">
            <h2 class="review-panel-title">Navigation Links (JSON)</h2>
            <textarea class="review-textarea" id="adm-nav-json" style="min-height:110px;font-family:monospace;font-size:12px;">${escapeHtml(JSON.stringify(s.nav_links || [], null, 2))}</textarea>
          </div>
          <div class="review-panel">
            <h2 class="review-panel-title">Featured Sections (JSON)</h2>
            <textarea class="review-textarea" id="adm-featured-json" style="min-height:110px;font-family:monospace;font-size:12px;">${escapeHtml(JSON.stringify(s.featured_sections || [], null, 2))}</textarea>
          </div>
        </div>

        <div class="review-panel">
          <h2 class="review-panel-title">Deliverable Types</h2>
          <p style="margin:0 0 10px;font-size:12.5px;color:#9a9a9a;">
            Controls the Deliverable Type dropdown when creating a new Couple Review Portal or deliverable. <strong>Custom</strong> stays enabled so titles can be entered manually when needed.
          </p>
          <div class="review-type-list" id="adm-deliverable-types-list">
            ${renderDeliverableTypesListHtml(deliverableTypesDraft)}
          </div>
          <div class="review-type-add-row">
            <input class="field-input" id="adm-new-type-input" placeholder="e.g. Pre-Wedding Film" maxlength="48" />
            <button type="button" class="review-btn review-btn--sm" id="adm-add-type-btn">+ Add Type</button>
          </div>
        </div>

        <div class="review-panel">
          <h2 class="review-panel-title">Logo & Media Uploads (Supabase Storage: review-assets)</h2>
          <div class="review-admin-grid">
            ${[
              ['logo', 'Logo URL', 'adm-logo-url', s.logo_url || ''],
              ['favicon', 'Favicon URL', 'adm-favicon-url', s.favicon_url || ''],
              ['og_image', 'Open Graph Image URL', 'adm-og-url', s.og_image_url || '']
            ]
              .map(
                ([kind, label, inputId, val]) => `
              <div class="field-group" style="margin-bottom:0;">
                <label class="field-label" style="color:#b5b5b5;">${escapeHtml(label)}</label>
                <input class="field-input" id="${inputId}" value="${escapeHtml(val)}" placeholder="https://..." style="margin-bottom:8px;" />
                <label class="review-btn review-btn--sm" style="cursor:pointer;">
                  Upload ${escapeHtml(kind.replace('_', ' '))}
                  <input type="file" data-adm-upload="${kind}" data-target-input="${inputId}" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/x-icon" style="display:none;" />
                </label>
              </div>`
              )
              .join('')}
          </div>
        </div>

        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:16px;">
          <button type="button" class="review-btn" id="adm-dry-run-btn">Dry-Run Preview</button>
          <button type="submit" class="review-btn review-btn--primary" id="adm-save-btn">Save Settings</button>
        </div>
        ${dryRunPreview ? `<pre class="review-pre" id="adm-dry-run-out">${escapeHtml(dryRunPreview)}</pre>` : ''}
      </form>

      <div class="review-panel" style="margin-top:20px;">
        <h2 class="review-panel-title">Bulk Project Status (Batches of 20)</h2>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
          <div style="flex:1;min-width:240px;">
            <label class="field-label" style="color:#b5b5b5;">Project UUIDs (comma or newline separated)</label>
            <textarea class="review-textarea" id="adm-bulk-ids" placeholder="uuid-1, uuid-2..."></textarea>
          </div>
          <div>
            <label class="field-label" style="color:#b5b5b5;">Target Status</label>
            <select class="review-select" id="adm-bulk-status">
              <option value="archived">Archived</option>
              <option value="in_review">In Review</option>
              <option value="approved">Approved</option>
              <option value="draft">Draft</option>
            </select>
          </div>
          <button type="button" class="review-btn" id="adm-bulk-dry">Dry-Run</button>
          <button type="button" class="review-btn review-btn--warn" id="adm-bulk-run">Execute</button>
        </div>
        ${bulkPreview ? `<pre class="review-pre" style="margin-top:10px;">${escapeHtml(bulkPreview)}</pre>` : ''}
      </div>
    </main>
  `;
}

export function bindAdminEvents({ onBack, onReloadAdmin, onSettingsUpdated }) {
  document.getElementById('adm-signin-btn')?.addEventListener('click', () => {
    openReviewSignInModal({
      title: 'Review Admin Sign In',
      subtitle: 'Use an allowlisted WedHub Admin account.',
      onSuccess: () => onReloadAdmin()
    });
  });

  document.getElementById('adm-back-btn')?.addEventListener('click', onBack);

  const rerenderDeliverableTypes = () => {
    const container = document.getElementById('adm-deliverable-types-list');
    if (!container) return;
    container.innerHTML = renderDeliverableTypesListHtml(deliverableTypesDraft || []);
    bindDeliverableTypeButtons();
  };

  const bindDeliverableTypeButtons = () => {
    document.querySelectorAll('[data-type-move]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!Array.isArray(deliverableTypesDraft)) return;
        const idx = Number(btn.dataset.typeIdx);
        const dir = btn.dataset.typeMove === 'up' ? -1 : 1;
        const nextIdx = idx + dir;
        if (nextIdx < 0 || nextIdx >= deliverableTypesDraft.length) return;
        const copy = [...deliverableTypesDraft];
        [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
        deliverableTypesDraft = copy;
        rerenderDeliverableTypes();
      });
    });

    document.querySelectorAll('[data-type-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!Array.isArray(deliverableTypesDraft)) return;
        const idx = Number(btn.dataset.typeRemove);
        const item = deliverableTypesDraft[idx];
        if (!item || item.toLowerCase() === 'custom') return;
        deliverableTypesDraft = deliverableTypesDraft.filter((_, i) => i !== idx);
        rerenderDeliverableTypes();
      });
    });
  };

  bindDeliverableTypeButtons();

  const addTypeFromInput = () => {
    const input = document.getElementById('adm-new-type-input');
    const val = String(input?.value || '').trim().slice(0, 48);
    if (!val) return;
    if (!Array.isArray(deliverableTypesDraft)) deliverableTypesDraft = [];
    if (deliverableTypesDraft.some((t) => t.toLowerCase() === val.toLowerCase())) {
      showToast(`"${val}" is already in the list.`, 'error');
      return;
    }
    if (deliverableTypesDraft.length >= 25) {
      showToast('Maximum 25 deliverable types.', 'error');
      return;
    }
    const customIdx = deliverableTypesDraft.findIndex((t) => t.toLowerCase() === 'custom');
    if (customIdx >= 0) {
      deliverableTypesDraft = [
        ...deliverableTypesDraft.slice(0, customIdx),
        val,
        ...deliverableTypesDraft.slice(customIdx)
      ];
    } else {
      deliverableTypesDraft = [...deliverableTypesDraft, val, 'Custom'];
    }
    if (input) input.value = '';
    rerenderDeliverableTypes();
  };

  document.getElementById('adm-add-type-btn')?.addEventListener('click', addTypeFromInput);
  document.getElementById('adm-new-type-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addTypeFromInput();
    }
  });

  document.querySelectorAll('[data-adm-upload]').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataBase64 = await readFileAsBase64(file);
        const res = await uploadAdminMedia({
          kind: input.dataset.admUpload,
          contentType: file.type || 'image/png',
          dataBase64
        });
        if (!res.ok) {
          showToast(res.error || 'Upload failed.', 'error');
          return;
        }
        const target = document.getElementById(input.dataset.targetInput);
        if (target) target.value = res.url;
        showToast('Asset uploaded. Save settings to apply.', 'success');
      } catch (err) {
        showToast(err?.message || 'Upload failed.', 'error');
      } finally {
        e.target.value = '';
      }
    });
  });

  document.getElementById('adm-dry-run-btn')?.addEventListener('click', async () => {
    const collected = collectSettingsPatchFromForm();
    if (collected.error) {
      showToast(collected.error, 'error');
      return;
    }
    const res = await saveAdminSettings(collected.patch, { dryRun: true });
    if (!res.ok) {
      showToast(res.error || 'Dry-run failed.', 'error');
      return;
    }
    dryRunPreview = JSON.stringify(res, null, 2);
    showToast('Dry-run validated (no changes written).', 'success');
    onReloadAdmin({ renderOnly: true });
  });

  document.getElementById('adm-settings-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const collected = collectSettingsPatchFromForm();
    if (collected.error) {
      showToast(collected.error, 'error');
      return;
    }
    const btn = document.getElementById('adm-save-btn');
    if (btn) btn.disabled = true;
    const res = await saveAdminSettings(collected.patch, { dryRun: false });
    if (btn) btn.disabled = false;
    if (!res.ok) {
      showToast(res.error || 'Could not save settings.', 'error');
      return;
    }
    dryRunPreview = '';
    lastSettingsRef = res.settings;
    deliverableTypesDraft = [...getDeliverableTypesFromSettings(res.settings)];
    showToast('Settings saved (manual edit lock enabled).', 'success');
    onSettingsUpdated(res.settings);
  });

  const runBulk = async (dryRun) => {
    const ids = String(document.getElementById('adm-bulk-ids')?.value || '')
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const status = String(document.getElementById('adm-bulk-status')?.value || 'archived');
    const res = await runBulkProjectStatus({ projectIds: ids, status, dryRun });
    bulkPreview = JSON.stringify(res, null, 2);
    if (!res.ok) showToast(res.error || 'Bulk request failed.', 'error');
    else showToast(dryRun ? 'Bulk dry-run complete.' : `Updated ${res.processedCount} projects.`, 'success');
    onReloadAdmin({ renderOnly: true });
  };

  document.getElementById('adm-bulk-dry')?.addEventListener('click', () => runBulk(true));
  document.getElementById('adm-bulk-run')?.addEventListener('click', () => runBulk(false));
}
