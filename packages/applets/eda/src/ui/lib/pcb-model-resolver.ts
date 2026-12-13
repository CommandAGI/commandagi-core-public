import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { findDriveCompanion } from "@commandagi/app-3d-design/ui/model/companion";
import type { ProjectBundle, RefFileMeta, RefScope } from "@commandagi/document/references";
export interface PcbModelHost {
  fileId?: string;
  readSibling?: (name: string) => Promise<ArrayBuffer | null>;
  readFileById?: (id: string) => Promise<ArrayBuffer | null>;
  resolveProject?: () => Promise<ProjectBundle>;
  listFiles?: (scope: RefScope) => Promise<RefFileMeta[]>;
}
function normalized(value: string): string {
  return value
    .replaceAll("\\", "/")
    .replace(/^\$\{[^}]+\}\//, "")
    .replace(/^\/+|\/+$/g, "");
}
function fullPath(file: RefFileMeta): string {
  return normalized(`${file.path}/${file.name}`);
}
function unique(files: RefFileMeta[], description: string): RefFileMeta | null {
  const candidates = [...new Map(files.map((file) => [file.id, file])).values()];
  if (candidates.length > 1)
    throw new Error(`Ambiguous linked model ${description}; select an exact file ID.`);
  return candidates[0] ?? null;
}
function matchingFile(files: RefFileMeta[], source: string): RefFileMeta | null {
  const path = normalized(source);
  // Keep case-sensitive identity first. A case-insensitive fallback is useful for exported KiCad
  // paths, but only after the exact spelling failed and only when it identifies a single file.
  for (const insensitive of [false, true]) {
    const match = (value: string) => (insensitive ? value.toLowerCase() : value);
    const target = match(path);
    const exact = files.filter((file) => match(fullPath(file)) === target);
    if (exact.length) return unique(exact, source);
    const suffix = files.filter((file) => match(fullPath(file)).endsWith(`/${target}`));
    if (suffix.length) return unique(suffix, source);
  }
  const basename = path.split("/").pop()!;
  return unique(
    files.filter((file) => file.name.toLowerCase() === basename.toLowerCase()),
    source,
  );
}

/** One resolver per mounted document and host identity. Bytes are always read through the host's
 * authorized file reader; only metadata is cached, and a failed listing remains retryable. */
export function createPcbModelResolver(host: PcbModelHost) {
  let listing: Promise<RefFileMeta[]> | null = null;
  let primary: RefFileMeta | null = null;
  const sources = new Map<string, RefFileMeta | "sibling">();
  const key = (reference: ExternalPartRef) =>
    reference.fileId ? `id:${reference.fileId}` : `name:${reference.fileName}`;
  const files = (): Promise<RefFileMeta[]> => {
    listing ??= Promise.all([
      host.resolveProject?.().then((bundle) => {
        primary = bundle.primary.meta;
        return bundle.files.map((file) => file.meta);
      }) ?? [],
      host.listFiles?.("accessible") ?? [],
    ])
      .then((groups) => [...new Map(groups.flat().map((file) => [file.id, file])).values()])
      .catch((error) => {
        listing = null;
        throw error;
      });
    return listing;
  };
  const resolvePart = async (reference: ExternalPartRef): Promise<ArrayBuffer | null> => {
    if (reference.fileId) return host.readFileById?.(reference.fileId) ?? null;
    if (!reference.fileName) return null;
    const path = normalized(reference.fileName);
    // readSibling is a basename-only, board-folder API. Do not strip a declared model directory
    // and let an unrelated board-folder file preempt the actual qualified model.
    if (!path.includes("/") && host.readSibling) {
      const data = await host.readSibling(path);
      if (data) {
        sources.set(key(reference), "sibling");
        return data;
      }
    }
    if (!host.readFileById) return null;
    const selected = matchingFile(await files(), reference.fileName);
    if (!selected) return null;
    const data = await host.readFileById(selected.id);
    if (data) sources.set(key(reference), selected);
    return data;
  };
  const resolveCompanion = async (
    reference: ExternalPartRef,
    uri: string,
  ): Promise<ArrayBuffer | null> => {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(uri)) return null;
    const resolved = sources.get(key(reference));
    if (resolved === "sibling") {
      // The source was actually read from the board folder. This fast path is valid only there;
      // a model resolved elsewhere must resolve its companions beside that model.
      if (!/[\\/]/.test(uri)) return host.readSibling?.(uri) ?? null;
    }
    if (!host.readFileById) return null;
    const available = await files();
    let source: RefFileMeta | null | undefined;
    if (resolved === "sibling") {
      // Its bytes already came from THIS board's folder. A global same-name search now could
      // adopt a different model's companions; require the actual board's owner/path instead.
      const board = host.fileId ? available.find((file) => file.id === host.fileId) : primary;
      if (!board || !reference.fileName) return null;
      source = unique(
        available.filter(
          (file) =>
            file.ownerId === board.ownerId &&
            file.ownerType === board.ownerType &&
            normalized(file.path) === normalized(board.path) &&
            file.name === normalized(reference.fileName!),
        ),
        reference.fileName,
      );
    } else {
      source =
        resolved ??
        (reference.fileId
          ? available.find((file) => file.id === reference.fileId)
          : reference.fileName
            ? matchingFile(available, reference.fileName)
            : null);
    }
    if (!source) return null;
    const namespace = available.filter(
      (file) => file.ownerId === source.ownerId && file.ownerType === source.ownerType,
    );
    const companion = findDriveCompanion(
      { fileId: source.id, fileName: fullPath(source) },
      uri,
      namespace,
    );
    if (!companion) return null;
    const selected = unique(
      namespace.filter((file) => fullPath(file) === fullPath(companion)),
      uri,
    );
    return selected ? host.readFileById(selected.id) : null;
  };
  return { resolvePart, resolveCompanion };
}
