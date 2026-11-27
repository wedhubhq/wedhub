# WedHub Buildv01 — Phase 1 Music Selection Platform

Interactive frontend web app built from the **WedHub Buildv01** specification and visual ideation mockup. Uses modular ES6 modules and `localStorage` persistence with a clean store layer ready to connect to backend REST/GraphQL endpoints.

## Running Locally

```bash
cd /Users/paritosh/.gemini/antigravity/scratch/wedhub
python3 -m http.server 4173
```

Open `http://127.0.0.1:4173` in your browser.

## Key Implemented Flows

- **Landing Page & Blurred Sign-In Modal**: Matches the periwinkle-ice gradient, custom `W wedhub` logo, pill tagline, `GET STARTED →` CTA, and slow blur pop-in authentication modal (Google Sign-In, Email + OTP with demo code `4829`, and 1-click role/plan presets).
- **Home Page**: Pre-built Playlists (locked on Free, open on Pro/Studio), Explore Event Wise (`ENGAGEMENT`, `PRE-WEDDING`, `HALDI`, `SANGEET` + `see all` modal), and Recently Added & Trending Songs.
- **Explore Tracks**: Full curated catalogue with Event, Feel/Mood, Language, Platform, and Liked filters (Individual Free enforces the 1-filter limit). Pill-bordered track rows include Play preview, `USE THIS TRACK`, Add to Playlist (`+`), Like, and external link.
- **Use This Track + Repeat Avoidance**: Selecting a Client & Couple checks usage history, raises a Repeat Avoidance warning if used recently for that client, logs the usage, and unlocks the one-click YouTube/Spotify/SoundCloud link.
- **Playlists**: Personal, Shared (Studio plan), and Pre-built tabs with Free plan quota enforcement (max 3 personal playlists).
- **Studio & Team**: Studio editor roster, Client/Couple management (Free plan enforces max 2 clients & 2 couples/client), and full Usage History table.
- **Couple Portal (4-Digit PIN)**: Generate PIN-protected links (demo PINs: `4829` for Ananya & Kabir, `1904` for Sana & Arjun), optionally attach a Pre-built list, and open the live synced Couple View where couples can wishlist catalogue tracks and submit custom song links.
- **WedHub Curator Console**: Switch role to `WedHub Admin` or `WedHub Team` to manually import new tracks and publish Pre-built Playlists.
