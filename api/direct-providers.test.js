import test from "node:test";
import assert from "node:assert/strict";
import handler from "./index.js";
import { formatLrcTimestamp } from "./direct-providers.js";

function makeResponse() {
  return { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
}

test("direct provider registry exposes additional independent sources", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ results: [] }), {
    status: 200, headers: { "content-type": "application/json" }
  });
  const response = makeResponse();
  try {
    await handler({ method: "GET", url: "/api/health" }, response);
    const payload = JSON.parse(response.body);
    for (const id of ["netease", "megalobiz", "qqmusic", "kuwo", "migu", "musixmatch", "youtube-music", "apple-music", "lyricsovh"]) {
      assert.ok(payload.providers.includes(id), `missing provider: ${id}`);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("QQ Music lyrics are fetched directly and normalized", async () => {
  const originalFetch = globalThis.fetch;
  const lrc = "[ti:QQ Direct]\\n[ar:QQ Artist]\\n[00:01.00]First line\\n[00:02.00]Second line";
  const encoded = Buffer.from(lrc, "utf8").toString("base64");
  globalThis.fetch = async url => {
    const target = new URL(url);
    if (target.hostname === "c.y.qq.com" && target.pathname.includes("smartbox_new")) {
      return new Response(JSON.stringify({ data: { song: { itemlist: [{
        songname: "QQ Direct", singer: [{ name: "QQ Artist" }], albumname: "QQ Album", interval: 180, songmid: "qq-mid"
      }] } } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "c.y.qq.com" && target.pathname.includes("fcg_query_lyric_new")) {
      return new Response(`MusicJsonCallback(${JSON.stringify({ code: 0, lyric: encoded })});`, { status: 200 });
    }
    if (target.hostname === "itunes.apple.com") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    throw new Error("Unexpected request: " + target.href);
  };
  const response = makeResponse();
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=QQ%20Direct&artist=QQ%20Artist&provider=qqmusic&prefer=line" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "qqmusic");
    assert.match(payload.lyrics.syncedLyrics, /\[00:01.00\]First line/);
  } finally { globalThis.fetch = originalFetch; }
});

test("NetEase lyrics are fetched directly and normalized", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const target = new URL(url);
    if (target.hostname === "music.163.com" && target.pathname.endsWith("/api/search/pc")) {
      return new Response(JSON.stringify({ result: { songs: [{
        id: 321, name: "NetEase Direct", artists: [{ name: "NetEase Artist" }],
        album: { name: "NetEase Album" }, duration: 180000
      }] } }), { status: 200 });
    }
    if (target.hostname === "music.163.com" && target.pathname.endsWith("/api/song/lyric")) {
      return new Response(JSON.stringify({ lrc: { lyric: "[00:01.00]First line\\n[00:02.00]Second line" } }), { status: 200 });
    }
    if (target.hostname === "itunes.apple.com") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    throw new Error("Unexpected request: " + target.href);
  };
  const response = makeResponse();
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=NetEase%20Direct&artist=NetEase%20Artist&provider=netease&prefer=line" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "netease");
    assert.match(payload.lyrics.syncedLyrics, /\[00:01.00\]First line/);
  } finally { globalThis.fetch = originalFetch; }
});

test("line preference still queries every provider and returns diagnostics", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({}), {
    status: 200, headers: { "content-type": "application/json" }
  });
  const response = makeResponse();
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=Diagnostic%20Track&artist=Diagnostic%20Artist&prefer=line" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.ok(payload.providerStatuses.some(item => item.provider === "spotify"));
    assert.ok(payload.providerStatuses.some(item => item.provider === "netease"));
    assert.ok(payload.providerStatuses.some(item => item.provider === "qqmusic"));
    assert.ok(payload.providerStatuses.every(item => typeof item.status === "string"));
  } finally { globalThis.fetch = originalFetch; }
});

test("NetEase v1 word lyrics are normalized as word-synced lyrics", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const target = new URL(url);
    if (target.hostname === "music.163.com" && target.pathname.endsWith("/api/search/pc")) {
      return new Response(JSON.stringify({ result: { songs: [{
        id: 654, name: "NetEase Words", artists: [{ name: "NetEase Artist" }],
        album: { name: "NetEase Album" }, duration: 180000
      }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "music.163.com" && target.pathname.endsWith("/api/song/lyric/v1")) {
      return new Response(JSON.stringify({ yrc: { lyric:
        "[1000,2000](1000,500,0)Hello (1500,500,0)world"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "itunes.apple.com") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    throw new Error("Unexpected request: " + target.href);
  };
  const response = makeResponse();
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=NetEase%20Words&artist=NetEase%20Artist&provider=netease&prefer=word" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "netease");
    assert.equal(payload.lyrics.syncLevel, "word");
    assert.equal(payload.lyrics.syncLyrics[0].words, "Hello world");
  } finally { globalThis.fetch = originalFetch; }
});

test("Spotify lyrics use the Web Player color-lyrics endpoint", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const target = new URL(url);
    if (target.hostname === "open.spotify.com" && target.pathname === "/api/token") {
      return new Response(JSON.stringify({
        accessToken: "spotify-test-token",
        accessTokenExpirationTimestampMs: Date.now() + 600000
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "clienttoken.spotify.com") {
      return new Response(JSON.stringify({ granted_token: { token: "spotify-client-token" } }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    if (target.hostname === "api-partner.spotify.com") {
      return new Response(JSON.stringify({ data: { searchV2: { tracksV2: { items: [{
        item: { data: {
          id: "spotify-track-id",
          name: "Spotify Direct",
          artists: { items: [{ profile: { name: "Spotify Artist" } }] },
          albumOfTrack: { name: "Spotify Album" },
          duration: { totalMilliseconds: 180000 }
        } }
      }] } } } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "spclient.wg.spotify.com" && target.pathname.endsWith("/color-lyrics/v2/track/spotify-track-id")) {
      assert.equal(target.searchParams.get("market"), "from_token");
      assert.equal(target.searchParams.get("vocalRemoval"), "false");
      return new Response(JSON.stringify({ lyrics: { lines: [
        { startTimeMs: "1000", words: "Spotify first line" },
        { startTimeMs: "2500", words: "Spotify second line" }
      ] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "itunes.apple.com") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    throw new Error("Unexpected request: " + target.href);
  };
  const response = makeResponse();
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=Spotify%20Direct&artist=Spotify%20Artist&provider=spotify&prefer=line" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "spotify");
    assert.match(payload.lyrics.syncedLyrics, /Spotify first line/);
  } finally { globalThis.fetch = originalFetch; }
});

test("Megalobiz scraped LRC is normalized as a direct provider", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const target = new URL(url);
    if (target.hostname === "www.megalobiz.com" && target.pathname === "/search/all") {
      return new Response('<a href="/lrc/maker/Test+Track.123">Test Track by Test Artist</a>', {
        status: 200, headers: { "content-type": "text/html" }
      });
    }
    if (target.hostname === "www.megalobiz.com" && target.pathname.includes("/lrc/maker/")) {
      return new Response('<div id="lrc_123_details"><span>[00:01.00]First line<br>[00:02.00]Second line</span></div>', {
        status: 200, headers: { "content-type": "text/html" }
      });
    }
    if (target.hostname === "itunes.apple.com") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    throw new Error("Unexpected request: " + target.href);
  };
  const response = makeResponse();
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=Test%20Track&artist=Test%20Artist&provider=megalobiz&prefer=line" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "megalobiz");
    assert.ok(payload.lyrics.syncedLyrics.includes("[00:01.00]First line"));
  } finally { globalThis.fetch = originalFetch; }
});

test("LRC timestamps keep two-digit seconds and centiseconds", () => {
  assert.equal(formatLrcTimestamp(1230), "[00:01.23]");
  assert.equal(formatLrcTimestamp(12300), "[00:12.30]");
  assert.equal(formatLrcTimestamp(60000), "[01:00.00]");
  assert.equal(formatLrcTimestamp(0), "[00:00.00]");
  assert.equal(formatLrcTimestamp(Number.NaN), null);
});
