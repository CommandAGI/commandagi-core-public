/**
 * FILL AND SIGN: a drawn, typed or image signature (or initials) placed on a page. It is a picture of a signature,
 * not a certificate signature (./certificate.ts): a stamp annotation (/Name /Signature) whose appearance is the
 * signature, so it can still be moved or removed; `flatten` draws it into the page for good.
 */
import { PDFDict, PDFHexString, PDFName, PDFString } from "@cantoo/pdf-lib";
import type { Pdf, Rect, Rgb } from "./document.ts";
import { editPdf, idOf, type EditOptions } from "./edit.ts";
import { addToPage, appearanceRef, pageAt } from "./annotate.ts";
import { Fonts } from "./unicode.ts";
import { flattenAnnotationsIn } from "./export.ts";

export type SignatureMark =
  | { kind: "drawn"; /** Strokes in the rect's own space, 0..1 from its lower-left corner: x, y, x, y … */ strokes: number[][]; width?: number; color?: Rgb }
  | { kind: "typed"; text: string; style?: "script" | "serif" | "sans"; color?: Rgb }
  | { kind: "image"; bytes: Uint8Array; type: "png" | "jpeg" };

const n = (x: number) => (Math.round(x * 1000) / 1000).toString();

export async function placeSignature(pdf: Pdf, page: number, rect: Rect, mark: SignatureMark, opts: EditOptions & { author?: string; flatten?: boolean } = {}): Promise<{ pdf: Pdf; id: string | null }> {
  const r = await editPdf(
    pdf,
    async (doc) => {
      const p = pageAt(doc, page);
      const [x0, y0, x1, y1] = rect, w = x1 - x0, h = y1 - y0;
      if (!(w > 0 && h > 0)) throw new Error("a signature needs a rect with an area");
      let content = "";
      let resources: Record<string, unknown> | undefined;
      if (mark.kind === "drawn") {
        const c = mark.color ?? [0.05, 0.1, 0.35];
        const lw = mark.width ?? Math.max(1, h / 40);
        const ops = [`${n(c[0])} ${n(c[1])} ${n(c[2])} RG`, `${n(lw)} w 1 J 1 j`];
        for (const s of mark.strokes) {
          if (s.length < 2) continue;
          ops.push(`${n(x0 + s[0]! * w)} ${n(y0 + s[1]! * h)} m`);
          for (let i = 2; i + 1 < s.length; i += 2) ops.push(`${n(x0 + s[i]! * w)} ${n(y0 + s[i + 1]! * h)} l`);
          ops.push("S");
        }
        content = ops.join("\n");
      } else if (mark.kind === "typed") {
        // Script is the italic serif; a script the standard fonts lack is set in Noto (which has no italic).
        const setter = await new Fonts(doc).typeset([mark.text], mark.style === "sans" ? { family: "sans", italic: true } : mark.style === "serif" ? { family: "serif" } : { family: "serif", italic: true }, "Sig");
        let size = h * 0.7;
        const tw = setter.width(mark.text, size);
        if (tw > w * 0.96) size *= (w * 0.96) / tw;
        const c = mark.color ?? [0.05, 0.1, 0.35];
        content = `BT ${n(c[0])} ${n(c[1])} ${n(c[2])} rg ${setter.show(mark.text, size, x0 + (w - setter.width(mark.text, size)) / 2, y0 + (h - size * 0.7) / 2)} ET`;
        resources = { Font: setter.resources };
      } else {
        const img = mark.type === "png" ? await doc.embedPng(mark.bytes) : await doc.embedJpg(mark.bytes);
        const s = Math.min(w / img.width, h / img.height), iw = img.width * s, ih = img.height * s;
        content = `q ${n(iw)} 0 0 ${n(ih)} ${n(x0 + (w - iw) / 2)} ${n(y0 + (h - ih) / 2)} cm /Im0 Do Q`;
        resources = { XObject: { Im0: img.ref } };
      }
      const date = PDFString.fromDate(new Date());
      const dict = doc.context.obj({
        Type: "Annot",
        Subtype: "Stamp",
        Name: "Signature",
        Rect: rect,
        F: 4,
        M: date,
        CreationDate: date,
        P: p.ref,
        ...(opts.author ? { T: PDFHexString.fromText(opts.author) } : {}),
        Contents: PDFHexString.fromText(mark.kind === "typed" ? mark.text : "Signature"),
      });
      dict.set(PDFName.of("AP"), doc.context.obj({ N: appearanceRef(doc, { bbox: rect, content, ...(resources ? { resources } : {}) }) }));
      const ref = doc.context.register(dict);
      addToPage(doc, p, ref);
      if (opts.flatten) {
        flattenAnnotationsIn(doc, (d: PDFDict) => (d === dict ? "draw" : "keep"));
        doc.context.delete(ref);
        return null;
      }
      return idOf(ref);
    },
    { needs: "fillingForms", ...opts },
  );
  return { pdf: r.pdf, id: r.result };
}
