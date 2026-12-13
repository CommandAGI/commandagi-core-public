/**
 * THE DOCUMENT'S STRUCTURE: bookmarks (the outline, ISO 32000-2 §12.3.3), page labels (§12.4.2), metadata (the
 * Info dictionary, and the XMP packet when the file has one) and attachments (embedded files, §7.11.4).
 */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRawStream, PDFRef, PDFString, decodePDFRawStream, type PDFDocument } from "@cantoo/pdf-lib";
import type { Bookmark, Pdf } from "./document.ts";
import { edit, type EditOptions } from "./edit.ts";
import { pageRefs } from "./organize.ts";

/** Write `bookmarks` as the document's outline (an empty list removes it). Pages are 0-based. */
export function writeOutline(doc: PDFDocument, bookmarks: Bookmark[]): void {
  if (!bookmarks.length) {
    doc.catalog.delete(PDFName.of("Outlines"));
    return;
  }
  const pages = pageRefs(doc);
  const rootRef = doc.context.nextRef();
  const build = (items: Bookmark[], parent: PDFRef): { first: PDFRef; last: PDFRef; count: number } => {
    const refs = items.map(() => doc.context.nextRef());
    let visible = 0;
    items.forEach((b, i) => {
      const dict: Record<string, unknown> = { Title: PDFHexString.fromText(b.title), Parent: parent };
      if (i > 0) dict.Prev = refs[i - 1];
      if (i + 1 < items.length) dict.Next = refs[i + 1];
      if (b.page !== null && b.page !== undefined) {
        const page = pages[b.page];
        if (!page) throw new RangeError(`bookmark "${b.title}" points at page ${b.page + 1}, which is not in this document`);
        dict.Dest = b.top !== undefined && b.top !== null ? [page, "XYZ", PDFNull, b.top, PDFNull] : [page, "Fit"];
      } else if (b.url) dict.A = { S: "URI", URI: PDFString.of(b.url) };
      if (b.color) dict.C = b.color;
      if (b.bold || b.italic) dict.F = (b.italic ? 1 : 0) | (b.bold ? 2 : 0);
      if (b.children.length) {
        const kids = build(b.children, refs[i]!);
        dict.First = kids.first;
        dict.Last = kids.last;
        // Positive: shown open with its children; negative: closed.
        dict.Count = b.open ? kids.count : -kids.count;
        if (b.open) visible += kids.count;
      }
      visible++;
      doc.context.assign(refs[i]!, doc.context.obj(dict as never));
    });
    return { first: refs[0]!, last: refs[refs.length - 1]!, count: visible };
  };
  const top = build(bookmarks, rootRef);
  doc.context.assign(rootRef, doc.context.obj({ Type: "Outlines", First: top.first, Last: top.last, Count: top.count }));
  doc.catalog.set(PDFName.of("Outlines"), rootRef);
}

/** Replace the bookmarks. */
export async function setOutline(pdf: Pdf, bookmarks: Bookmark[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(pdf, (doc) => writeOutline(doc, bookmarks), { needs: "documentAssembly", ...opts });
}

/** A run of page labels from page `from` (0-based) on: a style, a prefix, and the number the run starts at. */
export interface LabelRange {
  from: number;
  /** D 1 2 3, r i ii iii, R I II III, a a b c, A A B C; none: only the prefix. */
  style?: "D" | "r" | "R" | "a" | "A";
  prefix?: string;
  start?: number;
}

export async function setPageLabels(pdf: Pdf, ranges: LabelRange[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      if (!ranges.length) {
        doc.catalog.delete(PDFName.of("PageLabels"));
        return;
      }
      const sorted = [...ranges].sort((a, b) => a.from - b.from);
      if (sorted[0]!.from !== 0) throw new Error("page labels start at the first page (a range from page 1)");
      const nums: unknown[] = [];
      for (const r of sorted) {
        if (r.from >= pdf.pageCount) throw new RangeError(`a label range from page ${r.from + 1}: the document has ${pdf.pageCount}`);
        nums.push(r.from, { ...(r.style ? { S: r.style } : {}), ...(r.prefix ? { P: PDFHexString.fromText(r.prefix) } : {}), ...(r.start && r.start !== 1 ? { St: r.start } : {}) });
      }
      doc.catalog.set(PDFName.of("PageLabels"), doc.context.obj({ Nums: nums } as never));
    },
    { needs: "modifying", ...opts },
  );
}

export interface MetadataChange {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
}

const XMP_FIELDS: [keyof MetadataChange, RegExp, (v: string) => string][] = [
  ["title", /<dc:title>[\s\S]*?<\/dc:title>/, (v) => `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xml(v)}</rdf:li></rdf:Alt></dc:title>`],
  ["author", /<dc:creator>[\s\S]*?<\/dc:creator>/, (v) => `<dc:creator><rdf:Seq><rdf:li>${xml(v)}</rdf:li></rdf:Seq></dc:creator>`],
  ["subject", /<dc:description>[\s\S]*?<\/dc:description>/, (v) => `<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xml(v)}</rdf:li></rdf:Alt></dc:description>`],
  ["keywords", /<pdf:Keywords>[\s\S]*?<\/pdf:Keywords>/, (v) => `<pdf:Keywords>${xml(v)}</pdf:Keywords>`],
  ["producer", /<pdf:Producer>[\s\S]*?<\/pdf:Producer>/, (v) => `<pdf:Producer>${xml(v)}</pdf:Producer>`],
  ["creator", /<xmp:CreatorTool>[\s\S]*?<\/xmp:CreatorTool>/, (v) => `<xmp:CreatorTool>${xml(v)}</xmp:CreatorTool>`],
];
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Change the document's metadata. The Info dictionary gets each field; an XMP packet the file has gets the same
 * values where it already states them, so the two never disagree (a field only one of them states is written there).
 */
export async function setMetadata(pdf: Pdf, change: MetadataChange, opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      if (change.title !== undefined) doc.setTitle(change.title);
      if (change.author !== undefined) doc.setAuthor(change.author);
      if (change.subject !== undefined) doc.setSubject(change.subject);
      if (change.keywords !== undefined) doc.setKeywords(change.keywords.split(/\s*[;,]\s*/).filter(Boolean));
      if (change.creator !== undefined) doc.setCreator(change.creator);
      if (change.producer !== undefined) doc.setProducer(change.producer);
      // pdf-lib writes keywords joined by spaces; the Info dictionary keeps them as given.
      if (change.keywords !== undefined) {
        const info = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict;
        info.set(PDFName.of("Keywords"), PDFHexString.fromText(change.keywords));
      }
      const metaRef = doc.catalog.get(PDFName.of("Metadata"));
      const meta = metaRef instanceof PDFRef ? doc.context.lookup(metaRef) : undefined;
      if (meta instanceof PDFRawStream && metaRef instanceof PDFRef) {
        let text = new TextDecoder().decode(decodePDFRawStream(meta).decode());
        for (const [key, re, make] of XMP_FIELDS) if (change[key] !== undefined && re.test(text)) text = text.replace(re, make(change[key]!));
        text = text.replace(/<xmp:ModifyDate>[\s\S]*?<\/xmp:ModifyDate>/, `<xmp:ModifyDate>${new Date().toISOString()}</xmp:ModifyDate>`);
        doc.context.assign(metaRef, doc.context.stream(new TextEncoder().encode(text), { Type: "Metadata", Subtype: "XML" }));
      }
    },
    { needs: "modifying", ...opts },
  );
}

/** Embed a file (it shows in the attachments panel). */
export async function attachFile(pdf: Pdf, file: { name: string; bytes: Uint8Array; mimeType?: string; description?: string }, opts: EditOptions = {}): Promise<Pdf> {
  return edit(pdf, (doc) => doc.attach(file.bytes, file.name, { mimeType: file.mimeType ?? "application/octet-stream", ...(file.description ? { description: file.description } : {}), creationDate: new Date(), modificationDate: new Date() }), { needs: "modifying", ...opts });
}

/** Remove embedded files by name. A rewrite: a removed attachment's bytes leave the file. */
export async function removeAttachments(pdf: Pdf, names: string[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const namesDict = doc.catalog.lookup(PDFName.of("Names"));
      const ef = namesDict instanceof PDFDict ? namesDict.lookup(PDFName.of("EmbeddedFiles")) : undefined;
      if (!(ef instanceof PDFDict)) throw new Error("the document has no attachments");
      let removed = 0;
      const prune = (node: PDFDict) => {
        const arr = node.lookup(PDFName.of("Names"));
        if (arr instanceof PDFArray) {
          const keep: unknown[] = [];
          for (let i = 0; i + 1 < arr.size(); i += 2) {
            const key = arr.lookup(i) as PDFString | PDFHexString;
            const spec = arr.lookup(i + 1);
            const fname = spec instanceof PDFDict ? ((spec.lookup(PDFName.of("UF")) ?? spec.lookup(PDFName.of("F"))) as PDFString | PDFHexString | undefined)?.decodeText() : undefined;
            if (names.includes(key.decodeText()) || (fname && names.includes(fname))) removed++;
            else keep.push(arr.get(i), arr.get(i + 1));
          }
          node.set(PDFName.of("Names"), doc.context.obj(keep as never));
        }
        const kids = node.lookup(PDFName.of("Kids"));
        if (kids instanceof PDFArray) for (const k of kids.asArray()) prune(doc.context.lookup(k) as PDFDict);
      };
      prune(ef);
      if (!removed) throw new Error(`no attachment is named ${names.join(", ")}`);
      // The file's /AF list (PDF 2.0) names attachments too.
      const af = doc.catalog.lookup(PDFName.of("AF"));
      if (af instanceof PDFArray) doc.catalog.delete(PDFName.of("AF"));
    },
    { needs: "modifying", ...opts, mode: "rewrite" },
  );
}

export { PDFNumber };
