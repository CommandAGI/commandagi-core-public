"use client";
/**
 * A schematic part's supplier offers and its alternates, edited where a person selects the part (docs/formats.md §
 * logistics, sourcing): who sells it, their part number, what the offer is (stock, a quote, a listing, a broker lot)
 * and whether a person can buy at it, the currency and price breaks, the minimum order and its multiple, the lead time
 * and its high end, the samples' days and the tooling of a factory run, the stock, the supplier's file and the service
 * it is bought through, where the price came from and the day it was read; how many can be pre-ordered now, the stock
 * it shares with another offer (`pool`), and the supplier it is bought through (`via`). Stock on its way (`incoming`),
 * the days of single terms (`dates`) and what one unit sold holds (`pack`) are written in the code and kept. A price break with no quantity is a single
 * price. Under the offers, what one order needs past qty × N (spares, attrition, a panel's multiple). An alternate is
 * another maker's part with its MPN, whether it is approved, and what differs, one statement a line (as a person
 * states it: nothing infers it). Both schematics use it — the sheet in code (SheetView) and a
 * KiCad file's sheet (SchEditor) — and each keeps its own way of holding a part's fields, so the fields come in and the
 * whole set of offers goes out as one edit.
 *
 * A supplier is two KiCad properties, `<name> Part` and `<name> Terms` (`@commandagi/world/logistics.js`); a renamed
 * supplier leaves no stale field because every offer field is written as a whole. A row still being typed (no name)
 * and a half-typed price break are not written; a term the code would refuse (a currency that is not three capital
 * letters, a date that is not YYYY-MM-DD, a high price under its low one) is shown and not written.
 */
import { useEffect, useRef, useState } from "react";
import { logisticsFields, logisticsOfFields } from "@commandagi/world/logistics.js";
import { Coins, Replace, Store, Trash2, X } from "lucide-react";
import { AddIcon } from "@commandagi/ui";
import { IconAction, InspectorEmpty, InspectorSubhead } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations } from "../../messages";

type Draft = {
  name: string;
  sku: string;
  currency: string;
  moq: string;
  orderMultiple: string;
  leadTimeDays: string;
  leadTimeDaysHigh: string;
  stock: string;
  kind: string;
  confidence: string;
  samplesDays: string;
  tooling: string;
  service: string;
  supplier: string;
  preorder: string;
  pool: string;
  via: string;
  source: string;
  date: string;
  url: string;
  priceBreaks: { quantity: string; unitPrice: string; unitPriceHigh: string }[];
  /** The terms the panel does not edit (`incoming`, `dates`), as the code states them: written back unchanged. */
  kept?: Record<string, unknown>;
};
/** Offer terms written in the code and kept by the panel. */
const KEPT = ["incoming", "dates", "pack"];
/** What one order needs past qty × N, as the panel holds it. */
type NeedDraft = { spares: string; attrition: string; attritionMin: string; multiple: string };
const EMPTY_NEED = (): NeedDraft => ({ spares: "", attrition: "", attritionMin: "", multiple: "" });

const EMPTY = (): Draft => ({
  name: "", sku: "", currency: "", moq: "", orderMultiple: "", leadTimeDays: "", leadTimeDaysHigh: "", stock: "",
  kind: "", confidence: "", samplesDays: "", tooling: "", service: "", supplier: "", preorder: "", pool: "", via: "", source: "", date: "", url: "", priceBreaks: [],
});
/** An alternate as the panel holds it: its offers are kept as the code states them (they are edited in the code). */
type AltDraft = { manufacturer: string; mpn: string; note: string; approved: boolean; differences: string; datasheet: string; suppliers?: unknown[] };
const EMPTY_ALT = (): AltDraft => ({ manufacturer: "", mpn: "", note: "", approved: true, differences: "", datasheet: "" });
const show = (v: unknown) => (v === undefined || v === null ? "" : String(v));

/** The part's offers and alternates as drafts, and whether its fields are forms this panel can read. */
export function offerDrafts(fields: { name: string; value: string }[]): { drafts: Draft[]; alternates: AltDraft[]; need: NeedDraft; unreadable: boolean } {
  try {
    const { data } = logisticsOfFields(Object.fromEntries(fields.map((f) => [f.name, f.value])));
    const alternates = ((data.alternates ?? []) as Record<string, unknown>[]).map((a) => ({
      ...EMPTY_ALT(),
      manufacturer: show(a.manufacturer), mpn: show(a.mpn), note: show(a.note), datasheet: show(a.datasheet),
      approved: a.approved !== false,
      differences: Array.isArray(a.differences) ? (a.differences as string[]).join("\n") : "",
      ...(Array.isArray(a.suppliers) ? { suppliers: a.suppliers } : {}),
    }));
    const n = (data.need ?? {}) as Record<string, unknown>;
    const need = { spares: show(n.spares), attrition: show(n.attrition), attritionMin: show(n.attritionMin), multiple: show(n.multiple) };
    const drafts = ((data.suppliers ?? []) as Record<string, unknown>[]).map((s) => ({
      ...EMPTY(),
      ...Object.fromEntries(Object.entries(s).filter(([k]) => k !== "priceBreaks" && !KEPT.includes(k)).map(([k, v]) => [k, show(v)])),
      ...(KEPT.some((k) => s[k] !== undefined) ? { kept: Object.fromEntries(KEPT.filter((k) => s[k] !== undefined).map((k) => [k, s[k]])) } : {}),
      priceBreaks: ((s.priceBreaks ?? []) as Record<string, unknown>[]).map((b) => ({
        quantity: show(b.quantity), unitPrice: show(b.unitPrice), unitPriceHigh: show(b.unitPriceHigh),
      })),
    }));
    return { drafts, alternates, need, unreadable: false };
  } catch {
    return { drafts: [], alternates: [], need: EMPTY_NEED(), unreadable: true };
  }
}

/**
 * The alternates as the part states them: a row with no MPN yet is not written. Differences are one statement a line;
 * an empty box states none (absent), and an alternate is approved unless the box is cleared.
 */
export function alternateTerms(drafts: AltDraft[]): Record<string, unknown>[] {
  const text = (v: string) => (v.trim() ? v.trim() : undefined);
  return drafts
    .filter((a) => a.mpn.trim() && a.manufacturer.trim())
    .map((a) => {
      const differences = a.differences.split("\n").map((d) => d.trim()).filter(Boolean);
      return {
        manufacturer: a.manufacturer.trim(), mpn: a.mpn.trim(),
        ...(text(a.note) ? { note: text(a.note) } : {}),
        ...(a.approved ? {} : { approved: false }),
        ...(differences.length ? { differences } : {}),
        ...(text(a.datasheet) ? { datasheet: text(a.datasheet) } : {}),
        ...(a.suppliers ? { suppliers: a.suppliers } : {}),
      };
    });
}

/**
 * What one order needs past qty × N, as the part states it, or "number" when a field is not one the code holds:
 * spares, attritionMin and multiple are whole (multiple from 1), attrition a rate under 1. Empty fields state nothing.
 */
export function needTerms(d: NeedDraft): Record<string, number> | undefined | "number" {
  const out: Record<string, number> = {};
  for (const [key, min, whole, below] of [["spares", 0, true, Infinity], ["attrition", 0, false, 1], ["attritionMin", 0, true, Infinity], ["multiple", 1, true, Infinity]] as const) {
    const v = d[key].trim();
    if (!v) continue;
    const n = Number(v);
    if (!(n >= min && n < below && (!whole || Number.isInteger(n)))) return "number";
    out[key] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

/** What stops a set of offers being written: its message is one of the panel's `PROBLEM_TEXT`. */
export type Problem = "sameName" | "currency" | "date" | "number" | "tooling";

/**
 * The drafts as offers, and what stops them being written. A supplier needs a name of its own, a currency of three
 * capital letters, a date as YYYY-MM-DD, whole numbers where its terms are whole, and a price break whose high price is
 * not under its low one.
 */
export function offerTerms(drafts: Draft[]): { offers: Record<string, unknown>[]; problem: Problem | null } {
  const text = (v: string) => (v.trim() ? v.trim() : undefined);
  /** A term of the offer: `whole` where the terms are counted (pieces, days are not), else any number over `min`. */
  const number = (v: string, min: number, whole = false) => {
    if (!v.trim()) return undefined;
    const n = Number(v);
    return n >= min && (!whole || Number.isInteger(n)) ? n : NaN;
  };
  const offers: Record<string, unknown>[] = [];
  const names = new Set<string>();
  let problem: Problem | null = null;
  for (const d of drafts) {
    const name = d.name.trim();
    if (!name) continue;
    if (names.has(name)) problem ??= "sameName";
    names.add(name);
    if (d.currency.trim() && !/^[A-Z]{3}$/.test(d.currency.trim())) problem ??= "currency";
    if (d.date.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(d.date.trim())) problem ??= "date";
    const numbers: Record<string, number> = {};
    for (const [key, min, whole] of [["moq", 1, true], ["orderMultiple", 1, true], ["stock", 0, true], ["leadTimeDays", 0, false], ["leadTimeDaysHigh", 0, false], ["samplesDays", 0, false]] as const) {
      const n = number(d[key], min, whole);
      if (Number.isNaN(n)) problem ??= "number";
      else if (n !== undefined) numbers[key] = n;
    }
    if (numbers.leadTimeDaysHigh !== undefined && numbers.leadTimeDaysHigh < (numbers.leadTimeDays ?? 0)) problem ??= "number";
    // JLC's "can pre-order now" is negative when more is promised than held.
    const preorder = number(d.preorder, -Infinity, true);
    if (Number.isNaN(preorder)) problem ??= "number";
    else if (preorder !== undefined) numbers.preorder = preorder;
    // Tooling is a cost, or "unknown": not quoted yet.
    const tooling = d.tooling.trim() === "" ? undefined : d.tooling.trim() === "unknown" ? "unknown" : number(d.tooling, 0);
    if (Number.isNaN(tooling)) problem ??= "tooling";
    const priceBreaks: Record<string, number>[] = [];
    // One break with a price and no quantity is a single price, read without the quantity it holds at.
    const single = d.priceBreaks.length === 1;
    for (const b of d.priceBreaks) {
      const quantity = number(b.quantity, 1, true), unitPrice = number(b.unitPrice, 0), high = number(b.unitPriceHigh, 0);
      if (Number.isNaN(quantity) || Number.isNaN(unitPrice) || Number.isNaN(high)) problem ??= "number";
      else if ((quantity === undefined && !single) || unitPrice === undefined) continue;
      else if (high !== undefined && high < unitPrice) problem ??= "number";
      else priceBreaks.push({ ...(quantity !== undefined ? { quantity } : {}), unitPrice, ...(high !== undefined ? { unitPriceHigh: high } : {}) });
    }
    offers.push({
      name,
      ...(text(d.sku) ? { sku: text(d.sku) } : {}),
      ...numbers,
      ...(text(d.kind) ? { kind: text(d.kind) } : {}),
      ...(text(d.confidence) ? { confidence: text(d.confidence) } : {}),
      ...(tooling !== undefined && !Number.isNaN(tooling) ? { tooling } : {}),
      ...(text(d.service) ? { service: text(d.service) } : {}),
      ...(text(d.supplier) ? { supplier: text(d.supplier) } : {}),
      ...(text(d.pool) ? { pool: text(d.pool) } : {}),
      ...(text(d.via) ? { via: text(d.via) } : {}),
      ...(d.kept ?? {}),
      ...(text(d.source) ? { source: text(d.source) } : {}),
      ...(text(d.date) ? { date: text(d.date) } : {}),
      ...(text(d.url) ? { url: text(d.url) } : {}),
      ...(text(d.currency) ? { currency: d.currency.trim() } : {}),
      ...(priceBreaks.length ? { priceBreaks } : {}),
    });
  }
  return { offers, problem };
}

/** The KiCad property names a part's sourcing is written as: every `<name> Part` and `<name> Terms`, `Alternates` and `Need`. */
export const supplierFields = (fields: { name: string }[]) => fields.filter((f) => / (Part|Terms)$/.test(f.name) || f.name === "Alternates" || f.name === "Need").map((f) => f.name);

/** The fields a part's offers, alternates and need are written as, in the order `logisticsFields` gives them. */
export const supplierForms = (offers: Record<string, unknown>[], alternates: Record<string, unknown>[] = [], need?: Record<string, number>) =>
  logisticsFields({ suppliers: offers, alternates, ...(need ? { need } : {}) });

export default function PartSuppliers({
  fields,
  onOffers,
}: {
  /** The part's fields, by KiCad property name: what it states now. */
  fields: { name: string; value: string }[];
  /** The offers, the alternates and the need as one edit of the part (`[]`, absent: none). Called only when every term is one the code holds. */
  onOffers: (offers: Record<string, unknown>[], alternates: Record<string, unknown>[], need?: Record<string, number>) => void;
}) {
  const t = useTranslations("editors.eda.schEditor");
  const read = offerDrafts(fields);
  const [offers, setOffers] = useState(read.drafts);
  const [alternates, setAlternates] = useState(read.alternates);
  const alts = useRef(alternates);
  alts.current = alternates;
  const updateAlts = (next: AltDraft[]) => {
    alts.current = next;
    setAlternates(next);
  };
  const [problem, setProblem] = useState<Problem | null>(null);
  const [needDraft, setNeedDraft] = useState(read.need);
  const needNow = useRef(needDraft);
  needNow.current = needDraft;
  useEffect(() => {
    needNow.current = read.need;
    setNeedDraft(read.need);
  }, [JSON.stringify(read.need)]);

  // What the panel shows now: a click that follows a keystroke by no more than a frame acts on this, never on the
  // offers its own render was given.
  const shown = useRef(offers);
  shown.current = offers;
  const update = (next: Draft[]) => {
    shown.current = next;
    setOffers(next);
  };
  // The part's fields are the ones the panel shows: an edit in the code, or an undo, redraws the offers. A supplier
  // added or taken away is what redraws them — a value this panel just wrote is its own, and a price break still being
  // typed (a quantity with no price yet) is not in the code and stays on the page.
  const names = (list: Draft[]) => JSON.stringify(offerTerms(list).offers.map((o) => o.name).sort());
  useEffect(() => {
    if (names(read.drafts) === names(shown.current)) return;
    update(read.drafts);
    setProblem(null);
  }, [JSON.stringify(read.drafts)]);
  const mpns = (list: AltDraft[]) => JSON.stringify(alternateTerms(list).map((a) => a.mpn).sort());
  useEffect(() => {
    if (mpns(read.alternates) === mpns(alts.current)) return;
    updateAlts(read.alternates);
  }, [JSON.stringify(read.alternates)]);

  /** Show `next` and write it, when every term is one the code holds. */
  const write = (next: Draft[]) => {
    update(next);
    send(next);
  };
  const blur = () => send(shown.current);
  /** The offers, the alternates and the need as one edit, or the first term the code would refuse. */
  const send = (list: Draft[]) => {
    const { offers: terms, problem: why } = offerTerms(list);
    const need = needTerms(needNow.current);
    const stop = why ?? (need === "number" ? "number" : null);
    setProblem(stop);
    if (!stop) onOffers(terms, alternateTerms(alts.current), need === "number" ? undefined : need);
  };
  const writeAlts = (next: AltDraft[]) => {
    updateAlts(next);
    blur();
  };
  const changeAlt = (index: number, patch: Partial<AltDraft>) => updateAlts(alts.current.map((a, i) => (i === index ? { ...a, ...patch } : a)));
  const change = (index: number, patch: Partial<Draft>) =>
    update(shown.current.map((offer, i) => (i === index ? { ...offer, ...patch } : offer)));
  /** A press on a button of the panel leaves the focus in the field it came from: the field is written when it is left,
   *  not by the press itself, so the panel is not redrawn away from under the pointer. */
  const keepFocus = (event: { preventDefault(): void }) => event.preventDefault();
  const PROBLEM_TEXT: Record<Problem, string> = {
    sameName: t("properties.supplierSameName"),
    currency: t("properties.supplierBadCurrency"),
    date: t("properties.supplierBadDate"),
    number: t("properties.supplierBadNumber"),
    tooling: t("properties.supplierBadTooling"),
  };
  const ALT_LABELS = {
    manufacturer: t("properties.alternate_manufacturer"),
    mpn: t("properties.alternate_mpn"),
    note: t("properties.alternate_note"),
    datasheet: t("properties.alternate_datasheet"),
  } as const;
  const NEED_LABELS = {
    spares: t("properties.need_spares"),
    attrition: t("properties.need_attrition"),
    attritionMin: t("properties.need_attritionMin"),
    multiple: t("properties.need_multiple"),
  } as const;
  const PRICE_LABELS = {
    quantity: t("properties.price_quantity"),
    unitPrice: t("properties.price_unitPrice"),
    unitPriceHigh: t("properties.price_unitPriceHigh"),
  } as const;
  const rows = [
    { key: "name", label: t("properties.supplier"), numeric: false },
    { key: "sku", label: t("properties.supplierSku"), numeric: false },
    { key: "currency", label: t("properties.supplierCurrency"), numeric: false },
    { key: "moq", label: t("properties.supplierMoq"), numeric: true },
    { key: "orderMultiple", label: t("properties.supplierMultiple"), numeric: true },
    { key: "leadTimeDays", label: t("properties.supplierLeadTime"), numeric: true },
    { key: "leadTimeDaysHigh", label: t("properties.supplierLeadTimeHigh"), numeric: true },
    { key: "stock", label: t("properties.supplierStock"), numeric: true },
    { key: "preorder", label: t("properties.supplierPreorder"), numeric: true },
    { key: "pool", label: t("properties.supplierPool"), numeric: false },
    { key: "samplesDays", label: t("properties.supplierSamplesDays"), numeric: true },
    { key: "tooling", label: t("properties.supplierTooling"), numeric: false },
    { key: "supplier", label: t("properties.supplierFile"), numeric: false },
    { key: "service", label: t("properties.supplierService"), numeric: false },
    { key: "via", label: t("properties.supplierVia"), numeric: false },
    { key: "source", label: t("properties.supplierSource"), numeric: false },
    { key: "date", label: t("properties.supplierDate"), numeric: false },
    { key: "url", label: t("properties.supplierLink"), numeric: false },
  ] as const;

  // One grammar with the dock's other rows (docs/regions.md § property rows): a group head with its add icon, each
  // offer a group whose fields are property rows, its actions icons (an add is its glyph with a plus, a remove a bin).
  const store = ({ size }: { size?: number }) => <Store size={size} strokeWidth={1.75} />;
  const coins = ({ size }: { size?: number }) => <Coins size={size} strokeWidth={1.75} />;
  const swap = ({ size }: { size?: number }) => <Replace size={size} strokeWidth={1.75} />;
  return (
    // A press on an action keeps the caret in its field, so the field's blur does not write the half-typed offer first.
    <div className="eda-part-suppliers" onMouseDown={(event) => (event.target as Element).closest("button") && keepFocus(event)}>
      <div className="eda-group-head">
        <InspectorSubhead>{t("properties.suppliers")}</InspectorSubhead>
        <IconAction label={t("properties.supplierAdd")} onClick={() => write([...shown.current, EMPTY()])}>
          <AddIcon glyph={store} size={16} />
        </IconAction>
      </div>
      {read.unreadable && <InspectorEmpty>{t("properties.supplierUnreadable")}</InspectorEmpty>}
      {offers.map((offer, index) => (
        <fieldset className="eda-part-supplier" key={index}>
          <div className="eda-group-head">
            <legend className="eda-inspector-name">{offer.name.trim() || t("properties.supplier")}</legend>
            <IconAction label={t("properties.supplierRemove")} tone="danger" onClick={() => write(shown.current.filter((_, i) => i !== index))}>
              <Trash2 size={14} />
            </IconAction>
          </div>
          {/* What the offer is, and whether a person can buy at it: a listing and a broker lot are indications. */}
          <label>
            {t("properties.supplierKind")}
            <select
              value={offer.kind}
              onChange={(event) => write(shown.current.map((o, i) => (i === index ? { ...o, kind: event.target.value } : o)))}
            >
              <option value="">{t("properties.kind_stock")}</option>
              <option value="quote">{t("properties.kind_quote")}</option>
              <option value="listing">{t("properties.kind_listing")}</option>
              <option value="broker">{t("properties.kind_broker")}</option>
            </select>
          </label>
          <label>
            {t("properties.supplierConfidence")}
            <select
              value={offer.confidence}
              onChange={(event) => write(shown.current.map((o, i) => (i === index ? { ...o, confidence: event.target.value } : o)))}
            >
              <option value="">{t("properties.confidence_default")}</option>
              <option value="firm">{t("properties.confidence_firm")}</option>
              <option value="indication">{t("properties.confidence_indication")}</option>
            </select>
          </label>
          {rows.map((row) => (
            <label key={row.key}>
              {row.label}
              <input
                value={offer[row.key]}
                inputMode={row.numeric ? "decimal" : undefined}
                className={row.numeric ? "eda-numeric" : undefined}
                onChange={(event) =>
                  change(index, {
                    [row.key]:
                      row.key === "currency"
                        ? event.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3)
                        : event.target.value,
                  })
                }
                onBlur={blur}
                onKeyDown={(event) => {
                  if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                }}
              />
            </label>
          ))}
          <div className="eda-group-head">
            <InspectorSubhead>{t("properties.supplierPriceBreaks")}</InspectorSubhead>
            <IconAction
              label={t("properties.priceBreakAdd")}
              onClick={() =>
                change(index, {
                  priceBreaks: [...(shown.current[index]?.priceBreaks ?? []), { quantity: "", unitPrice: "", unitPriceHigh: "" }],
                })
              }
            >
              <AddIcon glyph={coins} size={16} />
            </IconAction>
          </div>
          {offer.priceBreaks.map((priceBreak, at) => (
            <div className="eda-part-supplier-price" key={at}>
              {(["quantity", "unitPrice", "unitPriceHigh"] as const).map((cell) => (
                <input
                  key={cell}
                  className="eda-numeric"
                  inputMode="decimal"
                  aria-label={PRICE_LABELS[cell]}
                  placeholder={PRICE_LABELS[cell]}
                  value={priceBreak[cell]}
                  onChange={(event) =>
                    update(shown.current.map((o, i) =>
                      i === index
                        ? { ...o, priceBreaks: o.priceBreaks.map((b, j) => (j === at ? { ...b, [cell]: event.target.value } : b)) }
                        : o,
                    ))
                  }
                  onBlur={blur}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                  }}
                />
              ))}
              <IconAction
                label={t("properties.priceBreakRemove")}
                onClick={() =>
                  write(shown.current.map((o, i) => (i === index ? { ...o, priceBreaks: o.priceBreaks.filter((_, b) => b !== at) } : o)))
                }
              >
                <X size={14} />
              </IconAction>
            </div>
          ))}
        </fieldset>
      ))}
      {offers.length === 0 && !read.unreadable && <InspectorEmpty>{t("properties.supplierNone")}</InspectorEmpty>}
      {/* What one order needs past qty × N: true of the part whatever the order, so the part states it. */}
      <fieldset className="eda-part-need" data-testid="part-need">
        <InspectorSubhead>{t("properties.need")}</InspectorSubhead>
        {(["spares", "attrition", "attritionMin", "multiple"] as const).map((key) => (
          <label key={key}>
            {NEED_LABELS[key]}
            <input
              value={needDraft[key]}
              inputMode="decimal"
              className="eda-numeric"
              onChange={(event) => {
                const next = { ...needNow.current, [key]: event.target.value };
                needNow.current = next;
                setNeedDraft(next);
              }}
              onBlur={blur}
              onKeyDown={(event) => {
                if (event.key === "Enter") (event.target as HTMLInputElement).blur();
              }}
            />
          </label>
        ))}
      </fieldset>
      <div className="eda-group-head">
        <InspectorSubhead>{t("properties.alternates")}</InspectorSubhead>
        <IconAction label={t("properties.alternateAdd")} onClick={() => updateAlts([...alts.current, EMPTY_ALT()])}>
          <AddIcon glyph={swap} size={16} />
        </IconAction>
      </div>
      {alternates.map((alt, index) => (
        <fieldset className="eda-part-alternate" key={index}>
          <div className="eda-group-head">
            <legend className="eda-inspector-name">{alt.mpn.trim() || t("properties.alternate")}</legend>
            <IconAction label={t("properties.alternateRemove")} tone="danger" onClick={() => writeAlts(alts.current.filter((_, i) => i !== index))}>
              <Trash2 size={14} />
            </IconAction>
          </div>
          {(["manufacturer", "mpn", "note", "datasheet"] as const).map((key) => (
            <label key={key}>
              {ALT_LABELS[key]}
              <input
                value={alt[key]}
                onChange={(event) => changeAlt(index, { [key]: event.target.value })}
                onBlur={blur}
                onKeyDown={(event) => {
                  if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                }}
              />
            </label>
          ))}
          <label className="eda-part-alternate-approved">
            <input type="checkbox" checked={alt.approved} onChange={(event) => writeAlts(alts.current.map((a, i) => (i === index ? { ...a, approved: event.target.checked } : a)))} />
            {t("properties.alternate_approved")}
          </label>
          <label>
            {t("properties.alternate_differences")}
            <textarea rows={3} value={alt.differences} placeholder={t("properties.alternate_differencesHint")} onChange={(event) => changeAlt(index, { differences: event.target.value })} onBlur={blur} />
          </label>
          {alt.suppliers?.length ? <InspectorEmpty>{t("properties.alternateOffers", { count: alt.suppliers.length })}</InspectorEmpty> : null}
        </fieldset>
      ))}
      {problem && <p role="alert" className="eda-sheet-problems is-bad">{PROBLEM_TEXT[problem]}</p>}
    </div>
  );
}
