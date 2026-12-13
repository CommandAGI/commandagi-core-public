/**
 * WHAT THE SCHEMATIC'S OPERATIONS TAKE. Each type is declared in the module that performs it; this module names them
 * all, so their JSON Schema is one generated document (`operations.schemas.json`, scripts/workbench/schemas.mjs) that
 * the op panels, the agent tools (`sch_<id>`) and the Worker's handler read (app-eda operations.ts).
 */
import type { OpGraph } from "@commandagi/document/graph";
import { assignLibraryFootprint } from "./library-authoring";

export type { ExcitationOptions, SheetAnalysis } from "./analysis";
export type { ErcOptions } from "./erc";
export type { LogisticsOptions } from "../logistics";
export type { AssignFootprintOptions, CreateBoardOptions } from "./board-authoring";
export type { SurfaceCheckOptions, SurfaceStackInput } from "../surface-authoring";

/** What reading a part's pins with their nets takes: the firmware's pin table of the part (§ a firmware's pins). */
export interface PinsOptions {
  /** The part whose pins are listed: the microcontroller, or the module that carries it. @pick part */
  part: string;
}

/** What giving a part a footprint of a library in the drive takes. */
export interface LibraryFootprintOptions {
  /** The part that gets the footprint. @pick part */
  part: string;
  /**
   * The footprint's file: a `.kicad_mod` in a `.pretty` folder, by its path from the circuit's file.
   * @pattern [^/]\.pretty/[^/]+\.kicad_mod$
   */
  file: string;
}

/**
 * A footprint in the drive is `<folder>.pretty/<name>.kicad_mod` by its path from the circuit's file. The part names
 * it by its ref (`<folder>:<name>`) and that folder, so a board in code names it by ref.
 */
export function driveFootprint(path: string): { footprint: string; library: string } {
  const m = /^(.*?([^/]+)\.pretty)\/([^/]+)\.kicad_mod$/i.exec(path.trim());
  if (!m) throw new Error(`${path} is not a .kicad_mod in a .pretty folder.`);
  return { footprint: `${m[2]}:${m[3]}`, library: m[1]! };
}

/** Give a part the footprint that the library file at `path` holds (`text`: that file). */
export function assignDriveFootprint(graph: OpGraph, options: LibraryFootprintOptions, text: string): OpGraph {
  return assignLibraryFootprint(graph, options.part, text, driveFootprint(options.file));
}
