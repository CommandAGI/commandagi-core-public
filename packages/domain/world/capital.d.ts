/** Types for the part of capital.js the api worker runs: the applications' deadline alerts (docs/applications.md § deadline alerts) and a draft's folder. */
export declare const COMPANY_DRIVE: string;
export declare const APPLICATIONS: string;
/** The application folder's shape, as the api worker writes it (docs/capital.md § the API). */
export declare const CAPITAL_DRIVE: string;
export declare const APPLICATION_NO_RECORD: string;
export declare const APPLICATION_STEPS: string;
export declare const APPLICATION_OUTCOME: string;
export declare const SUBMIT_LABEL: string;
export declare const OUTCOME_COLUMNS: readonly string[];
export declare function applicationFolderOf(about: string): string;
export declare function cycleFileOf(record: string): string | null;
export declare const ALERTS_FILE: string;
export declare const ALERTS_HEADER: string;
export interface ApplicationRow {
  folder: string;
  program: string;
  about: string | null;
  closes: string | null;
  fit: number | null;
  value: number | null;
  stage: string;
  decision: string;
  program_folder: boolean;
}
export interface DeadlineNotice {
  key: string;
  keys: string[];
  closes: string;
  band: number;
  folders: string[];
  title: string;
  body: string;
}
export declare function applicationRowsOf(folders: { folder: string; readme: string; outcome?: Record<string, string>[] }[]): ApplicationRow[];
export declare function deadlineAlerts(rows: ApplicationRow[], today: string, told?: Set<string>): DeadlineNotice[];
export declare function toldOf(csv: string): Set<string>;
export declare function ownerUserOf(csv: string): string | null;
export declare function alertLine(notice: DeadlineNotice, opts: { at: string; sent: boolean; by: string }): string;
/** The cycle a record is filed in (docs/capital.md § cycles), or null for a class no rule knows. */
export declare function cycleOf(record: { class: string; at?: string; data?: Record<string, unknown> }): { kind: "rounds" | "stream"; cycle: string; file: string } | null;
/** A record as a cycle file holds it, with its provenance. */
export declare function entryOf(record: Record<string, unknown>, provenance: Record<string, unknown>): Record<string, unknown>;
/** A round's file with `entries` folded in (docs/capital.md § files). */
export declare function foldRound(existing: unknown, entries: readonly Record<string, unknown>[], opts: { faucet: string; cycle: string }): { faucet: string; cycle: string; rule: string; records: Record<string, unknown>[]; events: unknown[] };
