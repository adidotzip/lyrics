import { createClient } from "@libsql/client";
import lyricsHandler from "./index.js";
import { validateCommunityLyrics } from "../src/lib/community-lyrics.js";

const TURSO_URL = "libsql://lyrics-adidotzip.aws-ap-south-1.turso.io";
let client;
let schemaPromise;

function database() {
  if (!process.env.T) return null;
  if (!client) client = createClient({ url: TURSO_URL, authToken: process.env.T });
  return client;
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
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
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

function send(res, status, payload, headers = {}) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "public, max-age=60, stale-while-revalidate=300");
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(JSON.stringify(payload, null, 2));
}

export default async function handler(req, res) {
  const url = new URL(req.url, "https://lyrics.adi.rest");
  const isCommunityLyrics = ["/api/community-lyrics", "/community-lyrics"].includes(url.pathname);
  if (req.method === "POST" && isCommunityLyrics) {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const track = String(body.track || "").trim();
    const artist = String(body.artist || "").trim();
    const album = String(body.album || "").trim();
    const trackId = String(body.trackId || "").trim();
    const durationValue = Number(body.duration);
    const duration = Number.isFinite(durationValue) && durationValue > 0 && durationValue <= 86400 ? durationValue : null;
    const validation = validateCommunityLyrics(body.lyrics);
    const safeMetadata = value => value.length > 0 && value.length <= 200 &&
      !/[<>\u0000-\u001F\u007F]/.test(value) && !/\b(?:https?|ftp|file|data|javascript|mailto):|\bwww\./i.test(value);
    if (!safeMetadata(track) || !safeMetadata(artist) || (album && !safeMetadata(album)) ||
        (trackId && !/^[a-zA-Z0-9_-]{1,80}$/.test(trackId)) || !validation.valid) {
      return send(res, 400, {
        error: "invalid_submission",
        message: !validation.valid ? validation.message : "The song information is invalid. Refresh the song and try again."
      }, { "cache-control": "no-store" });
    }
    const lyrics = validation.lyrics;
    let db;
    try {
      db = database();
      if (!db) return send(res, 503, { error: "storage_unavailable", message: "Community submissions are temporarily unavailable." }, { "cache-control": "no-store" });
      await ensureSchema(db);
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
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(track_id)
      )`);
      const id = trackId || [track, artist, album].map(normalized).join("|");
      await db.execute({
        sql: `INSERT INTO community_lyrics (id, track_id, track, artist, album, duration, plain_lyrics, source)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'Adi Lyrics')
          ON CONFLICT(id) DO UPDATE SET track = excluded.track, artist = excluded.artist,
            album = excluded.album, duration = excluded.duration, plain_lyrics = excluded.plain_lyrics,
            source = 'Adi Lyrics', created_at = datetime('now')`,
        args: [id, trackId || null, track, artist, album || null, duration, lyrics]
      });
      return send(res, 201, { ok: true, source: "Adi Lyrics", message: "Lyrics submitted successfully." }, { "cache-control": "no-store" });
    } catch (error) {
      console.error("Community lyrics submission failed:", error?.message || "unknown error");
      return send(res, 500, { error: "submission_failed", message: "Could not save these lyrics. Please try again." }, { "cache-control": "no-store" });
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
      const trackId = String(url.searchParams.get("trackId") || "").trim();
      const track = String(url.searchParams.get("track") || url.searchParams.get("title") || url.searchParams.get("q") || "").trim();
      const artist = String(url.searchParams.get("artist") || "").trim();
      const match = trackId
        ? await db.execute({ sql: "SELECT track, artist, album, duration, plain_lyrics FROM community_lyrics WHERE track_id = ? LIMIT 1", args: [trackId] })
        : await db.execute({
            sql: "SELECT track, artist, album, duration, plain_lyrics FROM community_lyrics WHERE lower(track) = lower(?) AND (? = '' OR lower(artist) = lower(?)) LIMIT 1",
            args: [track, artist, artist]
          });
      const row = match.rows?.[0];
      if (row) {
        const storedLyrics = String(row.plain_lyrics);
        const isLrc = /^\\s*\\[\\d{1,3}:\\d{2}(?:[.:]\\d{1,3})?\\]/m.test(storedLyrics);
        const syncedLyrics = isLrc
          ? storedLyrics.split(/\\r?\\n/).filter(line => !/^\\s*\\[(?:ti|ar|al|by|re|ve|length|offset|kana|la|au|tool|id):/i.test(line)).join("\\n")
          : null;
        const plainLyrics = isLrc
          ? syncedLyrics.split(/\\r?\\n/).map(line => line.replace(/^(?:\\[\\d{1,3}:\\d{2}(?:[.:]\\d{1,3})?\\])+\\s*/, "")).join("\\n").trim()
          : storedLyrics;
        const lyrics = {
          track: String(row.track), artist: String(row.artist), album: row.album ? String(row.album) : null,
          duration: row.duration == null ? null : Number(row.duration), plainLyrics,
          syncedLyrics, ttml: null, format: isLrc ? "lrc" : "plain",
          syncLevel: isLrc ? "line" : "none", provider: "adi-lyrics"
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
