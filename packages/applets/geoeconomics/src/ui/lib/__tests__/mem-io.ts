// A geo project's files in memory, as the studio's host reads and writes them (GeoeconomicsHostAdapter) and as an
// operation's own file IO (GeoFileIO) does: the one fake the studio's tests need, since a real folder and a real
// browser are the edges they do not run. `files` holds each file's text as it would be on disk: a geo document is its
// code, read and written through the one reader and writer every host uses (`geoCodeFiles`), with the in-process
// runner standing in for the sandbox's worker.
import { resolveNodeKind } from "@commandagi/node-kinds";
import { runCodeSource } from "@commandagi/document/code/runner";
import { declaredOf } from "@commandagi/document/code/declared";
import type { GeoFileIO } from "@commandagi/app-geoeconomics/project-operations";
import { GEO_DOCUMENT, geoCodeFiles } from "@commandagi/app-geoeconomics/code-files";
import type { GeoeconomicsHostAdapter, FileEntry, FileChangeListener } from "../host";

const run = async (input: Parameters<typeof runCodeSource>[0]) => runCodeSource(input);

export class MemIO implements GeoeconomicsHostAdapter, GeoFileIO {
  files = new Map<string, string>();
  seq = 0;
  private code = geoCodeFiles({ read: async (p) => this.files.get(p) ?? null, write: async (p, t) => void this.files.set(p, t) }, run);
  readFile(p: string) {
    return this.code.read(p);
  }
  writeFile(p: string, b: string) {
    return this.code.write(p, b);
  }
  async writeBytes(p: string, bytes: Uint8Array) {
    this.files.set(p, new TextDecoder().decode(bytes));
  }
  async readBytes(p: string) {
    const file = this.files.get(p);
    return file === undefined ? null : new TextEncoder().encode(file);
  }
  /** No pane behind this IO: nothing records a run here, and a run's caller says so. */
  principal = () => null;
  replica = () => null;
  createFile = this.writeFile;
  async deleteFile(p: string) {
    this.files.delete(p);
  }
  async moveFile(a: string, b: string) {
    this.files.set(b, this.files.get(a)!);
    this.files.delete(a);
  }
  async listDirectory(dir: string): Promise<FileEntry[]> {
    const pfx = dir ? dir.replace(/\/?$/, "/") : "";
    const dirs = new Set<string>();
    const out: FileEntry[] = [];
    for (const k of this.files.keys()) {
      if (pfx && !k.startsWith(pfx)) continue;
      const rest = k.slice(pfx.length);
      const slash = rest.indexOf("/");
      if (slash === -1) out.push({ path: k, name: rest, type: resolveNodeKind({ name: rest }).id });
      else dirs.add(rest.slice(0, slash));
    }
    return [...[...dirs].map((name) => ({ path: pfx + name, name, type: "folder" as const })), ...out];
  }
  watchPath(_p: string, _l: FileChangeListener) {
    return () => {};
  }
  async ready() {}
  now() {
    return "2026-07-19T00:00:00.000Z";
  }
  id(prefix: string) {
    return `${prefix}_${++this.seq}`;
  }
  /** A file as the studio holds it: a geo document as the envelope its code declares, a record as its JSON. */
  json(path: string) {
    const text = this.files.get(path)!;
    return GEO_DOCUMENT.test(path) ? declaredOf(path, text, runCodeSource({ path, source: text, inputs: {} })).doc : JSON.parse(text);
  }
}
