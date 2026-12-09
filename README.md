# $teav Ai frontend

This repository is the Vite + React frontend for Vercel. Video and audio
processing run in the browser. Gemini is called directly from the browser, and
the Render TTS service receives Khmer text and voice settings.

## Deploy to Vercel

1. Import `chanvanna3/Steavai--frontend` in Vercel.
2. Leave **Root Directory** at the repository root.
3. Use the Vite defaults, or set **Build Command** to `npm run build` and
   **Output Directory** to `dist`.
4. Add `VITE_TTS_URLS` as an environment variable with the public Render service
   URL, for example `https://steavai-backend.onrender.com`. Use the service root;
   do not append `/tts` or `/health`. For multiple services, separate URLs with
   commas.
5. Deploy. Redeploy after changing environment variables.

The Gemini API key is entered in the app and stored in that browser's local
storage. Do not put it in Vercel environment variables. If a previously saved
TTS URL overrides the deployed default, update or remove it in the app's TTS
settings. If a generated Khmer voice line cannot fit its available time, the
app uses Gemini to shorten that translation and regenerate the line.

## Run locally

From this folder:

```powershell
npm.cmd install
npm.cmd run dev
```

Open <http://localhost:5173>. During development the app defaults to the local
TTS service at `http://localhost:8001`; see [backend](../backend/README.md).

## Validate

From this folder:

```powershell
npm.cmd run check
npm.cmd run build
```
