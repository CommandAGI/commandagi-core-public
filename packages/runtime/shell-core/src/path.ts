// path.ts — the four path primitives every other module in this package leans on.
//
// WHY this file exists: the shell was extracted from a browser editor where these lived in `driveFs.ts`
// alongside DOM/REST code. Depending on that module would have dragged the whole Drive client into a
// Cloudflare Worker; depending on node's `path` would have made the package un-runnable in a Worker at
// all. So the four pure functions are restated here, byte-identical in behavior to the originals.
//
// The path model is deliberately NOT posix: paths are normalized with NO leading and NO trailing slash,
// and `""` IS the root. That convention is what the VFS kernel and the Drive both speak, and every
// `abs` argument in `ShellFs` obeys it. To DISPLAY a path we prefix "/" — that is the only place a
// leading slash ever appears.

/** Normalize a path: strip leading/trailing slashes, collapse `\` → `/`, map "." and "/" to root (""). */
export function normPath(p: string | undefined | null): string {
  if (!p) return "";
  let s = String(p).trim().replace(/\\/g, "/");
  s = s.replace(/^\/+/, "").replace(/\/+$/, "");
  if (s === "." || s === "/") return "";
  return s;
}

/** Join a folder path and a child segment into a normalized path. */
export function joinPath(folder: string, child: string): string {
  const f = normPath(folder);
  const c = child.replace(/^\/+/, "").replace(/\/+$/, "");
  return f ? `${f}/${c}` : c;
}

/** The parent folder of a path ("" for top-level / root). */
export function parentOf(path: string): string {
  const p = normPath(path);
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

/** The final segment (file or folder name) of a path. */
export function baseName(path: string): string {
  const p = normPath(path);
  const i = p.lastIndexOf("/");
  return i < 0 ? p : p.slice(i + 1);
}

/** Format an absolute path for display to a human (root "" → "/"). */
export function displayPath(abs: string): string {
  return abs === "" ? "/" : "/" + abs;
}
