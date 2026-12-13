/**
 * THE QUAD MESH EXPORT (docs/formats.md § the quad mesh export): a part's quads from its exact B-rep, made by the fea
 * kernel's `quadmesh` op (deployments/workloads/kernels/fea/quad.py, Gmsh's quasi-structured quad mesher) from the
 * STEP the 3D kernel exports. Every surface asks the same way: the editor's export dialog, MCP `threed_export` (the
 * platform's and this computer's) and `commandagi threed export --format quad`. Pure: the request's params, the
 * answer's files and its summary.
 */

/** `quad`: every element a quad. `quad-dominant`: mostly quads, a triangle where a quad does not fit. */
export const QUAD_MODES = ["quad", "quad-dominant"] as const;
export type QuadMode = (typeof QUAD_MODES)[number];

/** The kernel op's params, as the kernel reads them (quad.py `options`). */
export interface QuadParams {
  mode: QuadMode;
  /** A target edge length, mm. */
  size?: number;
  /** Edges along the part's bounding-box diagonal: a size relative to the part (the kernel's default is 40). */
  density?: number;
  title?: string;
}

/** The kernel's `result`: what the export reports of its mesh (quad.py `measure`). */
export interface QuadResult {
  mode: QuadMode;
  size: number;
  faces: number;
  quads: number;
  triangles: number;
  quadShare: number;
  valence4Share: number;
  singularities: number;
  scaledJacobian: { min: number; mean: number; below0_3: number } | null;
  closed: boolean;
  oriented: boolean;
  volume: number;
  brepVolume: number;
  volumeError: number | null;
  roundFaces: number;
  structuredRoundFaces: number;
  closedRings: number;
  meshSeconds: number;
  seconds: number;
  gmsh: string;
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * A tool's or a dialog's arguments → the op's params, or the reason they are refused. `quadMode` names the mode,
 * `edgeSize` (mm) or `density` the size: one of them, or neither (the kernel's density).
 */
export function quadParams(args: { quadMode?: unknown; edgeSize?: unknown; density?: unknown }, title?: string): QuadParams | { refused: string } {
  const mode = args.quadMode ?? "quad";
  if (!QUAD_MODES.includes(mode as QuadMode)) return { refused: `quadMode is one of ${QUAD_MODES.join(", ")}` };
  if (args.edgeSize !== undefined && args.density !== undefined) return { refused: "give edgeSize (mm) or density, not both" };
  if (args.edgeSize !== undefined && !positive(args.edgeSize)) return { refused: "edgeSize is a length in mm, more than 0" };
  if (args.density !== undefined && !positive(args.density)) return { refused: "density is a number of edges along the part's diagonal, more than 0" };
  return {
    mode: mode as QuadMode,
    ...(args.edgeSize !== undefined ? { size: args.edgeSize as number } : {}),
    ...(args.density !== undefined ? { density: args.density as number } : {}),
    ...(title ? { title } : {}),
  };
}

/** The files a quad export writes beside the part: the OBJ (quads kept, a group a CAD face) and the GLB (triangles). */
export const quadFileNames = (stem: string) => ({ obj: `${stem} quad mesh.obj`, glb: `${stem} quad mesh.glb` });

/** An output's bytes: a host that reads the kernel's answer as it arrives holds them as bytes, the JSON door as base64. */
export function outputBytes(output: { bytes?: unknown } | undefined): Uint8Array<ArrayBuffer> | null {
  const b = output?.bytes;
  if (b instanceof Uint8Array) return new Uint8Array(b);
  if (typeof b !== "string") return null;
  const raw = atob(b);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** The answer of the `quadmesh` op → its two files and its result, or why it gave none. */
export function quadAnswer(status: number, body: Record<string, unknown> | null | undefined): { obj: Uint8Array<ArrayBuffer>; glb: Uint8Array<ArrayBuffer>; result: QuadResult } | { error: string } {
  if (status !== 200 || !body) return { error: String(body?.reason ?? body?.error ?? `the fea kernel answered HTTP ${status}`) };
  const outputs = (body.outputs ?? {}) as Record<string, { bytes?: unknown }>;
  const obj = outputBytes(outputs.obj), glb = outputBytes(outputs.glb);
  if (!obj || !glb) return { error: "the fea kernel answered with no mesh" };
  return { obj, glb, result: body.result as QuadResult };
}

/** What an export answer says of the mesh: the numbers a person or an agent judges it by. */
export function quadSummary(r: QuadResult) {
  return {
    mode: r.mode,
    edgeSize: r.size,
    faces: r.faces,
    quadShare: r.quadShare,
    valence4Share: r.valence4Share,
    singularities: r.singularities,
    scaledJacobian: r.scaledJacobian,
    closed: r.closed && r.oriented,
    volumeError: r.volumeError,
    roundFaces: r.roundFaces,
    structuredRoundFaces: r.structuredRoundFaces,
    seconds: r.seconds,
    gmsh: r.gmsh,
  };
}
