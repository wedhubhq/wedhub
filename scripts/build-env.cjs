const { writeFileSync } = require('fs');

function cleanUrl(raw = '') {
  const trimmed = String(raw || '').trim().replace(/^['"]|['"]$/g, '');
  if (!trimmed) return '';
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

function cleanKey(raw = '') {
  return String(raw || '').trim().replace(/^['"]|['"]$/g, '');
}

const url = cleanUrl(
  process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    ''
);

const key = cleanKey(
  process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ''
);

const siteUrl =
  cleanUrl(
    process.env.SITE_URL ||
      process.env.VITE_SITE_URL ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      ''
  ) || 'https://music.wedhubhq.com';

writeFileSync(
  'src/env.js',
  `window.__WEDHUB_ENV__=${JSON.stringify({
    SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: key,
    SITE_URL: siteUrl
  })};\n`
);
