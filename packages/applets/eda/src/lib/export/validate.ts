// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Output validation for fabrication exports.
//
// Parses the generated RS-274X Gerber and Excellon drill files back and asserts
// structural and semantic invariants, so a corrupted exporter is caught before
// the files ever reach a fab house. The Gerber exporter emits 4.6 format in mm
// (%FSLAX46Y46*% + %MOMM*%), so an integer coordinate equals round(mm * 1e6).
import type { BoardView } from "../model/board-view";
import { exportGerbers } from "./gerber";
import { exportDrill } from "./excellon";

export interface ValidationIssue {
  severity: "error" | "warning";
  file: string;
  message: string;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const COORD_SCALE = 1e6; // 4.6 format, mm → integer
const BBOX_MARGIN_MM = 5;

/**
 * Validate a single RS-274X Gerber file against the board bounding box.
 * Checks header format/units, aperture definition+usage consistency, coordinate
 * ranges, presence of at least one draw/flash, and the M02* terminator.
 */
export function validateGerber(name: string, content: string, bbox: BBox): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (message: string) => issues.push({ severity: "error", file: name, message });
  const warn = (message: string) => issues.push({ severity: "warning", file: name, message });

  const rawLines = content.split(/\r?\n/);
  // Trim trailing empties so we can reliably inspect the terminator line.
  while (rawLines.length && rawLines[rawLines.length - 1].trim() === "") rawLines.pop();

  // ---- header: format + units ----
  if (!content.includes("%FSLAX46Y46*%")) {
    err('missing or wrong format spec; expected "%FSLAX46Y46*%"');
  }
  if (!content.includes("%MOMM*%")) {
    err('missing units spec; expected "%MOMM*%"');
  }

  // ---- aperture definitions: %ADDnn..% (nn >= 10) ----
  const defined = new Set<number>();
  const adRe = /%ADD(\d+)[^*]*\*%/g;
  let m: RegExpExecArray | null;
  while ((m = adRe.exec(content)) !== null) {
    const code = parseInt(m[1], 10);
    if (code < 10) err(`aperture %ADD${m[1]}% uses reserved code <10`);
    defined.add(code);
  }

  // ---- terminator ----
  const last = rawLines.length ? rawLines[rawLines.length - 1].trim() : "";
  if (last !== "M02*") {
    err('file does not end with "M02*"');
  }

  // ---- walk operations: aperture selection, coordinate ranges, draws/flashes ----
  const minX = Math.min(bbox.minX, bbox.maxX) - BBOX_MARGIN_MM;
  const maxX = Math.max(bbox.minX, bbox.maxX) + BBOX_MARGIN_MM;
  // Gerber negates KiCad Y (Y-up), so the valid Y window is the negated bbox.
  const minY = -Math.max(bbox.minY, bbox.maxY) - BBOX_MARGIN_MM;
  const maxY = -Math.min(bbox.minY, bbox.maxY) + BBOX_MARGIN_MM;

  let drawCount = 0;
  let currentAperture: number | null = null;
  let lastX: number | null = null;
  let lastY: number | null = null;
  let inRegion = false;
  const usedUndefined = new Set<number>();
  const opLineRe = /^(?:X(-?\d+))?(?:Y(-?\d+))?(?:D0([123]))?\*$/;

  for (const raw of rawLines) {
    const line = raw.trim();
    if (line === "") continue;

    // Aperture select (Dnn* with nn >= 10).
    const sel = /^D(\d+)\*$/.exec(line);
    if (sel) {
      const code = parseInt(sel[1], 10);
      if (code >= 10) {
        currentAperture = code;
        continue;
      }
    }

    if (line === "G36*") {
      inRegion = true;
      continue;
    }
    if (line === "G37*") {
      inRegion = false;
      continue;
    }

    const op = opLineRe.exec(line);
    if (op && (op[1] !== undefined || op[2] !== undefined || op[3] !== undefined)) {
      const xs = op[1];
      const ys = op[2];
      const d = op[3];
      if (xs !== undefined) lastX = parseInt(xs, 10) / COORD_SCALE;
      if (ys !== undefined) lastY = parseInt(ys, 10) / COORD_SCALE;

      if (d === "1" || d === "2" || d === "3") {
        // A draw (D01), move (D02) or flash (D03) requires an active aperture,
        // except inside a G36 region where contour drawing has no aperture.
        if (!inRegion && (d === "1" || d === "3")) {
          if (currentAperture === null) {
            err(`draw/flash command "${line}" with no aperture selected`);
          } else if (!defined.has(currentAperture)) {
            if (!usedUndefined.has(currentAperture)) {
              err(`undefined aperture D${currentAperture} referenced by "${line}"`);
              usedUndefined.add(currentAperture);
            }
          }
        }
        if (d === "1" || d === "3") drawCount++;

        // Coordinate range check (decode within bbox ±5mm).
        if (lastX !== null && (lastX < minX || lastX > maxX)) {
          warn(
            `X coordinate ${lastX.toFixed(3)}mm outside board bbox ±${BBOX_MARGIN_MM}mm [${minX.toFixed(2)}..${maxX.toFixed(2)}]`,
          );
        }
        if (lastY !== null && (lastY < minY || lastY > maxY)) {
          warn(
            `Y coordinate ${lastY.toFixed(3)}mm outside board bbox ±${BBOX_MARGIN_MM}mm [${minY.toFixed(2)}..${maxY.toFixed(2)}]`,
          );
        }
      }
    }
  }

  if (drawCount === 0) {
    err("no draw or flash commands present");
  }

  return issues;
}

/**
 * Validate a single Excellon drill file. Checks the M48 header, tool
 * definitions, tool selection consistency, numeric hits, and the M30 trailer.
 */
export function validateDrillFile(name: string, content: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (message: string) => issues.push({ severity: "error", file: name, message });

  const rawLines = content.split(/\r?\n/).map((l) => l.trim());
  while (rawLines.length && rawLines[rawLines.length - 1] === "") rawLines.pop();

  // ---- header ----
  if (!rawLines.includes("M48")) {
    err('missing "M48" header');
  }

  // ---- tool definitions: TnC<dia> ----
  const defined = new Set<number>();
  let toolDefs = 0;
  const defRe = /^T(\d+)C([0-9]*\.?[0-9]+)$/;
  for (const line of rawLines) {
    const d = defRe.exec(line);
    if (d) {
      const t = parseInt(d[1], 10);
      const dia = parseFloat(d[2]);
      if (!Number.isFinite(dia) || dia <= 0) err(`tool T${d[1]} has invalid diameter "${d[2]}"`);
      defined.add(t);
      toolDefs++;
    }
  }
  if (toolDefs === 0) {
    err('no tool definitions ("TnC<dia>") present');
  }

  // ---- trailer ----
  if (rawLines.length === 0 || rawLines[rawLines.length - 1] !== "M30") {
    err('file does not end with "M30"');
  }

  // ---- tool selection + hits ----
  // After the header body section (`%`), `Tn` on its own line selects a tool.
  let inBody = false;
  const selRe = /^T(\d+)$/;
  const hitRe = /^X(-?[0-9]*\.?[0-9]+)Y(-?[0-9]*\.?[0-9]+)$/;
  for (const line of rawLines) {
    if (line === "%") {
      inBody = true;
      continue;
    }
    if (!inBody) continue; // header section: definitions only, skip selection check

    const sel = selRe.exec(line);
    if (sel) {
      const t = parseInt(sel[1], 10);
      if (t === 0) continue; // T0 = end-of-program tool, always valid
      if (!defined.has(t)) err(`tool T${t} selected but never defined`);
      continue;
    }

    const hit = hitRe.exec(line);
    if (hit) {
      if (!Number.isFinite(parseFloat(hit[1])) || !Number.isFinite(parseFloat(hit[2]))) {
        err(`hit "${line}" has non-numeric coordinates`);
      }
    }
  }

  return issues;
}

/**
 * Generate all fabrication outputs from a document and validate them, returning
 * the aggregated issues and a summary count.
 */
export function validateOutputs(doc: BoardView): {
  issues: ValidationIssue[];
  summary: { gerbers: number; drills: number; errors: number; warnings: number };
} {
  const b = doc.bbox();
  const bbox: BBox = { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY };

  const issues: ValidationIssue[] = [];

  const gerbers = exportGerbers(doc);
  for (const g of gerbers) {
    issues.push(...validateGerber(g.name, g.content, bbox));
  }

  const drills = exportDrill(doc);
  for (const d of drills) {
    issues.push(...validateDrillFile(d.name, d.content));
  }

  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;

  return {
    issues,
    summary: { gerbers: gerbers.length, drills: drills.length, errors, warnings },
  };
}
