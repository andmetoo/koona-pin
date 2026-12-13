import { useEffect, useState } from "react";

/** A package of `src/data/third-party-notices.json`, written by `bun run notices`. */
export interface NoticePackage {
  name: string;
  version: string;
  licence: string;
  kind: string;
  url: string;
  /** Under the MPL: where the source of the version shipped can be had. */
  source?: string;
  /** Indexes into {@link Notices.texts}: packages share the texts that are the same. */
  texts: number[];
}

export interface Notices {
  packages: NoticePackage[];
  texts: string[];
}

/**
 * The third-party notices the app carries, read from its own bundle, so offline; `null` until then.
 * A chunk of their own: nobody pays for them before opening them.
 */
export function useNotices(): Notices | null {
  const [notices, setNotices] = useState<Notices | null>(null);
  useEffect(() => {
    let shown = true;
    void import("../data/third-party-notices.json").then((module) => {
      // The fonts first: the file is in the alphabet's order, and two of them would be lost in it.
      const { packages, texts } = module.default;
      if (shown) setNotices({ texts, packages: [...packages].sort((a, b) => Number(b.kind === "font") - Number(a.kind === "font")) });
    });
    return () => {
      shown = false;
    };
  }, []);
  return notices;
}
