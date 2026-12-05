const { writeFileSync } = require('fs');

const url =
  process.env.SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  '';

const key =
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  '';

writeFileSync(
  'src/env.js',
  `window.__WEDHUB_ENV__=${JSON.stringify({
    SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: key
  })};\n`
);
