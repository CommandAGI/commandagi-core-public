/** Types for schemas.js, the schema catalog of record classes (docs/records.md § 2). */
/** A field's type: `number`, `integer`, `string`, `boolean`, `time`, `date`, `duration`, `object`, `x[]`; `?` makes it optional. Or the literals allowed (`null` among them makes it optional). */
export type FieldType = string | readonly (string | null)[];
export interface SchemaField {
  type: FieldType;
  /** A UCUM code, or `price`, `money` (in the record's currency) or `as-data` (the record gives its unit in `data.unit`). */
  unit?: string;
  semantic?: string;
  /** The default uncertainty when a record gives none: `exact`, `tick`, `published`, `none-given`. */
  u?: string;
  /** For `semantic: code`, the code list's id. */
  codes?: string;
  /** The power of ten the value is in. */
  scale?: number;
  describe?: string;
}
export interface RecordSchema {
  describe: string;
  subject: string;
  at: string;
  key: string;
  /** The currency of every `money` field when the record has no `currency` field. */
  currency?: string;
  fields: Record<string, SchemaField>;
  /** What the class's records may say in `quality` (docs/records.md § 3). */
  quality?: Record<string, unknown>;
}
/** Every class and family glob (`sec.filing.*`), once. */
export declare const SCHEMAS: Readonly<Record<string, RecordSchema>>;
/** The schema of a class: its own entry, else the longest family glob that matches it, else null. */
export declare function schemaOf(cls: string): RecordSchema | null;
/** Merges catalog files' entries; throws when one key is in two files. */
export declare function mergeOnce<T>(kind: string, files: Record<string, Record<string, T>>): Record<string, T>;
