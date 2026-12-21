/**
 * Pure Curator Console helper to pick the next playable draft track/SFX
 * after publishing/removing the currently previewed item from a batch list.
 */

export function pickNextBatchPreviewItem(items = [], removedIndex = -1, buildPreview = () => null) {
  if (!Array.isArray(items) || removedIndex < 0 || removedIndex >= items.length) {
    return null;
  }

  // Prefer the first playable item after removedIndex (the one that moves into removedIndex).
  for (let origIdx = removedIndex + 1; origIdx < items.length; origIdx += 1) {
    const item = items[origIdx];
    const nextIdx = origIdx - 1;
    const preview = buildPreview(item, nextIdx);
    if (preview) {
      return { item, nextIdx, preview };
    }
  }

  // Otherwise fall back backwards to the closest previous playable item.
  for (let origIdx = removedIndex - 1; origIdx >= 0; origIdx -= 1) {
    const item = items[origIdx];
    const nextIdx = origIdx;
    const preview = buildPreview(item, nextIdx);
    if (preview) {
      return { item, nextIdx, preview };
    }
  }

  return null;
}

export function pickNextAfterBulkRemoval(
  remainingEntries = [],
  publishedActiveOrigIdx = -1,
  buildPreview = () => null
) {
  if (!Array.isArray(remainingEntries) || remainingEntries.length === 0 || publishedActiveOrigIdx < 0) {
    return null;
  }

  // First look for remaining items that originally appeared after the active item (ascending).
  for (let nextIdx = 0; nextIdx < remainingEntries.length; nextIdx += 1) {
    const entry = remainingEntries[nextIdx];
    if (!entry || entry.origIdx <= publishedActiveOrigIdx) continue;
    const preview = buildPreview(entry.item, nextIdx);
    if (preview) {
      return { item: entry.item, nextIdx, preview };
    }
  }

  // Otherwise fall back to the closest remaining item before the active item (descending).
  for (let nextIdx = remainingEntries.length - 1; nextIdx >= 0; nextIdx -= 1) {
    const entry = remainingEntries[nextIdx];
    if (!entry || entry.origIdx >= publishedActiveOrigIdx) continue;
    const preview = buildPreview(entry.item, nextIdx);
    if (preview) {
      return { item: entry.item, nextIdx, preview };
    }
  }

  return null;
}
