import test from "node:test";
import assert from "node:assert/strict";
import handler from "./index.js";

test("song search matches a track by its single release title", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.equal(new URL(url).hostname, "itunes.apple.com");
    return new Response(JSON.stringify({
      results: [{
        kind: "song",
        trackId: 6814094448,
        collectionId: 6814094443,
        trackName: "Over The Top (feat. Drake)",
        artistName: "Smiley",
        collectionName: "Over The Top (feat. Drake) - Single"
      }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; }
  };

  try {
    await handler({
      method: "GET",
      url: "/api/music/search?q=" + encodeURIComponent("Over The Top (feat. Drake) - Single") + "&type=song"
    }, response);

    assert.equal(response.statusCode, 200);
    const payload = JSON.parse(response.body);
    assert.equal(payload.resultCount, 1);
    assert.equal(payload.results[0].track, "Over The Top (feat. Drake)");
    assert.equal(payload.results[0].album, "Over The Top (feat. Drake) - Single");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("top songs include durations from a bulk iTunes lookup", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const requestUrl = new URL(url);
    if (requestUrl.hostname === "rss.marketingtools.apple.com") {
      return new Response(JSON.stringify({
        feed: { results: [
          { id: "123", name: "First song", artistName: "Artist" },
          { id: "456", name: "Second song", artistName: "Artist" }
        ] }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }

    assert.equal(requestUrl.hostname, "itunes.apple.com");
    assert.equal(requestUrl.pathname, "/lookup");
    assert.equal(requestUrl.searchParams.get("id"), "123,456");
    return new Response(JSON.stringify({
      results: [{ trackId: 123, trackTimeMillis: 184250 }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const response = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; }
  };

  try {
    await handler({ method: "GET", url: "/api/music/top?type=songs&limit=2" }, response);

    assert.equal(response.statusCode, 200);
    const payload = JSON.parse(response.body);
    assert.equal(payload.results[0].durationMs, 184250);
    assert.equal(payload.results[0].duration, 184.25);
    assert.equal(payload.results[1].durationMs, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Kugou lyrics are fetched directly and normalized", async () => {
  const originalFetch = globalThis.fetch;
  const lrc = "[ti:Direct Song]\n[ar:Direct Artist]\n[00:01.00]First line\n[00:02.00]Second line";
  const encoded = Buffer.from(lrc, "utf8").toString("base64");
  globalThis.fetch = async (url) => {
    const target = new URL(url);
    if (target.hostname === "searchrecommend.kugou.com") {
      return new Response(JSON.stringify({ data: { song: [{ songname: "Direct Song", singername: "Direct Artist" }] } }), { status: 200 });
    }
    if (target.hostname === "lyrics.kugou.com" && target.pathname === "/search") {
      return new Response(JSON.stringify({ candidates: [{ id: "123", accesskey: "access" }] }), { status: 200 });
    }
    if (target.hostname === "lyrics.kugou.com" && target.pathname === "/download") {
      return new Response(JSON.stringify({ content: encoded }), { status: 200 });
    }
    if (target.hostname === "itunes.apple.com") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    throw new Error("Unexpected request: " + target.href);
  };

  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=Direct%20Song&artist=Direct%20Artist&provider=kugou" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "kugou");
    assert.match(payload.lyrics.syncedLyrics, /\[00:01.00\]First line/);
    assert.equal(payload.lyrics.plainLyrics, "First line\nSecond line");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Spotify lyrics are fetched directly from the Web Player endpoints", async () => {
  const originalFetch = globalThis.fetch;
  const trackId = "1234567890123456789012";
  const calls = [];
  globalThis.fetch = async (url) => {
    const target = new URL(url);
    calls.push(target.hostname + target.pathname);
    if (target.hostname === "open.spotify.com" && target.pathname === "/api/token") {
      return new Response(JSON.stringify({ accessToken: "access-token", accessTokenExpirationTimestampMs: Date.now() + 3600000 }), { status: 200 });
    }
    if (target.hostname === "clienttoken.spotify.com") {
      return new Response(JSON.stringify({ granted_token: { token: "client-token" } }), { status: 200 });
    }
    if (target.hostname === "api-partner.spotify.com") {
      return new Response(JSON.stringify({ data: { searchV2: { tracksV2: { items: [{
        item: { data: {
          id: trackId, name: "Direct Song",
          artists: { items: [{ profile: { name: "Direct Artist" } }] },
          albumOfTrack: { name: "Direct Album" },
          duration: { totalMilliseconds: 180000 }
        }}
      }] } } } }), { status: 200 });
    }
    if (target.hostname === "spclient.wg.spotify.com") {
      return new Response(JSON.stringify({ lyrics: { syncType: "LINE_SYNCED", lines: [
        { startTimeMs: "1000", words: "First line" },
        { startTimeMs: "2000", words: "Second line" }
      ] } }), { status: 200 });
    }
    if (target.hostname === "itunes.apple.com") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    throw new Error("Unexpected request: " + target.href);
  };

  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=Direct%20Song&artist=Direct%20Artist&provider=spotify" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "spotify");
    assert.equal(payload.lyrics.track, "Direct Song");
    assert.match(payload.lyrics.syncedLyrics, /\[00:01.00\]First line/);
    assert.ok(calls.includes("api-partner.spotify.com/pathfinder/v2/query"));
    assert.ok(calls.includes("spclient.wg.spotify.com/color-lyrics/v2/track/" + trackId));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider health list no longer advertises proxied VGJR sources", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ results: [] }), { status: 200 });
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await handler({ method: "GET", url: "/api/health" }, response);
    const payload = JSON.parse(response.body);
    assert.ok(payload.providers.includes("spotify"));
    assert.ok(payload.providers.includes("kugou"));
    assert.ok(!payload.providers.some(provider => provider.startsWith("vgjr-")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
