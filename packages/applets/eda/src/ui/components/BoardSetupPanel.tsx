"use client";

// BoardSetupPanel — the board's thickness, its net classes and how it is made. The net classes are the board's
// `<netclass>` elements (docs/eda-layout.md § the constraint model); the fabrication form is the board's one `<fab>`
// (docs/formats.md § logistics: the house, its capabilities, the assembly, the test, the compliance and the shipping).
// A save sets each on the board, and a board in code writes them into its `.pcb.tsx`. A field the form does not show
// is kept as it is.

import { useEffect, useState } from "react";
import type { OpGraph } from "@commandagi/document/graph";
import { DocumentBoard } from "../../lib/model/board-view";
import { DEFAULT_CLASS_ROW, netClassRowsOf, withNetClassRows, type NetClassRow } from "../../lib/layout/setup-classes";
import { EMPTY_FAB_ROW, fabRowOf, withFabRow, type FabPriceRow, type FabRow } from "../../lib/layout/setup-fab";
import { Trash2 } from "lucide-react";
import { useTranslations } from "../../messages";

interface Props {
  /** The circuit with its board: the board holds its thickness, its copper layers and its net classes. */
  graph: OpGraph;
  /** Write the edited circuit (a board in code: into its file). */
  saveBoard: (graph: OpGraph) => Promise<void>;
  /** Read-only viewers may inspect board setup but cannot mutate it locally or persist it. */
  canEdit: boolean;
}

type NumField = "clearance" | "width" | "viaDiameter" | "viaDrill";

export default function BoardSetupPanel({ graph, saveBoard, canEdit }: Props) {
  const t = useTranslations("editors.eda.boardSetupPanel");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const [thickness, setThickness] = useState<number | undefined>(undefined);
  const [layers, setLayers] = useState<number | undefined>(undefined);
  const [classes, setClasses] = useState<NetClassRow[]>([]);
  const [fab, setFab] = useState<FabRow>({ ...EMPTY_FAB_ROW, prices: [], sides: [] });

  useEffect(() => {
    try {
      setClasses(netClassRowsOf(graph));
      setFab(fabRowOf(graph));
      const board = new DocumentBoard(graph);
      setThickness(board.thickness);
      setLayers(board.copperLayers().length || undefined);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("error.invalidFiles"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  function updateNum(i: number, field: NumField, rawStr: string) {
    setClasses((cs) => {
      const next = cs.slice();
      const cur = next[i];
      if (!cur) return cs;
      const v = rawStr.trim() === "" ? undefined : Number(rawStr);
      next[i] = { ...cur, [field]: Number.isNaN(v as number) ? undefined : v };
      return next;
    });
  }
  function updateName(i: number, val: string) {
    setClasses((cs) => {
      const next = cs.slice();
      const cur = next[i];
      if (!cur) return cs;
      next[i] = { ...cur, name: val };
      return next;
    });
  }
  function addClass() {
    setClasses((cs) => [
      ...cs,
      // Default holds every net no other class names; a class added after it names its own nets.
      cs.some((c) => c.name === "Default")
        ? { ...DEFAULT_CLASS_ROW, name: `Class${cs.length + 1}`, nets: [] }
        : { ...DEFAULT_CLASS_ROW, nets: [...DEFAULT_CLASS_ROW.nets] },
    ]);
  }
  function deleteRow(i: number) {
    setClasses((cs) => cs.filter((_, j) => j !== i));
  }
  /** A fab field as typed: a number the field could not read is left unstated (the form shows it blank). */
  const editFab = (patch: Partial<FabRow>) => setFab((f) => ({ ...f, ...patch }));
  const editPrice = (i: number, patch: Partial<FabPriceRow>) =>
    setFab((f) => ({ ...f, prices: f.prices.map((p, j) => (j === i ? { ...p, ...patch } : p)) }));
  const fabNumber = (raw: string) => (raw.trim() === "" ? undefined : Number(raw));
  const toggleSide = (side: "top" | "bottom") =>
    setFab((f) => ({ ...f, sides: f.sides.includes(side) ? f.sides.filter((s) => s !== side) : [...f.sides, side] }));
  /** The form's label for the field a refusal names (the keys `setup-fab` validates). */
  const fabLabel = (key: string): string => {
    switch (key) {
      case "minTrack":
        return t("fab.minTrack");
      case "minSpace":
        return t("fab.minSpace");
      case "minDrill":
        return t("fab.minDrill");
      case "minAnnularRing":
        return t("fab.minAnnularRing");
      case "maxLayers":
        return t("fab.maxLayers");
      case "lead time":
        return t("fab.leadTimeDays");
      default:
        return key;
    }
  };

  async function save() {
    setSaving(true);
    setToast(null);
    try {
      let next = withNetClassRows(graph, classes, (name) => t("error.needsNets", { name }));
      if (typeof thickness === "number") {
        const board = new DocumentBoard(next);
        board.setThickness(thickness);
        next = board.graph;
      }
      next = withFabRow(next, fab, {
        number: (field) => t("fab.error.number", { field: fabLabel(field) }),
        thicknesses: () => t("fab.error.thicknesses"),
        price: (row) => t("fab.error.price", { row }),
        house: () => t("fab.error.house"),
      });
      await saveBoard(next);
      setToast({ msg: t("save.success"), ok: true });
    } catch (e) {
      setToast({ msg: e instanceof Error ? e.message : String(e), ok: false });
    } finally {
      setSaving(false);
    }
  }

  if (error)
    return (
      <div className="container">
        <div className="card" style={{ borderColor: "var(--red)" }}>
          <strong>{t("error.unavailableTitle")}</strong>
          <div className="muted" style={{ marginTop: 6 }}>
            {error}
          </div>
        </div>
      </div>
    );

  const cols: { key: NumField; label: string }[] = [
    { key: "clearance", label: t("netClasses.columns.clearance") },
    { key: "width", label: t("netClasses.columns.trackWidth") },
    { key: "viaDiameter", label: t("netClasses.columns.viaDiameter") },
    { key: "viaDrill", label: t("netClasses.columns.viaDrill") },
  ];

  return (
    <div className="container cagi-inspector eda-setup">
      <div className="section-title">{t("title")}</div>
      <div className="eda-setup-board">
        <label>
          {t("thickness.label")}
          <input
            type="number"
            step="0.01"
            min="0.1"
            max="20"
            value={thickness ?? ""}
            placeholder="1.6"
            onChange={(e) =>
              setThickness(e.target.value.trim() === "" ? undefined : Number(e.target.value))
            }
            disabled={!canEdit}
          />
        </label>
        {layers !== undefined && (
          <span className="muted">{t("copperLayers", { count: layers })}</span>
        )}
      </div>

      <div className="section-title">{t("netClasses.title")}</div>
      {/* One table, no card around it: the cells hold underlined fields whose text starts on the column's left
          edge, so the header, the fields and the section title share one edge each. */}
      <div className="eda-setup-scroll">
        <table className="meta eda-setup-table">
          <thead>
            <tr>
              <th>{t("netClasses.columns.name")}</th>
              {cols.map((c) => (
                <th key={c.key} className="num">
                  {c.label}
                </th>
              ))}
              <th title={t("netClasses.columns.netsHint")}>{t("netClasses.columns.nets")}</th>
              <th aria-label={t("netClasses.deleteRow")}></th>
            </tr>
          </thead>
          <tbody>
            {classes.map((row, i) => (
              <tr key={i}>
                <td>
                  <input
                    aria-label={t("netClasses.columns.name")}
                    value={row.name ?? ""}
                    onChange={(e) => updateName(i, e.target.value)}
                    disabled={!canEdit}
                  />
                </td>
                {cols.map((c) => (
                  <td key={c.key} className="num">
                    <input
                      aria-label={c.label}
                      type="number"
                      step="0.01"
                      value={row[c.key] ?? ""}
                      onChange={(e) => updateNum(i, c.key, e.target.value)}
                      disabled={!canEdit}
                    />
                  </td>
                ))}
                <td>
                  <input
                    aria-label={t("netClasses.columns.nets")}
                    title={t("netClasses.columns.netsHint")}
                    value={row.netsText ?? row.nets.join(", ")}
                    onChange={(e) =>
                      setClasses((cs) =>
                        cs.map((c, j) =>
                          j === i
                            ? {
                                ...c,
                                netsText: e.target.value,
                                nets: e.target.value
                                  .split(",")
                                  .map((n) => n.trim())
                                  .filter(Boolean),
                              }
                            : c,
                        ),
                      )
                    }
                    disabled={!canEdit}
                  />
                </td>
                <td>
                  <button
                    className="btn sm eda-icon-btn"
                    onClick={() => deleteRow(i)}
                    aria-label={t("netClasses.deleteRow")}
                    title={t("netClasses.deleteRow")}
                    disabled={!canEdit}
                  >
                    <Trash2 size={13} />
                  </button>
                </td>
              </tr>
            ))}
            {classes.length === 0 && (
              <tr>
                <td colSpan={cols.length + 3} className="muted">
                  {t("netClasses.empty")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="eda-setup-actions">
        <button className="btn sm" onClick={addClass} disabled={!canEdit}>
          {t("netClasses.addClass")}
        </button>
      </div>

      <div className="section-title">{t("fab.title")}</div>
      <div className="eda-setup-fab">
        <label>
          {t("fab.house")}
          <input value={fab.house ?? ""} aria-label={t("fab.house")} placeholder={t("fab.housePlaceholder")} onChange={(e) => editFab({ house: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.currency")}
          <input value={fab.currency ?? ""} aria-label={t("fab.currency")} placeholder="USD" maxLength={3} onChange={(e) => editFab({ currency: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.source")}
          <input value={fab.source ?? ""} aria-label={t("fab.source")} placeholder={t("fab.sourcePlaceholder")} onChange={(e) => editFab({ source: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.date")}
          <input value={fab.date ?? ""} aria-label={t("fab.date")} placeholder="2026-10-23" onChange={(e) => editFab({ date: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.leadTimeDays")}
          <input type="number" min="0" step="1" value={fab.leadTimeDays ?? ""} aria-label={t("fab.leadTimeDays")} onChange={(e) => editFab({ leadTimeDays: fabNumber(e.target.value) })} disabled={!canEdit} />
        </label>
      </div>
      <div className="eda-setup-prices">
        <div className="panel-h">{t("fab.prices.title")}</div>
        {fab.prices.map((p, i) => (
          <div className="eda-setup-price" key={i}>
            <label>
              {t("fab.prices.quantity")}
              <input type="number" min="1" step="1" value={p.quantity ?? ""} aria-label={t("fab.prices.quantity")} onChange={(e) => editPrice(i, { quantity: fabNumber(e.target.value) })} disabled={!canEdit} />
            </label>
            <label>
              {t("fab.prices.unitPrice")}
              <input type="number" min="0" step="0.01" value={p.unitPrice ?? ""} aria-label={t("fab.prices.unitPrice")} onChange={(e) => editPrice(i, { unitPrice: fabNumber(e.target.value) })} disabled={!canEdit} />
            </label>
            <label>
              {t("fab.prices.unitPriceHigh")}
              <input type="number" min="0" step="0.01" value={p.unitPriceHigh ?? ""} aria-label={t("fab.prices.unitPriceHigh")} onChange={(e) => editPrice(i, { unitPriceHigh: fabNumber(e.target.value) })} disabled={!canEdit} />
            </label>
            <button
              className="btn sm eda-icon-btn"
              onClick={() => setFab((f) => ({ ...f, prices: f.prices.filter((_, j) => j !== i) }))}
              aria-label={t("fab.prices.remove")}
              title={t("fab.prices.remove")}
              disabled={!canEdit}
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        <button className="btn sm" onClick={() => setFab((f) => ({ ...f, prices: [...f.prices, {}] }))} disabled={!canEdit}>
          {t("fab.prices.add")}
        </button>
      </div>
      <div className="eda-setup-fab">
        <label>
          {t("fab.finish")}
          <input value={fab.finish ?? ""} aria-label={t("fab.finish")} placeholder="ENIG" onChange={(e) => editFab({ finish: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.mask")}
          <input value={fab.mask ?? ""} aria-label={t("fab.mask")} placeholder={t("fab.maskPlaceholder")} onChange={(e) => editFab({ mask: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.silk")}
          <input value={fab.silk ?? ""} aria-label={t("fab.silk")} placeholder={t("fab.silkPlaceholder")} onChange={(e) => editFab({ silk: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.minTrack")}
          <input type="number" min="0" step="0.01" value={fab.minTrack ?? ""} aria-label={t("fab.minTrack")} onChange={(e) => editFab({ minTrack: fabNumber(e.target.value) })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.minSpace")}
          <input type="number" min="0" step="0.01" value={fab.minSpace ?? ""} aria-label={t("fab.minSpace")} onChange={(e) => editFab({ minSpace: fabNumber(e.target.value) })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.minDrill")}
          <input type="number" min="0" step="0.01" value={fab.minDrill ?? ""} aria-label={t("fab.minDrill")} onChange={(e) => editFab({ minDrill: fabNumber(e.target.value) })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.minAnnularRing")}
          <input type="number" min="0" step="0.01" value={fab.minAnnularRing ?? ""} aria-label={t("fab.minAnnularRing")} onChange={(e) => editFab({ minAnnularRing: fabNumber(e.target.value) })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.maxLayers")}
          <input type="number" min="1" step="1" value={fab.maxLayers ?? ""} aria-label={t("fab.maxLayers")} onChange={(e) => editFab({ maxLayers: fabNumber(e.target.value) })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.thicknesses")}
          <input value={fab.thicknesses ?? ""} aria-label={t("fab.thicknesses")} placeholder="0.8, 1.0, 1.6" onChange={(e) => editFab({ thicknesses: e.target.value })} disabled={!canEdit} />
        </label>
      </div>

      <div className="section-title">{t("fab.assembly.title")}</div>
      <div className="eda-setup-fab">
        <label>
          {t("fab.assembly.house")}
          <input value={fab.assemblyHouse ?? ""} aria-label={t("fab.assembly.house")} onChange={(e) => editFab({ assemblyHouse: e.target.value })} disabled={!canEdit} />
        </label>
        <div className="eda-setup-checkbox">
          <span>{t("fab.assembly.sides")}</span>
          <span>
            <label>
              <input type="checkbox" checked={fab.sides.includes("top")} onChange={() => toggleSide("top")} disabled={!canEdit} />
              {t("fab.assembly.top")}
            </label>
            <label>
              <input type="checkbox" checked={fab.sides.includes("bottom")} onChange={() => toggleSide("bottom")} disabled={!canEdit} />
              {t("fab.assembly.bottom")}
            </label>
          </span>
        </div>
      </div>

      <div className="section-title">{t("fab.inspection.title")}</div>
      <div className="eda-setup-fab">
        <label>
          {t("fab.inspection.electrical")}
          <select value={fab.electrical ?? ""} aria-label={t("fab.inspection.electrical")} onChange={(e) => editFab({ electrical: e.target.value })} disabled={!canEdit}>
            <option value="">{t("fab.notStated")}</option>
            <option value="flying-probe">{t("fab.inspection.flyingProbe")}</option>
            <option value="fixture">{t("fab.inspection.fixture")}</option>
            <option value="none">{t("fab.inspection.none")}</option>
          </select>
        </label>
        <label>
          {t("fab.inspection.procedure")}
          <input value={fab.procedure ?? ""} aria-label={t("fab.inspection.procedure")} onChange={(e) => editFab({ procedure: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.inspection.acceptance")}
          <input value={fab.acceptance ?? ""} aria-label={t("fab.inspection.acceptance")} onChange={(e) => editFab({ acceptance: e.target.value })} disabled={!canEdit} />
        </label>
      </div>

      <div className="section-title">{t("fab.compliance.title")}</div>
      <div className="eda-setup-fab">
        <label>
          {t("fab.compliance.rohs")}
          <select value={fab.rohs ?? ""} aria-label={t("fab.compliance.rohs")} onChange={(e) => editFab({ rohs: e.target.value })} disabled={!canEdit}>
            <option value="">{t("fab.notStated")}</option>
            <option value="compliant">{t("fab.compliance.compliant")}</option>
            <option value="exempt">{t("fab.compliance.exempt")}</option>
            <option value="non-compliant">{t("fab.compliance.nonCompliant")}</option>
            <option value="unknown">{t("fab.compliance.unknown")}</option>
          </select>
        </label>
        <label>
          {t("fab.compliance.reach")}
          <select value={fab.reach ?? ""} aria-label={t("fab.compliance.reach")} onChange={(e) => editFab({ reach: e.target.value })} disabled={!canEdit}>
            <option value="">{t("fab.notStated")}</option>
            <option value="compliant">{t("fab.compliance.compliant")}</option>
            <option value="svhc">{t("fab.compliance.svhc")}</option>
            <option value="non-compliant">{t("fab.compliance.nonCompliant")}</option>
            <option value="unknown">{t("fab.compliance.unknown")}</option>
          </select>
        </label>
        <label>
          {t("fab.compliance.eccn")}
          <input value={fab.eccn ?? ""} aria-label={t("fab.compliance.eccn")} placeholder="EAR99" onChange={(e) => editFab({ eccn: e.target.value })} disabled={!canEdit} />
        </label>
      </div>

      <div className="section-title">{t("fab.shipping.title")}</div>
      <div className="eda-setup-fab">
        <label>
          {t("fab.shipping.hsCode")}
          <input value={fab.hsCode ?? ""} aria-label={t("fab.shipping.hsCode")} placeholder="8473.30" onChange={(e) => editFab({ hsCode: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.shipping.origin")}
          <input value={fab.origin ?? ""} aria-label={t("fab.shipping.origin")} placeholder="CN" maxLength={2} onChange={(e) => editFab({ origin: e.target.value })} disabled={!canEdit} />
        </label>
        <label>
          {t("fab.shipping.hazmat")}
          <input value={fab.hazmat ?? ""} aria-label={t("fab.shipping.hazmat")} placeholder={t("fab.shipping.hazmatPlaceholder")} onChange={(e) => editFab({ hazmat: e.target.value })} disabled={!canEdit} />
        </label>
      </div>

      <div className="eda-setup-actions">
        <button className="btn sm primary" onClick={save} disabled={saving || !canEdit}>
          {saving ? t("save.saving") : t("save.save")}
        </button>
        {toast && (
          <span role="status" style={{ color: toast.ok ? "var(--green)" : "var(--red)" }}>
            {toast.msg}
          </span>
        )}
      </div>
    </div>
  );
}
