// What the tests share: an import into a set of events kept by id, as a store keeps them (a second copy of an id is
// not added), and the fixtures' folder.
import type { NewEv } from '../src/events.ts';
import type { Archive } from '../src/archive.ts';
import type { ImportContext } from '../src/importers/common.ts';
import { runImport, type RunResult } from '../src/importers/index.ts';
import { openPath, inflate } from '../src/node.ts';

export const FX = new URL('./fixtures/', import.meta.url).pathname;

/** each fixture and the importer that reads it */
export const WANT: Record<string, string> = {
  'chatgpt-export.zip': 'chatgpt', 'claude-export.zip': 'claude', 'twitter-2026-10-30-synthetic.zip': 'x', 'x-archive': 'x',
  'Basic_LinkedInDataExport_10-30-2026.zip': 'linkedin', 'takeout-20261030T000000Z-001.zip': 'google', 'facebook-alexexample-2026-10-30.zip': 'meta',
  'discord-package.zip': 'discord', 'slack-export.zip': 'slack', 'telegram': 'telegram', 'reddit-export.zip': 'reddit',
  'WhatsApp Chat with Priya K.txt': 'whatsapp', 'notion-export.zip': 'notion', 'mail': 'email', 'calendar': 'calendar',
  'media': 'media', 'location': 'google-location', 'location-timeline': 'google-location',
};

export type Kept = NewEv & { id: string };

export class Events {
  byId = new Map<string, Kept>();
  add = (evs: NewEv[]) => { let n = 0; for (const e of evs) if (e.id && !this.byId.has(e.id)) { this.byId.set(e.id, e as Kept); n++; } return n; };
  get all() { return [...this.byId.values()]; }
  where(f: { source?: string; kind?: string }) { return this.all.filter((e) => (!f.source || e.source === f.source) && (!f.kind || e.kind === f.kind)); }
}

export async function importPath(path: string, into: Events, only?: string[]): Promise<RunResult> {
  const a = await openPath(path);
  try { return await runImport(a, inflate, into.add, () => {}, only); } finally { await a.close?.(); }
}

export async function importArchive(a: Archive, into: Events, only?: string[], keep?: ImportContext['keepFile']): Promise<RunResult> {
  return runImport(a, async () => { throw new Error('no zip here'); }, into.add, () => {}, only, keep);
}
