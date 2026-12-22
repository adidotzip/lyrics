const API_BASE = import.meta.env?.VITE_LYRICS_API_URL || "";
const DYNAMIC_ARTWORK_API = "https://artwork.m8tec.top";
const SONG_ARTWORK_CACHE_KEY = "adi-lyrics-artwork-v1";
const MAX_SONG_ARTWORK_CACHE_ENTRIES = 300;

function normalizedCachePart(value) {
  return String(value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function artworkKey(artist, track) {
  return `${normalizedCachePart(artist)}\u0000${normalizedCachePart(track)}`;
}

function albumArtworkKey(artist, album) {
  return `${normalizedCachePart(artist)}\u0000${normalizedCachePart(album)}`;
}

function readSongArtworkCache() {
  try {
    const value = JSON.parse(localStorage.getItem(SONG_ARTWORK_CACHE_KEY) || "[]");
    return Array.isArray(value) ? value.filter(entry =>
      entry && typeof entry.artistName === "string" &&
      typeof entry.trackName === "string" &&
      typeof entry.artworkUrl100 === "string"
    ) : [];
  } catch {
    return [];
  }
}

export function getCachedSongArtwork(song) {
  if (typeof localStorage === "undefined") return null;
  const key = artworkKey(song?.artistName || song?.artist, song?.trackName || song?.track);
  const cached = readSongArtworkCache().find(entry => artworkKey(entry.artistName, entry.trackName) === key);
  if (!cached || (!cached.artworkUrl100 && !cached.collectionName)) return null;
  return { ...cached };
}

export function cacheSongArtworks(songs, album = null) {
  if (typeof localStorage === "undefined" || !Array.isArray(songs)) return;
  const entries = readSongArtworkCache();
  const albumArtwork = album?.artworkUrl100 || album?.artworkUrl || "";
  const albumName = album?.collectionName || album?.album || album?.name || "";
  for (const song of songs) {
    const artistName = String(song?.artistName || song?.artist || album?.artistName || album?.artist || "").trim();
    const trackName = String(song?.trackName || song?.track || "").trim();
    const artworkUrl100 = String(song?.artworkUrl100 || song?.artworkUrl || albumArtwork).trim();
    const collectionName = song?.collectionName || song?.album || albumName;
    if (!artistName || !trackName || (!artworkUrl100 && !collectionName)) continue;
    const key = artworkKey(artistName, trackName);
    const previousIndex = entries.findIndex(item => artworkKey(item.artistName, item.trackName) === key);
    const previous = previousIndex === -1 ? null : entries.splice(previousIndex, 1)[0];
    entries.unshift({
      ...previous,
      artistName,
      trackName,
      artworkUrl100,
      collectionName,
      trackId: song?.trackId || song?.id || previous?.trackId || null
    });
  }
  try {
    localStorage.setItem(SONG_ARTWORK_CACHE_KEY, JSON.stringify(entries.slice(0, MAX_SONG_ARTWORK_CACHE_ENTRIES)));
  } catch (error) {
    console.warn("Song artwork cache could not be saved:", error.message);
  }
}

export function getCachedDynamicArtwork(song) {
  if (typeof localStorage === "undefined") return null;
  const artistName = song?.artistName || song?.artist;
  const albumName = song?.collectionName || song?.album;
  if (!artistName || !albumName) return null;
  const key = albumArtworkKey(artistName, albumName);
  const cached = readSongArtworkCache().find(entry =>
    entry.dynamicArtworkChecked === true &&
    albumArtworkKey(entry.artistName, entry.collectionName) === key
  );
  return cached ? { checked: true, url: cached.dynamicArtworkUrl || "" } : null;
}

export function cacheDynamicArtwork(song, result) {
  if (typeof localStorage === "undefined") return;
  const artistName = String(song?.artistName || song?.artist || "").trim();
  const trackName = String(song?.trackName || song?.track || "").trim();
  const collectionName = String(song?.collectionName || song?.album || "").trim();
  if (!artistName || !trackName || !collectionName) return;
  const url = typeof result?.url === "string" && result.url.startsWith("https://") ? result.url : "";
  const urlTall = typeof result?.url_tall === "string" && result.url_tall.startsWith("https://") ? result.url_tall : "";
  const albumKey = albumArtworkKey(artistName, collectionName);
  const entries = readSongArtworkCache();
  let foundTrack = false;
  for (const entry of entries) {
    if (albumArtworkKey(entry.artistName, entry.collectionName) !== albumKey) continue;
    entry.dynamicArtworkChecked = true;
    entry.dynamicArtworkUrl = url;
    entry.dynamicArtworkTallUrl = urlTall;
    if (artworkKey(entry.artistName, entry.trackName) === artworkKey(artistName, trackName)) foundTrack = true;
  }
  if (!foundTrack) {
    entries.unshift({
      artistName,
      trackName,
      artworkUrl100: String(song?.artworkUrl100 || song?.artworkUrl || ""),
      collectionName,
      trackId: song?.trackId || song?.id || null,
      dynamicArtworkChecked: true,
      dynamicArtworkUrl: url,
      dynamicArtworkTallUrl: urlTall
    });
  }
  try {
    localStorage.setItem(SONG_ARTWORK_CACHE_KEY, JSON.stringify(entries.slice(0, MAX_SONG_ARTWORK_CACHE_ENTRIES)));
  } catch (error) {
    console.warn("Dynamic artwork cache could not be saved:", error.message);
  }
}

export function songPath(song) {
  const artist = String(song?.artistName || song?.artist || "").trim();
  const track = String(song?.trackName || song?.track || "").trim();
  if (!artist || !track) return "/";
  return `/${encodeURIComponent(artist)}/${encodeURIComponent(track)}/`;
}

export function songFromPath(pathname) {
  const segments = String(pathname || "").split("/").filter(Boolean);
  if (segments.length !== 2) return null;
  try {
    return {
      artistName: decodeURIComponent(segments[0]),
      trackName: decodeURIComponent(segments[1])
    };
  } catch {
    return null;
  }
}

async function request(path, { signal } = {}) {
  const response = await fetch(API_BASE + path, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The API returned an unreadable response.");
  }
  if (!response.ok) {
    const error = new Error(payload?.message || payload?.error || "Request failed (" + response.status + ").");
    error.status = response.status;
    throw error;
  }
  return payload;
}

export function searchMusic(query, signal, type = "song") {
  const safeType = ["song", "album", "artist"].includes(type) ? type : "song";
  const params = new URLSearchParams({
    q: query,
    type: safeType,
    limit: safeType === "song" ? "24" : "12"
  });
  return request("/api/music/search?" + params.toString(), { signal });
}

export function getSongMetadata(song, signal) {
  const params = new URLSearchParams({
    track: song.trackName || song.track || "",
    artist: song.artistName || song.artist || ""
  });
  return request("/api/metadata?" + params.toString(), { signal });
}

export async function getDynamicArtwork(song, signal) {
  const artist = song.artistName || song.artist || "";
  const album = song.collectionName || song.album || "";
  if (!artist || !album) return null;
  const params = new URLSearchParams({
    artist,
    album,
    title: song.trackName || song.track || ""
  });
  const response = await fetch(`${DYNAMIC_ARTWORK_API}/api/v1/artwork/search?${params}`, {
    headers: { Accept: "application/json" },
    signal
  });
  if (response.status === 404) return null;
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The dynamic artwork API returned an unreadable response.");
  }
  if (!response.ok) throw new Error(payload?.message || payload?.error || "Dynamic artwork lookup failed (" + response.status + ").");
  return payload;
}

export function getArtistAlbums(artistId, signal) {
  const params = new URLSearchParams({ id: String(artistId), entity: "album", limit: "50" });
  return request("/api/music/artist?" + params.toString(), { signal });
}

export function getAlbumTracks(albumId, signal) {
  const params = new URLSearchParams({ id: String(albumId), entity: "song", limit: "100" });
  return request("/api/music/album?" + params.toString(), { signal });
}

export function getTopSongs(signal) {
  return request("/api/music/top?type=songs&country=US&limit=12", { signal });
}

function lyricsApiPath(song, provider, prefer) {
  const params = new URLSearchParams({
    track: song.trackName || song.track || "",
    artist: song.artistName || song.artist || "",
    prefer
  });
  if (song.trackId) params.set("trackId", String(song.trackId));
  if (provider) params.set("provider", provider);
  if (song.collectionName || song.album) params.set("album", song.collectionName || song.album);
  if (song.trackTimeMillis) params.set("duration", String(Math.round(song.trackTimeMillis / 1000)));
  if (song.isrc) params.set("isrc", song.isrc);
  return "/api/lyrics?" + params.toString();
}

export function submitCommunityLyrics(song, lyrics, contributorName) {
  const submission = {
    trackId: song.trackId,
    track: song.trackName,
    artist: song.artistName,
    album: song.collectionName,
    duration: song.trackTimeMillis ? song.trackTimeMillis / 1000 : null,
    lyrics
  };
  if (typeof contributorName === "string" && contributorName.trim()) {
    submission.contributorName = contributorName.trim();
  }
  return fetch(API_BASE + "/api/community-lyrics", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(submission)
  }).then(async response => {
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.message || "Could not submit lyrics.");
    return payload;
  });
}

export function getDiscordSession(signal) {
  return request("/api/auth/session", { signal });
}

export function getReviewQueue(signal) {
  return request("/api/community-lyrics/review", { signal });
}

export function reviewCommunitySubmission(submissionId, action) {
  return fetch(API_BASE + "/api/community-lyrics/review", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ submissionId, action })
  }).then(async response => {
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload?.message || payload?.error || "Request failed (" + response.status + ").");
      error.status = response.status;
      throw error;
    }
    return payload;
  });
}

export function discordSignInUrl(returnTo = "/") {
  return API_BASE + "/api/auth/discord?return_to=" + encodeURIComponent(returnTo);
}

export function signOutDiscord() {
  return fetch(API_BASE + "/api/auth/logout", {
    method: "POST",
    headers: { Accept: "application/json" }
  }).then(async response => {
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.message || "Could not sign out.");
    return payload;
  });
}

export function getLyrics(song, signal, provider = "", prefer = "word") {
  return request(lyricsApiPath(song, provider, prefer), { signal });
}

export function artworkUrl(url, size = 600) {
  if (!url || typeof url !== "string") return "";
  return url.replace(/\d+x\d+bb\.(jpg|png|webp)/i, size + "x" + size + "bb.$1");
}

export function normalizeSong(song) {
  if (!song) return null;
  const durationValues = [
    song.trackTimeMillis,
    song.durationMs,
    Number(song.duration) * 1000
  ].map(Number);
  const trackTimeMillis = durationValues.find(value => Number.isFinite(value) && value > 0) || null;
  return {
    ...song,
    trackName: song.trackName || song.track || song.name || "Untitled",
    artistName: song.artistName || song.artist || "Unknown artist",
    collectionName: song.collectionName || song.album || "",
    artworkUrl100: song.artworkUrl100 || song.artworkUrl || "",
    trackId: song.trackId || song.id || null,
    trackTimeMillis
  };
}

export function readLyricsPayload(payload) {
  const lyrics = payload?.lyrics || payload?.best || null;
  return payload?.found && lyrics ? lyrics : null;
}

export function splitLrc(value) {
  if (!value) return [];
  const parsed = [];
  for (const sourceLine of value.split(/\r?\n/)) {
    const line = sourceLine.trim();
    let remainder = line;
    const timestamps = [];
    while (true) {
      const match = remainder.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*/);
      if (!match) break;
      timestamps.push(Number(match[1]) * 60 + Number(match[2]) + Number("0." + (match[3] || "0")));
      remainder = remainder.slice(match[0].length);
    }

    const text = remainder.trim();
    if (!text) continue;
    const lineTimestamps = timestamps.length ? timestamps : [null];
    for (const time of lineTimestamps) parsed.push({ id: parsed.length, time, text });
  }
  return parsed;
}