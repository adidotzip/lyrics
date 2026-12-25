import { parse as parseYaml } from "yaml";
import { XMLValidator } from "fast-xml-parser";

const LRC_METADATA = new Set([
  "ti", "ar", "al", "by", "re", "ve", "length", "offset", "kana", "la", "au", "tool", "id"
]);

const TTML_TAGS = new Set([
  "tt", "head", "metadata", "body", "div", "p", "span", "br",
  "styling", "style", "layout", "region", "set", "agent"
]);

const COMMON_TLDS = new Set([
  "com", "org", "net", "edu", "gov", "mil", "io", "co", "ai", "app", "dev", "me", "info", "biz", "tv", "gg"
]);

function removeXmlComments(source) {
  const output = [];
  let index = 0;
  while (index < source.length) {
    if (source.startsWith("<!--", index)) {
      const end = source.indexOf("-->", index + 4);
      index = end < 0 ? source.length : end + 3;
    } else {
      output.push(source[index]);
      index += 1;
    }
  }
  return output.join("");
}

function removeCdataSections(source) {
  const output = [];
  let index = 0;
  while (index < source.length) {
    if (source.startsWith("<![CDATA[", index)) {
      const end = source.indexOf("]]>", index + 9);
      index = end < 0 ? source.length : end + 3;
    } else {
      output.push(source[index]);
      index += 1;
    }
  }
  return output.join("");
}

function stripTestMarkup(source) {
  const output = [];
  let index = 0;
  while (index < source.length) {
    if (source.startsWith("<!--", index)) {
      const end = source.indexOf("-->", index + 4);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", index)) {
      const end = source.indexOf("]]>", index + 9);
      if (end < 0) { output.push(source.slice(index + 9)); break; }
      output.push(source.slice(index + 9, end));
      index = end + 3;
      continue;
    }
    if (source[index] === "<" && /[A-Za-z/!?]/.test(source[index + 1] ?? "")) {
      let end = index + 1;
      let quote = "";
      for (; end < source.length; end += 1) {
        const char = source[end];
        if (quote) {
          if (char === quote) quote = "";
        } else if (char === '"' || char === "'") {
          quote = char;
        } else if (char === ">") {
          break;
        }
      }
      if (end < source.length) {
        const tag = source.slice(index, end + 1);
        const name = tag.match(/^<\s*\/?\s*([a-z][a-z0-9:-]*)/i)?.[1]?.toLowerCase();
        if (name === "br") output.push("\n");
        index = end + 1;
        continue;
      }
    }
    output.push(source[index]);
    index += 1;
  }
  return output.join("");
}

function baseResult(overrides = {}) {
  return {
    valid: false,
    message: "",
    lyrics: "",
    format: "plain",
    isLrc: false,
    isTtml: false,
    isYaml: false,
    isSrt: false,
    isVtt: false,
    isJson: false,
    plainLyrics: "",
    syncedLyrics: null,
    ttml: null,
    syncLevel: "none",
    duration: null,
    ...overrides
  };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasDisallowedDomain(text) {
  const candidates = text.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi) || [];
  return candidates.some(host => {
    const parts = host.toLowerCase().split(".");
    const tld = parts.at(-1);
    return parts.length >= 2 && tld && COMMON_TLDS.has(tld) && !/^\d+$/.test(parts[0]);
  });
}

function validateLyricText(lyrics) {
  if (typeof lyrics !== "string" || lyrics.length < 10 || lyrics.length > 30000) {
    return "Lyrics must be between 10 and 30,000 characters.";
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(lyrics)) {
    return "Remove hidden control characters and try again.";
  }
  if (
    /\b(?:https?|ftp|file|data|javascript|mailto):|\bwww\.|\b(?:\d{1,3}\.){3}\d{1,3}\b/i.test(lyrics) ||
    hasDisallowedDomain(lyrics) ||
    /\[[^\]]{1,160}\]\(\s*[^)]+\)/.test(lyrics) ||
    /<\/?[a-z][^>]*>|<\s*!doctype|<\?xml/i.test(lyrics)
  ) {
    return "Links and HTML are not allowed. Submit lyrics as plain text.";
  }
  if (
    /```|`[^`\n]+`|(?:^|\n)\s*#!|\b(?:eval|document\.cookie|window\.location|process\.env)\b|=>|\$\{|\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|\bfunction\s+[A-Za-z_$][\w$]*\s*\(|\bconsole\.(?:log|warn|error)\s*\(|\balert\s*\(/i.test(lyrics)
  ) {
    return "Code or executable content is not allowed.";
  }

  const lines = lyrics.split("\n");
  if (lines.length > 600 || lines.some(line => line.length > 500)) {
    return "Keep lyrics under 600 lines and 500 characters per line.";
  }
  return "";
}

function ttmlTime(milliseconds) {
  const total = Math.max(0, Math.round(milliseconds));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const fraction = total % 1000;
  const pad = (value, length = 2) => String(value).padStart(length, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(fraction, 3)}`;
}

function formatLrcTimestamp(ms) {
  const clamped = Math.max(0, Math.round(ms));
  const minutes = Math.floor(clamped / 60000);
  const seconds = Math.floor((clamped % 60000) / 1000);
  const hundredths = Math.floor((clamped % 1000) / 10);
  const pad = n => String(n).padStart(2, "0");
  return `[${pad(minutes)}:${pad(seconds)}.${pad(hundredths)}]`;
}

function parseLrcTimeToMs(minStr, secStr, fracStr) {
  const minutes = Number(minStr);
  const seconds = Number(secStr);
  if (minutes > 999 || seconds > 59) return null;
  let ms = 0;
  if (fracStr) {
    ms = fracStr.length === 3
      ? Number(fracStr)
      : Number(fracStr.padEnd(2, "0")) * 10;
  }
  return minutes * 60000 + seconds * 1000 + ms;
}

function xmlText(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeXmlText(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, ref) => {
    const lower = ref.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const codePoint = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : Number.parseInt(lower.slice(1), 10);
    return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
      ? String.fromCodePoint(codePoint)
      : entity;
  });
}

function isLrcLine(line) {
  const rest = line.trim();
  if (!rest) return true;
  const metadata = rest.match(/^\[([a-z]+):([^\]]*)\]$/i);
  if (metadata) return LRC_METADATA.has(metadata[1].toLowerCase());

  let cursor = rest;
  let timestamps = 0;
  while (cursor.startsWith("[")) {
    const match = cursor.match(/^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/);
    if (!match) break;
    if (parseLrcTimeToMs(match[1], match[2], match[3]) === null) return false;
    timestamps += 1;
    cursor = cursor.slice(match[0].length);
  }
  return timestamps > 0 && cursor.trim().length > 0;
}

function parseLrcLyrics(lyrics, lines) {
  if (!lines.every(isLrcLine)) {
    return baseResult({
      message: "This looks like LRC. Every lyric line needs a valid [mm:ss.xx] timestamp, and seconds must be 00–59.",
      lyrics
    });
  }

  let offsetMs = 0;
  const syncedLines = [];
  const plainLines = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const metaMatch = trimmed.match(/^\[([a-z]+):([^\]]*)\]$/i);
    if (metaMatch) {
      if (metaMatch[1].toLowerCase() === "offset") {
        const parsedOffset = Number(metaMatch[2].trim());
        if (Number.isFinite(parsedOffset) && Math.abs(parsedOffset) <= 600000) {
          offsetMs = parsedOffset;
        }
      }
      continue;
    }

    let cursor = trimmed;
    const times = [];
    while (cursor.startsWith("[")) {
      const m = cursor.match(/^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/);
      if (!m) break;
      const ms = parseLrcTimeToMs(m[1], m[2], m[3]);
      if (ms !== null) times.push(ms + offsetMs);
      cursor = cursor.slice(m[0].length);
    }

    const text = cursor.trim();
    if (!text) continue;
    plainLines.push(text);
    const formattedTimes = times.map(formatLrcTimestamp).join("");
    syncedLines.push(`${formattedTimes} ${text}`);
  }

  const plainLyrics = plainLines.join("\n").trim();
  const contentError = validateLyricText(plainLyrics);
  if (contentError) return baseResult({ message: contentError, lyrics });

  const syncedLyrics = syncedLines.join("\n");
  return baseResult({
    valid: true,
    lyrics,
    format: "lrc",
    isLrc: true,
    plainLyrics,
    syncedLyrics,
    syncLevel: "line"
  });
}

function parseTtmlLyrics(source) {
  const sourceWithoutComments = removeXmlComments(source);
  const sourceWithoutCdata = removeCdataSections(sourceWithoutComments);
  const rootSource = sourceWithoutComments.replace(/^\s*<\?xml[^?]*\?>\s*/i, "").trimStart();

  if (
    /<!DOCTYPE|<!ENTITY|<\?(?!xml\b)/i.test(source) ||
    !/^<(?:(?:[\w.-]+):)?tt(?:\s|>)/i.test(rootSource) ||
    XMLValidator.validate(source) !== true
  ) {
    return baseResult({ message: "TTML must be a valid timed-text document.", lyrics: source });
  }

  const tagPattern = /<\/?\s*([\w:.-]+)\b([^<>]*)>/g;
  for (const [, qualifiedName, attributes] of sourceWithoutCdata.matchAll(tagPattern)) {
    const localName = qualifiedName.split(":").at(-1).toLowerCase();
    if (!TTML_TAGS.has(localName)) {
      return baseResult({ message: "TTML contains unsupported markup.", lyrics: source });
    }
    for (const [, attrName] of attributes.matchAll(/\s+([A-Za-z_][\w:.-]*)\s*=/g)) {
      if (!/^(?:xmlns(?::[\w.-]+)?|xml:(?:lang|space|id)|begin|end|dur|style|region|id|type|role|agent|(?:ttm|tts|ttp|ebutts|itunes):[\w.-]+)$/i.test(attrName)) {
        return baseResult({ message: "TTML contains unsupported attributes.", lyrics: source });
      }
    }
  }

  const paragraphs = [...sourceWithoutComments.matchAll(/<(?:[\w.-]+:)?p\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?p\s*>/gi)];
  const plainLyrics = paragraphs
    .map(([, content]) =>
      decodeXmlText(stripTestMarkup(content))
          .replace(/<(?:[\w.-]+:)?br\b[^>]*\/?>/gi, "\n")
          .replace(/<[^>]*>/g, "")
      )
    )
    .join("\n")
    .trim();

  const contentError = validateLyricText(plainLyrics);
  if (contentError) return baseResult({ message: contentError, lyrics: source });

  const hasTimedLines = /<(?:[\w.-]+:)?p\b[^>]*(?:begin|end|dur)\s*=/i.test(sourceWithoutComments);
  const hasTimedWords = /<(?:[\w.-]+:)?span\b[^>]*(?:begin|end|dur)\s*=/i.test(sourceWithoutComments);

  return baseResult({
    valid: true,
    lyrics: source,
    format: "ttml",
    isTtml: true,
    plainLyrics,
    ttml: source,
    syncLevel: hasTimedWords ? "word" : hasTimedLines ? "line" : "none"
  });
}

function buildTimedPayload({ source, format, flagKey, lines, durationMs, requireMetadata = false, metadata }) {
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 600) {
    return baseResult({
      message: `${format.toUpperCase()} lyrics must include between 1 and 600 timed lines.`,
      lyrics: source
    });
  }
  if (requireMetadata && (!isRecord(metadata) || typeof metadata.title !== "string" || typeof metadata.artist !== "string")) {
    return baseResult({
      message: `${format.toUpperCase()} lyrics must include metadata with title and artist.`,
      lyrics: source
    });
  }
  if (durationMs !== undefined && (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 86400000)) {
    return baseResult({
      message: "Duration must be between 1 and 86,400,000 milliseconds.",
      lyrics: source
    });
  }

  let previousStart = -1;
  let hasWordSync = false;
  const paragraphs = [];
  const plainLines = [];
  const syncedLines = [];

  for (const line of lines) {
    if (
      !isRecord(line) ||
      typeof line.text !== "string" ||
      !line.text.trim() ||
      !Number.isFinite(line.start_ms) ||
      !Number.isFinite(line.end_ms) ||
      line.start_ms < 0 ||
      line.end_ms <= line.start_ms ||
      line.start_ms < previousStart ||
      (durationMs !== undefined && line.end_ms > durationMs)
    ) {
      return baseResult({
        message: "Each lyric line needs text and valid start_ms/end_ms timestamps.",
        lyrics: source
      });
    }

    previousStart = line.start_ms;
    plainLines.push(line.text);
    syncedLines.push(`${formatLrcTimestamp(line.start_ms)} ${line.text}`);

    let content = xmlText(line.text);
    if (line.words !== undefined) {
      if (!Array.isArray(line.words)) {
        return baseResult({ message: "Words must be a list of timed word objects.", lyrics: source });
      }
      if (line.words.length > 0) {
        const words = [];
        let previousWordStart = line.start_ms;
        for (let i = 0; i < line.words.length; i += 1) {
          const word = line.words[i];
          const nextWord = line.words[i + 1];
          if (
            !isRecord(word) ||
            typeof word.text !== "string" ||
            !word.text ||
            !Number.isFinite(word.start_ms) ||
            word.start_ms < line.start_ms ||
            word.start_ms < previousWordStart ||
            word.start_ms >= line.end_ms
          ) {
            return baseResult({
              message: "Each word needs text and a valid start_ms timestamp within its line.",
              lyrics: source
            });
          }
          const inferredEnd = Math.max(word.start_ms, nextWord?.start_ms ?? line.end_ms);
          const endMs = word.end_ms === undefined ? inferredEnd : word.end_ms;
          if (!Number.isFinite(endMs) || endMs < word.start_ms || endMs > line.end_ms) {
            return baseResult({
              message: "Word timestamps must fit within their lyric line.",
              lyrics: source
            });
          }
          words.push(`<span begin="${ttmlTime(word.start_ms)}" end="${ttmlTime(endMs)}">${xmlText(word.text)}</span>`);
          previousWordStart = word.start_ms;
        }
        if (line.words.map(w => w.text).join("") === line.text) {
          hasWordSync = true;
          content = words.join("");
        } else {
          return baseResult({
            message: "Word segments must concatenate to the exact line text for word-level sync.",
            lyrics: source
          });
        }
      }
    }

    paragraphs.push(`<p begin="${ttmlTime(line.start_ms)}" end="${ttmlTime(line.end_ms)}">${content}</p>`);
  }

  const plainLyrics = plainLines.join("\n");
  const contentError = validateLyricText(plainLyrics);
  if (contentError) return baseResult({ message: contentError, lyrics: source });

  const ttml = `<tt xmlns="[http://www.w3.org/ns/ttml](http://www.w3.org/ns/ttml)"><body><div>${paragraphs.join("")}</div></body></tt>`;
  return baseResult({
    valid: true,
    lyrics: source,
    format,
    [flagKey]: true,
    plainLyrics,
    syncedLyrics: syncedLines.join("\n"),
    ttml,
    syncLevel: hasWordSync ? "word" : "line",
    duration: Number.isFinite(durationMs) ? durationMs / 1000 : null
  });
}

function parseYamlLyrics(source) {
  let doc;
  try {
    doc = parseYaml(source, { schema: "core", uniqueKeys: true, maxAliasCount: 0 });
  } catch {
    return baseResult({ message: "YAML lyrics could not be parsed.", lyrics: source });
  }

  if (!isRecord(doc) || !["1.0", 1].includes(doc.version)) {
    return baseResult({
      message: "YAML lyrics must use version 1.0 and include metadata and timed lines.",
      lyrics: source
    });
  }

  return buildTimedPayload({
    source,
    format: "yaml",
    flagKey: "isYaml",
    lines: doc.lines,
    durationMs: doc.metadata?.duration_ms,
    requireMetadata: true,
    metadata: doc.metadata
  });
}

function parseJsonLyrics(source) {
  let doc;
  try {
    doc = JSON.parse(source);
  } catch {
    return baseResult({ message: "JSON lyrics could not be parsed.", lyrics: source });
  }

  if (!isRecord(doc) || doc.format !== "lyrics-json") {
    return baseResult({
      message: 'JSON lyrics must include "format": "lyrics-json" and a "lines" array.',
      lyrics: source
    });
  }

  const normalizedLines = Array.isArray(doc.lines)
    ? doc.lines.map(item =>
        isRecord(item)
          ? {
              text: item.text,
              start_ms: item.start_ms ?? item.startMs,
              end_ms: item.end_ms ?? item.endMs,
              words: Array.isArray(item.words)
                ? item.words.map(w =>
                    isRecord(w)
                      ? {
                          text: w.text,
                          start_ms: w.start_ms ?? w.startMs,
                          end_ms: w.end_ms ?? w.endMs
                        }
                      : w
                  )
                : item.words
            }
          : item
      )
    : doc.lines;

  return buildTimedPayload({
    source,
    format: "json",
    flagKey: "isJson",
    lines: normalizedLines,
    durationMs: doc.duration_ms ?? doc.durationMs,
    requireMetadata: false
  });
}

function parseCueTimestamp(str, separator) {
  const regex = separator === ","
    ? /^(?:(\d{2}):)?(\d{2}):(\d{2}),(\d{3})$/
    : /^(?:(\d{2}):)?(\d{2}):(\d{2})\.(\d{3})$/;
  const m = str.trim().match(regex);
  if (!m) return null;
  const hours = Number(m[1] ?? 0);
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  const ms = Number(m[4]);
  if (minutes > 59 || seconds > 59) return null;
  return hours * 3600000 + minutes * 60000 + seconds * 1000 + ms;
}

function parseSrtLyrics(source) {
  const blocks = source.trim().split(/\n\s*\n/);
  const lines = [];

  for (const block of blocks) {
    const blockLines = block.split("\n").map(l => l.trimEnd());
    if (blockLines.length < 3) {
      return baseResult({ message: "Invalid SRT cue block.", lyrics: source });
    }
    if (!/^\d+$/.test(blockLines[0].trim())) {
      return baseResult({ message: "Each SRT cue must start with a sequence number.", lyrics: source });
    }
    const timeMatch = blockLines[1].trim().match(/^(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})$/);
    if (!timeMatch) {
      return baseResult({ message: "SRT timestamps must use HH:MM:SS,mmm --> HH:MM:SS,mmm.", lyrics: source });
    }
    const startMs = parseCueTimestamp(timeMatch[1], ",");
    const endMs = parseCueTimestamp(timeMatch[2], ",");
    if (startMs === null || endMs === null || endMs <= startMs) {
      return baseResult({ message: "SRT cue end time must be after start time.", lyrics: source });
    }
    const text = blockLines.slice(2).join("\n").trim();
    lines.push({ text, start_ms: startMs, end_ms: endMs });
  }

  return buildTimedPayload({
    source,
    format: "srt",
    flagKey: "isSrt",
    lines
  });
}

function parseVttLyrics(source) {
  const normalized = source.replace(/^WEBVTT[^\n]*\n+/, "");
  const blocks = normalized.trim().split(/\n\s*\n/);
  const lines = [];

  for (const block of blocks) {
    const blockLines = block.split("\n").map(l => l.trimEnd());
    if (/^(?:NOTE|STYLE|REGION)\b/i.test(blockLines[0]?.trim() ?? "")) {
      continue;
    }
    const timingLineIndex = blockLines.findIndex(l => l.includes("-->"));
    if (timingLineIndex === -1 || timingLineIndex + 1 >= blockLines.length) {
      return baseResult({ message: "WebVTT cues must include valid timestamps and text.", lyrics: source });
    }
    const timingPart = blockLines[timingLineIndex].split("-->");
    const startMs = parseCueTimestamp(timingPart[0], ".");
    const endMs = parseCueTimestamp((timingPart[1] ?? "").trim().split(/\s+/)[0], ".");
    if (startMs === null || endMs === null || endMs <= startMs) {
      return baseResult({ message: "Invalid WebVTT timestamp range.", lyrics: source });
    }
    const rawText = blockLines
      .slice(timingLineIndex + 1)
      .join("\n");
    const text = stripTestMarkup(rawText).trim();
    lines.push({ text, start_ms: startMs, end_ms: endMs });
  }

  return buildTimedPayload({
    source,
    format: "vtt",
    flagKey: "isVtt",
    lines
  });
}

export function validateCommunityLyrics(value) {
  if (typeof value !== "string") {
    return baseResult({ message: "Paste plain lyrics, valid LRC, SRT, WebVTT, TTML, YAML, or JSON." });
  }

  const lyrics = value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (lyrics.length > 250000) {
    return baseResult({
      message: "Submitted content is too large.",
      lyrics
    });
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(lyrics)) {
    return baseResult({
      message: "Remove hidden control characters and try again.",
      lyrics
    });
  }

  const ttmlCandidate = lyrics
    .replace(/^\s*<\?xml\b[^?]*\?>\s*/i, "")
    .replace(/^(?:<!--[\s\S]*?-->\s*)+/, "")
    .trimStart();

  if (/^<(?:[\w.-]+:)?tt(?:\s|>)/i.test(ttmlCandidate)) {
    return parseTtmlLyrics(lyrics);
  }
  if (/^\s*\{/.test(lyrics)) {
    return parseJsonLyrics(lyrics);
  }
  if (/^\s*(?:---\s*\n)?version\s*:/m.test(lyrics)) {
    return parseYamlLyrics(lyrics);
  }
  if (/^WEBVTT(?:\s|$)/i.test(lyrics)) {
    return parseVttLyrics(lyrics);
  }
  if (/^\d+\s*\n\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3}/m.test(lyrics)) {
    return parseSrtLyrics(lyrics);
  }

  const lines = lyrics.split("\n");
  const hasTimestamp = lines.some(line => /\[\s*[+-]?\d{1,3}\s*:/.test(line));
  if (hasTimestamp) {
    return parseLrcLyrics(lyrics, lines);
  }

  const contentError = validateLyricText(lyrics);
  if (contentError) return baseResult({ message: contentError, lyrics });

  return baseResult({
    valid: true,
    lyrics,
    format: "plain",
    plainLyrics: lyrics
  });
}