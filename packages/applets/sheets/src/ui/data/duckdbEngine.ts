// DuckDB-backed QueryEngine — wraps the existing data-workbench `Workbench` (DuckDB-wasm over a Drive
// file: parquet/arrow/csv/json/ndjson/sqlite). This is the `file` source adapter. The heavy wasm loads
// from the CDN exactly as the Data editor does — nothing runs server-side.

import { Workbench, dataKindOf } from "@commandagi/app-data/ui/engine";
import type { QueryEngine, QueryResult, ColumnProfile, TableInfo } from "./QueryEngine";

export class DuckDbEngine implements QueryEngine {
  readonly supportsSql = true;
  constructor(
    private readonly wb: Workbench,
    readonly label: string,
  ) {}

  get defaultTable(): string | null {
    return this.wb.defaultTable;
  }

  static async open(fileName: string, bytes: Uint8Array): Promise<DuckDbEngine> {
    const wb = await Workbench.open(fileName, bytes);
    const k = dataKindOf(fileName);
    const label = k === "sqlite" ? "Database" : k === "unknown" ? "Data" : k.toUpperCase();
    return new DuckDbEngine(wb, label);
  }

  schema(): Promise<TableInfo[]> {
    return this.wb.schema();
  }
  query(sql: string): Promise<QueryResult> {
    return this.wb.query(sql);
  }
  profile(relation: string): Promise<ColumnProfile[]> {
    return this.wb.profile(relation);
  }
  exportResult(sql: string, format: "csv" | "parquet"): Promise<Uint8Array> {
    return this.wb.exportResult(sql, format);
  }
  close(): Promise<void> {
    return this.wb.close();
  }
}
