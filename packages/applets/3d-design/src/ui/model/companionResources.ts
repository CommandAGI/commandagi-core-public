import * as THREE from "three";

export type CompanionReader = (uri: string) => Promise<ArrayBuffer | null>;

const EMBEDDED_URI = /^(?:data|blob):/i;
const ABSOLUTE_URI = /^[a-z][a-z0-9+.-]*:/i;

function splitSuffix(uri: string): { path: string; suffix: string } {
  const at = uri.search(/[?#]/);
  return at < 0 ? { path: uri, suffix: "" } : { path: uri.slice(0, at), suffix: uri.slice(at) };
}

function normalizedPath(path: string): string {
  const leadingSlash = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts.at(-1) !== "..") parts.pop();
      else if (!leadingSlash) parts.push(part);
    } else {
      parts.push(part);
    }
  }
  return `${leadingSlash ? "/" : ""}${parts.join("/")}`;
}

/** Resolve a resource reference against the model-relative URI of the file containing it. */
export function resolveCompanionUri(uri: string, fromUri = ""): string {
  const ref = uri.trim();
  if (!ref || EMBEDDED_URI.test(ref) || ABSOLUTE_URI.test(ref) || ref.startsWith("//")) {
    return ref;
  }
  const { path, suffix } = splitSuffix(ref);
  if (path.startsWith("/")) return `${normalizedPath(path)}${suffix}`;
  const fromPath = splitSuffix(fromUri).path;
  const slash = fromPath.lastIndexOf("/");
  const directory = slash < 0 ? "" : fromPath.slice(0, slash + 1);
  return `${normalizedPath(`${directory}${path}`)}${suffix}`;
}

export function companionContentType(uri: string): string {
  const ext = splitSuffix(uri).path.split(".").pop()?.toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "bmp") return "image/bmp";
  if (ext === "svg") return "image/svg+xml";
  if (ext === "ktx2") return "image/ktx2";
  if (ext === "basis") return "image/x-basis";
  if (ext === "mtl" || ext === "wrl" || ext === "vrml") return "text/plain";
  return "application/octet-stream";
}

function decoded(uri: string): string {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

/**
 * Owns model companion bytes and their temporary blob URLs for exactly one loader operation.
 * Every non-embedded model resource must be explicitly preloaded through the caller's CompanionReader;
 * the URL modifier never falls through to an accidental network request.
 */
export class CompanionResourceSession {
  private readonly objectUrls = new Map<string, string>();
  private readonly aliases = new Map<string, string>();
  private readonly bytes = new Map<string, ArrayBuffer>();

  constructor(
    private readonly format: string,
    private readonly readCompanion?: CompanionReader,
  ) {}

  get loadedCount(): number {
    return this.objectUrls.size;
  }

  async read(uri: string, fromUri = ""): Promise<{ uri: string; bytes: ArrayBuffer }> {
    if (EMBEDDED_URI.test(uri)) {
      throw new Error(`Embedded URI "${uri.slice(0, 32)}" does not have companion bytes.`);
    }
    const resolved = resolveCompanionUri(uri, fromUri);
    const cached = this.bytes.get(resolved);
    if (cached) return { uri: resolved, bytes: cached };
    if (!this.readCompanion) {
      throw new Error(
        `${this.format} references companion file "${resolved}". ` +
          "Open it with every companion in the same folder, or export a self-contained GLB or asset.",
      );
    }
    const value = await this.readCompanion(resolved);
    if (!value) {
      throw new Error(
        `Missing ${this.format} companion "${resolved}". ` +
          "Keep referenced geometry, material, and texture files beside the model.",
      );
    }
    this.bytes.set(resolved, value);
    return { uri: resolved, bytes: value };
  }

  async preload(uri: string, fromUri = ""): Promise<string> {
    if (EMBEDDED_URI.test(uri)) return uri;
    const loaded = await this.read(uri, fromUri);
    let objectUrl = this.objectUrls.get(loaded.uri);
    if (!objectUrl) {
      objectUrl = URL.createObjectURL(
        new Blob([loaded.bytes], { type: companionContentType(loaded.uri) }),
      );
      this.objectUrls.set(loaded.uri, objectUrl);
    }
    const resolved = resolveCompanionUri(uri, fromUri);
    for (const alias of new Set([
      uri,
      decoded(uri),
      resolved,
      decoded(resolved),
      `./${resolved}`,
      `./${decoded(resolved)}`,
    ])) {
      this.aliases.set(alias, objectUrl);
    }
    return resolved;
  }

  /**
   * Teach the loading manager another spelling for an already-preloaded resource. FBX and Collada
   * exporters commonly retain workstation-absolute paths in the file while shipping only the texture
   * basename beside the model; loaders may request either spelling. The bytes still come exclusively
   * from the explicit companion reader.
   */
  alias(alias: string, loadedUri: string): void {
    const objectUrl = this.objectUrls.get(loadedUri);
    if (!objectUrl) {
      throw new Error(
        `${this.format} companion "${loadedUri}" must be preloaded before aliasing "${alias}".`,
      );
    }
    for (const value of new Set([
      alias,
      decoded(alias),
      normalizedPath(splitSuffix(alias).path) + splitSuffix(alias).suffix,
    ])) {
      this.aliases.set(value, objectUrl);
    }
  }

  install(manager: THREE.LoadingManager): void {
    manager.setURLModifier((url) => {
      if (EMBEDDED_URI.test(url) || url.startsWith("/draco/") || url.startsWith("/basis/")) {
        return url;
      }
      const mapped =
        this.aliases.get(url) ??
        this.aliases.get(decoded(url)) ??
        this.aliases.get(normalizedPath(splitSuffix(url).path) + splitSuffix(url).suffix);
      if (mapped) return mapped;
      throw new Error(
        `${this.format} attempted to load undeclared external resource "${url}". ` +
          "All model resources must resolve through the companion-file reader.",
      );
    });
  }

  dispose(): void {
    for (const url of this.objectUrls.values()) URL.revokeObjectURL(url);
    this.objectUrls.clear();
    this.aliases.clear();
    this.bytes.clear();
  }
}

/** Quoted URL values in VRML `url "x"` and `url ["x" "fallback"]` fields. */
export function vrmlUrls(block: string): string[] {
  const field = /\burl\s+(?:\[([\s\S]*?)\]|"((?:\\.|[^"\\])*)")/i.exec(block);
  if (!field) return [];
  if (field[2] != null) return [field[2].replace(/\\"/g, '"')];
  return [...(field[1] ?? "").matchAll(/"((?:\\.|[^"\\])*)"/g)].map((match) =>
    match[1]!.replace(/\\"/g, '"'),
  );
}

/** Locate balanced `NodeName { ... }` ranges while ignoring strings and `#` comments. */
export function vrmlNodeRanges(
  source: string,
  nodeName: "Inline" | "ImageTexture",
): Array<{ start: number; end: number; block: string }> {
  const ranges: Array<{ start: number; end: number; block: string }> = [];
  // Keep source offsets stable while hiding tokens/braces inside quoted strings and `#` comments.
  const chars = source.split("");
  let quote = false;
  let escaped = false;
  let comment = false;
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!;
    if (comment) {
      if (char === "\n") comment = false;
      else chars[i] = " ";
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quote = false;
      chars[i] = " ";
      continue;
    }
    if (char === "#") {
      comment = true;
      chars[i] = " ";
    } else if (char === '"') {
      quote = true;
      chars[i] = " ";
    }
  }
  const structure = chars.join("");
  const token = new RegExp(`\\b${nodeName}\\b`, "g");
  for (let match = token.exec(structure); match; match = token.exec(structure)) {
    let brace = match.index + match[0].length;
    while (brace < structure.length && /\s/.test(structure[brace]!)) brace++;
    if (structure[brace] !== "{") continue;
    let depth = 0;
    for (let i = brace; i < structure.length; i++) {
      const char = structure[i]!;
      if (char === "{") depth++;
      else if (char === "}" && --depth === 0) {
        const start = match.index;
        const end = i + 1;
        ranges.push({ start, end, block: source.slice(start, end) });
        token.lastIndex = end;
        break;
      }
    }
  }
  return ranges;
}

/** OBJ material-library declarations (quoted names and the common single unquoted path form). */
export function objMaterialLibraries(source: string): string[] {
  const libraries: string[] = [];
  for (const match of source.matchAll(/^\s*mtllib\s+(.+?)\s*$/gim)) {
    const value = match[1]!.trim();
    const quoted = [...value.matchAll(/"((?:\\.|[^"\\])*)"/g)].map((item) => item[1]!);
    if (quoted.length > 0) libraries.push(...quoted);
    else libraries.push(value);
  }
  return [...new Set(libraries)];
}

const MTL_TEXTURE_KEYS = new Set([
  "map_ka",
  "map_kd",
  "map_ks",
  "map_ke",
  "map_ns",
  "map_d",
  "decal",
  "disp",
  "bump",
  "map_bump",
  "norm",
  "refl",
]);

/**
 * Return MTL texture references. MTLLoader treats the final non-option remainder as the URI; matching
 * that behavior keeps paths containing spaces intact.
 */
export function mtlTextureUris(source: string): string[] {
  const out: string[] = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const space = line.search(/\s/);
    const key = (space < 0 ? line : line.slice(0, space)).toLowerCase();
    if (!MTL_TEXTURE_KEYS.has(key)) continue;
    const rest = space < 0 ? "" : line.slice(space).trim();
    // Same options consumed by Three's MTLLoader. Everything left is the path, including spaces.
    const tokens = rest.match(/"[^"]*"|\S+/g) ?? [];
    let at = 0;
    while (at < tokens.length && tokens[at]!.startsWith("-")) {
      const option = tokens[at]!.toLowerCase();
      const width = option === "-mm" ? 3 : option === "-s" || option === "-o" ? 4 : 2;
      at += width;
    }
    const uri = tokens
      .slice(at)
      .join(" ")
      .replace(/^"(.*)"$/, "$1")
      .trim();
    if (uri) out.push(uri);
  }
  return [...new Set(out)];
}

/** Rewrite MTL texture paths to already-normalized model-root companion URIs. */
export function rewriteMtlTextureUris(
  source: string,
  replacements: ReadonlyMap<string, string>,
): string {
  return source
    .split(/\r?\n/)
    .map((rawLine) => {
      const line = rawLine.trim();
      const space = line.search(/\s/);
      const key = (space < 0 ? line : line.slice(0, space)).toLowerCase();
      if (!MTL_TEXTURE_KEYS.has(key)) return rawLine;
      const refs = mtlTextureUris(rawLine);
      const original = refs[0];
      const replacement = original ? replacements.get(original) : undefined;
      if (!original || !replacement) return rawLine;
      return rawLine.replace(original, replacement);
    })
    .join("\n");
}
