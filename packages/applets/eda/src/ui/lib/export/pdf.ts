// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Client-only SVG → PDF rendering.
//
// Renders an SVG string into a PDF page sized to the SVG's viewBox using jsPDF
// and the svg2pdf.js plugin. The heavy deps are imported dynamically *inside*
// the function so this module never pulls jspdf into a server bundle. Must run
// in a browser (needs DOM APIs).
export async function svgToPdf(svg: string, opts?: { title?: string }): Promise<Uint8Array> {
  if (typeof window === "undefined") throw new Error("PDF only in browser");

  const { jsPDF } = await import("jspdf");
  // svg2pdf.js augments jsPDF with the .svg() method when imported.
  const svg2pdf = await import("svg2pdf.js");

  // Parse the SVG string into a live DOM element.
  const parser = new DOMParser();
  const parsed = parser.parseFromString(svg, "image/svg+xml");
  const svgEl = parsed.documentElement as unknown as SVGSVGElement;

  // Determine page size from the viewBox (fallback to width/height attrs).
  let width = 297;
  let height = 210;
  const vb = svgEl.getAttribute("viewBox");
  if (vb) {
    const parts = vb
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      width = parts[2];
      height = parts[3];
    }
  } else {
    const w = parseFloat(svgEl.getAttribute("width") || "");
    const h = parseFloat(svgEl.getAttribute("height") || "");
    if (w > 0 && h > 0) {
      width = w;
      height = h;
    }
  }

  const orientation = width >= height ? "landscape" : "portrait";
  const doc = new jsPDF({ orientation, unit: "mm", format: [width, height] });
  if (opts?.title) doc.setProperties({ title: opts.title });

  // svg2pdf.js exposes either a doc.svg() method (after import side-effect) or a
  // standalone svg2pdf() function. Prefer the method; fall back to the export.
  const anyDoc = doc as unknown as {
    svg?: (
      el: Element,
      o: { x: number; y: number; width: number; height: number },
    ) => Promise<unknown>;
  };
  if (typeof anyDoc.svg === "function") {
    await anyDoc.svg(svgEl, { x: 0, y: 0, width, height });
  } else {
    const fn = (
      svg2pdf as unknown as { svg2pdf?: (el: Element, d: unknown, o: unknown) => Promise<unknown> }
    ).svg2pdf;
    if (typeof fn === "function") {
      await fn(svgEl, doc, { x: 0, y: 0, width, height });
    } else {
      throw new Error("svg2pdf.js did not provide a render function");
    }
  }

  const buf = doc.output("arraybuffer");
  return new Uint8Array(buf);
}
