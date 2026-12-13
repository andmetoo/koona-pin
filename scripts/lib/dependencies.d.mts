export const root: string;
export const tauri: string;
export const fonts: Record<string, string>;

export interface Dependency {
  /** `name version`; a crate's version starts with «v». */
  name: string;
  licence: string;
  where: string;
}

export function rust(): (Dependency & { linked: boolean; excepted: string[] })[];
export function javascript(): (Dependency & { folder: string })[];
export function graphHash(): string;
