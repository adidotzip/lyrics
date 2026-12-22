# Adi Lyrics

Adi Lyrics is my lyrics API. It searches different lyrics providers and returns one result in a consistent format, so apps using it don't have to handle every provider separately.

API: https://lyrics.adi.rest/

https://github.com/user-attachments/assets/303dcc27-ad83-4d56-988e-97ffb64799a2

## Web app

This repository also includes the Adi Lyrics music discovery and lyrics-reading web app.

```sh
npm install
npm run dev
```

The Vite app uses the existing API endpoints for Apple catalog search, current charts, and lyrics. Local frontend requests are proxied to `https://lyrics.adi.rest` by default. To run the frontend and API together on your own machine, see [Run locally / self-host](#run-locally--self-host) below. See [APP.md](./APP.md) for build, deployment, and frontend details.

<img width="1582" height="1035" alt="Screenshot 2026-12-05 at 09 44 15" src="https://github.com/user-attachments/assets/26966525-17d7-47da-b7d5-4c6981ba16c1" />
<img width="1582" height="1035" alt="Screenshot 2026-12-05 at 09 44 37" src="https://github.com/user-attachments/assets/e1f23c91-dd80-441d-905c-7129940f527a" />

---
**Please see: https://www.adi.rest/tos && https://www.adi.rest/privacy**
(The public lyrics API stores fetched lyrics in a database. Community submissions can be anonymous; signed-in contributors may include a display name. Discord account IDs are used only to verify the signed-in session and are not stored with submissions. For API-use concerns, contact `im.adityasingh@icloud.com`.)

## Turso caching

The deployed website and public API share the same server-side Turso cache. Successful lyrics responses are stored by song identity and requested format, so a song opened on the website is cached for later API callers too. Popular Apple Music chart responses are cached for 20 minutes. Cache hits include `cached: true` and an `x-lyrics-cache: HIT` or `x-music-chart-cache: HIT` response header.

Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for a hosted Turso database, or just `TURSO_DATABASE_URL=file:./data/adi-lyrics.db` for a local SQLite file (no token required). The original Vercel deployment variable `T` is still accepted as the token; when only `T` is set, the upstream database URL remains the default. If storage is unavailable or not configured, requests continue through the normal provider/catalog flow without caching.

## Lyrics providers

The API checks multiple sources, including:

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

These adapters call their respective upstream services directly. No request is routed through a third-party lyrics aggregator or proxy. Some providers use undocumented or web-client endpoints and can change, rate-limit, or restrict access. Each adapter is isolated so a failing provider does not stop the others. Shazam is a music-recognition/metadata service rather than an independent lyrics source. Tidal and Deezer do not currently expose a reliable, unauthenticated direct lyrics endpoint for this API, so they are not advertised as active lyrics providers.

### Additional provider configuration

Apple Music direct lyrics are optional. Add your own Apple Music developer token to the deployment environment (Vercel environment variables or `.env` when self-hosting):

```env
APPLE_MUSIC_DEVELOPER_TOKEN=your_developer_token
APPLE_MUSIC_STOREFRONT=us
```

YouTube Music can use a logged-in session cookie when anonymous InnerTube access is restricted:

```env
YT_MUSIC_COOKIES=your_youtube_music_cookie_header
```

The provider still attempts direct anonymous access first. Keep cookies and developer tokens server-side only. Do not prefix them with `VITE_`.

### Deezer provider configuration

Deezer's direct lyrics endpoint requires a logged-in Deezer web-player session. Add your own ARL cookie to the deployment environment:

```env
DEEZER_ARL=your_deezer_arl_cookie
```

Keep this value private and server-side only. Do not prefix it with `VITE_`. Without it, the Deezer adapter safely returns no results. Deezer may rotate or invalidate session cookies.

### Genius

Genius is not enabled as a lyrics provider. Its official API returns song metadata and page URLs, not full lyric text. This API does not scrape Genius pages because Genius prohibits automated scraping without permission.

### Spotify provider configuration

The Spotify adapter obtains short-lived Web Player credentials automatically when Spotify permits it. If Spotify restricts guest access, you can optionally provide `SPOTIFY_COOKIES` as a server-side environment variable. Never expose cookies or access tokens in frontend code or public responses. The adapter also accepts `SPOTIFY_ACCESS_TOKEN` and `SPOTIFY_CLIENT_TOKEN` for deployments that manage short-lived credentials externally; these values expire and must be rotated. Spotify's Web Player lyrics endpoint is undocumented and is not part of the public Spotify Web API, so availability can change.
## Endpoints

### Get lyrics

`GET /api/lyrics`

Returns the best lyrics result the API can find.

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

The default is `prefer=word`, which prioritizes word or syllable timing while still considering how well the result matches the song.

### Search lyrics

`GET /api/search`

This uses the same lyrics resolver as `/api/lyrics`. You can search with a title or a free-text query.

```sh
curl "https://lyrics.adi.rest/api/search?q=E85%20Don%20Toliver&prefer=word"
```

Provider IDs include `lrclib`, `betterlyrics`, `unison`, `amll-ttml-db`, `lrc-red`, `lrcmux`, `megalobiz`, `spotify`, `kugou`, `netease`, `qqmusic`, `kuwo`, `migu`, `musixmatch`, `youtube-music`, `apple-music`, `lyricsovh` and `popcat`.

### Get song metadata

`GET /api/metadata`

Uses Apple's public iTunes API to find song information. It can return the song, artist and album IDs, artwork, Apple Music links, preview URL, duration, release date, genre, track/disc number, explicit status, pricing and other metadata. It can also return alternate editions when Apple has close matches.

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

Lyrics responses can include this metadata too. Metadata lookup is separate from lyrics lookup, so an iTunes error should not stop the lyrics search.

### Search the music catalog

`GET /api/music/search`

Searches Apple's catalog for songs, albums, artists or music videos.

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

Looks up an Apple/iTunes catalog ID.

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

Returns API version and supported providers.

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

Some fields might be `null` or missing if the provider doesn't return them. `syncLevel` describes the timing format. It doesn't guarantee the lyrics are correct.

## How matching works

The API uses the song title and any available artist, album, duration and ISRC information to help pick a result. Word-synced lyrics are preferred by default, but a better timing format doesn't automatically mean the lyrics are more accurate.

LRCLIB can also return a `lyricsfile` with word timing. The API preserves that field, but it doesn't currently convert it into the normalized TTML format, so you'll need a compatible parser if you want to use it.

## Run locally / self-host

You need Node.js 20 or newer. The repository contains both the Vite frontend and the Node API, so it runs on a PC, VPS or any Node host without Vercel.

```sh
npm install
cp .env.example .env   # optional; on Windows: Copy-Item .env.example .env
npm run build
npm start
```

Open http://localhost:3000. `npm start` serves the built frontend and routes `/api/*` using the same rewrite table as `vercel.json`.

- **Lyrics search works without any keys.** `.env.example` uses a local SQLite file (`TURSO_DATABASE_URL=file:./data/adi-lyrics.db`) for the lyrics cache and community features, so no Turso account or auth token is needed. If storage is not configured, lookups still work but caching and community submissions are skipped.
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

To deploy on Vercel, connect the repository and set the same environment variables there. Any host that can run `npm run build && npm start` works too.

## Notes

Lyrics belong to their respective rights holders. This project doesn't claim ownership of lyrics returned by the providers. Please follow each provider's terms, attribution requirements and rate limits.

## License

The API code is licensed under MIT. This does not change the licensing or usage terms for lyrics returned by other services.
