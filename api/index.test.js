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
