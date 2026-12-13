/**
 * A DRAWN SHEET AS A FILE: SVG, DXF or PDF, from the one scene (./drawing-render.ts). Pure: text and bytes out,
 * no DOM and no library, so a host with no browser writes the same file.
 *
 * Line weights follow ISO 128-2's 0.5 mm group: visible 0.5, hidden 0.25 dashed, centre 0.18 chain, dimensions and
 * thin lines 0.18, the frame 0.7. Text is a sans-serif at the scene's capital heights.
 *
 *   SVG   millimetres as user units, y down (the scene's y is flipped), one <g> per line kind.
 *   DXF   R12 ASCII, millimetres, y up: POLYLINE, SOLID (arrowheads) and TEXT on a layer per line kind (HATCH for a
 *         section's hatching), with the HIDDEN and CENTER linetypes. R12 has no handles, so any CAD program reads it.
 *   PDF   1.4, a page of the sheet's size for the sheet and each further sheet (`continued`: the rest of a long hole
 *         table), vector lines and Helvetica text (WinAnsi; a character outside it is written "?").
 *
 * An SVG or a DXF holds one sheet: `sheetFile` gives each further sheet as a file of its own (`continued`).
 */
import type { SheetLine, SheetLineKind, SheetScene, SheetText } from "./drawing-render";

const STYLE: Record<SheetLineKind, { width: number; dash?: number[]; layer: string; linetype: string }> = {
  visible: { width: 0.5, layer: "VISIBLE", linetype: "CONTINUOUS" },
  hidden: { width: 0.25, dash: [3, 1.5], layer: "HIDDEN", linetype: "HIDDEN" },
  center: { width: 0.18, dash: [8, 1.5, 1.5, 1.5], layer: "CENTER", linetype: "CENTER" },
  dimension: { width: 0.18, layer: "DIMENSION", linetype: "CONTINUOUS" },
  thin: { width: 0.18, layer: "FRAME", linetype: "CONTINUOUS" },
  hatch: { width: 0.18, layer: "HATCH", linetype: "CONTINUOUS" },
  frame: { width: 0.7, layer: "FRAME", linetype: "CONTINUOUS" },
  arrow: { width: 0, layer: "DIMENSION", linetype: "CONTINUOUS" },
};
/** The order the kinds are drawn in: hidden lines and hatching under visible ones. */
const ORDER: SheetLineKind[] = ["hidden", "hatch", "center", "visible", "thin", "dimension", "arrow", "frame"];

const n = (v: number) => String(Number(v.toFixed(3)));
/**
 * The depth symbol (↧5) in words (× 5 DEEP), for a DXF and a PDF: neither's standard fonts (TXT, Helvetica) have the
 * glyph, and a "?" in a callout is a hole nobody can make. The SVG keeps the symbol.
 */
const inWords = (s: string) => s.replace(/↧([\d.]+)/g, "× $1 DEEP");
const byKind = (scene: SheetScene, kind: SheetLineKind): SheetLine[] => scene.lines.filter((l) => l.kind === kind && l.points.length >= 2);

// ── SVG ─────────────────────────────────────────────────────────────────────────────────────────────────────

const xml = (s: string) => s.replace(/[<>&"]/g, (c) => (c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === "&" ? "&amp;" : "&quot;"));

/** The sheet as an SVG document: its size in millimetres, one user unit per millimetre. */
export function sheetSvg(scene: SheetScene): string {
  const H = scene.height;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${n(scene.width)}mm" height="${n(H)}mm" viewBox="0 0 ${n(scene.width)} ${n(H)}">`, `<rect width="${n(scene.width)}" height="${n(H)}" fill="white"/>`];
  for (const kind of ORDER) {
    const lines = byKind(scene, kind);
    if (!lines.length) continue;
    const s = STYLE[kind];
    out.push(kind === "arrow" ? `<g class="arrow" fill="black" stroke="none">` : `<g class="${kind}" fill="none" stroke="black" stroke-width="${s.width}" stroke-linecap="round" stroke-linejoin="round"${s.dash ? ` stroke-dasharray="${s.dash.join(",")}"` : ""}>`);
    for (const l of lines) {
      const d = l.points.map((p, i) => `${i ? "L" : "M"}${n(p[0])} ${n(H - p[1])}`).join(" ");
      out.push(`<path d="${d}${kind === "arrow" ? " Z" : ""}"/>`);
    }
    out.push("</g>");
  }
  out.push(`<g font-family="Helvetica, Arial, sans-serif" fill="black">`);
  for (const t of scene.texts) {
    const x = n(t.at[0]), y = n(H - t.at[1]);
    // The scene's height is a capital's; a font's size is about 1.4 of its capital height.
    out.push(`<text class="${t.kind}" x="${x}" y="${y}" font-size="${n(t.height * 1.4)}" text-anchor="${t.anchor}"${t.rotate ? ` transform="rotate(${n(-t.rotate)} ${x} ${y})"` : ""}>${xml(t.text)}</text>`);
  }
  out.push("</g>", "</svg>");
  return out.join("\n") + "\n";
}

// ── DXF (R12) ───────────────────────────────────────────────────────────────────────────────────────────────

/** Text as R12 holds it: ASCII, with its codes for the diameter and degree signs and \U+ for the rest. */
const dxfText = (s: string) =>
  [...s].map((c) => (c === "Ø" ? "%%c" : c === "°" ? "%%d" : c === "±" ? "%%p" : c === "×" ? "x" : c.charCodeAt(0) < 128 ? c : `\\U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`)).join("");

/** The sheet as a DXF R12 drawing, in millimetres. */
export function sheetDxf(scene: SheetScene): string {
  const g: (string | number)[] = [];
  const add = (...pairs: (string | number)[]) => void g.push(...pairs);
  add(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1009", 9, "$INSUNITS", 70, 4, 9, "$EXTMIN", 10, 0, 20, 0, 9, "$EXTMAX", 10, n(scene.width), 20, n(scene.height), 0, "ENDSEC");
  add(0, "SECTION", 2, "TABLES");
  add(0, "TABLE", 2, "LTYPE", 70, 3);
  add(0, "LTYPE", 2, "CONTINUOUS", 70, 0, 3, "Solid line", 72, 65, 73, 0, 40, 0);
  add(0, "LTYPE", 2, "HIDDEN", 70, 0, 3, "Hidden __ __ __", 72, 65, 73, 2, 40, 4.5, 49, 3, 49, -1.5);
  add(0, "LTYPE", 2, "CENTER", 70, 0, 3, "Center ____ _ ____", 72, 65, 73, 4, 40, 12.5, 49, 8, 49, -1.5, 49, 1.5, 49, -1.5);
  add(0, "ENDTAB");
  const layers: [string, string, number][] = [["VISIBLE", "CONTINUOUS", 7], ["HIDDEN", "HIDDEN", 8], ["CENTER", "CENTER", 1], ["DIMENSION", "CONTINUOUS", 3], ["HATCH", "CONTINUOUS", 8], ["FRAME", "CONTINUOUS", 7], ["TEXT", "CONTINUOUS", 7]];
  add(0, "TABLE", 2, "LAYER", 70, layers.length);
  for (const [name, linetype, colour] of layers) add(0, "LAYER", 2, name, 70, 0, 62, colour, 6, linetype);
  add(0, "ENDTAB", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES");
  for (const kind of ORDER)
    for (const l of byKind(scene, kind)) {
      const layer = STYLE[kind].layer;
      if (kind === "arrow") {
        const a = l.points[0]!, b = l.points[1]!, c = l.points[2] ?? b;
        add(0, "SOLID", 8, layer, 10, n(a[0]), 20, n(a[1]), 11, n(b[0]), 21, n(b[1]), 12, n(c[0]), 22, n(c[1]), 13, n(c[0]), 23, n(c[1]));
        continue;
      }
      add(0, "POLYLINE", 8, layer, 66, 1, 70, 0);
      for (const p of l.points) add(0, "VERTEX", 8, layer, 10, n(p[0]), 20, n(p[1]));
      add(0, "SEQEND", 8, layer);
    }
  for (const t of scene.texts) {
    const align = t.anchor === "start" ? 0 : t.anchor === "middle" ? 1 : 2;
    add(0, "TEXT", 8, "TEXT", 10, n(t.at[0]), 20, n(t.at[1]), 40, n(t.height), 1, dxfText(inWords(t.text)));
    if (t.rotate) add(50, n(t.rotate));
    // A text that is not left-aligned is placed by its second point.
    if (align) add(72, align, 11, n(t.at[0]), 21, n(t.at[1]));
  }
  add(0, "ENDSEC", 0, "EOF");
  return g.join("\n") + "\n";
}

// ── PDF ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Helvetica's advance widths for the characters 32 … 126, in thousandths of the font size (Adobe's AFM). */
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260,
  334, 584,
];
/** The characters the page's font holds beyond ASCII (WinAnsi), with their widths. */
const WIN_ANSI: Record<string, [number, number]> = { "Ø": [0xd8, 778], "ø": [0xf8, 611], "×": [0xd7, 584], "°": [0xb0, 400], "±": [0xb1, 584], "µ": [0xb5, 556], "·": [0xb7, 278], "—": [0x97, 1000], "–": [0x96, 556], "…": [0x85, 1000] };

function pdfBytes(text: string): { bytes: number[]; width: number } {
  const bytes: number[] = [];
  let width = 0;
  for (const c of text) {
    const code = c.charCodeAt(0);
    if (code >= 32 && code <= 126) {
      bytes.push(code);
      width += HELVETICA[code - 32]!;
    } else if (WIN_ANSI[c]) {
      bytes.push(WIN_ANSI[c]![0]);
      width += WIN_ANSI[c]![1];
    } else {
      bytes.push(63);
      width += 556;
    }
  }
  return { bytes, width };
}

/** The sheet as a PDF file: a page of the sheet's size for it and for each of its further sheets. */
export function sheetPdf(scene: SheetScene): Uint8Array {
  const pt = 72 / 25.4;
  const pages = [scene, ...(scene.continued ?? [])];
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] /Count ${pages.length} >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"];
  pages.forEach((page, i) => {
    const content = pdfContent(page, pt);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(page.width * pt)} ${n(page.height * pt)}] /Contents ${5 + 2 * i} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  // Every character is one byte (the text is WinAnsi codes), so a string's length is its length in the file.
  let file = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(file.length);
    file += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(file.length);
  for (let i = 0; i < file.length; i++) bytes[i] = file.charCodeAt(i) & 0xff;
  return bytes;
}

/** One page's content stream: its lines and its text, in millimetres scaled to points. */
function pdfContent(scene: SheetScene, pt: number): string {
  const c: string[] = [`${n(pt)} 0 0 ${n(pt)} 0 0 cm`, "1 J 1 j"];
  for (const kind of ORDER) {
    const lines = byKind(scene, kind);
    if (!lines.length) continue;
    const s = STYLE[kind];
    if (kind !== "arrow") c.push(`${s.width} w`, `[${(s.dash ?? []).join(" ")}] 0 d`);
    for (const l of lines) c.push(l.points.map((p, i) => `${n(p[0])} ${n(p[1])} ${i ? "l" : "m"}`).join(" ") + (kind === "arrow" ? " h f" : " S"));
  }
  const literal = (t: SheetText) => {
    const { bytes, width } = pdfBytes(inWords(t.text));
    const size = t.height * 1.4;
    const shift = t.anchor === "start" ? 0 : ((width / 1000) * size) / (t.anchor === "middle" ? 2 : 1);
    const a = ((t.rotate ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
    const text = bytes.map((b) => (b === 40 || b === 41 || b === 92 ? `\\${String.fromCharCode(b)}` : String.fromCharCode(b))).join("");
    return `BT /F1 ${n(size)} Tf ${n(cos)} ${n(sin)} ${n(-sin)} ${n(cos)} ${n(t.at[0] - shift * cos)} ${n(t.at[1] - shift * sin)} Tm (${text}) Tj ET`;
  };
  for (const t of scene.texts) c.push(literal(t));
  return c.join("\n");
}

export type SheetFormat = "svg" | "dxf" | "pdf";

/**
 * The sheet as a file of a format: its text (SVG, DXF) or its bytes (PDF), and its media type and extension. An SVG
 * or a DXF of a sheet that goes on has `continued`: the text of each further sheet, a file of its own.
 */
export function sheetFile(scene: SheetScene, format: SheetFormat): { format: SheetFormat; mime: string; extension: string; text?: string; bytes?: Uint8Array; continued?: string[] } {
  const more = (write: (s: SheetScene) => string) => (scene.continued?.length ? { continued: scene.continued.map(write) } : {});
  if (format === "svg") return { format, mime: "image/svg+xml", extension: "svg", text: sheetSvg(scene), ...more(sheetSvg) };
  if (format === "dxf") return { format, mime: "image/vnd.dxf", extension: "dxf", text: sheetDxf(scene), ...more(sheetDxf) };
  if (format === "pdf") return { format, mime: "application/pdf", extension: "pdf", bytes: sheetPdf(scene) };
  throw new Error(`a sheet is written as svg, dxf or pdf, not ${String(format)}`);
}
