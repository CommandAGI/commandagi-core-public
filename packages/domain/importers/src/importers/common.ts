import type { Archive, Entry } from '../archive.ts';
import { readText } from '../archive.ts';
import type { NewEv } from '../events.ts';

export interface Progress { stage: string; done: number; total: number }
export interface ImportContext {
  archive: Archive;
  emit: (evs: NewEv[]) => void;        // batches of events
  progress: (p: Progress) => void;
  log: (msg: string) => void;
  // a file the export carries for the node's own folders (an exocortex export's raw EEG and frames); true if kept
  keepFile?: (dir: 'raw' | 'frames' | 'files', name: string, bytes: () => Promise<Uint8Array>) => Promise<boolean>;
}
export interface Importer {
  id: string;            // also the event `source`
  name: string;
  hint: string;          // where the user gets this export, shown in the import sheet
  // 0..1: how sure we are this archive holds this platform's export
  detect(entries: Entry[]): number;
  run(ctx: ImportContext): Promise<Record<string, number>>; // counts by kind
}

export const find = (entries: Entry[], re: RegExp) => entries.filter((e) => re.test(e.path));
export const has = (entries: Entry[], re: RegExp) => entries.some((e) => re.test(e.path));

export async function readJson<T = any>(a: Archive, path: string): Promise<T> {
  let t = await readText(a, path);
  if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
  return JSON.parse(t);
}

// X archives wrap JSON as `window.YTD.tweets.part0 = [...]`
export async function readYtd<T = any>(a: Archive, path: string): Promise<T> {
  const t = await readText(a, path);
  const i = t.indexOf('=');
  return JSON.parse(t.slice(i + 1));
}

// Meta (Facebook/Instagram) exports store UTF-8 bytes as \u00xx escapes: undo that.
export function fixMojibake(s: string | undefined): string {
  if (!s) return '';
  if (!/[\u0080-ÿ]/.test(s)) return s;
  try {
    const bytes = Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0xff));
    const out = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return out;
  } catch { return s; }
}

// A small RFC 4180 CSV parser (quoted fields, embedded newlines and quotes).
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], f = '', q = false;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = ''; rows.push(row); row = [];
    } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0]);
}

export function csvObjects(text: string, skipUntilHeader?: RegExp): Record<string, string>[] {
  let rows = parseCsv(text);
  if (skipUntilHeader) { const i = rows.findIndex((r) => skipUntilHeader.test(r.join(','))); if (i > 0) rows = rows.slice(i); }
  const [head, ...rest] = rows;
  if (!head) return [];
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
}

export function toMs(v: unknown): number {
  if (v === null || v === undefined || v === '') return NaN;
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v; // seconds or ms
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return toMs(Number(s));
  const t = Date.parse(s.replace(/ UTC$/, 'Z'));
  return t;
}

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// Collect events and flush to the store in batches.
export function batcher(ctx: ImportContext, size = 2000) {
  let buf: NewEv[] = [];
  const counts: Record<string, number> = {};
  return {
    add(e: NewEv) { buf.push(e); counts[e.kind ?? e.type] = (counts[e.kind ?? e.type] ?? 0) + 1; if (buf.length >= size) { ctx.emit(buf); buf = []; } },
    done() { if (buf.length) ctx.emit(buf); buf = []; return counts; },
    counts,
  };
}
