"use client";

/**
 * **The measured half of the reference column** — CSVs mounted in an experiment, read as distributions.
 *
 * The Trial pane's right column compares each value against something the reader chose
 * (`StudioReference`), and three of its four kinds need nothing external: a probe's declared band, a Δ
 * against another trial, a z against the cohort. The fourth is the one that can be EVIDENCE — a
 * percentile within real measurements — and it was typed, rendered and never fed: the picker's Measured
 * section showed one disabled row saying no dataset was mounted, forever, because nothing ever mounted
 * one.
 *
 * This is what mounts them. Every `.csv` the experiment names by ref (its Data tab adds them from the library) is
 * read once where it is, its numeric columns parsed, and each column matched to a READOUT ID.
 *
 * ## Matching is deliberately strict, and silence is the honest failure
 *
 * A column joins a dataset only when its header resolves to a readout this studio actually emits —
 * exact id, or the same id with case, spaces, hyphens and underscores normalised away, so `Heart Rate`
 * and `heart_rate` reach `heart-rate` and `HR_bpm` does not reach anything. A column that matches
 * nothing is simply not offered.
 *
 * That last part is the whole design. A percentile computed against the wrong column is worse than no
 * percentile: it is a number with a plausible magnitude, drawn in the same place, with nothing on screen
 * to say it is nonsense. So the studio's own vocabulary is the only key, and a file whose headers do not
 * speak it contributes nothing rather than something arbitrary.
 */
import { useEffect, useRef, useState } from "react";
import type { StudioDataset } from "@commandagi/appkit-ui/studio/Panes";

/**
 * How much of a file is read.
 *
 * A reference distribution is a shape, and a shape is settled long before a million rows. Reading a
 * bounded prefix keeps a mounted dataset from turning an experiment's first paint into a download, and
 * the count is reported with the reference (`n=…`) so a reader always knows what the percentile was
 * computed against rather than assuming it was the whole file.
 */
export const DATASET_ROW_LIMIT = 20_000;

/** Normalise a header or an id to the one form both are compared in. */
function key(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-");
}

/**
 * Parse a CSV into numeric columns, keyed by whatever its header row calls them.
 *
 * Deliberately small: a comma-separated file with a header row, quoted fields respected, non-numeric
 * cells skipped rather than coerced. A cell that is not a number is not a zero — averaging a blank into
 * a distribution would move it, and moving a distribution is exactly the failure this whole column is
 * trying to avoid.
 */
export function parseNumericColumns(
  text: string,
  rowLimit = DATASET_ROW_LIMIT,
): Record<string, number[]> {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) return {};
  const headers = splitCsvLine(lines[0]!);
  const columns: Record<string, number[]> = {};
  for (const header of headers) if (header) columns[header] = [];
  for (let i = 1; i < lines.length && i <= rowLimit; i += 1) {
    const cells = splitCsvLine(lines[i]!);
    headers.forEach((header, c) => {
      if (!header) return;
      const value = Number(cells[c]);
      if (cells[c] !== undefined && cells[c] !== "" && Number.isFinite(value)) {
        columns[header]!.push(value);
      }
    });
  }
  // A column with no numbers in it is a text column, not an empty distribution.
  for (const [header, values] of Object.entries(columns))
    if (!values.length) delete columns[header];
  return columns;
}

/** One CSV line into fields, honouring double quotes (and `""` as an escaped quote inside one). */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(field.trim());
      field = "";
    } else field += ch;
  }
  out.push(field.trim());
  return out;
}

/** Keep only the columns whose header names a readout this studio emits. */
export function matchColumnsToReadouts(
  columns: Record<string, number[]>,
  readoutIds: readonly string[],
): Record<string, number[]> {
  const byKey = new Map(readoutIds.map((id) => [key(id), id]));
  const matched: Record<string, number[]> = {};
  for (const [header, values] of Object.entries(columns)) {
    const id = byKey.get(key(header));
    if (id) matched[id] = values;
  }
  return matched;
}

/**
 * Every `.csv` the experiment names by ref, as reference distributions.
 *
 * Read ONCE per ref: a distribution does not change under a running experiment, and reading it again on every
 * render would make the reference column cost a read per frame.
 */
export function useStudioDatasets(
  refs: readonly string[],
  read: ((ref: string) => Promise<ArrayBuffer | null>) | undefined,
  readoutIds: readonly string[],
): StudioDataset[] {
  const [datasets, setDatasets] = useState<StudioDataset[]>([]);
  // Ids, not the array — the caller rebuilds `readoutIds` every render and its identity is not a change.
  // Joined on a NUL because no readout id can contain one, so two different id sets can never collide
  // into the same key. Written as the escape: a raw NUL in source makes git and grep treat the whole
  // file as binary (`make check-nul-bytes`).
  const idKey = [...readoutIds].sort().join("\u0000");
  const refKey = refs.join("\u0000");
  const seen = useRef(new Map<string, StudioDataset | null>());

  useEffect(() => {
    let alive = true;
    void (async () => {
      const out: StudioDataset[] = [];
      for (const ref of refs.filter((r) => /\.csv$/i.test(r))) {
        let dataset = seen.current.get(ref);
        if (dataset === undefined) {
          const bytes = read ? await read(ref).catch(() => null) : null;
          if (!alive) return;
          const samples = bytes
            ? matchColumnsToReadouts(parseNumericColumns(new TextDecoder().decode(bytes)), readoutIds)
            : {};
          // A file whose headers name nothing this studio emits is not a reference for it. Remembered as
          // null so it is not read again on every pass.
          const label = ref.split("/").pop()!.replace(/\.csv$/i, "");
          dataset = Object.keys(samples).length ? { path: ref, label, samples } : null;
          seen.current.set(ref, dataset);
        }
        if (dataset) out.push(dataset);
      }
      if (alive) setDatasets(out);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refKey, idKey]);

  return datasets;
}
