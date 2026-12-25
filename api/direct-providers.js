import { createHmac } from "node:crypto";

function decodeHtmlEntities(value) {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos|nbsp);/gi, (entity, ref) => {
    const name = ref.toLowerCase();
    if (name === "amp") return "&";
    if (name === "lt") return "<";
    if (name === "gt") return ">";
    if (name === "quot") return '"';
    if (name === "apos") return "'";
    if (name === "nbsp") return " ";
    const codePoint = name.startsWith("#x")
      ? Number.parseInt(name.slice(2), 16)
      : Number.parseInt(name.slice(1), 10);
    const surrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
    return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff && !surrogate
      ? String.fromCodePoint(codePoint)
      : entity;
  });
}

function stripHtmlText(source) {
  const value = String(source ?? "");
  const lower = value.toLowerCase();
  const output = [];
  let index = 0;
  while (index < value.length) {
    if (value.startsWith("<!--", index)) {
      const end = value.indexOf("-->", index + 4);
      index = end < 0 ? value.length : end + 3;
      continue;
    }
    if (value[index] === "<" && /[A-Za-z/!?]/.test(value[index + 1] ?? "")) {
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
      if (end < value.length) {
        const rawTag = value.slice(index, end + 1);
        const name = rawTag.match(/^<\s*\/?\s*([a-z][a-z0-9:-]*)/i)?.[1]?.toLowerCase() ?? "";
        const closing = /^<\s*\//.test(rawTag);
        if (!closing && (name === "script" || name === "style")) {
          const closeStart = lower.indexOf("</" + name, end + 1);
          if (closeStart < 0) {
            index = value.length;
            continue;
          }
          const closeEnd = value.indexOf(">", closeStart + name.length + 2);
          index = closeEnd < 0 ? value.length : closeEnd + 1;
          continue;
        }
        if (name === "br" || (closing && ["p", "div", "li", "tr"].includes(name))) {
          output.push("\n");
        }
        index = end + 1;
        continue;
      }
    }
    output.push(value[index]);
    index += 1;
  }
  return decodeHtmlEntities(output.join("")).replace(/[ \t]+\n/g, "\n").trim();
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

// LRC timestamps are [mm:ss.cc]. Formatting the fractional part as a raw
// division result produced invalid stamps such as [00:012.3] whenever the
// centiseconds ended in zero, so pad minutes, seconds and centiseconds apart.
export function formatLrcTimestamp(milliseconds) {
  const value = Number(milliseconds);
  if (!Number.isFinite(value)) return null;
  const centiseconds = Math.max(0, Math.floor(value / 10));
  const minutes = Math.floor(centiseconds / 6000);
  const seconds = Math.floor((centiseconds % 6000) / 100);
  const fraction = centiseconds % 100;
  return `[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(fraction).padStart(2, "0")}]`;
}

function makeLrc(lines) {
  if (!Array.isArray(lines)) return null;
  const output = [];
  for (const line of lines) {
    const time = Number(line?.startTimeMs ?? line?.timeMs ?? line?.time);
    const words = firstString(line?.words, line?.text, line?.lineLyric);
    if (!Number.isFinite(time) || !words) continue;
    const stamp = formatLrcTimestamp(time);
    if (stamp) output.push(`${stamp}${words}`);
  }
  return output.length ? output.join("\n") : null;
}


function parseNeteaseYrc(value) {
  if (typeof value !== "string" || !value.trim()) return [];
  const rows = [];
  for (const source of value.split(/\r?\n/)) {
    const line = source.match(/^\[(\d+),(\d+)\](.*)$/);
    if (!line) continue;
    const startTimeMs = Number(line[1]);
    const syllables = [];
    const tokenPattern = /\((\d+),(\d+),\d+\)([^()]*)/g;
    let token;
    while ((token = tokenPattern.exec(line[3])) !== null) {
      if (!token[3]) continue;
      syllables.push({ startTimeMs: Number(token[1]), durationMs: Number(token[2]), text: token[3] });
    }
    const words = syllables.map(item => item.text).join("").trim();
    if (Number.isFinite(startTimeMs) && words) rows.push({ startTimeMs, words, syllables });
  }
  return rows;
}

function parseJsonp(value) {
  if (typeof value !== "string") return value;
  const start = value.indexOf("{");
  const end = value.lastIndexOf("}");
  if (start < 0 || end <= start) return value;
  try { return JSON.parse(value.slice(start, end + 1)); } catch { return value; }
}

export function createAdditionalProviders({ request, normalizeMany, normalizedKey }) {
  const providers = [
    {
      id: "netease",
      async search(input) {
        const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
        if (!query) return [];
        const headers = { referer: "https://music.163.com/", "user-agent": "Mozilla/5.0" };
        const params = new URLSearchParams({ type: "1", limit: "8", offset: "0", s: query });
        const data = await request("https://music.163.com/api/search/pc?" + params, { headers });
        const songs = data?.result?.songs;
        if (!Array.isArray(songs)) return [];
        const matches = await Promise.allSettled(songs.slice(0, 5).map(async song => {
          const v1Params = new URLSearchParams({
            id: String(song.id), cp: "false", tv: "0", lv: "0", rv: "0",
            kv: "0", yv: "0", ytv: "0", yrv: "0"
          });
          let lyrics = null;
          try {
            lyrics = await request("https://music.163.com/api/song/lyric/v1?" + v1Params, { headers });
          } catch {}
          const wordLines = parseNeteaseYrc(lyrics?.yrc?.lyric);
          if (wordLines.length) {
            return normalizeMany({
              trackName: song.name,
              artistName: song.artists?.map(item => item.name).filter(Boolean).join(", "),
              albumName: song.album?.name,
              duration: Number(song.duration) > 0 ? Number(song.duration) / 1000 : null,
              plainLyrics: wordLines.map(line => line.words).join("\n"),
              syncLyrics: wordLines,
              hasWordSync: true
            }, "netease");
          }
          let lrc = firstString(lyrics?.lrc?.lyric);
          if (!lrc) {
            const legacyParams = new URLSearchParams({ id: String(song.id), lv: "-1", kv: "-1", tv: "-1" });
            const legacyLyrics = await request("https://music.163.com/api/song/lyric?" + legacyParams, { headers });
            lrc = firstString(legacyLyrics?.lrc?.lyric);
          }
          if (!lrc) return [];
          return normalizeMany({
            trackName: song.name,
            artistName: song.artists?.map(item => item.name).filter(Boolean).join(", "),
            albumName: song.album?.name,
            duration: Number(song.duration) > 0 ? Number(song.duration) / 1000 : null,
            syncedLyrics: /\[\d{1,2}:\d{2}/.test(lrc) ? lrc : null,
            plainLyrics: /\[\d{1,2}:\d{2}/.test(lrc) ? null : lrc
          }, "netease");
        }));
        return matches.flatMap(item => item.status === "fulfilled" ? item.value : []);
      }
    },
    {
      id: "megalobiz",
      async search(input) {
        if (!input.track || !input.artist) return [];
        const searchParams = new URLSearchParams({
          qry: input.artist + "-" + input.track,
          "searchButton.x": "0",
          "searchButton.y": "0"
        });
        const root = "https://www.megalobiz.com";
        const html = await request(root + "/search/all?" + searchParams, {
          headers: { referer: root + "/", "user-agent": "Mozilla/5.0" }
        });
        if (typeof html !== "string") return [];
        const anchors = [...html.matchAll(/<a\b[^>]*href=["'](\/lrc\/maker\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
        const wantedTitle = normalizedKey(input.track);
        const wantedArtist = normalizedKey(input.artist);
        const candidate = anchors.map(match => {
          const label = stripHtmlText(match[2]).replace(/\s+/g, " ").trim();
          const normalized = normalizedKey(label);
          const score = (normalized.includes(wantedTitle) ? 2 : 0) +
            (normalized.includes(wantedArtist) ? 2 : 0);
          return { href: decodeHtmlEntities(match[1]), score };
        }).filter(item => item.score === 4)[0];
        if (!candidate) return [];
        const page = await request(new URL(candidate.href, root).toString(), {
          headers: { referer: root + "/", "user-agent": "Mozilla/5.0" }
        });
        if (typeof page !== "string") return [];
        const details = page.match(/<div\b[^>]*id=["'](?:lrc|lyrics)_[^"']+_details["'][^>]*>([\s\S]*?)<\/div>/i)?.[1];
        if (!details) return [];
        const lyricText = stripHtmlText(details);
        if (!lyricText) return [];
        const isSynced = /\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/.test(lyricText);
        return normalizeMany({
          trackName: input.track,
          artistName: input.artist,
          albumName: input.album,
          duration: input.duration,
          syncedLyrics: isSynced ? lyricText : null,
          plainLyrics: isSynced ? null : lyricText
        }, "megalobiz");
      }
    },
    {
      id: "qqmusic",
      async search(input) {
        const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
        if (!query) return [];
        const searchParams = new URLSearchParams({
          key: query, format: "json", outCharset: "utf-8", platform: "yqq", needNewCode: "0"
        });
        const search = await request(`https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?${searchParams}`, {
          headers: { referer: "https://y.qq.com/" }
        });
        const songs = search?.data?.song?.itemlist || search?.data?.song?.songlist || [];
        if (!Array.isArray(songs)) return [];
        const matches = await Promise.allSettled(songs.slice(0, 3).map(async song => {
          const mid = firstString(song.songmid, song.mid);
          if (!mid) return [];
          const params = new URLSearchParams({
            songmid: mid, format: "json", outCharset: "utf-8", platform: "yqq",
            needNewCode: "0", callback: "MusicJsonCallback"
          });
          const raw = await request(`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?${params}`, {
            headers: { referer: "https://y.qq.com/" }
          });
          const body = parseJsonp(raw);
          if (!body || typeof body !== "object" || Number(body.code) !== 0 || !body.lyric) return [];
          let lyric = String(body.lyric);
          try {
            const decoded = Buffer.from(lyric, "base64").toString("utf8");
            if (/\[\d{1,2}:\d{2}/.test(decoded)) lyric = decoded;
          } catch {}
          return normalizeMany({
            trackName: song.songname || song.name,
            artistName: Array.isArray(song.singer) ? song.singer.map(item => item.name).filter(Boolean).join(", ") : song.singer,
            albumName: song.albumname,
            duration: Number(song.interval) || null,
            syncedLyrics: /\[\d{1,2}:\d{2}/.test(lyric) ? lyric : null,
            plainLyrics: /\[\d{1,2}:\d{2}/.test(lyric) ? null : lyric
          }, "qqmusic");
        }));
        return matches.flatMap(item => item.status === "fulfilled" ? item.value : []);
      }
    },
    {
      id: "kuwo",
      async search(input) {
        const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
        if (!query) return [];
        const params = new URLSearchParams({ key: query, pn: "1", rn: "8", httpsStatus: "1" });
        const headers = { referer: "https://www.kuwo.cn/", "user-agent": "Mozilla/5.0" };
        let search = await request(`https://www.kuwo.cn/api/www/search/searchMusicBykeyWord?${params}`, { headers });
        let songs = search?.data?.list || search?.data?.musicList || [];
        if (!Array.isArray(songs) || !songs.length) {
          const fallbackParams = new URLSearchParams({ client: "kt", all: query, pn: "0", rn: "8", uid: "0", ver: "kwplayer_ar_9.2.2.1", vipver: "1", show_copyright_off: "1", new_format: "1", ft: "music", encoding: "utf8", rformat: "json" });
          const fallback = await request(`https://search.kuwo.cn/r.s?${fallbackParams}`, { headers });
          songs = fallback?.abslist || [];
        }
        if (!Array.isArray(songs)) return [];
        const matches = await Promise.allSettled(songs.slice(0, 3).map(async song => {
          const id = String(song.rid || song.musicrid || song.MUSICRID || song.id || "").replace(/^MUSIC_/, "");
          if (!id) return [];
          const lyricParams = new URLSearchParams({ musicId: id, httpsStatus: "1" });
          let lyric = await request(`https://m.kuwo.cn/newh5/singles/songinfoandlrc?${lyricParams}`, { headers: { ...headers, referer: "https://m.kuwo.cn/" } });
          let rows = lyric?.data?.lrclist || [];
          if (!Array.isArray(rows) || !rows.length) {
            lyric = await request(`https://www.kuwo.cn/openapi/v1/www/lyric/getlyric?${lyricParams}`, { headers });
            rows = lyric?.data?.lrclist || [];
          }
          const lrc = Array.isArray(rows) ? rows.map(row => {
            const seconds = Number(row.time);
            const text = firstString(row.lineLyric, row.lyric);
            if (!Number.isFinite(seconds) || !text) return null;
            const stamp = formatLrcTimestamp(seconds * 1000);
            return stamp ? `${stamp}${text}` : null;
          }).filter(Boolean).join("\n") : "";
          if (!lrc) return [];
          return normalizeMany({
            trackName: firstString(song.name, song.SONGNAME),
            artistName: firstString(song.artist, song.ARTIST),
            albumName: firstString(song.album, song.ALBUM),
            duration: Number(song.duration || song.DURATION) || null,
            syncedLyrics: lrc
          }, "kuwo");
        }));
        return matches.flatMap(item => item.status === "fulfilled" ? item.value : []);
      }
    },
    {
      id: "migu",
      async search(input) {
        const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
        if (!query) return [];
        const params = new URLSearchParams({ keyword: query, type: "2", rows: "10", pgc: "1" });
        const search = await request(`https://m.music.migu.cn/migu/remoting/scr_search_tag?${params}`, {
          headers: { referer: "https://m.music.migu.cn/", "user-agent": "Mozilla/5.0" }
        });
        const songs = search?.musics || search?.data?.list || [];
        if (!Array.isArray(songs)) return [];
        const matches = await Promise.allSettled(songs.slice(0, 3).map(async song => {
          const cid = firstString(song.copyrightId, song.cid, song.id);
          if (!cid) return [];
          const lyric = await request(`https://music.migu.cn/v3/api/music/audioPlayer/getLyric?copyrightId=${encodeURIComponent(cid)}`, {
            headers: { referer: "https://music.migu.cn/", "user-agent": "Mozilla/5.0" }
          });
          const raw = firstString(lyric?.lyric, lyric?.data?.lyric, lyric?.lyricContent, lyric?.data?.lyricContent);
          if (!raw) return [];
          return normalizeMany({
            trackName: firstString(song.songName, song.name),
            artistName: firstString(song.singerName, song.singer),
            albumName: firstString(song.albumName),
            duration: Number(song.duration) || null,
            syncedLyrics: /\[\d{1,2}:\d{2}/.test(raw) ? raw : null,
            plainLyrics: /\[\d{1,2}:\d{2}/.test(raw) ? null : raw
          }, "migu");
        }));
        return matches.flatMap(item => item.status === "fulfilled" ? item.value : []);
      }
    },
    {
      id: "lyricsovh",
      async search(input) {
        const artist = input.artist;
        const title = input.track || input.query;
        if (!artist || !title) return [];
        const data = await request(`https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`);
        const lyrics = firstString(data?.lyrics);
        if (!lyrics) return [];
        return normalizeMany({ trackName: input.track, artistName: artist, albumName: input.album, plainLyrics: lyrics }, "lyricsovh");
      }
    },
    {
      id: "apple-music",
      async search(input) {
        const token = (process.env.APPLE_MUSIC_DEVELOPER_TOKEN || "").trim();
        if (!token) return [];
        const term = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
        if (!term) return [];
        const searchParams = new URLSearchParams({ term, entity: "song", limit: "5", country: (process.env.APPLE_MUSIC_STOREFRONT || "us").toLowerCase() });
        const catalog = await request(`https://itunes.apple.com/search?${searchParams}`);
        const items = Array.isArray(catalog?.results) ? catalog.results : [];
        const wantedTitle = normalizedKey(input.track || "");
        const wantedArtist = normalizedKey(input.artist || "");
        const ranked = items.map(item => {
          const title = normalizedKey(item.trackName || "");
          const artist = normalizedKey(item.artistName || "");
          const score = (title === wantedTitle ? 8 : title.includes(wantedTitle) || wantedTitle.includes(title) ? 3 : -20) +
            (artist === wantedArtist ? 7 : artist.includes(wantedArtist) || wantedArtist.includes(artist) ? 3 : -20);
          return { item, score };
        }).sort((a, b) => b.score - a.score);
        const best = ranked[0];
        if (!best?.item?.trackId || (input.track && input.artist && best.score < 10)) return [];
        const lyrics = await request(`https://amp-api.music.apple.com/v1/catalog/${encodeURIComponent((process.env.APPLE_MUSIC_STOREFRONT || "us").toLowerCase())}/songs/${best.item.trackId}/lyrics`, {
          headers: { authorization: `Bearer ${token}`, origin: "https://music.apple.com", referer: "https://music.apple.com/" }
        });
        const data = lyrics?.data?.[0]?.attributes || lyrics?.data?.[0] || lyrics?.attributes || lyrics;
        const ttml = firstString(data?.ttml, data?.text, data?.lyrics);
        if (!ttml) return [];
        return normalizeMany({ trackName: best.item.trackName, artistName: best.item.artistName,
          albumName: best.item.collectionName, duration: Number(best.item.trackTimeMillis) / 1000,
          ttml: /<tt\b/i.test(ttml) ? ttml : null, plainLyrics: /<tt\b/i.test(ttml) ? null : ttml }, "apple-music");
      }
    },
    {
      id: "musixmatch",
      async search(input) {
        const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
        if (!query) return [];
        const root = "https://apic-desktop.musixmatch.com/ws/1.1";
        const appId = "web-desktop-app-v1.0";
        const headers = { "user-agent": "Mozilla/5.0", referer: "https://www.musixmatch.com/", origin: "https://www.musixmatch.com" };
        let signingSecret = null;
        try {
          const page = await request("https://www.musixmatch.com/search", { headers });
          const scriptPath = typeof page === "string" ? page.match(/src=["\']([^"\']*_app[^"\']+\.js)["\']/)?.[1] : null;
          if (scriptPath) {
            const scriptUrl = scriptPath.startsWith("http") ? scriptPath : new URL(scriptPath, "https://www.musixmatch.com").toString();
            const script = await request(scriptUrl, { headers });
            const encoded = typeof script === "string" ? script.match(/from\(["\']([A-Za-z0-9+/=]+)["\']\)\s*\.split/)?.[1] : null;
            if (encoded) signingSecret = Buffer.from(encoded.split("").reverse().join(""), "base64").toString("utf8");
          }
        } catch {}
        const signed = url => {
          if (!signingSecret) return url;
          const date = new Date();
          const day = `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}`;
          const signature = createHmac("sha256", signingSecret).update(`${url}${day}`).digest("base64");
          return `${url}&signature=${encodeURIComponent(signature)}&signature_protocol=sha256`;
        };
        const call = url => request(signed(url), { headers });
        const tokenResponse = await call(`${root}/token.get?app_id=${appId}`);
        const userToken = firstString(tokenResponse?.message?.body?.user_token);
        if (!userToken) return [];
        const params = new URLSearchParams({ app_id: appId, usertoken: userToken, q: query, page_size: "5", page: "1", s_track_rating: "desc", f_has_lyrics: "1" });
        const search = await call(`${root}/track.search?${params}`);
        const tracks = search?.message?.body?.track_list || [];
        if (!Array.isArray(tracks)) return [];
        const matches = await Promise.allSettled(tracks.slice(0, 3).map(async entry => {
          const track = entry.track || {};
          if (!track.track_id) return [];
          const lyricParams = new URLSearchParams({ app_id: appId, usertoken: userToken, track_id: String(track.track_id), subtitle_format: "lrc" });
          let lyricData = await call(`${root}/track.subtitle.get?${lyricParams}`);
          let raw = firstString(lyricData?.message?.body?.subtitle?.subtitle_body);
          if (raw) {
            try {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed)) raw = parsed.map(line => {
                const seconds = Number(line?.time?.total);
                const words = firstString(line?.text);
                if (!Number.isFinite(seconds) || !words) return "";
                const stamp = formatLrcTimestamp(seconds * 1000);
                return stamp ? `${stamp}${words}` : "";
              }).filter(Boolean).join("\n");
            } catch {}
          }
          if (!raw) {
            lyricData = await call(`${root}/track.lyrics.get?${new URLSearchParams({ app_id: appId, usertoken: userToken, track_id: String(track.track_id) })}`);
            raw = firstString(lyricData?.message?.body?.lyrics?.lyrics_body);
          }
          if (!raw) return [];
          return normalizeMany({ trackName: track.track_name, artistName: track.artist_name,
            albumName: track.album_name, duration: Number(track.track_length) || null,
            syncedLyrics: /\[\d{1,2}:\d{2}/.test(raw) ? raw : null,
            plainLyrics: /\[\d{1,2}:\d{2}/.test(raw) ? null : raw }, "musixmatch");
        }));
        return matches.flatMap(item => item.status === "fulfilled" ? item.value : []);
      }
    },
    {
      id: "youtube-music",
      async search(input) {
        const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
        if (!query) return [];
        const cookies = (process.env.YT_MUSIC_COOKIES || "").trim();
        const headers = {
          "content-type": "application/json", origin: "https://music.youtube.com",
          referer: "https://music.youtube.com/", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
          ...(cookies ? { cookie: cookies } : {})
        };
        const home = await request("https://music.youtube.com/", { headers: { ...headers, "content-type": "text/html" } });
        const html = typeof home === "string" ? home : "";
        const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
        const clientVersion = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] || "1.20250101.01.00";
        if (!apiKey) return [];
        const context = { client: { clientName: "WEB_REMIX", clientVersion, hl: "en", gl: "US" } };
        const search = await request(`https://music.youtube.com/youtubei/v1/search?key=${encodeURIComponent(apiKey)}`, {
          method: "POST", headers, body: JSON.stringify({ context, query, params: "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D" })
        });
        const shelves = search?.contents?.tabbedSearchResultsRenderer?.tabs?.flatMap(tab =>
          tab?.tabRenderer?.content?.sectionListRenderer?.contents || []) || [];
        const videoIds = [];
        for (const shelf of shelves) {
          const rows = shelf?.musicShelfRenderer?.contents || [];
          for (const row of rows) {
            const renderer = row?.musicResponsiveListItemRenderer;
            // playlistSetVideoId identifies an entry inside a playlist, not a
            // playable video. The watch endpoint is the only valid videoId here.
            const id = firstString(
              renderer?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playEndpoint?.watchEndpoint?.videoId,
              renderer?.playlistItemData?.videoId);
            if (id) videoIds.push(id);
          }
        }
        if (!videoIds.length) return [];
        const next = await request(`https://music.youtube.com/youtubei/v1/next?key=${encodeURIComponent(apiKey)}`, {
          method: "POST", headers, body: JSON.stringify({ context, videoId: videoIds[0] })
        });
        const tabs = next?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
        const lyricsTab = tabs.find(tab => {
          const browseId = tab?.tabRenderer?.endpoint?.browseEndpoint?.browseId || "";
          return browseId.startsWith("MPLYt_") || /lyrics/i.test(JSON.stringify(tab?.tabRenderer?.title || {}));
        });
        const browseId = firstString(lyricsTab?.tabRenderer?.endpoint?.browseEndpoint?.browseId);
        if (!browseId) return [];
        const browse = await request(`https://music.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}`, {
          method: "POST", headers, body: JSON.stringify({ context, browseId })
        });
        const sections = browse?.contents?.sectionListRenderer?.contents || [];
        const textRuns = sections.flatMap(section => section?.musicDescriptionShelfRenderer?.description?.runs || []);
        const plain = textRuns.map(run => run.text || "").join("").trim();
        if (!plain) return [];
        return normalizeMany({ trackName: input.track || query, artistName: input.artist,
          plainLyrics: plain, duration: input.duration }, "youtube-music");
      }
    },
    {
      id: "deezer",
      async search(input) {
        const arl = process.env.DEEZER_ARL;
        if (!arl) return [];
        const query = [input.track, input.artist].filter(Boolean).join(" ") || input.query;
        if (!query) return [];
        const searchParams = new URLSearchParams({ q: query, limit: "8" });
        const search = await request(`https://api.deezer.com/search?${searchParams}`);
        const tracks = search?.data;
        if (!Array.isArray(tracks)) return [];
        const headers = {
          cookie: `arl=${arl}`,
          origin: "https://www.deezer.com",
          referer: "https://www.deezer.com/",
          "content-type": "application/json",
          "user-agent": "Mozilla/5.0"
        };
        const authParams = new URLSearchParams({
          api_version: "1.0", api_token: "null", input: "3", method: "deezer.getUserData"
        });
        const userData = await request(`https://www.deezer.com/ajax/gw-light.php?${authParams}`, { headers });
        const apiToken = firstString(userData?.results?.checkForm);
        if (!apiToken) return [];
        const matches = await Promise.allSettled(tracks.slice(0, 3).map(async track => {
          const params = new URLSearchParams({
            api_version: "1.0", api_token: apiToken, input: "3", method: "song.getLyrics"
          });
          const data = await request(`https://www.deezer.com/ajax/gw-light.php?${params}`, {
            method: "POST", headers, body: JSON.stringify({ sng_id: String(track.id) })
          });
          const result = data?.results;
          if (!result || typeof result !== "object") return [];
          const syncLines = Array.isArray(result.LYRICS_SYNC_JSON) ? result.LYRICS_SYNC_JSON : [];
          const syncedLyrics = syncLines.map(line => {
            const timestamp = firstString(line?.lrc_timestamp);
            const text = firstString(line?.line);
            return timestamp && text ? `${timestamp}${timestamp.endsWith("]") ? "" : " "}${text}` : null;
          }).filter(Boolean).join("\n") || makeLrc(syncLines);
          const plainLyrics = firstString(result.LYRICS_TEXT);
          if (!syncedLyrics && !plainLyrics) return [];
          return normalizeMany({
            trackName: track.title,
            artistName: track.artist?.name,
            albumName: track.album?.title,
            duration: Number(track.duration) || null,
            syncedLyrics: syncedLyrics || null,
            plainLyrics: syncedLyrics ? null : plainLyrics
          }, "deezer");
        }));
        return matches.flatMap(item => item.status === "fulfilled" ? item.value : []);
      }
    },
  ];
  return providers;
}
