const USER_AGENT = "AdiLyrics/0.3.5 (https://github.com/adidotzip/lyrics)";
const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map();
let lastRequestAt = 0;
let requestQueue = Promise.resolve();

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type"
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { ...cors, "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=60, stale-while-revalidate=300" }
  });
}

async function fetchMusicBrainz(url) {
  const task = requestQueue.then(async () => {
    const wait = Math.max(0, 1000 - (Date.now() - lastRequestAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    lastRequestAt = Date.now();
    const response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": USER_AGENT }
    });
    if (!response.ok) {
      const error = new Error("MusicBrainz returned HTTP " + response.status);
      error.status = response.status;
      throw error;
    }
    return response.json();
  });
  requestQueue = task.then(() => undefined, () => undefined);
  return task;
}

export default async function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    Object.entries(cors).forEach(([key, value]) => res.setHeader(key, value));
    return res.end();
  }
  if (req.method !== "GET") {
    const response = json({ error: "method_not_allowed" }, 405);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    return res.end(await response.text());
  }

  const query = (url.searchParams.get("q") || "").trim().replace(/\\s+/g, " ");
  if (!query) {
    const response = json({ error: "missing_query", message: "Provide q." }, 400);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    return res.end(await response.text());
  }

  const limitValue = Number(url.searchParams.get("limit") || 20);
  const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(50, Math.floor(limitValue))) : 20;
  const cacheKey = query.toLowerCase() + ":" + limit;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    const response = json({ source: "musicbrainz", query, cached: true, ...cached.data });
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    return res.end(await response.text());
  }

  try {
    const params = new URLSearchParams({ query, fmt: "json", limit: String(limit) });
    const data = await fetchMusicBrainz("https://musicbrainz.org/ws/2/artist/?" + params);
    const results = (Array.isArray(data?.artists) ? data.artists : []).map(artist => ({
      id: artist.id || null,
      artistId: artist.id || null,
      artist: artist.name || null,
      name: artist.name || null,
      sortName: artist["sort-name"] || null,
      disambiguation: artist.disambiguation || null,
      type: artist.type || null,
      country: artist.country || null,
      beginDate: artist["life-span"]?.begin || null,
      endDate: artist["life-span"]?.end || null,
      ended: artist["life-span"]?.ended === true,
      score: Number.isFinite(Number(artist.score)) ? Number(artist.score) : null,
      url: artist.id ? "https://musicbrainz.org/artist/" + artist.id : null
    })).filter(artist => artist.id && artist.artist);
    const payload = { resultCount: results.length, results };
    cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, data: payload });
    const response = json({ source: "musicbrainz", query, cached: false, ...payload });
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    return res.end(await response.text());
  } catch (error) {
    console.error("MusicBrainz artist search failed:", error?.message || "unknown error");
    const status = error?.status === 503 ? 503 : 502;
    const response = json({
      source: "musicbrainz",
      error: error?.status === 503 ? "musicbrainz_rate_limited" : "musicbrainz_unavailable",
      message: error?.status === 503
        ? "MusicBrainz is temporarily rate-limiting requests. Please retry shortly."
        : "MusicBrainz artist search is temporarily unavailable."
    }, status);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    return res.end(await response.text());
  }
}
