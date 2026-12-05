const API_BASE = import.meta.env?.VITE_LYRICS_API_URL || "";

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
  if (!response.ok) throw new Error(payload?.message || payload?.error || "Request failed (" + response.status + ").");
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

export function getLyrics(song, signal) {
  const params = new URLSearchParams({
    track: song.trackName || song.track || "",
    artist: song.artistName || song.artist || "",
    prefer: "word"
  });
  if (song.collectionName || song.album) params.set("album", song.collectionName || song.album);
  if (song.trackTimeMillis) params.set("duration", String(Math.round(song.trackTimeMillis / 1000)));
  if (song.isrc) params.set("isrc", song.isrc);
  return request("/api/lyrics?" + params.toString(), { signal });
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
  return value.split(/\r?\n/).map((line, index) => {
    const match = line.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)$/);
    if (!match) return { id: index, time: null, text: line.trim() };
    return {
      id: index,
      time: Number(match[1]) * 60 + Number(match[2]) + Number("0." + (match[3] || "0")),
      text: match[4].trim()
    };
  }).filter(line => line.text);
}