# Deploying to Cloudflare Pages

This project builds to a 100% static bundle in `dist/` with serverless WebRTC P2P multiplayer via Trystero (`?room=...` invite URLs resolve dynamically from `window.location.origin + window.location.pathname` on any HTTPS domain).

## Option 1: Direct Upload (Fastest)

1. Build the production bundle locally:
   ```bash
   npm install
   npm run build
   ```
2. Open the [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Upload assets**.
3. Name your project (e.g. `kart-racer-arcade`) and drag-and-drop the generated **`dist/`** folder.
4. Click **Deploy site** and share the resulting `https://<project>.pages.dev/?room=...` invite URLs with up to 3 friends.

## Option 2: GitHub Auto-Deploy

1. Push this repository to GitHub.
2. In **Cloudflare Dashboard** → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**, select the repository.
3. Configure the build settings:
   - **Framework preset:** `None` (or `Vite`)
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - **Environment variable:** `NODE_VERSION` = `22`
4. Click **Save and Deploy**. Every push to `main` automatically rebuilds and publishes to your `.pages.dev` HTTPS URL.
