function normalizedName(value) {
  return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function isSameSong(first, second) {
  const firstId = first.trackId ?? first.id;
  const secondId = second.trackId ?? second.id;
  if (firstId != null && secondId != null && String(firstId) === String(secondId)) return true;

  const firstTitle = normalizedName(first.trackName || first.track);
  const secondTitle = normalizedName(second.trackName || second.track);
  const firstArtist = normalizedName(first.artistName || first.artist);
  const secondArtist = normalizedName(second.artistName || second.artist);
  return Boolean(firstTitle && firstArtist && firstTitle === secondTitle && firstArtist === secondArtist);
}

export function dedupeRecentSongs(songs) {
  if (!Array.isArray(songs)) return [];
  const unique = [];
  for (const song of songs) {
    if (!song || typeof song !== "object" || unique.some(existing => isSameSong(existing, song))) continue;
    unique.push(song);
    if (unique.length === 6) break;
  }
  return unique;
}
