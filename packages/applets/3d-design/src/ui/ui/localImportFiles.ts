import type { CompanionReader } from "../model/meshAsset";

export interface LocalImportFile {
  readonly name: string;
  readonly webkitRelativePath?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface DroppedFileEntry {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
  file(success: (file: File) => void, error?: (error: DOMException) => void): void;
  createReader(): {
    readEntries(
      success: (entries: DroppedFileEntry[]) => void,
      error?: (error: DOMException) => void,
    ): void;
  };
}

interface DroppedItem {
  getAsFile(): File | null;
  webkitGetAsEntry?: () => unknown;
}

interface DroppedFileList {
  readonly length: number;
  item(index: number): File | null;
}

export interface LocalDropData {
  readonly items: ArrayLike<DroppedItem>;
  readonly files: DroppedFileList;
}

function isDroppedFileEntry(value: unknown): value is DroppedFileEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<DroppedFileEntry>;
  return (
    typeof entry.name === "string" &&
    typeof entry.isFile === "boolean" &&
    typeof entry.isDirectory === "boolean"
  );
}

/** Companion formats users commonly need to select alongside glTF, OBJ, and VRML models. */
export const LOCAL_COMPANION_EXTS = [
  "bin",
  "mtl",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "ktx2",
  "basis",
  "tga",
  "bmp",
  "gif",
  "hdr",
  "exr",
  "dds",
] as const;

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const segment of path.replace(/\\/g, "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

export function localFilePath(file: Pick<LocalImportFile, "name" | "webkitRelativePath">): string {
  return normalizePath(file.webkitRelativePath?.trim() || file.name);
}

function fileFromEntry(entry: DroppedFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function entriesFromReader(
  reader: ReturnType<DroppedFileEntry["createReader"]>,
): Promise<DroppedFileEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

function withRelativePath(file: File, path: string): File {
  const normalized = normalizePath(path);
  try {
    Object.defineProperty(file, "webkitRelativePath", {
      configurable: true,
      value: normalized,
    });
    return file;
  } catch {
    const copy = new File([file], file.name, {
      type: file.type,
      lastModified: file.lastModified,
    });
    Object.defineProperty(copy, "webkitRelativePath", { value: normalized });
    return copy;
  }
}

async function walkDroppedEntry(
  entry: DroppedFileEntry,
  parent: string,
  out: File[],
): Promise<void> {
  const path = normalizePath(parent ? `${parent}/${entry.name}` : entry.name);
  if (entry.isFile) {
    out.push(withRelativePath(await fileFromEntry(entry), path));
    return;
  }
  if (!entry.isDirectory) return;
  const reader = entry.createReader();
  // Chromium returns directory entries in batches (commonly 100); read until the terminal empty batch.
  for (;;) {
    const children = await entriesFromReader(reader);
    if (children.length === 0) break;
    for (const child of children) await walkDroppedEntry(child, path, out);
  }
}

/**
 * Expand folders dropped from the OS while retaining their relative paths. `DataTransfer.files` flattens
 * directory drops and makes duplicate texture names impossible to disambiguate; the entry API keeps the
 * model package tree intact. Browsers without the entry API retain ordinary multi-file drop behavior.
 */
export async function localFilesFromDrop(data: LocalDropData): Promise<File[]> {
  const entries = Array.from(data.items)
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter(isDroppedFileEntry);
  if (entries.length === 0) {
    return Array.from({ length: data.files.length }, (_, index) => data.files.item(index)).filter(
      (file): file is File => !!file,
    );
  }
  const files: File[] = [];
  for (const entry of entries) await walkDroppedEntry(entry, "", files);
  return files;
}

function extension(name: string): string {
  const withoutGzip = name.toLowerCase().endsWith(".gz") ? name.slice(0, -3) : name;
  return withoutGzip.toLowerCase().split(".").pop() ?? "";
}

/** Keep resources in the selection, but only route actual editor formats as top-level imports. */
export function localImportPrimaries<T extends LocalImportFile>(
  files: readonly T[],
  importableExtensions: readonly string[],
): T[] {
  const accepted = new Set(importableExtensions.map((ext) => ext.toLowerCase()));
  return files.filter((file) => accepted.has(extension(file.name)));
}

function decodedLocalUri(uri: string): string {
  if (/^(?:data|blob|https?):/i.test(uri) || uri.startsWith("//") || uri.startsWith("/")) {
    throw new Error(
      `Companion "${uri}" is not a relative local file. Embed it in the model or use a relative path.`,
    );
  }
  const path = uri.split(/[?#]/, 1)[0] ?? uri;
  try {
    return decodeURIComponent(path);
  } catch {
    throw new Error(`Companion path "${uri}" contains invalid percent encoding.`);
  }
}

/**
 * Resolve one model's resource URI inside a browser multi-file selection. Directory selections retain
 * `webkitRelativePath`; ordinary multi-select falls back to a unique basename so `textures/albedo.png`
 * can still match a selected `albedo.png`. Duplicate basename matches are rejected rather than guessed.
 */
export function createLocalCompanionReader(
  primary: LocalImportFile,
  files: readonly LocalImportFile[],
): CompanionReader {
  const primaryPath = localFilePath(primary);
  const slash = primaryPath.lastIndexOf("/");
  const directory = slash < 0 ? "" : primaryPath.slice(0, slash);

  return async (uri) => {
    const relative = decodedLocalUri(uri);
    const target = normalizePath(directory ? `${directory}/${relative}` : relative);
    const exact = files.filter((file) => file !== primary && localFilePath(file) === target);
    if (exact.length === 1) return exact[0]!.arrayBuffer();
    if (exact.length > 1) {
      throw new Error(
        `Companion "${uri}" for "${primary.name}" is ambiguous: ${exact.length} selected files have path "${target}".`,
      );
    }

    // A normal <input multiple> does not expose source directories. A unique basename remains safe;
    // directory drops/selections use the exact-path branch above.
    const basename = target.slice(target.lastIndexOf("/") + 1);
    const fallback = files.filter((file) => {
      if (file === primary) return false;
      const path = localFilePath(file);
      return path.slice(path.lastIndexOf("/") + 1) === basename;
    });
    if (fallback.length === 1) return fallback[0]!.arrayBuffer();
    if (fallback.length > 1) {
      throw new Error(
        `Companion "${uri}" for "${primary.name}" is ambiguous. ` +
          `Select the containing folder so relative paths are preserved (${fallback
            .map(localFilePath)
            .join(", ")}).`,
      );
    }
    throw new Error(
      `Missing companion "${uri}" for "${primary.name}". Select or drop the model and all of its .bin, material, and texture files together.`,
    );
  };
}
