import { isDirectory, resolveNodeKind, type NodeType } from "@commandagi/node-kinds";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { codeStem, documentSession, runInWorker, type Declared } from "@commandagi/document/code/documents";
import type { CodeSession } from "@commandagi/document/code/session";
import type { CodeRunInput, CodeRunOutput } from "@commandagi/document/code";
import { GEO_PROJECT, makeGeoProjectBytes } from "../../newProject";
import { GEO_DOCUMENT, readGeoCode, writeGeoCode } from "../../code-files";
// The HOST ADAPTER — the narrow seam between the geoeconomics applet and the platform's file system.
// The spec is explicit: authentication, orgs, permissions, persistence, and file storage belong to the
// host, NOT this applet. So all the applet ever assumes about the world is this interface: read/write/
// list/watch files by path, plus register commands + tabs. Every host-specific detail lives behind it.
//
// ONE implementation ships in the workbench: WorkbenchGeoHost. A geo project is the `.geo.tsx` file a pane
// opened, and the folder holding it is the project root — ordinary files in the project the person opened.
// (In the web app this was DriveGeoHost over `/platform/v1/app/drive`; the workbench has no Drive: the pane's
// editor contract reads and writes the project's plain files.)
//
// The api worker gives the declared operations (`@commandagi/app-geoeconomics/project-operations`) the same files over
// its Drive routes: the same seam, no browser.

export interface FileEntry {
  /** Full path from the project root, e.g. "layers/energy/oil-production.geolayer.tsx". */
  path: string;
  name: string;
  type: NodeType;
}

export type FileChange = { path: string; kind: "write" | "delete" | "create" };
export type FileChangeListener = (change: FileChange) => void;

export interface AppCommand {
  id: string;
  title: string;
  run: () => void | Promise<void>;
}

export interface SidebarTabDefinition {
  id: string;
  label: string;
  content: React.ReactNode;
}

/** The contract the applet couples to (the spec's `GeoeconomicsHostAdapter`). File bodies are opaque
 *  strings (JSON, markdown) — the schema layer owns their meaning; the adapter only moves bytes. */
export interface GeoeconomicsHostAdapter {
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, body: string): Promise<void>;
  /** Replace a file with bytes: a run's `data.bin` is a binary stream, and text is not a lossless form of it. */
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  /** A file's bytes, or null when it is not there. */
  readBytes(path: string): Promise<Uint8Array | null>;
  createFile(path: string, body: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  moveFile(from: string, to: string): Promise<void>;
  listDirectory(path: string): Promise<FileEntry[]>;
  /** Fires for any change under (or at) `path`. Returns an unsubscribe. */
  watchPath(path: string, listener: FileChangeListener): () => void;
  /** Who acts here now (`person:<id>` / `agent:<id>`), or null when this pane does not say. A run records it. */
  principal(): string | null;
  /** This page as a replica (its strand's suffix), or null when this pane does not say. */
  replica(): string | null;
  /** True once the adapter is populated + ready (e.g. demo seed applied). */
  ready(): Promise<void>;
}

/**
 * What the pane says about who acts here and which replica it is: the host's `studies` door (`react/host.jsx`), the
 * one place the shell tells an editor both (`docs/sync.md` § members). Absent where the host does not say.
 */
export interface GeoPage {
  principal(): string;
  replica: string;
}

/** A code file the studio writes beside its project (`world.tsx`): text, not a JSON body, to the pane's writer. */
const CODE_FILE = /\.(tsx|jsx|py|rs)$/i;

/** What the adapter needs from the pane: the editor contract, narrowed to files, and the page's own two facts. */
export type GeoSurface = Pick<EditorSurfaceProps, "source" | "onSave" | "writeSibling" | "listFiles" | "readFileById"> & {
  studies?: GeoPage;
};

/** A host with no project behind it (before a document opens). Every call says so. */
export class NoGeoHost implements GeoeconomicsHostAdapter {
  private fail(): never {
    throw new Error("no geo project is open");
  }
  ready = () => Promise.resolve();
  readFile = async () => null;
  writeFile = async (): Promise<void> => this.fail();
  writeBytes = async (): Promise<void> => this.fail();
  readBytes = async () => null;
  createFile = async (): Promise<void> => this.fail();
  deleteFile = async (): Promise<void> => this.fail();
  moveFile = async (): Promise<void> => this.fail();
  listDirectory = async (): Promise<FileEntry[]> => [];
  watchPath = () => () => {};
  principal = () => null;
  replica = () => null;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// WorkbenchGeoHost — persistence over the project's plain files. Paths are project paths (the manifest's
// folder is `root`); every write lands inside that folder, through the pane's writers: the manifest itself
// through `onSave` (the workbench's changed-on-disk check), every other file through `writeSibling`
// (relative to the manifest, the same check). A read-only project has no writer, and a write says so.
// Deleting and moving files are not offered by a workbench pane; the applet's UI does not call them, and
// a call fails loudly rather than pretending.
//
// THE MANIFEST IS CODE (`<name>.geo.tsx`, docs/formats.md § the ontology's files). It is read by running it (its
// `<geoproject>` is the project envelope the studio holds) and written by writing the change back into its code, as
// the smallest edit of its text (the shared layer's session loop, `documentSession`); a change the code computes is
// refused with the reason. An empty one opens as a new project does.
//
// The project's other documents are code too (a shock, a scenario, a model, a parameter set: `../../code-files.ts`):
// read as the envelope each declares, and written back into its code through `writeSibling`. Records and the studio's
// own state are JSON, moved as they are.
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export class WorkbenchGeoHost implements GeoeconomicsHostAdapter {
  private listeners: { prefix: string; fn: FileChangeListener }[] = [];

  constructor(
    private readonly surface: () => GeoSurface,
    /** The manifest's project path, e.g. `studies/Trade war.geo.tsx`. */
    private readonly manifestPath: string,
    /** The folder containing it (`""` at the project root). */
    private readonly root: string,
    /** Runs a code file (the sandbox's worker by default; a test gives the in-process runner). */
    private readonly run?: (input: CodeRunInput) => Promise<CodeRunOutput>,
  ) {}

  /** The manifest in code: the shared layer's session loop over its file (open, refuse, write, run again). */
  private session: CodeSession<unknown, Declared> | null = null;
  /** The manifest the studio was last given, and why the last write failed. */
  private shown: unknown = null;
  private problem: string | null = null;
  private codeSession(): CodeSession<unknown, Declared> {
    return (this.session ??= documentSession(
      this.manifestPath,
      {
        read: async () => {
          const own = await this.surface().source.read().catch(() => null);
          return own ? new TextDecoder().decode(own) : null;
        },
        write: (text) => this.surface().onSave(text, "text/plain"),
        // An import stays in the project: a path that climbs above its root reads nothing.
        importText: (path) => this.importText(path),
      },
      { shown: () => this.shown, onProblem: (m) => void (this.problem = m), ...(this.run ? { run: this.run } : {}) },
    ));
  }

  /** A file a document imports, by its project path. An import stays in the project: a path above its root reads nothing. */
  private async importText(path: string): Promise<string | null> {
    if (path.startsWith("..")) return null;
    const bytes = await this.surface().readFileById?.(path).catch(() => null);
    return bytes ? new TextDecoder().decode(bytes) : null;
  }

  private runner() {
    return this.run ?? runInWorker;
  }

  ready(): Promise<void> {
    return Promise.resolve();
  }

  async listDirectory(path: string): Promise<FileEntry[]> {
    const p = normalize(path);
    const all = (await this.surface().listFiles?.("project")) ?? [];
    const prefix = p ? `${p}/` : "";
    const out = new Map<string, FileEntry>();
    for (const f of all) {
      const full = f.id;
      if (!full.startsWith(prefix)) continue;
      const rest = full.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash < 0) out.set(full, { path: full, name: rest, type: resolveNodeKind({ name: rest }).id });
      else {
        const name = rest.slice(0, slash);
        out.set(prefix + name, { path: prefix + name, name, type: "folder" });
      }
    }
    return [...out.values()].sort(
      (a, b) =>
        Number(isDirectory(b.type)) - Number(isDirectory(a.type)) || a.name.localeCompare(b.name),
    );
  }

  async readFile(path: string): Promise<string | null> {
    const p = normalize(path), s = this.surface();
    // The manifest is the pane's own document: read it through the pane's source, which holds a new
    // (untitled) project's blank before it is ever a file on disk.
    if (p === this.manifestPath) {
      if (!GEO_PROJECT.test(p)) throw new Error(`${p} is not a geo project: a geo project is code (<name>.geo.tsx, .geo.py or .geo.rs)`);
      this.shown = await this.codeSession().open();
      return this.shown ? JSON.stringify(this.shown) : makeGeoProjectBytes(codeStem(this.manifestPath));
    }
    const bytes = await s.readFileById?.(p).catch(() => null);
    if (!bytes) return null;
    const text = new TextDecoder().decode(bytes);
    return GEO_DOCUMENT.test(p) ? readGeoCode(p, text, this.runner(), (q) => this.importText(q)) : text;
  }

  async writeFile(path: string, body: string): Promise<void> {
    const p = normalize(path);
    const s = this.surface();
    const existed = p === this.manifestPath || (await this.readBytes(p)) !== null;
    if (p === this.manifestPath) {
      const session = this.codeSession(), next: unknown = JSON.parse(body);
      const why = session.refusal(next);
      if (why) throw new Error(`${p} was not written: ${why}`);
      this.problem = null;
      this.shown = next;
      session.write(next);
      await session.settled();
      if (this.problem) throw new Error(`${p} was not written: ${this.problem}`);
    } else {
      const rel = this.relative(p);
      if (!s.writeSibling) throw new Error(`${p} was not written: this project is read-only`);
      if (GEO_DOCUMENT.test(p)) {
        const previous = await this.readBytes(p);
        const text = await writeGeoCode(p, previous ? new TextDecoder().decode(previous) : "", body, this.runner(), (q) => this.importText(q));
        await s.writeSibling(rel, text, "text/plain");
      } else await s.writeSibling(rel, body, CODE_FILE.test(p) ? "text/plain" : "application/json");
    }
    this.emit({ path: p, kind: existed ? "write" : "create" });
  }

  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    const p = normalize(path);
    if (p === this.manifestPath)
      throw new Error(`${p} is the project's manifest: it holds code, not bytes`);
    const s = this.surface();
    if (!s.writeSibling) throw new Error(`${p} was not written: this project is read-only`);
    const existed = (await this.readBytes(p)) !== null;
    await s.writeSibling(this.relative(p), bytes, "application/octet-stream");
    this.emit({ path: p, kind: existed ? "write" : "create" });
  }

  async readBytes(path: string): Promise<Uint8Array | null> {
    const p = normalize(path);
    if (p === this.manifestPath) {
      const text = await this.readFile(p);
      return text === null ? null : new TextEncoder().encode(text);
    }
    const bytes = await this.surface().readFileById?.(p).catch(() => null);
    return bytes ? new Uint8Array(bytes) : null;
  }

  principal(): string | null {
    return this.surface().studies?.principal() ?? null;
  }

  replica(): string | null {
    return this.surface().studies?.replica ?? null;
  }

  async createFile(path: string, body: string): Promise<void> {
    return this.writeFile(path, body);
  }

  async deleteFile(path: string): Promise<void> {
    throw new Error(`${normalize(path)} was not deleted: delete it in the explorer`);
  }

  async moveFile(from: string): Promise<void> {
    throw new Error(`${normalize(from)} was not moved: rename it in the explorer`);
  }

  watchPath(path: string, listener: FileChangeListener): () => void {
    const entry = { prefix: normalize(path), fn: listener };
    this.listeners.push(entry);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== entry);
    };
  }

  /** A project path as a path relative to the manifest's folder; a path outside it is refused. */
  private relative(p: string): string {
    if (!this.root) return p;
    if (!p.startsWith(`${this.root}/`)) throw new Error(`${p} is outside this geo project (${this.root})`);
    return p.slice(this.root.length + 1);
  }

  private emit(change: FileChange) {
    for (const l of this.listeners)
      if (
        change.path === l.prefix ||
        change.path.startsWith(l.prefix.replace(/\/?$/, "/")) ||
        l.prefix === ""
      )
        l.fn(change);
  }
}

function normalize(path: string): string {
  return path.replace(/^\/+/, "").replace(/\/+$/, "");
}
