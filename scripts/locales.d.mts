export const DEFAULT_LOCALES_DIR: string;
export const GENERATED: string;

export interface RegenerateFlags {
  srChanged: boolean;
  shareChanged: boolean;
}

export function pluralCategories(code: string): string[];
export function validateDottedKey(dottedKey: string): string[];
export function flatten(obj: Record<string, unknown>, prefix?: string, out?: Map<string, unknown>): Map<string, string>;
export function setNested(obj: Record<string, unknown>, dottedKey: string, value: string): void;
export function deleteNested(obj: Record<string, unknown>, dottedKey: string): boolean;
export function defaultRegenerate(flags: RegenerateFlags): void;

export function getKeysInDir(
  query: string,
  options?: { dir?: string; langs?: string[] | null },
): Record<string, Record<string, string>>;

export function applyPatchToDir(
  patch: Record<string, Record<string, string>>,
  options?: { dir?: string; partial?: boolean; regenerate?: (flags: RegenerateFlags) => void },
): { updatedKeys: number; touchedLangs: number };

export function deleteKeysInDir(
  patterns: string[],
  options?: { dir?: string; regenerate?: (flags: RegenerateFlags) => void },
): { removedTotal: number };

export function checkDir(options?: { dir?: string }): {
  allCodes: string[];
  enKeyCount: number;
  problems: Array<{ code: string; missing: string[]; extra: string[] }>;
};
