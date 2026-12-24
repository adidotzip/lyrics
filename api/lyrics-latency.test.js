import test from "node:test";
import assert from "node:assert/strict";
import handler from "./index.js";

const ENV_KEYS = [
  "LYRICS_PROVIDER_TIMEOUT_MS",
  "LYRICS_FANOUT_BUDGET_MS",
  "LYRICS_NO_RESULT_BUDGET_MS",
  "LYRICS_FALLBACK_TIMEOUT_MS",
  "LYRICS_METADATA_WAIT_MS"
];

function makeResponse() {
  return { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(body) { this.body = body; } };
}

async function withEnv(overrides, callback) {
  const previous = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = String(value);
  }
  try {
    return await callback();
  } finally {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

function jsonResponse(value) {
  return new Response(JSON.stringify(value), {
    status: 200, headers: { "content-type": "application/json" }
  });
}

function lrclibPayload(title, artist, line) {
  return {
    trackName: title, artistName: artist, albumName: "Latency Album",
    plainLyrics: `${line}\n${line} again`,
    syncedLyrics: `[00:01.00]${line}\n[00:02.00]${line} again`
  };
}

function abortError() {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

// Build a fetch mock for the lyrics handler. Hosts listed in `hang` never
// settle until their request signal is aborted; lrc.red/lrclib/popcat/itunes
// return deterministic fixtures; every other provider gets an empty object.
function createFetchMock(options = {}) {
  const state = { aborted: [], calls: [] };
  const hang = new Set(options.hang || []);
  const fetchMock = (url, init = {}) => {
    const target = new URL(String(url));
    const host = target.hostname;
    state.calls.push(`${host}${target.pathname}`);
    if (hang.has(host)) {
      return new Promise((resolve, reject) => {
        const signal = init.signal;
        const abort = () => {
          state.aborted.push(host);
          reject(abortError());
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (host === "itunes.apple.com") {
      const results = options.itunesResults || [];
      if (options.itunesDelayMs) {
        return new Promise(resolve => {
          setTimeout(() => resolve(jsonResponse({ results })), options.itunesDelayMs);
        });
      }
      return Promise.resolve(jsonResponse({ results }));
    }
    if (host === "lrc.red" && options.lrcRed) {
      if (target.pathname === "/api/v1") {
        return Promise.resolve(jsonResponse([{
          title: options.lrcRed.title,
          artist: options.lrcRed.artist,
          lyricsUrl: "https://lrc.red/lyrics/latency-test.txt"
        }]));
      }
      if (target.pathname === "/lyrics/latency-test.txt") {
        return Promise.resolve(new Response(options.lrcRed.lrc, {
          status: 200, headers: { "content-type": "text/plain" }
        }));
      }
    }
    if (host === "lrclib.net" && options.lrclib) {
      return Promise.resolve(jsonResponse([
        lrclibPayload(options.lrclib.title, options.lrclib.artist, options.lrclib.line)
      ]));
    }
    if (host === "api.popcat.xyz" && options.popcat) {
      return Promise.resolve(jsonResponse(options.popcat));
    }
    return Promise.resolve(jsonResponse({}));
  };
  return { fetchMock, state };
}

async function callLyrics(url, fetchMock) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchMock;
  const response = makeResponse();
  try {
    await handler({ method: "GET", url }, response);
    return { statusCode: response.statusCode, payload: JSON.parse(response.body) };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("decisive high-priority result returns immediately and cancels pending providers", async () => {
  const { fetchMock, state } = createFetchMock({
    hang: ["lrclib.net"],
    lrcRed: {
      title: "Decisive Track", artist: "Decisive Artist",
      lrc: "[00:01.00]First decisive line\n[00:02.00]Second decisive line"
    }
  });
  await withEnv({
    LYRICS_FANOUT_BUDGET_MS: 2000,
    LYRICS_NO_RESULT_BUDGET_MS: 4000,
    LYRICS_PROVIDER_TIMEOUT_MS: 4000,
    LYRICS_METADATA_WAIT_MS: 100
  }, async () => {
    const startedAt = Date.now();
    const { statusCode, payload } = await callLyrics(
      "/api/lyrics?track=Decisive%20Track&artist=Decisive%20Artist&prefer=word", fetchMock);
    const elapsed = Date.now() - startedAt;
    assert.equal(statusCode, 200);
    assert.ok(elapsed < 1000, `expected early return well before the 2000ms budget, took ${elapsed}ms`);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "lrc-red");
    assert.deepEqual(payload.sources, ["lrc-red"]);
    assert.ok(state.aborted.includes("lrclib.net"), "pending lrclib request should be aborted");
    const lrclibStatus = payload.providerStatuses.find(item => item.provider === "lrclib");
    assert.equal(lrclibStatus.status, "cancelled");
    assert.ok(payload.providerStatuses.some(item => item.provider === "netease"));
    assert.ok(payload.providerStatuses.every(item => typeof item.status === "string"));
  });
});

test("line preference still prefers a matching LRCLIB result over lrc-red", async () => {
  const { fetchMock } = createFetchMock({
    lrcRed: {
      title: "Line Track", artist: "Line Artist",
      lrc: "[00:01.00]LRC red line\n[00:02.00]LRC red second line"
    },
    lrclib: { title: "Line Track", artist: "Line Artist", line: "LRCLIB line" }
  });
  await withEnv({
    LYRICS_FANOUT_BUDGET_MS: 2000,
    LYRICS_NO_RESULT_BUDGET_MS: 4000,
    LYRICS_PROVIDER_TIMEOUT_MS: 4000,
    LYRICS_METADATA_WAIT_MS: 100
  }, async () => {
    const { payload } = await callLyrics(
      "/api/lyrics?track=Line%20Track&artist=Line%20Artist&prefer=line", fetchMock);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "lrclib");
    assert.match(payload.lyrics.syncedLyrics, /LRCLIB line/);
  });
});

test("lrc-red cannot win line preference while LRCLIB is still pending", async () => {
  const { fetchMock, state } = createFetchMock({
    hang: ["lrclib.net"],
    lrcRed: {
      title: "Pending Line", artist: "Pending Artist",
      lrc: "[00:01.00]Red line one\n[00:02.00]Red line two"
    }
  });
  await withEnv({
    LYRICS_FANOUT_BUDGET_MS: 80,
    LYRICS_NO_RESULT_BUDGET_MS: 400,
    LYRICS_PROVIDER_TIMEOUT_MS: 2000,
    LYRICS_METADATA_WAIT_MS: 100
  }, async () => {
    const startedAt = Date.now();
    const { payload } = await callLyrics(
      "/api/lyrics?track=Pending%20Line&artist=Pending%20Artist&prefer=line", fetchMock);
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 1200, `expected budget cutoff well before the 2000ms provider timeout, took ${elapsed}ms`);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "lrc-red");
    assert.ok(state.aborted.includes("lrclib.net"));
    assert.equal(payload.providerStatuses.find(item => item.provider === "lrclib").status, "cancelled");
  });
});

test("low-priority winner is returned at the fan-out budget instead of waiting for lrc-red", async () => {
  const { fetchMock, state } = createFetchMock({
    hang: ["lrc.red"],
    lrclib: { title: "Budget Track", artist: "Budget Artist", line: "Budget line" }
  });
  await withEnv({
    LYRICS_FANOUT_BUDGET_MS: 80,
    LYRICS_NO_RESULT_BUDGET_MS: 400,
    LYRICS_PROVIDER_TIMEOUT_MS: 2000,
    LYRICS_METADATA_WAIT_MS: 100
  }, async () => {
    const startedAt = Date.now();
    const { payload } = await callLyrics(
      "/api/lyrics?track=Budget%20Track&artist=Budget%20Artist&prefer=word", fetchMock);
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 1200, `expected fan-out budget cutoff, took ${elapsed}ms`);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "lrclib");
    assert.ok(state.aborted.includes("lrc.red"));
    assert.equal(payload.providerStatuses.find(item => item.provider === "lrc-red").status, "cancelled");
  });
});

test("no-result lookups stop at the extended budget and abort slow providers", async () => {
  const { fetchMock, state } = createFetchMock({
    hang: ["lrclib.net", "lrc.red"]
  });
  await withEnv({
    LYRICS_FANOUT_BUDGET_MS: 40,
    LYRICS_NO_RESULT_BUDGET_MS: 120,
    LYRICS_PROVIDER_TIMEOUT_MS: 2000,
    LYRICS_FALLBACK_TIMEOUT_MS: 200,
    LYRICS_METADATA_WAIT_MS: 20
  }, async () => {
    const startedAt = Date.now();
    const { payload } = await callLyrics(
      "/api/lyrics?track=Missing%20Track&artist=Missing%20Artist&prefer=word", fetchMock);
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 1200, `expected extended budget cutoff, took ${elapsed}ms`);
    assert.equal(payload.found, false);
    assert.ok(state.aborted.includes("lrclib.net"));
    assert.ok(state.aborted.includes("lrc.red"));
    const popcatStatus = payload.providerStatuses.find(item => item.provider === "popcat");
    assert.equal(popcatStatus.fallback, true);
    assert.equal(popcatStatus.status, "no_lyrics");
  });
});

test("popcat fallback is used when every provider settles without a match", async () => {
  const { fetchMock } = createFetchMock({
    popcat: { title: "Fallback Track", artist: "Fallback Artist", lyrics: "Fallback line one\nFallback line two" }
  });
  await withEnv({
    LYRICS_FANOUT_BUDGET_MS: 500,
    LYRICS_NO_RESULT_BUDGET_MS: 1000,
    LYRICS_PROVIDER_TIMEOUT_MS: 1000,
    LYRICS_FALLBACK_TIMEOUT_MS: 500,
    LYRICS_METADATA_WAIT_MS: 20
  }, async () => {
    const { payload } = await callLyrics(
      "/api/lyrics?track=Fallback%20Track&artist=Fallback%20Artist&prefer=plain", fetchMock);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "popcat");
    assert.match(payload.lyrics.plainLyrics, /Fallback line one/);
    const popcatStatus = payload.providerStatuses.find(item => item.provider === "popcat");
    assert.equal(popcatStatus.fallback, true);
    assert.equal(popcatStatus.status, "available");
  });
});

test("explicit provider searches receive an overall provider-chain timeout", async () => {
  const { fetchMock, state } = createFetchMock({ hang: ["api.lyrics.ovh"] });
  await withEnv({
    LYRICS_PROVIDER_TIMEOUT_MS: 60,
    LYRICS_FANOUT_BUDGET_MS: 40,
    LYRICS_NO_RESULT_BUDGET_MS: 40,
    LYRICS_METADATA_WAIT_MS: 10
  }, async () => {
    const startedAt = Date.now();
    const { payload } = await callLyrics(
      "/api/lyrics?track=Slow%20Track&artist=Slow%20Artist&provider=lyricsovh", fetchMock);
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 1000, `expected provider timeout around 60ms, took ${elapsed}ms`);
    assert.equal(payload.found, false);
    assert.ok(state.aborted.includes("api.lyrics.ovh"));
    assert.equal(payload.providerStatuses.length, 1);
    assert.equal(payload.providerStatuses[0].provider, "lyricsovh");
    assert.equal(payload.providerStatuses[0].status, "timeout");
    assert.match(payload.providerStatuses[0].detail, /timed out/i);
  });
});

test("slow iTunes metadata does not delay the lyrics response", async () => {
  const { fetchMock } = createFetchMock({
    lrcRed: {
      title: "Metadata Track", artist: "Metadata Artist",
      lrc: "[00:01.00]Fast lyric line\n[00:02.00]Fast lyric line two"
    },
    itunesDelayMs: 250,
    itunesResults: [{ wrapperType: "track", kind: "song", trackId: 9, trackName: "Metadata Track", artistName: "Metadata Artist" }]
  });
  await withEnv({
    LYRICS_FANOUT_BUDGET_MS: 1500,
    LYRICS_NO_RESULT_BUDGET_MS: 3000,
    LYRICS_PROVIDER_TIMEOUT_MS: 3000,
    LYRICS_METADATA_WAIT_MS: 25
  }, async () => {
    const startedAt = Date.now();
    const { payload } = await callLyrics(
      "/api/lyrics?track=Metadata%20Track&artist=Metadata%20Artist&prefer=word", fetchMock);
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 250, `expected response before slow metadata resolves, took ${elapsed}ms`);
    assert.equal(payload.found, true);
    assert.equal(payload.lyrics.provider, "lrc-red");
    assert.equal(payload.lyrics.metadata, null);
    // Let the background metadata lookup settle before removing the fetch mock.
    await new Promise(resolve => setTimeout(resolve, 300));
  });
});

test("fast iTunes metadata is still included in the lyrics response", async () => {
  const { fetchMock } = createFetchMock({
    lrcRed: {
      title: "Metadata Track", artist: "Metadata Artist",
      lrc: "[00:01.00]Fast lyric line\n[00:02.00]Fast lyric line two"
    },
    itunesResults: [{ wrapperType: "track", kind: "song", trackId: 9, trackName: "Metadata Track", artistName: "Metadata Artist" }]
  });
  const { payload } = await callLyrics(
    "/api/lyrics?track=Metadata%20Track&artist=Metadata%20Artist&prefer=word", fetchMock);
  assert.equal(payload.found, true);
  assert.equal(payload.lyrics.metadata.trackId, 9);
  assert.equal(payload.lyrics.metadata.track, "Metadata Track");
});
