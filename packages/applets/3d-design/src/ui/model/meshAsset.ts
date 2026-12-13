import * as THREE from "three";
import { unzipSync } from "fflate";
import {
  CompanionResourceSession,
  mtlTextureUris,
  objMaterialLibraries,
  resolveCompanionUri,
  rewriteMtlTextureUris,
  vrmlNodeRanges,
  vrmlUrls,
  type CompanionReader,
} from "./companionResources";

export type { CompanionReader } from "./companionResources";

export type TriangleAssetFormat =
  | "wrl"
  | "glb"
  | "gltf"
  | "obj"
  | "stl"
  | "ply"
  | "3mf"
  | "fbx"
  | "dae";

export interface ParsedTriangleAsset {
  scene: THREE.Object3D;
  warnings: string[];
  /** Millimetres represented by one decoded scene unit when the file carries an authoritative unit. */
  sourceUnitScaleMm?: number;
  /** PLY may contain only points. Other formats routed here are treated as surfaces. */
  hasFaces?: boolean;
}

/**
 * A 3D document uses millimetres. glTF/VRML are metres and ColladaLoader normalizes DAE to metres. OBJ, STL,
 * and PLY are unitless and default to millimetres. FBX defaults to centimetres, while FBX and 3MF
 * files with authored units supply `detectedScaleMm`.
 */
export function triangleAssetUnitScaleMm(
  format: TriangleAssetFormat,
  override?: number,
  detectedScaleMm?: number,
): number {
  if (override != null && Number.isFinite(override) && override > 0) return override;
  if (detectedScaleMm != null && Number.isFinite(detectedScaleMm) && detectedScaleMm > 0) {
    return detectedScaleMm;
  }
  if (format === "glb" || format === "gltf" || format === "wrl" || format === "dae") {
    return 1000;
  }
  return format === "fbx" ? 10 : 1;
}

function externalGltfUris(bytes: ArrayBuffer, text: string, format: "glb" | "gltf"): string[] {
  let jsonText = text;
  if (format === "glb") {
    const view = new DataView(bytes);
    if (view.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) return [];
    let offset = 12;
    jsonText = "";
    while (offset + 8 <= view.byteLength) {
      const length = view.getUint32(offset, true);
      const type = view.getUint32(offset + 4, true);
      offset += 8;
      if (offset + length > view.byteLength) break;
      if (type === 0x4e4f534a) {
        jsonText = new TextDecoder().decode(new Uint8Array(bytes, offset, length));
        break;
      }
      offset += length;
    }
  }
  try {
    const json = JSON.parse(jsonText) as {
      buffers?: Array<{ uri?: string }>;
      images?: Array<{ uri?: string }>;
    };
    return [
      ...new Set(
        [
          ...(json.buffers ?? []).map((entry) => entry.uri),
          ...(json.images ?? []).map((entry) => entry.uri),
        ].filter((uri): uri is string => typeof uri === "string" && !/^(?:data|blob):/i.test(uri)),
      ),
    ];
  } catch {
    return [];
  }
}

function xmlText(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);/g, (_, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)),
    )
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

/** External image references declared by a Collada document. */
export function colladaImageUris(source: string): string[] {
  const values: string[] = [];
  // Effects also contain <surface><init_from>imageId</init_from>; only image-library values are files.
  for (const library of source.matchAll(
    /<(?:[a-z_][\w.-]*:)?library_images\b[^>]*>([\s\S]*?)<\/(?:[a-z_][\w.-]*:)?library_images\s*>/gi,
  )) {
    for (const image of library[1]!.matchAll(
      /<(?:[a-z_][\w.-]*:)?image\b[^>]*>([\s\S]*?)<\/(?:[a-z_][\w.-]*:)?image\s*>/gi,
    )) {
      const match =
        /<(?:[a-z_][\w.-]*:)?init_from(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-z_][\w.-]*:)?init_from\s*>/i.exec(
          image[1]!,
        );
      if (!match) continue;
      const value = xmlText(match[1]!.replace(/<[^>]*>/g, "").trim());
      if (value && !/^(?:data|blob):/i.test(value)) values.push(value);
    }
  }
  return [...new Set(values)];
}

interface FbxVideoResource {
  fileName?: string;
  relativeFileName?: string;
  embedded: boolean;
}

function asciiFbxVideoResources(source: string): FbxVideoResource[] {
  const resources: FbxVideoResource[] = [];
  const token = /\bVideo\s*:[^{]*\{/g;
  for (let match = token.exec(source); match; match = token.exec(source)) {
    const brace = source.indexOf("{", match.index);
    let depth = 0;
    let quote = false;
    let escaped = false;
    let end = -1;
    for (let i = brace; i < source.length; i++) {
      const char = source[i]!;
      if (quote) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quote = false;
        continue;
      }
      if (char === '"') quote = true;
      else if (char === "{") depth++;
      else if (char === "}" && --depth === 0) {
        end = i + 1;
        break;
      }
    }
    if (end < 0) break;
    const block = source.slice(brace + 1, end - 1);
    const value = (name: string) => {
      const found = new RegExp(`(?:^|\\n)\\s*${name}\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, "i").exec(
        block,
      );
      return found?.[1]?.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    };
    const content = /(?:^|\n)\s*Content\s*:\s*,?\s*(?:"[^"]+"|[^,\s}][^\r\n}]*)/i.test(block);
    resources.push({
      fileName: value("FileName"),
      relativeFileName: value("RelativeFilename"),
      embedded: content,
    });
    token.lastIndex = end;
  }
  return resources;
}

function uint64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("FBX record offset exceeds the browser's safe integer range.");
  }
  return Number(value);
}

/**
 * Read only the Video/Filename metadata from a binary FBX node stream. Geometry and property payloads
 * are skipped, including compressed arrays, so discovery is bounded by the file size and cannot fetch
 * resources not explicitly named by the FBX.
 */
function binaryFbxVideoResources(bytes: ArrayBuffer): FbxVideoResource[] {
  const view = new DataView(bytes);
  if (view.byteLength < 27) return [];
  const version = view.getUint32(23, true);
  const wide = version >= 7500;
  const nullRecordLength = wide ? 25 : 13;
  const resources: FbxVideoResource[] = [];
  type ActiveVideo = FbxVideoResource;

  const parseNode = (offset: number, parentVideo?: ActiveVideo, depth = 0): number => {
    if (depth > 256 || offset + nullRecordLength > view.byteLength) return view.byteLength;
    let cursor = offset;
    const endOffset = wide ? uint64(view, cursor) : view.getUint32(cursor, true);
    cursor += wide ? 8 : 4;
    if (endOffset === 0) return offset + nullRecordLength;
    const propertyCount = wide ? uint64(view, cursor) : view.getUint32(cursor, true);
    cursor += wide ? 8 : 4;
    const propertyListLength = wide ? uint64(view, cursor) : view.getUint32(cursor, true);
    cursor += wide ? 8 : 4;
    const nameLength = view.getUint8(cursor++);
    if (
      endOffset <= offset ||
      endOffset > view.byteLength ||
      cursor + nameLength > view.byteLength ||
      propertyCount > view.byteLength
    ) {
      return view.byteLength;
    }
    const name = new TextDecoder().decode(new Uint8Array(bytes, cursor, nameLength));
    cursor += nameLength;
    const propertiesEnd = cursor + propertyListLength;
    if (propertiesEnd > endOffset || propertiesEnd > view.byteLength) return view.byteLength;
    let firstString: string | undefined;
    let contentLength = 0;
    for (let index = 0; index < propertyCount && cursor < propertiesEnd; index++) {
      const type = String.fromCharCode(view.getUint8(cursor++));
      if (type === "S" || type === "R") {
        if (cursor + 4 > propertiesEnd) return view.byteLength;
        const length = view.getUint32(cursor, true);
        cursor += 4;
        if (cursor + length > propertiesEnd) return view.byteLength;
        if (type === "S" && firstString == null) {
          firstString = new TextDecoder().decode(new Uint8Array(bytes, cursor, length));
        }
        if (type === "R") contentLength += length;
        cursor += length;
      } else if ("Y".includes(type)) cursor += 2;
      else if ("C".includes(type)) cursor += 1;
      else if ("IF".includes(type)) cursor += 4;
      else if ("DL".includes(type)) cursor += 8;
      else if ("bcdfil".includes(type)) {
        if (cursor + 12 > propertiesEnd) return view.byteLength;
        const storedLength = view.getUint32(cursor + 8, true);
        cursor += 12 + storedLength;
      } else {
        return view.byteLength;
      }
      if (cursor > propertiesEnd) return view.byteLength;
    }

    const active = name === "Video" ? { embedded: false } : parentVideo;
    if (parentVideo && name === "RelativeFilename") parentVideo.relativeFileName = firstString;
    if (parentVideo && name === "Filename") parentVideo.fileName = firstString;
    if (parentVideo && name === "Content") {
      parentVideo.embedded ||= contentLength > 0 || !!firstString;
    }

    cursor = propertiesEnd;
    const childrenEnd = Math.max(cursor, endOffset - nullRecordLength);
    while (cursor < childrenEnd) {
      const next = parseNode(cursor, active, depth + 1);
      if (next <= cursor) break;
      cursor = next;
    }
    if (name === "Video" && active && (active.fileName || active.relativeFileName)) {
      resources.push(active);
    }
    return endOffset;
  };

  let cursor = 27;
  while (cursor + nullRecordLength <= view.byteLength) {
    const next = parseNode(cursor);
    if (next <= cursor || next >= view.byteLength) break;
    cursor = next;
  }
  return resources;
}

/** External (non-embedded) image references declared by an ASCII or binary FBX. */
export function fbxImageUris(bytes: ArrayBuffer, text = ""): string[] {
  const binaryHeader = "Kaydara FBX Binary  ";
  const header = new TextDecoder().decode(
    new Uint8Array(bytes, 0, Math.min(bytes.byteLength, binaryHeader.length)),
  );
  const resources =
    header === binaryHeader ? binaryFbxVideoResources(bytes) : asciiFbxVideoResources(text);
  return [
    ...new Set(
      resources
        .filter((resource) => !resource.embedded)
        .map((resource) => resource.relativeFileName || resource.fileName)
        .filter((uri): uri is string => !!uri && !/^(?:data|blob):/i.test(uri)),
    ),
  ];
}

const THREE_MF_UNIT_MM: Readonly<Record<string, number>> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

/** 3MF coordinates use the root model's declared unit (millimetres when omitted). */
export function threeMfUnitScaleMm(bytes: ArrayBuffer): number {
  let archive: Record<string, Uint8Array>;
  try {
    archive = unzipSync(new Uint8Array(bytes));
  } catch {
    throw new Error("Could not open 3MF archive. The file is not a valid ZIP-based 3MF package.");
  }
  const entries = Object.entries(archive);
  const model =
    entries.find(([name]) => /^3d\/3dmodel\.model$/i.test(name))?.[1] ??
    entries.find(([name]) => /\.model$/i.test(name))?.[1];
  if (!model) throw new Error("3MF package contains no .model document.");
  const source = new TextDecoder().decode(model);
  const unit =
    /<model\b[^>]*\bunit\s*=\s*["']([^"']+)["']/i.exec(source)?.[1]?.toLowerCase() ?? "millimeter";
  const scale = THREE_MF_UNIT_MM[unit];
  if (!scale) throw new Error(`3MF model declares unsupported unit "${unit}".`);
  return scale;
}

type DisposableTextureLoaders = {
  ktx2: import("three/examples/jsm/loaders/KTX2Loader.js").KTX2Loader;
  basis: BasisFileTextureLoader;
  dispose(): void;
};

const BASIS_FILE_WORKER = `
let basisModule;
self.onmessage = async (event) => {
  try {
    if (!basisModule) {
      importScripts("/basis/basis_transcoder.js");
      basisModule = await BASIS({ locateFile: (file) => "/basis/" + file });
      basisModule.initializeBasis();
    }
    const file = new basisModule.BasisFile(new Uint8Array(event.data));
    const width = file.getImageWidth(0, 0);
    const height = file.getImageHeight(0, 0);
    const levels = file.getNumLevels(0);
    const hasAlpha = file.getHasAlpha();
    if (!width || !height || !levels) throw new Error("invalid Basis texture");
    if (!file.startTranscoding()) throw new Error("Basis transcoder could not start");
    const mipmaps = [];
    const transfers = [];
    // Basis transcoder format 13 is universal RGBA32. This is larger than GPU-native block formats but
    // renders on every WebGL device, including those with no compressed-texture extensions.
    for (let level = 0; level < levels; level++) {
      const mipWidth = file.getImageWidth(0, level);
      const mipHeight = file.getImageHeight(0, level);
      const data = new Uint8Array(file.getImageTranscodedSizeInBytes(0, level, 13));
      if (!file.transcodeImage(data, 0, level, 13, 0, hasAlpha)) {
        throw new Error("Basis mip " + level + " failed to transcode");
      }
      mipmaps.push({ data, width: mipWidth, height: mipHeight });
      transfers.push(data.buffer);
    }
    file.close();
    file.delete();
    self.postMessage({ width, height, mipmaps }, transfers);
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};`;

/** Browser loader for the raw `.basis` container (Basis Universal writes KTX2 by default). */
class BasisFileTextureLoader extends THREE.Loader {
  async parseAsync(buffer: ArrayBuffer): Promise<THREE.DataTexture> {
    if (typeof Worker === "undefined") {
      throw new Error("Basis textures require a browser Worker.");
    }
    const source = URL.createObjectURL(
      new Blob([BASIS_FILE_WORKER], { type: "text/javascript" }),
    );
    const worker = new Worker(source);
    try {
      const decoded = await new Promise<{
        width: number;
        height: number;
        mipmaps: Array<{ data: Uint8Array; width: number; height: number }>;
      }>((resolve, reject) => {
        worker.onmessage = (
          event: MessageEvent<{
            error?: string;
            width: number;
            height: number;
            mipmaps: Array<{ data: Uint8Array; width: number; height: number }>;
          }>,
        ) => {
          if (event.data.error) reject(new Error(event.data.error));
          else resolve(event.data);
        };
        worker.onerror = (event) =>
          reject(new Error(event.message || "Basis worker failed."));
        worker.postMessage(buffer, [buffer]);
      });
      const base = decoded.mipmaps[0]!;
      const texture = new THREE.DataTexture(
        base.data,
        decoded.width,
        decoded.height,
        THREE.RGBAFormat,
        THREE.UnsignedByteType,
      );
      texture.mipmaps = decoded.mipmaps;
      texture.minFilter =
        decoded.mipmaps.length === 1 ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;
      return texture;
    } finally {
      worker.terminate();
      URL.revokeObjectURL(source);
    }
  }

  override load(
    url: string,
    onLoad?: (texture: THREE.DataTexture) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (error: unknown) => void,
  ): THREE.DataTexture {
    const pending = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const file = new THREE.FileLoader(this.manager);
    file.setResponseType("arraybuffer");
    file.load(
      url,
      (buffer) => {
        const task = `basis-transcode:${url}`;
        this.manager.itemStart(task);
        void this.parseAsync(buffer as ArrayBuffer)
          .then((texture) => {
            pending.copy(texture);
            pending.needsUpdate = true;
            onLoad?.(pending);
            this.manager.itemEnd(task);
          })
          .catch((error) => {
            onError?.(error);
            this.manager.itemError(task);
            this.manager.itemEnd(task);
          });
      },
      onProgress,
      onError,
    );
    return pending;
  }
}

/**
 * KTX2Loader only uses this small renderer surface to choose a transcode target. Query the browser's
 * actual WebGL extensions without allocating a second long-lived Three renderer/context. When no DOM
 * exists (tests/SSR), the universal RGBA32 fallback remains valid.
 *
 * Asked once per page: the extensions do not change while it lives. A context made for each file decoded was made
 * and lost once per GLB (twelve while bunker's care unit loads), each one counted against the browser's cap of live
 * contexts, past which the browser takes the oldest: the view's.
 */
let textureSupport: ReturnType<typeof probeTextureSupport> | null = null;
function textureSupportProbe(): ReturnType<typeof probeTextureSupport> {
  return (textureSupport ??= probeTextureSupport());
}
function probeTextureSupport(): Parameters<
  import("three/examples/jsm/loaders/KTX2Loader.js").KTX2Loader["detectSupport"]
>[0] {
  const supported = new Set<string>();
  let astcProfiles: string[] = [];
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    const gl =
      (canvas.getContext("webgl2", {
        powerPreference: "low-power",
      }) as WebGL2RenderingContext | null) ??
      canvas.getContext("webgl", { powerPreference: "low-power" });
    if (gl) {
      for (const name of [
        "WEBGL_compressed_texture_astc",
        "WEBGL_compressed_texture_etc1",
        "WEBGL_compressed_texture_etc",
        "WEBGL_compressed_texture_s3tc",
        "EXT_texture_compression_bptc",
        "WEBGL_compressed_texture_pvrtc",
        "WEBKIT_WEBGL_compressed_texture_pvrtc",
      ]) {
        const extension = gl.getExtension(name);
        if (!extension) continue;
        supported.add(name);
        if (name === "WEBGL_compressed_texture_astc") {
          const astc = extension as { getSupportedProfiles?: () => string[] };
          astcProfiles = astc.getSupportedProfiles?.() ?? [];
        }
      }
      // The probe exists only to snapshot capability flags; release its context immediately.
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
  const extensions = {
    has(name: string) {
      return supported.has(name);
    },
    get(name: string) {
      return name === "WEBGL_compressed_texture_astc"
        ? { getSupportedProfiles: () => astcProfiles }
        : null;
    },
  };
  return { extensions } as unknown as Parameters<
    import("three/examples/jsm/loaders/KTX2Loader.js").KTX2Loader["detectSupport"]
  >[0];
}

async function installCompressedTextureLoaders(
  manager: THREE.LoadingManager,
): Promise<DisposableTextureLoaders> {
  const { KTX2Loader } = await import("three/examples/jsm/loaders/KTX2Loader.js");
  const ktx2 = new KTX2Loader(manager)
    .setTranscoderPath("/basis/")
    .setWorkerLimit(2)
    .detectSupport(textureSupportProbe());
  // MTLLoader and VRMLLoader consult LoadingManager handlers. GLTFLoader is wired explicitly below.
  manager.addHandler(/\.ktx2(?:[?#].*)?$/i, ktx2);
  const basis = new BasisFileTextureLoader(manager);
  manager.addHandler(/\.basis(?:[?#].*)?$/i, basis);
  return {
    ktx2,
    basis,
    dispose() {
      ktx2.dispose();
    },
  };
}

function waitForManager(manager: THREE.LoadingManager, label: string): Promise<void> {
  return new Promise((resolve, reject) => {
    manager.onLoad = () => resolve();
    manager.onError = (url) => reject(new Error(`Could not decode ${label} resource "${url}".`));
  });
}

async function gltfLoader(
  bytes: ArrayBuffer,
  text: string,
  format: "glb" | "gltf",
  readCompanion?: CompanionReader,
): Promise<THREE.Object3D> {
  const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
  const { DRACOLoader } = await import("three/examples/jsm/loaders/DRACOLoader.js");
  const { MeshoptDecoder } = await import("three/examples/jsm/libs/meshopt_decoder.module.js");
  const manager = new THREE.LoadingManager();
  const session = new CompanionResourceSession(format.toUpperCase(), readCompanion);
  const compressed = await installCompressedTextureLoaders(manager);
  const loader = new GLTFLoader(manager);
  const draco = new DRACOLoader(manager).setDecoderPath("/draco/");
  loader.setDRACOLoader(draco);
  loader.setMeshoptDecoder(MeshoptDecoder);
  loader.setKTX2Loader(compressed.ktx2);

  try {
    for (const uri of externalGltfUris(bytes, text, format)) {
      await session.preload(uri);
    }
    session.install(manager);
    return (await loader.parseAsync(format === "gltf" ? text : bytes, "")).scene;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/draco/i.test(message)) {
      throw new Error(
        `Could not decode Draco-compressed ${format.toUpperCase()} geometry. ` +
          "The bundled Draco decoder failed to load; retry or export an uncompressed GLB.",
      );
    }
    if (/ktx2|basis/i.test(message)) {
      throw new Error(
        `Could not decode Basis/KTX2 textures in ${format.toUpperCase()}. ` +
          "The bundled Basis transcoder failed to load or the texture is invalid.",
      );
    }
    throw error;
  } finally {
    draco.dispose();
    compressed.dispose();
    // parseAsync resolves only after buffer/image/texture dependencies finish loading. Blob URLs can
    // therefore be revoked here without invalidating the decoded Three textures retained by the scene.
    session.dispose();
  }
}

async function objLoader(
  text: string,
  readCompanion?: CompanionReader,
): Promise<ParsedTriangleAsset> {
  const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
  const libraries = objMaterialLibraries(text);
  if (libraries.length === 0) {
    return { scene: new OBJLoader().parse(text), warnings: [] };
  }

  const { MTLLoader } = await import("three/examples/jsm/loaders/MTLLoader.js");
  const manager = new THREE.LoadingManager();
  const session = new CompanionResourceSession("OBJ", readCompanion);
  const compressed = await installCompressedTextureLoaders(manager);
  try {
    const materialSources: string[] = [];
    let textureCount = 0;
    for (const library of libraries) {
      const loaded = await session.read(library);
      const source = new TextDecoder().decode(new Uint8Array(loaded.bytes));
      const replacements = new Map<string, string>();
      for (const textureUri of mtlTextureUris(source)) {
        const normalized = await session.preload(textureUri, loaded.uri);
        replacements.set(textureUri, normalized);
        textureCount++;
      }
      materialSources.push(rewriteMtlTextureUris(source, replacements));
    }
    session.install(manager);
    const complete = textureCount > 0 ? waitForManager(manager, "OBJ material") : null;
    // Concatenating material libraries is safe after their texture paths have been normalized to the
    // root model namespace, and lets OBJLoader resolve `usemtl` across every declared library.
    const materials = new MTLLoader(manager).parse(materialSources.join("\n"), "");
    materials.preload();
    const scene = new OBJLoader(manager).setMaterials(materials).parse(text);
    if (complete) await complete;
    return { scene, warnings: [] };
  } finally {
    compressed.dispose();
    session.dispose();
  }
}

function withoutVrmlHeader(source: string): string {
  return source.replace(/^\s*#VRML[^\r\n]*(?:\r?\n|$)/i, "");
}

async function firstAvailableResource(
  urls: readonly string[],
  baseUri: string,
  session: CompanionResourceSession,
  preload: boolean,
): Promise<{ uri: string; bytes?: ArrayBuffer }> {
  if (urls.length === 0) throw new Error("VRML resource node has no URL.");
  const failures: string[] = [];
  for (const candidate of urls) {
    if (/^(?:data|blob):/i.test(candidate)) return { uri: candidate };
    try {
      if (preload) return { uri: await session.preload(candidate, baseUri) };
      const loaded = await session.read(candidate, baseUri);
      return { uri: loaded.uri, bytes: loaded.bytes };
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(
    `None of the VRML fallback resources could be loaded (${urls.join(", ")}). ${failures.at(-1) ?? ""}`,
  );
}

async function prepareVrml(
  source: string,
  sourceUri: string,
  session: CompanionResourceSession,
  active: ReadonlySet<string>,
  compressed: DisposableTextureLoaders,
  compressedTextures: Map<string, Promise<THREE.Texture>>,
  textureNodeCount: { value: number },
): Promise<string> {
  let expanded = source;
  const inlineRanges = vrmlNodeRanges(expanded, "Inline");
  for (let i = inlineRanges.length - 1; i >= 0; i--) {
    const range = inlineRanges[i]!;
    const picked = await firstAvailableResource(vrmlUrls(range.block), sourceUri, session, false);
    if (!picked.bytes) throw new Error(`VRML Inline "${picked.uri}" did not return file bytes.`);
    if (active.has(picked.uri)) {
      throw new Error(`VRML Inline cycle detected at "${picked.uri}".`);
    }
    const nextActive = new Set(active);
    nextActive.add(picked.uri);
    const nested = await prepareVrml(
      new TextDecoder().decode(new Uint8Array(picked.bytes)),
      picked.uri,
      session,
      nextActive,
      compressed,
      compressedTextures,
      textureNodeCount,
    );
    // A Group preserves the Inline node's position in its parent's children list and remains valid after
    // a leading DEF name. Nested headers are file-level declarations and must not be inserted mid-file.
    const replacement = `Group { children [\n${withoutVrmlHeader(nested)}\n] }`;
    expanded = `${expanded.slice(0, range.start)}${replacement}${expanded.slice(range.end)}`;
  }

  const imageRanges = vrmlNodeRanges(expanded, "ImageTexture");
  for (let i = imageRanges.length - 1; i >= 0; i--) {
    const range = imageRanges[i]!;
    const picked = await firstAvailableResource(vrmlUrls(range.block), sourceUri, session, false);
    let loaderUri = picked.uri;
    if (/\.(?:ktx2|basis)(?:[?#].*)?$/i.test(picked.uri)) {
      if (!picked.bytes)
        throw new Error(`VRML compressed texture "${picked.uri}" did not return file bytes.`);
      // VRMLLoader hardcodes TextureLoader and cannot consult LoadingManager's KTX2 handler. Give it a
      // unique valid placeholder, then replace that map with the asynchronously transcoded texture.
      const marker = encodeURIComponent(picked.uri);
      loaderUri =
        `data:image/svg+xml;charset=utf-8,` +
        encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" data-ktx2="${marker}"/>`,
        );
      const texture = /\.basis(?:[?#].*)?$/i.test(picked.uri)
        ? compressed.basis.parseAsync(picked.bytes)
        : new Promise<THREE.Texture>((resolve, reject) => {
            compressed.ktx2.parse(picked.bytes!, resolve, reject);
          });
      void texture.then((value) => {
        value.colorSpace = THREE.SRGBColorSpace;
      });
      compressedTextures.set(loaderUri, texture);
    } else if (!/^(?:data|blob):/i.test(picked.uri)) {
      loaderUri = await session.preload(picked.uri);
    }
    textureNodeCount.value++;
    const rewritten = range.block.replace(
      /\burl\s+(?:\[[\s\S]*?\]|"(?:\\.|[^"\\])*")/i,
      `url "${loaderUri.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`,
    );
    expanded = `${expanded.slice(0, range.start)}${rewritten}${expanded.slice(range.end)}`;
  }
  return expanded;
}

async function wrlLoader(
  text: string,
  readCompanion?: CompanionReader,
): Promise<ParsedTriangleAsset> {
  const { VRMLLoader } = await import("three/examples/jsm/loaders/VRMLLoader.js");
  const manager = new THREE.LoadingManager();
  const session = new CompanionResourceSession("VRML", readCompanion);
  const compressed = await installCompressedTextureLoaders(manager);
  try {
    const compressedTextures = new Map<string, Promise<THREE.Texture>>();
    const textureNodeCount = { value: 0 };
    const prepared = await prepareVrml(
      text,
      "",
      session,
      new Set(),
      compressed,
      compressedTextures,
      textureNodeCount,
    );
    session.install(manager);
    const complete = textureNodeCount.value > 0 ? waitForManager(manager, "VRML texture") : null;
    const scene = new VRMLLoader(manager).parse(prepared, "");
    if (complete) await complete;
    if (compressedTextures.size > 0) {
      const decoded = new Map<string, THREE.Texture>();
      await Promise.all(
        [...compressedTextures].map(async ([uri, pending]) => decoded.set(uri, await pending)),
      );
      scene.traverse((object) => {
        const rawMaterial = (object as THREE.Mesh).material;
        const materials: THREE.Material[] = Array.isArray(rawMaterial)
          ? rawMaterial
          : rawMaterial
            ? [rawMaterial]
            : [];
        for (const material of materials) {
          if (!material) continue;
          const surface = material as THREE.MeshPhongMaterial;
          const placeholder = surface.map;
          const image = placeholder?.image as { currentSrc?: string; src?: string } | undefined;
          const uri = image?.currentSrc || image?.src;
          const replacement = uri ? decoded.get(uri) : undefined;
          if (!placeholder || !replacement) continue;
          replacement.wrapS = placeholder.wrapS;
          replacement.wrapT = placeholder.wrapT;
          replacement.offset.copy(placeholder.offset);
          replacement.repeat.copy(placeholder.repeat);
          replacement.center.copy(placeholder.center);
          replacement.rotation = placeholder.rotation;
          replacement.matrixAutoUpdate = placeholder.matrixAutoUpdate;
          placeholder.dispose();
          surface.map = replacement;
          surface.needsUpdate = true;
        }
      });
    }
    return { scene, warnings: [] };
  } finally {
    compressed.dispose();
    session.dispose();
  }
}

function companionLookupUri(uri: string, format: "FBX" | "DAE"): string {
  const value = uri.trim();
  if (/^(?:https?:)?\/\//i.test(value)) {
    throw new Error(
      `${format} references remote texture "${value}". ` +
        "Remote model resources are not fetched; download it beside the model or embed it.",
    );
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^file:/i.test(value)) {
    throw new Error(
      `${format} texture "${value}" uses an unsupported external URI scheme. ` +
        "Use an embedded texture or a relative companion path.",
    );
  }
  let path = value.replace(/^file:(?:\/\/)?/i, "").replace(/\\/g, "/");
  // Absolute workstation paths are not portable. Exporters typically ship the texture beside the model,
  // so resolve the basename from the explicit companion set and alias the authored absolute spelling.
  if (path.startsWith("/") || /^[a-z]:\//i.test(path)) {
    path = path.slice(path.lastIndexOf("/") + 1);
  }
  if (!path) throw new Error(`${format} declares an empty external texture path.`);
  return path;
}

async function preloadDeclaredResources(
  uris: readonly string[],
  session: CompanionResourceSession,
  format: "FBX" | "DAE",
): Promise<void> {
  for (const authored of uris) {
    const lookup = companionLookupUri(authored, format);
    const loaded = await session.preload(lookup);
    session.alias(authored, loaded);
    // FBXLoader strips Windows directories from image paths before asking its texture loader.
    const basename = lookup
      .replace(/\\/g, "/")
      .slice(lookup.replace(/\\/g, "/").lastIndexOf("/") + 1);
    if (basename !== lookup) session.alias(basename, loaded);
  }
}

async function plyLoader(bytes: ArrayBuffer): Promise<ParsedTriangleAsset> {
  const { PLYLoader } = await import("three/examples/jsm/loaders/PLYLoader.js");
  const geometry = new PLYLoader().parse(bytes);
  const hasFaces = (geometry.getIndex()?.count ?? 0) >= 3;
  const vertexColors = !!geometry.getAttribute("color");
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.65,
    metalness: 0,
    vertexColors,
  });
  return {
    // Keep point-only PLY in a Mesh container so the import preview can expose its vertices and offer
    // "Point cloud" rather than claiming the file has no geometry. `hasFaces` prevents triangulation.
    scene: new THREE.Mesh(geometry, material),
    warnings: [],
    sourceUnitScaleMm: 1,
    hasFaces,
  };
}

async function threeMfLoader(bytes: ArrayBuffer): Promise<ParsedTriangleAsset> {
  const { ThreeMFLoader } = await import("three/examples/jsm/loaders/3MFLoader.js");
  try {
    return {
      scene: new ThreeMFLoader().parse(bytes),
      warnings: [],
      sourceUnitScaleMm: threeMfUnitScaleMm(bytes),
      hasFaces: true,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not decode 3MF package: ${message}. ` +
        "Re-export a standards-compliant 3MF with its textures embedded in the package.",
    );
  }
}

async function fbxLoader(
  bytes: ArrayBuffer,
  text: string,
  readCompanion?: CompanionReader,
): Promise<ParsedTriangleAsset> {
  const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
  const { TGALoader } = await import("three/examples/jsm/loaders/TGALoader.js");
  const manager = new THREE.LoadingManager();
  manager.addHandler(/\.tga(?:[?#].*)?$/i, new TGALoader(manager));
  const session = new CompanionResourceSession("FBX", readCompanion);
  const compressed = await installCompressedTextureLoaders(manager);
  const uris = fbxImageUris(bytes, text);
  try {
    await preloadDeclaredResources(uris, session, "FBX");
    session.install(manager);
    const complete = uris.length > 0 ? waitForManager(manager, "FBX texture") : null;
    const scene = new FBXLoader(manager).parse(bytes, "");
    if (complete) await complete;
    const authoredCentimetres = Number(scene.userData.unitScaleFactor);
    const sourceUnitScaleMm =
      Number.isFinite(authoredCentimetres) && authoredCentimetres > 0
        ? authoredCentimetres * 10
        : 10;
    return { scene, warnings: [], sourceUnitScaleMm, hasFaces: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not decode FBX: ${message}. ` +
        "Keep external textures beside the FBX or export with media embedded.",
    );
  } finally {
    compressed.dispose();
    session.dispose();
  }
}

async function daeLoader(
  text: string,
  readCompanion?: CompanionReader,
): Promise<ParsedTriangleAsset> {
  const { ColladaLoader } = await import("three/examples/jsm/loaders/ColladaLoader.js");
  const manager = new THREE.LoadingManager();
  const session = new CompanionResourceSession("DAE", readCompanion);
  const uris = colladaImageUris(text);
  try {
    await preloadDeclaredResources(uris, session, "DAE");
    session.install(manager);
    const complete = uris.length > 0 ? waitForManager(manager, "Collada texture") : null;
    const parsed = new ColladaLoader(manager).parse(text, "");
    if (!parsed?.scene) throw new Error("the Collada document contains no scene");
    if (complete) await complete;
    // ColladaLoader applies the document's <unit meter="…"> value and emits scene units in metres.
    return { scene: parsed.scene, warnings: [], sourceUnitScaleMm: 1000, hasFaces: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Could not decode Collada DAE: ${message}. ` +
        "Keep every <image><init_from> texture beside the DAE or embed it as a data URI.",
    );
  } finally {
    session.dispose();
  }
}

/** One decoder for direct imports, Drive-opened foreign files, catalog assets, and linked parts. */
export async function parseTriangleAsset(
  bytes: ArrayBuffer,
  text: string,
  format: TriangleAssetFormat,
  options: { readCompanion?: CompanionReader } = {},
): Promise<ParsedTriangleAsset> {
  if (bytes.byteLength === 0) throw new Error(`${format.toUpperCase()} file is empty.`);
  if (format === "glb" || format === "gltf") {
    return {
      scene: await gltfLoader(bytes, text, format, options.readCompanion),
      warnings: [],
    };
  }
  if (format === "obj") return objLoader(text, options.readCompanion);
  if (format === "wrl") return wrlLoader(text, options.readCompanion);
  if (format === "ply") return plyLoader(bytes);
  if (format === "3mf") return threeMfLoader(bytes);
  if (format === "fbx") return fbxLoader(bytes, text, options.readCompanion);
  if (format === "dae") return daeLoader(text, options.readCompanion);
  const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
  return {
    scene: new THREE.Mesh(new STLLoader().parse(bytes)),
    warnings: [],
    sourceUnitScaleMm: 1,
    hasFaces: true,
  };
}
