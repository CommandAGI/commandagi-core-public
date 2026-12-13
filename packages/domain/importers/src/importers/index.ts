import type { Archive, Entry, Inflate } from '../archive.ts';
import { ZipArchive } from '../archive.ts';
import type { NewEv } from '../events.ts';
import type { Importer, Progress, ImportContext } from './common.ts';
import { chatgpt, claude } from './ai.ts';
import { x } from './x.ts';
import { mail } from './mail.ts';
import { calendar, notion, linkedin } from './docs.ts';
import { takeout, meta, discord, slack, telegram, reddit, whatsapp } from './social.ts';
import { media } from './media.ts';
import { location } from './location.ts';

// Exocortex's own export (its .tar of events, raw EEG and frames) is read by Exocortex's importer, which it passes in
// with these: `detect(entries, [exocortex, ...IMPORTERS])`.
export const IMPORTERS: Importer[] = [chatgpt, claude, x, takeout, meta, linkedin, discord, slack, telegram, reddit, whatsapp, notion, mail, calendar, media, location];
export type { Importer, Progress, ImportContext };

export interface Detected { importer: Importer; score: number }

// Highest-scoring importer per platform family; several can run on one archive (a Takeout holds mail and calendars).
export function detect(entries: Entry[], importers: Importer[] = IMPORTERS): Detected[] {
  const scored = importers.map((importer) => ({ importer, score: importer.detect(entries) })).filter((d) => d.score >= 0.5);
  const ai = scored.filter((d) => d.importer.id === 'chatgpt' || d.importer.id === 'claude').sort((a, b) => b.score - a.score);
  return scored.filter((d) => !ai.slice(1).includes(d)).sort((a, b) => b.score - a.score);
}

// Exports sometimes nest zips (Notion's Part-1.zip, Takeout's split archives, LinkedIn's .zip.zip): open them in place.
class CompositeArchive implements Archive {
  name: string;
  parts: { prefix: string; a: Archive }[];
  constructor(name: string, parts: { prefix: string; a: Archive }[]) { this.name = name; this.parts = [...parts].sort((x, y) => y.prefix.length - x.prefix.length); }
  entries() { return this.parts.flatMap(({ prefix, a }) => a.entries().map((e) => ({ ...e, path: prefix + e.path }))); }
  async read(path: string) {
    for (const { prefix, a } of this.parts) if (path.startsWith(prefix)) return a.read(path.slice(prefix.length));
    throw new Error(`not in archive: ${path}`);
  }
}

export async function expandNested(a: Archive, inflate: Inflate, maxBytes = 2_000_000_000): Promise<Archive> {
  const zips = a.entries().filter((e) => /\.zip$/i.test(e.path) && e.size < maxBytes);
  if (!zips.length) return a;
  const parts: { prefix: string; a: Archive }[] = [{ prefix: '', a }];
  for (const z of zips) {
    try {
      const bytes = await a.read(z.path);
      const src = { size: bytes.length, read: async (o: number, n: number) => bytes.subarray(o, o + n) };
      parts.push({ prefix: z.path + '/', a: await expandNested(await ZipArchive.open(z.path, src, inflate), inflate, maxBytes) });
    } catch { /* not a zip after all */ }
  }
  return new CompositeArchive(a.name, parts);
}

export interface RunResult { platforms: { id: string; name: string; counts: Record<string, number>; added: number; ms: number }[]; log: string[] }

export async function runImport(
  archive: Archive,
  inflate: Inflate,
  sink: (evs: NewEv[]) => number,            // returns how many were new (the store deduplicates by id)
  onProgress: (p: Progress & { platform: string }) => void,
  only?: string[],
  keepFile?: ImportContext['keepFile'],
  importers: Importer[] = IMPORTERS,
): Promise<RunResult> {
  const a = await expandNested(archive, inflate);
  const found = detect(a.entries(), importers).filter((d) => !only || only.includes(d.importer.id));
  const res: RunResult = { platforms: [], log: [] };
  if (!found.length) res.log.push('No known export layout found in this archive.');
  for (const { importer } of found) {
    const t0 = Date.now();
    let added = 0;
    const counts = await importer.run({
      archive: a,
      emit: (evs) => { added += sink(evs.filter((e) => Number.isFinite(e.time))); },
      progress: (p) => onProgress({ ...p, platform: importer.name }),
      log: (m) => res.log.push(`${importer.name}: ${m}`),
      keepFile,
    });
    res.platforms.push({ id: importer.id, name: importer.name, counts, added, ms: Date.now() - t0 });
  }
  return res;
}
