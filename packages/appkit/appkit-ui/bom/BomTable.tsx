"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { amountOf, bomTable, measured, packWords, type BomTableLine, type RollUp } from "../../../domain/world/logistics.js";
import { samePart } from "../../../domain/world/part-identity.js";
import { useTranslations } from "../messages";
import { useFormatter } from "../intl";
import styles from "./BomTable.module.css";

/** What a BOM tab knows of its tab's linked selection (docs/regions.md § linked selection). */
export interface BomLinked {
  selected: readonly string[];
  selectedFrom: string | null;
  hovered: readonly string[];
  hoveredFrom: string | null;
}

export interface BomTableProps {
  /** The roll-up `commandagi check` gives for the document (logistics.js `rollUp`), or null while there is none. */
  rollup: RollUp | null;
  linked: BomLinked;
  /** This tab's name on the linked selection (`<pane>#bom`): a pick it said is not scrolled to. */
  me: string;
  /** A line chosen (its keys), or the choice cleared (`[]`). */
  onSelect: (keys: readonly string[]) => void;
  /** A line under the pointer (its keys), or the pointer gone (`null`). */
  onHover: (keys: readonly string[] | null) => void;
}

const money = (v: number | null | undefined, currency?: string | null) =>
  v === null || v === undefined ? "" : `${Number(v.toFixed(v < 1 ? 4 : 2))}${currency ? ` ${currency}` : ""}`;
const sums = (by: Record<string, number>) => Object.entries(by).map(([c, v]) => money(v, c)).join(" + ");

/**
 * THE BILL OF MATERIALS TABLE of a BOM tab (docs/formats.md § logistics, the BOM tab), one for the 3D, schematic and
 * board editors: a roll-up read by `bomTable`, one line per part number, with its part number or MPN, name, quantity,
 * the suppliers the roll-up fills it from (each with its share when the line is split), what is short at the chosen
 * quantity, the unit and extended price, and the totals. Under the table, each short line with what would fill the
 * rest (an indication said as one, never as a price). A measure (530 g of PETG, 0.64 m of webbing) is said in its unit,
 * what one product uses times the quantity, and what is bought beside it: whole packs (59 × 1 kg). Nothing is priced here. A line takes part in the tab's linked selection: pointing at it says a hover, a click says a pick, and the
 * lines the selection names are marked. Only a pick made elsewhere scrolls its line into view; a hover never moves the
 * list (owner, 2026-11-03).
 */
export function BomTable({ rollup, linked, me, onSelect, onHover }: BomTableProps) {
  const t = useTranslations("editors.kit.bomTable");
  const format = useFormatter();
  /** A count of parts in the viewer's locale: 14,620 or 14.620. */
  const count = (n: number) => format.number(n);
  /** An amount in its unit, its thousands in the larger one: 53 kg, 640 mm, 3. */
  const amount = (n: number, unit?: string | null) => {
    const a = amountOf(n, unit);
    return a.unit ? `${count(a.value)} ${a.unit}` : count(a.value);
  };
  const [quantity, setQuantity] = useState<number | undefined>(undefined);
  const tbody = useRef<HTMLTableSectionElement>(null);
  const table = useMemo(() => (rollup ? bomTable(rollup, quantity) : null), [rollup, quantity]);
  const picked = (l: BomTableLine) => samePart(l.keys, linked.selected);
  const pointed = (l: BomTableLine) => samePart(l.keys, linked.hovered);

  // A part picked elsewhere (a body, a symbol, a footprint) scrolls its first line into view.
  const { selectedFrom } = linked;
  const selected = selectedFrom !== me ? linked.selected : null;
  const selectedKey = selected?.join(" ") ?? "";
  useEffect(() => {
    if (!selected?.length || !table) return;
    const at = table.lines.findIndex((l) => samePart(l.keys, selected));
    const row = at >= 0 ? (tbody.current?.children[at] as HTMLElement | undefined) : undefined;
    row?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new selection scrolls, not a new hover
  }, [selectedKey, table]);
  // A pointer that leaves with the tab points at nothing.
  const leave = useRef(onHover);
  leave.current = onHover;
  useEffect(() => () => leave.current(null), []);

  if (!table) return null;
  const round = (n: number) => Math.round(n * 10000) / 10000;
  /** The order makes more than one product's qty × N: the part states spares, attrition or a panel's multiple. */
  const moreThanUse = (l: BomTableLine) => l.need > round(l.qty * table.quantity);
  const measure = (l: BomTableLine) => measured(l.qty, l.unit);
  /** What one use of a line buys, where it is not what is used: "prusa3d.com: buy 59 × 1 kg". */
  const buys = (l: BomTableLine, u: BomTableLine["uses"][number]) =>
    u.ordered === undefined
      ? offerName(u)
      : u.pack === undefined && !(l.unit && l.unit !== "each")
        ? t("buysCount", { offer: offerName(u), ordered: count(u.ordered) })
        : t("buys", { offer: offerName(u), ordered: count(u.ordered), pack: packWords(u.pack ?? 1, l.unit) });
  /** The quantity's title: a measure's use at the quantity, and what the order makes past it. */
  const qtyTitle = (l: BomTableLine) => {
    const said = [
      ...(measure(l) ? [t("useOf", { use: amount(l.qty, l.unit), quantity: table.quantity, total: amount(round(l.qty * table.quantity), l.unit) })] : []),
      ...(moreThanUse(l) ? [t("needOf", { need: amount(l.need, l.unit), quantity: table.quantity, use: amount(round(l.qty * table.quantity), l.unit) })] : []),
    ];
    return said.length ? said.join(" · ") : undefined;
  };
  /** An offer by name, with its alternate and the supplier file it is bought through (its stem: `jlcpcb`). */
  const offerName = (u: BomTableLine["uses"][number]) => {
    const name = u.alternate ? `${u.offer} (${u.alternate})` : u.offer;
    return u.via ? t("through", { offer: name, via: u.via.split("/").pop()!.replace(/\.supplier\.(?:[jt]sx|py|rs)$/i, "") }) : name;
  };
  /** A rod's holds as a reader of the page finds them: `from:mesh_scalp:solder to:…`. */
  const rodHolds = (r: NonNullable<BomTableLine["rod"]>) =>
    (["from", "to"] as const).flatMap((end) => (r[end] ? [`${end}:${r[end]!.on}:${r[end]!.kind}`] : [])).join(" ");
  const rodWords = (r: NonNullable<BomTableLine["rod"]>) =>
    [
      r.material ?? t("rodNoMaterial"),
      ...(r.length !== undefined ? [t("rodLength", { length: count(r.length) })] : []),
      t("rodStrands", { strands: r.strands }),
      ...(r.from ? [t("rodFrom", { on: r.from.on, kind: r.from.kind })] : []),
      ...(r.to ? [t("rodTo", { on: r.to.on, kind: r.to.kind })] : []),
    ].join(" · ");
  const choose = (l: BomTableLine) => onSelect(picked(l) && selectedFrom === me ? [] : l.keys);
  const row = table.row;
  const total = row ? (row.currency ? money(row.total, row.currency) : sums(row.byCurrency ?? {})) : "";
  return (
    <>
      {table.quantities.length > 1 && (
        <label className={styles.quantity}>
          {t("quantity")}
          <select value={table.quantity} onChange={(e) => setQuantity(Number(e.target.value))} data-testid="bom-quantity">
            {table.quantities.map((q) => (
              <option key={q} value={q}>
                {q}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className={styles.scroll} data-testid="bom-scroll">
        <table className={styles.table} data-testid="bom-table">
          <colgroup>
            <col style={{ width: "16%" }} />
            <col style={{ width: "15%" }} />
            <col style={{ width: "12%" }} />
            <col style={{ width: "23%" }} />
            <col style={{ width: "12%" }} />
            <col style={{ width: "11%" }} />
            <col style={{ width: "11%" }} />
          </colgroup>
          <thead>
            <tr>
              <th title={t("partNumberTitle")}>{t("partNumber")}</th>
              <th>{t("name")}</th>
              <th className={styles.num}>{t("qty")}</th>
              <th>{t("supplier")}</th>
              <th className={styles.num} title={t("shortTitle", { quantity: table.quantity })}>
                {t("short")}
              </th>
              <th className={styles.num} title={t("unitTitle", { quantity: table.quantity })}>
                {t("unit")}
              </th>
              <th className={styles.num} title={t("extendedTitle")}>
                {t("extended")}
              </th>
            </tr>
          </thead>
          <tbody ref={tbody} onPointerLeave={() => onHover(null)}>
            {table.lines.map((l) => (
              <tr
                key={l.id}
                data-bom-line={l.id}
                data-keys={l.keys.join(" ")}
                data-extended={l.extended ?? ""}
                data-short={l.short}
                data-uses={l.uses.map((u) => `${u.offer}${u.alternate ? ` (${u.alternate})` : ""}:${u.qty}`).join("|")}
                aria-selected={picked(l)}
                // `picked` and `pointed` are the marks a reader of the page (a journey) finds the lines by.
                className={`${picked(l) ? `picked ${styles.picked}` : ""} ${pointed(l) ? `pointed ${styles.pointed}` : ""} ${l.short > 0 ? `short ${styles.short}` : ""}`}
                onPointerEnter={() => onHover(l.keys)}
                onClick={() => choose(l)}
              >
                <td title={l.mpn && l.partNumber ? `${l.partNumber} · ${l.mpn}` : undefined}>{l.partNumber ?? l.mpn ?? ""}</td>
                <td title={l.name}>
                  {l.name}
                  {l.rod && (
                    // A rod's material, length and strands, and what each end is held on: a hold on a mesh body is read here.
                    <span className={styles.rod} data-bom-rod={l.id} data-rod-holds={rodHolds(l.rod)} title={rodWords(l.rod)}>
                      {rodWords(l.rod)}
                    </span>
                  )}
                </td>
                {/* A part whose order makes more than qty × N (spares, attrition, a panel) says what the order makes. */}
                <td className={styles.num} data-need={l.need} data-unit={l.unit ?? ""} title={qtyTitle(l)}>
                  {measure(l)
                    ? moreThanUse(l)
                      ? t("qtyAndNeed", { qty: amount(l.qty, l.unit), need: amount(l.need, l.unit) })
                      : amount(l.qty, l.unit)
                    : moreThanUse(l)
                      ? t("qtyAndNeed", { qty: l.qty, need: count(l.need) })
                      : l.qty}
                </td>
                {/* A split line names each supplier with what it fills; a line filled by one names that one, and the
                    supplier it is bought through (DigiKey's part by JLCPCB's global sourcing), and what is bought where it
                    is not what is used (whole packs of a measure). */}
                <td
                  data-ordered={l.uses.map((u) => u.ordered ?? "").join("|")}
                  title={l.uses.length > 1 ? l.uses.map((u) => `${buys(l, u)} ${amount(u.qty, l.unit)}`).join(" · ") : l.sku ? `${l.supplier ?? ""} ${l.sku}` : undefined}
                >
                  {l.uses.length > 1 ? l.uses.map((u) => `${u.offer} ${amount(u.qty, l.unit)}`).join(" · ") : l.uses[0] ? buys(l, l.uses[0]) : (l.supplier ?? (l.make ? t("made") : ""))}
                </td>
                <td className={styles.num} title={l.short > 0 ? t("shortOf", { short: amount(l.short, l.unit), need: amount(l.need, l.unit) }) : undefined}>
                  {l.short > 0 ? amount(l.short, l.unit) : ""}
                </td>
                <td className={styles.num} title={money(l.unitPrice, l.currency)}>
                  {money(l.unitPrice)}
                </td>
                <td className={styles.num} title={money(l.extended, l.currency)}>
                  {l.extended === null ? t("noPrice") : money(l.extended)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className={styles.totals} data-testid="bom-totals" data-quantity={table.quantity} data-total={row?.total ?? ""}>
        {/* Parts are counted; a measure (grams, metres) is not a number of parts. */}
        <div>{t("lines", { lines: table.lines.length, parts: table.lines.reduce((s, l) => s + (measure(l) ? 0 : l.qty), 0) })}</div>
        <div>{t("extendedTotal", { quantity: table.quantity, total: sums(table.extended) || "0" })}</div>
        {row && <div>{t("rollupTotal", { total })}</div>}
        {row?.unpriced.length ? <div>{t("unpriced", { count: row.unpriced.length })}</div> : null}
        {table.short.length ? <div className={styles.shortTotal}>{t("shortLines", { count: table.short.length, quantity: table.quantity })}</div> : null}
        {table.pending.length ? <div>{t("pending", { count: table.pending.length })}</div> : null}
      </div>
      {table.lines.some((l) => l.short > 0) && (
        <ul className={styles.shortages} data-testid="bom-shortages">
          {table.lines
            .filter((l) => l.short > 0)
            .map((l) => (
              <li key={l.id} data-bom-short={l.id}>
                {t("shortLine", { part: l.partNumber ?? l.mpn ?? l.name, need: amount(l.need, l.unit), covered: amount(l.covered ?? 0, l.unit), short: amount(l.short, l.unit) })}
                {" "}
                {l.next.length
                  ? t("shortNext", {
                      offers: l.next
                        .map((n) => `${n.offer}${n.alternate ? ` (${n.alternate}${n.approved === false ? `, ${t("notApproved")}` : ""})` : ""} ${count(n.fills)}${n.confidence === "indication" ? ` (${t("indication")})` : ""}`)
                        .join(", "),
                    })
                  : t("shortNoOffer")}
              </li>
            ))}
        </ul>
      )}
    </>
  );
}
