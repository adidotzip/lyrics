# Adi Lyrics web app

The app turns the existing API into a music discovery and lyrics-reading experience.

## Run locally

Requires Node.js 20 or newer.

```sh
npm install
npm run dev
```

Vite proxies `/api` requests to `https://lyrics.adi.rest`. To use another deployment, set `LYRICS_API_ORIGIN` before running Vite.

## Build

```sh
npm run build
npm run preview
```

Vite writes the static app to `dist`. The Vercel rewrites keep the existing API routes first and send remaining paths to the SPA entry point.

## Live data sources

- `GET /api/music/search?q=...` searches Apple's iTunes music catalog.
- `GET /api/music/top?type=songs&country=US&limit=12` loads the current Apple chart.
- `GET /api/lyrics?track=...&artist=...&album=...&duration=...&prefer=word` retrieves lyrics through the existing multi-provider resolver.

No sample songs, placeholder artwork or generated lyrics are bundled. A failed API request produces an explicit error state.

## Lyrics rendering

TTML responses are passed directly to [am-lyrics](https://github.com/binimum/am-lyrics) for word-synced rendering. LRC responses are converted to line-synced TTML, and plain-text responses are wrapped as untimed TTML so all lyric formats use the same renderer. Community contributions accept pasted plain text, LRC, TTML, and version 1.0 YAML with line and optional word timestamps; the format is detected automatically. Discord sign-in is optional. Signed-in users can add a verified credit name; anonymous submissions are accepted without a contributor name. Community submissions are compared with up to three available independent lyrics providers. The confidence score ranges from 0 to 1 and is based on normalized lyric-token overlap, averaged across the available sources; a single available source is capped at 0.5. Only a score of exactly 1.00 from at least two independent sources is automatically approved. Every other submission is stored as pending review and is not served by the public Adi Lyrics provider.

The owner-only moderation API is available at `/api/community-lyrics/review`: an authenticated `@adi` Discord session can GET the pending queue and POST `{ "submissionId": "...", "action": "approve" }` or `{ "submissionId": "...", "action": "reject" }`.

To enable optional Discord credits, configure `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`, and a random `DISCORD_SESSION_SECRET` of at least 32 characters in the deployment environment. Register the exact redirect URI `https://lyrics.adi.rest/api/auth/discord/callback` in the Discord application settings, or substitute the deployed API origin. Deploy the `/api/auth/*` function routes with the app. The session secret signs short-lived OAuth state and seven-day, HttpOnly sessions; keep it private.

## Liquid Glass

The app installs the official Liquid Glass component kit and the dedicated Search component registry during `npm run dev` and `npm run build`. Search uses the upstream WebGL2 component and UI SDK keyboard, result-list and accessibility behaviour rather than a CSS imitation. The search field offers live song suggestions and a full-catalog search action.

[Kawarp](https://kawarp.betterlyrics.org/) renders an ambient background from the current album artwork with warp 1.0, 8 blur passes, speed 1.0, a 1-second transition, saturation 1.5, tint intensity 15%, dithering 0.008, and scale 1.0. Accent colors, the dark lyrics-card tint, and loader adapt to the artwork while the surrounding interface keeps a consistent light palette; lyric text stays white.

UI icons use the Material Symbols Rounded font from the [resources repository](https://github.com/adidotzip/resources/tree/main/Icons). Its Apache 2.0 license is included at [public/fonts/MaterialSymbolsRounded-LICENSE.txt](./public/fonts/MaterialSymbolsRounded-LICENSE.txt).

## Existing API

The existing `api/index.js` implementation and its provider logic are unchanged. The API remains the source of truth for music metadata and lyrics.
