import { createHmac } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { createAdditionalProviders } from "./direct-providers.js";
import { getDatabaseClient } from "./database.js";

const VERSION = "0.3.6";
const TIMEOUT_MS = 7000;
// Provider fan-out budgets. The whole provider chain (including multi-request
// providers) is aborted at PROVIDER_TIMEOUT_MS; broad lookups stop waiting for
// stragglers after FANOUT_BUDGET_MS and return the best result available then.
const DEFAULT_PROVIDER_TIMEOUT_MS = 4000;
const DEFAULT_FANOUT_BUDGET_MS = 800;
const DEFAULT_NO_RESULT_BUDGET_MS = 2500;
const DEFAULT_FALLBACK_TIMEOUT_MS = 2000;
const DEFAULT_METADATA_WAIT_MS = 150;
const requestContext = new AsyncLocalStorage();

function envMilliseconds(name, fallback) {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function lyricsRuntimeConfig() {
  const providerTimeoutMs = envMilliseconds("LYRICS_PROVIDER_TIMEOUT_MS", DEFAULT_PROVIDER_TIMEOUT_MS);
  return {
    providerTimeoutMs,
    fanoutBudgetMs: envMilliseconds("LYRICS_FANOUT_BUDGET_MS", DEFAULT_FANOUT_BUDGET_MS),
    noResultBudgetMs: envMilliseconds("LYRICS_NO_RESULT_BUDGET_MS", DEFAULT_NO_RESULT_BUDGET_MS),
    fallbackTimeoutMs: envMilliseconds("LYRICS_FALLBACK_TIMEOUT_MS", DEFAULT_FALLBACK_TIMEOUT_MS),
    metadataWaitMs: envMilliseconds("LYRICS_METADATA_WAIT_MS", DEFAULT_METADATA_WAIT_MS)
  };
}

const USER_AGENT = `AdiLyrics/${VERSION} (https://github.com/adidotzip/lyrics)`;

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type"
};
const json = (body, status = 200) => new Response(JSON.stringify(body, null, 2), {
  status,
  headers: { ...cors, "content-type": "application/json; charset=utf-8",
    // Never let a CDN or browser cache an error response for a minute.
    "cache-control": status >= 400 ? "no-store" : "public, max-age=60, stale-while-revalidate=300" }
});

function text(value) { return typeof value === "string" ? value.trim() : ""; }
function firstString(...values) {
  for (const value of values) { const result = text(value); if (result) return result; }
  return null;
}
function xmlDecode(value) {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\\d{1,7}|amp|lt|gt|quot|apos);/gi, (entity, ref) => {
    const name = ref.toLowerCase();
    if (name === "amp") return "&";
    if (name === "lt") return "<";
    if (name === "gt") return ">";
    if (name === "quot") return '"';
    if (name === "apos") return "'";
    const codePoint = name.startsWith("#x")
      ? Number.parseInt(name.slice(2), 16)
      : Number.parseInt(name.slice(1), 10);
    const surrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
    return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff && !surrogate
      ? String.fromCodePoint(codePoint)
      : entity;
  });
}
function stripXmlMarkup(source) {
  const value = String(source ?? "");
  const output = [];
  let index = 0;
  while (index < value.length) {
    if (value.startsWith("<!--", index)) {
      const end = value.indexOf("-->", index + 4);
      index = end < 0 ? value.length : end + 3;
      continue;
    }
    if (value.startsWith("<![CDATA[", index)) {
      const end = value.indexOf("]]>", index + 9);
      if (end < 0) { output.push(value.slice(index + 9)); break; }
      output.push(value.slice(index + 9, end));
      index = end + 3;
      continue;
    }
    if (value[index] === "<") {
      let end = index + 1;
      let quote = "";
      for (; end < value.length; end += 1) {
        const char = value[end];
        if (quote) {
          if (char === quote) quote = "";
        } else if (char === '"' || char === "'") {
          quote = char;
        } else if (char === ">") {
          break;
        }
      }
      if (end < value.length) { index = end + 1; continue; }
    }
    output.push(value[index]);
    index += 1;
  }
  return output.join("");
}
// Remove embedded translation subtrees before extracting or returning TTML.
 // Many TTML sources place Chinese translations inside nested spans such as
 // <span xml:lang="zh-CN">...</span>, sometimes without a ttm:role attribute.
function stripTtmlTranslations(ttml) {
  if (typeof ttml !== "string" || !ttml) return ttml;
  // Only strip Chinese translation spans when the primary lyric text is
  // English. This avoids damaging Chinese-language songs or their originals.
  const withoutChineseSpans = stripXmlMarkup(ttml);
  const rootLanguage = ttml.match(/<tt\b[^>]*xml:lang=["']([^"']+)["']/i)?.[1] || "";
  const letters = withoutChineseSpans.replace(/<[^>]*>/g, "").match(/[A-Za-z\u3400-\u9fff]/g) || [];
  const latinLetters = letters.filter(char => /[A-Za-z]/.test(char)).length;
  const isEnglishPrimary = /^en(?:-|$)/i.test(rootLanguage) ||
    (letters.length > 0 && latinLetters / letters.length >= 0.6);
  if (!isEnglishPrimary) return ttml;
  const tokens = ttml.match(/<[^>]+>|[^<]+/g) || [];
  const stack = [];
  const output = [];
  for (const token of tokens) {
    if (/^<!--|^<!\[CDATA\[|^<!DOCTYPE|^<\?/.test(token)) {
      if (!stack.some(entry => entry.drop)) output.push(token);
      continue;
    }
    const closing = token.match(/^<\/\s*([\w:.-]+)[^>]*>$/);
    if (closing) {
      const index = stack.map(entry => entry.name).lastIndexOf(closing[1]);
      const wasDropped = stack.some(entry => entry.drop);
      if (!wasDropped) output.push(token);
      if (index >= 0) stack.splice(index);
      continue;
    }
    const opening = token.match(/^<\s*([\w:.-]+)([\s\S]*?)>$/);
    if (!opening) {
      if (!stack.some(entry => entry.drop)) output.push(token);
      continue;
    }
    const name = opening[1];
    const attrs = opening[2];
    const selfClosing = /\/\s*$/.test(attrs);
    const parentDropped = stack.some(entry => entry.drop);
    const role = attrs.match(/(?:[\w.-]+:)?role\s*=\s*["']([^"']+)["']/i)?.[1] || "";
    const lang = attrs.match(/xml:lang\s*=\s*["']([^"']+)["']/i)?.[1] || "";
    const isChineseTranslation = /^zh(?:-|$)/i.test(lang) &&
      (name.toLowerCase().endsWith(":span") || name.toLowerCase() === "span");
    const isTranslation = isChineseTranslation ||
      (/translation/i.test(role) && /^zh(?:-|$)/i.test(lang));
    const drop = parentDropped || isTranslation;
    if (!drop) output.push(token);
    if (!selfClosing) stack.push({ name, drop });
  }
  return output.join("");
}

function ttmlToText(ttml) {
  ttml = stripTtmlTranslations(ttml);
  const lines = [];
  const re = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = re.exec(ttml)) !== null) {
    const line = xmlDecode(stripXmlMarkup(m[1])).replace(/\s+/g, " ").trim();
    if (line) lines.push(line);
  }
  return lines.length ? lines.join("\n") : xmlDecode(stripXmlMarkup(ttml)).trim();
}
function inferSyncLevel(ttml) {
  if (!ttml) return "none";
  const timedSpan = /<(?:[\w.-]+:)?span\b[^>]*\b(?:begin|end|dur)\s*=/i;
  const timedParagraph = /<(?:[\w.-]+:)?p\b[^>]*\b(?:begin|end|dur)\s*=/i;
  const paragraphs = ttml.match(/<(?:[\w.-]+:)?p\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?p\s*>/gi) || [];
  // Multiple independently timed spans inside one paragraph indicate word sync.
  if (paragraphs.some(paragraph =>
    (paragraph.match(/<(?:[\w.-]+:)?span\b[^>]*\b(?:begin|end|dur)\s*=/gi) || []).length > 1
  )) return "word";
  if (timedParagraph.test(ttml) || timedSpan.test(ttml)) return "line";
  return "none";
}

function syncArrayToLrc(lines) {
  if (!Array.isArray(lines)) return null;
  const output = [];
  for (const line of lines) {
    const milliseconds = Number(line?.startTimeMs ?? line?.start_time_ms);
    const words = typeof line?.words === "string" ? line.words :
      Array.isArray(line?.words) ? line.words.map(word => typeof word === "string" ? word : word?.text || "").join("") : "";
    if (!Number.isFinite(milliseconds) || milliseconds < 0 || !words.trim()) continue;
    const totalCentiseconds = Math.floor(milliseconds / 10);
    const minutes = Math.floor(totalCentiseconds / 6000);
    const seconds = Math.floor((totalCentiseconds % 6000) / 100);
    const centiseconds = totalCentiseconds % 100;
    output.push(`[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centiseconds).padStart(2, "0")}]${words.trim()}`);
  }
  return output.length ? output.join("\n") : null;
}

function normalizeLyrics(data, provider, formatHint = null) {
  if (typeof data === "string") {
    const raw = data.trim();
    if (!raw) return null;
    if (/<tt\b/i.test(raw)) {
      const cleanTtml = stripTtmlTranslations(raw);
      return {
        track: null, artist: null, album: null, duration: null, instrumental: null,
        plainLyrics: ttmlToText(cleanTtml), syncedLyrics: null, ttml: cleanTtml, format: "ttml",
        syncLevel: inferSyncLevel(cleanTtml), provider
      };
    }
    const isLrc = /\[\d{1,2}:\d{2}(?:\.\d+)?\]/.test(raw);
    return {
      track: null, artist: null, album: null, duration: null, instrumental: null,
      plainLyrics: isLrc ? null : raw, syncedLyrics: isLrc ? raw : null, ttml: null,
      format: isLrc ? "lrc" : (formatHint || "plain"), syncLevel: isLrc ? "line" : "none", provider
    };
  }
  if (!data || typeof data !== "object") return null;
  const nested = data.data && typeof data.data === "object" ? data.data : null;
  const ttml = firstString(data.ttml, data.lyricsTtml, nested?.ttml,
    typeof data.lyrics === "string" && /<tt\b/i.test(data.lyrics) ? data.lyrics : null,
    typeof nested?.lyrics === "string" && /<tt\b/i.test(nested.lyrics) ? nested.lyrics : null);
  const syncLyrics = Array.isArray(data.syncLyrics) ? data.syncLyrics : Array.isArray(nested?.syncLyrics) ? nested.syncLyrics : null;
  const candidates = [
    data.syncedLyrics, data.synced_lyrics, data.lrc, data.lrcLyrics,
    typeof data.lyrics === "string" && !/<tt\b/i.test(data.lyrics) ? data.lyrics : null,
    data.text, data.plainLyrics, data.plain_lyrics, data.lyricsText,
    nested?.syncedLyrics, nested?.lrc, nested?.lyrics, nested?.text, nested?.plainLyrics,
    data.result?.syncedLyrics, data.result?.lrc, data.result?.lyrics, data.result?.text
  ];
  const raw = firstString(...candidates);
  const synced = firstString(data.syncedLyrics, data.synced_lyrics, data.lrc, data.lrcLyrics,
    nested?.syncedLyrics, nested?.lrc, data.result?.syncedLyrics, data.result?.lrc,
    raw && /\[\d{1,2}:\d{2}(?:\.\d+)?\]/.test(raw) ? raw : null,
    syncArrayToLrc(syncLyrics));
  const plain = firstString(data.plainLyrics, data.plain_lyrics, data.lyricsText, nested?.plainLyrics,
    raw && !/<tt\b/i.test(raw) && !/\[\d{1,2}:\d{2}(?:\.\d+)?\]/.test(raw) ? raw : null);
  const cleanTtml = ttml && ttml.length < 500000 ? stripTtmlTranslations(ttml) : null;
  const cleanSynced = synced && synced.length < 300000 ? synced : null;
  const cleanPlain = plain && plain.length < 300000 ? plain : null;
  if (!cleanTtml && !cleanSynced && !cleanPlain) return null;
  const format = cleanTtml ? "ttml" : cleanSynced ? "lrc" :
    (syncLyrics?.length ? "sync-json" : (formatHint || "plain"));
  return {
    track: firstString(data.trackName, data.track_name, data.title, data.name, data.song, data.musicName, data.musicNames?.[0], nested?.song, nested?.trackName, nested?.title, nested?.name),
    artist: firstString(data.artistName, data.artist_name, data.artist, data.artists?.[0]?.name, data.artists?.[0], data.artistNames?.[0], nested?.artist, nested?.artists?.map?.(item => item?.name).filter(Boolean).join(", ")),
    album: firstString(data.albumName, data.album_name, data.album, data.albumNames?.[0], nested?.album, nested?.albumName),
    duration: (() => { const value = data.duration ?? nested?.duration; const n = Number(value); return value != null && Number.isFinite(n) ? (n > 3600 ? n / 1000 : n) : null; })(),
    instrumental: typeof data.instrumental === "boolean" ? data.instrumental : null,
    plainLyrics: cleanTtml ? (cleanPlain || ttmlToText(cleanTtml)) : cleanPlain,
    syncedLyrics: cleanSynced,
    // LRCLIB's lyricsfile may contain word-level timing not present in plain LRC.
    lyricsfile: firstString(data.lyricsfile, data.lyrics_file, data.data?.lyricsfile),
    hasWordSync: typeof data.hasWordSync === "boolean" ? data.hasWordSync :
      (syncLyrics ? syncLyrics.some(line => Array.isArray(line?.syllables) && line.syllables.length > 0) : null),
    syncLyrics,
    ttml: cleanTtml,
    format,
    syncLevel: cleanTtml ? inferSyncLevel(cleanTtml) :
      (data.hasWordSync === true && firstString(data.lyricsfile, data.lyrics_file, data.data?.lyricsfile) ? "word" :
      syncLyrics?.some(line => Array.isArray(line?.syllables) && line.syllables.length) ? "word" :
      (syncLyrics?.some(line => line?.startTimeMs != null && typeof line?.words === "string") ? "line" :
      (cleanSynced ? "line" : "none"))),
    provider
  };
}
async function request(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const contextSignal = requestContext.getStore()?.signal;
  const abortFromContext = () => controller.abort();
  if (contextSignal) {
    if (contextSignal.aborted) controller.abort();
    else contextSignal.addEventListener("abort", abortFromContext, { once: true });
  }
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: { accept: "application/json, text/plain, */*", "user-agent": USER_AGENT, ...(options.headers || {}) }
    });
    const body = await response.text();
    if (body.length > 1500000) throw new Error("Provider response too large");
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      error.retryAfter = response.headers.get("retry-after");
      throw error;
    }
    const type = response.headers.get("content-type") || "";
    if (type.includes("json")) return JSON.parse(body);
    if (/^\s*[\[{]/.test(body)) {
      // Some JSON endpoints omit a JSON content type, while LRC files begin
      // with "[mm:ss.xx]" and are not JSON. Only parse when it is valid JSON.
      try { return JSON.parse(body); } catch {}
    }
    return body;
  } finally {
    clearTimeout(timer);
    contextSignal?.removeEventListener("abort", abortFromContext);
  }
}

function cancelledProviderError(message) {
  const error = new Error(message);
  error.name = "CancelledError";
  error.code = "cancelled";
  return error;
}

function providerErrorState(error) {
  if (error?.code === "cancelled" || error?.name === "CancelledError") return "cancelled";
  if (error?.code === "timeout" || error?.name === "TimeoutError" || error?.name === "AbortError") return "timeout";
  if (error?.status === 429) return "rate_limited";
  if (error?.status === 404) return "not_found";
  return "unavailable";
}

// Run one provider search under a shared abort controller and hard timeout.
// Every request() made by the provider inherits the controller through
// requestContext, so multi-step providers stop after they hit their budget.
function startProvider(provider, input, timeoutMs) {
  const controller = new AbortController();
  let timer;
  let settled = false;
  let settledOutcome = null;
  let resolveOutcome;
  const outcome = new Promise(resolve => { resolveOutcome = resolve; });
  const finish = result => {
    if (settled) return settledOutcome;
    settled = true;
    settledOutcome = result;
    clearTimeout(timer);
    resolveOutcome(result);
    return result;
  };
  timer = setTimeout(() => {
    const error = new Error(`Provider timed out after ${timeoutMs}ms`);
    error.name = "TimeoutError";
    error.code = "timeout";
    controller.abort();
    finish({ provider: provider.id, ok: false, error });
  }, timeoutMs);
  let searchPromise;
  try {
    searchPromise = requestContext.run({ signal: controller.signal }, () => provider.search(input));
  } catch (error) {
    searchPromise = Promise.reject(error);
  }
  Promise.resolve(searchPromise).then(
    results => finish({ provider: provider.id, ok: true,
      results: Array.isArray(results) ? results : [] }),
    error => finish({ provider: provider.id, ok: false, error })
  );
  return {
    id: provider.id,
    outcome,
    cancel(detail = "Provider cancelled before completion.") {
      if (settled) return settledOutcome;
      controller.abort();
      return finish({ provider: provider.id, ok: false, error: cancelledProviderError(detail) });
    }
  };
}

function waitWithin(promise, milliseconds) {
  if (!(milliseconds > 0)) return Promise.resolve(null);
  return new Promise(resolve => {
    let finished = false;
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      resolve(null);
    }, milliseconds);
    promise.then(value => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(value);
    }, () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(null);
    });
  });
}

function outcomeToStatus(outcome) {
  if (outcome.ok) {
    return { provider: outcome.provider, ok: true, count: outcome.results.length };
  }
  return {
    provider: outcome.provider,
    ok: false,
    error: providerErrorState(outcome.error),
    detail: String(outcome.error?.message || "Provider request failed").slice(0, 120),
    retryAfter: outcome.error?.retryAfter || null
  };
}

function normalizeMany(data, provider, formatHint = null) {
  if (data?.success === false) return [];
  // Some providers (notably VGJR) put track metadata in data.data while
  // the actual lyrics and syncLyrics live on the outer object. Never unwrap
  // that envelope when the outer object already contains lyric content.
  const hasRootLyrics = typeof data?.lyrics === "string" ||
    typeof data?.ttml === "string" || typeof data?.syncedLyrics === "string" ||
    Array.isArray(data?.syncLyrics) || typeof data?.plainLyrics === "string";
  const source = Array.isArray(data) ? data
    : Array.isArray(data?.data) ? data.data
    : data?.data && typeof data.data === "object" && !hasRootLyrics ? data.data
    : data;
  const candidates = Array.isArray(source) ? source
    : Array.isArray(source?.items) ? source.items
    : Array.isArray(source?.results) ? source.results
    : Array.isArray(source?.result) ? source.result
    : [source];
  return candidates.map(item => normalizeLyrics(item, provider, formatHint)).filter(Boolean);
}
function normalizedKey(value) {
  return text(value).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
}
function titleArtistScore(result, input) {
  const title = normalizedKey(result.track || "");
  const artist = normalizedKey(result.artist || "");
  const album = normalizedKey(result.album || "");
  const wantedTitle = normalizedKey(input.track || "");
  const wantedArtist = normalizedKey(input.artist || "");
  const wantedAlbum = normalizedKey(input.album || "");
  let score = 0;
  if (wantedTitle && title) score += title === wantedTitle ? 8 :
    (title.includes(wantedTitle) || wantedTitle.includes(title) ? 3 : -10);
  if (wantedArtist && artist) score += artist === wantedArtist ? 7 :
    (artist.includes(wantedArtist) || wantedArtist.includes(artist) ? 3 : -10);
  if (wantedAlbum && album) score += album === wantedAlbum ? 2 :
    (album.includes(wantedAlbum) || wantedAlbum.includes(album) ? 1 : -2);
  if (input.duration != null && result.duration != null) {
    const delta = Math.abs(Number(input.duration) - Number(result.duration));
    score += delta <= 2 ? 3 : delta <= 5 ? 1 : -Math.min(6, delta);
  }
  // A higher sync level is a tie-breaker, never a substitute for an identity match.
  score += result.syncLevel === "word" ? 1.5 : result.syncLevel === "line" ? 0.5 : 0;
  return score;
}

// Provider metadata must be checked before choosing lyrics. Missing metadata is not
// proof of a match, and must not be filled from the request before this check.
function isPlausibleLyricsMatch(result, input) {
  if (!input.track || !input.artist) return true;
  const norm = normalizedKey;
  const wantedTitle = norm(input.track);
  const wantedArtist = norm(input.artist);
  const title = norm(result.track || "");
  const artist = norm(result.artist || "");
  if (!title || !artist) return false;
  if (!(title === wantedTitle || title.includes(wantedTitle) || wantedTitle.includes(title))) return false;
  if (!(artist === wantedArtist || artist.includes(wantedArtist) || wantedArtist.includes(artist))) return false;
  if (input.album && result.album) {
    const wantedAlbum = norm(input.album);
    const album = norm(result.album);
    if (!(album === wantedAlbum || album.includes(wantedAlbum) || wantedAlbum.includes(album))) return false;
  }
  if (input.duration != null && result.duration != null &&
      Math.abs(Number(input.duration) - Number(result.duration)) > 20) return false;
  return true;
}

let spotifyCredentialCache = null;

function decodeSpotifySecret() {
  const encoded = ',7/*F("rLJ2oxaKL^f+E1xvP@N';
  return Buffer.from(Array.from(encoded, (character, index) =>
    character.charCodeAt(0) ^ ((index % 33) + 9)
  ));
}

function spotifyTotp(secret) {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac("sha1", secret).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, "0");
}

async function getSpotifyCredentials(forceRefresh = false) {
  if (!forceRefresh && spotifyCredentialCache && spotifyCredentialCache.expiresAt > Date.now()) return spotifyCredentialCache;
  const envAccess = text(process.env.SPOTIFY_ACCESS_TOKEN);
  const envClient = text(process.env.SPOTIFY_CLIENT_TOKEN);
  if (envAccess && envClient) return { accessToken: envAccess, clientToken: envClient, expiresAt: Date.now()+300000, fromEnvironment: true };

  const commonHeaders = {
    origin: "https://open.spotify.com", referer: "https://open.spotify.com/",
    accept: "application/json",
    ...(text(process.env.SPOTIFY_COOKIES) ? { cookie: text(process.env.SPOTIFY_COOKIES) } : {})
  };
  const totp = spotifyTotp(decodeSpotifySecret());
  const tokenUrl = new URL("https://open.spotify.com/api/token");
  for (const [key,value] of Object.entries({reason:"init",productType:"mobile-web-player",totp,totpServer:totp,totpVer:"61"})) tokenUrl.searchParams.set(key,value);
  const [access, client] = await Promise.all([
    request(tokenUrl.toString(), { headers: commonHeaders }),
    request("https://clienttoken.spotify.com/v1/clienttoken", {
      method:"POST",
      headers:{...commonHeaders,origin:"https://clienttoken.spotify.com","content-type":"application/json"},
      body:JSON.stringify({client_data:{client_version:"1.0",client_id:"f6a40776580943a7bc5173125a1e8832",js_sdk_data:{}}})
    })
  ]);
  const accessToken = firstString(access?.accessToken);
  const clientToken = firstString(client?.granted_token?.token);
  if (!accessToken) throw new Error("Spotify access-token endpoint returned no accessToken");
  if (!clientToken) throw new Error("Spotify client-token endpoint returned no token");
  const expiry = Number(access?.accessTokenExpirationTimestampMs) || Date.now()+45*60*1000;
  spotifyCredentialCache = { accessToken, clientToken, expiresAt:Math.min(expiry,Date.now()+50*60*1000), fromEnvironment:false };
  return spotifyCredentialCache;
}

const additionalProviders = createAdditionalProviders({ request, normalizeMany, normalizedKey });

const providers = [
  { id: "lrclib", async search(input) {
    if (input.track && input.artist && input.duration != null) {
      const params = new URLSearchParams({ track_name: input.track, artist_name: input.artist,
        album_name: input.album || "", duration: String(Math.round(input.duration)) });
      try {
        const exact = normalizeMany(await request(`https://lrclib.net/api/get?${params}`), "lrclib");
        if (exact.length) return exact;
      } catch {}
    }
    const params = new URLSearchParams();
    if (input.track) params.set("track_name", input.track);
    if (input.artist) params.set("artist_name", input.artist);
    if (input.album) params.set("album_name", input.album);
    if (!params.size) params.set("q", input.query);
    return normalizeMany(await request(`https://lrclib.net/api/search?${params}`), "lrclib");
  }},
  { id: "betterlyrics", async search(input) {
    const song = input.track || input.query;
    if (!song) return [];
    // Better Lyrics requires a song parameter. Metadata improves matching,
    // but query-only searches should still be attempted instead of skipped.
    const params = new URLSearchParams({
      s: song,
      a: input.artist || "",
      al: input.album || input.track || song,
      d: String(Math.round(input.duration ?? 0))
    });
    // The default route returns { ttml }, while the provider-specific route
    // returns { lyrics, provider }. Accept both documented response shapes.
    let data = null;
    try { data = await request(`https://api.betterlyrics.org/getLyrics?${params}`); } catch {}
    if (!data?.ttml && !(typeof data?.lyrics === "string" && /<tt\b/i.test(data.lyrics))) {
      try { data = await request(`https://api.betterlyrics.org/ttml/getLyrics?${params}`); } catch {}
    }
    const ttml = firstString(data?.ttml,
      typeof data?.lyrics === "string" && /<tt\b/i.test(data.lyrics) ? data.lyrics : null);
    if (!ttml) return [];
    return normalizeMany({ ...data, ttml,
      trackName: data.trackName || data.track_name || data.title || data.song,
      artistName: data.artistName || data.artist_name || data.artist,
      albumName: data.albumName || data.album_name || data.album }, "betterlyrics").map(item => ({
        ...item, confidence: typeof data.score === "number" ? data.score : null
      }));
  }},
  { id: "unison", async search(input) {
    let exact;
    if (input.track && input.artist) {
      const params = new URLSearchParams({ song: input.track, artist: input.artist });
      if (input.album) params.set("album", input.album);
      if (input.duration != null) params.set("duration", String(Math.round(input.duration)));
      exact = await request(`https://unison.boidu.dev/lyrics?${params}`);
    } else if (input.query) {
      // /lyrics/search is discovery-only: fetch the selected candidate by
      // videoId before attempting to normalize its lyrics.
      const search = await request(`https://unison.boidu.dev/lyrics/search?q=${encodeURIComponent(input.query)}&limit=5`);
      const candidates = Array.isArray(search?.data) ? search.data : [];
      const candidate = candidates.find(item => item?.videoId) || candidates[0];
      if (!candidate?.videoId) return [];
      exact = await request(`https://unison.boidu.dev/lyrics?v=${encodeURIComponent(candidate.videoId)}`);
      if (exact?.success && exact.data) {
        exact.data.matchScore = candidate.matchScore ?? null;
      }
    } else return [];
    if (exact?.success && exact.data?.lyrics) {
      return normalizeMany({ ...exact.data, trackName: exact.data.song || exact.data.track || exact.data.title,
        artistName: exact.data.artist || exact.data.artistName, albumName: exact.data.album || exact.data.albumName,
        lyrics: exact.data.lyrics }, "unison", exact.data.format)
        .map(item => ({ ...item, confidence: exact.data.confidence || null,
          matchScore: exact.data.matchScore ?? exact.data.effectiveScore ?? exact.data.score ?? null }));
    }
    return [];
  }},
  { id: "amll-ttml-db", async search(input) {
    const params = new URLSearchParams();
    if (input.track) params.set("musicName", input.track);
    if (input.artist) params.set("artistName", input.artist);
    if (input.album) params.set("albumName", input.album);
    if (!params.size && input.query) params.set("q", input.query);
    if (!params.size && input.isrc) params.set("isrc", input.isrc);
    if (!params.size) return [];
    const search = await request(`https://api.amll.dev/v1/lyrics/search?${params}`);
    const items = search?.data?.items ?? search?.items ?? [];
    if (!Array.isArray(items)) return [];
    const settled = await Promise.allSettled(items.slice(0, 3).map(async candidate => {
      if (!candidate.id && !candidate.filename) return [];
      const id = new URLSearchParams(candidate.id ? { id: String(candidate.id) } : { filename: candidate.filename });
      const result = await request(`https://api.amll.dev/v1/lyrics/get?${id}`);
      if (result?.status !== 200 || !result.data?.lyrics) return [];
      const metadata = result.data;
      return normalizeMany({ ...metadata, trackName: metadata.musicNames?.[0],
        artistName: metadata.artists?.[0], albumName: metadata.albumNames?.[0],
        ttml: metadata.lyrics }, "amll-ttml-db");
    }));
    return settled.flatMap(r => r.status === "fulfilled" ? r.value : []);
  }},
  { id: "spotify", async search(input) {
    const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
    if (!query) return [];
    let credentials;
    try { credentials = await getSpotifyCredentials(); } catch (error) { throw error; }
    if (!credentials?.accessToken || !credentials?.clientToken) throw new Error("Spotify Web Player credentials unavailable");

    const searchSpotify = token => request("https://api-partner.spotify.com/pathfinder/v2/query", {
      method: "POST",
      headers: {
        "content-type": "application/json", origin: "https://open.spotify.com",
        referer: "https://open.spotify.com/", authorization: `Bearer ${token}`,
        "app-platform": "WebPlayer", "client-token": credentials.clientToken
      },
      body: JSON.stringify({
        variables: { searchTerm: query, offset: 0, limit: 1, numberOfTopResults: 1,
          includeAudiobooks: false, includeArtistHasConcertsField: false,
          includePreReleases: false, includeAuthors: false },
        operationName: "searchDesktop",
        extensions: { persistedQuery: { version: 1, sha256Hash: "fcad5a3e0d5af727fb76966f06971c19cfa2275e6ff7671196753e008611873c" } }
      })
    });

    let search;
    try { search = await searchSpotify(credentials.accessToken); }
    catch (error) {
      if (error.status === 404) return [];
      if (error.status !== 401 || credentials.fromEnvironment) throw error;
      spotifyCredentialCache = null;
      try {
        credentials = await getSpotifyCredentials(true);
        if (!credentials.accessToken || !credentials.clientToken) throw new Error("Spotify Web Player credentials unavailable");
        search = await searchSpotify(credentials.accessToken);
      } catch (error) { throw error; }
    }
    const track = search?.data?.searchV2?.tracksV2?.items?.[0]?.item?.data;
    const trackId = firstString(track?.id, track?.uri?.split(":").pop());
    if (!trackId) return [];

    let lyricData;
    const lyricsUrl = `https://spclient.wg.spotify.com/color-lyrics/v2/track/${encodeURIComponent(trackId)}?format=json&market=from_token&vocalRemoval=false`;
    try {
      lyricData = await request(lyricsUrl, { headers: {
        origin: "https://open.spotify.com", referer: "https://open.spotify.com/",
        authorization: `Bearer ${credentials.accessToken}`, "app-platform": "WebPlayer"
      }});
    } catch (error) {
      if (error.status === 404) return [];
      if (error.status !== 401 || credentials.fromEnvironment) throw error;
      spotifyCredentialCache = null;
      try {
        credentials = await getSpotifyCredentials(true);
        if (!credentials.accessToken || !credentials.clientToken) throw new Error("Spotify Web Player credentials unavailable");
        lyricData = await request(lyricsUrl, { headers: {
          origin: "https://open.spotify.com", referer: "https://open.spotify.com/",
          authorization: `Bearer ${credentials.accessToken}`, "app-platform": "WebPlayer"
        }});
      } catch (error) { throw error; }
    }

    const rawLines = Array.isArray(lyricData?.lyrics?.lines) ? lyricData.lyrics.lines : [];
    const syncLyrics = rawLines.map(line => ({
      startTimeMs: Number(line.startTimeMs),
      words: String(line.words || "").replaceAll("♪", "").trim()
    })).filter(line => Number.isFinite(line.startTimeMs) && line.words);
    if (!syncLyrics.length) return [];
    const artists = track?.artists?.items?.map(item => firstString(item?.profile?.name, item?.name))
      .filter(Boolean) || [];
    const durationMs = Number(track?.duration?.totalMilliseconds);
    return normalizeMany({
      trackName: firstString(track?.name),
      artistName: firstString(artists.join(", ")),
      albumName: firstString(track?.albumOfTrack?.name),
      duration: Number.isFinite(durationMs) ? durationMs / 1000 : null,
      plainLyrics: syncLyrics.map(line => line.words).join("\n"),
      syncedLyrics: syncArrayToLrc(syncLyrics),
      syncLyrics
    }, "spotify");
  }},
  { id: "kugou", async search(input) {
    const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
    if (!query) return [];
    const headers = { referer: "https://www.kugou.com/" };
    const recommendation = await request(`https://searchrecommend.kugou.com/get/complex?word=${encodeURIComponent(query)}`, { headers });
    const songs = recommendation?.data?.song;
    if (!Array.isArray(songs) || !songs.length) return [];
    const song = songs[0];
    const title = firstString(song.songname);
    const artist = firstString(song.singername);
    const keyword = [artist, title].filter(Boolean).join(" - ");
    if (!keyword) return [];
    const search = await request(`https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(keyword)}`, { headers });
    const candidates = Array.isArray(search?.candidates) ? search.candidates : [];
    const candidate = candidates.find(item => item?.id && item?.accesskey);
    if (!candidate) return [];
    const download = await request(`https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(candidate.id)}&accesskey=${encodeURIComponent(candidate.accesskey)}&fmt=lrc`, { headers });
    if (!download?.content) return [];
    let lrc = String(download.content);
    try { lrc = Buffer.from(lrc, "base64").toString("utf8"); } catch {}
    const cleaned = lrc.split("\n")
      .filter(line => !/^\[[a-zA-Z]+:[^\]]*\]$/.test(line.trim())).join("\n").trim();
    if (!cleaned || !/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(cleaned)) return [];
    const plainLyrics = cleaned.split("\n")
      .map(line => line.replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, ""))
      .filter(line => line.trim()).join("\n").trim();
    if (!plainLyrics) return [];
    return normalizeMany({
      trackName: title, artistName: artist,
      albumName: firstString(song.album_name, candidate.album),
      plainLyrics, syncedLyrics: cleaned
    }, "kugou");
  }},
  ...additionalProviders,
  { id: "popcat", fallbackOnly: true, async search(input) {
    const data = await request(`https://api.popcat.xyz/v2/lyrics?song=${encodeURIComponent(input.query || input.track)}`);
    return normalizeMany(data, "popcat");
  }},
  { id: "lrc-red", priority: 100, async search(input) {
    const isrc = text(input.isrc).toUpperCase();
    const validIsrc = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc);
    const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
    const candidates = [];
    // Search first so this provider works for ordinary title/artist queries,
    // not only callers that already know the recording's ISRC.
    if (query) {
      try {
        const params = new URLSearchParams({ q: query });
        const searchData = await request(`https://lrc.red/api/v1?${params}`);
        const list = Array.isArray(searchData) ? searchData :
          Array.isArray(searchData?.results) ? searchData.results :
          Array.isArray(searchData?.data?.results) ? searchData.data.results :
          Array.isArray(searchData?.data) ? searchData.data : [];
        candidates.push(...list);
      } catch {}
    }
    const norm = value => normalizedKey(value || "");
    const wantedTitle = norm(input.track);
    const wantedArtist = norm(input.artist);
    const candidateScore = item => {
      const title = norm(item?.title || item?.track || item?.trackName || item?.track_name);
      const artist = norm(item?.artist || item?.artists || item?.artistName || item?.artist_name);
      let score = 0;
      if (wantedTitle && title) score += title === wantedTitle ? 8 :
        (title.includes(wantedTitle) || wantedTitle.includes(title) ? 3 : -20);
      if (wantedArtist && artist) score += artist === wantedArtist ? 7 :
        (artist.includes(wantedArtist) || wantedArtist.includes(artist) ? 3 : -20);
      if (input.duration != null && item?.duration != null) {
        const delta = Math.abs(Number(item.duration) - Number(input.duration));
        score += delta <= 2 ? 3 : delta <= 5 ? 1 : -Math.min(6, delta);
      }
      return score;
    };
    candidates.sort((a, b) => candidateScore(b) - candidateScore(a));
    for (const candidate of candidates) {
      const lyricsUrl = firstString(candidate?.lyricsUrl, candidate?.lyrics_url, candidate?.ttmlUrl,
        candidate?.ttml_url, candidate?.url);
      if (!lyricsUrl) {
        const inline = normalizeLyrics(candidate, "lrc-red");
        if (inline) return [{ ...inline, confidence: candidateScore(candidate) }];
        continue;
      }
      let target;
      try { target = new URL(lyricsUrl, "https://lrc.red"); } catch { continue; }
      if (target.protocol !== "https:" || !(target.hostname === "lrc.red" || target.hostname.endsWith(".lrc.red"))) continue;
      try {
        const body = await request(target.toString());
        const normalized = normalizeMany(body, "lrc-red", target.pathname.endsWith(".lrc") ? "lrc" : null);
        if (normalized.length) return normalized.map(item => ({
          ...item,
          track: item.track || firstString(candidate.title, candidate.track, input.track),
          artist: item.artist || firstString(candidate.artist, candidate.artistName, input.artist),
          album: item.album || firstString(candidate.album, input.album),
          duration: item.duration ?? candidate.duration ?? input.duration ?? null,
          confidence: candidateScore(candidate)
        }));
        if (typeof body === "string" && /<tt\b/i.test(body)) {
          const item = normalizeLyrics(body, "lrc-red");
          if (item) return [{ ...item, track: firstString(candidate.title, input.track),
            artist: firstString(candidate.artist, input.artist), confidence: candidateScore(candidate) }];
        }
      } catch {}
    }
    // ISRC direct resources are useful when a caller already has an exact ID.
    if (validIsrc) {
      for (const extension of ["ttml", "lrc", "json"]) {
        try {
          const body = await request(`https://lrc.red/s/${encodeURIComponent(isrc)}.${extension}`);
          const found = normalizeMany(body, "lrc-red", extension === "lrc" ? "lrc" : null);
          if (found.length) return found.map(item => ({ ...item, track: item.track || input.track || null,
            artist: item.artist || input.artist || null, confidence: 100 }));
          if (typeof body === "string" && /<tt\b/i.test(body)) {
            const item = normalizeLyrics(body, "lrc-red");
            if (item) return [{ ...item, track: input.track || null, artist: input.artist || null, confidence: 100 }];
          }
        } catch {}
      }
    }
    return [];
  }},
  { id: "lrcmux", priority: 90, async search(input) {
    let artist = text(input.artist);
    let title = text(input.track);
    // Accept "Title - Artist" as a convenience when callers only provide q.
    if (!artist && !title && input.query) {
      const parts = input.query.split(/\s+-\s+/);
      if (parts.length === 2 && parts[0].trim() && parts[1].trim()) {
        title = parts[0].trim();
        artist = parts[1].trim();
      }
    }
    if (!artist || !title) return [];

    const params = new URLSearchParams({ artist, title });
    if (input.album) params.set("album", input.album);
    if (input.duration != null) params.set("duration", String(Math.round(input.duration)));
    const data = await request(`https://api.lrcmux.dev/compat/kpoe/v2/lyrics/get?${params}`);
    if (!data || typeof data !== "object") return [];

    // The KPoe compatibility route can wrap its payload. Accept the common
    // envelope shapes while keeping one normalized Adi Lyrics response.
    const payload = data.data && typeof data.data === "object" ? data.data :
      data.result && typeof data.result === "object" ? data.result : data;
    const rawLines = Array.isArray(payload.lines) ? payload.lines :
      Array.isArray(payload.lyrics) ? payload.lyrics :
      Array.isArray(payload.content) ? payload.content :
      Array.isArray(data.lines) ? data.lines :
      Array.isArray(data.lyrics) ? data.lyrics : [];
    if (!rawLines.length) {
      // Some compatibility responses already use the standard lyrics schema.
      return normalizeMany(data, "lrcmux").map(item => ({ ...item, provider: "lrcmux" }));
    }

    const lines = rawLines.map(line => {
      if (typeof line === "string") return { text: line };
      if (!line || typeof line !== "object") return null;
      const textValue = firstString(line.text, line.lyric, line.content,
        Array.isArray(line.words) ? line.words.map(word =>
          typeof word === "string" ? word : firstString(word?.text, word?.word, word?.syllable) || ""
        ).join("") : null);
      if (!textValue) return null;
      const rawStart = line.startTimeMs ?? line.start_time_ms ?? line.startTime ??
        line.start_time ?? line.start ?? line.time ?? line.timestamp;
      const rawEnd = line.endTimeMs ?? line.end_time_ms ?? line.endTime ??
        line.end_time ?? line.end;
      const start = rawStart == null ? null : Number(rawStart);
      const end = rawEnd == null ? null : Number(rawEnd);
      // Explicit *Ms fields and KPoe-style numeric startTime values are in ms.
      return { ...line, text: textValue, start: Number.isFinite(start) ? start : null,
        end: Number.isFinite(end) ? end : null };
    }).filter(Boolean);
    if (!lines.length) return [];

    const plainLyrics = lines.map(line => line.text.trim()).filter(Boolean).join("\n");
    const syncLyrics = lines.filter(line => line.start != null && line.start >= 0).map(line => ({
      startTimeMs: line.start,
      words: line.text,
      syllables: Array.isArray(line.syllables) ? line.syllables :
        (Array.isArray(line.words) ? line.words.flatMap(word =>
          Array.isArray(word?.syllables) ? word.syllables : []
        ) : [])
    }));
    const syncedLyrics = syncArrayToLrc(syncLyrics);
    const metadata = payload.meta || data.meta || {};
    const track = payload.track && typeof payload.track === "object" ? payload.track : {};
    const hasTimedSyllables = syllables => Array.isArray(syllables) && syllables.some(syllable =>
      syllable && typeof syllable === "object" &&
      (syllable.startTimeMs != null || syllable.start_time_ms != null ||
        syllable.startTime != null || syllable.start_time != null || syllable.start != null) &&
      firstString(syllable.text, syllable.word, syllable.syllable) !== null
    );
    const hasSyllableSync = lines.some(line =>
      hasTimedSyllables(line.syllables) ||
      (Array.isArray(line.words) && line.words.some(word => hasTimedSyllables(word?.syllables)))
    );
    const wordSync = hasSyllableSync || lines.some(line => Array.isArray(line.words) && line.words.length > 0) ||
      /word/i.test(String(metadata.level || payload.level || data.level || ""));
    return [{
      track: firstString(track.title, payload.title, payload.trackName, payload.track_name, title),
      artist: firstString(track.artist, payload.artist, payload.artistName, payload.artist_name, artist),
      album: firstString(track.album, payload.album, payload.albumName, input.album),
      duration: (() => {
        const value = track.duration ?? payload.duration ?? input.duration;
        const n = Number(value);
        return value != null && Number.isFinite(n) ? (n > 3600 ? n / 1000 : n) : null;
      })(),
      instrumental: metadata.instrumental === true || payload.instrumental === true,
      plainLyrics,
      syncedLyrics,
      ttml: firstString(payload.ttml, payload.lyricsTtml),
      format: "lrcmux-compat",
      syncLevel: wordSync ? "word" : syncedLyrics ? "line" : "none",
      hasWordSync: wordSync,
      hasSyllableSync,
      syncLyrics,
      provider: "lrcmux",
      upstream: firstString(metadata.source, payload.source, data.source),
      confidence: null
    }];
  }}
];

const providerPriorityById = new Map(providers.map(provider => [provider.id, provider.priority || 0]));

function dedupe(items) {
  const seen = new Set();
  // Sort before deduplication so a primary provider's copy wins when
  // another provider returns the same lyric text.
  const ranked = [...items].sort((a, b) =>
    (providerPriorityById.get(b.provider) || 0) - (providerPriorityById.get(a.provider) || 0));
  return ranked.filter(item => {
    const body = item.ttml || item.syncedLyrics || item.plainLyrics || "";
    const key = body.replace(/\s+/g, " ").trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key); return true;
  });
}

function providerPriority(result) {
  return providerPriorityById.get(result.provider) || 0;
}

function preferenceBonus(result, prefer) {
  return prefer === "best" ? 0 :
    prefer === "word" ? (result.syncLevel === "word" ? 2.5 : result.syncLevel === "line" ? 0.5 : 0) :
    prefer === "line" ? (result.syncLevel === "line" ? 2 : result.syncLevel === "word" ? 1 : 0) :
    (result.syncLevel === "none" ? 2 : 0);
}

function compareRankedResults(a, b, prefer) {
  // For line-synced lyrics, prefer LRCLIB when it has a valid matching result.
  // Other providers remain eligible if LRCLIB has no line-synced lyrics.
  if (prefer === "line") {
    const lrclibA = a.provider === "lrclib" ? 1 : 0;
    const lrclibB = b.provider === "lrclib" ? 1 : 0;
    if (lrclibA !== lrclibB) return lrclibB - lrclibA;
  }
  const priorityA = providerPriority(a);
  const priorityB = providerPriority(b);
  if (priorityA !== priorityB) return priorityB - priorityA;
  const confidenceA = typeof a.confidence === "number" ? a.confidence * 2 : 0;
  const confidenceB = typeof b.confidence === "number" ? b.confidence * 2 : 0;
  return (b.matchScore + preferenceBonus(b, prefer) + confidenceB) -
    (a.matchScore + preferenceBonus(a, prefer) + confidenceA);
}

function rankResults(results, prefer) {
  return [...results].sort((a, b) => compareRankedResults(a, b, prefer));
}

function isEligibleForPreference(result, prefer) {
  if (prefer === "line") return Boolean(result.syncedLyrics);
  if (prefer === "plain") return Boolean(result.plainLyrics || result.ttml);
  return true;
}

function evaluateCandidateResults(rawResults, input, prefer) {
  const withScores = dedupe(rawResults).map(result => ({
    ...result, matchScore: titleArtistScore(result, input)
  }));
  const matching = input.track && input.artist
    ? withScores.filter(result => isPlausibleLyricsMatch(result, input))
    : withScores;
  // Keep provider matching separate from format projection so diagnostics can
  // distinguish "no lyrics" from "lyrics exist, but not in this requested format".
  const results = rankResults(
    matching.filter(result => isEligibleForPreference(result, prefer)), prefer);
  return { matching, results };
}

// A result is decisive once no still-running provider could rank ahead of it.
// LRCLIB owns line-synced preference; otherwise provider priority decides, and
// equal-priority providers are only comparable after all of them settle (or
// the fan-out budget expires).
function isDecisiveWinner(winner, pendingProviders, prefer) {
  if (!winner) return false;
  if (prefer === "line" && winner.provider === "lrclib") return true;
  if (prefer === "line" && pendingProviders.some(provider => provider.id === "lrclib")) return false;
  const priority = providerPriority(winner);
  if (pendingProviders.some(provider => (provider.priority || 0) > priority)) return false;
  if (priority === 0 && pendingProviders.length > 0) return false;
  return true;
}

// Query every selected provider concurrently, but stop as soon as the winner
// cannot be overtaken (decisive early return), when the fan-out budget expires
// with a usable result, or when no result exists and the extended budget runs
// out. Pending provider chains are aborted so they stop consuming time.
async function collectProviderResults(selected, input, prefer, config) {
  const results = [];
  const statuses = new Array(selected.length).fill(null);
  const active = new Map();
  const noResultBudgetMs = Math.max(config.fanoutBudgetMs, config.noResultBudgetMs);
  let done = false;
  let shortExpired = false;
  let longExpired = false;
  let shortTimer = null;
  let longTimer = null;
  let resolveDone;
  const donePromise = new Promise(resolve => { resolveDone = resolve; });

  const pendingProviders = () => [...active.keys()].map(index => selected[index]);

  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(shortTimer);
    clearTimeout(longTimer);
    for (const [index, handle] of active) {
      // A provider can settle in the same tick before its microtask runs; keep
      // that outcome instead of dropping its results.
      const outcome = handle.cancel("Provider cancelled after the response budget expired.");
      statuses[index] = outcomeToStatus(outcome);
      if (outcome.ok) results.push(...outcome.results);
    }
    active.clear();
    resolveDone();
  };

  const evaluate = () => {
    if (done) return;
    const { results: eligible } = evaluateCandidateResults(results, input, prefer);
    if (!eligible.length) {
      if (!active.size) finish();
      else if (longExpired) finish();
      return;
    }
    if (isDecisiveWinner(eligible[0], pendingProviders(), prefer)) finish();
    else if (shortExpired) finish();
    else if (!active.size) finish();
  };

  for (let index = 0; index < selected.length; index += 1) {
    const handle = startProvider(selected[index], input, config.providerTimeoutMs);
    active.set(index, handle);
    handle.outcome.then(outcome => {
      if (done) return;
      active.delete(index);
      statuses[index] = outcomeToStatus(outcome);
      if (outcome.ok) results.push(...outcome.results);
      evaluate();
    });
  }

  if (!selected.length) {
    finish();
    return { results, statuses: [] };
  }

  shortTimer = setTimeout(() => {
    shortExpired = true;
    evaluate();
  }, config.fanoutBudgetMs);
  longTimer = setTimeout(() => {
    longExpired = true;
    evaluate();
  }, noResultBudgetMs);
  await donePromise;
  return { results, statuses };
}


let tursoSchemaPromise;

function getTursoClient() {
  return getDatabaseClient();
}

async function ensureSyllableCacheTable(client) {
  if (!tursoSchemaPromise) {
    tursoSchemaPromise = client.execute(`
      CREATE TABLE IF NOT EXISTS syllable_lyrics_cache (
        cache_key TEXT PRIMARY KEY,
        track TEXT,
        artist TEXT,
        album TEXT,
        duration REAL,
        provider TEXT NOT NULL,
        lyrics_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `).catch(error => {
      tursoSchemaPromise = null;
      throw error;
    });
  }
  await tursoSchemaPromise;
}

function syllableCacheKey(input) {
  if (input.isrc) return `isrc:${text(input.isrc).toUpperCase()}`;
  if (input.track && input.artist) {
    return `track:${normalizedKey(input.track)}|artist:${normalizedKey(input.artist)}|album:${normalizedKey(input.album || "")}`;
  }
  return input.query ? `query:${normalizedKey(input.query)}` : null;
}

function hasSyllableSync(result) {
  if (!result || typeof result !== "object") return false;
  if (result.hasSyllableSync === true) return true;

  // Timed TTML spans are the supported representation for syllable/word-level
  // karaoke timing across BetterLyrics and other TTML providers.
  if (typeof result.ttml === "string" &&
      /<span\b[^>]*\b(?:begin|end)\s*=\s*["'][^"']+["']/i.test(result.ttml) &&
      /<p\b[^>]*>[\s\S]*?<span\b/i.test(result.ttml)) return true;

  const syllableRows = Array.isArray(result.syncLyrics) ? result.syncLyrics : [];
  return syllableRows.some(line => Array.isArray(line?.syllables) &&
    line.syllables.some(syllable => syllable && typeof syllable === "object" &&
      (syllable.startTimeMs != null || syllable.start_time_ms != null ||
       syllable.start != null || syllable.startTime != null || syllable.start_time != null) &&
      firstString(syllable.text, syllable.word, syllable.syllable, syllable.content) !== null));
}

async function readSyllableCache(input, requestedProvider) {
  const client = getTursoClient();
  const key = syllableCacheKey(input);
  if (!client || !key) return null;
  try {
    await ensureSyllableCacheTable(client);
    const result = await client.execute({
      sql: "SELECT lyrics_json, provider FROM syllable_lyrics_cache WHERE cache_key = ? LIMIT 1",
      args: [key]
    });
    const row = result.rows?.[0];
    if (!row || (requestedProvider && String(row.provider) !== requestedProvider)) return null;
    const lyrics = JSON.parse(String(row.lyrics_json));
    if (!hasSyllableSync(lyrics) || !isPlausibleLyricsMatch(lyrics, input)) return null;
    return lyrics;
  } catch (error) {
    console.warn("Turso syllable cache read failed:", error?.message || "unknown error");
    return null;
  }
}

async function writeSyllableCache(input, result) {
  const client = getTursoClient();
  if (!client) return { saved: false, reason: "database_not_configured" };
  if (!hasSyllableSync(result)) return { saved: false, reason: "result_not_syllable_synced" };
  const key = syllableCacheKey(input);
  if (!key) return { saved: false, reason: "missing_cache_key" };
  try {
    await ensureSyllableCacheTable(client);
    await client.execute({
      sql: `INSERT INTO syllable_lyrics_cache
        (cache_key, track, artist, album, duration, provider, lyrics_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(cache_key) DO UPDATE SET
          track = excluded.track,
          artist = excluded.artist,
          album = excluded.album,
          duration = excluded.duration,
          provider = excluded.provider,
          lyrics_json = excluded.lyrics_json,
          created_at = datetime('now')`,
      args: [
        key,
        result.track || input.track || null,
        result.artist || input.artist || null,
        result.album || input.album || null,
        result.duration ?? input.duration ?? null,
        result.provider,
        JSON.stringify(result)
      ]
    });
    return { saved: true, reason: "saved" };
  } catch (error) {
    console.error("Turso syllable cache write failed:", error?.message || "unknown error");
    return { saved: false, reason: "database_write_failed" };
  }
}


function itunesMetadataFromResult(item) {
  if (!item || typeof item !== "object") return null;
  const artwork = firstString(item.artworkUrl100, item.artworkUrl60);
  const releaseDate = firstString(item.releaseDate);
  return {
    source: "itunes",
    wrapperType: item.wrapperType ?? null,
    kind: item.kind ?? null,
    trackId: item.trackId ?? null,
    artistId: item.artistId ?? null,
    collectionId: item.collectionId ?? null,
    track: firstString(item.trackName, item.trackCensoredName),
    censoredTrack: firstString(item.trackCensoredName),
    artist: firstString(item.artistName),
    album: firstString(item.collectionName, item.collectionCensoredName),
    censoredAlbum: firstString(item.collectionCensoredName),
    collectionArtist: firstString(item.collectionArtistName),
    collectionArtistId: item.collectionArtistId ?? null,
    duration: Number.isFinite(Number(item.trackTimeMillis)) ? Number(item.trackTimeMillis) / 1000 : null,
    durationMs: Number.isFinite(Number(item.trackTimeMillis)) ? Number(item.trackTimeMillis) : null,
    artworkUrl: artwork?.replace(/\d+x\d+bb\./i, "600x600bb.") || null,
    artworkUrl60: firstString(item.artworkUrl60),
    artworkUrl100: firstString(item.artworkUrl100),
    artworkUrl600: artwork?.replace(/\d+x\d+bb\./i, "600x600bb.") || null,
    trackUrl: firstString(item.trackViewUrl),
    artistUrl: firstString(item.artistViewUrl, item.artistLinkUrl),
    albumUrl: firstString(item.collectionViewUrl),
    previewUrl: firstString(item.previewUrl),
    releaseDate,
    releaseYear: releaseDate ? Number(releaseDate.slice(0, 4)) || null : null,
    trackNumber: item.trackNumber ?? null,
    discNumber: item.discNumber ?? null,
    trackCount: item.trackCount ?? null,
    genre: firstString(item.primaryGenreName),
    genres: Array.isArray(item.genres) ? item.genres : (item.primaryGenreName ? [item.primaryGenreName] : []),
    explicit: item.trackExplicitness === "explicit" || item.collectionExplicitness === "explicit",
    contentAdvisoryRating: firstString(item.contentAdvisoryRating, item.trackExplicitness, item.collectionExplicitness),
    country: firstString(item.country),
    currency: firstString(item.currency),
    trackPrice: Number.isFinite(Number(item.trackPrice)) ? item.trackPrice : null,
    albumPrice: Number.isFinite(Number(item.collectionPrice)) ? item.collectionPrice : null,
    copyright: firstString(item.copyright),
    isStreamable: typeof item.isStreamable === "boolean" ? item.isStreamable : null,
    isrc: firstString(item.isrc)
  };
}
function metadataMatchScore(item, input) {
  const candidate = itunesMetadataFromResult(item);
  if (!candidate) return -Infinity;
  const wantedTrack = normalizedKey(input.track || input.query || "");
  const wantedArtist = normalizedKey(input.artist || "");
  const wantedAlbum = normalizedKey(input.album || "");
  const track = normalizedKey(candidate.track || "");
  const artist = normalizedKey(candidate.artist || "");
  const album = normalizedKey(candidate.album || "");
  let score = 0;
  if (wantedTrack) score += track === wantedTrack ? 12 : (track.includes(wantedTrack) || wantedTrack.includes(track) ? 4 : -12);
  if (wantedArtist) score += artist === wantedArtist ? 10 : (artist.includes(wantedArtist) || wantedArtist.includes(artist) ? 4 : -10);
  if (wantedAlbum) score += album === wantedAlbum ? 3 : (album.includes(wantedAlbum) || wantedAlbum.includes(album) ? 1 : -2);
  if (input.duration != null && candidate.duration != null) {
    const delta = Math.abs(Number(input.duration) - candidate.duration);
    score += delta <= 2 ? 3 : delta <= 5 ? 1 : -Math.min(6, delta);
  }
  return score;
}
async function lookupItunesMetadata(input, country = "US") {
  const term = [input.track, input.artist, input.album].filter(Boolean).join(" ") || input.query;
  if (!term) return null;
  const search = async searchTerm => {
    const params = new URLSearchParams({
      term: searchTerm, country, media: "music", entity: "song", limit: "25"
    });
    const data = await request(`https://itunes.apple.com/search?${params}`);
    return Array.isArray(data?.results) ? data.results : [];
  };
  let results = await search(term);
  const wantedTitle = normalizedKey(input.track || "");
  const hasExactTitle = wantedTitle && results.some(item =>
    normalizedKey(item?.trackName || item?.trackCensoredName || "") === wantedTitle
  );
  if (input.track && !hasExactTitle) {
    results = [...results, ...await search(input.track)];
  }
  const ranked = results
    .filter(item => item?.kind === "song" || item?.wrapperType === "track")
    .map(item => ({ item, score: metadataMatchScore(item, input) }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best || best.score < (input.artist && input.track ? 8 : 1)) return null;
  const alternatives = ranked.slice(1, 5)
    .filter(entry => entry.score >= Math.max(0, best.score - 5))
    .map(entry => ({ ...itunesMetadataFromResult(entry.item), matchScore: entry.score }));
  return { ...itunesMetadataFromResult(best.item), matchScore: best.score, alternatives };
}


function normalizeItunesCatalogItem(item) {
  if (!item || typeof item !== "object") return null;
  const artwork = firstString(item.artworkUrl100, item.artworkUrl60, item.artwork?.url);
  const trackName = firstString(item.trackName, item.trackCensoredName, item.name);
  const albumName = firstString(item.collectionName, item.collectionCensoredName, item.albumName);
  const artistName = firstString(item.artistName, item.name && (item.wrapperType === "artist" || item.kind === "artist") ? item.name : null);
  const releaseDate = firstString(item.releaseDate);
  const durationMs = Number(item.trackTimeMillis ?? item.durationInMillis);
  return {
    id: item.trackId ?? item.collectionId ?? item.artistId ?? item.id ?? null,
    type: firstString(item.kind, item.wrapperType, item.type) || "unknown",
    track: trackName,
    artist: artistName,
    album: albumName,
    trackId: item.trackId ?? null,
    artistId: item.artistId ?? null,
    collectionId: item.collectionId ?? null,
    artworkUrl: artwork?.replace(/\d+x\d+bb\./i, "600x600bb.") || null,
    artworkUrl100: firstString(item.artworkUrl100),
    previewUrl: firstString(item.previewUrl),
    trackUrl: firstString(item.trackViewUrl),
    artistUrl: firstString(item.artistViewUrl),
    albumUrl: firstString(item.collectionViewUrl),
    duration: Number.isFinite(durationMs) && durationMs > 0 ? durationMs / 1000 : null,
    durationMs: Number.isFinite(durationMs) && durationMs > 0 ? durationMs : null,
    releaseDate,
    releaseYear: releaseDate ? Number(releaseDate.slice(0, 4)) || null : null,
    genre: firstString(item.primaryGenreName, item.genreNames?.[0]),
    genres: Array.isArray(item.genres) ? item.genres : (Array.isArray(item.genreNames) ? item.genreNames : (item.primaryGenreName ? [item.primaryGenreName] : [])),
    trackNumber: item.trackNumber ?? null,
    discNumber: item.discNumber ?? null,
    trackCount: item.trackCount ?? null,
    explicit: item.trackExplicitness === "explicit" || item.collectionExplicitness === "explicit" || item.contentAdvisoryRating === "explicit",
    country: firstString(item.country),
    currency: firstString(item.currency),
    isrc: firstString(item.isrc)
  };
}
const ITUNES_ENTITIES = {
  song: "musicTrack",
  album: "album",
  artist: "musicArtist",
  musicVideo: "musicVideo"
};
const LOOKUP_ENTITIES = {
  song: "song",
  track: "song",
  musicTrack: "song",
  album: "album",
  artist: "musicArtist",
  musicVideo: "musicVideo"
};
async function searchItunesCatalog(term, type = "all", country = "US", limit = 25) {
  const searchTerm = term.replace(/[^\p{L}\p{N}]+$/u, "").trim() || term;
  const params = new URLSearchParams({
    term: searchTerm, country, media: "music",
    limit: String(Math.max(1, Math.min(50, limit)))
  });
  if (type !== "all") {
    const entity = ITUNES_ENTITIES[type];
    if (!entity) throw new Error("invalid_music_type");
    params.set("entity", entity);
  }
  const data = await request(`https://itunes.apple.com/search?${params}`);
  const rawResults = (Array.isArray(data?.results) ? data.results : []).filter(item =>
    type !== "song" || item?.kind === "song" || item?.wrapperType === "track"
  );
  const normalizedTerm = normalizedKey(term);
  const tokens = normalizedTerm.split(" ").filter(Boolean);

  const fieldScore = value => {
    const field = normalizedKey(value || "");
    if (!field) return 0;
    if (field === normalizedTerm) return 100;
    if (field.startsWith(normalizedTerm)) return 75;
    if (field.includes(normalizedTerm)) return 60;
    // Compare whole tokens, not substrings: "the" must not match inside
    // "another", or an unrelated artist would look like a partial match.
    const fieldTokens = field.split(" ").filter(Boolean);
    const matched = tokens.filter(token => fieldTokens.includes(token)).length;
    return tokens.length ? (matched / tokens.length) * 45 : 0;
  };

  const scoreItem = item => {
    const normalized = normalizeItunesCatalogItem(item);
    if (!normalized) return -1;
    const trackScore = fieldScore(normalized.track);
    const albumScore = fieldScore(normalized.album);
    const artistScore = fieldScore(normalized.artist);

    if (type === "artist") return artistScore;
    if (type === "album") {
      const combined = fieldScore([normalized.album, normalized.artist].filter(Boolean).join(" "));
      return Math.max(albumScore, combined, artistScore > 0 ? artistScore * 0.8 : 0);
    }

    // Song searches must match the artist as well as the track/album. This
    // allows queries such as "The Weeknd" and "Blinding Lights The Weeknd".
    const trackAlbum = [normalized.track, normalized.album].filter(Boolean).join(" ");
    const combined = fieldScore([normalized.track, normalized.artist, normalized.album]
      .filter(Boolean).join(" "));
    const trackAlbumTokens = normalizedKey(trackAlbum).split(" ").filter(Boolean);
    const coveredTokens = tokens.filter(token => trackAlbumTokens.includes(token)).length;
    // If a multi-word query contains terms not present in the track/album,
    // require an artist match rather than accepting unrelated token overlap.
    if (tokens.length > 1 && coveredTokens < tokens.length && artistScore === 0) return -1;
    return Math.max(trackScore, albumScore, artistScore, artistScore > 0 ? combined : 0);
  };

  const ranked = rawResults.map(item => ({
    item,
    score: scoreItem(item),
    normalized: normalizeItunesCatalogItem(item)
  }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  // For explicit artist searches, retain exact and meaningful partial artist
  // matches, but don't require the entire query to equal the artist name.
  const filtered = type === "artist"
    ? ranked.filter(entry => fieldScore(entry.normalized?.artist) > 0)
    : ranked;
  const results = filtered.slice(0, Math.max(1, Math.min(50, limit)))
    .map(entry => {
      const item = entry.normalized;
      if (type === "artist" && item?.artistId) {
        const slug = String(item.artist || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        return {
          ...item,
          artistUrl: firstString(item.artistUrl, `https://music.apple.com/${country.toLowerCase()}/artist/${slug}/${item.artistId}`),
          albumsEndpoint: `/api/music/artist?id=${item.artistId}&country=${country}`
        };
      }
      return item;
    }).filter(Boolean);
  return { resultCount: results.length, results };
}
async function lookupItunesCatalog(id, entity = "", country = "US", limit = 50) {
  const params = new URLSearchParams({ id: String(id), country, limit: String(Math.max(1, Math.min(200, limit))) });
  if (entity) {
    const mapped = LOOKUP_ENTITIES[entity] || entity;
    if (!["song", "album", "musicArtist", "musicVideo"].includes(mapped)) throw new Error("invalid_music_entity");
    params.set("entity", mapped);
  }
  const data = await request(`https://itunes.apple.com/lookup?${params}`);
  const results = Array.isArray(data?.results) ? data.results : [];
  return { resultCount: Number(data?.resultCount ?? results.length), results: results.map(normalizeItunesCatalogItem).filter(Boolean) };
}
async function getItunesTop(type = "songs", country = "us", limit = 25) {
  if (!["songs", "albums", "music-videos"].includes(type)) throw new Error("invalid_chart_type");
  const safeCountry = /^[a-z]{2}$/i.test(country) ? country.toLowerCase() : "us";
  const safeLimit = Math.max(1, Math.min(100, limit));
  const data = await request(`https://rss.marketingtools.apple.com/api/v2/${safeCountry}/music/most-played/${safeLimit}/${type}.json`);
  const feed = data?.feed || {};
  const results = Array.isArray(feed.results) ? feed.results : [];
  const songs = results.map(item => ({
    id: item.id || null,
    type: item.type || type.replace(/s$/, ""),
    track: item.name || null,
    artist: item.artistName || null,
    album: item.name && type === "albums" ? item.name : null,
    artworkUrl: firstString(item.artworkUrl100, item.artwork?.url),
    url: firstString(item.url),
    releaseDate: firstString(item.releaseDate),
    genres: Array.isArray(item.genres) ? item.genres.map(genre => genre.name).filter(Boolean) : []
  }));
  if (type === "songs" && songs.length) {
    const ids = songs.map(item => item.id).filter(id => /^\d+$/.test(String(id || "")));
    if (ids.length) {
      try {
        const params = new URLSearchParams({ id: ids.join(","), country: safeCountry });
        const lookup = await request(`https://itunes.apple.com/lookup?${params}`);
        const durations = new Map((Array.isArray(lookup?.results) ? lookup.results : [])
          .filter(item => item?.trackId && Number(item.trackTimeMillis) > 0)
          .map(item => [String(item.trackId), Number(item.trackTimeMillis)]));
        for (const song of songs) {
          const durationMs = durations.get(String(song.id));
          if (durationMs) {
            song.durationMs = durationMs;
            song.duration = durationMs / 1000;
          }
        }
      } catch (error) {
        console.warn("Could not load chart song durations:", error?.message || "unknown error");
      }
    }
  }
  return {
    country: safeCountry.toUpperCase(),
    type,
    title: firstString(feed.title),
    updated: firstString(feed.updated),
    resultCount: songs.length,
    results: songs
  };
}

async function handle(req) {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "GET") return json({ error: "method_not_allowed", message: "Use GET." }, 405);
  const country = (text(url.searchParams.get("country")) || "US").toUpperCase().slice(0, 2);
  const musicPath = url.pathname.replace(/\/$/, "");
  if (musicPath.startsWith("/api/music/") || musicPath.startsWith("/music/")) {
    const route = musicPath.split("/").pop();
    const id = text(url.searchParams.get("id") || url.searchParams.get("artistId") || url.searchParams.get("albumId") || url.searchParams.get("trackId"));
    const limitValue = Number(url.searchParams.get("limit") || 25);
    const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(100, Math.floor(limitValue))) : 25;
    try {
      if (route === "search") {
        const term = text(url.searchParams.get("q") || url.searchParams.get("term"));
        const type = (text(url.searchParams.get("type")) || "all");
        if (!term) return json({ error: "missing_query", message: "Provide q or term." }, 400);
        if (!["all", "song", "album", "artist", "musicVideo"].includes(type))
          return json({ error: "invalid_music_type", supported: ["all", "song", "album", "artist", "musicVideo"] }, 400);
        const result = await searchItunesCatalog(term, type, country, limit);
        return json({ api: "Adi Lyrics", source: "itunes", query: term, type, ...result });
      }
      if (route === "lookup" || route === "artist" || route === "album" || route === "song") {
        if (!id) return json({ error: "missing_id", message: "Provide id, artistId, albumId, or trackId." }, 400);
        const entity = text(url.searchParams.get("entity")) || (route === "artist" ? "album" : route === "album" ? "song" : route === "song" ? "song" : "");
        const result = await lookupItunesCatalog(id, entity, country, limit);
        return json({ api: "Adi Lyrics", source: "itunes", id, entity: entity || null, ...result });
      }
      if (route === "top") {
        const type = (text(url.searchParams.get("type")) || "songs").toLowerCase();
        const result = await getItunesTop(type, country.toLowerCase(), limit);
        return json({ api: "Adi Lyrics", source: "apple-music-rss", ...result });
      }
      return json({ error: "not_found", message: "Try /api/music/search, /api/music/lookup, /api/music/artist, /api/music/album, /api/music/song, or /api/music/top." }, 404);
    } catch (error) {
      const message = error?.message || "";
      const invalid = message.startsWith("invalid_");
      return json({ api: "Adi Lyrics", error: invalid ? message : "music_catalog_unavailable",
        message: invalid ? message : "Apple music catalog request failed." }, invalid ? 400 : 502);
    }
  }
  if (["/api/health", "/health"].includes(url.pathname)) return json({
    ok: true, name: "Adi Lyrics", version: VERSION, providers: providers.map(p => p.id),
    syncPreference: ["word", "line", "plain"]
  });
  if (!["/api/lyrics", "/lyrics", "/api/search", "/search", "/api/metadata", "/metadata", "/api", "/"].includes(url.pathname))
    return json({ error: "not_found", message: "Try /api/lyrics?track=...&artist=... or /api/search?q=..." }, 404);

  const track = text(url.searchParams.get("track") || url.searchParams.get("title"));
  const artist = text(url.searchParams.get("artist"));
  const album = text(url.searchParams.get("album"));
  const durationValue = url.searchParams.get("duration");
  const duration = durationValue !== null && durationValue !== "" ? Number(durationValue) : null;
  const isrc = text(url.searchParams.get("isrc"));
  const query = text(url.searchParams.get("q")) || [track, artist].filter(Boolean).join(" ");
  const provider = text(url.searchParams.get("provider"));
  const prefer = text(url.searchParams.get("prefer")) || "word";
  // A bare /api is the service index, not a lyrics request. Vercel rewrites it
  // here so the in-app API link behaves the same in development and production.
  if (["/api", "/api/"].includes(url.pathname) && !query && !isrc) return json({
    api: "Adi Lyrics",
    version: VERSION,
    docs: "https://github.com/adidotzip/lyrics#endpoints",
    endpoints: [
      "/api/lyrics?track=&artist=",
      "/api/search?q=",
      "/api/metadata?track=&artist=",
      "/api/music/search?q=&type=",
      "/api/music/lookup?id=",
      "/api/music/artist?id=",
      "/api/music/album?id=",
      "/api/music/song?id=",
      "/api/music/top?type=songs&country=US&limit=25",
      "/api/health"
    ],
    providers: providers.map(p => p.id)
  });
  if (!query && !isrc) return json({ error: "missing_query", message: "Provide q or track. Optional: artist, album, duration, isrc, provider, prefer." }, 400);
  if (duration !== null && (!Number.isFinite(duration) || duration < 0 || duration > 3600))
    return json({ error: "invalid_duration", message: "duration must be between 0 and 3600 seconds." }, 400);
  if (!["word", "line", "plain", "best"].includes(prefer))
    return json({ error: "invalid_prefer", message: "prefer must be word, line, plain, or best." }, 400);
  const selected = providers.filter(p => !provider || p.id === provider)
    .filter(p => provider || !p.fallbackOnly);
  if (provider && !selected.length) return json({ error: "unknown_provider", providers: providers.map(p => p.id) }, 400);
  const input = { track, artist, album, duration, isrc, query };
  if (["/api/metadata", "/metadata"].includes(url.pathname)) {
    try {
      const metadata = await lookupItunesMetadata(input, country);
      return json({ api: "Adi Lyrics", metadata, found: Boolean(metadata), source: "itunes" });
    } catch (error) {
      return json({ api: "Adi Lyrics", metadata: null, found: false, source: "itunes",
        error: error?.name === "AbortError" ? "itunes_timeout" : "itunes_unavailable" }, 502);
    }
  }
  const runtime = lyricsRuntimeConfig();
  const metadataDeadline = Date.now() + runtime.metadataWaitMs;
  let appleMetadata = null;
  let metadataSettled = false;
  // Start catalog metadata immediately, but never block provider fan-out or the
  // response on it. Callers get the metadata when it arrives within a short
  // window; a slower lookup finishes in the background without holding the
  // response. Metadata failures never block lyrics.
  const metadataPromise = lookupItunesMetadata(input, country).then(metadata => {
    appleMetadata = metadata || null;
    metadataSettled = true;
    return appleMetadata;
  }, error => {
    console.warn("iTunes metadata lookup failed:", error?.message || "unknown error");
    metadataSettled = true;
    return null;
  });
  const waitForMetadata = async () => {
    if (metadataSettled) return appleMetadata;
    const remaining = metadataDeadline - Date.now();
    if (remaining > 0) await waitWithin(metadataPromise, remaining);
    return metadataSettled ? appleMetadata : null;
  };
  const cached = await readSyllableCache(input, provider || null);

  // A preference selects one response shape. Keep diagnostics and alternative
  // formats out of the public payload so callers cannot accidentally render them.
  const preferenceProjection = result => {
    if (!result) return null;
    const { metadata: _metadata, ...entry } = result;
    if (prefer === "best") return entry;
    if (prefer === "line") {
      const lineLyrics = entry.syncedLyrics || null;
      return lineLyrics ? {
        track: entry.track, artist: entry.artist, album: entry.album,
        duration: entry.duration, instrumental: entry.instrumental,
        syncedLyrics: lineLyrics, format: "lrc", syncLevel: "line",
        provider: entry.provider
      } : null;
    }
    if (prefer === "plain") {
      let plainLyrics = entry.plainLyrics || null;
      if (!plainLyrics && entry.ttml) plainLyrics = ttmlToText(entry.ttml);
      if (!plainLyrics && entry.syncedLyrics) {
        plainLyrics = entry.syncedLyrics.replace(/^\s*\[[^\]]+\]\s*/gm, "").trim() || null;
      }
      return plainLyrics ? {
        track: entry.track, artist: entry.artist, album: entry.album,
        duration: entry.duration, instrumental: entry.instrumental,
        plainLyrics, format: "plain", syncLevel: "none",
        provider: entry.provider
      } : null;
    }
    // "word" remains the default; best available result is preserved for compatibility.
    return entry;
  };
  const selectedResult = (result, metadata) => {
    const projected = preferenceProjection(result);
    return projected ? { ...projected, metadata } : null;
  };

  // Cached lyrics can satisfy only the requested format. Never return a cached
  // word-synced object for a line/plain request without projecting it first.
  if (cached && (prefer !== "line" || cached.provider === "lrclib")) {
    const projectedCached = preferenceProjection({ ...cached, cached: true });
    if (projectedCached) {
      const selectedCached = { ...projectedCached, metadata: await waitForMetadata() };
      return json({
        api: "Adi Lyrics", version: VERSION,
        preference: prefer, found: true, count: 1,
        lyrics: selectedCached, best: selectedCached,
        sources: cached.provider ? [cached.provider] : [],
        providerStatuses: cached.provider ? [{ provider: cached.provider, ok: true, count: 1, matchedCount: 1, status: "cached" }] : []
      });
    }
  }

  const collected = await collectProviderResults(selected, input, prefer, {
    ...runtime,
    // An explicit provider request has no competing providers to wait for; let
    // it use its full provider budget instead of the no-result cutoff.
    noResultBudgetMs: provider ? runtime.providerTimeoutMs : runtime.noResultBudgetMs
  });
  const statuses = [...collected.statuses];
  let evaluation = evaluateCandidateResults(collected.results, input, prefer);
  if (!evaluation.matching.length && !provider) {
    const popcat = providers.find(item => item.id === "popcat");
    const popcatHandle = startProvider(popcat, input, runtime.fallbackTimeoutMs);
    const outcome = await popcatHandle.outcome;
    if (outcome.ok) {
      evaluation = evaluateCandidateResults(outcome.results, input, prefer);
      statuses.push({
        provider: "popcat", ok: evaluation.matching.length > 0,
        count: evaluation.matching.length, fallback: true
      });
    } else {
      statuses.push({
        provider: "popcat", ok: false,
        error: providerErrorState(outcome.error) === "timeout" ? "timeout" : "unavailable",
        detail: String(outcome.error?.message || "Provider request failed").slice(0, 120),
        retryAfter: outcome.error?.retryAfter || null,
        fallback: true
      });
    }
  }
  const matchingCounts = new Map();
  for (const result of evaluation.matching) matchingCounts.set(result.provider, (matchingCounts.get(result.provider) || 0) + 1);
  const eligibleCounts = new Map();
  for (const result of evaluation.results) eligibleCounts.set(result.provider, (eligibleCounts.get(result.provider) || 0) + 1);
  const providerStatuses = statuses.map(status => {
    const matchedCount = matchingCounts.get(status.provider) || 0;
    const eligibleCount = eligibleCounts.get(status.provider) || 0;
    // Every provider status must expose a string state. A fallback attempt that
    // returned nothing has ok:false but no error, so default it to "no_lyrics".
    const state = !status.ok ? (status.error || "no_lyrics") :
      eligibleCount > 0 ? "available" :
      matchedCount > 0 ? "format_unavailable" :
      status.count > 0 ? "no_match" : "no_lyrics";
    return { ...status, matchedCount, eligibleCount, status: state };
  });

  const results = evaluation.results;
  const best = results[0] || null;
  const selectedLyrics = best ? selectedResult(best, await waitForMetadata()) : null;
  const syllableCandidate = results.find(hasSyllableSync) || null;
  // Cache writes happen after the response payload is ready; a slow database
  // must not add latency to the lyrics response.
  if (syllableCandidate) void writeSyllableCache(input, syllableCandidate);

  const sources = [...new Set(results.map(result => result.provider).filter(Boolean))];

  // Return only the requested lyric plus matching providers.
  return json({
    api: "Adi Lyrics",
    version: VERSION,
    preference: prefer,
    found: Boolean(selectedLyrics),
    count: selectedLyrics ? 1 : 0,
    lyrics: selectedLyrics,
    best: selectedLyrics,
    sources,
    providerStatuses
  });
}


// Vercel Node.js functions use the Node request/response interface.
// Adapt the Fetch-style internal response to Node's ServerResponse.
export default async function handler(req, res) {
  try {
    const response = await handle(req);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.end(await response.text());
  } catch (error) {
    console.error("Adi Lyrics handler failed:", error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("access-control-allow-origin", "*");
    }
    res.end(JSON.stringify({ error: "internal_error", message: "The lyrics API encountered an unexpected error." }));
  }
}
