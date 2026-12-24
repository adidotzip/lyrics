# Adi Lyrics

Lyrics hunting, minus the 47 browser tabs.

Adi Lyrics is my lyrics API. It checks a bunch of lyrics sources and gives apps one consistent result, so they don't have to learn every provider's quirks. One API, less headache.

API: https://lyrics.adi.rest/

<img width="851" height="315" alt="the end (Facebook Cover)" src="https://github.com/user-attachments/assets/d8287794-7dac-4564-b443-843f48dfdd14" />


## The web app

There's a music discovery and lyrics-reading web app in this repo too. Because sometimes you want to find a song, not just stare at an API response.

```sh
npm install
npm run dev
```

The Vite app uses the existing API endpoints for Apple catalog search, charts, and lyrics. By default, local frontend requests go to `https://lyrics.adi.rest`.

Want to run the frontend and API together on your own machine? Check [Run locally / self-host](#run-locally--self-host). For build and deployment details, see [APP.md](./APP.md).

<img width="1582" height="1035" alt="Screenshot 2026-12-24 at 14 19 45" src="https://github.com/user-attachments/assets/5a51a02b-ce3b-4980-ba3e-6af02643c81d" />
<img width="3164" height="2070" alt="image" src="https://github.com/user-attachments/assets/205c9c55-da55-471b-a5e7-b743025431fb" />

---
**Please see: https://www.adi.rest/tos && https://www.adi.rest/privacy**
(The public lyrics API stores fetched lyrics in a database. Community submissions can be anonymous; signed-in contributors may include a display name. Discord account IDs are used only to verify the signed-in session and are not stored with submissions. For API-use concerns, contact `im.adityasingh@icloud.com`.)

## Turso caching (aka: don't fetch the same thing forever)

The website and public API share a server-side Turso cache. Once lyrics are fetched successfully, they're saved by song identity and requested format. So if someone opens a song on the website, the API can reuse that result later. No need to ask the internet the same question 500 times.

Popular Apple Music charts are cached for 20 minutes. Cache hits include `cached: true` and an `x-lyrics-cache: HIT` or `x-music-chart-cache: HIT` response header.

Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for a hosted Turso database, or just `TURSO_DATABASE_URL=file:./data/adi-lyrics.db` for a local SQLite file (no token required). The original Vercel deployment variable `T` is still accepted as the token; when only `T` is set, the upstream database URL remains the default. If storage isn't configured or is having a bad day, requests still use the normal provider/catalog flow. They'll just skip caching.

## Where the lyrics come from

The API checks a whole lineup of sources, including:

- [lrc.red](https://lrc.red/)
- [lrcMUX](https://lrcmux.dev/)
- [Megalobiz](https://www.megalobiz.com/) (scraped synchronized LRC)
- [LRCLIB](https://lrclib.net/)
- [Better Lyrics](https://lyrics-api-docs.boidu.dev/reference/get-lyrics)
- [Unison](https://lyrics-api-docs.boidu.dev/unison)
- [AMLL TTML Database](https://github.com/amll-dev/amll-ttml-db)
- Spotify Web Player lyrics, retrieved directly by this API
- KuGou, QQ Music (including timestamped LRC), NetEase Cloud Music (including YRC word timing), Kuwo, Migu and Deezer, queried directly
- Musixmatch, queried directly through its desktop web API
- YouTube Music, queried directly through InnerTube
- Apple Music's catalog lyrics endpoint (requires your own developer token)
- [Lyrics.ovh](https://lyrics.ovh/) as a plain-text source
- [Popcat](https://api.popcat.xyz/v2/lyrics) as a fallback

Each adapter talks directly to its own provider. No third-party lyrics aggregator or proxy sits in the middle.

Some providers use undocumented or web-client endpoints, which means they can change, rate-limit us, or shut the door whenever they feel like it. Each adapter is kept separate, so one provider failing doesn't take the whole API down with it.

Shazam is for music recognition and metadata, not a separate lyrics source. Tidal and Deezer currently don't offer a reliable direct lyrics endpoint without authentication, so they're not listed as active lyrics providers.

### Optional provider setup

Apple Music lyrics are optional. If you want to enable them, add your own developer token to Vercel's environment variables or your `.env` file when self-hosting:

```env
APPLE_MUSIC_DEVELOPER_TOKEN=your_developer_token
APPLE_MUSIC_STOREFRONT=us
```

If YouTube Music blocks anonymous InnerTube access, you can provide a logged-in session cookie:

```env
YT_MUSIC_COOKIES=your_youtube_music_cookie_header
```

It still tries anonymous access first. Keep cookies and developer tokens on the server. Don't slap `VITE_` on them unless you want secrets in the frontend. (You don't.)

### Deezer provider configuration

Deezer's direct lyrics endpoint requires a logged-in Deezer web-player session. Add your own ARL cookie to the deployment environment:

```env
DEEZER_ARL=your_deezer_arl_cookie
```

Keep this cookie private and server-side. Never prefix it with `VITE_`. Without it, the Deezer adapter simply returns no results. Deezer can also rotate or invalidate cookies, because apparently cookies have commitment issues.

### Genius

Genius is not enabled as a lyrics provider. Its official API returns song metadata and page URLs, not full lyric text. This API does not scrape Genius pages because Genius prohibits automated scraping without permission.

### Spotify provider configuration

The Spotify adapter obtains short-lived Web Player credentials automatically when Spotify permits it. If Spotify restricts guest access, you can optionally provide `SPOTIFY_COOKIES` as a server-side environment variable. Never expose cookies or access tokens in frontend code or public responses. The adapter also accepts `SPOTIFY_ACCESS_TOKEN` and `SPOTIFY_CLIENT_TOKEN` for deployments that manage short-lived credentials externally; these values expire and must be rotated. Spotify's Web Player lyrics endpoint is undocumented and is not part of the public Spotify Web API, so availability can change.
## API endpoints

### Get lyrics

`GET /api/lyrics`

Returns the best lyrics match the API can find. Fingers crossed, but with actual matching logic.

Example:

```sh
curl "https://lyrics.adi.rest/api/lyrics?track=E85&artist=Don%20Toliver&album=OCTANE&duration=154"
```

You can use these query parameters:

- `track`: song title
- `q`: search text
- `artist`: artist name
- `album`: album name
- `duration`: track duration in seconds
- `isrc`: recording ID
- `prefer`: `word`, `line`, `plain` or `best`
- `provider`: use one provider instead of checking all of them

By default, `prefer=word` prioritizes word- or syllable-level timing, while still checking how well the result matches the song. Fancy timing is nice. Correct lyrics are nicer.

### Search lyrics

`GET /api/search`

Uses the same resolver as `/api/lyrics`. Search by song title or just type a free-text query.

```sh
curl "https://lyrics.adi.rest/api/search?q=E85%20Don%20Toliver&prefer=word"
```

Provider IDs include `lrclib`, `betterlyrics`, `unison`, `amll-ttml-db`, `lrc-red`, `lrcmux`, `megalobiz`, `spotify`, `kugou`, `netease`, `qqmusic`, `kuwo`, `migu`, `musixmatch`, `youtube-music`, `apple-music`, `lyricsovh` and `popcat`.

### Get song metadata

`GET /api/metadata`

Uses Apple's public iTunes API to find song details. It can return song, artist, and album IDs; artwork; Apple Music links; preview URL; duration; release date; genre; track/disc number; explicit status; pricing; and more. It may also return alternate editions when Apple finds close matches. Because one song can have approximately seventeen different versions.

```sh
curl "https://lyrics.adi.rest//api/metadata?track=Blinding%20Lights&artist=The%20Weeknd"
```

Parameters:

- `track`: song title
- `artist`: artist name
- `album`: album name
- `duration`: duration in seconds
- `q`: free-text search
- `country`: two-letter iTunes storefront code, defaults to `US`

Lyrics responses can include this metadata too. Metadata lookup runs separately from lyrics lookup, so if iTunes throws a tantrum, lyrics search can still work.

### Search the music catalog

`GET /api/music/search`

Searches Apple's catalog for songs, albums, artists, and music videos.

```sh
curl "https://lyrics.adi.rest/api/music/search?q=Daft%20Punk&type=artist"
```

Parameters:

- `q` or `term`: search query
- `type`: `all`, `song`, `album`, `artist` or `musicVideo`
- `country`: two-letter storefront code
- `limit`: number of results

### Look up a catalog ID

`GET /api/music/lookup`

Looks up an Apple/iTunes catalog ID. Handy when you already have the ID and don't want to play search roulette.

```sh
curl "https://lyrics.adi.rest/api/music/lookup?id=909253&entity=album"
```

Parameters: `id`, optional `entity`, `country` and `limit`. Entity can be `song`, `album`, `artist` or `musicVideo`.

### Get an artist and their albums

`GET /api/music/artist?id=...`

```sh
curl "https://lyrics.adi.rest/api/music/artist?id=5468295"
```

Use the Apple artist ID as `id`.

### Get an album and its tracks

`GET /api/music/album?id=...`

```sh
curl "https://lyrics.adi.rest/api/music/album?id=1440857781"
```

Use the Apple album ID as `id`.

### Get a song by ID

`GET /api/music/song?id=...`

```sh
curl "https://lyrics.adi.rest/api/music/song?id=1440857782"
```

Use the Apple song ID as `id`.

### Get music charts

`GET /api/music/top`

Gets chart listings from Apple Music RSS.

```sh
curl "https://lyrics.adi.rest/api/music/top?type=albums&country=US&limit=25"
```

Parameters:

- `type`: `songs`, `albums` or `music-videos`
- `country`: two-letter storefront code
- `limit`: number of results, up to 100

These music catalog endpoints use Apple's public APIs and do not need an Apple Music developer token.

### Check API status

`GET /api/health`

Returns the API version and the providers it supports. A quick pulse check.

## Response format

The lyrics endpoints return a `found` flag, a `lyrics` object (or `null` if nothing matched), and provider status information. The `best` field is also included as an alias for `lyrics`.

A lyrics result can include fields like:

```json
{
  "track": "E85",
  "artist": "Don Toliver",
  "album": "OCTANE",
  "duration": 154,
  "plainLyrics": "...",
  "syncedLyrics": null,
  "ttml": "<?xml version=...",
  "format": "ttml",
  "syncLevel": "word",
  "provider": "betterlyrics",
  "confidence": 0.97,
  "matchScore": 20.5
}
```

Some fields may be `null` or missing if a provider doesn't send them. `syncLevel` tells you the timing format, not whether the lyrics are right. The API isn't a mind reader. Yet.

## How song matching works

The API uses the song title plus any artist, album, duration, and ISRC info it has to find a match. Word-synced lyrics are preferred by default, but better timing doesn't magically make the lyrics more accurate.

LRCLIB can return a `lyricsfile` with word timing too. The API keeps that field as-is, but doesn't currently convert it to normalized TTML. You'll need a compatible parser to use it.

## Run it locally (or self-host)

You'll need Node.js 20 or newer. This repo includes both the Vite frontend and Node API, so you can run it on your PC, VPS, or any Node host. Vercel is welcome, but not mandatory.

```sh
npm install
cp .env.example .env   # optional; on Windows: Copy-Item .env.example .env
npm run build
npm start
```

Open http://localhost:3000. `npm start` serves the built frontend and routes `/api/*` using the same rewrite rules as `vercel.json`.

- **Lyrics search works without API keys.** `.env.example` uses a local SQLite database (`TURSO_DATABASE_URL=file:./data/adi-lyrics.db`) for caching and community features. No Turso account or auth token needed. If storage isn't configured, lyrics lookup still works, but caching and community submissions are skipped. Nice and simple.
- Optional provider credentials (`APPLE_MUSIC_DEVELOPER_TOKEN`, `DEEZER_ARL`, `YT_MUSIC_COOKIES`, Spotify tokens) can be added to `.env`.
- `PORT` and `HOST` control the listener (defaults `3000` and `0.0.0.0`). Put an HTTPS reverse proxy in front for public deployments.
- **Discord sign-in and the review workspace are optional.** Set `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI` and `DISCORD_SESSION_SECRET` (32+ characters). Loopback HTTP redirect URIs such as `http://localhost:3000/api/auth/discord/callback` are accepted for local testing; remote hosts must use HTTPS. `REVIEWER_DISCORD_IDS` is a comma-separated list of Discord user IDs allowed to review submissions and defaults to the upstream maintainer.
- To use Turso instead of a local file, set `TURSO_DATABASE_URL=libsql://...` and `TURSO_AUTH_TOKEN=...`. Deployments that only set the legacy Vercel variable `T` keep using the original database.

For frontend hot reload, keep `npm start` running in one terminal and point Vite at it in another:

```sh
npm run dev                                            # proxies /api to https://lyrics.adi.rest by default
LYRICS_API_ORIGIN=http://localhost:3000 npm run dev    # macOS/Linux: use the local API
$env:LYRICS_API_ORIGIN="http://localhost:3000"; npm run dev   # PowerShell
```

To benchmark lyrics resolution against the running server:

```sh
npm run bench
node scripts/bench-lyrics.mjs --base http://localhost:3000 "Blinding Lights|The Weeknd"
```

Cache hits are labelled in the output because they skip the provider fan-out; use a fresh database or uncached songs for resolver latency.

To deploy on Vercel, connect the repo and add the same environment variables. Or use any host that can run `npm run build && npm start`. Your server, your rules.

## A few notes

Lyrics belong to their respective rights holders. This project doesn't claim ownership of lyrics returned by providers. Please respect each provider's terms, attribution rules, and rate limits. Don't make the lawyers wake up.

## Deploy your own copy

Want your own Adi Lyrics? Go ahead. It's free to clone and make your own.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/adidotzip/lyrics)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/adidotzip/lyrics)

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/adidotzip/lyrics)
## License

The API code is licensed under MIT. This does not change the licensing or usage terms for lyrics returned by other services.
