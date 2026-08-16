import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeReelUrl } from "../src/instagram.mjs";

const CANONICAL = "https://www.instagram.com/reel/Cx1y_Z2abc/";

test("normalizes the shapes people actually paste", () => {
  const inputs = [
    "https://www.instagram.com/reel/Cx1y_Z2abc/",
    "https://instagram.com/reel/Cx1y_Z2abc",
    "http://www.instagram.com/reels/Cx1y_Z2abc/?igsh=MzRlODBiNWFlZA==",
    "www.instagram.com/p/Cx1y_Z2abc/",
    "https://www.instagram.com/tv/Cx1y_Z2abc/",
    "  https://instagr.am/reel/Cx1y_Z2abc/  ",
    "Cx1y_Z2abc",
  ];
  for (const input of inputs) {
    assert.equal(normalizeReelUrl(input), CANONICAL, `failed for ${input}`);
  }
});

test("passes share redirects through untouched", () => {
  assert.equal(
    normalizeReelUrl("https://www.instagram.com/share/reel/_kmC8Jr4a"),
    "https://www.instagram.com/share/reel/_kmC8Jr4a/",
  );
});

test("rejects non-Instagram and malformed input", () => {
  const cases = [
    ["", /Paste an Instagram reel link/],
    ["   ", /Paste an Instagram reel link/],
    ["https://www.tiktok.com/@user/video/123", /Only Instagram links/],
    ["https://www.instagram.com/someprofile/", /not a reel or post link/],
    ["not a link at all!", /does not look like a link/],
  ];
  for (const [input, pattern] of cases) {
    assert.throws(() => normalizeReelUrl(input), pattern, `failed for ${JSON.stringify(input)}`);
  }
});
