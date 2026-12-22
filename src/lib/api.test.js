import test from "node:test";
import assert from "node:assert/strict";
import {
  artworkUrl, cacheDynamicArtwork, cacheSongArtworks, getAlbumTracks, getArtistAlbums, getCachedDynamicArtwork,
  getCachedSongArtwork, getDynamicArtwork, getLyrics, getReviewQueue, getSongMetadata, normalizeSong, readLyricsPayload,
  reviewCommunitySubmission, searchMusic, splitLrc, songFromPath, songPath, submitCommunityLyrics
} from "./api.js";

test("builds concise encoded song paths and reads them back", () => {
  assert.equal(
    songPath({ trackName: "Blinding Lights", artistName: "The Weeknd" }),
    "/The%20Weeknd/Blinding%20Lights/"
  );
  assert.deepEqual(
    songFromPath("/The%20Weeknd/Blinding%20Lights/"),
    { artistName: "The Weeknd", trackName: "Blinding Lights" }
  );
  assert.equal(songFromPath("/"), null);
});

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

test("community submissions include the contributor display name", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return new Response(JSON.stringify({ ok: true }), { status: 201 });
  };

  try {
    await submitCommunityLyrics(
      { trackId: "123", trackName: "Song", artistName: "Artist" },
      "[00:01.00]A lyric line",
      "Contributor"
    );
    assert.equal(request.url, "/api/community-lyrics");
    assert.equal(JSON.parse(request.options.body).contributorName, "Contributor");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("anonymous community submissions omit contributor name", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return new Response(JSON.stringify({ ok: true }), { status: 201 });
  };

  try {
    await submitCommunityLyrics(
      { trackId: "123", trackName: "Song", artistName: "Artist" },
      "A lyric line"
    );
    assert.equal(Object.hasOwn(JSON.parse(request.options.body), "contributorName"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("parses line-synced LRC timestamps and drops empty lines", () => {
  assert.deepEqual(splitLrc("[00:12.50]First line\n[01:02.3]Second line\n[00:00.00]"),
    [{ id: 0, time: 12.5, text: "First line" }, { id: 1, time: 62.3, text: "Second line" }]);
});

test("keeps repeated LRC timestamps attached to their full lyric line", () => {
  assert.deepEqual(splitLrc("[00:12.50][00:24.00]Repeated line"),
    [
      { id: 0, time: 12.5, text: "Repeated line" },
      { id: 1, time: 24, text: "Repeated line" }
    ]);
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
    const song = { trackName: "Song", artistName: "Artist" };
    for (const provider of ["lrclib", "lrc-red", "lrcmux"]) {
      await getLyrics(song, undefined, provider, "plain");
    }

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
    for (const [index, provider] of ["lrclib", "lrc-red", "lrcmux"].entries()) {
      assert.equal(urls[index + 4].pathname, "/api/lyrics");
      assert.equal(urls[index + 4].searchParams.get("provider"), provider);
      assert.equal(urls[index + 4].searchParams.get("prefer"), "plain");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("song metadata lookup uses the iTunes metadata endpoint", async () => {
  const originalFetch = globalThis.fetch;
  let url;
  globalThis.fetch = async requestUrl => {
    url = new URL(String(requestUrl), "http://localhost");
    return new Response(JSON.stringify({ found: true, metadata: { artworkUrl: "cover" } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  try {
    await getSongMetadata({ trackName: "Song", artistName: "Artist" });
    assert.equal(url.pathname, "/api/metadata");
    assert.equal(url.searchParams.get("track"), "Song");
    assert.equal(url.searchParams.get("artist"), "Artist");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("caches album artwork for every track in the album", () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: key => values.get(key) || null,
      setItem: (key, value) => values.set(key, value)
    }
  });

  try {
    cacheSongArtworks(
      [{ trackName: "Track", artistName: "Artist" }],
      { collectionName: "Album", artworkUrl100: "cover" }
    );
    assert.equal(getCachedSongArtwork({ trackName: "Track", artistName: "Artist" }).artworkUrl100, "cover");
    cacheDynamicArtwork(
      { trackName: "Track", artistName: "Artist", collectionName: "Album" },
      { url: "https://example.com/art.m3u8" }
    );
    assert.equal(
      getCachedDynamicArtwork({ trackName: "Another track", artistName: "Artist", collectionName: "Album" }).url,
      "https://example.com/art.m3u8"
    );
    cacheSongArtworks([{ trackName: "Track", artistName: "Artist", collectionName: "Album", artworkUrl100: "cover" }]);
    assert.equal(getCachedDynamicArtwork({ artistName: "Artist", collectionName: "Album" }).checked, true);
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete globalThis.localStorage;
  }
});

test("dynamic artwork lookup requests the API with artist, album, and track", async () => {
  const originalFetch = globalThis.fetch;
  let url;
  globalThis.fetch = async requestUrl => {
    url = new URL(String(requestUrl));
    return new Response(JSON.stringify({ url: "https://example.com/art.m3u8" }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };

  try {
    await getDynamicArtwork({
      artistName: "Artist",
      collectionName: "Album Name",
      trackName: "Track Name"
    });
    assert.equal(url.origin, "https://artwork.m8tec.top");
    assert.equal(url.pathname, "/api/v1/artwork/search");
    assert.equal(url.searchParams.get("artist"), "Artist");
    assert.equal(url.searchParams.get("album"), "Album Name");
    assert.equal(url.searchParams.get("title"), "Track Name");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test("review workspace requests use the shared API base", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response(JSON.stringify({ submissions: [], ok: true }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };

  try {
    await getReviewQueue();
    await reviewCommunitySubmission("submission-1", "approve");
    assert.equal(requests[0].url, "/api/community-lyrics/review");
    assert.equal(requests[1].url, "/api/community-lyrics/review");
    assert.equal(requests[1].options.method, "POST");
    assert.deepEqual(JSON.parse(requests[1].options.body), { submissionId: "submission-1", action: "approve" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("API errors keep their HTTP status for callers", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ error: "forbidden" }), {
    status: 403, headers: { "content-type": "application/json" }
  });

  try {
    await assert.rejects(getReviewQueue(), error => error.status === 403);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
