import { isDirectory, resolveNodeKind, type NodeType } from "@commandagi/node-kinds";
// Persistence seam for Cloud Architect. The project is a FOLDER of Terraform — in the workbench, the folder of
// the `.tf` file a pane opened (the web app addressed the folder node `/app/cloud-architect/<node…>`) — and the
// `.tf` files anywhere beneath it are the source of truth. The folder's own path is therefore an INPUT, not a
// constant.
//
// There is exactly ONE host: the pane's project files. An unreadable project fails loudly and the surface says so.

import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import type { TfFile } from "@commandagi/app-cloud-architect/model";

/**
 * One entry anywhere inside the project folder. `path` is RELATIVE to the project root and may be
 * nested (`modules/vpc/main.tf`) — never a full Drive path, and never able to escape the root.
 */
export interface CloudFileEntry {
  path: string;
  type: NodeType;
}

export interface CloudProjectHost {
  /**
   * The project folder's own full Drive path (`Projects/infra`). MUTABLE: renaming the folder in the
   * header re-points the live host in place, so edits already open keep saving into the same folder
   * under its new name instead of writing to a path that no longer exists.
   */
  root: string;
  /**
   * Every descendant of the project folder, at ANY depth, with paths relative to the root.
   *
   * Deliberately recursive: a real Terraform project is a TREE (`modules/vpc/main.tf`,
   * `environments/prod/main.tf`), not one flat directory. A single-level host could not open the
   * majority of actual infrastructure repos, and silently showed a partial project as if it were the
   * whole thing — which is worse than refusing, because the plan it renders is wrong rather than absent.
   */
  list(): Promise<CloudFileEntry[]>;
  /** Read one file by its root-relative path. `null` when it isn't there. */
  read(path: string): Promise<string | null>;
  /** Create or overwrite one file at a root-relative path, creating intermediate folders as needed. */
  write(path: string, body: string): Promise<void>;
}

/** What the host needs from the workbench pane: the project's files, and the writer beside the opened file. */
export type CloudSurface = Pick<EditorSurfaceProps, "listFiles" | "readFileById" | "writeSibling">;

/**
 * WorkbenchCloudHost — the stack over the project's plain files. `root` is the stack folder's project path
 * (the folder of the `.tf` the pane opened; `""` when that is the project itself — the project IS a folder).
 * Reads go through the pane (`readFileById`); writes through `writeSibling`, relative to the opened file's
 * folder, which is `root` (the workbench's changed-on-disk check guards them). A read-only project has no
 * writer and a save says so. (In the web app this was DriveCloudHost over `/platform/v1/app/drive`.)
 */
export class WorkbenchCloudHost implements CloudProjectHost {
  /** `surface`: the pane's files as they are now (the pane that mounted this studio; one store per pane). */
  constructor(
    public root: string,
    private surface: (() => CloudSurface) | null = null,
  ) {}

  private files(): CloudSurface {
    if (!this.surface) throw new Error("Cloud Architect has no pane to read its files from");
    return this.surface();
  }

  async list(): Promise<CloudFileEntry[]> {
    const all = (await this.files().listFiles?.("project")) ?? [];
    const base = normalize(this.root);
    const prefix = base ? `${base}/` : "";
    const files = all
      .map((f) => f.id)
      .filter((p) => p.startsWith(prefix) && p.length > prefix.length)
      .map((p) => p.slice(prefix.length));
    // Folders are implied by the paths of the files inside them.
    const dirs = new Set<string>();
    for (const rel of files) {
      const parts = rel.split("/");
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
    }
    return [
      ...[...dirs].map((path) => ({ path, type: "folder" as const })),
      ...files.map((path) => ({ path, type: resolveNodeKind({ name: path }).id })),
    ].sort(
      (a, b) =>
        Number(isDirectory(b.type)) - Number(isDirectory(a.type)) || a.path.localeCompare(b.path),
    );
  }

  async read(path: string): Promise<string | null> {
    const rel = relativePath(path);
    if (!rel) return null;
    const full = [normalize(this.root), rel].filter(Boolean).join("/");
    const bytes = await this.files().readFileById?.(full);
    return bytes ? new TextDecoder().decode(bytes) : null;
  }

  async write(path: string, body: string): Promise<void> {
    const rel = relativePath(path);
    if (!rel) throw new Error(`${path} is not a file in this stack`);
    const writeSibling = this.files().writeSibling;
    if (!writeSibling) throw new Error(`${rel} was not saved: this project is read-only`);
    await writeSibling(rel, body, "text/plain; charset=utf-8");
  }
}

/**
 * Every Terraform source beneath the project folder, at any depth, in a stable order.
 *
 * It does NOT seed anything. Opening a folder used to write five sample `.tf` files into it whenever
 * it looked empty — the same "mint a document because you navigated" bug the URL grammar exists to
 * kill (APP_URLS.md §4), and materially worse now that the folder is one the user picked. An empty
 * project stays empty until the user asks for a file; the canvas offers that explicitly.
 */
export async function loadCloudProject(host: CloudProjectHost): Promise<TfFile[]> {
  const terraform = (await host.list()).filter(
    (entry) =>
      !isDirectory(entry.type) && (entry.path.endsWith(".tf") || entry.path.endsWith(".tf.hcl")),
  );
  const loaded = await Promise.all(
    terraform.map(async (entry) => ({
      path: entry.path,
      text: (await host.read(entry.path)) ?? "",
    })),
  );
  return loaded.sort((a, b) => a.path.localeCompare(b.path));
}

/** A project folder's own full Drive path — what `?path=` lists — from the addressed folder node. */
export function projectRootPath(node: { name: string; path?: string }): string {
  return node.path ? `${normalize(node.path)}/${node.name}` : node.name;
}

/**
 * Normalize a user-supplied path to one that is relative to the project root and CANNOT escape it.
 *
 * Nested paths are the point (`modules/vpc/main.tf`), so this cannot just take the leaf — but the
 * project folder is a hard boundary: `..` segments, absolute paths and `.` noise are dropped rather
 * than resolved, so no typed path ever reaches a sibling project or the drive root. Returns "" when
 * nothing addressable is left, which callers treat as "not a file".
 */
export function relativePath(path: string): string {
  return path
    .trim()
    .split(/[\\/]+/)
    .filter((segment) => segment && segment !== "." && segment !== "..")
    .join("/");
}

function normalize(path: string): string {
  return path.replace(/^\/+/, "").replace(/\/+$/, "");
}
