import { parse as parseYaml } from "yaml";

/* ------------------------------------------------------------------ */
/* Constants                                                          */
/* ------------------------------------------------------------------ */

const MAX_INPUT_CHARS = 250_000;
const MIN_LYRIC_CHARS = 10;
const MAX_LINES = 600;
const MAX_LINE_CHARS = 500;
const MAX_DURATION_MS = 86_400_000;
const MAX_LRC_OFFSET_MS = 600_000;
const MAX_XML_NODES = 20_000;
const MAX_XML_DEPTH = 32;

const LRC_METADATA = new Set([
  "ti", "ar", "al", "by", "re", "ve", "length", "offset", "kana", "la", "au", "tool", "id"
]);

// TTML: structural elements allowed in <body>. <head>/<metadata> may hold custom
// vendor elements (e.g. <sourceMetadata>, <ttm:agent>) because their text never reaches the lyrics;
// only known-dangerous element names are denied there.
const TTML_BODY_TAGS = new Set(["div", "p", "span", "br", "set", "metadata"]);
const TTML_HEAD_DENY = new Set([
  "script", "iframe", "object", "embed", "link", "meta", "base", "img", "image", "audio", "video",
  "a", "form", "input", "button", "textarea", "select", "svg", "math", "foreignobject", "canvas",
  "template", "frame", "frameset", "applet"
]);
// Vendor attributes (lrc:key, lrc:songPart, itunes:*, ...) are fine; only link/event-style ones are denied.
const TTML_ATTR_DENY = new Set(["href", "src", "srcdoc", "action", "formaction", "poster", "background", "data"]);
const TTML_TIME_ATTRS = new Set(["begin", "end", "dur"]);
// Accepts clock time (h:mm:ss.fff), m:ss.fff, bare seconds (3.076) and offset times (1.5s, 300ms).
// Frame/tick expressions are rejected until frameRate/tickRate parameters are supported.
const TTML_TIME = /^(?:\d+:\d{2}:\d{2}(?:\.\d+)?|\d+:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?(?:h|ms|m|s)?)$/;
const TTML_NAMESPACE = "http://www.w3.org/ns/ttml";

const COMMON_TLDS = new Set([
  "com", "org", "net", "edu", "gov", "mil", "io", "co", "ai", "app", "dev", "me",
  "info", "biz", "tv", "gg", "ly", "gl", "link", "xyz", "site", "online", "top",
  "club", "shop", "store", "live", "fm", "cc", "ru", "cn"
]);

// Hidden characters: C0/C1 controls (tab, LF, CR allowed) and bidi override/isolate
// characters used in "Trojan Source" style spoofing. ZWJ/ZWNJ are intentionally allowed
// because emoji and many scripts need them.
const HIDDEN_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;

const URL_SCHEME = /\b(?:https?|ftp|file|data|javascript|mailto):|\bwww\./i;
const IP_ADDRESS = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const MARKDOWN_LINK = /\[[^\]]{1,160}\]\(\s*[^)]+\)/;
const HTML_MARKUP = /<\/?[a-z][^>]*>|<\s*!doctype|<\?xml/i;
const CODE_PATTERN =
  /```|`[^`\n]+`|(?:^|\n)\s*#!|\b(?:eval|document\.cookie|window\.location|process\.env)\b|=>|\$\{|\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|\bfunction\s+[A-Za-z_$][\w$]*\s*\(|\bconsole\.(?:log|warn|error)\s*\(|\balert\s*\(/i;

const MSG_HIDDEN = "Remove hidden control characters and try again.";

/* ------------------------------------------------------------------ */
/* Small helpers                                                      */
/* ------------------------------------------------------------------ */

function createResult(overrides = {}) {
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
    warnings: [],
    ...overrides
  };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNil(value) {
  return value === undefined || value === null;
}

function hasDisallowedDomain(text) {
  const candidates = text.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi) || [];
  return candidates.some(host => {
    const parts = host.toLowerCase().split(".");
    const tld = parts.at(-1);
    return parts.length >= 2 && parts.every(part => part.length >= 2) && COMMON_TLDS.has(tld) && !/^\d+$/.test(parts[0]);
  });
}

function validateLyricText(lyrics) {
  if (typeof lyrics !== "string" || lyrics.length < MIN_LYRIC_CHARS) {
    return `Lyrics must contain at least ${MIN_LYRIC_CHARS} characters.`;
  }
  if (HIDDEN_CHARS.test(lyrics)) return MSG_HIDDEN;

  if (
    URL_SCHEME.test(lyrics) ||
    IP_ADDRESS.test(lyrics) ||
    EMAIL.test(lyrics) ||
    hasDisallowedDomain(lyrics) ||
    MARKDOWN_LINK.test(lyrics) ||
    HTML_MARKUP.test(lyrics)
  ) {
    return "Links, emails and HTML are not allowed. Submit lyrics as plain text.";
  }
  if (CODE_PATTERN.test(lyrics)) {
    return "Code or executable content is not allowed.";
  }

  const lines = lyrics.split("\n");
  if (lines.length > MAX_LINES || lines.some(line => line.length > MAX_LINE_CHARS)) {
    return `Keep lyrics under ${MAX_LINES} lines and ${MAX_LINE_CHARS} characters per line.`;
  }
  return "";
}

function pad(value, length = 2) {
  return String(value).padStart(length, "0");
}

function ttmlTime(milliseconds) {
  const total = Math.max(0, Math.round(milliseconds));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(total % 1000, 3)}`;
}

function formatLrcTimestamp(ms) {
  const clamped = Math.max(0, Math.round(ms));
  const minutes = Math.floor(clamped / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const hundredths = Math.floor((clamped % 1000) / 10);
  return `[${pad(minutes)}:${pad(seconds)}.${pad(hundredths)}]`;
}

function parseLrcTimeToMs(minStr, secStr, fracStr) {
  const minutes = Number(minStr);
  const seconds = Number(secStr);
  if (minutes > 999 || seconds > 59) return null;
  let ms = 0;
  if (fracStr) {
    ms = fracStr.length === 3 ? Number(fracStr) : Number(fracStr.padEnd(2, "0")) * 10;
  }
  return minutes * 60_000 + seconds * 1000 + ms;
}

function xmlText(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeXmlText(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, ref) => {
    const lower = ref.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower === "nbsp") return " ";
    const codePoint = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : Number.parseInt(lower.slice(1), 10);
    const isSurrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
    return Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff && !isSurrogate
      ? String.fromCodePoint(codePoint)
      : entity;
  });
}

function stripInlineMarkup(value) {
  const source = String(value ?? "");
  const output = [];
  let index = 0;
  while (index < source.length) {
    if (source[index] === "<" && /[A-Za-z/]/.test(source[index + 1] ?? "")) {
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
      if (end < source.length && /^<\s*\/?\s*[a-z][a-z0-9:-]*/i.test(source.slice(index, end + 1))) {
        index = end + 1;
        continue;
      }
    }
    output.push(source[index]);
    index += 1;
  }
  return output.join("");
}

/** Strip subtitle styling (HTML-ish tags, ASS overrides, VTT inline timestamps) from cue text. */
function cleanCueText(text) {
  const stripped = text
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<\d{1,3}:\d{2}(?::\d{2})?[.,]\d{1,3}>/g, "");
  return decodeXmlText(stripInlineMarkup(stripped))
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean)
    .join("\n");
}

/* ------------------------------------------------------------------ */
/* LRC                                                                */
/* ------------------------------------------------------------------ */

const LRC_TIMESTAMP = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/;
const LRC_ENHANCED_TAG = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;

function normalizeLrcLines(lines) {
  let repairedCount = 0;
  const normalized = lines.map(line => {
    // Repair a missing leading '[' on lines like "00:00.21]text"
    if (/^\s*\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(line)) {
      repairedCount += 1;
      return line.replace(/^(\s*)/, "$1[");
    }
    return line;
  });
  return { normalized, repairedCount };
}

function isLrcLine(line) {
  const rest = line.trim();
  if (!rest) return true;
  const metadata = rest.match(/^\[([a-z]+):([^\]]*)\]$/i);
  if (metadata) return LRC_METADATA.has(metadata[1].toLowerCase());

  let cursor = rest;
  let timestamps = 0;
  while (cursor.startsWith("[")) {
    const match = cursor.match(LRC_TIMESTAMP);
    if (!match) break;
    if (parseLrcTimeToMs(match[1], match[2], match[3]) === null) return false;
    timestamps += 1;
    cursor = cursor.slice(match[0].length);
  }
  // Pure-timestamp lines (instrumental breaks) are allowed.
  return timestamps > 0;
}

function parseLrcLyrics(lyrics, rawLines) {
  const { normalized: lines, repairedCount } = normalizeLrcLines(rawLines);
  const warnings = [];
  if (repairedCount > 0) {
    warnings.push(`Added missing opening bracket on ${repairedCount} timestamp line(s).`);
  }

  const badIndex = lines.findIndex(line => !isLrcLine(line));
  if (badIndex !== -1) {
    return createResult({
      message: `Line ${badIndex + 1} is not valid LRC. Every lyric line needs a [mm:ss.xx] timestamp with seconds 00–59.`,
      lyrics,
      warnings
    });
  }

  // Pre-scan header tags so they apply to the whole file regardless of position.
  let offsetMs = 0;
  let duration = null;
  let sawOffset = false;
  let sawLength = false;
  for (const line of lines) {
    const meta = line.trim().match(/^\[(offset|length):([^\]]*)\]$/i);
    if (!meta) continue;
    const tag = meta[1].toLowerCase();
    const value = meta[2].trim();
    if (tag === "offset" && !sawOffset) {
      sawOffset = true;
      const parsed = Number(value);
      if (value !== "" && Number.isFinite(parsed) && Math.abs(parsed) <= MAX_LRC_OFFSET_MS) {
        offsetMs = parsed;
        if (parsed !== 0) warnings.push(`Applied LRC offset of ${parsed} ms.`);
      } else {
        warnings.push("Ignored invalid LRC offset tag.");
      }
    } else if (tag === "length" && !sawLength) {
      sawLength = true;
      const m = value.match(/^(\d{1,3}):([0-5]\d)$/);
      if (m) duration = Number(m[1]) * 60 + Number(m[2]);
    }
  }

  const entries = [];
  let strippedWordTags = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^\[([a-z]+):([^\]]*)\]$/i.test(trimmed)) continue;

    let cursor = trimmed;
    const times = [];
    let match;
    while (cursor.startsWith("[") && (match = cursor.match(LRC_TIMESTAMP))) {
      const ms = parseLrcTimeToMs(match[1], match[2], match[3]);
      if (ms !== null) times.push(ms);
      cursor = cursor.slice(match[0].length);
    }

    let text = cursor;
    if (LRC_ENHANCED_TAG.test(text)) {
      strippedWordTags = true;
      text = text.replace(LRC_ENHANCED_TAG, "");
    }
    text = text.replace(/\s+/g, " ").trim();

    // Positive LRC offset makes lyrics appear sooner, so it is subtracted.
    for (const time of times) {
      entries.push({ ms: Math.max(0, time - offsetMs), text });
    }
  }

  if (strippedWordTags) {
    warnings.push("Enhanced word-level LRC tags were removed; only line-level sync was kept.");
  }

  // Lines with several timestamps (repeated choruses) are expanded and everything is time-ordered.
  entries.sort((a, b) => a.ms - b.ms);

  const plainLyrics = entries.filter(e => e.text).map(e => e.text).join("\n").trim();
  const contentError = validateLyricText(plainLyrics);
  if (contentError) return createResult({ message: contentError, lyrics, warnings });

  const syncedLyrics = entries
    .map(e => (e.text ? `${formatLrcTimestamp(e.ms)} ${e.text}` : formatLrcTimestamp(e.ms)))
    .join("\n");

  return createResult({
    valid: true,
    lyrics,
    format: "lrc",
    isLrc: true,
    plainLyrics,
    syncedLyrics,
    syncLevel: "line",
    duration,
    warnings
  });
}

/* ------------------------------------------------------------------ */
/* TTML                                                               */
/* ------------------------------------------------------------------ */

class TtmlError extends Error {}

function parseTtmlTime(value) {
  if (typeof value !== "string") return null;
  let m = value.match(/^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/);
  if (m) {
    if (Number(m[2]) > 59 || Number(m[3]) >= 60) return null;
    return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000);
  }
  m = value.match(/^(\d+):(\d{2}(?:\.\d+)?)$/); // m:ss.fff, used by many lyric tools
  if (m) {
    if (Number(m[2]) >= 60) return null;
    return Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000);
  }
  m = value.match(/^(\d+(?:\.\d+)?)(h|ms|m|s)?$/); // bare number means seconds
  if (m) {
    const factor = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 }[m[2] ?? "s"];
    return Math.round(Number(m[1]) * factor);
  }
  return null; // frames / ticks need a frame rate we don't have
}

const XML_WS = /\s*/y;
const XML_ATTR = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
const XML_OPEN = /<([A-Za-z_][\w.:-]*)/y;
const XML_CLOSE = /<\/([A-Za-z_][\w.:-]*)\s*>/y;

/**
 * Minimal strict XML reader: elements, attributes, text, CDATA, comments and an optional
 * leading <?xml?> declaration. DOCTYPE, entities declarations and processing instructions are rejected.
 * Entities are NOT expanded here (callers decode them), which also rules out entity-expansion attacks.
 */
function parseXmlTree(source) {
  const root = { type: "element", name: "#root", attrs: Object.create(null), children: [] };
  const stack = [root];
  let pos = 0;
  let count = 0;
  const bad = () => new TtmlError("TTML must be a valid timed-text document.");

  while (pos < source.length) {
    if (++count > MAX_XML_NODES) throw new TtmlError("TTML is too complex.");
    const current = stack[stack.length - 1];
    const lt = source.indexOf("<", pos);
    const textEnd = lt === -1 ? source.length : lt;

    if (textEnd > pos) {
      const value = source.slice(pos, textEnd);
      if (value.includes("]]>")) throw bad();
      current.children.push({ type: "text", value });
      pos = textEnd;
      continue;
    }

    if (source.startsWith("<!--", pos)) {
      const close = source.indexOf("-->", pos + 4);
      if (close === -1) throw bad();
      pos = close + 3;
    } else if (source.startsWith("<![CDATA[", pos)) {
      const close = source.indexOf("]]>", pos + 9);
      if (close === -1) throw bad();
      current.children.push({ type: "cdata", value: source.slice(pos + 9, close) });
      pos = close + 3;
    } else if (source.startsWith("<?xml", pos) && pos === 0) {
      const close = source.indexOf("?>", pos);
      if (close === -1) throw bad();
      pos = close + 2;
    } else if (source.startsWith("<!", pos) || source.startsWith("<?", pos)) {
      throw bad(); // DOCTYPE, ENTITY, processing instructions
    } else if (source.startsWith("</", pos)) {
      XML_CLOSE.lastIndex = pos;
      const m = XML_CLOSE.exec(source);
      if (!m || stack.length < 2 || stack[stack.length - 1].name !== m[1]) throw bad();
      stack.pop();
      pos = XML_CLOSE.lastIndex;
    } else {
      XML_OPEN.lastIndex = pos;
      const open = XML_OPEN.exec(source);
      if (!open) throw bad();
      pos = XML_OPEN.lastIndex;

      const element = { type: "element", name: open[1], attrs: Object.create(null), children: [] };
      let selfClosing = false;
      for (;;) {
        XML_WS.lastIndex = pos;
        XML_WS.exec(source);
        const hadSpace = XML_WS.lastIndex > pos;
        pos = XML_WS.lastIndex;
        if (source.startsWith("/>", pos)) { selfClosing = true; pos += 2; break; }
        if (source[pos] === ">") { pos += 1; break; }
        if (!hadSpace) throw bad();
        XML_ATTR.lastIndex = pos;
        const attr = XML_ATTR.exec(source);
        if (!attr || attr[1] in element.attrs) throw bad();
        element.attrs[attr[1]] = attr[2] ?? attr[3];
        pos = XML_ATTR.lastIndex;
      }

      current.children.push(element);
      if (!selfClosing) {
        stack.push(element);
        if (stack.length > MAX_XML_DEPTH) throw new TtmlError("TTML is nested too deeply.");
      }
    }
  }

  if (stack.length !== 1) throw bad();
  const rootText = root.children.some(c => c.type !== "element" && String(c.value).trim());
  const elements = root.children.filter(c => c.type === "element");
  if (rootText || elements.length !== 1) throw bad();
  return elements[0];
}

const localName = name => name.split(":").at(-1).toLowerCase();

function inspectTtmlAttributes(element, state) {
  let timed = false;
  for (const [name, raw] of Object.entries(element.attrs)) {
    const value = decodeXmlText(raw);
    const local = localName(name);
    if (local.startsWith("on") || TTML_ATTR_DENY.has(local)) {
      throw new TtmlError("TTML contains unsupported attributes.");
    }
    if (value.length > 1000 || /[<>]|javascript:|vbscript:|data:\s*text\/html|url\s*\(/i.test(value)) {
      throw new TtmlError("TTML contains unsafe attribute values.");
    }
    if (!name.includes(":") && TTML_TIME_ATTRS.has(name.toLowerCase())) {
      if (!TTML_TIME.test(value)) throw new TtmlError("TTML contains an invalid time expression.");
      timed = true;
      if (name.toLowerCase() === "dur" && state.durationMs === null && ["tt", "body"].includes(localName(element.name))) {
        state.durationMs = parseTtmlTime(value);
      }
    }
  }
  return timed;
}

function walkTtml(element, zone, state, para) {
  const local = localName(element.name);
  const prefix = element.name.includes(":") ? element.name.split(":")[0] : "";
  const isBetterLyricsMeta = local === "meta" && zone === "head" && prefix && state.betterLyricsMetaPrefixes.has(prefix);

  if (zone === "root" ? !["head", "body"].includes(local) : zone === "head" ? (TTML_HEAD_DENY.has(local) && !isBetterLyricsMeta) : !TTML_BODY_TAGS.has(local)) {
    throw new TtmlError("TTML contains unsupported markup.");
  }
  const timed = inspectTtmlAttributes(element, state);

  if (zone === "body" && timed) state.hasBodyTiming = true;

  if (local === "br") {
    if (para) para.text += "\n";
    return;
  }

  let childZone = zone;
  let childPara = para;
  if (zone === "root") childZone = local; // "head" or "body"
  if (local === "metadata" && zone === "body") { childZone = "head"; childPara = null; }

  if (local === "p" && zone === "body") {
    if (para) throw new TtmlError("TTML paragraphs cannot be nested.");
    if (timed) state.hasTimedLines = true;
    const paragraph = { text: "", begin: element.attrs.begin ?? null, timedSpans: 0 };
    walkTtmlChildren(element, childZone, state, paragraph);
    if (paragraph.timedSpans > 1) state.hasTimedWords = true;
    paragraph.text = paragraph.text
      .split("\n")
      .map(line => line.replace(/ {2,}/g, " ").trim())
      .join("\n")
      .trim();
    state.paragraphs.push(paragraph);
    return;
  }
  // A single timed span can wrap an entire line. Treat TTML as word-synced
  // only when a paragraph contains multiple independently timed spans.
  if (local === "span" && zone === "body" && timed && para) para.timedSpans += 1;

  walkTtmlChildren(element, childZone, state, childPara);
}

function walkTtmlChildren(element, zone, state, para) {
  for (const child of element.children) {
    if (child.type === "element") {
      walkTtml(child, zone, state, para);
    } else if (para && zone === "body") {
      const text = child.type === "cdata" ? child.value : decodeXmlText(child.value);
      para.text += text.replace(/\s+/g, " ");
    }
  }
}

function parseTtmlLyrics(source) {
  const invalid = message => createResult({ message, lyrics: source });
  const state = { paragraphs: [], hasTimedLines: false, hasTimedWords: false, hasBodyTiming: false, durationMs: null, betterLyricsMetaPrefixes: new Set() };

  try {
    const root = parseXmlTree(source);
    if (localName(root.name) !== "tt") return invalid("TTML must be a valid timed-text document.");
    for (const [name, uri] of Object.entries(root.attrs)) {
      const prefix = name.match(/^xmlns:([A-Za-z_][\w.-]*)$/)?.[1];
      if (prefix && uri === "https://composer.betterlyrics.org/ttml") state.betterLyricsMetaPrefixes.add(prefix);
    }
    const rootPrefix = root.name.includes(":") ? root.name.split(":")[0] : "";
    const namespace = root.attrs[rootPrefix ? `xmlns:${rootPrefix}` : "xmlns"];
    const rootElements = root.children.filter(child => child.type === "element");
    const bodyElements = rootElements.filter(child => localName(child.name) === "body");
    const headElements = rootElements.filter(child => localName(child.name) === "head");
    if (namespace !== TTML_NAMESPACE || bodyElements.length !== 1 || headElements.length > 1) {
      return invalid("TTML must be a valid timed-text document.");
    }
    // The root <tt> element itself: attributes are checked, children are walked in the "root" zone.
    inspectTtmlAttributes(root, state);
    walkTtmlChildren(root, "root", state, null);
    if (state.paragraphs.length === 0 || !state.hasBodyTiming) {
      return invalid("TTML must contain timed lyric paragraphs.");
    }
  } catch (error) {
    if (error instanceof TtmlError) return invalid(error.message);
    throw error;
  }

  const plainLyrics = state.paragraphs.map(p => p.text).join("\n").trim();
  const contentError = validateLyricText(plainLyrics);
  if (contentError) return invalid(contentError);

  // Derive LRC-style synced lyrics when every non-empty paragraph has a usable begin time.
  let syncedLyrics = null;
  const spoken = state.paragraphs.filter(p => p.text);
  if (state.hasTimedLines && spoken.length > 0) {
    const stamped = spoken.map(p => ({
      ms: parseTtmlTime(decodeXmlText(p.begin ?? "")),
      text: p.text.replace(/\s*\n\s*/g, " ")
    }));
    if (stamped.every(item => item.ms !== null)) {
      stamped.sort((a, b) => a.ms - b.ms);
      syncedLyrics = stamped.map(item => `${formatLrcTimestamp(item.ms)} ${item.text}`).join("\n");
    }
  }

  return createResult({
    valid: true,
    lyrics: source,
    format: "ttml",
    isTtml: true,
    plainLyrics,
    syncedLyrics,
    ttml: source,
    syncLevel: state.hasTimedWords ? "word" : state.hasTimedLines ? "line" : "none",
    duration: state.durationMs !== null ? state.durationMs / 1000 : null
  });
}

/* ------------------------------------------------------------------ */
/* Shared timed-line payload (YAML / JSON / SRT / VTT)                */
/* ------------------------------------------------------------------ */

function normalizeTimedLines(lines) {
  if (!Array.isArray(lines)) return lines;
  return lines.map(item => {
    if (!isRecord(item)) return item;
    return {
      text: item.text,
      start_ms: item.start_ms ?? item.startMs,
      end_ms: item.end_ms ?? item.endMs,
      words: Array.isArray(item.words)
        ? item.words.map(w =>
            isRecord(w)
              ? { text: w.text, start_ms: w.start_ms ?? w.startMs, end_ms: w.end_ms ?? w.endMs }
              : w
          )
        : item.words
    };
  });
}

function buildWordSpans(line, lineNumber) {
  const spans = [];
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
      return { error: `Line ${lineNumber}: each word needs text and a start_ms within its line.` };
    }
    const inferredEnd = Math.max(word.start_ms, nextWord?.start_ms ?? line.end_ms);
    const endMs = isNil(word.end_ms) ? inferredEnd : word.end_ms;
    if (!Number.isFinite(endMs) || endMs < word.start_ms || endMs > line.end_ms) {
      return { error: `Line ${lineNumber}: word timestamps must fit within their lyric line.` };
    }
    spans.push(`<span begin="${ttmlTime(word.start_ms)}" end="${ttmlTime(endMs)}">${xmlText(word.text)}</span>`);
    previousWordStart = word.start_ms;
  }

  if (line.words.map(w => w.text).join("") !== line.text) {
    return { error: `Line ${lineNumber}: word segments must concatenate to the exact line text.` };
  }
  return { html: spans.join("") };
}

function buildTimedPayload({ source, format, flagKey, lines, durationMs, requireMetadata = false, metadata }) {
  const fail = message => createResult({ message, lyrics: source });

  if (!Array.isArray(lines) || lines.length === 0 || lines.length > MAX_LINES) {
    return fail(`${format.toUpperCase()} lyrics must include between 1 and ${MAX_LINES} timed lines.`);
  }
  if (
    requireMetadata &&
    (!isRecord(metadata) ||
      typeof metadata.title !== "string" || !metadata.title.trim() ||
      typeof metadata.artist !== "string" || !metadata.artist.trim())
  ) {
    return fail(`${format.toUpperCase()} lyrics must include metadata with title and artist.`);
  }

  const hasDuration = !isNil(durationMs);
  if (hasDuration && (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > MAX_DURATION_MS)) {
    return fail(`Duration must be between 1 and ${MAX_DURATION_MS.toLocaleString("en-US")} milliseconds.`);
  }
  const ceiling = hasDuration ? durationMs : MAX_DURATION_MS;

  let previousStart = -1;
  let hasWordSync = false;
  const paragraphs = [];
  const plainLines = [];
  const syncedLines = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 1;

    if (
      !isRecord(line) ||
      typeof line.text !== "string" ||
      !line.text.trim() ||
      !Number.isFinite(line.start_ms) ||
      !Number.isFinite(line.end_ms) ||
      line.start_ms < 0 ||
      line.end_ms <= line.start_ms ||
      line.start_ms < previousStart ||
      line.end_ms > ceiling
    ) {
      return fail(
        `Line ${lineNumber}: needs text and valid, in-order start_ms/end_ms timestamps` +
        (hasDuration ? " within the song duration." : ".")
      );
    }

    previousStart = line.start_ms;
    plainLines.push(line.text);
    syncedLines.push(`${formatLrcTimestamp(line.start_ms)} ${line.text.replace(/\s*\n\s*/g, " ")}`);

    let content = xmlText(line.text);
    if (!isNil(line.words)) {
      if (!Array.isArray(line.words)) return fail(`Line ${lineNumber}: words must be a list of timed word objects.`);
      if (line.words.length > 0) {
        const result = buildWordSpans(line, lineNumber);
        if (result.error) return fail(result.error);
        hasWordSync = true;
        content = result.html;
      }
    }

    paragraphs.push(`<p begin="${ttmlTime(line.start_ms)}" end="${ttmlTime(line.end_ms)}">${content}</p>`);
  }

  const plainLyrics = plainLines.join("\n");
  const contentError = validateLyricText(plainLyrics);
  if (contentError) return fail(contentError);

  const ttml = `<tt xmlns="${TTML_NAMESPACE}"><body><div>${paragraphs.join("")}</div></body></tt>`;
  return createResult({
    valid: true,
    lyrics: source,
    format,
    [flagKey]: true,
    plainLyrics,
    syncedLyrics: syncedLines.join("\n"),
    ttml,
    syncLevel: hasWordSync ? "word" : "line",
    duration: hasDuration ? durationMs / 1000 : null
  });
}

function parseYamlLyrics(source) {
  let doc;
  try {
    doc = parseYaml(source, { schema: "core", uniqueKeys: true, maxAliasCount: 0 });
  } catch {
    return createResult({ message: "YAML lyrics could not be parsed.", lyrics: source });
  }

  if (!isRecord(doc) || !["1.0", 1].includes(doc.version)) {
    return createResult({
      message: "YAML lyrics must use version 1.0 and include metadata and timed lines.",
      lyrics: source
    });
  }

  const metadata = doc.metadata;
  return buildTimedPayload({
    source,
    format: "yaml",
    flagKey: "isYaml",
    lines: normalizeTimedLines(doc.lines),
    durationMs: metadata?.duration_ms ?? metadata?.durationMs ?? doc.duration_ms,
    requireMetadata: true,
    metadata
  });
}

function parseJsonLyrics(source) {
  let doc;
  try {
    doc = JSON.parse(source);
  } catch {
    return createResult({ message: "JSON lyrics could not be parsed.", lyrics: source });
  }

  if (!isRecord(doc) || doc.format !== "lyrics-json") {
    return createResult({
      message: 'JSON lyrics must include "format": "lyrics-json" and a "lines" array.',
      lyrics: source
    });
  }

  return buildTimedPayload({
    source,
    format: "json",
    flagKey: "isJson",
    lines: normalizeTimedLines(doc.lines),
    durationMs: doc.duration_ms ?? doc.durationMs
  });
}

/* ------------------------------------------------------------------ */
/* SRT / WebVTT                                                       */
/* ------------------------------------------------------------------ */

function parseCueTimestamp(str) {
  const m = String(str).trim().match(/^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/);
  if (!m) return null;
  const hours = Number(m[1] ?? 0);
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  if (minutes > 59 || seconds > 59) return null;
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + Number(m[4]);
}

function parseSrtLyrics(source) {
  const blocks = source.trim().split(/\n\s*\n/);
  const lines = [];

  for (const block of blocks) {
    const blockLines = block.split("\n").map(l => l.trimEnd());
    if (blockLines.length < 2) {
      return createResult({ message: "Invalid SRT cue block.", lyrics: source });
    }
    if (!/^\d+$/.test(blockLines[0].trim())) {
      return createResult({ message: "Each SRT cue must start with a sequence number.", lyrics: source });
    }
    const timeMatch = blockLines[1].trim().match(/^(\S+)\s*-->\s*(\S+)$/);
    const startMs = timeMatch ? parseCueTimestamp(timeMatch[1]) : null;
    const endMs = timeMatch ? parseCueTimestamp(timeMatch[2]) : null;
    if (startMs === null || endMs === null) {
      return createResult({ message: "SRT timestamps must use HH:MM:SS,mmm --> HH:MM:SS,mmm.", lyrics: source });
    }
    if (endMs <= startMs) {
      return createResult({ message: "SRT cue end time must be after start time.", lyrics: source });
    }
    const text = cleanCueText(blockLines.slice(2).join("\n"));
    if (text) lines.push({ text, start_ms: startMs, end_ms: endMs });
  }

  lines.sort((a, b) => a.start_ms - b.start_ms);
  return buildTimedPayload({ source, format: "srt", flagKey: "isSrt", lines });
}

function parseVttLyrics(source) {
  const blocks = source.trim().split(/\n\s*\n/);
  const lines = [];

  // The first block is the header ("WEBVTT" plus optional header lines). If a cue follows
  // immediately without a blank line, keep it.
  const headerLines = blocks[0].split("\n");
  const cueInHeader = headerLines.findIndex(l => l.includes("-->"));
  blocks[0] = cueInHeader === -1 ? "" : headerLines.slice(cueInHeader).join("\n");

  for (const block of blocks) {
    if (!block.trim()) continue;
    const blockLines = block.split("\n").map(l => l.trimEnd());
    if (/^(?:NOTE|STYLE|REGION)\b/.test(blockLines[0].trim())) continue;

    const timingIndex = blockLines.findIndex(l => l.includes("-->"));
    if (timingIndex === -1) {
      return createResult({ message: "WebVTT cues must include valid timestamps and text.", lyrics: source });
    }
    const [startPart, endPart = ""] = blockLines[timingIndex].split("-->");
    const startMs = parseCueTimestamp(startPart);
    const endMs = parseCueTimestamp(endPart.trim().split(/\s+/)[0]);
    if (startMs === null || endMs === null || endMs <= startMs) {
      return createResult({ message: "Invalid WebVTT timestamp range.", lyrics: source });
    }
    const text = cleanCueText(blockLines.slice(timingIndex + 1).join("\n"));
    if (text) lines.push({ text, start_ms: startMs, end_ms: endMs });
  }

  lines.sort((a, b) => a.start_ms - b.start_ms);
  return buildTimedPayload({ source, format: "vtt", flagKey: "isVtt", lines });
}

/* ------------------------------------------------------------------ */
/* Entry point                                                        */
/* ------------------------------------------------------------------ */

export function validateCommunityLyrics(value) {
  if (typeof value !== "string") {
    return createResult({ message: "Paste plain lyrics, valid LRC, SRT, WebVTT, TTML, YAML, or JSON." });
  }

  const lyrics = value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (lyrics.length > MAX_INPUT_CHARS) {
    return createResult({ message: "Submitted content is too large.", lyrics });
  }
  if (HIDDEN_CHARS.test(lyrics)) {
    return createResult({ message: MSG_HIDDEN, lyrics });
  }

  const ttmlCandidate = lyrics
    .replace(/^\s*<\?xml\b[^?]*\?>\s*/i, "")
    .replace(/^(?:<!--[\s\S]*?-->\s*)+/, "")
    .trimStart();

  if (/^<(?:[\w.-]+:)?tt(?:\s|>)/i.test(ttmlCandidate)) return parseTtmlLyrics(lyrics);
  if (lyrics.startsWith("{")) return parseJsonLyrics(lyrics);
  // Anchored to the start of the document: a plain lyric line like "Version: of me" must not trigger YAML.
  if (/^(?:---[ \t]*\n)?version[ \t]*:/.test(lyrics)) return parseYamlLyrics(lyrics);
  if (/^WEBVTT(?:\s|$)/i.test(lyrics)) return parseVttLyrics(lyrics);
  if (/^\d+[ \t]*\n\d+:\d{2}:\d{2}[,.]\d{3}[ \t]*-->/.test(lyrics)) return parseSrtLyrics(lyrics);

  const lines = lyrics.split("\n");
  // Only lines that START with a timestamp count, so prose like "at 3:15]" is not mistaken for LRC.
  if (lines.some(line => /^\s*\[?\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/.test(line))) {
    return parseLrcLyrics(lyrics, lines);
  }

  // Plain text: tidy trailing whitespace and collapse runs of blank lines.
  const plain = lines.map(line => line.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n");
  const contentError = validateLyricText(plain);
  if (contentError) return createResult({ message: contentError, lyrics: plain });

  return createResult({
    valid: true,
    lyrics: plain,
    format: "plain",
    plainLyrics: plain
  });
}