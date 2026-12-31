import { detectVersionTmcd, syncReviewMarkers } from './api.js';
import { closeReviewModal, mountReviewModal, showToast } from './components.js';
import {
  SUPPORTED_FPS,
  exportMarkersToCsv,
  exportMarkersToEdl,
  exportMarkersToFcpxml,
  prepareExportComments,
  validateSmpteTimecode
} from './markers.js';
import { escapeHtml, formatDeliverableTitle, slugify } from './utils.js';

function triggerDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderPreviewBuckets(previewRes) {
  const { summary, preview } = previewRes;
  const { toResolve = [], toReply = [], toCreate = [], skipped = [], warnings = [] } = preview || {};

  const renderList = (title, items, badgeClass, rowFn) => `
    <div class="review-marker-bucket">
      <div class="review-marker-bucket-head">
        <span class="review-marker-bucket-title">${escapeHtml(title)}</span>
        <span class="${badgeClass}">${items.length}</span>
      </div>
      ${
        items.length
          ? `<div class="review-marker-rows">${items.map(rowFn).join('')}</div>`
          : `<div class="review-marker-empty">None</div>`
      }
    </div>
  `;

  return `
    <div class="review-marker-summary">
      Parsed <strong>${summary.parsedCount}</strong> markers:
      <strong>${summary.toResolveCount}</strong> to resolve ·
      <strong>${summary.toReplyCount}</strong> replies ·
      <strong>${summary.toCreateCount}</strong> new ·
      <strong>${summary.skippedCount}</strong> skipped
    </div>
    ${
      warnings.length
        ? `<div class="review-marker-warnings">${warnings.map((w) => `<div>${escapeHtml(w)}</div>`).join('')}</div>`
        : ''
    }
    <div class="review-marker-buckets">
      ${renderList(
        'Auto-Resolve (Done)',
        toResolve,
        'review-status-pill review-status-pill--approved',
        (r) => `<div class="review-marker-row"><span class="review-tc-chip">${escapeHtml(r.timecode || '—')}</span> <span>${escapeHtml(r.editorNote)}</span></div>`
      )}
      ${renderList(
        'Replies (Unresolved)',
        toReply,
        'review-status-pill review-status-pill--changes_requested',
        (r) => `<div class="review-marker-row"><span class="review-tc-chip">${escapeHtml(r.timecode || '—')}</span> <span>${escapeHtml(r.editorNote)}</span></div>`
      )}
      ${renderList(
        'New Editor Comments (Locked)',
        toCreate,
        'review-vis-pill--team',
        (c) => `<div class="review-marker-row"><span class="review-tc-chip">${escapeHtml(c.timecode)}</span> <span>${escapeHtml(c.body)}</span></div>`
      )}
      ${renderList(
        'Skipped',
        skipped,
        'review-code-pill',
        (s) => `<div class="review-marker-row"><span class="review-tc-chip">${escapeHtml(s.marker?.timecode || '—')}</span> <span style="color:#8c8c92;">${escapeHtml(s.reason)}</span></div>`
      )}
    </div>
  `;
}

export function openMarkerSyncModal({ project, version, comments = [], onApplied = null }) {
  if (!version) {
    showToast('Add a video version before syncing markers.', 'error');
    return;
  }

  let activeTab = 'export'; // export | import
  let exportFormat = 'edl';
  let exportLanguage = 'english'; // english (default for EDL) | original
  let languageManuallySet = false;
  let fps = version.source_fps ? Number(version.source_fps) : version.default_fps ? Number(version.default_fps) : 24;
  let detectedStartTc = version.source_start_tc || '';
  let tmcdStatus = detectedStartTc ? 'auto-detected' : 'default';
  let startPreset = detectedStartTc
    ? detectedStartTc === '01:00:00:00' || detectedStartTc === '00:00:00:00'
      ? detectedStartTc
      : 'custom'
    : '00:00:00:00';
  let customStartTc = detectedStartTc || '00:00:00:00';
  let manualStartOverride = false;
  let includeGeneral = false;
  let advancedOpen = false;
  let modalOpen = true;

  let importFormat = 'edl';
  let importContent = '';
  let importFileName = '';
  let newVisibility = 'team_only';
  let previewResult = null;
  let busy = false;
  let errorMsg = '';

  const generalInfo = prepareExportComments(comments, { includeGeneral: false });

  const resolveStartTc = () => (startPreset === 'custom' ? customStartTc.trim() : startPreset);

  const renderStartSelector = (prefix) => `
    <details class="review-advanced-details" id="${prefix}-advanced" ${advancedOpen ? 'open' : ''}>
      <summary class="review-advanced-summary">Advanced (FPS / Start TC) <span class="review-advanced-meta">${escapeHtml(fps)} fps · ${escapeHtml(resolveStartTc())}</span></summary>
      <div class="grid-2" style="gap:10px;margin-top:10px;">
        <div class="field-group" style="margin-bottom:0;">
          <label class="field-label" style="color:#b5b5b5;">FPS</label>
          <select class="field-select" id="${prefix}-fps">
            ${SUPPORTED_FPS.map((r) => `<option value="${r}" ${Math.abs(fps - r) < 0.01 ? 'selected' : ''}>${r} fps</option>`).join('')}
          </select>
        </div>
        <div class="field-group" style="margin-bottom:0;">
          <label class="field-label" style="color:#b5b5b5;">Timeline Start Time</label>
          <select class="field-select" id="${prefix}-start-preset">
            <option value="01:00:00:00" ${startPreset === '01:00:00:00' ? 'selected' : ''}>01:00:00:00 (Resolve default)</option>
            <option value="00:00:00:00" ${startPreset === '00:00:00:00' ? 'selected' : ''}>00:00:00:00</option>
            <option value="custom" ${startPreset === 'custom' ? 'selected' : ''}>Custom HH:MM:SS:FF</option>
          </select>
        </div>
      </div>
      ${
        startPreset === 'custom'
          ? `<div class="field-group" style="margin-top:10px;margin-bottom:0;">
              <label class="field-label" style="color:#b5b5b5;">Custom Start Timecode</label>
              <input class="field-input" id="${prefix}-start-custom" value="${escapeHtml(customStartTc)}" placeholder="01:00:00:00" />
            </div>`
          : ''
      }
    </details>
  `;

  const render = () => {
    mountReviewModal(
      `
      <h2 style="margin:0 0 4px;font-size:19px;font-weight:700;color:var(--ink,#f0f0f0);">Export Notes</h2>
      <p style="margin:0 0 14px;font-size:12.5px;color:#9a9a9a;">
        ${escapeHtml(formatDeliverableTitle(project.title))} · ${escapeHtml(version.version_label)}
      </p>

      <div class="review-mode-tabs" role="tablist">
        <button type="button" class="review-mode-tab ${activeTab === 'export' ? 'is-active' : ''}" id="mk-tab-export" role="tab" aria-selected="${activeTab === 'export'}">Export</button>
        <button type="button" class="review-mode-tab ${activeTab === 'import' ? 'is-active' : ''}" id="mk-tab-import" role="tab" aria-selected="${activeTab === 'import'}">Import</button>
      </div>

      ${errorMsg ? `<div style="padding:9px 11px;border-radius:8px;background:rgba(239,68,68,0.16);border:1px solid rgba(248,113,113,0.35);color:#fecaca;font-size:12.5px;margin-bottom:12px;">${escapeHtml(errorMsg)}</div>` : ''}

      ${
        activeTab === 'export'
          ? `
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Export Format</label>
          <select class="field-select" id="mk-exp-format">
            <option value="edl" ${exportFormat === 'edl' ? 'selected' : ''}>.EDL (CMX 3600 — DaVinci Resolve &amp; Premiere Pro)</option>
            <option value="fcpxml" ${exportFormat === 'fcpxml' ? 'selected' : ''}>.FCPXML (v1.10 — Final Cut Pro)</option>
            <option value="csv" ${exportFormat === 'csv' ? 'selected' : ''}>.CSV (Spreadsheet &amp; Generic)</option>
          </select>
        </div>
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Marker Language</label>
          <div class="review-tc-toggle" role="group" aria-label="Export marker language">
            <button type="button" class="review-tc-toggle-btn ${exportLanguage === 'english' ? 'is-active' : ''}" data-mk-lang="english">English</button>
            <button type="button" class="review-tc-toggle-btn ${exportLanguage === 'original' ? 'is-active' : ''}" data-mk-lang="original">Original</button>
          </div>
        </div>
        <div class="review-tmcd-meta" id="mk-tmcd-meta">
          Timeline start: <strong>${escapeHtml(resolveStartTc())}</strong> (${escapeHtml(tmcdStatus)})
        </div>
        ${renderStartSelector('mk-exp')}
        <div class="field-group" style="padding:10px 12px;border-radius:8px;background:var(--surface,#141414);border:1px solid var(--line,#262628);">
          <div style="font-size:12px;color:var(--ink,#c9c9ce);margin-bottom:6px;">
            Ready to export <strong>${includeGeneral ? generalInfo.items.length + generalInfo.skippedGeneralCount : generalInfo.items.length}</strong> timestamped markers.
            ${generalInfo.skippedGeneralCount > 0 ? `<span style="color:#9a9a9a;">(${generalInfo.skippedGeneralCount} General comment${generalInfo.skippedGeneralCount === 1 ? '' : 's'} with no timecode ${includeGeneral ? 'included at start' : 'skipped by default'}.)</span>` : ''}
          </div>
          ${
            generalInfo.skippedGeneralCount > 0
              ? `<label class="review-composer-toggle">
                  <input type="checkbox" id="mk-exp-include-general" ${includeGeneral ? 'checked' : ''} />
                  <span>Include General Comments at timeline start as [GENERAL]</span>
                </label>`
              : ''
          }
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
          <button type="button" class="review-btn" id="mk-cancel">Close</button>
          <button type="button" class="review-btn review-btn--primary" id="mk-download-btn">Download .${escapeHtml(exportFormat)}</button>
        </div>`
          : `
        <div class="field-group">
          <label class="field-label" style="color:#b5b5b5;">Edited Marker File (.edl or .csv)</label>
          <input class="field-input" type="file" id="mk-imp-file" accept=".edl,.csv,text/plain,text/csv" />
          ${importFileName ? `<div style="font-size:11.5px;color:#34d399;margin-top:6px;">Loaded: ${escapeHtml(importFileName)} (${importContent.length.toLocaleString()} bytes)</div>` : ''}
        </div>
        ${renderStartSelector('mk-imp')}
        <div class="grid-2" style="gap:10px;">
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">Format</label>
            <select class="field-select" id="mk-imp-format">
              <option value="edl" ${importFormat === 'edl' ? 'selected' : ''}>.EDL (CMX 3600)</option>
              <option value="csv" ${importFormat === 'csv' ? 'selected' : ''}>.CSV</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" style="color:#b5b5b5;">New Unmatched Marker Visibility</label>
            <select class="field-select" id="mk-imp-vis">
              <option value="team_only" ${newVisibility === 'team_only' ? 'selected' : ''}>Team Only (Internal)</option>
              <option value="public" ${newVisibility === 'public' ? 'selected' : ''}>Public</option>
            </select>
          </div>
        </div>
        ${previewResult ? renderPreviewBuckets(previewResult) : ''}
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;flex-wrap:wrap;">
          <button type="button" class="review-btn" id="mk-cancel">Close</button>
          <button type="button" class="review-btn" id="mk-preview-btn" ${busy || !importContent ? 'disabled' : ''}>
            ${busy ? 'Checking...' : 'Preview Changes'}
          </button>
          ${
            previewResult
              ? `<button type="button" class="review-btn review-btn--primary" id="mk-apply-btn" ${busy || (previewResult.summary.toResolveCount + previewResult.summary.toReplyCount + previewResult.summary.toCreateCount === 0) ? 'disabled' : ''}>
                  ${busy ? 'Applying...' : 'Apply Changes'}
                </button>`
              : ''
          }
        </div>`
      }
      `,
      { wide: true }
    );

    document.getElementById('mk-tab-export')?.addEventListener('click', () => {
      activeTab = 'export';
      errorMsg = '';
      render();
    });
    document.getElementById('mk-tab-import')?.addEventListener('click', () => {
      activeTab = 'import';
      errorMsg = '';
      render();
    });
    document.getElementById('mk-cancel')?.addEventListener('click', () => {
      modalOpen = false;
      closeReviewModal();
    });

    const bindCommonTc = (prefix) => {
      document.getElementById(`${prefix}-advanced`)?.addEventListener('toggle', (e) => {
        advancedOpen = Boolean(e.currentTarget.open);
      });
      document.getElementById(`${prefix}-fps`)?.addEventListener('change', (e) => {
        fps = Number(e.target.value) || 24;
        previewResult = null;
        render();
      });
      document.getElementById(`${prefix}-start-preset`)?.addEventListener('change', (e) => {
        manualStartOverride = true;
        startPreset = e.target.value;
        tmcdStatus = 'manual';
        if (startPreset === '00:00:00:00' || startPreset === '01:00:00:00') {
          customStartTc = startPreset;
        }
        previewResult = null;
        render();
      });
      document.getElementById(`${prefix}-start-custom`)?.addEventListener('input', (e) => {
        manualStartOverride = true;
        tmcdStatus = 'manual';
        customStartTc = e.target.value;
        previewResult = null;
      });
    };

    if (activeTab === 'export') {
      bindCommonTc('mk-exp');
      document.querySelectorAll('[data-mk-lang]').forEach((btn) => {
        btn.addEventListener('click', () => {
          languageManuallySet = true;
          exportLanguage = btn.dataset.mkLang === 'original' ? 'original' : 'english';
          render();
        });
      });
      document.getElementById('mk-exp-format')?.addEventListener('change', (e) => {
        exportFormat = e.target.value;
        if (!languageManuallySet) {
          exportLanguage = exportFormat === 'edl' ? 'english' : 'original';
        }
        render();
      });
      document.getElementById('mk-exp-include-general')?.addEventListener('change', (e) => {
        includeGeneral = Boolean(e.target.checked);
        render();
      });
      document.getElementById('mk-download-btn')?.addEventListener('click', () => {
        const timelineStartTc = resolveStartTc();
        const check = validateSmpteTimecode(timelineStartTc, fps);
        if (!check.ok) {
          errorMsg = check.error;
          render();
          return;
        }
        errorMsg = '';
        const baseTitle = `${project.title} ${version.version_label}`;
        let result;
        if (exportFormat === 'edl') {
          result = exportMarkersToEdl({
            title: baseTitle,
            comments,
            fps,
            timelineStartTc: check.normalized,
            includeGeneral,
            language: exportLanguage
          });
        } else if (exportFormat === 'fcpxml') {
          result = exportMarkersToFcpxml({
            title: baseTitle,
            comments,
            fps,
            timelineStartTc: check.normalized,
            durationSeconds: version.duration_seconds || 600,
            includeGeneral,
            language: exportLanguage
          });
        } else {
          result = exportMarkersToCsv({
            comments,
            fps,
            timelineStartTc: check.normalized,
            includeGeneral,
            language: exportLanguage
          });
        }
        const filename = `${slugify(baseTitle) || 'review-markers'}.${result.extension}`;
        triggerDownload(result.content, filename, result.mimeType);
        showToast(
          `Exported ${result.exportedCount} marker${result.exportedCount === 1 ? '' : 's'}${result.skippedGeneralCount ? ` (${result.skippedGeneralCount} General skipped)` : ''}.`,
          'success'
        );
      });
    } else {
      bindCommonTc('mk-imp');
      document.getElementById('mk-imp-file')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        importFileName = file.name;
        if (file.name.toLowerCase().endsWith('.csv')) importFormat = 'csv';
        else if (file.name.toLowerCase().endsWith('.edl')) importFormat = 'edl';
        importContent = await file.text();
        previewResult = null;
        errorMsg = '';
        render();
      });
      document.getElementById('mk-imp-format')?.addEventListener('change', (e) => {
        importFormat = e.target.value === 'csv' ? 'csv' : 'edl';
        previewResult = null;
      });
      document.getElementById('mk-imp-vis')?.addEventListener('change', (e) => {
        newVisibility = e.target.value === 'public' ? 'public' : 'team_only';
        previewResult = null;
      });

      const runSync = async (dryRun) => {
        const timelineStartTc = resolveStartTc();
        const check = validateSmpteTimecode(timelineStartTc, fps);
        if (!check.ok) {
          errorMsg = check.error;
          render();
          return;
        }
        busy = true;
        errorMsg = '';
        render();
        const res = await syncReviewMarkers({
          versionId: version.id,
          format: importFormat,
          content: importContent,
          fps,
          timelineStartTc: check.normalized,
          newCommentVisibility: newVisibility,
          dryRun
        });
        busy = false;
        if (!res.ok) {
          errorMsg = res.error || 'Could not sync markers.';
          render();
          return;
        }
        if (dryRun) {
          previewResult = res;
          render();
          return;
        }
        closeReviewModal();
        showToast(
          `Synced: ${res.resolvedCount} resolved, ${res.repliedCount} replied, ${res.createdCount} new.`,
          'success'
        );
        if (typeof onApplied === 'function') onApplied();
      };

      document.getElementById('mk-preview-btn')?.addEventListener('click', () => runSync(true));
      document.getElementById('mk-apply-btn')?.addEventListener('click', () => runSync(false));
    }
  };

  render();

  // Silently probe embedded MP4/MOV tmcd metadata if not yet cached on this cut
  if (!detectedStartTc && version.id && version.source_type === 'stream_link') {
    detectVersionTmcd(version.id).then((res) => {
      if (!modalOpen || manualStartOverride || !res?.ok) return;
      if (res.detected && res.sourceStartTc) {
        detectedStartTc = res.sourceStartTc;
        tmcdStatus = 'auto-detected';
        version.source_start_tc = res.sourceStartTc;
        if (res.sourceFps) {
          version.source_fps = res.sourceFps;
          fps = Number(res.sourceFps);
        }
        startPreset =
          detectedStartTc === '01:00:00:00' || detectedStartTc === '00:00:00:00'
            ? detectedStartTc
            : 'custom';
        customStartTc = detectedStartTc;
        if (document.getElementById('mk-tmcd-meta')) render();
      }
    }).catch(() => {});
  }
}
