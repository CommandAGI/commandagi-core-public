/**
 * An SVG drawing as a one-page vector PDF, in the browser.
 *
 * The platform's existing SVG → PDF path — jsPDF plus its svg2pdf.js plugin, the same pair EDA's plot
 * export and the web app already ship — rather than a PDF writer of our own. Both are imported
 * DYNAMICALLY inside the function: they are large, DOM-bound and client-only, and deployments/platform/cloudflare/web-app-worker stubs them
 * out of the server bundle (`next.config.mjs`), so a static import here would drag them into every
 * graph that touches the editor.
 *
 * The page is the SVG's own size: its `width`/`height` in millimetres when the root says `mm` (what
 * graphics' SVG backend writes for a millimetre scene), else its viewBox read as millimetres. A sketch
 * exported this way prints at 1:1.
 */
export async function svgToPdf(svg: string, opts: { title?: string } = {}): Promise<Uint8Array> {
  if (typeof window === "undefined" || typeof DOMParser === "undefined") {
    throw new Error("PDF export needs a browser");
  }
  const { jsPDF } = await import("jspdf");
  // Imported for its side effect: it installs `jsPDF.prototype.svg`.
  await import("svg2pdf.js");

  const el = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
  if (el.nodeName !== "svg")
    throw new Error("PDF export was given something that is not an SVG document");

  const mm = (attr: string | null): number | null => {
    const m = attr ? /^([\d.]+)mm$/.exec(attr.trim()) : null;
    return m ? Number(m[1]) : null;
  };
  const vb = (el.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const width = mm(el.getAttribute("width")) ?? (vb.length === 4 && vb[2]! > 0 ? vb[2]! : 210);
  const height = mm(el.getAttribute("height")) ?? (vb.length === 4 && vb[3]! > 0 ? vb[3]! : 297);

  const doc = new jsPDF({
    orientation: width >= height ? "landscape" : "portrait",
    unit: "mm",
    format: [width, height],
  });
  if (opts.title) doc.setProperties({ title: opts.title });
  const withSvg = doc as unknown as {
    svg?: (
      e: Element,
      o: { x: number; y: number; width: number; height: number },
    ) => Promise<unknown>;
  };
  if (typeof withSvg.svg !== "function")
    throw new Error("svg2pdf.js did not install its renderer on jsPDF");
  await withSvg.svg(el, { x: 0, y: 0, width, height });
  return new Uint8Array(doc.output("arraybuffer"));
}
