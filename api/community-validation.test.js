import test from "node:test";
import assert from "node:assert/strict";
import { validateCommunityLyrics } from "../src/lib/community-lyrics.js";

test("accepts ordinary plain-text lyrics and section labels", () => {
  assert.equal(validateCommunityLyrics("[Verse 1]\nA line of lyrics\nAnother lyric line").valid, true);
});

test("accepts valid LRC with metadata and timestamped lines", () => {
  const result = validateCommunityLyrics("[ti:Song]\n[ar:Artist]\n[00:01.20]First line\n[00:02.40]Second line");
  assert.equal(result.valid, true);
  assert.equal(result.isLrc, true);
  assert.equal(result.plainLyrics, "First line\nSecond line");
  assert.match(result.syncedLyrics, /\[00:01.20\]First line/);
});

test("rejects malformed or incomplete LRC timestamps", () => {
  assert.equal(validateCommunityLyrics("[00:75.20]First line\n[00:02.40]Second line").valid, false);
  assert.equal(validateCommunityLyrics("[00:01.20]First line\nSecond line without a timestamp").valid, false);
  assert.equal(validateCommunityLyrics("[00: 01.20]Malformed timestamp").valid, false);
});

test("rejects links, HTML, and executable code", () => {
  assert.equal(validateCommunityLyrics("A lyric line\nhttps://example.com/payload").valid, false);
  assert.equal(validateCommunityLyrics("A lyric line\nexample.com").valid, false);
  assert.equal(validateCommunityLyrics("A lyric line\nalert(1)").valid, false);
  assert.equal(validateCommunityLyrics("A lyric line\n<script>alert(1)</script>").valid, false);
  assert.equal(validateCommunityLyrics("A lyric line\n```js\nalert(1)\n```").valid, false);
});

test("rejects oversized lines and hidden control characters", () => {
  assert.equal(validateCommunityLyrics("A".repeat(501) + "\nAnother lyric line").valid, false);
  assert.equal(validateCommunityLyrics("First line\u0000\nSecond line").valid, false);
});
