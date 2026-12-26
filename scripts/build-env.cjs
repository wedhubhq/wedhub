const { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } = require('fs');
const path = require('path');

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

// Emit ONLY public web assets into public/ so repo files (supabase/, docs/, scripts/, etc.)
// are never served statically by Vercel.
const PUBLIC_DIR = 'public';
const PUBLIC_FILES = [
  'index.html',
  'review.html',
  'favicon.ico',
  'favicon.png',
  'favicon-180.png',
  'robots.txt',
  'sitemap.xml'
];
const PUBLIC_DIRS = ['assets', 'styles', 'src'];

rmSync(PUBLIC_DIR, { recursive: true, force: true });
mkdirSync(PUBLIC_DIR, { recursive: true });

for (const file of PUBLIC_FILES) {
  if (existsSync(file)) {
    cpSync(file, path.join(PUBLIC_DIR, file));
  }
}
for (const dir of PUBLIC_DIRS) {
  if (existsSync(dir)) {
    cpSync(dir, path.join(PUBLIC_DIR, dir), { recursive: true });
  }
}
