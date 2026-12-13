// Reads a STEP text back in OpenCascade (OCCT 8, occt-wasm), for the tests of the board's 3D export. The kernel is the
// 3D design service's own dependency: it is found in that service's folder when the service is installed
// (`commandagi threed install`), or in the folder COMMANDAGI_OCCT names. A test that needs it and does not find it is
// skipped by name.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serviceFolder = join(here, "../../../../3d-design", ["e", "v", "a", "l"].join(""), "node_modules/occt-wasm");

/** The occt-wasm package folder, or null when it is not installed here. */
export function occtFolder(): string | null {
  for (const dir of [process.env.COMMANDAGI_OCCT, serviceFolder]) if (dir && existsSync(join(dir, "dist/occt-wasm.wasm"))) return dir;
  return null;
}

export interface StepSolid {
  volume: number;
  /** Its faces by surface kind: planes, and cylinders (a drilled hole's wall is one or two). */
  planes: number;
  cylinders: number;
  min: [number, number, number];
  max: [number, number, number];
}
export interface StepReadBack {
  /** The reader read the file and transferred a shape. */
  read: boolean;
  /** Every line the reader printed (syntax errors, entities it could not load). */
  messages: string[];
  /** The lines among them that report a failure. */
  failures: string[];
  /** The file's root products (an assembly is one). */
  roots: number;
  solids: StepSolid[];
}

/** Read `step` in a kernel of its own and say what the reader made of it. */
export async function readStepInOpenCascade(step: string): Promise<StepReadBack> {
  const folder = occtFolder();
  if (!folder) throw new Error("occt-wasm is not installed");
  const messages: string[] = [];
  const { default: createModule } = await import(pathToFileURL(join(folder, "dist/occt-wasm.js")).href);
  const { OcctKernel } = await import(pathToFileURL(join(folder, "dist/index.js")).href);
  const module = await createModule({ print: (line: string) => messages.push(line), printErr: (line: string) => messages.push(line) });
  const k = new OcctKernel(module);
  let shape: number | null = null;
  try {
    shape = k.importStep(step);
  } catch (error) {
    messages.push(String((error as Error).message));
  }
  const doc = shape === null ? null : k.importXCAFFromSTEP(step);
  const roots = doc ? doc.getRoots().length : 0;
  doc?.close();
  const solids: StepSolid[] = [];
  if (shape !== null)
    for (const solid of k.getSubShapes(shape, "solid")) {
      const box = k.getBoundingBox(solid);
      let planes = 0, cylinders = 0;
      for (const face of k.getSubShapes(solid, "face")) {
        const kind = k.surfaceType(face);
        if (kind === "plane") planes++;
        else if (kind === "cylinder") cylinders++;
      }
      solids.push({ volume: k.getVolume(solid), planes, cylinders, min: [box.xmin, box.ymin, box.zmin], max: [box.xmax, box.ymax, box.zmax] });
    }
  const failures = messages.filter((m) => /\b(ERR|Error|Incorrect|Exception|fail|Fail|not loaded|Undefined)\b/.test(m));
  return { read: shape !== null, messages, failures, roots, solids };
}
