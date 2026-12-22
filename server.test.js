import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cacheHandler from "./api/cache.js";
import lyricsHandler from "./api/index.js";
import { createAppServer, loadEnvFile, resolveApiHandler } from "./server.mjs";

async function startFixtureServer() {
  const dir = mkdtempSync(join(tmpdir(), "adi-lyrics-dist-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html><html><body>SPA shell</body></html>");
  writeFileSync(join(dir, "assets", "app.js"), "console.log('asset');\n");
  const server = createAppServer({ distDir: dir, logRequests: false });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    async close() {
      await new Promise(resolve => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

function withoutServerConfigEnv() {
  const keys = [
    "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_REDIRECT_URI",
    "DISCORD_SESSION_SECRET", "REVIEWER_DISCORD_IDS",
    "T", "TURSO_DATABASE_URL", "TURSO_AUTH_TOKEN", "TURSO_URL"
  ];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  return () => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
}

test("server routing mirrors the Vercel rewrites", () => {
  assert.equal(resolveApiHandler("/api/lyrics"), cacheHandler);
  assert.equal(resolveApiHandler("/api/music/top"), cacheHandler);
  assert.equal(resolveApiHandler("/api/music/search"), lyricsHandler);
  assert.equal(resolveApiHandler("/api/community-lyrics"), cacheHandler);
  assert.equal(resolveApiHandler("/api/community-lyrics/review"), cacheHandler);
  assert.equal(resolveApiHandler("/api/auth/discord/callback"), cacheHandler);
  assert.equal(resolveApiHandler("/api/search"), cacheHandler);
  assert.equal(resolveApiHandler("/api/metadata"), lyricsHandler);
  assert.equal(resolveApiHandler("/api/health"), lyricsHandler);
  assert.equal(resolveApiHandler("/api"), lyricsHandler);
  assert.equal(resolveApiHandler("/api/"), lyricsHandler);
  assert.equal(resolveApiHandler("/lyrics"), cacheHandler);
  assert.equal(resolveApiHandler("/search"), cacheHandler);
  assert.equal(resolveApiHandler("/health"), lyricsHandler);
  assert.equal(resolveApiHandler("/lyrics/artist/track"), null);
  assert.equal(resolveApiHandler("/api/unknown"), null);
  assert.equal(resolveApiHandler("/api/community-lyrics-extra"), null);
});

test("self-hosted server serves the SPA, static assets and API routes", async () => {
  const fixture = await startFixtureServer();
  try {
    const index = await fetch(fixture.base + "/lyrics/artist/track");
    assert.equal(index.status, 200);
    assert.match(await index.text(), /SPA shell/);
    assert.equal(index.headers.get("cache-control"), "no-cache");
    assert.equal(index.headers.get("x-content-type-options"), "nosniff");

    const asset = await fetch(fixture.base + "/assets/app.js");
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("content-type"), /^text\/javascript/);
    assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.match(await asset.text(), /console\.log\('asset'\)/);

    const gzipped = await fetch(fixture.base + "/", { headers: { "accept-encoding": "gzip" } });
    assert.equal(gzipped.status, 200);
    assert.match(await gzipped.text(), /SPA shell/);

    const head = await fetch(fixture.base + "/", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    const missingAsset = await fetch(fixture.base + "/assets/missing.js");
    assert.equal(missingAsset.status, 404);

    const traversal = await fetch(fixture.base + "/%2e%2e/package.json");
    assert.notEqual(traversal.status, 200);
    assert.doesNotMatch(await traversal.text(), /"name": "adi-lyrics"/);

    const health = await fetch(fixture.base + "/api/health");
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);

    const apiIndex = await fetch(fixture.base + "/api");
    assert.equal(apiIndex.status, 200);
    assert.equal((await apiIndex.json()).api, "Adi Lyrics");

    const forwarded = await fetch(fixture.base + "/api/lyrics");
    assert.equal(forwarded.status, 400);
    assert.equal((await forwarded.json()).error, "missing_query");

    const alias = await fetch(fixture.base + "/search");
    assert.equal(alias.status, 400);
    assert.equal((await alias.json()).error, "missing_query");

    const unknownApi = await fetch(fixture.base + "/api/unknown");
    assert.equal(unknownApi.status, 200);
    assert.match(await unknownApi.text(), /SPA shell/);

    const methodNotAllowed = await fetch(fixture.base + "/", { method: "POST" });
    assert.equal(methodNotAllowed.status, 405);
  } finally {
    await fixture.close();
  }
});

test("self-hosted server parses JSON bodies and preserves same-origin checks over HTTP", async () => {
  const restore = withoutServerConfigEnv();
  const fixture = await startFixtureServer();
  try {
    const invalidJson = await fetch(fixture.base + "/api/community-lyrics", {
      method: "POST",
      headers: { "content-type": "application/json", origin: fixture.base },
      body: "{not json"
    });
    assert.equal(invalidJson.status, 400);
    assert.equal((await invalidJson.json()).error, "invalid_json");

    const invalidSubmission = await fetch(fixture.base + "/api/community-lyrics", {
      method: "POST",
      headers: { "content-type": "application/json", origin: fixture.base },
      body: JSON.stringify({ track: "Song", artist: "Artist", lyrics: "" })
    });
    assert.equal(invalidSubmission.status, 400);
    assert.equal((await invalidSubmission.json()).error, "invalid_submission");

    const validWithoutStorage = await fetch(fixture.base + "/api/community-lyrics", {
      method: "POST",
      headers: { "content-type": "application/json", origin: fixture.base },
      body: JSON.stringify({ track: "Song", artist: "Artist", lyrics: "First line of the song\nSecond line of the song" })
    });
    assert.equal(validWithoutStorage.status, 503);
    assert.equal((await validWithoutStorage.json()).error, "storage_unavailable");

    const oversized = await fetch(fixture.base + "/api/community-lyrics", {
      method: "POST",
      headers: { "content-type": "application/json", origin: fixture.base },
      body: JSON.stringify({ lyrics: "a".repeat(2 * 1024 * 1024 + 16) })
    });
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).error, "payload_too_large");

    const crossOrigin = await fetch(fixture.base + "/api/community-lyrics", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ track: "Song", artist: "Artist", lyrics: "" })
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json()).error, "invalid_origin");
  } finally {
    await fixture.close();
    restore();
  }
});

test("server reads optional .env files without overriding existing variables", () => {
  const dir = mkdtempSync(join(tmpdir(), "adi-lyrics-env-"));
  const envPath = join(dir, ".env");
  const keys = ["ADI_TEST_ENV_LOADED", "ADI_TEST_ENV_SHELL", "ADI_TEST_ENV_QUOTED"];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  writeFileSync(envPath, [
    "\uFEFF# comment",
    "ADI_TEST_ENV_LOADED=from-file",
    "ADI_TEST_ENV_SHELL=from-file",
    "ADI_TEST_ENV_QUOTED='quoted value'"
  ].join("\n"));
  try {
    delete process.env.ADI_TEST_ENV_LOADED;
    delete process.env.ADI_TEST_ENV_QUOTED;
    process.env.ADI_TEST_ENV_SHELL = "from-shell";
    assert.equal(loadEnvFile(envPath), true);
    assert.equal(process.env.ADI_TEST_ENV_LOADED, "from-file");
    assert.equal(process.env.ADI_TEST_ENV_SHELL, "from-shell");
    assert.equal(process.env.ADI_TEST_ENV_QUOTED, "quoted value");
    assert.equal(loadEnvFile(join(dir, "missing.env")), false);
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
