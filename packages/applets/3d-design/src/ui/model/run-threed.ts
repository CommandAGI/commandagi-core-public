// A 3D DOCUMENT READ IN THE PAGE: a `.3d.tsx` (`.3d.py`, `.3d.rs`) run in the page's code worker (no network, a worker per run), the
// document it declares, with its data files read through the host's relative reader (`./data-files.ts`).
// Browser only: the worker is the page's sandbox.

import type { ReadRelative } from "@commandagi/document/package";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { CODE_THREED, emptyThreeD } from "./code-source";
import { openDeclared } from "./data-files";

/** `Plate.3d.tsx`, `Plate.3d.py`, `Plate.3d.rs` → `Plate`. */
export const threeDStem = (fileName: string): string => (fileName.split("/").pop() ?? fileName).replace(CODE_THREED, "") || "Part";

/** The document a `.3d.tsx` / `.3d.py` / `.3d.rs` text declares. An empty file declares an empty document. */
export async function runThreeD(text: string, fileName: string, read?: ReadRelative): Promise<ThreeDDocument> {
  if (!text.trim()) return emptyThreeD(threeDStem(fileName));
  const { runInWorker } = await import("@commandagi/document/code");
  return openDeclared((await runInWorker({ path: fileName.split("/").pop() ?? fileName, source: text, inputs: {} })).graph, read);
}
