import test from "node:test";
import assert from "node:assert/strict";
import handler from "./search.js";

function createResponse() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; }
  };
}

test("MusicBrainz artist search returns independent artist metadata without an API key", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl;
  let requestedHeaders;
  globalThis.fetch = async (url, options = {}) => {
    requestedUrl = new URL(url);
    requestedHeaders = options.headers;
    return new Response(JSON.stringify({
      artists: [{
        id: "artist-mbid",
        name: "Radiohead",
        "sort-name": "Radiohead",
        disambiguation: "英国のロックバンド",
        type: "Group",
        country: "GB",
        score: "100",
        "life-span": { begin: "1985", ended: false }
      }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const response = createResponse();
  try {
    await handler({ method: "GET", url: "/api/musicbrainz/search?q=Radiohead" }, response);
    const payload = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(requestedUrl.hostname, "musicbrainz.org");
    assert.equal(requestedUrl.pathname, "/ws/2/artist/");
    assert.equal(requestedUrl.searchParams.get("fmt"), "json");
    assert.match(requestedHeaders["user-agent"], /^AdiLyrics\//);
    assert.equal(payload.source, "musicbrainz");
    assert.equal(payload.resultCount, 1);
    assert.equal(payload.results[0].artist, "Radiohead");
    assert.equal(payload.results[0].id, "artist-mbid");
    assert.equal(payload.results[0].url, "https://musicbrainz.org/artist/artist-mbid");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("MusicBrainz artist search rejects an empty query", async () => {
  const response = createResponse();
  await handler({ method: "GET", url: "/api/musicbrainz/search" }, response);
  assert.equal(response.statusCode, 400);
  assert.equal(JSON.parse(response.body).error, "missing_query");
});
