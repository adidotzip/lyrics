#!/usr/bin/env node
// Measure uncached provider resolution latency against a running Adi Lyrics server.
//
//   npm start
//   npm run bench
//   node scripts/bench-lyrics.mjs --base http://localhost:3000 "Track|Artist" ...
//
// Defaults cover a handful of popular songs. For pure resolver latency, run the
// server without a database (TURSO_DATABASE_URL=) or use songs not yet cached;
// cache hits are labelled in the output because they skip provider fan-out.

const DEFAULT_BASE = process.env.LYRICS_BASE_URL || "http://localhost:3000";
const DEFAULT_SONGS = [
  "Blinding Lights|The Weeknd",
  "Shape of You|Ed Sheeran",
  "E85|Don Toliver",
  "Bohemian Rhapsody|Queen",
  "Espresso|Sabrina Carpenter"
];

function usage() {
  console.log(`Usage: node scripts/bench-lyrics.mjs [options] ["Track|Artist" ...]

Options:
  --base <url>     Server origin (default: ${DEFAULT_BASE})
  --prefer <mode>  word, line, plain or best (default: word)
  --help           Show this help

Each positional argument is "Track|Artist" (or just a search query).
The API must be running; results show cache status, provider, format and timing.`);
}

function parseArgs(argv) {
  const options = { base: DEFAULT_BASE, prefer: "word", songs: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--base") {
      options.base = argv[++index];
      if (!options.base) throw new Error("--base requires a URL");
    } else if (arg === "--prefer") {
      options.prefer = argv[++index];
      if (!options.prefer) throw new Error("--prefer requires a mode");
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      options.songs.push(arg);
    }
  }
  if (!options.songs.length) options.songs = DEFAULT_SONGS;
  options.base = options.base.replace(/\/+$/, "");
  return options;
}

function lyricUrl(base, song, prefer) {
  const [track, artist = ""] = song.split("|").map(part => part.trim());
  const params = new URLSearchParams();
  if (track) params.set("track", track);
  if (artist) params.set("artist", artist);
  params.set("prefer", prefer);
  return `${base}/api/lyrics?${params.toString()}`;
}

function percentile(sorted, fraction) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return sorted[index];
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    usage();
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    usage();
    return;
  }

  console.log(`Adi Lyrics benchmark -> ${options.base} (prefer=${options.prefer}, songs=${options.songs.length})\n`);
  const timings = [];
  const uncachedTimings = [];
  let found = 0;
  let cached = 0;
  let requestsFailed = 0;

  for (const [index, song] of options.songs.entries()) {
    const started = performance.now();
    try {
      const response = await fetch(lyricUrl(options.base, song, options.prefer), {
        signal: AbortSignal.timeout(60000)
      });
      const elapsed = Math.round(performance.now() - started);
      const data = await response.json().catch(() => ({}));
      timings.push(elapsed);
      const cacheHeader = response.headers.get("x-lyrics-cache") || "none";
      const isCached = cacheHeader === "HIT" || cacheHeader === "COMMUNITY" || data.cached === true;
      if (isCached) cached += 1;
      else uncachedTimings.push(elapsed);
      if (data.found) found += 1;
      if (!response.ok) requestsFailed += 1;
      const statuses = Array.isArray(data.providerStatuses) ? data.providerStatuses : [];
      const okProviders = statuses.filter(item => item.ok).length;
      const lyric = data.lyrics || data.best || {};
      console.log(`${index + 1}. ${song}`);
      console.log(`   HTTP ${response.status}  found=${Boolean(data.found)}  provider=${lyric.provider || "-"}  format=${lyric.format || "-"}  cache=${cacheHeader}  ${elapsed} ms`);
      console.log(`   providers ok=${okProviders}/${statuses.length}  sources=${JSON.stringify(data.sources || [])}`);
    } catch (error) {
      requestsFailed += 1;
      const elapsed = Math.round(performance.now() - started);
      console.log(`${index + 1}. ${song}`);
      console.log(`   FAILED after ${elapsed} ms: ${error?.message || error}`);
    }
  }

  const sorted = [...timings].sort((a, b) => a - b);
  const sortedUncached = [...uncachedTimings].sort((a, b) => a - b);
  const mean = timings.length ? Math.round(timings.reduce((sum, value) => sum + value, 0) / timings.length) : 0;
  console.log("");
  console.log(`Summary: requests=${options.songs.length} found=${found} cached=${cached} failed=${requestsFailed}`);
  console.log(`  all:      p50=${percentile(sorted, 0.5)} ms  p95=${percentile(sorted, 0.95)} ms  mean=${mean} ms`);
  if (sortedUncached.length) {
    console.log(`  uncached: p50=${percentile(sortedUncached, 0.5)} ms  p95=${percentile(sortedUncached, 0.95)} ms  (n=${sortedUncached.length})`);
  }
  if (cached > 0) {
    console.log("  Note: cache hits skip provider fan-out. Use a fresh database or uncached songs for resolver latency.");
  }
  if (requestsFailed) process.exitCode = 1;
}

await main();
