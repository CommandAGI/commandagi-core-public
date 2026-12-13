/**
 * LAYERS (optional content, ISO 32000-2 §8.11): what the document says about each layer, and edits of them. A layer
 * is an optional content group (OCG); the default configuration (/OCProperties /D) says which are shown when the file
 * opens (/ON, /OFF, /BaseState), which a viewer may not toggle (/Locked) and in what order a panel lists them.
 *
 * Content belongs to a layer in three ways: marked content in a content stream (`/OC /name BDC … EMC`, the name in
 * the resources' /Properties), a form XObject or image with /OC, and an annotation with /OC. An optional content
 * membership dictionary (OCMD) names several layers. Deleting a layer either removes its content with it (marked
 * content, XObjects and annotations that belong only to it) or keeps the content, shown always. Merging a layer into
 * another moves all its content there: every reference to the first names the second.
 *
 * A viewer's layers panel lists the layers as /D /Order says: a tree, where an array after a group is that group's
 * children and an array that starts with a text string is a labelled heading. Radio-button groups (/RBGroups) are sets
 * of layers of which at most one is on: turning one on turns the others off.
 */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import type { Pdf } from "./document.ts";
import { edit, idOf, loadForEdit, refOf, type EditOptions } from "./edit.ts";
import { parseContent, writeContent, type Operation } from "./content.ts";

export interface LayerInfo {
  /** The group's object ("12R"), as Pdf.layers() names it. */
  id: string;
  name: string;
  /** Shown when the file opens (the default configuration). */
  on: boolean;
  /** A viewer may not show or hide it (/Locked). */
  locked: boolean;
  /** The radio-button group it is in (an index of `layerRadioGroups`): at most one of the group is on. */
  radioGroup?: number;
}

/** One row of a layers panel's tree (/Order): a layer with the rows under it, or a labelled heading. */
export type LayerOrderItem = { layer: string; children?: LayerOrderItem[] } | { label: string; children: LayerOrderItem[] };

const ocProps = (doc: PDFDocument) => {
  const oc = doc.catalog.lookup(PDFName.of("OCProperties"));
  return oc instanceof PDFDict ? oc : null;
};
const refsIn = (o: PDFObject | undefined): PDFRef[] => (o instanceof PDFArray ? o.asArray().filter((x): x is PDFRef => x instanceof PDFRef) : []);
const same = (a: PDFRef, b: PDFRef) => a.objectNumber === b.objectNumber && a.generationNumber === b.generationNumber;
const text = (o: PDFObject | undefined) => (o instanceof PDFHexString || (o && "decodeText" in o) ? (o as PDFHexString).decodeText() : "");

/** The layers, in the order the file lists them, with their default state. */
export async function layerInfo(pdf: Pdf): Promise<LayerInfo[]> {
  const doc = await loadForEdit(pdf, false);
  const oc = ocProps(doc);
  if (!oc) return [];
  const d = oc.lookup(PDFName.of("D"));
  const dd = d instanceof PDFDict ? d : null;
  const offBase = (dd?.lookup(PDFName.of("BaseState")) as PDFName | undefined)?.decodeText() === "OFF";
  const on = refsIn(dd?.lookup(PDFName.of("ON"))), off = refsIn(dd?.lookup(PDFName.of("OFF"))), locked = refsIn(dd?.lookup(PDFName.of("Locked")));
  const groups = radioGroupsOf(dd);
  const all = refsIn(oc.lookup(PDFName.of("OCGs")));
  // As a panel lists them: /Order's layers depth first, then those it does not name.
  const listed = orderedRefs(doc, dd?.lookup(PDFName.of("Order"))).filter((r) => all.some((x) => same(x, r)));
  return [...listed, ...all.filter((r) => !listed.some((x) => same(x, r)))].map((r) => {
    const g = doc.context.lookup(r);
    const radio = groups.findIndex((list) => list.some((x) => same(x, r)));
    return {
      id: idOf(r),
      name: g instanceof PDFDict ? text(g.lookup(PDFName.of("Name"))) : idOf(r),
      on: offBase ? on.some((x) => same(x, r)) : !off.some((x) => same(x, r)),
      locked: locked.some((x) => same(x, r)),
      ...(radio >= 0 ? { radioGroup: radio } : {}),
    };
  });
}

const radioGroupsOf = (d: PDFDict | null | undefined): PDFRef[][] => {
  const rb = d?.lookup(PDFName.of("RBGroups"));
  return rb instanceof PDFArray ? rb.asArray().map((g) => refsIn(d!.context.lookup(g) as PDFObject | undefined)) : [];
};

/** The group refs of an /Order tree, depth first, each once. */
function orderedRefs(doc: PDFDocument, order: PDFObject | undefined, depth = 0, out: PDFRef[] = []): PDFRef[] {
  const arr = order instanceof PDFRef ? doc.context.lookup(order) : order;
  if (!(arr instanceof PDFArray) || depth > 32) return out;
  for (const x of arr.asArray()) {
    if (x instanceof PDFRef && doc.context.lookup(x) instanceof PDFArray) orderedRefs(doc, x, depth + 1, out);
    else if (x instanceof PDFRef) {
      if (!out.some((r) => same(r, x))) out.push(x);
    } else if (x instanceof PDFArray) orderedRefs(doc, x, depth + 1, out);
  }
  return out;
}

/** The layers panel's tree as the file says it (/D /Order); with no /Order, every layer in the file's order. */
export async function layerOrder(pdf: Pdf): Promise<LayerOrderItem[]> {
  const doc = await loadForEdit(pdf, false);
  const oc = ocProps(doc);
  if (!oc) return [];
  const d = oc.lookup(PDFName.of("D"));
  const order = d instanceof PDFDict ? d.lookup(PDFName.of("Order")) : undefined;
  if (!(order instanceof PDFArray)) return refsIn(oc.lookup(PDFName.of("OCGs"))).map((r) => ({ layer: idOf(r) }));
  const read = (arr: PDFArray, depth: number): LayerOrderItem[] => {
    const out: LayerOrderItem[] = [];
    const items = arr.asArray().map((x) => (x instanceof PDFRef && doc.context.lookup(x) instanceof PDFArray ? doc.context.lookup(x) : x));
    for (const x of items) {
      if (x instanceof PDFRef) out.push({ layer: idOf(x) });
      else if (x instanceof PDFArray && depth < 32) {
        const first = x.size() ? x.lookup(0) : undefined;
        const labelled = first instanceof PDFHexString || first instanceof PDFString;
        const children = read(labelled ? (doc.context.obj(x.asArray().slice(1) as never) as unknown as PDFArray) : x, depth + 1);
        const prev = out[out.length - 1];
        // An array right after a layer is that layer's children; any other is a heading (empty when unlabelled).
        if (!labelled && prev && "layer" in prev && !prev.children) prev.children = children;
        else out.push({ label: labelled ? text(first) : "", children });
      }
    }
    return out;
  };
  return read(order, 0);
}

function groupOf(doc: PDFDocument, id: string): { ref: PDFRef; dict: PDFDict; oc: PDFDict } {
  const oc = ocProps(doc);
  const ref = refOf(id);
  if (!oc || !refsIn(oc.lookup(PDFName.of("OCGs"))).some((r) => same(r, ref))) throw new Error(`${id} is not a layer of this document`);
  return { ref, dict: doc.context.lookup(ref) as PDFDict, oc };
}

/** The default configuration, made when the file has none. */
function defaults(doc: PDFDocument, oc: PDFDict): PDFDict {
  let d = oc.lookup(PDFName.of("D"));
  if (!(d instanceof PDFDict)) oc.set(PDFName.of("D"), (d = doc.context.obj({})));
  return d as PDFDict;
}

/** Put a ref in (or take it out of) an array entry of a dictionary, made when absent and dropped when empty. */
function listSet(doc: PDFDocument, dict: PDFDict, key: string, ref: PDFRef, present: boolean): void {
  const now = refsIn(dict.lookup(PDFName.of(key))).filter((r) => !same(r, ref));
  if (present) now.push(ref);
  if (now.length) dict.set(PDFName.of(key), doc.context.obj(now));
  else dict.delete(PDFName.of(key));
}

export async function renameLayer(pdf: Pdf, id: string, name: string, opts: EditOptions = {}): Promise<Pdf> {
  if (!name.trim()) throw new Error("a layer needs a name");
  return edit(pdf, (doc) => groupOf(doc, id).dict.set(PDFName.of("Name"), PDFHexString.fromText(name.trim())), { needs: "modifying", ...opts });
}

/** Whether the layer is shown when the file opens. */
export async function setLayerDefault(pdf: Pdf, id: string, on: boolean, opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const { ref, oc } = groupOf(doc, id);
      const d = defaults(doc, oc);
      const offBase = (d.lookup(PDFName.of("BaseState")) as PDFName | undefined)?.decodeText() === "OFF";
      // Said where the base state does not already say it.
      listSet(doc, d, "ON", ref, offBase && on);
      listSet(doc, d, "OFF", ref, !offBase && !on);
      // At most one of a radio-button group is on.
      if (on)
        for (const g of radioGroupsOf(d))
          if (g.some((r) => same(r, ref)))
            for (const other of g.filter((r) => !same(r, ref))) {
              listSet(doc, d, "ON", other, false);
              listSet(doc, d, "OFF", other, !offBase);
            }
    },
    { needs: "modifying", ...opts },
  );
}

export async function lockLayer(pdf: Pdf, id: string, locked: boolean, opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const { ref, oc } = groupOf(doc, id);
      listSet(doc, defaults(doc, oc), "Locked", ref, locked);
    },
    { needs: "modifying", ...opts },
  );
}

/**
 * Write the layers panel's tree (/D /Order). Every layer named is a layer of the file and is named once; a layer left
 * out is not listed by a viewer's panel (it still shows or hides as its state says).
 */
export async function setLayerOrder(pdf: Pdf, order: LayerOrderItem[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const oc = ocProps(doc);
      if (!oc) throw new Error("this document has no layers");
      const seen = new Set<string>();
      const write = (items: LayerOrderItem[], depth: number): PDFObject[] =>
        items.flatMap((it): PDFObject[] => {
          if (depth > 32) throw new Error("the layer order is nested too deep");
          if ("layer" in it) {
            const { ref } = groupOf(doc, it.layer);
            if (seen.has(idOf(ref))) throw new Error(`${it.layer} is named twice in the layer order`);
            seen.add(idOf(ref));
            return it.children?.length ? [ref, doc.context.obj(write(it.children, depth + 1) as never)] : [ref];
          }
          const kids = write(it.children, depth + 1);
          return [doc.context.obj((it.label ? [PDFHexString.fromText(it.label), ...kids] : kids) as never)];
        });
      defaults(doc, oc).set(PDFName.of("Order"), doc.context.obj(write(order, 0) as never));
    },
    { needs: "modifying", ...opts },
  );
}

/**
 * Write the radio-button groups (/D /RBGroups): each a list of two or more layers, at most one of which is on. A
 * group with more than one layer on when the file opens keeps the first of them on (the rest are turned off).
 */
export async function setLayerRadioGroups(pdf: Pdf, groups: string[][], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const oc = ocProps(doc);
      if (!oc) throw new Error("this document has no layers");
      const d = defaults(doc, oc);
      const refs = groups.map((g) => {
        if (new Set(g).size < 2) throw new Error("a radio-button group names two or more layers");
        return g.map((id) => groupOf(doc, id).ref);
      });
      if (refs.length) d.set(PDFName.of("RBGroups"), doc.context.obj(refs.map((g) => doc.context.obj(g)) as never));
      else d.delete(PDFName.of("RBGroups"));
      const offBase = (d.lookup(PDFName.of("BaseState")) as PDFName | undefined)?.decodeText() === "OFF";
      const on = refsIn(d.lookup(PDFName.of("ON"))), off = refsIn(d.lookup(PDFName.of("OFF")));
      const isOn = (r: PDFRef) => (offBase ? on.some((x) => same(x, r)) : !off.some((x) => same(x, r)));
      for (const g of refs)
        for (const r of g.filter(isOn).slice(1)) {
          listSet(doc, d, "ON", r, false);
          listSet(doc, d, "OFF", r, !offBase);
        }
    },
    { needs: "modifying", ...opts },
  );
}

/** What a content pass does with what belongs to a layer: remove it, keep it shown always, or give it another layer. */
type Fate = { kind: "remove" } | { kind: "keep" } | { kind: "move"; to: PDFRef };

/**
 * Whether an /OC value (a group or a membership dictionary) names one of `groups`; and, for an OCMD that names others
 * too, it is changed in place: the groups taken out (keep, remove) or replaced (move), so it still means the rest.
 */
function ocTouches(doc: PDFDocument, oc: PDFObject | undefined, groups: PDFRef[], fate: Fate): "only" | "some" | "none" {
  if (oc instanceof PDFRef && groups.some((g) => same(g, oc))) return "only";
  const d = oc instanceof PDFRef ? doc.context.lookup(oc) : oc;
  if (!(d instanceof PDFDict) || (d.lookup(PDFName.of("Type")) as PDFName | undefined)?.decodeText() !== "OCMD") return "none";
  const raw = d.get(PDFName.of("OCGs"));
  const list = raw instanceof PDFRef && !(doc.context.lookup(raw) instanceof PDFArray) ? [raw] : refsIn(d.lookup(PDFName.of("OCGs")));
  const hit = list.filter((r) => groups.some((g) => same(g, r)));
  if (!hit.length) return "none";
  const rest = list.filter((r) => !hit.includes(r));
  if (!rest.length && fate.kind !== "move") return "only";
  const next = fate.kind === "move" ? [...rest.filter((r) => !same(r, fate.to)), fate.to] : rest;
  d.set(PDFName.of("OCGs"), doc.context.obj(next));
  return "some";
}

function streamBytes(s: PDFStream): Uint8Array {
  return s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents();
}

/**
 * Apply a fate to every piece of content of `groups`: in each page's content and every form XObject it draws (once
 * each), in XObjects' /OC, and in annotations. Returns how many pieces it changed.
 */
export function passLayerContent(doc: PDFDocument, groups: PDFRef[], fate: Fate): number {
  let changed = 0;
  const seen = new Set<PDFObject>();
  // Property names are taken out after the pass: a resources dictionary may serve several pages.
  const stale: [PDFDict, PDFName][] = [];
  const props = (res: PDFDict | undefined) => {
    const p = res?.lookup(PDFName.of("Properties"));
    return p instanceof PDFDict ? p : undefined;
  };
  // Names in a /Properties dictionary that mean (only) these groups.
  const namesIn = (res: PDFDict | undefined): Set<string> => {
    const out = new Set<string>();
    const p = props(res);
    if (p)
      for (const [k, v] of p.entries()) {
        const t = ocTouches(doc, v, groups, fate);
        if (t === "only") {
          if (fate.kind === "move") p.set(k, fate.to);
          else {
            out.add(k.decodeText());
            stale.push([p, k]);
          }
        }
      }
    return out;
  };
  const visitStream = (ops: Operation[], res: PDFDict | undefined): Operation[] | null => {
    const mine = namesIn(res);
    visitXObjects(res);
    if (!mine.size || fate.kind === "move") return null;
    const out: Operation[] = [];
    // Each open BDC/BMC: whether it is one of this layer's (and so is dropped, with or without its content).
    const open: boolean[] = [];
    let dropping = 0;
    let any = false;
    for (const o of ops) {
      if (o.op === "BDC" || o.op === "BMC") {
        const isMine = o.op === "BDC" && o.args[0]?.t === "name" && o.args[0].v === "OC" && o.args[1]?.t === "name" && mine.has(o.args[1].v);
        open.push(isMine);
        if (isMine) {
          any = true;
          if (fate.kind === "remove") dropping++;
          continue;
        }
      } else if (o.op === "EMC") {
        const was = open.pop();
        if (was) {
          if (fate.kind === "remove") dropping--;
          continue;
        }
      }
      if (!dropping) out.push(o);
    }
    if (any) changed++;
    return any ? out : null;
  };
  const visitXObjects = (res: PDFDict | undefined) => {
    const xo = res?.lookup(PDFName.of("XObject"));
    if (!(xo instanceof PDFDict)) return;
    for (const [, ref] of xo.entries()) {
      const x = doc.context.lookup(ref);
      if (!(x instanceof PDFStream) || seen.has(x)) continue;
      seen.add(x);
      const t = ocTouches(doc, x.dict.get(PDFName.of("OC")), groups, fate);
      if (t === "only") {
        changed++;
        if (fate.kind === "move") x.dict.set(PDFName.of("OC"), fate.to);
        else {
          x.dict.delete(PDFName.of("OC"));
          // Removed: it draws nothing wherever it is drawn.
          if (fate.kind === "remove" && ref instanceof PDFRef) {
            const sub = (x.dict.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText();
            if (sub === "Form") doc.context.assign(ref, doc.context.stream(new Uint8Array(0), Object.fromEntries([...x.dict.entries()].filter(([k]) => !["Length", "Filter", "DecodeParms"].includes(k.decodeText())).map(([k, v]) => [k.decodeText(), v])) as never));
            else doc.context.assign(ref, doc.context.stream(new Uint8Array([255]), { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ImageMask: true } as never));
          }
        }
        if (fate.kind === "remove") continue;
      } else if (t === "some") changed++;
      if ((x.dict.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText() !== "Form" || !(ref instanceof PDFRef)) continue;
      const res2 = (x.dict.lookup(PDFName.of("Resources")) as PDFDict | undefined) ?? res;
      const next = visitStream(parseContent(streamBytes(x)), res2);
      if (next) {
        const dict = Object.fromEntries([...x.dict.entries()].filter(([k]) => !["Length", "Filter", "DecodeParms"].includes(k.decodeText())).map(([k, v]) => [k.decodeText(), v]));
        doc.context.assign(ref, doc.context.flateStream(writeContent(next), dict as never));
      }
    }
  };
  for (const page of doc.getPages()) {
    const res = page.node.lookup(PDFName.of("Resources")) as PDFDict | undefined;
    const contents = page.node.lookup(PDFName.of("Contents"));
    const streams = contents instanceof PDFArray ? contents.asArray().map((c) => doc.context.lookup(c)) : contents ? [contents] : [];
    const parts = streams.filter((s): s is PDFStream => s instanceof PDFStream).map(streamBytes);
    const joined = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
    let at = 0;
    for (const p of parts) {
      joined.set(p, at);
      joined[at + p.length] = 10;
      at += p.length + 1;
    }
    const next = visitStream(parseContent(joined), res);
    if (next) page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(writeContent(next))));
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (annots instanceof PDFArray) {
      const keep: PDFObject[] = [];
      for (const a of annots.asArray()) {
        const d = doc.context.lookup(a);
        const t = d instanceof PDFDict ? ocTouches(doc, d.get(PDFName.of("OC")), groups, fate) : "none";
        if (t === "only") {
          changed++;
          if (fate.kind === "remove") continue;
          if (fate.kind === "move") (d as PDFDict).set(PDFName.of("OC"), fate.to);
          else (d as PDFDict).delete(PDFName.of("OC"));
        } else if (t === "some") changed++;
        keep.push(a);
      }
      if (keep.length !== annots.size()) page.node.set(PDFName.of("Annots"), doc.context.obj(keep as never));
    }
  }
  for (const [p, k] of stale) p.delete(k);
  return changed;
}

/** Take groups out of the optional content properties (the list, the default and other configurations, /Order). */
export function dropGroups(doc: PDFDocument, groups: PDFRef[]): void {
  const oc = ocProps(doc);
  if (!oc) return;
  const gone = (r: PDFObject) => r instanceof PDFRef && groups.some((g) => same(g, r));
  const prune = (arr: PDFObject | undefined): PDFObject[] | null => {
    if (!(arr instanceof PDFArray)) return null;
    return arr.asArray().flatMap((x) => {
      if (gone(x)) return [];
      const inner = x instanceof PDFArray ? prune(x) : null;
      // A nested array (a radio group, a panel label's layers) whose layers are all gone goes too.
      return inner ? (inner.length ? [doc.context.obj(inner as never)] : []) : [x];
    });
  };
  const fix = (d: PDFDict, key: string) => {
    const next = prune(d.lookup(PDFName.of(key)));
    if (next) d.set(PDFName.of(key), doc.context.obj(next as never));
  };
  fix(oc, "OCGs");
  const configs = [oc.lookup(PDFName.of("D")), ...((oc.lookup(PDFName.of("Configs")) as PDFArray | undefined)?.asArray().map((c) => doc.context.lookup(c)) ?? [])];
  for (const c of configs) {
    if (!(c instanceof PDFDict)) continue;
    for (const k of ["ON", "OFF", "Locked", "Order", "RBGroups"]) fix(c, k);
    // A radio group of one layer says nothing: what is left of it goes.
    const rb = c.lookup(PDFName.of("RBGroups"));
    if (rb instanceof PDFArray) {
      const kept = rb.asArray().filter((g) => refsIn(g).length >= 2);
      if (kept.length) c.set(PDFName.of("RBGroups"), doc.context.obj(kept));
      else c.delete(PDFName.of("RBGroups"));
    }
  }
  if (!refsIn(oc.lookup(PDFName.of("OCGs"))).length) doc.catalog.delete(PDFName.of("OCProperties"));
}

/** Delete layer: the parameters of its operation. */
export interface DeleteLayerParams {
  /**
   * The layer to delete.
   * @pick layer
   */
  layer: string;
  /**
   * What happens to what the layer holds: it stays on the pages and is shown always, or it is removed from the file.
   * @default "keep"
   */
  content: "keep" | "remove";
}

/** Merge layers: the parameters of its operation. */
export interface MergeLayerParams {
  /**
   * The layer whose content moves. It is deleted.
   * @pick layer
   */
  layer: string;
  /**
   * The layer that takes the content.
   * @pick layer
   */
  into: string;
}

/**
 * Delete a layer. `content: "remove"` removes what belongs only to it (marked content, XObjects, annotations);
 * "keep" leaves that content shown always. A rewrite, so nothing of a removed piece stays in the file.
 */
export async function deleteLayer(pdf: Pdf, id: string, content: "remove" | "keep", opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const { ref } = groupOf(doc, id);
      passLayerContent(doc, [ref], { kind: content });
      dropGroups(doc, [ref]);
    },
    { needs: "modifying", ...opts, mode: "rewrite" },
  );
}

/** Move all of a layer's content to another layer, and delete the first. */
export async function mergeLayer(pdf: Pdf, id: string, into: string, opts: EditOptions = {}): Promise<Pdf> {
  if (id === into) throw new Error("a layer merges into another layer");
  return edit(
    pdf,
    (doc) => {
      const { ref } = groupOf(doc, id);
      const target = groupOf(doc, into).ref;
      passLayerContent(doc, [ref], { kind: "move", to: target });
      dropGroups(doc, [ref]);
    },
    { needs: "modifying", ...opts },
  );
}

/** Put comments on a layer (shown and hidden with it), or take them off (`layer` null). */
export async function setAnnotationLayer(pdf: Pdf, ids: string[], layer: string | null, opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const target = layer ? groupOf(doc, layer).ref : null;
      for (const id of ids) {
        const a = doc.context.lookup(refOf(id));
        if (!(a instanceof PDFDict)) throw new Error(`${id} is not an annotation of this document`);
        if (target) a.set(PDFName.of("OC"), target);
        else a.delete(PDFName.of("OC"));
      }
    },
    { needs: "annotating", ...opts },
  );
}

/** The groups that are off when the file opens (what "hidden layers" means to Remove hidden information). */
export function hiddenGroups(doc: PDFDocument): PDFRef[] {
  const oc = ocProps(doc);
  if (!oc) return [];
  const d = oc.lookup(PDFName.of("D"));
  const all = refsIn(oc.lookup(PDFName.of("OCGs")));
  if (!(d instanceof PDFDict)) return [];
  const on = refsIn(d.lookup(PDFName.of("ON"))), off = refsIn(d.lookup(PDFName.of("OFF")));
  return (d.lookup(PDFName.of("BaseState")) as PDFName | undefined)?.decodeText() === "OFF" ? all.filter((g) => !on.some((x) => same(x, g))) : all.filter((g) => off.some((x) => same(x, g)));
}
