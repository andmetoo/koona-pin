import { describe, expect, it } from "vitest";
import { starterLinks } from "./starter";

const t = ((key: string) => key) as never;

describe("starter links", () => {
  it("are koona.app and its products", () => {
    expect(starterLinks(t).map((l) => l.url)).toEqual([
      "https://koona.app/",
      "https://koona.app/books/",
      "https://koona.app/pin/",
      "https://koona.app/lightcal/",
      "https://koona.app/notes/",
    ]);
  });

  it("give Koona Pin's help in the App Store build, not the page that sells it on the web", () => {
    const urls = starterLinks(t, true).map((l) => l.url);
    expect(urls).toContain("https://koona.app/pin/help/");
    expect(urls).not.toContain("https://koona.app/pin/");
    expect(urls).toHaveLength(5);
  });
});
