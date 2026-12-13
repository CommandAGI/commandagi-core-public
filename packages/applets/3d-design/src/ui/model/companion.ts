import type { RefFileMeta } from "@commandagi/document/references";

function normalizePath(path: string): string {
  const out: string[] = [];
  for (const segment of path.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") out.pop();
    else out.push(segment);
  }
  return out.join("/");
}

function fullPath(file: Pick<RefFileMeta, "path" | "name">): string {
  return normalizePath(file.path ? `${file.path}/${file.name}` : file.name);
}

/**
 * Resolve a glTF companion URI against the source model's Drive path. Query/fragment suffixes do not
 * participate in file lookup; absolute/network/data URLs are deliberately not fetched across origins.
 */
export function findDriveCompanion(
  source: { fileId?: string; fileName?: string },
  uri: string,
  files: RefFileMeta[],
): RefFileMeta | null {
  if (/^(?:data|blob|https?):/i.test(uri) || uri.startsWith("//")) return null;
  const sourceMeta =
    (source.fileId ? files.find((file) => file.id === source.fileId) : undefined) ??
    (source.fileName
      ? files.find((file) => fullPath(file) === normalizePath(source.fileName!))
      : undefined);
  const sourcePath = sourceMeta ? fullPath(sourceMeta) : normalizePath(source.fileName ?? "");
  const slash = sourcePath.lastIndexOf("/");
  const directory = slash < 0 ? "" : sourcePath.slice(0, slash);
  let relative = uri.split(/[?#]/, 1)[0] ?? uri;
  try {
    relative = decodeURIComponent(relative);
  } catch {
    // Keep the literal URI when malformed percent encoding prevents decoding.
  }
  const target = normalizePath(directory ? `${directory}/${relative}` : relative);
  return files.find((file) => fullPath(file) === target) ?? null;
}
