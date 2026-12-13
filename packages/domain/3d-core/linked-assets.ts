import type { ExternalPartRef, ThreeDDocument } from "./types";

/** The 3D document in code and the interchange formats which may back a linked model instance. */
export type LinkedModelFormat = NonNullable<ExternalPartRef["importer"]>;

/**
 * THE one extension → importer table. Exported so nothing has to restate it: the part pickers filter on
 * it via {@link isLinkedModelFileName}, and its own test enumerates it rather than hand-listing formats.
 */
export const FORMAT_BY_EXTENSION: Readonly<Record<string, LinkedModelFormat>> = {
  "3d.tsx": "3d",
  "3d.jsx": "3d",
  "3d.py": "3d",
  "3d.rs": "3d",
  step: "step",
  stp: "step",
  iges: "iges",
  igs: "iges",
  wrl: "wrl",
  vrml: "wrl",
  glb: "glb",
  gltf: "gltf",
  obj: "obj",
  stl: "stl",
  ply: "ply",
  "3mf": "3mf",
  fbx: "fbx",
  dae: "dae",
  usd: "usd",
  usda: "usd",
  usdc: "usd",
  usdz: "usd",
  "3dxml": "3dxml",
  jt: "jt",
  kicad_pcb: "kicad_pcb",
  // A board in code, in the language the general engine writes: the format says which one (`pcb.py` runs Python).
  "pcb.tsx": "pcb.tsx",
  "pcb.jsx": "pcb.jsx",
  "pcb.py": "pcb.py",
  "pcb.rs": "pcb.rs",
};

/** The formats of a board in code — one per language, as a 3D document has one (`3d`) for all of them. */
export const BOARD_CODE_FORMATS = ["pcb.tsx", "pcb.jsx", "pcb.py", "pcb.rs"] as const;
export type BoardCodeFormat = (typeof BOARD_CODE_FORMATS)[number];

/** Whether a linked-model format is a board in code (a KiCad board is a different one: imported, not run). */
export function isBoardCodeFormat(format: LinkedModelFormat | null | undefined): format is BoardCodeFormat {
  return !!format && (BOARD_CODE_FORMATS as readonly string[]).includes(format);
}

/** Every extension a linked-model reference may name, lowercase and without the dot. */
export const LINKED_MODEL_EXTENSIONS: readonly string[] = Object.keys(FORMAT_BY_EXTENSION);

/** The extension a reference names — lowercase, no dot, query/fragment stripped. `""` when there is none. */
function referenceExtension(fileName: string | undefined): string {
  const name = fileName?.split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  const compound = LINKED_MODEL_EXTENSIONS.find(
    (extension) => extension.includes(".") && name.endsWith(`.${extension}`),
  );
  if (compound) return compound;
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1);
}

/** Whether a filename names a format a linked-model reference can be read as. Derived from the one table. */
export function isLinkedModelFileName(fileName: string): boolean {
  return referenceExtension(fileName) in FORMAT_BY_EXTENSION;
}

/**
 * The canonical linked-model importer for a reference, or `null` when nothing here can name one.
 *
 * An explicit `importer` outranks the filename — that is the documented precedence and the escape hatch
 * for a file whose name says nothing useful. Otherwise the extension is looked up in the one table, and
 * an extension the table does not know returns **`null`**, not a guess: "this IS a 3D document" and "I have no
 * idea what this is" are never the same value, so a circuit file's bytes never reach the 3D document's reader.
 *
 * NULL RATHER THAN A THROW, deliberately. This function answers a QUESTION, and two of its callers ask it
 * about references they are not about to decode: {@link linkedModelCacheKey} must produce a key for every
 * component (the geometry cache and the "is this loaded yet" test are total maps — a throw there would
 * take out an unrelated rebuild read, on a component that is merely *listed*), and the part pickers ask it
 * to decide what to OFFER. Throwing belongs where a format is genuinely required to proceed, and that is
 * {@link requireLinkedModelFormat} — one call, in the decode path, where the failure has a place to land.
 */
export function linkedModelFormat(
  ref: Pick<ExternalPartRef, "importer" | "fileName" | "path">,
): LinkedModelFormat | null {
  if (ref.importer) return ref.importer;
  return FORMAT_BY_EXTENSION[referenceExtension(ref.fileName ?? ref.path)] ?? null;
}

/**
 * {@link linkedModelFormat}, for the callers that cannot continue without an answer — it throws naming
 * the file and the extension instead of decoding bytes as something they are not. The 3D store catches
 * this per component into `partLoadIssues`, so it surfaces as that component's error in the feature tree,
 * the properties panel and the viewport's unresolved list rather than as an empty viewport.
 */
export function requireLinkedModelFormat(
  ref: Pick<ExternalPartRef, "importer" | "fileName" | "path">,
): LinkedModelFormat {
  const format = linkedModelFormat(ref);
  if (format) return format;
  const named = ref.fileName ?? ref.path ? `"${ref.fileName ?? ref.path}"` : "this linked part";
  const extension = referenceExtension(ref.fileName ?? ref.path);
  const why = extension
    ? `the extension ".${extension}" is not a linked-model format`
    : "it has no extension";
  const supported = LINKED_MODEL_EXTENSIONS.map((e) => `.${e}`).join(", ");
  throw new Error(
    `Cannot read ${named} as a linked model: ${why}. Set an explicit importer on the component, or link a file in one of: ${supported}.`,
  );
}

/**
 * Stable cache identity for a linked model. Drive ids win; path/name references remain first-class so
 * applications such as EDA can resolve `${KICAD*_3DMODEL_DIR}/Package.wrl` without inventing file ids.
 */
export function linkedModelCacheKey(
  ref: Pick<ExternalPartRef, "id" | "fileId" | "fileName" | "path" | "importer" | "inputs" | "node">,
): string {
  // `?` is not a member of the importer union, so an unknown-format component can never share a cache
  // slot with a 3D document's.
  const format = linkedModelFormat(ref) ?? "?";
  // A file at other values of its parameters (`inputs`) is another document: `3d:name:2020.3d.tsx?length=2830`.
  const at = Object.keys(ref.inputs ?? {}).sort().map((k) => `${encodeURIComponent(k)}=${ref.inputs![k]}`).join("&");
  // One node of a file (a 3DXML's representation) is another part than the file's next node: `3dxml:name:cell.3dxml#node=Product.3dxml#4`.
  const values = `${at ? `?${at}` : ""}${ref.node ? `#node=${ref.node}` : ""}`;
  if (ref.fileId) return `${format}:id:${ref.fileId}${values}`;
  // A file is named by the name its placement gives it, else by its path (`<externalPart path="Base.3d.tsx">`).
  if (ref.fileName ?? ref.path) return `${format}:name:${ref.fileName ?? ref.path}${values}`;
  return `${format}:feature:${ref.id}${values}`;
}

/** The key of the file a placement places, at the values its file declares (what a reader of files sends). */
export const linkedFileKey = (ref: Pick<ExternalPartRef, "id" | "fileId" | "fileName" | "path" | "importer" | "node">): string =>
  linkedModelCacheKey({ id: ref.id, fileId: ref.fileId, fileName: ref.fileName, path: ref.path, importer: ref.importer, node: ref.node });

/** A placement's `inputs`, when it sets any. */
export const placementInputs = (ref: Pick<ExternalPartRef, "inputs">): Record<string, number> | null =>
  ref.inputs && Object.keys(ref.inputs).length ? ref.inputs : null;

/**
 * A placed document at the values a placement gives its parameters (`<externalPart inputs>`). A name the document
 * does not declare is left for the rebuild to refuse (`unknownInputs`).
 */
export function withInputs(doc: ThreeDDocument, inputs: Record<string, number> | null | undefined): ThreeDDocument {
  if (!inputs) return doc;
  const parameters = { ...(doc.parameters ?? {}) };
  for (const [name, value] of Object.entries(inputs)) if (parameters[name]) parameters[name] = { ...parameters[name]!, value };
  return { ...doc, parameters };
}

/** The names of a placement's `inputs` that its document declares no `<parameter>` of. */
export const unknownInputs = (doc: ThreeDDocument, inputs: Record<string, number> | null | undefined): string[] =>
  Object.keys(inputs ?? {}).filter((name) => !doc.parameters?.[name]);

/** Whether the source is a directly renderable/interchange 3D model rather than a 3D document in code. */
export function isForeignLinkedModel(format: LinkedModelFormat): boolean {
  return format !== "3d";
}
