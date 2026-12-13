import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fonts, graphHash, javascript, root } from "../scripts/lib/dependencies.mjs";

interface Notices {
  graphHash: string;
  packages: { name: string; version: string; licence: string; kind: string; source?: string; texts: number[] }[];
  texts: string[];
}

const notices: Notices = JSON.parse(readFileSync(path.join(root, "src/data/third-party-notices.json"), "utf8"));
const stale = "run `bun run notices`";

describe("third-party notices", () => {
  it("follow the Cargo manifests, Cargo.lock and the installed npm packages", () => {
    expect(notices.graphHash, stale).toBe(graphHash());
    const listed = notices.packages.filter((p) => p.kind !== "crate").map((p) => `${p.name} ${p.version}`);
    const installed = javascript().map((d) => {
      const [name, version] = d.name.split(" ");
      return `${fonts[name] ?? name} ${version}`;
    });
    expect(listed.sort(), stale).toEqual(installed.sort());
  });

  it("give every package a licence text, and MPL-2.0 packages their source", () => {
    for (const p of notices.packages) {
      expect(p.texts.length, p.name).toBeGreaterThan(0);
      for (const i of p.texts) expect(notices.texts[i], p.name).toBeTruthy();
      if (p.kind === "crate" && p.licence.includes("MPL")) expect(p.source, p.name).toContain(p.version);
    }
    expect(notices.packages.filter((p) => p.kind === "font").map((p) => p.name)).toEqual(["Literata", "Onest"]);
  });
});
