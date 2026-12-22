import { postPublicComment, submitPublicApproval, unlockPublicProject } from './api.js';
import { renderPinGateCard, renderStatusBadge, showToast } from './components.js';
import { createPlayerController, renderVideoPlayerHtml } from './player.js';
import {
  escapeHtml,
  formatProviderLabel,
  formatTimecode,
  parseTimecodeInput
} from './utils.js';

let publicPlayer = null;
let selectedVersionId = '';
let guestName = '';
let replyingToId = '';

export function destroyPublicPlayer() {
  if (publicPlayer) {
    publicPlayer.destroy();
    publicPlayer = null;
  }
}

export function renderPublicView({ state }) {
  const { loading, error, locked, header, unlocked, data, settings } = state;

  if (loading) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:20px;color:#f0f0f0;">Loading Review...</h1>
          <p style="margin:0;color:#9a9a9a;font-size:13px;">Preparing your screening link.</p>
        </div>
      </main>
    `;
  }

  if (!header && error) {
    return `
      <main class="review-shell review-shell--narrow">
        <div class="pin-gate-card">
          <h1 style="margin:0 0 8px;font-size:22px;color:#f0f0f0;">Review Link Not Found</h1>
          <p style="margin:0;color:#9a9a9a;font-size:13px;">${escapeHtml(error)}</p>
        </div>
      </main>
    `;
  }

  if (!unlocked) {
    const subParts = [];
    if (header?.coupleNames) subParts.push(header.coupleNames);
    if (header?.clientName) subParts.push(header.clientName);
    const sub = subParts.length
      ? `${subParts.join(' · ')} — Enter your PIN to watch and leave notes.`
      : 'Enter your PIN to watch and leave notes.';
    return `
      <main class="review-shell review-shell--narrow">
        ${renderPinGateCard({
          title: header?.title || 'Wedding Film Review',
          subtitle: sub,
          error,
          locked
        })}
      </main>
    `;
  }

  const { project, versions = [], comments = [] } = data;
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
  const showApproval = settings?.visibility_toggles?.showGuestApprovalButton !== false;
  const isDrive = activeVersion?.source_provider === 'google_drive';

  return `
    <main class="review-shell review-shell--theater">
      <div class="review-theater-bar">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <h1 style="margin:0;font-size:20px;font-weight:700;color:#f0f0f0;">${escapeHtml(project.title)}</h1>
          ${renderStatusBadge(activeVersion?.status || project.status)}
          ${project.coupleNames ? `<span style="font-size:12.5px;color:#9a9a9a;">${escapeHtml(project.coupleNames)}</span>` : ''}
        </div>
        ${
          activeVersion && showApproval
            ? `
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button type="button" class="review-btn review-btn--sm review-btn--warn" id="pub-req-changes">Request Changes</button>
            <button type="button" class="review-btn review-btn--sm review-btn--approve" id="pub-approve-cut">Approve Cut</button>
          </div>`
            : ''
        }
      </div>

      ${
        versions.length > 1
          ? `
        <div class="review-version-tabs" style="margin-bottom:14px;">
          ${versions
            .map(
              (v) => `
            <button type="button" class="review-version-tab ${v.id === activeVersion?.id ? 'is-active' : ''}" data-pub-version="${escapeHtml(v.id)}">
              <span>${escapeHtml(v.version_label)}</span>
              ${renderStatusBadge(v.status)}
            </button>`
            )
            .join('')}
        </div>`
          : ''
      }

      <div class="review-theater">
        <div class="review-player-col">
          ${renderVideoPlayerHtml(activeVersion)}
          ${
            activeVersion
              ? `
            <div class="review-player-meta">
              <div style="font-size:12.5px;color:#9a9a9a;">
                <strong style="color:#e3e3e3;">${escapeHtml(activeVersion.version_label)}</strong>
                · ${escapeHtml(formatProviderLabel(activeVersion.source_provider))}
                ${activeVersion.notes ? ` · ${escapeHtml(activeVersion.notes)}` : ''}
              </div>
              <div style="font-size:12px;color:#767676;" id="pub-live-tc">
                ${isDrive ? 'Enter mm:ss manually for Google Drive embeds' : 'Playhead: 00:00'}
              </div>
            </div>`
              : ''
          }
        </div>

        <aside class="review-comments-panel">
          <div class="review-comments-head">
            <strong style="font-size:13.5px;color:#f0f0f0;">Notes (${topComments.length})</strong>
          </div>
          <div class="review-comment-list">
            ${
              topComments.length
                ? topComments
                    .map((c) => {
                      const replies = repliesByParent.get(c.id) || [];
                      return `
                        <div class="review-comment-item ${c.resolved ? 'is-resolved' : ''}">
                          <div class="review-comment-top">
                            <div style="display:flex;align-items:center;gap:6px;">
                              ${
                                c.timecode_seconds !== null && c.timecode_seconds !== undefined
                                  ? `<button type="button" class="review-tc-chip" data-pub-seek="${escapeHtml(c.timecode_seconds)}">${escapeHtml(formatTimecode(c.timecode_seconds))}</button>`
                                  : ''
                              }
                              <span class="review-comment-author">${escapeHtml(c.author_name)}</span>
                            </div>
                            ${c.resolved ? `<span class="review-status-pill review-status-pill--approved">Resolved</span>` : ''}
                          </div>
                          <div class="review-comment-body">${escapeHtml(c.body)}</div>
                          <div class="review-comment-actions">
                            <button type="button" class="review-link-btn" data-pub-reply="${escapeHtml(c.id)}">Reply</button>
                          </div>
                          ${
                            replies.length
                              ? `<div class="review-reply-list">
                                  ${replies
                                    .map(
                                      (r) => `<div class="review-reply-item"><strong style="color:#e3e3e3;">${escapeHtml(r.author_name)}</strong>: ${escapeHtml(r.body)}</div>`
                                    )
                                    .join('')}
                                </div>`
                              : ''
                          }
                          ${
                            replyingToId === c.id
                              ? `
                            <form class="pub-reply-form" data-parent-id="${escapeHtml(c.id)}" style="margin-top:8px;display:flex;gap:6px;">
                              <input class="review-search-input" style="min-width:0;padding:6px 9px;font-size:12px;" placeholder="Write a reply..." required />
                              <button type="submit" class="review-btn review-btn--sm review-btn--primary">Send</button>
                            </form>`
                              : ''
                          }
                        </div>`;
                    })
                    .join('')
                : `<div style="font-size:12.5px;color:#767676;padding:18px 0;text-align:center;">No notes yet. Leave the first timestamp note below.</div>`
            }
          </div>

          ${
            activeVersion
              ? `
            <form class="review-composer" id="pub-comment-form">
              <div style="display:flex;gap:8px;">
                <input class="review-search-input" id="pub-author-name" placeholder="Your name" value="${escapeHtml(guestName)}" style="min-width:0;padding:6px 8px;font-size:12px;" required />
                <input class="review-search-input" id="pub-tc-input" placeholder="mm:ss" style="max-width:86px;min-width:0;padding:6px 8px;font-size:12px;font-variant-numeric:tabular-nums;" />
                <button type="button" class="review-btn review-btn--sm" id="pub-capture-tc">Now</button>
              </div>
              <textarea class="review-textarea" id="pub-comment-body" placeholder="Add your note..." required></textarea>
              <button type="submit" class="review-btn review-btn--primary" id="pub-comment-submit">Post Note</button>
            </form>`
              : ''
          }
        </aside>
      </div>
    </main>
  `;
}

export function bindPublicEvents({ slug, state, onStateChange }) {
  destroyPublicPlayer();

  if (!state.unlocked) {
    document.getElementById('review-pin-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = String(document.getElementById('review-pin-input')?.value || '').trim();
      const res = await unlockPublicProject(slug, pin);
      if (!res.ok) {
        onStateChange({
          ...state,
          error: res.error || 'Incorrect PIN.',
          locked: Boolean(res.locked)
        });
        return;
      }
      onStateChange({
        ...state,
        pin,
        unlocked: true,
        error: '',
        locked: false,
        data: { project: res.project, versions: res.versions || [], comments: res.comments || [] },
        settings: res.settings || state.settings
      });
    });
    return;
  }

  const versions = state.data?.versions || [];
  const activeVersion = versions.find((v) => v.id === selectedVersionId) || versions[0] || null;
  if (activeVersion) {
    publicPlayer = createPlayerController({
      version: activeVersion,
      onTimeUpdate: (t) => {
        const el = document.getElementById('pub-live-tc');
        if (el) el.textContent = `Playhead: ${formatTimecode(t)}`;
      }
    });
  }

  document.querySelectorAll('[data-pub-version]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedVersionId = btn.dataset.pubVersion;
      replyingToId = '';
      onStateChange({ ...state });
    });
  });

  document.querySelectorAll('[data-pub-seek]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = Number(btn.dataset.pubSeek);
      if (publicPlayer?.supportsTimeSync) publicPlayer.seekTo(sec);
      else showToast(`Jump to ${formatTimecode(sec)} in the player.`);
    });
  });

  document.getElementById('pub-capture-tc')?.addEventListener('click', () => {
    const input = document.getElementById('pub-tc-input');
    if (!input) return;
    if (publicPlayer?.supportsTimeSync) input.value = formatTimecode(publicPlayer.getCurrentTime());
    else {
      showToast('Enter mm:ss manually for Google Drive embeds.');
      input.focus();
    }
  });

  document.getElementById('pub-comment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeVersion) return;
    guestName = String(document.getElementById('pub-author-name')?.value || '').trim();
    const tcSec = parseTimecodeInput(document.getElementById('pub-tc-input')?.value || '');
    if (Number.isNaN(tcSec)) {
      showToast('Use mm:ss or hh:mm:ss for timecode.', 'error');
      return;
    }
    const body = String(document.getElementById('pub-comment-body')?.value || '').trim();
    if (!guestName || !body) return;

    const btn = document.getElementById('pub-comment-submit');
    if (btn) btn.disabled = true;
    const res = await postPublicComment({
      slug,
      pin: state.pin || '',
      versionId: activeVersion.id,
      authorName: guestName,
      authorRole: 'couple',
      timecodeSeconds: tcSec,
      body
    });
    if (btn) btn.disabled = false;
    if (!res.ok) {
      showToast(res.error || 'Could not post note.', 'error');
      return;
    }
    showToast('Note posted.', 'success');
    onStateChange({
      ...state,
      data: { ...state.data, comments: [...(state.data.comments || []), res.comment] }
    });
  });

  document.querySelectorAll('[data-pub-reply]').forEach((btn) => {
    btn.addEventListener('click', () => {
      replyingToId = btn.dataset.pubReply;
      onStateChange({ ...state });
    });
  });

  document.querySelectorAll('.pub-reply-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activeVersion) return;
      const name = guestName || String(document.getElementById('pub-author-name')?.value || '').trim() || 'Guest';
      const body = String(form.querySelector('input')?.value || '').trim();
      if (!body) return;
      const res = await postPublicComment({
        slug,
        pin: state.pin || '',
        versionId: activeVersion.id,
        parentId: form.dataset.parentId,
        authorName: name,
        authorRole: 'couple',
        body
      });
      if (!res.ok) {
        showToast(res.error || 'Could not post reply.', 'error');
        return;
      }
      replyingToId = '';
      showToast('Reply added.', 'success');
      onStateChange({
        ...state,
        data: { ...state.data, comments: [...(state.data.comments || []), res.comment] }
      });
    });
  });

  const handleApproval = async (status) => {
    if (!activeVersion) return;
    const approverName = String(
      guestName || document.getElementById('pub-author-name')?.value || ''
    ).trim() || window.prompt('Enter your name to confirm:')?.trim() || '';
    if (!approverName) return;
    guestName = approverName;

    const res = await submitPublicApproval({
      slug,
      pin: state.pin || '',
      versionId: activeVersion.id,
      status,
      approverName
    });
    if (!res.ok) {
      showToast(res.error || 'Could not update status.', 'error');
      return;
    }
    showToast(status === 'approved' ? 'Cut approved.' : 'Changes requested.', 'success');
    const nextVersions = (state.data.versions || []).map((v) => (v.id === activeVersion.id ? res.version : v));
    onStateChange({
      ...state,
      data: {
        ...state.data,
        project: { ...state.data.project, status: res.projectStatus || status },
        versions: nextVersions
      }
    });
  };

  document.getElementById('pub-approve-cut')?.addEventListener('click', () => handleApproval('approved'));
  document.getElementById('pub-req-changes')?.addEventListener('click', () => handleApproval('changes_requested'));
}
