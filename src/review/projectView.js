import {
  createReviewComment,
  createReviewVersion,
  toggleResolveComment,
  updateReviewVersionStatus
} from './api.js';
import { closeReviewModal, mountReviewModal, renderStatusBadge, showToast } from './components.js';
import { createPlayerController, renderVideoPlayerHtml } from './player.js';
import {
  escapeHtml,
  formatProviderLabel,
  formatTimecode,
  parseStreamVideoUrl,
  parseTimecodeInput
} from './utils.js';

let activePlayer = null;
let selectedVersionId = '';
let commentFilter = 'all'; // all | open | resolved
let replyingToId = '';

export function destroyProjectPlayer() {
  if (activePlayer) {
    activePlayer.destroy();
    activePlayer = null;
  }
}

function openAddVersionModal({ project, versions, profile, onAdded }) {
  const nextNum = versions.reduce((max, v) => Math.max(max, Number(v.version_number) || 0), 0) + 1;
  const defaultLabel = `v${nextNum}`;

  mountReviewModal(`
    <h2 style="margin:0 0 6px;font-size:19px;font-weight:700;color:#f0f0f0;">Add Version</h2>
    <p style="margin:0 0 14px;font-size:13px;color:#9a9a9a;">${escapeHtml(project.title)}</p>
    <div class="review-mode-tabs" role="tablist">
      <button type="button" class="review-mode-tab is-active" role="tab" aria-selected="true">Stream Link</button>
      <button type="button" class="review-mode-tab" role="tab" aria-selected="false" disabled title="Cloudflare R2 direct upload arrives in Step 4">
        Direct Upload — Coming in Step 4
      </button>
    </div>
    <form id="rev-add-version-form">
      <div class="grid-2" style="gap:10px;">
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Version Label</label>
          <input class="field-input" id="av-label" value="${escapeHtml(defaultLabel)}" maxlength="40" required />
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Version #</label>
          <input class="field-input" type="number" id="av-num" value="${nextNum}" min="1" required />
        </div>
      </div>
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Unlisted YouTube, Vimeo, or Google Drive URL</label>
        <input class="field-input" id="av-url" placeholder="https://vimeo.com/123456789/abcdef..." required />
        <div id="av-preview" style="font-size:11.5px;color:#9a9a9a;margin-top:6px;">Paste an unlisted video link to validate it.</div>
      </div>
      <div class="field-group">
        <label class="field-label" style="color:#b5b5b5;">Cut Notes (Optional)</label>
        <textarea class="review-textarea" id="av-notes" placeholder="What changed in this cut..."></textarea>
      </div>
      <div id="av-error" style="display:none;color:#f87171;font-size:12.5px;margin-bottom:10px;"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button type="button" class="review-btn" id="av-cancel">Cancel</button>
        <button type="submit" class="review-btn review-btn--primary" id="av-submit">Add Version</button>
      </div>
    </form>
  `);

  document.getElementById('av-url')?.addEventListener('input', (e) => {
    const preview = document.getElementById('av-preview');
    if (!preview) return;
    const p = parseStreamVideoUrl(e.target.value);
    if (p.ok) {
      preview.style.color = '#34d399';
      preview.textContent = `Detected: ${formatProviderLabel(p.provider)} (${p.supportsTimeSync ? 'auto timecode sync' : 'manual mm:ss timecode'})`;
    } else {
      preview.style.color = '#9a9a9a';
      preview.textContent = p.error;
    }
  });

  document.getElementById('av-cancel')?.addEventListener('click', closeReviewModal);
  document.getElementById('rev-add-version-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('av-error');
    const submitBtn = document.getElementById('av-submit');
    const showErr = (msg) => {
      if (errBox) {
        errBox.textContent = msg;
        errBox.style.display = 'block';
      }
    };

    const label = String(document.getElementById('av-label')?.value || '').trim();
    const num = Number(document.getElementById('av-num')?.value || nextNum);
    const rawUrl = String(document.getElementById('av-url')?.value || '').trim();
    const notes = String(document.getElementById('av-notes')?.value || '').trim();

    const parsed = parseStreamVideoUrl(rawUrl);
    if (!parsed.ok) {
      showErr(parsed.error);
      return;
    }

    if (submitBtn) submitBtn.disabled = true;
    const res = await createReviewVersion({
      project_id: project.id,
      workspace_id: project.workspace_id,
      uploaded_by: profile.id,
      version_number: num,
      version_label: label,
      source_type: 'stream_link',
      source_provider: parsed.provider,
      source_url: parsed.canonicalUrl,
      storage_key: '',
      status: 'pending',
      notes
    });
    if (submitBtn) submitBtn.disabled = false;

    if (res.error) {
      showErr(res.error);
      return;
    }
    closeReviewModal();
    selectedVersionId = res.version.id;
    showToast(`Added ${label}.`, 'success');
    if (typeof onAdded === 'function') onAdded(res.version);
  });
}

function renderCommentThread(comment, replies, { canResolve = true } = {}) {
  return `
    <div class="review-comment-item ${comment.resolved ? 'is-resolved' : ''}" data-comment-id="${escapeHtml(comment.id)}">
      <div class="review-comment-top">
        <div style="display:flex;align-items:center;gap:6px;min-width:0;">
          ${
            comment.timecode_seconds !== null && comment.timecode_seconds !== undefined
              ? `<button type="button" class="review-tc-chip" data-seek-tc="${escapeHtml(comment.timecode_seconds)}">${escapeHtml(formatTimecode(comment.timecode_seconds))}</button>`
              : ''
          }
          <span class="review-comment-author">${escapeHtml(comment.author_name)}</span>
          <span class="review-comment-role">${escapeHtml(String(comment.author_role || '').replace(/_/g, ' '))}</span>
        </div>
        ${comment.resolved ? `<span class="review-status-pill review-status-pill--approved">Resolved</span>` : ''}
      </div>
      <div class="review-comment-body">${escapeHtml(comment.body)}</div>
      <div class="review-comment-actions">
        <button type="button" class="review-link-btn" data-reply-to="${escapeHtml(comment.id)}">Reply</button>
        ${
          canResolve
            ? `<button type="button" class="review-link-btn" data-toggle-resolve="${escapeHtml(comment.id)}" data-next-resolved="${comment.resolved ? '0' : '1'}">${comment.resolved ? 'Reopen' : 'Resolve'}</button>`
            : ''
        }
      </div>
      ${
        replies.length
          ? `<div class="review-reply-list">
              ${replies
                .map(
                  (r) => `
                <div class="review-reply-item">
                  <strong style="color:#e3e3e3;">${escapeHtml(r.author_name)}</strong>
                  <span style="color:#767676;font-size:10.5px;"> · ${escapeHtml(String(r.author_role || '').replace(/_/g, ' '))}</span>:
                  <span>${escapeHtml(r.body)}</span>
                </div>`
                )
                .join('')}
            </div>`
          : ''
      }
      ${
        replyingToId === comment.id
          ? `
        <form class="review-reply-form" data-parent-id="${escapeHtml(comment.id)}" style="margin-top:8px;display:flex;gap:6px;">
          <input class="review-search-input" style="min-width:0;padding:6px 9px;font-size:12px;" placeholder="Write a reply..." required />
          <button type="submit" class="review-btn review-btn--sm review-btn--primary">Send</button>
          <button type="button" class="review-btn review-btn--sm" data-cancel-reply>Cancel</button>
        </form>`
          : ''
      }
    </div>
  `;
}

export function renderProjectView({ detail }) {
  const { project, versions = [], comments = [] } = detail;
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || versions[0] || null;
  if (activeVersion) selectedVersionId = activeVersion.id;

  const verComments = activeVersion ? comments.filter((c) => c.version_id === activeVersion.id) : [];
  const topComments = verComments.filter((c) => !c.parent_id);
  const repliesByParent = new Map();
  for (const c of verComments) {
    if (!c.parent_id) continue;
    if (!repliesByParent.has(c.parent_id)) repliesByParent.set(c.parent_id, []);
    repliesByParent.get(c.parent_id).push(c);
  }
  const filteredTop = topComments.filter((c) => {
    if (commentFilter === 'open') return !c.resolved;
    if (commentFilter === 'resolved') return c.resolved;
    return true;
  });

  const shareUrl = `${window.location.origin}/r/${project.slug}`;
  const isDrive = activeVersion?.source_provider === 'google_drive';

  return `
    <main class="review-shell review-shell--theater">
      <div class="review-theater-bar">
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <button type="button" class="review-btn review-btn--sm" id="rev-back-dashboard">← Projects</button>
          <h1 style="margin:0;font-size:20px;font-weight:700;color:#f0f0f0;">${escapeHtml(project.title)}</h1>
          ${renderStatusBadge(activeVersion?.status || project.status)}
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button type="button" class="review-btn review-btn--sm" id="rev-copy-project-link" data-url="${escapeHtml(shareUrl)}">Copy Share Link</button>
          <button type="button" class="review-btn review-btn--sm review-btn--primary" id="rev-add-version-btn">+ Add Version</button>
        </div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
        <div class="review-version-tabs">
          ${
            versions.length
              ? versions
                  .map(
                    (v) => `
              <button type="button" class="review-version-tab ${v.id === activeVersion?.id ? 'is-active' : ''}" data-select-version="${escapeHtml(v.id)}">
                <span>${escapeHtml(v.version_label)}</span>
                ${renderStatusBadge(v.status)}
              </button>`
                  )
                  .join('')
              : `<span style="font-size:12.5px;color:#9a9a9a;">No versions yet</span>`
          }
        </div>
        ${
          activeVersion
            ? `
          <div style="display:flex;align-items:center;gap:8px;">
            <label style="font-size:11.5px;color:#9a9a9a;">Version Status:</label>
            <select class="review-select" id="rev-version-status" style="padding:5px 10px;font-size:12px;">
              <option value="pending" ${activeVersion.status === 'pending' ? 'selected' : ''}>Pending</option>
              <option value="changes_requested" ${activeVersion.status === 'changes_requested' ? 'selected' : ''}>Changes Requested</option>
              <option value="approved" ${activeVersion.status === 'approved' ? 'selected' : ''}>Approved</option>
            </select>
          </div>`
            : ''
        }
      </div>

      <div class="review-theater">
        <div class="review-player-col">
          ${renderVideoPlayerHtml(activeVersion)}
          ${
            topComments.some((c) => c.timecode_seconds !== null)
              ? `
            <div class="review-marker-bar" title="Comment timecode markers">
              <span style="font-size:10px;color:#767676;margin-right:4px;">MARKERS</span>
              ${topComments
                .filter((c) => c.timecode_seconds !== null)
                .map(
                  (c) => `
                <button type="button" class="review-marker-dot ${c.resolved ? 'is-resolved' : ''}" data-seek-tc="${escapeHtml(c.timecode_seconds)}" title="${escapeHtml(`${formatTimecode(c.timecode_seconds)} — ${c.author_name}`)}"></button>`
                )
                .join('')}
            </div>`
              : ''
          }
          ${
            activeVersion
              ? `
            <div class="review-player-meta">
              <div style="font-size:12.5px;color:#9a9a9a;">
                <strong style="color:#e3e3e3;">${escapeHtml(activeVersion.version_label)}</strong>
                · ${escapeHtml(formatProviderLabel(activeVersion.source_provider))}
                ${activeVersion.notes ? ` · ${escapeHtml(activeVersion.notes)}` : ''}
              </div>
              <div style="font-size:12px;color:#767676;" id="rev-live-tc">
                ${isDrive ? 'Enter mm:ss manually for Google Drive embeds' : 'Playhead: 00:00'}
              </div>
            </div>`
              : ''
          }
        </div>

        <aside class="review-comments-panel">
          <div class="review-comments-head">
            <strong style="font-size:13.5px;color:#f0f0f0;">Comments (${topComments.length})</strong>
            <div class="review-filter-tabs">
              <button type="button" class="review-filter-tab ${commentFilter === 'all' ? 'is-active' : ''}" data-cmt-filter="all">All</button>
              <button type="button" class="review-filter-tab ${commentFilter === 'open' ? 'is-active' : ''}" data-cmt-filter="open">Open</button>
              <button type="button" class="review-filter-tab ${commentFilter === 'resolved' ? 'is-active' : ''}" data-cmt-filter="resolved">Resolved</button>
            </div>
          </div>

          <div class="review-comment-list">
            ${
              filteredTop.length
                ? filteredTop.map((c) => renderCommentThread(c, repliesByParent.get(c.id) || [])).join('')
                : `<div style="font-size:12.5px;color:#767676;padding:18px 0;text-align:center;">No comments in this view.</div>`
            }
          </div>

          ${
            activeVersion
              ? `
            <form class="review-composer" id="rev-comment-form">
              <div style="display:flex;align-items:center;gap:8px;">
                <input class="review-search-input" id="rev-tc-input" placeholder="mm:ss" style="max-width:96px;min-width:0;padding:6px 8px;font-size:12px;font-variant-numeric:tabular-nums;" />
                <button type="button" class="review-btn review-btn--sm" id="rev-capture-tc">Use Current</button>
              </div>
              <textarea class="review-textarea" id="rev-comment-body" placeholder="Leave a timecoded note..." required></textarea>
              <button type="submit" class="review-btn review-btn--primary" id="rev-comment-submit">Post Comment</button>
            </form>`
              : ''
          }
        </aside>
      </div>
    </main>
  `;
}

export function bindProjectEvents({ detail, profile, onBack, onReload }) {
  const { project, versions = [] } = detail;
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || versions[0] || null;

  destroyProjectPlayer();
  if (activeVersion) {
    activePlayer = createPlayerController({
      version: activeVersion,
      onTimeUpdate: (t) => {
        const el = document.getElementById('rev-live-tc');
        if (el) el.textContent = `Playhead: ${formatTimecode(t)}`;
      }
    });
  }

  document.getElementById('rev-back-dashboard')?.addEventListener('click', () => {
    destroyProjectPlayer();
    onBack();
  });

  document.getElementById('rev-copy-project-link')?.addEventListener('click', async (e) => {
    const url = e.currentTarget.dataset.url || '';
    try {
      await navigator.clipboard.writeText(url);
      showToast('Share link copied.', 'success');
    } catch {
      showToast(url);
    }
  });

  document.getElementById('rev-add-version-btn')?.addEventListener('click', () => {
    openAddVersionModal({
      project,
      versions,
      profile,
      onAdded: () => onReload()
    });
  });

  document.querySelectorAll('[data-select-version]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedVersionId = btn.dataset.selectVersion;
      replyingToId = '';
      onReload({ localOnly: true });
    });
  });

  document.getElementById('rev-version-status')?.addEventListener('change', async (e) => {
    if (!activeVersion) return;
    const status = e.target.value;
    const res = await updateReviewVersionStatus(activeVersion.id, project.id, status, profile.name || profile.email);
    if (res.error) {
      showToast(res.error, 'error');
      return;
    }
    showToast(`Version marked ${status.replace('_', ' ')}.`, 'success');
    onReload();
  });

  document.querySelectorAll('[data-cmt-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      commentFilter = btn.dataset.cmtFilter;
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('[data-seek-tc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = Number(btn.dataset.seekTc);
      if (activePlayer?.supportsTimeSync) {
        activePlayer.seekTo(sec);
      } else {
        showToast(`Jump to ${formatTimecode(sec)} in the player.`);
      }
    });
  });

  document.getElementById('rev-capture-tc')?.addEventListener('click', () => {
    const input = document.getElementById('rev-tc-input');
    if (!input) return;
    if (activePlayer?.supportsTimeSync) {
      input.value = formatTimecode(activePlayer.getCurrentTime());
    } else {
      showToast('Enter mm:ss manually for Google Drive embeds.');
      input.focus();
    }
  });

  document.getElementById('rev-comment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeVersion) return;
    const tcRaw = document.getElementById('rev-tc-input')?.value || '';
    const tcSec = parseTimecodeInput(tcRaw);
    if (Number.isNaN(tcSec)) {
      showToast('Use mm:ss or hh:mm:ss for timecode.', 'error');
      return;
    }
    const body = String(document.getElementById('rev-comment-body')?.value || '').trim();
    if (!body) return;

    const btn = document.getElementById('rev-comment-submit');
    if (btn) btn.disabled = true;
    const res = await createReviewComment({
      version_id: activeVersion.id,
      project_id: project.id,
      workspace_id: project.workspace_id,
      timecode_seconds: tcSec,
      author_user_id: profile.id,
      author_name: profile.name || profile.email || 'Studio',
      author_role: profile.role === 'studio_editor' ? 'studio_editor' : 'studio_admin',
      body
    });
    if (btn) btn.disabled = false;
    if (res.error) {
      showToast(res.error, 'error');
      return;
    }
    showToast('Comment posted.', 'success');
    onReload();
  });

  document.querySelectorAll('[data-reply-to]').forEach((btn) => {
    btn.addEventListener('click', () => {
      replyingToId = btn.dataset.replyTo;
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('[data-cancel-reply]').forEach((btn) => {
    btn.addEventListener('click', () => {
      replyingToId = '';
      onReload({ localOnly: true });
    });
  });

  document.querySelectorAll('.review-reply-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeVersion) return;
      const parentId = form.dataset.parentId;
      const input = form.querySelector('input');
      const body = String(input?.value || '').trim();
      if (!body) return;
      const res = await createReviewComment({
        version_id: activeVersion.id,
        project_id: project.id,
        workspace_id: project.workspace_id,
        parent_id: parentId,
        author_user_id: profile.id,
        author_name: profile.name || profile.email || 'Studio',
        author_role: profile.role === 'studio_editor' ? 'studio_editor' : 'studio_admin',
        body
      });
      if (res.error) {
        showToast(res.error, 'error');
        return;
      }
      replyingToId = '';
      showToast('Reply added.', 'success');
      onReload();
    });
  });

  document.querySelectorAll('[data-toggle-resolve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.nextResolved === '1';
      const res = await toggleResolveComment(btn.dataset.toggleResolve, next, profile.id);
      if (res.error) {
        showToast(res.error, 'error');
        return;
      }
      showToast(next ? 'Comment resolved.' : 'Comment reopened.', 'success');
      onReload();
    });
  });
}
