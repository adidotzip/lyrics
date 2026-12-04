import test from "node:test";
import assert from "node:assert/strict";
import { artworkUrl, normalizeSong, readLyricsPayload, splitLrc } from "./api.js";

test("normalizes iTunes catalog song fields", () => {
  const song = normalizeSong({ trackName: "Song", artistName: "Artist", artworkUrl100: "cover" });
  assert.equal(song.trackName, "Song");
  assert.equal(song.artistName, "Artist");
  assert.equal(song.artworkUrl100, "cover");
});

test("normalizes chart response song fields", () => {
  const song = normalizeSong({ track: "Chart song", artist: "Artist", artworkUrl: "art" });
  assert.equal(song.trackName, "Chart song");
  assert.equal(song.artistName, "Artist");
  assert.equal(song.artworkUrl100, "art");
});

test("resizes Apple artwork URLs without changing their origin", () => {
  assert.equal(artworkUrl("https://is1-ssl.mzstatic.com/image/abc/100x100bb.jpg", 600),
    "https://is1-ssl.mzstatic.com/image/abc/600x600bb.jpg");
  assert.equal(artworkUrl("", 600), "");
});

test("only accepts an explicitly found lyrics payload", () => {
  assert.deepEqual(readLyricsPayload({ found: true, lyrics: { plainLyrics: "words" } }), { plainLyrics: "words" });
  assert.equal(readLyricsPayload({ found: false, lyrics: { plainLyrics: "not found" } }), null);
  assert.equal(readLyricsPayload({ found: true, lyrics: null }), null);
});

test("parses line-synced LRC timestamps and drops empty lines", () => {
  assert.deepEqual(splitLrc("[00:12.50]First line\n[01:02.3]Second line\n[00:00.00]"),
    [{ id: 0, time: 12.5, text: "First line" }, { id: 1, time: 62.3, text: "Second line" }]);
});