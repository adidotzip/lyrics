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


test("QQ Music returns synced LRC lyrics when timestamps are available", async () => {
  const originalFetch = globalThis.fetch;
  const lrc = "[ti:QQ Synced]\n[ar:QQ Artist]\n[00:01.20]First synced line\n[00:02.40]Second synced line";
  const encoded = Buffer.from(lrc, "utf8").toString("base64");
  globalThis.fetch = async url => {
    const target = new URL(url);
    if (target.hostname === "c.y.qq.com" && target.pathname.includes("smartbox_new")) {
      return new Response(JSON.stringify({ data: { song: { itemlist: [{
        songname: "QQ Synced", singer: [{ name: "QQ Artist" }], albumname: "QQ Album", interval: 180, songmid: "qq-synced-id"
      }] } } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "c.y.qq.com" && target.pathname.includes("fcg_query_lyric_new")) {
      return new Response(`MusicJsonCallback(${JSON.stringify({ code: 0, lyric: encoded })});`, { status: 200 });
    }
    if (target.hostname === "itunes.apple.com") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    throw new Error("Unexpected request: " + target.href);
  };
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=QQ%20Synced&artist=QQ%20Artist&provider=qqmusic&prefer=line" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "qqmusic");
    assert.match(payload.lyrics.syncedLyrics, /\[00:01.20\]First synced line/);
  } finally { globalThis.fetch = originalFetch; }
});

test("Deezer returns synced lyrics directly with a server-side ARL cookie", async () => {
  const originalFetch = globalThis.fetch;
  const originalArl = process.env.DEEZER_ARL;
  process.env.DEEZER_ARL = "test-arl-cookie";
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const target = new URL(url);
    calls.push({ url: target, options });
    if (target.hostname === "api.deezer.com" && target.pathname === "/search") {
      return new Response(JSON.stringify({ data: [{
        id: 987, title: "Deezer Direct", duration: 180, artist: { name: "Deezer Artist" }, album: { title: "Deezer Album" }
      }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "www.deezer.com" && target.pathname === "/ajax/gw-light.php" &&
        target.searchParams.get("method") === "deezer.getUserData") {
      assert.equal(options.headers.cookie, "arl=test-arl-cookie");
      return new Response(JSON.stringify({ results: { checkForm: "deezer-csrf-token" } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "www.deezer.com" && target.pathname === "/ajax/gw-light.php" &&
        target.searchParams.get("method") === "song.getLyrics") {
      assert.equal(options.method, "POST");
      return new Response(JSON.stringify({ results: {
        LYRICS_SYNC_JSON: [
          { lrc_timestamp: "[00:01.00]", line: "First Deezer line" },
          { lrc_timestamp: "[00:02.00]", line: "Second Deezer line" }
        ],
        LYRICS_TEXT: "First Deezer line\nSecond Deezer line"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.hostname === "itunes.apple.com") return new Response(JSON.stringify({ results: [] }), { status: 200 });
    throw new Error("Unexpected request: " + target.href);
  };
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await handler({ method: "GET", url: "/api/lyrics?track=Deezer%20Direct&artist=Deezer%20Artist&provider=deezer&prefer=line" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "deezer");
    assert.match(payload.lyrics.syncedLyrics, /\[00:01.00\]First Deezer line/);
    assert.ok(calls.some(call => call.url.hostname === "api.deezer.com"));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalArl === undefined) delete process.env.DEEZER_ARL;
    else process.env.DEEZER_ARL = originalArl;
  }
});


test("iTunes song search matches an artist-only query", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const target = new URL(url);
    assert.equal(target.hostname, "itunes.apple.com");
    assert.equal(target.searchParams.get("term"), "The Weeknd");
    return new Response(JSON.stringify({ results: [
      { kind: "song", trackId: 1, trackName: "Blinding Lights", artistName: "The Weeknd", collectionName: "After Hours" },
      { kind: "song", trackId: 2, trackName: "Anti-Hero", artistName: "Taylor Swift", collectionName: "Midnights" }
    ] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await handler({ method: "GET", url: "/api/music/search?q=The%20Weeknd&type=song" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(payload.resultCount, 1);
    assert.equal(payload.results[0].artist, "The Weeknd");
  } finally { globalThis.fetch = originalFetch; }
});

test("iTunes song search matches combined track and artist queries", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ results: [
    { kind: "song", trackId: 1, trackName: "Blinding Lights", artistName: "The Weeknd", collectionName: "After Hours" },
    { kind: "song", trackId: 2, trackName: "Blinding", artistName: "Another Artist", collectionName: "Lights" }
  ] }), { status: 200, headers: { "content-type": "application/json" } });
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await handler({ method: "GET", url: "/api/music/search?q=Blinding%20Lights%20The%20Weeknd&type=song" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(payload.resultCount, 1);
    assert.equal(payload.results[0].track, "Blinding Lights");
  } finally { globalThis.fetch = originalFetch; }
});


test("Apple metadata parses text/javascript responses and retries by exact track title", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    const target = new URL(url);
    calls.push(target.searchParams.get("term"));
    const results = calls.length === 1
      ? [
          { wrapperType: "track", kind: "song", trackId: 1, trackName: "Blinding Lights (Remix)", artistName: "The Weeknd" },
          { wrapperType: "track", kind: "song", trackId: 2, trackName: "Blinding Lights (Chromatics Remix)", artistName: "The Weeknd" }
        ]
      : [{ wrapperType: "track", kind: "song", trackId: 3, trackName: "Blinding Lights", artistName: "The Weeknd" }];
    return new Response("\n  " + JSON.stringify({ results }) + "\n", {
      status: 200,
      headers: { "content-type": "text/javascript; charset=utf-8" }
    });
  };
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  try {
    await handler({ method: "GET", url: "/api/metadata?track=Blinding%20Lights&artist=The%20Weeknd" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(payload.found, true);
    assert.equal(payload.metadata.track, "Blinding Lights");
    assert.equal(payload.metadata.trackId, 3);
    assert.deepEqual(calls, ["Blinding Lights The Weeknd", "Blinding Lights"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Apple song and album lookup routes accept their mapped entities", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    const target = new URL(url);
    assert.equal(target.hostname, "itunes.apple.com");
    assert.equal(target.pathname, "/lookup");
    calls.push(target.searchParams.get("entity"));
    return new Response("\n " + JSON.stringify({ results: [] }), {
      status: 200,
      headers: { "content-type": "text/javascript" }
    });
  };
  const invoke = async path => {
    const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
    await handler({ method: "GET", url: path }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(JSON.parse(response.body).resultCount, 0);
  };
  try {
    await invoke("/api/music/song?id=123");
    await invoke("/api/music/album?id=456");
    await invoke("/api/music/lookup?id=789&entity=album");
    assert.deepEqual(calls, ["song", "song", "album"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("API root returns a service index instead of a missing-query error", async () => {
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
  await handler({ method: "GET", url: "/api" }, response);
  assert.equal(response.statusCode, 200);
  const payload = JSON.parse(response.body);
  assert.equal(payload.api, "Adi Lyrics");
  assert.ok(Array.isArray(payload.providers) && payload.providers.includes("lrclib"));
  assert.ok(payload.endpoints.includes("/api/health"));
});
