import { createClient } from "@libsql/client";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The original deployment only sets the `T` auth token, so keep using the
// production Turso database unless an explicit URL overrides it.
const LEGACY_TURSO_URL = "libsql://lyrics-adidotzip.aws-ap-south-1.turso.io";

function envText(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Resolve the database configuration without creating a client.
 * Returns null when no database is configured. A local `file:` database does
 * not need an auth token, which keeps self-hosting dependency-free.
 */
export function resolveDatabaseConfig(env = process.env) {
  const token = envText(env.TURSO_AUTH_TOKEN) || envText(env.T);
  const explicitUrl = envText(env.TURSO_DATABASE_URL) || envText(env.TURSO_URL);
  const url = explicitUrl || (token ? LEGACY_TURSO_URL : "");
  if (!url) return null;
  const local = url.startsWith("file:");
  if (!local && !token) return null;
  return { url, authToken: local ? undefined : token, local };
}

function ensureLocalDirectory(url) {
  let filePath;
  const raw = url.slice("file:".length);
  if (!raw || raw.startsWith(":memory:")) return;
  if (raw.startsWith("//")) {
    try {
      filePath = fileURLToPath(url);
    } catch {
      return;
    }
  } else {
    filePath = resolve(process.cwd(), raw);
  }
  mkdirSync(dirname(filePath), { recursive: true });
}

let cached = { url: "", client: null };

export function getDatabaseClient() {
  const config = resolveDatabaseConfig();
  if (!config) return null;
  if (!cached.client || cached.url !== config.url) {
    if (config.local) ensureLocalDirectory(config.url);
    cached = {
      url: config.url,
      client: createClient({
        url: config.url,
        ...(config.authToken ? { authToken: config.authToken } : {})
      })
    };
  }
  return cached.client;
}

export function closeDatabaseClient() {
  try {
    cached.client?.close();
  } catch {
    // Closing is best-effort; the process is usually exiting anyway.
  }
  cached = { url: "", client: null };
}
