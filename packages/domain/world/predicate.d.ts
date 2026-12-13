/** Types for predicate.js: the record predicate and the promotion rule (docs/scripts.md § own run or record). */
export type WhenTest =
  | string
  | number
  | boolean
  | null
  | Array<string | number | boolean>
  | {
      eq?: string | number | boolean;
      ne?: string | number | boolean;
      gt?: number | string;
      gte?: number | string;
      lt?: number | string;
      lte?: number | string;
      in?: Array<string | number | boolean>;
      glob?: string;
      contains?: string;
      exists?: boolean;
    };
export type WhenCondition = Record<string, WhenTest>;
export type When = WhenCondition | WhenCondition[] | null;
export type Slug = string | { paths: string[]; pattern?: string | null };
export interface PredicateRecord {
  key?: string;
  class?: string;
  about?: string;
  title?: string;
  data?: unknown;
}
export interface PromotionRule {
  into: string;
  /** A `When`; read as data, so any JSON (whenProblems says what is wrong with it). */
  when?: unknown;
  slug: Slug;
  name?: string | null;
  props?: Record<string, string>;
}
export type Promotion =
  | { own: true; id: string; folder: string; props: Record<string, string> }
  | { own: false; why: string };
export declare const DATA_PATH: RegExp;
export declare const SLUG_PROP: "$slug";
export declare function whenProblems(when: unknown): string[];
export declare function whenHolds(when: unknown, record: PredicateRecord): boolean;
export declare function whenReadsBody(when: unknown): boolean;
export declare function slugProblems(slug: unknown): string[];
export declare function slugValue(slug: Slug, record: PredicateRecord): string | null;
export declare function valueAt(record: PredicateRecord, path: string): string | null;
export declare function folderWord(text: string): string;
export declare function shortHash(text: string): string;
export declare function folderOf(into: string, id: string, name?: string): string;
export declare function promotion(rule: PromotionRule, record: PredicateRecord): Promotion;
