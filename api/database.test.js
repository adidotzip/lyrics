import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { closeDatabaseClient, getDatabaseClient, resolveDatabaseConfig } from "./database.js";

function restoreEnv(key, value) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test("database config supports legacy T, explicit remote URLs and tokenless local files", () => {
  assert.equal(resolveDatabaseConfig({}), null);
  assert.deepEqual(resolveDatabaseConfig({ T: "legacy-token" }), {
    url: "libsql://lyrics-adidotzip.aws-ap-south-1.turso.io",
    authToken: "legacy-token",
    local: false
  });
  assert.deepEqual(resolveDatabaseConfig({ TURSO_DATABASE_URL: "file:./data/test.db" }), {
    url: "file:./data/test.db",
    authToken: undefined,
    local: true
  });
  assert.deepEqual(resolveDatabaseConfig({ TURSO_DATABASE_URL: "libsql://example.turso.io", TURSO_AUTH_TOKEN: "token" }), {
    url: "libsql://example.turso.io",
    authToken: "token",
    local: false
  });
  assert.deepEqual(resolveDatabaseConfig({ TURSO_URL: "libsql://example.turso.io", T: "token" }), {
    url: "libsql://example.turso.io",
    authToken: "token",
    local: false
  });
  assert.deepEqual(resolveDatabaseConfig({ TURSO_DATABASE_URL: "file:./data/local.db", T: "ignored-token" }), {
    url: "file:./data/local.db",
    authToken: undefined,
    local: true
  });
  assert.equal(resolveDatabaseConfig({ TURSO_DATABASE_URL: "libsql://example.turso.io" }), null);
});

test("tokenless local file databases create parent directories and run queries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "adi-lyrics-db-"));
  const dbPath = join(dir, "nested", "store", "test.db");
  const saved = {
    url: process.env.TURSO_DATABASE_URL,
    token: process.env.TURSO_AUTH_TOKEN,
    legacy: process.env.T,
    legacyUrl: process.env.TURSO_URL
  };
  delete process.env.TURSO_AUTH_TOKEN;
  delete process.env.T;
  delete process.env.TURSO_URL;
  process.env.TURSO_DATABASE_URL = pathToFileURL(dbPath).href;
  try {
    const client = getDatabaseClient();
    assert.ok(client);
    await client.execute("CREATE TABLE smoke (value TEXT NOT NULL)");
    await client.execute({ sql: "INSERT INTO smoke (value) VALUES (?)", args: ["local"] });
    const result = await client.execute("SELECT value FROM smoke");
    assert.equal(result.rows[0].value, "local");
    assert.equal(existsSync(dbPath), true);
  } finally {
    closeDatabaseClient();
    restoreEnv("TURSO_DATABASE_URL", saved.url);
    restoreEnv("TURSO_AUTH_TOKEN", saved.token);
    restoreEnv("T", saved.legacy);
    restoreEnv("TURSO_URL", saved.legacyUrl);
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // Windows can keep the SQLite file handle alive briefly after close.
    }
  }
});
