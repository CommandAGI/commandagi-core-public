/** External HTTP payload codec selection for DuckDB import, not filesystem node classification. */
import type { DataFormat } from "../../../types";

/** Pick a file name (→ DuckDB reader) from an explicit format, then the URL extension, then the MIME. */
export function remoteDataFileName(
  url: string,
  format: DataFormat | undefined,
  contentType: string,
): string {
  return `remote.${remoteDataExtension(format, url, contentType)}`;
}

function remoteDataExtension(
  format: DataFormat | undefined,
  url: string,
  contentType: string,
): string {
  if (format && format !== "auto") {
    if (format === "tsv") return "csv";
    if (format === "feather") return "arrow";
    return format;
  }
  const path = (() => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return url.toLowerCase();
    }
  })();
  if (path.endsWith(".parquet")) return "parquet";
  if (path.endsWith(".ndjson") || path.endsWith(".jsonl")) return "ndjson";
  if (path.endsWith(".json")) return "json";
  if (path.endsWith(".csv") || path.endsWith(".tsv")) return "csv";
  if (path.endsWith(".arrow") || path.endsWith(".feather")) return "arrow";
  // Fall back to the MIME type.
  const ct = contentType.toLowerCase();
  if (ct.includes("parquet")) return "parquet";
  if (ct.includes("x-ndjson") || ct.includes("ndjson")) return "ndjson";
  if (ct.includes("json")) return "json";
  if (ct.includes("csv") || ct.includes("tab-separated")) return "csv";
  // Default: treat as CSV (DuckDB's most forgiving reader).
  return "csv";
}
