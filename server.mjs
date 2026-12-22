import { createServer as createHttpServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import cacheHandler from "./api/cache.js";
import lyricsHandler from "./api/index.js";
import { closeDatabaseClient, resolveDatabaseConfig } from "./api/database.js";

const ROOT = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST = join(ROOT, "dist");
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const GZIP_CACHE_LIMIT = 64;

// Mirrors the rewrites in vercel.json so the self-hosted server, Vite's proxy
// target and the Vercel deployment all route requests the same way.
const API_ROUTES = [
  { matches: pathname => pathname === "/api/music/top", handler: cacheHandler },
  { matches: pathname => pathname === "/api/lyrics", handler: cacheHandler },
  { matches: pathname => pathname === "/api/community-lyrics" || pathname.startsWith("/api/community-lyrics/"), handler: cacheHandler },
  { matches: pathname => pathname === "/api/auth" || pathname.startsWith("/api/auth/"), handler: cacheHandler },
  { matches: pathname => pathname === "/api/search", handler: cacheHandler },
  { matches: pathname => pathname === "/api/music" || pathname.startsWith("/api/music/"), handler: lyricsHandler },
  { matches: pathname => pathname === "/api/metadata", handler: lyricsHandler },
  { matches: pathname => pathname === "/api/health", handler: lyricsHandler },
  { matches: pathname => pathname === "/api" || pathname === "/api/", handler: lyricsHandler },
  { matches: pathname => pathname === "/lyrics", handler: cacheHandler },
  { matches: pathname => pathname === "/search", handler: cacheHandler },
  { matches: pathname => pathname === "/health", handler: lyricsHandler }
];

export function resolveApiHandler(pathname) {
  for (const route of API_ROUTES) {
    if (route.matches(pathname)) return route.handler;
  }
  return null;
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm"
};

const COMPRESSIBLE_TYPES = new Set([
  "text/html; charset=utf-8",
  "text/javascript; charset=utf-8",
  "text/css; charset=utf-8",
  "application/json; charset=utf-8",
  "image/svg+xml",
  "text/plain; charset=utf-8",
  "application/xml"
]);

const ASSET_EXTENSIONS = new Set(Object.keys(MIME_TYPES));

export function loadEnvFile(envPath = join(ROOT, ".env")) {
  if (!existsSync(envPath)) return false;
  if (typeof process.loadEnvFile === "function") {
    try {
      process.loadEnvFile(envPath);
      return true;
    } catch (error) {
      console.warn(`Could not load ${envPath}: ${error.message}`);
      return false;
    }
  }
  // Node 20.0-20.11 fallback for environments without process.loadEnvFile.
  try {
    for (const line of readFileSync(envPath, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
      if (!match) continue;
      const [, key, rawValue] = match;
      let value = rawValue.trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
    return true;
  } catch (error) {
    console.warn(`Could not load ${envPath}: ${error.message}`);
    return false;
  }
}

function sendJson(res, status, payload, headers = {}) {
  if (res.headersSent || res.writableEnded) {
    res.end();
    return;
  }
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": body.length,
    ...headers
  });
  res.end(body);
}

function sendText(res, status, message, headers = {}) {
  if (res.headersSent || res.writableEnded) {
    res.end();
    return;
  }
  const body = Buffer.from(message, "utf8");
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": body.length,
    ...headers
  });
  res.end(body);
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const method = (req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return Promise.resolve();
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on("data", chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        const error = new Error("payload_too_large");
        error.statusCode = 413;
        fail(error);
        // Keep draining so the client can receive the response.
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) {
        settled = true;
        resolvePromise();
        return;
      }
      const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      if (contentType !== "application/json") {
        settled = true;
        resolvePromise();
        return;
      }
      try {
        req.body = JSON.parse(raw);
        settled = true;
        resolvePromise();
      } catch {
        const error = new Error("invalid_json");
        error.statusCode = 400;
        fail(error);
      }
    });
    req.on("error", error => fail(error));
  });
}

function safeStat(filePath) {
  try {
    return statSync(filePath);
  } catch {
    return null;
  }
}

function createStaticHandler(distDir) {
  const gzipCache = new Map();

  function sendFile(req, res, filePath, stat, cacheControl) {
    const type = MIME_TYPES[extname(filePath).toLowerCase()] || "application/octet-stream";
    const headers = {
      "content-type": type,
      "cache-control": cacheControl,
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin"
    };
    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    let body;
    if (COMPRESSIBLE_TYPES.has(type) && stat.size > 1024 && acceptEncoding.includes("gzip")) {
      const key = `${filePath}:${stat.mtimeMs}:${stat.size}`;
      body = gzipCache.get(key);
      if (!body) {
        body = gzipSync(readFileSync(filePath));
        if (gzipCache.size >= GZIP_CACHE_LIMIT) gzipCache.clear();
        gzipCache.set(key, body);
      }
      headers["content-encoding"] = "gzip";
      headers.vary = "accept-encoding";
    } else {
      body = readFileSync(filePath);
    }
    headers["content-length"] = body.length;
    res.writeHead(200, headers);
    if (req.method === "HEAD") res.end();
    else res.end(body);
  }

  return function serveStatic(req, res, url) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Method not allowed\n", { allow: "GET, HEAD" });
      return;
    }
    const indexFile = join(distDir, "index.html");
    if (!safeStat(indexFile)?.isFile()) {
      sendText(res, 503,
        "Frontend build not found. Run \"npm run build\" first, or use \"npm run dev\" for the Vite dev server.\n" +
        "The API is still available under /api.\n");
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendText(res, 400, "Bad request\n");
      return;
    }
    if (pathname.includes("\0")) {
      sendText(res, 400, "Bad request\n");
      return;
    }
    let target = resolve(distDir, "." + pathname);
    const insideDist = target === distDir || target.startsWith(distDir + sep);
    if (!insideDist) {
      sendText(res, 403, "Forbidden\n");
      return;
    }
    let stat = safeStat(target);
    if (stat?.isDirectory()) {
      target = join(target, "index.html");
      stat = safeStat(target);
    }
    if (!stat?.isFile()) {
      // Missing files with known asset extensions (for example a stale hashed
      // bundle) should 404 instead of returning the SPA shell.
      if (ASSET_EXTENSIONS.has(extname(pathname).toLowerCase())) {
        sendText(res, 404, "Not found\n");
        return;
      }
      target = indexFile;
      stat = safeStat(target);
    }
    const relative = target.slice(distDir.length).replace(/^[\\/]+/, "").split(sep).join("/");
    const cacheControl = relative === "index.html"
      ? "no-cache"
      : relative.startsWith("assets/")
        ? "public, max-age=31536000, immutable"
        : "public, max-age=300";
    sendFile(req, res, target, stat, cacheControl);
  };
}

/**
 * Create the HTTP server without listening. Exposed for tests and embedding.
 */
export function createAppServer(options = {}) {
  const distDir = resolve(options.distDir || DEFAULT_DIST);
  const logRequests = options.logRequests !== false;
  const serveStatic = createStaticHandler(distDir);

  return createHttpServer(async (req, res) => {
    const started = performance.now();
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      sendText(res, 400, "Bad request\n");
      return;
    }
    const handler = resolveApiHandler(url.pathname);
    if (handler) {
      if (!req.headers["x-forwarded-proto"]) {
        req.headers["x-forwarded-proto"] = req.socket?.encrypted ? "https" : "http";
      }
      try {
        await readJsonBody(req);
        await handler(req, res);
      } catch (error) {
        if (error?.statusCode === 413) {
          sendJson(res, 413, { error: "payload_too_large", message: "Request body exceeds 2 MiB." });
        } else if (error?.statusCode === 400) {
          sendJson(res, 400, { error: "invalid_json", message: "Request body must be valid JSON." });
        } else {
          console.error("Adi Lyrics request failed:", error);
          sendJson(res, 500, { error: "internal_error", message: "The server encountered an unexpected error." });
        }
      }
      if (logRequests && !options.silent) {
        res.once("finish", () => {
          const ms = Math.round(performance.now() - started);
          console.log(`${req.method} ${url.pathname}${url.search} -> ${res.statusCode} (${ms} ms)`);
        });
      }
      return;
    }
    try {
      serveStatic(req, res, url);
    } catch (error) {
      console.error("Static file request failed:", error);
      sendText(res, 500, "Internal server error\n");
    }
  });
}

export function startServer(options = {}) {
  if (options.loadEnv !== false) loadEnvFile();
  const port = Number(options.port ?? process.env.PORT ?? 3000);
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const server = createAppServer(options);
  server.listen(port, host, () => {
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    console.log(`Adi Lyrics listening on http://localhost:${actualPort}`);
    const database = resolveDatabaseConfig();
    if (!database) {
      console.log("Storage: disabled (set TURSO_DATABASE_URL in .env to enable caching and community lyrics)");
    } else {
      console.log(`Storage: ${database.local ? "local SQLite" : "Turso"} (${database.url})`);
    }
  });
  server.once("error", error => {
    console.error(`Could not start server: ${error.message}`);
    process.exitCode = 1;
  });
  const shutdown = () => {
    server.close(() => {
      closeDatabaseClient();
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return server;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMainModule()) startServer();
