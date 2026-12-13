/**
 * FORMS (AcroForm, ISO 32000-2 §12.7): fill fields, prepare a form (add text, checkbox, radio, dropdown, list and
 * signature fields), and flatten (each field's appearance drawn into its page, the field removed). A filled value
 * gets an appearance drawn with Helvetica, so every viewer shows the same text.
 */
import { PDFArray, PDFCheckBox, PDFDict, PDFDropdown, PDFHexString, PDFName, PDFOptionList, PDFRadioGroup, PDFRef, PDFTextField, StandardFonts, rgb, type PDFDocument, type PDFField, type PDFObject } from "@cantoo/pdf-lib";
import type { Pdf, Rect } from "./document.ts";
import { edit, loadForEdit, type EditOptions } from "./edit.ts";
import { Fonts, standardWrites } from "./unicode.ts";

export type FieldValue = string | boolean | string[];

/** Set field values by name: text → text, checkbox → true/false, radio and dropdown → an option, list → options. */
export async function fillForm(pdf: Pdf, values: Record<string, FieldValue>, opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    async (doc) => {
      const form = doc.getForm();
      for (const [name, value] of Object.entries(values)) setField(form.getField(name), name, value);
      await drawValues(doc, form.getFields().filter((f) => Object.hasOwn(values, f.getName())));
      form.updateFieldAppearances(await doc.embedFont(StandardFonts.Helvetica));
    },
    { needs: "fillingForms", ...opts },
  );
}

function setField(field: PDFField, name: string, value: FieldValue): void {
  if (field instanceof PDFTextField) {
    if (typeof value !== "string") throw new Error(`${name} is a text field: its value is text`);
    field.setText(value);
  } else if (field instanceof PDFCheckBox) {
    if (typeof value !== "boolean") throw new Error(`${name} is a checkbox: its value is true or false`);
    if (value) field.check();
    else field.uncheck();
  } else if (field instanceof PDFRadioGroup) {
    if (typeof value !== "string") throw new Error(`${name} is a radio group: its value is one of ${field.getOptions().join(", ")}`);
    field.select(value);
  } else if (field instanceof PDFDropdown) {
    if (typeof value !== "string") throw new Error(`${name} is a dropdown: its value is one of ${field.getOptions().join(", ")}`);
    field.select(value);
  } else if (field instanceof PDFOptionList) {
    const list = Array.isArray(value) ? value : typeof value === "string" ? [value] : null;
    if (!list) throw new Error(`${name} is a list: its value is a list of its options`);
    field.select(list);
  } else throw new Error(`${name} is a ${field.constructor.name.replace(/^PDF/, "").toLowerCase()}, which takes no value`);
}

/**
 * Values the standard fonts cannot write get their appearance drawn in a Noto face that has every glyph (the rest
 * are drawn in Helvetica by the caller): so a name in Japanese or Arabic shows in every viewer.
 */
async function drawValues(doc: PDFDocument, fields: PDFField[]): Promise<void> {
  const fonts = new Fonts(doc);
  for (const f of fields) {
    const text = f instanceof PDFTextField ? f.getText() ?? "" : f instanceof PDFDropdown || f instanceof PDFOptionList ? [...f.getSelected(), ...(f instanceof PDFOptionList || f instanceof PDFDropdown ? f.getOptions() : [])].join(" ") : "";
    if (!text || standardWrites(text)) continue;
    const font = await fonts.single(text);
    (f as PDFTextField).updateAppearances(font);
  }
}

/** What every field may say besides its kind: shown on hover, filled only by the file's author, needed before sending. */
interface FieldCommon {
  required?: boolean;
  readOnly?: boolean;
  tooltip?: string;
}
export type NewField =
  | ({ type: "text"; name: string; page: number; rect: Rect; value?: string; default?: string; multiline?: boolean; maxLength?: number; fontSize?: number } & FieldCommon)
  | ({ type: "checkbox"; name: string; page: number; rect: Rect; checked?: boolean } & FieldCommon)
  | ({ type: "radio"; name: string; /** One button per option: its page and rect. */ options: { value: string; page: number; rect: Rect }[]; value?: string; default?: string } & FieldCommon)
  | ({ type: "dropdown" | "list"; name: string; page: number; rect: Rect; options: string[]; value?: string; default?: string; editable?: boolean } & FieldCommon)
  | ({ type: "signature"; name: string; page: number; rect: Rect } & Omit<FieldCommon, "required">);

const box = ([x0, y0, x1, y1]: Rect) => ({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
const LOOK = { borderColor: rgb(0.45, 0.5, 0.6), borderWidth: 1, backgroundColor: rgb(0.93, 0.95, 1) };

/** Add one field to a document being edited. */
export async function addFieldTo(doc: PDFDocument, f: NewField): Promise<void> {
  const form = doc.getForm();
  if (form.getFieldMaybe(f.name)) throw new Error(`the form already has a field named ${f.name}`);
  const page = (i: number) => {
    const p = doc.getPages()[i];
    if (!p) throw new RangeError(`page ${i + 1} is not in this document`);
    return p;
  };
  const font = await doc.embedFont(StandardFonts.Helvetica);
  switch (f.type) {
    case "text": {
      const t = form.createTextField(f.name);
      if (f.multiline) t.enableMultiline();
      if (f.maxLength) t.setMaxLength(f.maxLength);
      if (f.value) t.setText(f.value);
      t.addToPage(page(f.page), { ...box(f.rect), ...LOOK, font });
      if (f.fontSize) t.setFontSize(f.fontSize);
      if (f.required) t.enableRequired();
      break;
    }
    case "checkbox": {
      const c = form.createCheckBox(f.name);
      c.addToPage(page(f.page), { ...box(f.rect), ...LOOK });
      if (f.checked) c.check();
      if (f.required) c.enableRequired();
      break;
    }
    case "radio": {
      if (!f.options.length) throw new Error(`radio group ${f.name} needs at least one option`);
      const r = form.createRadioGroup(f.name);
      for (const o of f.options) r.addOptionToPage(o.value, page(o.page), { ...box(o.rect), ...LOOK });
      if (f.value) r.select(f.value);
      if (f.required) r.enableRequired();
      break;
    }
    case "dropdown":
    case "list": {
      const d = f.type === "dropdown" ? form.createDropdown(f.name) : form.createOptionList(f.name);
      d.setOptions(f.options);
      if (f.value) d.select(f.value);
      if (f.type === "dropdown" && f.editable) (d as PDFDropdown).enableEditing();
      d.addToPage(page(f.page), { ...box(f.rect), ...LOOK, font });
      if (f.required) d.enableRequired();
      break;
    }
    case "signature": {
      // pdf-lib makes no signature fields: one field merged with its widget (§12.7.5.5).
      const p = page(f.page);
      const [x0, y0, x1, y1] = f.rect;
      // An empty signature field shows as a light box with a line to sign on.
      const look = doc.context.register(doc.context.stream(`0.93 0.95 1 rg 0.45 0.5 0.6 RG 1 w ${x0 + 0.5} ${y0 + 0.5} ${x1 - x0 - 1} ${y1 - y0 - 1} re B ${x0 + 6} ${y0 + (y1 - y0) * 0.3} m ${x1 - 6} ${y0 + (y1 - y0) * 0.3} l S`, { Type: "XObject", Subtype: "Form", BBox: f.rect }));
      const widget = doc.context.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFHexString.fromText(f.name), Rect: f.rect, F: 4, P: p.ref, MK: { BC: [0.45, 0.5, 0.6], BG: [0.93, 0.95, 1] }, AP: { N: look } });
      const ref = doc.context.register(widget);
      const annots = p.node.lookup(PDFName.of("Annots"));
      if (annots instanceof PDFArray) annots.push(ref);
      else p.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
      form.acroForm.addField(ref);
      break;
    }
  }
  const { readOnly, tooltip } = f;
  const dflt = "default" in f ? f.default : undefined;
  if (readOnly || tooltip || dflt) setPropertiesOf(doc, f.name, { ...(readOnly ? { readOnly } : {}), ...(tooltip ? { tooltip } : {}), ...(dflt ? { default: dflt } : {}) });
  await drawValues(doc, [form.getField(f.name)]);
  form.updateFieldAppearances(font);
}

export async function addFields(pdf: Pdf, fields: NewField[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    async (doc) => {
      for (const f of fields) await addFieldTo(doc, f);
    },
    { needs: "modifying", ...opts },
  );
}

/**
 * Move or resize one widget of a field on its page (a radio group's widget is one button), the rect in page space.
 * The widget's appearance is drawn again at its new box, so a filled value reflows in it.
 */
export async function moveField(pdf: Pdf, name: string, widget: number, rect: Rect, opts: EditOptions = {}): Promise<Pdf> {
  if (!(rect[2] - rect[0] >= 4 && rect[3] - rect[1] >= 4)) throw new Error("a field's box is at least 4 points wide and high");
  return edit(
    pdf,
    async (doc) => {
      const form = doc.getForm();
      const field = form.getField(name);
      const widgets = field.acroField.getWidgets();
      const w = widgets[widget];
      if (!w) throw new RangeError(widgets.length === 1 ? `${name} has one widget, not widget ${widget}` : `${name} has ${widgets.length} widgets, not widget ${widget}`);
      w.dict.set(PDFName.of("Rect"), doc.context.obj(rect));
      const font = await doc.embedFont(StandardFonts.Helvetica);
      field.defaultUpdateAppearances(font);
      await drawValues(doc, [field]);
      form.updateFieldAppearances(font);
    },
    { needs: "modifying", ...opts },
  );
}

/** Remove fields by name (with their widgets). */
export async function removeFields(pdf: Pdf, names: string[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const form = doc.getForm();
      for (const n of names) form.removeField(form.getField(n));
    },
    { needs: "modifying", ...opts },
  );
}

/**
 * Flatten the form: each field's current appearance becomes part of its page, and the fields are gone. Signed
 * signature fields are kept (flattening one would break what it signed); `names` flattens only those fields.
 */
export async function flattenForm(pdf: Pdf, opts: EditOptions & { names?: string[] } = {}): Promise<Pdf> {
  return edit(
    pdf,
    async (doc) => {
      const form = doc.getForm();
      form.updateFieldAppearances(await doc.embedFont(StandardFonts.Helvetica));
      const signed = form.getFields().filter((f) => f.acroField.dict.lookup(PDFName.of("FT"))?.toString() === "/Sig" && f.acroField.dict.get(PDFName.of("V")));
      const keep = new Set(signed.map((f) => f.getName()));
      if (opts.names) for (const f of form.getFields()) if (!opts.names.includes(f.getName())) keep.add(f.getName());
      if (!keep.size) {
        form.flatten({ updateFieldAppearances: false });
        return;
      }
      // pdf-lib flattens every field; the kept ones are taken out first and put back after.
      const acro = form.acroForm.dict;
      const fields = acro.lookup(PDFName.of("Fields")) as PDFArray;
      const kept = form.getFields().filter((f) => keep.has(f.getName()));
      const keptRefs = kept.map((f) => f.ref);
      const widgetsOf = (f: PDFField) => f.acroField.getWidgets().map((w) => doc.context.getObjectRef(w.dict)).filter((r): r is PDFRef => !!r);
      const keptWidgets = new Map(kept.map((f) => [f.ref, widgetsOf(f)]));
      const pagesWith = new Map<PDFRef, PDFRef[]>();
      for (const p of doc.getPages()) {
        const annots = p.node.lookup(PDFName.of("Annots"));
        if (annots instanceof PDFArray) pagesWith.set(p.ref, annots.asArray().filter((a): a is PDFRef => a instanceof PDFRef));
      }
      fields.asArray().forEach((r, i) => void (keptRefs.some((k) => k === r) && fields.set(i, doc.context.obj(0))));
      for (let i = fields.size() - 1; i >= 0; i--) if (!(fields.get(i) instanceof PDFRef)) fields.remove(i);
      form.flatten({ updateFieldAppearances: false });
      const after = (doc.catalog.lookup(PDFName.of("AcroForm")) as PDFDict | undefined) ?? acro;
      let list = after.lookup(PDFName.of("Fields"));
      if (!(list instanceof PDFArray)) after.set(PDFName.of("Fields"), (list = doc.context.obj([])));
      for (const r of keptRefs) (list as PDFArray).push(r);
      if (!doc.catalog.get(PDFName.of("AcroForm"))) doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(after));
      for (const [pageRef, annots] of pagesWith) {
        const page = doc.getPages().find((p) => p.ref === pageRef)!;
        const now = page.node.lookup(PDFName.of("Annots"));
        const back = annots.filter((a) => [...keptWidgets.values()].some((ws) => ws.some((w) => w.objectNumber === a.objectNumber)));
        if (!back.length) continue;
        if (now instanceof PDFArray) for (const a of back) if (!now.asArray().some((x) => x instanceof PDFRef && x.objectNumber === a.objectNumber)) now.push(a);
        if (!(now instanceof PDFArray)) page.node.set(PDFName.of("Annots"), doc.context.obj(back));
      }
    },
    { needs: "modifying", ...opts },
  );
}

/** Add buttons to a radio group the form has (one per option; an option may have several buttons). */
export async function addRadioOptions(pdf: Pdf, name: string, options: { value: string; page: number; rect: Rect }[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    async (doc) => {
      const group = doc.getForm().getFieldMaybe(name);
      if (!(group instanceof PDFRadioGroup)) throw new Error(`${name} is not a radio group of this form`);
      for (const o of options) {
        const p = doc.getPages()[o.page];
        if (!p) throw new RangeError(`page ${o.page + 1} is not in this document`);
        group.addOptionToPage(o.value, p, { ...box(o.rect), ...LOOK });
      }
    },
    { needs: "modifying", ...opts },
  );
}

/**
 * Rename a field. Its last name part changes (a field "Address.City" renamed "Town" becomes "Address.Town"); a name
 * the form has is refused, and so is a dot (the parts of a name are the form's own tree).
 */
export async function renameField(pdf: Pdf, from: string, to: string, opts: EditOptions = {}): Promise<Pdf> {
  const next = to.trim();
  if (!next) throw new Error("a field needs a name");
  if (next.includes(".")) throw new Error("a field's name has no dot (a dot separates the parts of a name)");
  return edit(
    pdf,
    (doc) => {
      const form = doc.getForm();
      const field = form.getField(from);
      const parent = from.includes(".") ? `${from.slice(0, from.lastIndexOf("."))}.` : "";
      if (form.getFieldMaybe(parent + next)) throw new Error(`the form already has a field named ${parent + next}`);
      field.acroField.setPartialName(next);
    },
    { needs: "modifying", ...opts },
  );
}

export interface FieldProperties {
  required?: boolean;
  readOnly?: boolean;
  /** Shown on hover (/TU); "" removes it. */
  tooltip?: string;
  /** The value a reset gives (/DV); "" or [] removes it. */
  default?: string | string[];
  /** A dropdown's or list's options, in order. */
  options?: string[];
  multiline?: boolean;
  /** A text field's most characters; 0 removes the limit. */
  maxLength?: number;
}

function setPropertiesOf(doc: PDFDocument, name: string, p: FieldProperties): void {
  const field = doc.getForm().getField(name);
  const dict = field.acroField.dict;
  if (p.required !== undefined) p.required ? field.enableRequired() : field.disableRequired();
  if (p.readOnly !== undefined) p.readOnly ? field.enableReadOnly() : field.disableReadOnly();
  if (p.tooltip !== undefined) p.tooltip ? dict.set(PDFName.of("TU"), PDFHexString.fromText(p.tooltip)) : dict.delete(PDFName.of("TU"));
  if (p.options !== undefined) {
    if (!(field instanceof PDFDropdown || field instanceof PDFOptionList)) throw new Error(`${name} is not a dropdown or a list: it has no options to set`);
    const chosen = field.getSelected().filter((v) => p.options!.includes(v));
    field.setOptions(p.options);
    if (chosen.length) field.select(field instanceof PDFDropdown ? chosen[0]! : chosen);
  }
  if (p.multiline !== undefined || p.maxLength !== undefined) {
    if (!(field instanceof PDFTextField)) throw new Error(`${name} is not a text field`);
    if (p.multiline !== undefined) p.multiline ? field.enableMultiline() : field.disableMultiline();
    if (p.maxLength !== undefined) field.setMaxLength(p.maxLength > 0 ? p.maxLength : undefined);
  }
  if (p.default !== undefined) {
    const values = Array.isArray(p.default) ? p.default : p.default ? [p.default] : [];
    if (!values.length) dict.delete(PDFName.of("DV"));
    else if (field instanceof PDFRadioGroup) {
      const i = field.getOptions().indexOf(values[0]!);
      const state = field.acroField.getWidgets()[i]?.getOnValue();
      if (!state) throw new Error(`${name}'s options are ${field.getOptions().join(", ")}`);
      dict.set(PDFName.of("DV"), state);
    } else if (field instanceof PDFCheckBox) {
      const state = field.acroField.getWidgets()[0]?.getOnValue();
      if (state && values[0] !== "Off") dict.set(PDFName.of("DV"), state);
      else dict.set(PDFName.of("DV"), PDFName.of("Off"));
    } else if (field instanceof PDFOptionList && values.length > 1) dict.set(PDFName.of("DV"), doc.context.obj(values.map((v) => PDFHexString.fromText(v))));
    else dict.set(PDFName.of("DV"), PDFHexString.fromText(values[0]!));
  }
}

/** Change what a field says about itself (required, read-only, tooltip, default value, options …). */
export async function setFieldProperties(pdf: Pdf, name: string, props: FieldProperties, opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    async (doc) => {
      setPropertiesOf(doc, name, props);
      await drawValues(doc, [doc.getForm().getField(name)]);
      doc.getForm().updateFieldAppearances(await doc.embedFont(StandardFonts.Helvetica));
    },
    { needs: "modifying", ...opts },
  );
}

export type TabOrder = "row" | "column" | "structure";
const TABS: Record<TabOrder, string> = { row: "R", column: "C", structure: "S" };

/** Each page's tab order: the rule its /Tabs names (null: the order of its widgets), and its fields in that order. */
export async function tabOrder(pdf: Pdf): Promise<{ page: number; rule: TabOrder | null; fields: string[] }[]> {
  const doc = await loadForEdit(pdf, false);
  const names = widgetNames(doc);
  const rules = Object.fromEntries(Object.entries(TABS).map(([k, v]) => [v, k as TabOrder]));
  return doc.getPages().map((p, page) => {
    const tabs = (p.node.lookup(PDFName.of("Tabs")) as PDFName | undefined)?.decodeText();
    const annots = p.node.lookup(PDFName.of("Annots"));
    const fields: string[] = [];
    if (annots instanceof PDFArray) for (const a of annots.asArray()) {
      const n = a instanceof PDFRef ? names.get(a.objectNumber) : undefined;
      if (n && !fields.includes(n)) fields.push(n);
    }
    return { page, rule: (tabs && rules[tabs]) || null, fields };
  });
}

/** Widget object number → its field's full name. */
function widgetNames(doc: PDFDocument): Map<number, string> {
  const out = new Map<number, string>();
  if (!(doc.catalog.lookup(PDFName.of("AcroForm")) instanceof PDFDict)) return out;
  for (const f of doc.getForm().getFields())
    for (const w of f.acroField.getWidgets()) {
      const r = doc.context.getObjectRef(w.dict);
      if (r) out.set(r.objectNumber, f.getName());
    }
  return out;
}

/**
 * Set a page's tab order: a rule (rows, columns, the structure tree), or the fields in the order given. A given order
 * is the order of the widgets in the page's /Annots (comments and links keep their places after them), with no /Tabs,
 * which viewers read as that order.
 */
export async function setTabOrder(pdf: Pdf, page: number, order: TabOrder | string[], opts: EditOptions = {}): Promise<Pdf> {
  return edit(
    pdf,
    (doc) => {
      const p = doc.getPages()[page];
      if (!p) throw new RangeError(`page ${page + 1} is not in this document`);
      if (!Array.isArray(order)) {
        p.node.set(PDFName.of("Tabs"), PDFName.of(TABS[order]));
        return;
      }
      p.node.delete(PDFName.of("Tabs"));
      const annots = p.node.lookup(PDFName.of("Annots"));
      if (!(annots instanceof PDFArray)) return;
      const names = widgetNames(doc);
      const all = annots.asArray();
      const rank = (a: PDFObject) => {
        const n = a instanceof PDFRef ? names.get(a.objectNumber) : undefined;
        const i = n === undefined ? -1 : order.indexOf(n);
        return i < 0 ? order.length : i;
      };
      const sorted = all.map((a, i) => ({ a, i, r: rank(a) })).sort((x, y) => x.r - y.r || x.i - y.i).map((x) => x.a);
      p.node.set(PDFName.of("Annots"), doc.context.obj(sorted));
    },
    { needs: "modifying", ...opts },
  );
}
