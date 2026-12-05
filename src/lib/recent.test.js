import test from "node:test";
import assert from "node:assert/strict";
import { dedupeRecentSongs } from "./recent.js";

test("deduplicates recent songs by ID or normalized title and artist", () => {
  const first = { trackId: "123", trackName: "Song Title", artistName: "Artist" };
  const duplicateById = { trackId: 123, trackName: "Different metadata", artistName: "Artist" };
  const duplicateByMetadata = { trackId: "456", trackName: " song-title ", artistName: "ARTIST" };
  const differentSong = { trackId: "789", trackName: "Song Title", artistName: "Another Artist" };

  assert.deepEqual(dedupeRecentSongs([first, duplicateById, duplicateByMetadata, differentSong]), [
    first,
    differentSong
  ]);
});

test("limits the recent list and ignores invalid entries", () => {
  const songs = Array.from({ length: 8 }, (_, index) => ({
    trackId: String(index),
    trackName: "Song " + index,
    artistName: "Artist"
  }));

  assert.deepEqual(dedupeRecentSongs([null, ...songs]).map(song => song.trackId), ["0", "1", "2", "3", "4", "5"]);
});
