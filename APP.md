# Adi Lyrics web app

The app turns the existing API into a music discovery and lyrics-reading experience.

## Run locally

Requires Node.js 20 or newer.

### Self-hosted (frontend + API)

```sh
npm install
cp .env.example .env   # optional; on Windows: Copy-Item .env.example .env
npm run build
npm start
```

`npm start` runs `server.mjs`, which serves the built frontend from `dist` and routes the API with the same rewrite table as `vercel.json` (see the `API_ROUTES` list in `server.mjs`). It reads `.env` automatically; shell variables take precedence. Open http://localhost:3000.

- Lyrics search needs no API keys.
- `.env.example` configures a local SQLite file (`TURSO_DATABASE_URL=file:./data/adi-lyrics.db`) for the lyrics cache and community features. Without a database URL and token, lookups still work but caching and community storage are disabled.
- `PORT` and `HOST` set the listener (defaults `3000` and `0.0.0.0`). For a public deployment, put an HTTPS reverse proxy in front and have it set `X-Forwarded-Proto` and `X-Forwarded-Host`.
- If `dist` has not been built, non-API routes return a 503 explaining how to build, while `/api/*` still works.

### Frontend dev server

```sh
npm install
npm run dev
```

Vite proxies `/api` requests to `https://lyrics.adi.rest`. To use another deployment (or the local server from `npm start`), set `LYRICS_API_ORIGIN` before running Vite:

```sh
LYRICS_API_ORIGIN=http://localhost:3000 npm run dev
```

```powershell
$env:LYRICS_API_ORIGIN="http://localhost:3000"; npm run dev
```

## Build

```sh
npm run build
npm run preview
```

Vite writes the static app to `dist`. `npm start` serves that build with the API; `npm run preview` serves only the static files. The Vercel rewrites keep the existing API routes first and send remaining paths to the SPA entry point.

## Live data sources

- `GET /api/music/search?q=...` searches Apple's iTunes music catalog.
- `GET /api/music/top?type=songs&country=US&limit=12` loads the current Apple chart.
- `GET /api/lyrics?track=...&artist=...&album=...&duration=...&prefer=word` retrieves lyrics through the existing multi-provider resolver.

No sample songs, placeholder artwork or generated lyrics are bundled. A failed API request produces an explicit error state.

## Lyrics rendering

TTML responses are passed directly to [am-lyrics](https://github.com/binimum/am-lyrics) for word-synced rendering. LRC responses are converted to line-synced TTML, and plain-text responses are wrapped as untimed TTML so all lyric formats use the same renderer. Community contributions accept pasted plain text, LRC, TTML, and version 1.0 YAML with line and optional word timestamps; the format is detected automatically. Discord sign-in is optional. Signed-in users can add a verified credit name; anonymous submissions are accepted without a contributor name. Community submissions are compared with up to three available independent lyrics providers. The confidence score ranges from 0 to 1 and is based on normalized lyric-token overlap, averaged across the available sources; a single available source is capped at 0.5. Only a score of exactly 1.00 from at least two independent sources is automatically approved. Every other submission is stored as pending review and is not served by the public Adi Lyrics provider.

The reviewer-only moderation API is available at `/api/community-lyrics/review`: an authenticated reviewer Discord session can GET the pending queue and POST `{ "submissionId": "...", "action": "approve" }` or `{ "submissionId": "...", "action": "reject" }`. Reviewers are configured with `REVIEWER_DISCORD_IDS` (comma-separated Discord user IDs); when unset, only the upstream maintainer's account is allowed. The `adi` username and credit special-case stays reserved for that original account.

To enable optional Discord credits and reviews, configure `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`, and a random `DISCORD_SESSION_SECRET` of at least 32 characters in the deployment environment (Vercel environment variables or `.env` when self-hosting). Register the exact redirect URI `https://lyrics.adi.rest/api/auth/discord/callback` in the Discord application settings, or substitute your own deployed origin; loopback HTTP redirect URIs such as `http://localhost:3000/api/auth/discord/callback` are accepted for local testing. Deploy the `/api/auth/*` function routes with the app (or use `npm start`, which serves them). The session secret signs short-lived OAuth state and seven-day, HttpOnly sessions; keep it private.

## Liquid Glass

The Liquid Glass component kit and the dedicated Search component registry are vendored in `src/components/liquid-glass`, so `npm run dev` and `npm run build` are offline-safe and do not modify tracked files. To re-sync them from the upstream registry, run `npm run ui:install` explicitly: it overwrites the local components with the unpinned upstream versions (and re-applies the local Search lens correction), so review the diff afterwards. Search uses the upstream WebGL2 component and UI SDK keyboard, result-list and accessibility behaviour rather than a CSS imitation. The search field offers live song suggestions and a full-catalog search action.

[Kawarp](https://kawarp.betterlyrics.org/) renders an ambient background from the current album artwork with warp 1.0, 8 blur passes, speed 1.0, a 1-second transition, saturation 1.5, tint intensity 15%, dithering 0.008, and scale 1.0. Accent colors, the dark lyrics-card tint, and loader adapt to the artwork while the surrounding interface keeps a consistent light palette; lyric text stays white.

UI icons use the Material Symbols Rounded font from the [resources repository](https://github.com/adidotzip/resources/tree/main/Icons). Its Apache 2.0 license is included at [public/fonts/MaterialSymbolsRounded-LICENSE.txt](./public/fonts/MaterialSymbolsRounded-LICENSE.txt).

## Existing API

The existing `api/index.js` provider logic is the source of truth for music metadata and lyrics. Both `api/index.js` and `api/cache.js` obtain their database client from `api/database.js`, which accepts `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN`, a local `file:` SQLite URL, or the legacy Vercel `T` token with the upstream Turso URL.
