# Strava weather lines (Cloudflare Worker)

Adds a short weather note, and in the islands the islandsoutside.com outdoor score, to new Strava activities of
athletes who connect at https://strava.islandsoutside.com. Code: `worker.js` (one file, no build step).

## Setup (Cloudflare dashboard)

1. **KV:** Storage & Databases → KV → Create namespace `strava-weather`.
2. **Worker:** Workers & Pages → Create → Worker → name `strava-weather` → Deploy → **Edit code**, replace everything
   with `worker.js`, Deploy.
3. **Settings → Bindings:** add KV namespace, variable name `STRAVA`, namespace `strava-weather`.
4. **Settings → Variables and Secrets:**
   - `STRAVA_CLIENT_ID` (Text): the Client ID from strava.com/settings/api
   - `STRAVA_CLIENT_SECRET` (Secret): the Client Secret
   - `WEBHOOK_VERIFY` (Secret): any long random text
   - `ADMIN_KEY` (Secret): another long random text (you type it on /admin)
5. **Settings → Domains & Routes:** Add → Custom domain → `strava.islandsoutside.com`.
6. Open https://strava.islandsoutside.com/admin, enter the admin key, click **Set up webhook**.
7. Open https://strava.islandsoutside.com and click **Connect with Strava** (tick the write permission).

Your Strava app's Authorization Callback Domain must be `islandsoutside.com`.
