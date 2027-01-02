# WedHub Review - Google Drive Proxy Worker

Minimal Cloudflare Worker that provides:
- `GET /stream` - Signed HTTP Range streaming proxy to Google Drive API v3 (`alt=media`), avoiding the 100 MB virus-scan warning page.
- `POST /import` - Authenticated direct stream pipe from Google Drive API v3 straight into your existing Review Cloudflare R2 bucket.

## 1. Match your R2 bucket name
Edit `workers/drive-proxy/wrangler.toml` so `bucket_name` matches your existing Review R2 bucket name in Cloudflare.

## 2. Configure Secrets & Deploy
```bash
cd workers/drive-proxy
npx wrangler secret put GOOGLE_DRIVE_API_KEY
npx wrangler secret put WORKER_SHARED_SECRET
npx wrangler deploy
```

Generate a strong random secret for `WORKER_SHARED_SECRET`:
```bash
openssl rand -hex 32
```

## 3. Add Matching Vercel Environment Variables
Add these two variables to your Vercel project (Production & Preview):
- `DRIVE_PROXY_URL` = the deployed Worker origin (e.g., `https://wedhub-drive-proxy.<account>.workers.dev`)
- `DRIVE_PROXY_SECRET` = the exact same value you saved for `WORKER_SHARED_SECRET`
