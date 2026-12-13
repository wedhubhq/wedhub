const THEME_STORAGE_KEY = 'wedhub_theme';

export function getSavedThemePreference() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    return val === 'dark' || val === 'light' ? val : null;
  } catch {
    return null;
  }
}

export function getSystemThemePreference() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function getActiveTheme() {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') return attr;
  }
  return getSavedThemePreference() || getSystemThemePreference();
}

export function applyTheme(theme, { persist = false } = {}) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', normalized);
    document.documentElement.style.colorScheme = normalized;
  }
  if (persist && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota errors
    }
  }
  return normalized;
}

export function toggleTheme() {
  const next = getActiveTheme() === 'dark' ? 'light' : 'dark';
  return applyTheme(next, { persist: true });
}

let themeListenerAttached = false;

export function initThemeListener(onThemeChange) {
  applyTheme(getSavedThemePreference() || getSystemThemePreference());
  if (themeListenerAttached || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return;
  }
  themeListenerAttached = true;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const handler = (e) => {
    if (getSavedThemePreference()) return;
    const next = applyTheme(e.matches ? 'dark' : 'light', { persist: false });
    if (typeof onThemeChange === 'function') onThemeChange(next);
  };
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', handler);
  } else if (typeof mq.addListener === 'function') {
    mq.addListener(handler);
  }
}
