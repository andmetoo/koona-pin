export const root: string;
export const tauri: string;

export interface Dependency {
  /** `name version`; a crate's version starts with «v». */
  name: string;
  licence: string;
  where: string;
}

export function rust(): (Dependency & { linked: boolean })[];
export function javascript(): (Dependency & { folder: string })[];
export function lockHash(): string;
