/**
 * **What a model reads, declared by role.**
 *
 * A model names its inputs as roles (`oil-production`, `trade-flows`, `mineral-production`). A project's datasets
 * carry the role they play in `metadata.role`: a hand-authored one names the model's role itself, and an import
 * names the series it came from (`eia-petroleum-production`, `comtrade-merchandise-exports`, `usgs-rare-earths`).
 * An input lists the import roles that satisfy it, so the import is found by its role and never by its name or path.
 * A role ending in `*` matches any import of that family (`usgs-*`).
 *
 * Reading is recorded. `InputReads` hands a model its datasets and keeps which ones it asked for, so a run can say
 * which rows it read and cite their sources (`SimulationData.reads`, `SimulationData.citations`).
 *
 * Pure: no files, no clock.
 */
import type { DatasetData, SimulationData } from "./schemas";

/** The family of data an input comes from. */
export type InputKind = "energy" | "trade" | "minerals" | "macro" | "logistics" | "population";

export interface ModelInput {
  /** The role the model asks for. */
  role: string;
  kind: InputKind;
  /** A model that can run without it (and says what it did instead). */
  optional?: boolean;
  /** The import roles that satisfy it (`*` at the end: any series of the family). The role itself always does. */
  from: readonly string[];
}

/** A dataset file found in the project, with the role it declares. */
export interface RoleDataset {
  path: string;
  /** The file's `metadata.role`. */
  role: string;
  data: DatasetData;
}

export type InputRead = NonNullable<SimulationData["reads"]>[number];

const matches = (pattern: string, role: string): boolean =>
  pattern.endsWith("*") ? role.startsWith(pattern.slice(0, -1)) : pattern === role;

/** The datasets of a project by the inputs a model declares, and a record of what was read. */
export class InputReads {
  private readonly seen = new Map<string, InputRead>();

  constructor(
    private readonly inputs: readonly ModelInput[],
    private readonly datasets: readonly RoleDataset[],
  ) {}

  /** The file that satisfies `role`, or null. The model's own role wins over an import; ties go to the first path. */
  find(role: string): RoleDataset | null {
    const input = this.inputs.find((i) => i.role === role);
    if (!input) return null;
    const sorted = [...this.datasets].sort((a, b) => a.path.localeCompare(b.path));
    return (
      sorted.find((d) => d.role === role) ?? sorted.find((d) => input.from.some((p) => matches(p, d.role))) ?? null
    );
  }

  /** The dataset a model asks for. Asking records the read, whatever the model then does with the rows. */
  get(role: string): DatasetData | null {
    const found = this.find(role);
    if (!found) return null;
    if (!this.seen.has(role)) {
      const p = found.data.provenance;
      this.seen.set(role, {
        role,
        path: found.path,
        source: p.source,
        ...(p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}),
        ...(p.license ? { license: p.license } : {}),
        ...(p.retrievedAt ? { retrievedAt: p.retrievedAt } : {}),
        units: found.data.units,
        // A dataset of places (every census tract, every plant) is read in part: the rows a model cites are recorded.
        rows: found.data.places ? [] : rowsOf(found.data, null),
      });
    }
    return found.data;
  }

  /** Records the rows of `entities` as read from the dataset of `role` (a place dataset, whose rows a model picks). */
  cite(role: string, entities: readonly string[]): void {
    const read = this.seen.get(role);
    const found = this.find(role);
    if (!read || !found) return;
    const have = new Set(read.rows.map((r) => r.entity));
    const want = new Set(entities.filter((e) => !have.has(e)));
    if (want.size) read.rows.push(...rowsOf(found.data, want));
  }

  /** What was read, in the order the model asked. */
  reads(): InputRead[] {
    return [...this.seen.values()];
  }
}

function rowsOf(data: DatasetData, only: ReadonlySet<string> | null): InputRead["rows"] {
  return data.observations.flatMap((o) =>
    o.value === null || o.value === undefined || (only && !only.has(o.entity)) ? [] : [{ entity: o.entity, date: o.date ?? "", value: o.value }],
  );
}

/** One citation line per read: the source, its address, the licence, when it was retrieved, how many rows. */
export function citationsOf(reads: readonly InputRead[]): string[] {
  return reads.map((r) => {
    const parts = [r.source, r.sourceUrl, r.license, r.retrievedAt ? `retrieved ${r.retrievedAt}` : undefined].filter(Boolean);
    return `${parts.join(", ")}: ${r.rows.length} ${r.rows.length === 1 ? "row" : "rows"} as ${r.role} (${r.path})`;
  });
}
