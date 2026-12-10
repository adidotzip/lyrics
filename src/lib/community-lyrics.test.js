import test from "node:test";
import assert from "node:assert/strict";
import { validateCommunityLyrics } from "./community-lyrics.js";

const validLrcRedTtml = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:lrc="http://lrc.red/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" lrc:timing="Word" xml:lang="en">
  <head><metadata><ttm:agent type="person" xml:id="v1"/><sourceMetadata xmlns="http://lrc.red/lyric-ttml-internal"><translations/><songwriters><songwriter>Example Writer</songwriter></songwriters></sourceMetadata></metadata></head>
  <body dur="0:12.000"><div begin="0.040" end="12.000" lrc:songPart="Verse"><p begin="0.040" end="3.000"><span begin="0.040" end="0.500">You</span> <span begin="0.500" end="1.000">are</span> <span begin="1.000" end="3.000">mine</span></p><p begin="3.000" end="6.000">Meet me in D.C. tonight</p></div></body>
</tt>`;

test("accepts valid LRCRED TTML with word timing and vendor metadata", () => {
  const result = validateCommunityLyrics(validLrcRedTtml);
  assert.equal(result.valid, true, result.message);
  assert.equal(result.isTtml, true);
  assert.equal(result.syncLevel, "word");
  assert.match(result.plainLyrics, /D\.C\. tonight/);
});

test("rejects XML that is not in the TTML namespace", () => {
  const result = validateCommunityLyrics(validLrcRedTtml.replace("http://www.w3.org/ns/ttml", "urn:not-ttml"));
  assert.equal(result.valid, false);
  assert.equal(result.message, "TTML must be a valid timed-text document.");
});

test("rejects TTML without timed lyric content", () => {
  const result = validateCommunityLyrics(validLrcRedTtml.replace(/\s+(?:begin|end|dur)="[^"]*"/g, ""));
  assert.equal(result.valid, false);
  assert.equal(result.message, "TTML must contain timed lyric paragraphs.");
});

test("accepts lyrics longer than the former 30,000-character limit", () => {
  const longLyrics = Array.from({ length: 61 }, () => "la ".repeat(166).trim()).join("\n");
  assert.ok(longLyrics.length > 30_000);
  const result = validateCommunityLyrics(longLyrics);
  assert.equal(result.valid, true, result.message);
});
