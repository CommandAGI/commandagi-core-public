// Document — the block-based rich-text document model (the office-style "Document"). Pure and
// server-safe (no DOM/React) so agents (deployments/platform/cloudflare/api-worker) can read/author documents server-side and helpers
// can be unit-tested without a browser. A page (declared by its code, `.page.tsx`) is an ordered list of blocks,
// each carrying a small slice of sanitized inline HTML (bold/italic/links/…) for text blocks, or a
// reference (image src) for media blocks. This is intentionally simpler than a full nested rich-text
// CRDT: a flat block list maps cleanly onto a WYSIWYG editor (one contentEditable per block) and onto
// HTML/Markdown export, which is the right altitude for a consumer document tool.

export type DocBlockType =
  | "p" // paragraph
  | "h1"
  | "h2"
  | "h3"
  | "ul" // bulleted list item
  | "ol" // numbered list item
  | "todo" // checklist item
  | "quote"
  | "code" // monospace code block (html holds the raw text, escaped)
  | "divider"
  | "image";

export interface DocBlock {
  id: string;
  type: DocBlockType;
  /** Inline content for text blocks — sanitized HTML (a subset: b/i/u/s/code/a/br). Empty for
   *  divider/image. For `code`, holds the escaped raw source. */
  html?: string;
  /** image blocks: Drive content URL / data URL + alt text. */
  src?: string;
  alt?: string;
  /** todo blocks: whether checked. */
  checked?: boolean;
  /** code blocks: optional language hint. */
  lang?: string;
  /** p, h1-h3 and quote: the alignment; absent is left. */
  align?: BlockAlign;
}

export type BlockAlign = "left" | "center" | "right" | "justify";
/** The blocks that take an alignment. */
export const ALIGNED_TYPES: readonly DocBlockType[] = ["p", "h1", "h2", "h3", "quote"];

/** The page's paper and its typeface: a few, chosen once for the page (not a font menu per selection). */
export type Paper = "letter" | "a4";
export type PageFont = "sans" | "serif" | "mono";
export interface PageSetup {
  paper?: Paper;
  font?: PageFont;
}

export interface DocMeta {
  title?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface DocDocument {
  format: "page";
  version: 1;
  blocks: DocBlock[];
  meta?: DocMeta;
  /** Absent: letter paper, the sans typeface. */
  page?: PageSetup;
}
