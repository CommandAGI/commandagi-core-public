/** Which files have a picture (docs/suggestions.md § previews): types for previews.js. */
export interface PreviewRow {
  readonly id: string;
  readonly paths?: readonly RegExp[];
  readonly names?: readonly string[];
  readonly ends?: readonly string[];
  readonly draws: "picture" | "text";
  /** The Drive draws it as SVG with no browser (plain-pictures.js). */
  readonly plain?: boolean;
}
export interface PreviewOfOptions {
  kind?: string | null;
  source?: string | null;
  evalGraph?: Record<string, unknown> | null;
  mime?: string;
}
export declare const PREVIEWS: readonly PreviewRow[];
export declare function previewOf(path: string, opts?: PreviewOfOptions | null): PreviewRow | null;
export declare const previewRow: (id: string) => PreviewRow | null;
export declare const PREVIEW_PAGE: string;
export declare const PREVIEW_REDRAW_MS: number;
export declare const PREVIEW_SIZE: { readonly width: number; readonly height: number };
export type PreviewTheme = "dark" | "light";
export declare const PREVIEW_THEMES: readonly PreviewTheme[];
export declare const previewTheme: (theme: unknown) => PreviewTheme;
export declare const previewPageUrl: (address: string, size?: { width: number; height: number }, theme?: PreviewTheme) => string;
export declare const SHARE_CARD_SIZE: { readonly width: number; readonly height: number };
export declare const cardPageUrl: (address: string, card?: { title?: string; by?: string }, theme?: PreviewTheme) => string;
export declare function samePreviewPage(href: string, url: string): boolean;
export declare const thumbSuffix: (theme: PreviewTheme) => string;
export declare const PREVIEW_COOKIE: string;
