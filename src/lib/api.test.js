import test from "node:test";
import assert from "node:assert/strict";
import {
  artworkUrl, getAlbumTracks, getArtistAlbums, normalizeSong,
  readLyricsPayload, searchMusic, splitLrc
} from "./api.js";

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

test("normalizes song durations from iTunes and chart API fields", () => {
  assert.equal(normalizeSong({ trackTimeMillis: 184250 }).trackTimeMillis, 184250);
  assert.equal(normalizeSong({ durationMs: 184250 }).trackTimeMillis, 184250);
  assert.equal(normalizeSong({ duration: 184.25 }).trackTimeMillis, 184250);
  assert.equal(normalizeSong({}).trackTimeMillis, null);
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

test("search and browse helpers use the matching catalogue endpoints", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response(JSON.stringify({ results: [] }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  try {
    await searchMusic("Daft Punk", undefined, "artist");
    await searchMusic("Discovery", undefined, "album");
    await getArtistAlbums("123");
    await getAlbumTracks("456");

    const urls = requests.map(request => new URL(request.url, "http://localhost"));
    assert.equal(urls[0].pathname, "/api/music/search");
    assert.equal(urls[0].searchParams.get("type"), "artist");
    assert.equal(urls[0].searchParams.get("q"), "Daft Punk");
    assert.equal(urls[1].searchParams.get("type"), "album");
    assert.equal(urls[2].pathname, "/api/music/artist");
    assert.equal(urls[2].searchParams.get("entity"), "album");
    assert.equal(urls[2].searchParams.get("id"), "123");
    assert.equal(urls[3].pathname, "/api/music/album");
    assert.equal(urls[3].searchParams.get("entity"), "song");
    assert.equal(urls[3].searchParams.get("id"), "456");
  } finally {
    globalThis.fetch = originalFetch;
  }
});