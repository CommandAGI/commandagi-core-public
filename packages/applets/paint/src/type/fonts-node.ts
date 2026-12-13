/** The shipped faces read from the package on Node (tests, headless renders). */
import { readFileSync } from "node:fs";
import { registerTypeFace, TYPE_FACES, typeFacesReady } from "./fonts";

export function registerTypeFacesFromPackage(): void {
  if (typeFacesReady()) return;
  for (const face of TYPE_FACES) registerTypeFace(face, new Uint8Array(readFileSync(new URL(`../../fonts/${face.file}`, import.meta.url))));
}
