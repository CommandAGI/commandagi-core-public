/** Types for settings.js (one settings model: settings.json per realization level). */
export type SettingLevel = 'global' | 'user' | 'folder';
export type MergeRule = 'default' | 'cap' | 'floor' | 'entries';
export interface SettingDefinition {
  check(value: unknown): boolean;
  describe: string;
  default: unknown;
  title: string;
  levels: SettingLevel[];
  perExtension?: boolean;
  merge?: MergeRule;
  /** A list whose entries are refused one by one: the list's shape, and why one entry is refused (null: kept). */
  items?: { list(value: unknown): boolean; problem(entry: unknown): string | null };
  app?: string;
}
export declare const MERGE_RULES: readonly MergeRule[];
export declare const SETTINGS: Record<string, Readonly<SettingDefinition>>;
export declare const settingTypes: Readonly<Record<string, unknown>>;
export interface MergedSettings {
  problems: Array<{ realization: string; key: string; message: string; entry?: unknown }>;
  get(key: string, opts?: { ext?: string }): unknown;
  origin(key: string, opts?: { ext?: string }): string;
  shadowed(key: string, opts?: { ext?: string }): string[];
  all(): Record<string, { value: unknown; origin: string }>;
}
export declare function defineSettings(app: string, defs: Record<string, Partial<SettingDefinition>>): string[];
export declare function parseJsonc(text: string): Record<string, unknown>;
export declare function mergeSettings(layers: Record<string, Record<string, unknown> | null | undefined>, order?: { accounts?: string[] | null; user?: boolean; folders?: string[] }): MergedSettings;
export declare function mergeChain(chain: Array<{ realization: string; level: SettingLevel; file: Record<string, unknown> | null | undefined }>): MergedSettings;
export declare function validateSettingsFile(file: unknown): Record<string, unknown>;
export declare function settingsWithValue(file: Record<string, unknown> | null | undefined, key: string, value: unknown, opts?: { ext?: string }): Record<string, unknown>;
