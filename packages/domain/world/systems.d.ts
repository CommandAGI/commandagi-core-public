/** Requirements, budgets and interfaces (docs/formats.md § requirements, budgets and interfaces): types for systems.js. */
export const REQUIREMENTS: RegExp;
export const SYSTEM: RegExp;
export const INTERFACE: RegExp;

/** What systems.js reads a folder through: paths are the root's, or an address; `read` answers null for no file. */
export interface SystemsIo {
  read(path: string): Promise<string | null>;
  run(path: string): Promise<{ graph: unknown; document: unknown }>;
  pins?(path: string, part: string): Promise<unknown>;
  list?(dir: string): Promise<Array<{ name: string; kind: "file" | "directory" }>>;
  designCheck?(path: string): Promise<unknown>;
  bom?(path: string): Promise<{ csv: string } | { error: string }>;
}

/** Check one requirements file, system, interface or process flow → its report (`kind`, `status`, …). */
export function checkSystemsDocument(path: string, io: SystemsIo): Promise<Record<string, unknown> & { kind: string; status: string }>;
