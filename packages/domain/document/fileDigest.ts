/**
 * What a file IS, in one line, without reading it into someone's context.
 *
 * An agent with a file open needs a rung between the two things it had: a bare filename (which tells it
 * nothing, so it either ignores the file or reads all of it to find out whether it mattered) and the
 * whole content pasted into the conversation (which is expensive, crowds out the actual dialogue, and is
 * wrong the moment the file is a 40 MB dataset). The rung is a STRUCTURAL digest: kind, size, shape, and
 * the handful of landmarks that let you decide whether to open it — a heading outline, a CSV's columns, a
 * module's exported names.
 *
 * Everything here is derived, never generated: no model call, no cost, no hallucinated summary of a file
 * nobody read. That is deliberate — a digest that can be WRONG is worse than a filename, because it gets
 * trusted. Every fact below is something the bytes literally say.
 *
 * Pure and server-safe: the thread DO computes it when a file is attached or changes, the web can compute
 * it for a preview, and both get the same answer.
 */
import { nodeKindById, type NodeType } from "@commandagi/node-kinds";

export interface FileDigestInput {
  /**
   * The node's name, when it has one.
   *
   * OPTIONAL, because a document generated in memory has no name and is not thereby undescribable —
   * it still has a kind, a size and a shape. This field being required was the last place the digest
   * assumed every describable thing had first been given an address.
   */
  name?: string;
  /** The stored node type, independent of its filename or transport headers. */
  type: NodeType;
  size?: number;
  /** Decoded text when the file is text-shaped and the caller could read it. The caller bounds the read. */
  text?: string | null;
  /** The caller's read budget cut `text` short — facts derived from it describe only the head. */
  truncated?: boolean;
}

export interface FileDigest {
  kindId: NodeType;
  kindLabel: string;
  /** Structural facts, most identifying first. Never empty — size/kind always yield one. */
  facts: string[];
}

/** How many landmarks (headings, symbols, columns, keys) a digest lists before it stops. */
const MAX_LANDMARKS = 6;
/** Only this much text is scanned — a digest of a 10 MB log must not cost 10 MB of work. */
const SCAN_LIMIT = 64_000;

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "unknown size";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** Collapse whitespace and clip, so one runaway line can't become the whole digest. */
function clip(s: string, max = 80): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function lineCount(text: string): number {
  let n = 1;
  for (const ch of text) if (ch === "\n") n++;
  return n;
}

/** The first line with something on it — a text file's cheapest identifying fact. */
function firstMeaningfulLine(text: string): string | null {
  for (const raw of text.split("\n", 40)) {
    const line = raw.trim();
    if (line) return line;
  }
  return null;
}

function markdownFacts(text: string): string[] {
  const facts: string[] = [];
  const headings: string[] = [];
  let title: string | null = null;
  for (const raw of text.split("\n")) {
    const m = /^(#{1,3})\s+(.+)$/.exec(raw.trim());
    if (!m) continue;
    const level = m[1]!.length;
    const label = clip(m[2]!.replace(/#+\s*$/, ""), 48);
    if (level === 1 && !title) title = label;
    else if (headings.length < MAX_LANDMARKS) headings.push(label);
  }
  if (title) facts.push(`titled “${title}”`);
  else {
    const first = firstMeaningfulLine(text);
    if (first) facts.push(`starts “${clip(first, 60)}”`);
  }
  if (headings.length) facts.push(`sections: ${headings.join(", ")}`);
  return facts;
}

/** Declared top-level names — what you'd want to know before opening a module. */
const SYMBOL_RE =
  /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum|def|struct|impl|fn|func)\s+([A-Za-z_$][\w$]*)/;

function codeFacts(text: string): string[] {
  const names: string[] = [];
  const exported: string[] = [];
  for (const raw of text.split("\n")) {
    const m = SYMBOL_RE.exec(raw);
    if (!m) continue;
    const name = m[1]!;
    if (/^\s*export\b/.test(raw)) {
      if (!exported.includes(name)) exported.push(name);
    } else if (!names.includes(name)) names.push(name);
  }
  // Exported names identify a module; internal ones only matter when nothing is exported.
  const shown = (exported.length ? exported : names).slice(0, MAX_LANDMARKS);
  if (!shown.length) return [];
  const label = exported.length ? "exports" : "defines";
  const more = (exported.length ? exported : names).length - shown.length;
  return [`${label} ${shown.join(", ")}${more > 0 ? ` +${more} more` : ""}`];
}

function jsonFacts(text: string): string[] {
  try {
    const value: unknown = JSON.parse(text);
    if (Array.isArray(value))
      return [`an array of ${value.length} item${value.length === 1 ? "" : "s"}`];
    if (value && typeof value === "object") {
      const keys = Object.keys(value as Record<string, unknown>);
      const shown = keys.slice(0, MAX_LANDMARKS);
      const more = keys.length - shown.length;
      return keys.length
        ? [`keys: ${shown.join(", ")}${more > 0 ? ` +${more} more` : ""}`]
        : ["an empty object"];
    }
    return [`a bare ${value === null ? "null" : typeof value}`];
  } catch {
    // Truncated or malformed: say so rather than inventing a shape. A partial read is the common case.
    return ["not parseable as JSON from the bytes read"];
  }
}

function yamlFacts(text: string): string[] {
  const keys: string[] = [];
  for (const raw of text.split("\n")) {
    const m = /^([A-Za-z0-9_-]+):/.exec(raw);
    if (m && !keys.includes(m[1]!)) keys.push(m[1]!);
    if (keys.length >= MAX_LANDMARKS) break;
  }
  return keys.length ? [`top-level keys: ${keys.join(", ")}`] : [];
}

function delimitedFacts(text: string, truncated: boolean, sep: string): string[] {
  const lines = text.split("\n").filter((l) => l.trim());
  if (!lines.length) return ["empty"];
  const columns = lines[0]!.split(sep).map((c) => clip(c.replace(/^"|"$/g, ""), 24));
  const shown = columns.slice(0, MAX_LANDMARKS);
  const moreCols = columns.length - shown.length;
  const rows = Math.max(0, lines.length - 1);
  return [
    `${columns.length} column${columns.length === 1 ? "" : "s"}: ${shown.join(", ")}${moreCols > 0 ? ` +${moreCols} more` : ""}`,
    truncated ? `${rows}+ rows (only the head was read)` : `${rows} row${rows === 1 ? "" : "s"}`,
  ];
}

function notebookFacts(text: string): string[] {
  try {
    const nb = JSON.parse(text) as {
      cells?: unknown[];
      metadata?: { kernelspec?: { language?: string } };
    };
    const cells = Array.isArray(nb.cells) ? nb.cells.length : 0;
    const lang = nb.metadata?.kernelspec?.language;
    return [`${cells} cell${cells === 1 ? "" : "s"}${lang ? ` · ${lang}` : ""}`];
  } catch {
    return ["not parseable as a notebook from the bytes read"];
  }
}

/**
 * Describe a file structurally. `text` is optional — a binary or unread file still gets an honest digest
 * from its kind and size, which is the point: the agent learns the file is a 12 MB Parquet dataset and
 * that reading it is a decision, not an accident.
 */
export function describeFile(input: FileDigestInput): FileDigest {
  const kind = nodeKindById(input.type);
  if (!kind) throw new Error(`Unknown node type: ${input.type}`);
  const facts: string[] = [];
  if (typeof input.size === "number") facts.push(formatBytes(input.size));

  const text = input.text ? input.text.slice(0, SCAN_LIMIT) : null;
  const truncated = !!input.truncated || (!!input.text && input.text.length > SCAN_LIMIT);
  if (text) {
    const lines = lineCount(text);
    facts.push(`${lines}${truncated ? "+" : ""} line${lines === 1 ? "" : "s"}`);
    switch (kind.id) {
      case "markdown":
        facts.push(...markdownFacts(text));
        break;
      case "code":
        facts.push(...codeFacts(text));
        break;
      case "json":
        facts.push(...(truncated ? [] : jsonFacts(text)));
        break;
      case "yaml":
        facts.push(...yamlFacts(text));
        break;
      case "csv":
        facts.push(
          ...delimitedFacts(
            text,
            truncated,
            (input.name ?? "").toLowerCase().endsWith(".tsv") ? "\t" : ",",
          ),
        );
        break;
      case "notebook":
        facts.push(...(truncated ? [] : notebookFacts(text)));
        break;
      default: {
        const first = firstMeaningfulLine(text);
        if (first) facts.push(`starts “${clip(first, 60)}”`);
      }
    }
  }

  return { kindId: kind.id, kindLabel: kind.label, facts };
}

/** One line for a prompt / a tooltip: `Markdown · 4.2 KB · 118 lines · titled “Launch checklist”`. */
export function renderFileDigest(digest: FileDigest): string {
  return [digest.kindLabel, ...digest.facts].join(" · ");
}
