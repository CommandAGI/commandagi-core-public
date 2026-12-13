/**
 * THE ENGINE AS A LIST OF OPERATIONS: what an agent (the host's `pdf_edit` tool) or a script sends to edit a PDF in
 * one call. Pages are 1-based here, as a person and an agent count them; everything else is the engine's own shapes
 * (docs/creative-apps.md § pdf: the agent tools). A ref (`src`, `image`) is read by the caller's `read`. A page's own
 * text blocks and images are named by the ids `pdf_read` lists for the version (`t3`, `i0`).
 */
import type { Pdf, Rect, Rgb } from "./document.ts";
import { annotate, deleteAnnotations, reply, updateAnnotation, type AnnotationSpec, type AnnotationChange } from "./annotate.ts";
import { deletePages, insertBlankPage, insertPagesFrom, movePages, reorderPages, rotatePages } from "./organize.ts";
import { addFields, addRadioOptions, fillForm, flattenForm, moveField, removeFields, renameField, setFieldProperties, setTabOrder, type FieldProperties, type FieldValue, type NewField, type TabOrder } from "./forms.ts";
import { removeHidden, type HiddenCategory, type HiddenReport } from "./hidden.ts";
import { lockLayer, renameLayer, setAnnotationLayer, setLayerDefault, setLayerOrder, setLayerRadioGroups, type LayerOrderItem } from "./layers.ts";
import type { ReviewState } from "./annotate.ts";
import { placeSignature } from "./fillsign.ts";
import { redact, type RedactionReport } from "./redact.ts";
import { unprotect } from "./protect.ts";
import { attachFile, removeAttachments, setMetadata, setOutline, setPageLabels, type LabelRange, type MetadataChange } from "./structure.ts";
import { printReady } from "./export.ts";
import { openPdf, type Bookmark } from "./document.ts";
import { addImage, addText, deleteObjects, editText, replaceImage, transformObjects, type Align, type ObjectMove, type TextEdit, type TextReport } from "./objects.ts";
import { removePagination } from "./pagination.ts";
import { removeWatermark } from "./watermark.ts";
import type { Family } from "./unicode.ts";

type OneBasedBookmark = Omit<Bookmark, "page" | "children"> & { page?: number | null; children?: OneBasedBookmark[] };

export type Operation =
  | ({ op: "annotate"; page: number } & AnnotationSpec)
  | { op: "reply"; id: string; text: string; author?: string; state?: ReviewState }
  | ({ op: "update_annotation"; id: string } & AnnotationChange)
  | { op: "delete_annotations"; ids: string[] }
  | { op: "reorder"; order: number[] }
  | { op: "move_pages"; pages: number[]; to: number }
  | { op: "rotate"; pages: number[]; by: number }
  | { op: "delete_pages"; pages: number[] }
  | { op: "insert_blank"; at: number; width?: number; height?: number }
  | { op: "insert_from"; at: number; src: string; pages?: number[]; password?: string }
  | { op: "fill"; values: Record<string, FieldValue> }
  | { op: "add_fields"; fields: NewField[] }
  | { op: "remove_fields"; names: string[] }
  | { op: "add_radio_options"; name: string; options: { value: string; page: number; rect: Rect }[] }
  | { op: "move_field"; name: string; widget?: number; rect: Rect }
  | { op: "rename_field"; name: string; to: string }
  | ({ op: "field_properties"; name: string } & FieldProperties)
  | { op: "tab_order"; page: number; order: TabOrder | string[] }
  | { op: "flatten"; names?: string[] }
  | { op: "place_signature"; page: number; rect: Rect; typed?: string; style?: "script" | "serif" | "sans"; strokes?: number[][]; image?: string; color?: Rgb; flatten?: boolean; author?: string }
  | { op: "redact"; marks: { page: number; rect: Rect }[]; fill?: Rgb | null; overlay?: string; repeats?: boolean }
  | { op: "remove_hidden"; categories: HiddenCategory[] }
  | { op: "rename_layer"; layer: string; name: string }
  | { op: "layer_default"; layer: string; on: boolean }
  | { op: "lock_layer"; layer: string; locked: boolean }
  | { op: "layer_order"; order: LayerOrderItem[] }
  | { op: "layer_radio_groups"; groups: string[][] }
  | { op: "annotation_layer"; ids: string[]; layer: string | null }
  | { op: "unprotect" }
  | { op: "outline"; bookmarks: OneBasedBookmark[] }
  | { op: "labels"; ranges: LabelRange[] }
  | ({ op: "metadata" } & MetadataChange)
  | { op: "attach"; src: string; name?: string; description?: string; mimeType?: string }
  | { op: "remove_attachments"; names: string[] }
  | { op: "print_ready" }
  | ({ op: "edit_text"; page: number; id: string } & TextEdit)
  | { op: "move_objects"; page: number; moves: ObjectMove[] }
  | { op: "delete_objects"; page: number; ids: string[] }
  | { op: "replace_image"; page: number; id: string; image: string }
  | { op: "add_text"; page: number; rect: Rect; text: string; size?: number; color?: Rgb; family?: Family; bold?: boolean; italic?: boolean; align?: Align }
  | { op: "add_image"; page: number; rect: Rect; image: string }
  | { op: "remove_header_footer" }
  | { op: "remove_bates" }
  | { op: "remove_watermark" };

export interface OperationResult {
  op: string;
  /** An annotation made (annotate, reply, place_signature). */
  id?: string;
  redaction?: RedactionReport;
  hidden?: HiddenReport;
  /** The font an edit_text wrote the words in, and whether it is another font than the block's own. */
  text?: TextReport;
}

const zero = (pages: number[]) => pages.map((p) => p - 1);
const kindOf = (name: string): "png" | "jpeg" => (/\.png$/i.test(name) ? "png" : /\.jpe?g$/i.test(name) ? "jpeg" : (() => { throw new Error(`${name} is a PNG or a JPEG`); })());

function bookmarksIn(bs: OneBasedBookmark[]): Bookmark[] {
  return bs.map((b) => ({ ...b, page: typeof b.page === "number" ? b.page - 1 : null, children: bookmarksIn(b.children ?? []) }));
}

/** Apply operations in order; one version per operation, the last returned with what each made. */
export async function applyOperations(pdf: Pdf, ops: Operation[], io: { read(ref: string): Promise<Uint8Array> }): Promise<{ pdf: Pdf; results: OperationResult[] }> {
  const results: OperationResult[] = [];
  for (const [i, o] of ops.entries()) {
    const where = `operation ${i + 1} (${o?.op})`;
    try {
      const r: OperationResult = { op: o.op };
      switch (o.op) {
        case "annotate": {
          const { op: _op, page, ...spec } = o;
          let s = spec as AnnotationSpec & { image?: unknown };
          // A stamp's image is a ref here.
          if (s.type === "stamp" && typeof s.image === "string") s = { ...s, image: { bytes: await io.read(s.image), type: kindOf(s.image) } } as AnnotationSpec;
          const a = await annotate(pdf, page - 1, s as AnnotationSpec);
          pdf = a.pdf;
          r.id = a.id;
          break;
        }
        case "reply": {
          const a = await reply(pdf, o.id, o.text, { ...(o.author ? { author: o.author } : {}), ...(o.state ? { state: o.state } : {}) });
          pdf = a.pdf;
          r.id = a.id;
          break;
        }
        case "update_annotation": {
          const { op: _op, id, ...change } = o;
          pdf = await updateAnnotation(pdf, id, change);
          break;
        }
        case "delete_annotations":
          pdf = await deleteAnnotations(pdf, o.ids);
          break;
        case "reorder":
          pdf = await reorderPages(pdf, zero(o.order));
          break;
        case "move_pages":
          pdf = await movePages(pdf, zero(o.pages), o.to - 1);
          break;
        case "rotate":
          pdf = await rotatePages(pdf, zero(o.pages), o.by);
          break;
        case "delete_pages":
          pdf = await deletePages(pdf, zero(o.pages));
          break;
        case "insert_blank":
          pdf = await insertBlankPage(pdf, o.at - 1, o.width && o.height ? [o.width, o.height] : undefined);
          break;
        case "insert_from": {
          const other = await openPdf(await io.read(o.src), o.password !== undefined ? { password: o.password } : {});
          pdf = await insertPagesFrom(pdf, o.at - 1, other, o.pages ? zero(o.pages) : undefined);
          break;
        }
        case "fill":
          pdf = await fillForm(pdf, o.values);
          break;
        case "add_fields":
          pdf = await addFields(pdf, o.fields.map((f) => (f.type === "radio" ? { ...f, options: f.options.map((x) => ({ ...x, page: x.page - 1 })) } : { ...f, page: f.page - 1 })));
          break;
        case "remove_fields":
          pdf = await removeFields(pdf, o.names);
          break;
        case "add_radio_options":
          pdf = await addRadioOptions(pdf, o.name, o.options.map((x) => ({ ...x, page: x.page - 1 })));
          break;
        case "move_field":
          pdf = await moveField(pdf, o.name, o.widget ?? 0, o.rect);
          break;
        case "rename_field":
          pdf = await renameField(pdf, o.name, o.to);
          break;
        case "field_properties": {
          const { op: _op, name, ...props } = o;
          pdf = await setFieldProperties(pdf, name, props);
          break;
        }
        case "tab_order":
          pdf = await setTabOrder(pdf, o.page - 1, o.order);
          break;
        case "remove_hidden": {
          const a = await removeHidden(pdf, o.categories);
          pdf = a.pdf;
          r.hidden = a.report;
          break;
        }
        case "rename_layer":
          pdf = await renameLayer(pdf, o.layer, o.name);
          break;
        case "layer_default":
          pdf = await setLayerDefault(pdf, o.layer, o.on);
          break;
        case "lock_layer":
          pdf = await lockLayer(pdf, o.layer, o.locked);
          break;
        case "layer_order":
          pdf = await setLayerOrder(pdf, o.order);
          break;
        case "layer_radio_groups":
          pdf = await setLayerRadioGroups(pdf, o.groups);
          break;
        case "annotation_layer":
          pdf = await setAnnotationLayer(pdf, o.ids, o.layer);
          break;
        case "flatten":
          pdf = await flattenForm(pdf, o.names ? { names: o.names } : {});
          break;
        case "place_signature": {
          const mark = typeof o.typed === "string" ? { kind: "typed" as const, text: o.typed, ...(o.style ? { style: o.style } : {}), ...(o.color ? { color: o.color } : {}) } : typeof o.image === "string" ? { kind: "image" as const, bytes: await io.read(o.image), type: kindOf(o.image) } : o.strokes ? { kind: "drawn" as const, strokes: o.strokes, ...(o.color ? { color: o.color } : {}) } : null;
          if (!mark) throw new Error("a signature is typed, strokes or image");
          const a = await placeSignature(pdf, o.page - 1, o.rect, mark, { ...(o.flatten ? { flatten: true } : {}), ...(o.author ? { author: o.author } : {}) });
          pdf = a.pdf;
          if (a.id) r.id = a.id;
          break;
        }
        case "redact": {
          const a = await redact(pdf, o.marks.map((m) => ({ page: m.page - 1, rect: m.rect })), { ...(o.fill !== undefined ? { fill: o.fill } : {}), ...(o.overlay ? { overlayText: o.overlay } : {}), ...(o.repeats ? { repeats: true } : {}) });
          pdf = a.pdf;
          r.redaction = a.report;
          break;
        }
        case "unprotect":
          pdf = await unprotect(pdf);
          break;
        case "outline":
          pdf = await setOutline(pdf, bookmarksIn(o.bookmarks));
          break;
        case "labels":
          pdf = await setPageLabels(pdf, o.ranges.map((x) => ({ ...x, from: x.from - 1 })));
          break;
        case "metadata": {
          const { op: _op, ...change } = o;
          pdf = await setMetadata(pdf, change);
          break;
        }
        case "attach":
          pdf = await attachFile(pdf, { name: o.name ?? o.src.split("/").pop()!, bytes: await io.read(o.src), ...(o.mimeType ? { mimeType: o.mimeType } : {}), ...(o.description ? { description: o.description } : {}) });
          break;
        case "remove_attachments":
          pdf = await removeAttachments(pdf, o.names);
          break;
        case "print_ready":
          pdf = await printReady(pdf);
          break;
        case "edit_text": {
          const { op: _op, page, id, ...change } = o;
          const a = await editText(pdf, page - 1, id, change);
          pdf = a.pdf;
          r.text = a.report;
          break;
        }
        case "move_objects":
          pdf = await transformObjects(pdf, o.page - 1, o.moves);
          break;
        case "delete_objects":
          pdf = await deleteObjects(pdf, o.page - 1, o.ids);
          break;
        case "replace_image":
          pdf = await replaceImage(pdf, o.page - 1, o.id, { bytes: await io.read(o.image), type: kindOf(o.image) });
          break;
        case "add_text": {
          const { op: _op, page, rect, text, ...style } = o;
          pdf = await addText(pdf, page - 1, rect, text, style);
          break;
        }
        case "add_image": {
          const a = await addImage(pdf, o.page - 1, o.rect, { bytes: await io.read(o.image), type: kindOf(o.image) });
          pdf = a.pdf;
          r.id = a.id;
          break;
        }
        case "remove_header_footer":
          pdf = await removePagination(pdf, "header-footer");
          break;
        case "remove_bates":
          pdf = await removePagination(pdf, "bates");
          break;
        case "remove_watermark":
          pdf = await removeWatermark(pdf);
          break;
        default:
          throw new Error(`unknown operation ${(o as { op?: string })?.op}`);
      }
      results.push(r);
    } catch (e) {
      throw new Error(`${where}: ${(e as Error).message}`);
    }
  }
  return { pdf, results };
}
