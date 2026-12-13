/**
 * The PDF operations whose panel does more than a form (docs/operations-and-tools.md § pdf), run as the panel runs
 * them, on a real file with the real engine: Compress's preview is the file Apply writes, so the engine compresses
 * once; Header & footer and Bates numbering open on what the file holds and write it back.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "@cantoo/pdf-lib";
import { checkParams, initialParams } from "@commandagi/appkit-ui/operations/define";
import * as E from "./index.ts";
import { pdfOperation, type CompressPreviewed, type PdfEngine, type PdfOperationContext } from "./declarations.ts";

async function twoPages(): Promise<E.Pdf> {
  const doc = await PDFDocument.create();
  for (const words of ["First page", "Second page"]) doc.addPage([612, 792]).drawText(words, { x: 72, y: 700, size: 14 });
  return E.openPdf(await doc.save());
}

/** A context as the editor gives it: the open version, replaced by each step, and the engine's calls counted. */
function editor(pdf: E.Pdf) {
  const calls: Record<string, number> = {};
  const counted = <F extends (...a: never[]) => unknown>(name: string, f: F): F => ((...a: never[]) => ((calls[name] = (calls[name] ?? 0) + 1), f(...a))) as F;
  const written = new Map<string, Uint8Array>();
  const engine = { ...E, compress: counted("compress", E.compress) } as unknown as PdfEngine;
  const ctx: PdfOperationContext = {
    pdf,
    isCode: false,
    stem: "Brief",
    current: 0,
    engine,
    apply: async (_label, change) => void (ctx.pdf = await change(ctx.pdf!)),
    paginate: {
      headerFooter: async (spec) => void (ctx.pdf = spec ? await E.setHeaderFooter(ctx.pdf!, spec) : await E.removePagination(ctx.pdf!, "header-footer")),
      bates: async (spec) => void (ctx.pdf = spec ? (await E.addBates(ctx.pdf!, spec)).pdf : await E.removePagination(ctx.pdf!, "bates")),
    },
    layers: [],
    readFile: async (ref) => written.get(ref) ?? null,
    writeFile: async (ref, bytes) => void written.set(ref, bytes),
    openFile: () => {},
    writeNew: async (bytes, name) => (written.set(name, bytes as Uint8Array), name),
    createTranslator: () => (key) => key,
    notify: () => {},
  };
  return { ctx, calls, written };
}

/** The params a panel applies: its opening values, then what the person set. */
const formOf = (id: string, ctx: PdfOperationContext, set: Record<string, unknown> = {}) => {
  const op = pdfOperation(id)!;
  const { params, issues } = checkParams(op, { ...initialParams(op, ctx), ...set });
  assert.deepEqual(issues, [], `${id}'s form fits`);
  return { op, params };
};

test("Compress: Apply writes the file its preview made, and the engine ran once", async () => {
  const { ctx, calls } = editor(await twoPages());
  const { op, params } = formOf("compress", ctx);
  const previewed = (await op.preview!(params, ctx)) as CompressPreviewed;
  assert.equal(calls.compress, 1);
  assert.equal(previewed.report.after, previewed.pdf.bytes.length, "the preview's size is the previewed file's");
  await op.run(params, ctx, previewed);
  assert.equal(calls.compress, 1, "Apply did not compress again");
  assert.equal(ctx.pdf, previewed.pdf, "the open version is the previewed file");

  // A preview of an earlier version is not written over a later one.
  const later = editor(await twoPages());
  await op.run(params, later.ctx, previewed);
  assert.equal(later.calls.compress, 1, "a preview of another version is not used");
  assert.notEqual(later.ctx.pdf, previewed.pdf);

  // An agent's call has no preview.
  const bare = editor(await twoPages());
  await op.run(params, bare.ctx);
  assert.equal(bare.calls.compress, 1);
});

test("Header & footer: applied from the form, read back as the values the panel opens on, and replaced", async () => {
  const { ctx } = editor(await twoPages());
  const { op, params } = formOf("headerFooter", ctx, { headerLeft: "Brief", footerCenter: "Page {page} of {pages}", pages: "2-" });
  await op.run(params, ctx);
  const held = (await E.paginationOf(ctx.pdf!, "header-footer")) as E.HeaderFooter;
  assert.deepEqual(held, { header: { left: "Brief", pages: "2-" }, footer: { center: "Page {page} of {pages}", pages: "2-" }, file: "Brief.pdf" });
  const opening = E.headerFooterParams(held);
  assert.deepEqual(opening, { headerLeft: "Brief", headerCenter: "", headerRight: "", footerLeft: "", footerCenter: "Page {page} of {pages}", footerRight: "", pages: "2-" });
  assert.deepEqual(formOf("headerFooter", ctx, opening).params, params, "the panel opens on what was applied");

  await assert.rejects(async () => op.run(formOf("headerFooter", ctx).params, ctx), /hf\.needText/, "no text in any slot is refused");
});

test("Bates numbering: the numbers run on into the files chosen after this one", async () => {
  const { ctx, written } = editor(await twoPages());
  written.set("Exhibit.pdf", (await twoPages()).bytes);
  const { op, params } = formOf("bates", ctx, { prefix: "CAGI", start: 7, digits: 4, files: ["Exhibit.pdf"] });
  assert.deepEqual(await op.run(params, ctx), { next: 11 });
  assert.deepEqual(await E.paginationOf(ctx.pdf!, "bates"), { prefix: "CAGI", start: 7, digits: 4, position: "bottom-right" });
  const other = await E.openPdf(written.get("Exhibit.pdf")!);
  assert.deepEqual(await E.paginationOf(other, "bates"), { prefix: "CAGI", start: 9, digits: 4, position: "bottom-right" });
  assert.deepEqual(E.batesParams((await E.paginationOf(ctx.pdf!, "bates")) as E.Bates), { prefix: "CAGI", suffix: "", start: 7, digits: 4, position: "bottom-right" });
});

test("Create a PDF: blank pages of the size asked for, written under the name given", async () => {
  const { ctx, written } = editor(await twoPages());
  const { op, params } = formOf("create", ctx, { size: "a4", count: 3, name: "Notes" });
  assert.deepEqual(await op.run(params, ctx), { ref: "Notes.pdf" });
  const made = await E.openPdf(written.get("Notes.pdf")!);
  assert.equal(made.pageCount, 3);
  await assert.rejects(async () => op.run(formOf("create", ctx, { from: "images" }).params, ctx), /create\.needImages/);
});
