import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import lyricsHandler from "./index.js";
import { getDatabaseClient as database } from "./database.js";
import { validateCommunityLyrics } from "../src/lib/community-lyrics.js";

const ADI_DISCORD_ID = "1165042827928019005";
let schemaPromise;
let communitySchemaPromise;

function reviewerDiscordIds() {
  const configured = String(process.env.REVIEWER_DISCORD_IDS || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  return new Set(configured.length ? configured : [ADI_DISCORD_ID]);
}

function isReviewerDiscordId(id) {
  return Boolean(id) && reviewerDiscordIds().has(String(id));
}

async function ensureSchema(db) {
  if (!schemaPromise) {
    schemaPromise = Promise.all([
      db.execute(`CREATE TABLE IF NOT EXISTS lyrics_cache (
        cache_key TEXT PRIMARY KEY,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`),
      db.execute(`CREATE TABLE IF NOT EXISTS music_chart_cache (
        cache_key TEXT PRIMARY KEY,
        response_json TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`)
    ]).catch(error => {
      schemaPromise = null;
      throw error;
    });
  }
  await schemaPromise;
}

function normalized(value) {
  return String(value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u0027\u2018\u2019]/g, "")
    .replace(/[’‘\u0027]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function lyricsKey(url) {
  const p = url.searchParams;
  const isrc = String(p.get("isrc") || "").trim().toUpperCase();
  const track = normalized(p.get("track") || p.get("title") || p.get("q"));
  const artist = normalized(p.get("artist"));
  const album = normalized(p.get("album"));
  if (!isrc && !track) return null;
  return ["lyrics", isrc || track, artist, album,
    normalized(p.get("provider")), normalized(p.get("prefer") || "word")].join("|");
}

function chartKey(url) {
  const p = url.searchParams;
  return ["chart", (p.get("type") || "songs").toLowerCase(),
    (p.get("country") || "US").toUpperCase(), p.get("limit") || "25"].join("|");
}

async function readLyrics(db, key) {
  const result = await db.execute({
    sql: "SELECT response_json FROM lyrics_cache WHERE cache_key = ? LIMIT 1",
    args: [key]
  });
  const raw = result.rows?.[0]?.response_json;
  return raw ? JSON.parse(String(raw)) : null;
}

async function writeLyrics(db, key, payload) {
  await db.execute({
    sql: `INSERT INTO lyrics_cache (cache_key, response_json, created_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(cache_key) DO UPDATE SET
        response_json = excluded.response_json, created_at = datetime('now')`,
    args: [key, JSON.stringify(payload)]
  });
}

async function readChart(db, key) {
  const result = await db.execute({
    sql: "SELECT response_json FROM music_chart_cache WHERE cache_key = ? AND expires_at > datetime('now') LIMIT 1",
    args: [key]
  });
  const raw = result.rows?.[0]?.response_json;
  return raw ? JSON.parse(String(raw)) : null;
}

async function writeChart(db, key, payload) {
  await db.execute({
    sql: `INSERT INTO music_chart_cache (cache_key, response_json, expires_at, created_at)
      VALUES (?, ?, datetime('now', '+20 minutes'), datetime('now'))
      ON CONFLICT(cache_key) DO UPDATE SET
        response_json = excluded.response_json,
        expires_at = excluded.expires_at,
        created_at = datetime('now')`,
    args: [key, JSON.stringify(payload)]
  });
}

const DISCORD_SESSION_COOKIE = "adi_lyrics_session";
const DISCORD_STATE_COOKIE = "adi_lyrics_state";
const DISCORD_SESSION_SECONDS = 60 * 60 * 24 * 7;

function discordConfig() {
  const clientId = String(process.env.DISCORD_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.DISCORD_CLIENT_SECRET || "").trim();
  const redirectUri = String(process.env.DISCORD_REDIRECT_URI || "").trim();
  const sessionSecret = String(process.env.DISCORD_SESSION_SECRET || "");
  if (!clientId || !clientSecret || !sessionSecret || sessionSecret.length < 32) return null;
  try {
    const redirect = new URL(redirectUri);
    // HTTPS is required except for loopback HTTP, which lets a local
    // self-hosted instance use Discord sign-in during development.
    const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(redirect.hostname);
    const secure = redirect.protocol === "https:" || (redirect.protocol === "http:" && loopback);
    if (!secure || redirect.pathname !== "/api/auth/discord/callback" ||
        redirect.username || redirect.password || redirect.search || redirect.hash) return null;
  } catch {
    return null;
  }
  return { clientId, clientSecret, redirectUri, sessionSecret };
}

function signedToken(payload, secret) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

function readSignedToken(token, secret) {
  if (typeof token !== "string") return null;
  const [encoded, signature, extra] = token.split(".");
  if (!encoded || !signature || extra !== undefined) return null;
  const expected = createHmac("sha256", secret).update(encoded).digest();
  let actual;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    return payload && Number.isFinite(payload.exp) && payload.exp > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

function readCookie(req, name) {
  const header = String(req.headers?.cookie || "");
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator >= 0 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return "";
}

function discordSession(req, config) {
  const payload = readSignedToken(readCookie(req, DISCORD_SESSION_COOKIE), config.sessionSecret);
  if (!/^\d{15,25}$/.test(payload?.sub || "") ||
      typeof payload?.name !== "string" || !payload.name.trim()) return null;
  return { id: payload.sub, displayName: payload.name, username: payload.username || "", verified: true };
}

function permanentUsername(value) {
  const clean = String(value || "contributor").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9_]/g, "").replace(/^_+|_+$/g, "").slice(0, 24);
  return clean || "contributor";
}

async function getOrCreateCommunityUser(db, discordId, discordUsername) {
  await ensureCommunitySchema(db);
  const isAdi = discordId === ADI_DISCORD_ID;
  if (isAdi) {
    // Reserve @adi for the explicitly configured Discord account, even if another
    // account claimed that name before the reserved identity was introduced.
    const reserved = await db.execute({ sql: "SELECT discord_id FROM community_users WHERE username = 'adi' AND discord_id != ? LIMIT 1", args: [discordId] });
    if (reserved.rows?.[0]?.discord_id) {
      const previousId = String(reserved.rows[0].discord_id);
      await db.execute({ sql: "UPDATE community_users SET username = ? WHERE discord_id = ?", args: ["adi_" + previousId.slice(-5), previousId] });
    }
  }
  const existing = await db.execute({ sql: "SELECT username FROM community_users WHERE discord_id = ? LIMIT 1", args: [discordId] });
  if (existing.rows?.[0]?.username) {
    const username = isAdi ? "adi" : String(existing.rows[0].username);
    await db.execute({ sql: "UPDATE community_users SET username = ?, discord_username = ?, verified = 1 WHERE discord_id = ?", args: [username, discordUsername, discordId] });
    return { username, verified: true };
  }
  let username = isAdi ? "adi" : permanentUsername(discordUsername);
  const collision = await db.execute({ sql: "SELECT discord_id FROM community_users WHERE username = ? LIMIT 1", args: [username] });
  if (collision.rows?.length) username = username.slice(0, 18) + "_" + discordId.slice(-5);
  await db.execute({
    sql: "INSERT INTO community_users (discord_id, username, discord_username, verified) VALUES (?, ?, ?, 1)",
    args: [discordId, username, discordUsername]
  });
  return { username, verified: true };
}

function authCookie(name, value, path, maxAge) {
  return `${name}=${value}; Path=${path}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function isSameOriginRequest(req, config) {
  try {
    const origin = new URL(String(req.headers?.origin || "")).origin;
    const forwardedHost = String(req.headers?.["x-forwarded-host"] || "").split(",")[0].trim();
    const host = forwardedHost || String(req.headers?.host || "").split(",")[0].trim();
    const forwardedProtocol = String(req.headers?.["x-forwarded-proto"] || "").split(",")[0].trim();
    const protocol = forwardedProtocol || "https";
    const expectedOrigin = config ? new URL(config.redirectUri).origin : `${protocol}://${host}`;
    return origin === expectedOrigin;
  } catch {
    return false;
  }
}

function authRedirect(res, config, returnTo, result, additionalCookies = []) {
  const origin = new URL(config.redirectUri).origin;
  let destination;
  try {
    destination = new URL(typeof returnTo === "string" ? returnTo : "/", origin);
    if (destination.origin !== origin || !destination.pathname.startsWith("/")) destination = new URL("/", origin);
  } catch {
    destination = new URL("/", origin);
  }
  destination.searchParams.set("discord", result);
  res.statusCode = 302;
  res.setHeader("cache-control", "no-store");
  res.setHeader("location", destination.toString());
  if (additionalCookies.length) res.setHeader("set-cookie", additionalCookies);
  res.end();
}

function ensureCommunitySchema(db) {
  if (!communitySchemaPromise) {
    communitySchemaPromise = (async () => {
      await db.execute(`CREATE TABLE IF NOT EXISTS community_users (
        discord_id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        discord_username TEXT NOT NULL,
        verified INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
      await db.execute(`CREATE TABLE IF NOT EXISTS community_lyrics (
        id TEXT PRIMARY KEY,
        track_id TEXT,
        track TEXT NOT NULL,
        artist TEXT NOT NULL,
        album TEXT,
        duration REAL,
        plain_lyrics TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'Adi Lyrics',
        status TEXT NOT NULL DEFAULT 'approved',
        contributor_name TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(track_id)
      )`);
      await db.execute(`CREATE TABLE IF NOT EXISTS community_lyrics_submissions (
        submission_id TEXT PRIMARY KEY,
        track_id TEXT,
        track TEXT NOT NULL,
        artist TEXT NOT NULL,
        album TEXT,
        duration REAL,
        plain_lyrics TEXT NOT NULL,
        contributor_name TEXT,
        contributor_user_id TEXT,
        contributor_verified INTEGER NOT NULL DEFAULT 0,
        confidence REAL NOT NULL DEFAULT 0,
        matched_sources TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        reviewed_at TEXT,
        reviewed_by TEXT
      )`);
      const columns = await db.execute("PRAGMA table_info(community_lyrics)");
      if (!columns.rows?.some(column => String(column.name) === "contributor_name")) {
        await db.execute("ALTER TABLE community_lyrics ADD COLUMN contributor_name TEXT");
      }
      if (!columns.rows?.some(column => String(column.name) === "contributor_user_id")) {
        await db.execute("ALTER TABLE community_lyrics ADD COLUMN contributor_user_id TEXT");
      }
      if (!columns.rows?.some(column => String(column.name) === "contributor_verified")) {
        await db.execute("ALTER TABLE community_lyrics ADD COLUMN contributor_verified INTEGER NOT NULL DEFAULT 0");
      }
      if (!columns.rows?.some(column => String(column.name) === "confidence")) {
        await db.execute("ALTER TABLE community_lyrics ADD COLUMN confidence REAL NOT NULL DEFAULT 1");
      }
      if (!columns.rows?.some(column => String(column.name) === "matched_sources")) {
        await db.execute("ALTER TABLE community_lyrics ADD COLUMN matched_sources TEXT NOT NULL DEFAULT '[]'");
      }
    })().catch(error => {
      communitySchemaPromise = null;
      throw error;
    });
  }
  return communitySchemaPromise;
}

function normalizeLyricsForMatch(value) {
  return String(value || "")
    .replace(/^\uFEFF/, "")
    .replace(/^\s*\[(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]\s*/gm, "")
    .replace(/\[(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, "")
    .replace(/^\s*\[(?:ti|ar|al|by|re|ve|length|offset):[^\]]*\]\s*/gim, "")
    .replace(/^\s*\[(?:verse|chorus|bridge|intro|outro|pre-chorus|post-chorus)(?:\s+\d+)?\]\s*$/gim, "")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘']/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
}

function tokenEditSimilarity(left, right) {
  const a = normalizeLyricsForMatch(left).split(" ").filter(Boolean);
  const b = normalizeLyricsForMatch(right).split(" ").filter(Boolean);
  if (!a.length || !b.length) return 0;
  if (a.length > 3000 || b.length > 3000) {
    const counts = new Map();
    for (const token of a) counts.set(token, (counts.get(token) || 0) + 1);
    let overlap = 0;
    for (const token of b) { const count = counts.get(token) || 0; if (count > 0) { overlap += 1; counts.set(token, count - 1); } }
    return Math.max(0, Math.min(1, (2 * overlap) / (a.length + b.length)));
  }
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, substitution);
    }
    previous = current;
  }
  return Math.max(0, 1 - previous[b.length] / Math.max(a.length, b.length));
}

export function lyricsSimilarity(left, right) {
  return Math.round(tokenEditSimilarity(left, right) * 10000) / 10000;
}
async function compareWithLyricsSources({ track, artist, album, duration, lyrics }) {
  const params = new URLSearchParams({ track, artist, prefer: "plain" });
  if (album) params.set("album", album);
  if (duration) params.set("duration", String(duration));
  const response = { statusCode: 200, body: "", setHeader() {}, end(body) { this.body = String(body || ""); } };
  try {
    await lyricsHandler({ method: "GET", url: `/api/lyrics?${params.toString()}`, headers: {} }, response);
    const payload = JSON.parse(response.body || "{}");
    const providers = [...new Set((Array.isArray(payload.sources) ? payload.sources : [])
      .filter(value => typeof value === "string" && value && value !== "adi-lyrics"))].slice(0, 3);
    const checks = await Promise.all(providers.map(async provider => {
      const sourceParams = new URLSearchParams({ track, artist, provider, prefer: "plain" });
      if (album) sourceParams.set("album", album);
      if (duration) sourceParams.set("duration", String(duration));
      const sourceResponse = { statusCode: 200, body: "", setHeader() {}, end(body) { this.body = String(body || ""); } };
      try {
        await lyricsHandler({ method: "GET", url: `/api/lyrics?${sourceParams.toString()}`, headers: {} }, sourceResponse);
        const sourcePayload = JSON.parse(sourceResponse.body || "{}");
        const sourceLyrics = sourcePayload.lyrics?.plainLyrics || sourcePayload.best?.plainLyrics ||
          sourcePayload.lyrics?.syncedLyrics || sourcePayload.best?.syncedLyrics || "";
        if (!sourcePayload.found || !sourceLyrics) return null;
        return { provider, confidence: lyricsSimilarity(lyrics, sourceLyrics) };
      } catch {
        return null;
      }
    }));
    const matches = checks.filter(Boolean);
    if (!matches.length) return { confidence: 0, matches: [] };
    const ranked = matches.map(match => ({ provider: match.provider, confidence: Math.max(0, Math.min(1, Number(match.confidence) || 0)) })).sort((a, b) => b.confidence - a.confidence);
    const strongest = ranked.slice(0, 2);
    const confidence = strongest.reduce((sum, match) => sum + match.confidence, 0) / strongest.length;
    return {
      confidence: Math.round(confidence * 100) / 100,
      matches: ranked.map(match => ({ provider: match.provider, confidence: Math.round(match.confidence * 100) / 100 }))
    };
  } catch (error) {
    console.warn("Community lyrics source comparison failed:", error?.message || "unknown error");
    return { confidence: 0, matches: [] };
  }
}

function send(res, status, payload, headers = {}) {
  res.statusCode = status;
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET, OPTIONS");
  res.setHeader("access-control-allow-headers", "content-type");
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "public, max-age=60, stale-while-revalidate=300");
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(JSON.stringify(payload, null, 2));
}

export default async function handler(req, res) {
  const url = new URL(req.url, "https://lyrics.adi.rest");
  if (req.method === "OPTIONS" && ["/api/lyrics", "/lyrics", "/api/search", "/search"].includes(url.pathname)) {
    res.statusCode = 204;
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-methods", "GET, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
    return res.end();
  }
  const authRoute = url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/auth/");
  if (authRoute) {
    const route = url.pathname.replace(/^\/api/, "");
    const config = discordConfig();
    if (route === "/auth/session" && req.method === "GET") {
      const session = config ? discordSession(req, config) : null;
      let user = null;
      if (session) {
        let profile = { username: session.id === ADI_DISCORD_ID ? "adi" : session.username || permanentUsername(session.displayName), verified: true };
        const db = database();
        if (db) profile = await getOrCreateCommunityUser(db, session.id, session.displayName);
        user = { displayName: session.displayName, username: profile.username, verified: true };
      }
      return send(res, 200, {
        configured: Boolean(config),
        authenticated: Boolean(session),
        user: user ? { ...user, isReviewer: isReviewerDiscordId(session?.id) } : null
      }, { "cache-control": "no-store" });
    }
    if (route === "/auth/logout" && req.method === "POST") {
      if (config && !isSameOriginRequest(req, config)) {
        return send(res, 403, { error: "invalid_origin" }, { "cache-control": "no-store" });
      }
      return send(res, 200, { ok: true }, {
        "cache-control": "no-store",
        "set-cookie": authCookie(DISCORD_SESSION_COOKIE, "", "/", 0)
      });
    }
    if (route === "/auth/discord" && req.method === "GET") {
      if (!config) {
        return send(res, 503, {
          error: "discord_auth_unavailable",
          message: "Discord sign-in is not configured for this deployment."
        }, { "cache-control": "no-store" });
      }
      const origin = new URL(config.redirectUri).origin;
      let returnTo = url.searchParams.get("return_to") || "/";
      try {
        const destination = new URL(returnTo, origin);
        returnTo = destination.origin === origin
          ? `${destination.pathname}${destination.search}${destination.hash}`
          : "/";
      } catch {
        returnTo = "/";
      }
      const state = randomBytes(32).toString("base64url");
      const stateToken = signedToken({ state, returnTo, exp: Date.now() + 10 * 60 * 1000 }, config.sessionSecret);
      const authorization = new URL("https://discord.com/oauth2/authorize");
      authorization.searchParams.set("client_id", config.clientId);
      authorization.searchParams.set("response_type", "code");
      authorization.searchParams.set("redirect_uri", config.redirectUri);
      authorization.searchParams.set("scope", "identify");
      authorization.searchParams.set("state", state);
      res.statusCode = 302;
      res.setHeader("cache-control", "no-store");
      res.setHeader("location", authorization.toString());
      res.setHeader("set-cookie", authCookie(DISCORD_STATE_COOKIE, stateToken, "/api/auth/discord/callback", 600));
      return res.end();
    }
    if (route === "/auth/discord/callback" && req.method === "GET") {
      const stateToken = config
        ? readSignedToken(readCookie(req, DISCORD_STATE_COOKIE), config.sessionSecret)
        : null;
      const clearState = authCookie(DISCORD_STATE_COOKIE, "", "/api/auth/discord/callback", 0);
      const returnTo = stateToken?.returnTo || "/";
      if (!config) {
        return send(res, 503, {
          error: "discord_auth_unavailable",
          message: "Discord sign-in is not configured for this deployment."
        }, { "cache-control": "no-store", "set-cookie": clearState });
      }
      if (url.searchParams.get("error")) return authRedirect(res, config, returnTo, "denied", [clearState]);
      const state = url.searchParams.get("state") || "";
      const code = url.searchParams.get("code") || "";
      if (!stateToken?.state || stateToken.state !== state || !code) {
        return authRedirect(res, config, returnTo, "invalid_state", [clearState]);
      }

      try {
        const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            grant_type: "authorization_code",
            code,
            redirect_uri: config.redirectUri
          }),
          signal: AbortSignal.timeout(10000)
        });
        if (!tokenResponse.ok) {
          console.warn("Discord OAuth token exchange failed with status", tokenResponse.status);
          return authRedirect(res, config, returnTo, "sign_in_failed", [clearState]);
        }
        const tokenPayload = await tokenResponse.json();
        if (typeof tokenPayload?.access_token !== "string") {
          return authRedirect(res, config, returnTo, "sign_in_failed", [clearState]);
        }
        const profileResponse = await fetch("https://discord.com/api/users/@me", {
          headers: { authorization: `Bearer ${tokenPayload.access_token}` },
          signal: AbortSignal.timeout(10000)
        });
        if (!profileResponse.ok) {
          console.warn("Discord profile request failed with status", profileResponse.status);
          return authRedirect(res, config, returnTo, "sign_in_failed", [clearState]);
        }
        const profile = await profileResponse.json();
        const id = typeof profile?.id === "string" ? profile.id : "";
        const discordUsername = typeof profile?.username === "string" ? profile.username.trim() : "";
        const displayName = typeof profile?.global_name === "string" && profile.global_name.trim()
          ? profile.global_name.trim()
          : discordUsername;
        if (!/^\d{15,25}$/.test(id) || !displayName) {
          return authRedirect(res, config, returnTo, "sign_in_failed", [clearState]);
        }
        const db = database();
        const communityUser = db
          ? await getOrCreateCommunityUser(db, id, discordUsername || displayName)
          : { username: id === ADI_DISCORD_ID ? "adi" : permanentUsername(discordUsername || displayName), verified: true };
        const sessionToken = signedToken({
          sub: id,
          name: displayName.slice(0, 64),
          username: communityUser.username,
          exp: Date.now() + DISCORD_SESSION_SECONDS * 1000
        }, config.sessionSecret);
        return authRedirect(res, config, returnTo, "connected", [
          authCookie(DISCORD_SESSION_COOKIE, sessionToken, "/", DISCORD_SESSION_SECONDS),
          clearState
        ]);
      } catch (error) {
        console.warn("Discord OAuth request failed:", error?.message || "unknown error");
        return authRedirect(res, config, returnTo, "sign_in_failed", [clearState]);
      }
    }
    return send(res, 404, { error: "not_found" }, { "cache-control": "no-store" });
  }

  const isCommunityLyrics = ["/api/community-lyrics", "/community-lyrics"].includes(url.pathname);
  if (req.method === "POST" && isCommunityLyrics) {
    const config = discordConfig();
    const session = config ? discordSession(req, config) : null;
    if (!isSameOriginRequest(req, config)) {
      return send(res, 403, {
        error: "invalid_origin",
        message: "Submit lyrics from the Adi Lyrics site."
      }, { "cache-control": "no-store" });
    }
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const track = String(body.track || "").trim();
    const artist = String(body.artist || "").trim();
    const album = String(body.album || "").trim();
    const trackId = String(body.trackId || "").trim();
    const durationValue = Number(body.duration);
    const duration = Number.isFinite(durationValue) && durationValue > 0 && durationValue <= 86400 ? durationValue : null;
    let contributorName = session?.username || "";
    const validation = validateCommunityLyrics(body.lyrics);
    const safeMetadata = value => value.length > 0 && value.length <= 200 &&
      !/[<>\u0000-\u001F\u007F]/.test(value) && !/\b(?:https?|ftp|file|data|javascript|mailto):|\bwww\./i.test(value);
    if (!safeMetadata(track) || !safeMetadata(artist) || (album && !safeMetadata(album)) ||
        (trackId && !/^[a-zA-Z0-9_-]{1,80}$/.test(trackId)) ||
        contributorName.length > 60 ||
        /[<>\u0000-\u001F\u007F]/.test(contributorName) ||
        /\b(?:https?|ftp|file|data|javascript|mailto):|\bwww\./i.test(contributorName) ||
        !validation.valid) {
      return send(res, 400, {
        error: "invalid_submission",
        message: !validation.valid ? validation.message : "The song or contributor information is invalid. Check it and try again."
      }, { "cache-control": "no-store" });
    }
    const lyrics = validation.lyrics;
    // Fail fast when storage is disabled instead of fanning out to providers
    // for a submission that can never be saved.
    let db;
    try {
      db = database();
    } catch (error) {
      console.error("Community lyrics storage unavailable:", error?.message || "unknown error");
      db = null;
    }
    if (!db) {
      return send(res, 503, { error: "storage_unavailable", message: "Community submissions are temporarily unavailable." }, { "cache-control": "no-store" });
    }
    const comparison = await compareWithLyricsSources({ track, artist, album, duration, lyrics });
    const confidence = comparison.confidence;
    const strongMatches = comparison.matches.filter(match => match.confidence >= 0.94).length;
    const autoAccepted = confidence >= 0.96 && strongMatches >= 2;
    const submissionStatus = autoAccepted ? "approved" : "pending";
    try {
      await ensureSchema(db);
      await ensureCommunitySchema(db);
      const communityUser = session ? await getOrCreateCommunityUser(db, session.id, session.displayName) : null;
      contributorName = communityUser?.username || contributorName;
      const id = trackId || [track, artist, album].map(normalized).join("|");
      const submissionId = randomBytes(18).toString("base64url");
      const matchedSources = comparison.matches.map(match => match.provider);
      await db.execute({
        sql: `INSERT INTO community_lyrics_submissions
          (submission_id, track_id, track, artist, album, duration, plain_lyrics, contributor_name,
           contributor_user_id, contributor_verified, confidence, matched_sources, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [submissionId, trackId || null, track, artist, album || null, duration, lyrics,
          contributorName || null, session?.id || null, session ? 1 : 0, confidence,
          JSON.stringify(matchedSources), submissionStatus]
      });
      if (autoAccepted) {
        await db.execute({
          sql: `INSERT INTO community_lyrics
            (id, track_id, track, artist, album, duration, plain_lyrics, source, status,
             contributor_name, contributor_user_id, contributor_verified, confidence, matched_sources)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'Adi Lyrics', 'approved', ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET track = excluded.track, artist = excluded.artist,
              album = excluded.album, duration = excluded.duration, plain_lyrics = excluded.plain_lyrics,
              source = 'Adi Lyrics', status = 'approved', contributor_name = excluded.contributor_name,
              contributor_user_id = excluded.contributor_user_id, contributor_verified = excluded.contributor_verified,
              confidence = excluded.confidence, matched_sources = excluded.matched_sources,
              created_at = datetime('now')`,
          args: [id, trackId || null, track, artist, album || null, duration, lyrics,
            contributorName || null, session?.id || null, session ? 1 : 0, confidence, JSON.stringify(matchedSources)]
        });
      }
      return send(res, 201, {
        ok: true,
        status: submissionStatus,
        submissionId,
        confidence,
        matchedSources,
        source: "Adi Lyrics",
        contributorName: contributorName || null,
        contributorVerified: Boolean(session),
        message: autoAccepted
          ? "Lyrics automatically accepted. They matched multiple independent sources."
          : `Lyrics submitted for manual review. Confidence: ${Math.round(confidence * 100)}%.`
      }, { "cache-control": "no-store" });
    } catch (error) {
      console.error("Community lyrics submission failed:", error?.message || "unknown error");
      return send(res, 500, { error: "submission_failed", message: "Could not save these lyrics. Please try again." }, { "cache-control": "no-store" });
    }
  }
  const isReviewRoute = ["/api/community-lyrics/review", "/community-lyrics/review"].includes(url.pathname);
  if (isReviewRoute) {
    const config = discordConfig();
    const session = config ? discordSession(req, config) : null;
    if (!session || !isReviewerDiscordId(session.id)) {
      return send(res, 403, { error: "forbidden", message: "Only configured reviewers can review submissions." }, { "cache-control": "no-store" });
    }
    if (req.method !== "GET" && !isSameOriginRequest(req, config)) {
      return send(res, 403, { error: "invalid_origin" }, { "cache-control": "no-store" });
    }
    const db = database();
    if (!db) return send(res, 503, { error: "storage_unavailable" }, { "cache-control": "no-store" });
    try {
      await ensureCommunitySchema(db);
      if (req.method === "GET") {
        const result = await db.execute({
          sql: "SELECT submission_id, track_id, track, artist, album, duration, plain_lyrics, contributor_name, confidence, matched_sources, created_at FROM community_lyrics_submissions WHERE status = 'pending' ORDER BY created_at ASC LIMIT 100"
        });
        return send(res, 200, { submissions: (result.rows || []).map(row => ({
          ...row,
          confidence: Number(row.confidence || 0),
          matchedSources: JSON.parse(String(row.matched_sources || "[]"))
        })) }, { "cache-control": "no-store" });
      }
      if (req.method === "POST") {
        const contentType = String(req.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase();
        const contentLength = Number(req.headers?.["content-length"] || 0);
        const parsedBodySize = Buffer.byteLength(JSON.stringify(req.body ?? {}));
        if (contentType !== "application/json" || (contentLength && contentLength > 4096) || parsedBodySize > 4096) {
          return send(res, 415, { error: "unsupported_request", message: "Send a small JSON review request." }, { "cache-control": "no-store" });
        }
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
        const submissionId = String(body.submissionId || "");
        const action = String(body.action || "");
        if (!submissionId || !["approve", "reject"].includes(action)) {
          return send(res, 400, { error: "invalid_review_action" }, { "cache-control": "no-store" });
        }
        const found = await db.execute({
          sql: "SELECT * FROM community_lyrics_submissions WHERE submission_id = ? AND status = 'pending' LIMIT 1",
          args: [submissionId]
        });
        const row = found.rows?.[0];
        if (!row) return send(res, 404, { error: "submission_not_found" }, { "cache-control": "no-store" });
        if (action === "approve") {
          const id = String(row.track_id || [row.track, row.artist, row.album].map(normalized).join("|"));
          await db.execute({
            sql: `INSERT INTO community_lyrics
              (id, track_id, track, artist, album, duration, plain_lyrics, source, status,
               contributor_name, contributor_user_id, contributor_verified, confidence, matched_sources)
              VALUES (?, ?, ?, ?, ?, ?, ?, 'Adi Lyrics', 'approved', ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET track = excluded.track, artist = excluded.artist,
                album = excluded.album, duration = excluded.duration, plain_lyrics = excluded.plain_lyrics,
                source = 'Adi Lyrics', status = 'approved', contributor_name = excluded.contributor_name,
                contributor_user_id = excluded.contributor_user_id, contributor_verified = excluded.contributor_verified,
                confidence = excluded.confidence, matched_sources = excluded.matched_sources,
                created_at = datetime('now')`,
            args: [id, row.track_id, row.track, row.artist, row.album, row.duration, row.plain_lyrics,
              row.contributor_name, row.contributor_user_id, row.contributor_verified, row.confidence, row.matched_sources]
          });
        }
        await db.execute({
          sql: "UPDATE community_lyrics_submissions SET status = ?, reviewed_at = datetime('now'), reviewed_by = ? WHERE submission_id = ?",
          args: [action === "approve" ? "approved" : "rejected", session.id, submissionId]
        });
        return send(res, 200, { ok: true, status: action === "approve" ? "approved" : "rejected" }, { "cache-control": "no-store" });
      }
      return send(res, 405, { error: "method_not_allowed" }, { "cache-control": "no-store" });
    } catch (error) {
      console.error("Community lyrics review failed:", error?.message || "unknown error");
      return send(res, 500, { error: "review_failed" }, { "cache-control": "no-store" });
    }
  }

  const isLyrics = ["/api/lyrics", "/lyrics", "/api/search", "/search"].includes(url.pathname);
  const isChart = ["/api/music/top", "/music/top"].includes(url.pathname);
  if (req.method !== "GET" || (!isLyrics && !isChart)) {
    return lyricsHandler(req, res);
  }

  let db = null;
  try {
    db = database();
    if (db) await ensureSchema(db);
  } catch (error) {
    console.warn("Turso cache initialization failed:", error?.message || "unknown error");
    db = null;
  }

  if (db && isLyrics && (!url.searchParams.get("provider") || url.searchParams.get("provider") === "adi-lyrics")) {
    try {
      await ensureCommunitySchema(db);
      const trackId = String(url.searchParams.get("trackId") || "").trim();
      const track = String(url.searchParams.get("track") || url.searchParams.get("title") || url.searchParams.get("q") || "").trim();
      const artist = String(url.searchParams.get("artist") || "").trim();
      const match = trackId
        ? await db.execute({ sql: "SELECT track, artist, album, duration, plain_lyrics, contributor_name, contributor_verified, contributor_user_id FROM community_lyrics WHERE track_id = ? AND status = 'approved' LIMIT 1", args: [trackId] })
        : await db.execute({
            sql: "SELECT track, artist, album, duration, plain_lyrics, contributor_name, contributor_verified, contributor_user_id FROM community_lyrics WHERE lower(track) = lower(?) AND (? = '' OR lower(artist) = lower(?)) AND status = 'approved' LIMIT 1",
            args: [track, artist, artist]
          });
      const row = match.rows?.[0];
      if (row) {
        const storedLyrics = String(row.plain_lyrics);
        const validation = validateCommunityLyrics(storedLyrics);
        const format = validation.valid
          ? validation.isTtml ? "ttml" : validation.isYaml ? "yaml" : validation.isLrc ? "lrc" : "plain"
          : "plain";
        const lyrics = {
          track: String(row.track), artist: String(row.artist), album: row.album ? String(row.album) : null,
          duration: row.duration == null ? (validation.valid ? validation.duration : null) : Number(row.duration),
          plainLyrics: validation.valid ? validation.plainLyrics : storedLyrics,
          syncedLyrics: validation.valid ? validation.syncedLyrics : null,
          ttml: validation.valid ? validation.ttml || null : null,
          format,
          syncLevel: validation.valid ? validation.syncLevel || (validation.isLrc ? "line" : "none") : "none",
          contributorName: String(row.contributor_user_id || "") === ADI_DISCORD_ID
            ? "adi"
            : row.contributor_name ? String(row.contributor_name) : null,
          contributorVerified: Number(row.contributor_verified) === 1 || String(row.contributor_user_id || "") === ADI_DISCORD_ID,
          provider: "adi-lyrics"
        };
        return send(res, 200, { api: "Adi Lyrics", found: true, lyrics, best: lyrics, sources: ["adi-lyrics"] }, { "x-lyrics-cache": "COMMUNITY" });
      }
    } catch (error) {
      console.warn("Community lyrics lookup failed:", error?.message || "unknown error");
    }
  }

  if (db && isLyrics) {
    const key = lyricsKey(url);
    if (key) {
      try {
        const cached = await readLyrics(db, key);
        if (cached?.found && cached?.lyrics) {
          return send(res, 200, { ...cached, cached: true }, { "x-lyrics-cache": "HIT" });
        }
      } catch (error) {
        console.warn("Turso lyrics cache read failed:", error?.message || "unknown error");
      }
    }
  }

  if (db && isChart) {
    const key = chartKey(url);
    try {
      const cached = await readChart(db, key);
      if (cached) return send(res, 200, { ...cached, cached: true }, { "x-music-chart-cache": "HIT" });
    } catch (error) {
      console.warn("Turso chart cache read failed:", error?.message || "unknown error");
    }
  }

  const captured = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(body) { this.body = body; }
  };

  try {
    await lyricsHandler(req, captured);
    res.statusCode = captured.statusCode;
    for (const [name, value] of Object.entries(captured.headers)) res.setHeader(name, value);
    res.setHeader(isLyrics ? "x-lyrics-cache" : "x-music-chart-cache", "MISS");
    res.end(captured.body || "");

    if (!db || captured.statusCode !== 200 || !captured.body) return;
    let payload;
    try { payload = JSON.parse(captured.body); } catch { return; }

    if (isLyrics && payload?.found && payload?.lyrics) {
      const key = lyricsKey(url);
      if (key) {
        try { await writeLyrics(db, key, payload); }
        catch (error) { console.warn("Turso lyrics cache write failed:", error?.message || "unknown error"); }
      }
    } else if (isChart && Array.isArray(payload?.results) && payload.results.length) {
      try { await writeChart(db, chartKey(url), payload); }
      catch (error) { console.warn("Turso chart cache write failed:", error?.message || "unknown error"); }
    }
  } catch (error) {
    console.error("Lyrics cache middleware failed:", error);
    if (!res.headersSent) send(res, 500, { error: "internal_error", message: "The lyrics API encountered an unexpected error." });
  }
}
