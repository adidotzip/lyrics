const LRC_METADATA = new Set(["ti", "ar", "al", "by", "re", "ve", "length", "offset", "kana", "la", "au", "tool", "id"]);

function isLrcLine(line) {
  let rest = line.trim();
  if (!rest) return true;
  const metadata = rest.match(/^\[([a-z]+):([^\]]*)\]$/i);
  if (metadata) return LRC_METADATA.has(metadata[1].toLowerCase());

  let timestamps = 0;
  while (rest.startsWith("[")) {
    const match = rest.match(/^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/);
    if (!match) break;
    const minutes = Number(match[1]);
    const seconds = Number(match[2]);
    if (minutes > 999 || seconds > 59) return false;
    timestamps += 1;
    rest = rest.slice(match[0].length);
  }
  return timestamps > 0 && rest.trim().length > 0;
}

export function validateCommunityLyrics(value) {
  if (typeof value !== "string") {
    return { valid: false, message: "Enter the lyrics as plain text." };
  }

  const lyrics = value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (lyrics.length < 10 || lyrics.length > 30000) {
    return { valid: false, message: "Lyrics must be between 10 and 30,000 characters.", lyrics };
  }

  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(lyrics)) {
    return { valid: false, message: "Remove hidden control characters and try again.", lyrics };
  }
  if (/\b(?:https?|ftp|file|data|javascript|mailto):|\bwww\.|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b/i.test(lyrics) ||
      /\[[^\]]{1,160}\]\(\s*[^)]+\)/.test(lyrics) ||
      /<\/?[a-z][^>]*>|<\s*!doctype|<\?xml/i.test(lyrics)) {
    return { valid: false, message: "Links and HTML are not allowed. Submit lyrics as plain text.", lyrics };
  }
  if (/\x60{3}|\x60[^\n]*\x60|(?:^|\n)\s*#!|\b(?:eval|document\.cookie|window\.location|process\.env)\b|=>|[$][{]|\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|\bfunction\s+[A-Za-z_$][\w$]*\s*\(|\bconsole\.(?:log|warn|error)\s*\(|\balert\s*\(/i.test(lyrics)) {
    return { valid: false, message: "Code or executable content is not allowed.", lyrics };
  }

  const lines = lyrics.split("\n");
  if (lines.length > 600 || lines.some(line => line.length > 500)) {
    return { valid: false, message: "Keep lyrics under 600 lines and 500 characters per line.", lyrics };
  }

  const hasTimestamp = lines.some(line => /\[\s*[+-]?\d{1,3}\s*:/.test(line));
  if (hasTimestamp && !lines.every(isLrcLine)) {
    return { valid: false, message: "This looks like LRC. Every lyric line needs a valid [mm:ss.xx] timestamp, and seconds must be 00–59.", lyrics };
  }

  const isLrc = hasTimestamp;
  const syncedLyrics = isLrc
    ? lines.filter(line => !/^\\s*\\[(?:ti|ar|al|by|re|ve|length|offset|kana|la|au|tool|id):/i.test(line)).join("\\n")
    : null;
  const plainLyrics = isLrc
    ? syncedLyrics.split("\\n").map(line => line.replace(/^(?:\\[\\d{1,3}:\\d{2}(?:[.:]\\d{1,3})?\\])+\\s*/, "")).join("\\n").trim()
    : lyrics;
  return { valid: true, message: "", lyrics, isLrc, plainLyrics, syncedLyrics };
}
