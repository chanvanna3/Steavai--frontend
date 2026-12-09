# $teav Ai frontend

This repository is the Vite + React frontend for Vercel. Video and audio
processing run in the browser. Gemini is called directly from the browser, and
the Render TTS service receives Khmer text and voice settings.

## Deploy to Vercel

1. Import `chanvanna3/Steavai--frontend` in Vercel.
2. Leave **Root Directory** at the repository root.
3. Use the Vite defaults, or set **Build Command** to `npm run build` and
   **Output Directory** to `dist`.
4. The locked Free1 service at `https://steavai-backend.onrender.com` is
   included by default. `VITE_TTS_URLS` is optional and can contain additional
   public Render service roots separated by commas.
5. Deploy. Redeploy after changing environment variables.

## Protect the site with a shared PIN

The Vercel Routing Middleware protects every page and static asset before Vercel
serves it. The PIN is read only from server-side environment variables and is
never included in the frontend bundle. If either variable is missing or
invalid, the site fails closed and returns `503`.

In the Vercel project, open **Settings → Environment Variables** and add:

- `SITE_PIN`: the six-digit PIN.
- `SITE_PIN_SESSION_SECRET`: a randomly generated secret with at least 32
  characters. Generate one locally with
  `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`.

Do not prefix these variables with `VITE_`. Select the Production environment
(and Preview too, if previews should also be protected), save, and redeploy.
The successful login is stored in a signed, HTTP-only cookie for 12 hours.
Five incorrect attempts from an address are temporarily rate-limited per
middleware instance; Vercel Firewall rate limits can provide shared enforcement.

The regular Vite dev server does not run Vercel Routing Middleware. Use
`vercel dev` to test the protected request flow locally.

The Gemini API key is entered in the app and stored in that browser's local
storage. Do not put it in Vercel environment variables. Remove previously saved
TTS URLs in the app's settings if they are no longer needed. If a generated
Khmer voice line cannot fit its available time, the app uses Gemini to shorten
that translation and regenerate the line. Translation receives each subtitle
line's available duration. Remaining overlong clips borrow adjacent silence
when possible, then use chained FFmpeg `atempo` filters to fit without
overlapping the next line. Overlapping subtitle timestamps are auto-adjusted
with a short buffer and logged as warnings.

The Steav ai Server panel keeps Free1 locked, lets you check its `/health`
endpoint, and supports adding/removing custom server URLs. The built-in service
receives Khmer text and voice settings only, not video or Gemini API keys.

Video output settings can burn translated Khmer subtitles into the exported
MP4 and blur an area selected by dragging on the video preview. Both effects
are off by default; transcription still runs for dubbing. Newly generated voice
lines move the preview to their timestamp without starting playback.

Piseth and Sreymom are generated through the Steav Render TTS server. Gemini
is used for transcription, translation, and shortening long Khmer lines; it is
not used for voice generation. If a Gemini request fails due to a network,
model availability, quota, or server error, the app tries its configured
fallback models; authentication errors try the next configured API key.

## Run locally

From this folder:

```powershell
npm.cmd install
npm.cmd run dev
```

Open <http://localhost:5173>. To use a local TTS service, add
`http://localhost:8001` as a custom URL in the Steav ai Server panel; see
[backend](../backend/README.md).

## Validate

From this folder:

```powershell
npm.cmd run check
npm.cmd run build
```
