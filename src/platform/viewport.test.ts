import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Seen on a Galaxy S23+ with WebView 159: without it a field at the bottom of a sheet went up by the
// keyboard's height twice. No browser on a computer shows that, so the setting itself is held here.
it("the keyboard overlays the page, and never scrolls it", () => {
  expect(readFileSync("index.html", "utf8")).toMatch(/<meta name="viewport" content="[^"]*viewport-fit=cover, interactive-widget=overlays-content"/);
});
