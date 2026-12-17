# WedHub Verification & Engineering Rules

## Mandatory Verification Protocol

1. **Skipped tests do not count as passed**
   - Label every check explicitly as `PASS`, `FAIL`, or `SKIPPED (reason)`.
   - Never declare a feature "done", "working", or "verified" if its core path depended on a skipped API key, fixture, or untested live button.

2. **Test the exact user flow, not just syntax**
   - `node --check` and `401` guard tests are baseline only.
   - For UI buttons, API routes, Discovery, or enrichment changes, run at least one end-to-end execution of the actual endpoint/handler (happy path + empty/`0`/timeout/non-2xx path), confirm zero silent resets (every action shows a success state, empty-state breakdown, or visible error), and check for `401`/`404`/`500`/`504` or console errors whenever editing `src/`.

3. **Respect live environment boundaries**
   - If required keys (Spotify, Gemini, Supabase) or a logged-in session are missing locally, clearly list what could not be tested instead of substituting fixtures and claiming full success.
   - Cap paid AI calls during testing and never modify security/auth files unless explicitly asked.

4. **Deploy != Verified**
   - End every task with two short sections:
     - **Verified end-to-end**
     - **Needs live post-deploy check** (exact 1–3 clicks/requests left to test on `music.wedhubhq.com`, plus expected output)
