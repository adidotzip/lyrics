import test from "node:test";
import assert from "node:assert/strict";
import { lyricsSimilarity } from "./cache.js";

test("lyrics similarity ignores punctuation, case, timestamps and section labels", () => {
  const source = "[00:12.30] [Chorus]\nHello, WORLD!\n[00:16.00] It's me.";
  const submitted = "hello world\nits me";
  assert.equal(lyricsSimilarity(source, submitted), 1);
});

test("a few changed or missing words keep a long correct submission highly similar", () => {
  const reference = Array.from({ length: 80 }, (_, index) => "line" + index + " stays the same").join("\n");
  const changed = reference.replace("line17 stays the same", "line17 remains the same")
    .replace("line42 stays the same", "line42 is still the same");
  assert.ok(lyricsSimilarity(reference, changed) > 0.94);
});

test("word order changes are not treated as an exact match", () => {
  assert.ok(lyricsSimilarity("you and I will find our way home", "home way our find will I and you") < 0.5);
});

test("empty lyrics never match", () => {
  assert.equal(lyricsSimilarity("", "some lyrics here"), 0);
});
