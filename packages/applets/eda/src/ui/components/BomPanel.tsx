"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { RefFileMeta, RefScope } from "@commandagi/document/references";
import { OpPanel, toastError, toastSuccess, track } from "@commandagi/appkit-ui";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { OperationPanelBody, type PickContext } from "@commandagi/appkit-ui/operations";
import { BOM_OPERATIONS, type BomOperationContext } from "../../operations";
import { useTranslations } from "../../messages";
import PartSuppliers from "./PartSuppliers";
import { FileDown } from "lucide-react";
import { IconAction } from "@commandagi/appkit-ui/studio/creative";

/** A footprint as the BOM cares about it. */
export interface BomFp {
  ref: string;
  value: string;
  libId: string;
  ipn?: string;
  manufacturer?: string;
  mpn?: string;
  /** Every field the part carries, by name: its identity and its supplier offers (`docs/formats.md` § logistics). */
  properties?: Record<string, string>;
}

interface BomRow {
  id: string;
  value: string;
  footprint: string;
  refs: string[];
  ipn: string;
  manufacturer: string;
  mpn: string;
  properties: Record<string, string>;
}

interface CatalogSource {
  id: string;
  name: string;
  configured: boolean;
}

interface CatalogOffer {
  id: string;
  manufacturerPartId: string;
  supplier: string;
  sku: string;
  packaging?: string;
  stock?: number;
  leadTimeDays?: number;
  currency: string;
  priceBreaks: Array<{ quantity: number; unitPrice: number }>;
}

interface CatalogDocument {
  schema: "commandagi.component-catalog/v1";
  id: string;
  name: string;
  source: { kind: "file" | "api"; provider: string; locator?: string };
  engineeringParts: Array<{ id: string; approvedManufacturerPartIds: string[] }>;
  manufacturerParts: Array<{ id: string; manufacturer: string; mpn: string }>;
  offers: CatalogOffer[];
}

interface BomLock {
  generatedAt: string;
  buildQuantity: number;
  selections: Array<{
    lineId: string;
    manufacturerPartId: string;
    manufacturer?: string;
    mpn?: string;
    offerId: string;
    supplier: string;
    sku: string;
    orderedQuantity: number;
    unitPrice: number;
    extendedPrice: number;
    currency: string;
    packaging?: string;
    stock?: number;
    leadTimeDays?: number;
  }>;
  unresolved: Array<{ lineId: string; reason: string }>;
  totals: Record<string, number>;
  estimatedLandedTotals: Record<string, number>;
}

interface BomQuote {
  schema: "commandagi.bom-quote/v1";
  bom: {
    id: string;
    name: string;
    lines: Array<{
      id: string;
      quantity: number;
      refs: string[];
      engineeringPartId?: string;
      manufacturer?: string;
      mpn?: string;
      value?: string;
      footprint?: string;
    }>;
  };
  catalog: CatalogDocument;
  lock: BomLock;
  searches: Array<{
    lineId: string;
    sources: Array<{
      id: string;
      name: string;
      status: "ok" | "unconfigured" | "unknown" | "error";
    }>;
  }>;
}

interface ImportPreview {
  originalFile: RefFileMeta;
  preview: {
    format: string;
    rowCount: number;
    columns: Array<{ source: string; field?: string }>;
    summary: {
      engineeringParts: number;
      manufacturerParts: number;
      offers: number;
      suppliers: string[];
    };
  };
}

/** Natural ref sort: alpha prefix then numeric suffix (R1 < R2 < R10). */
function compareRefs(a: string, b: string): number {
  const ma = /^([A-Za-z]+)(\d+)/.exec(a);
  const mb = /^([A-Za-z]+)(\d+)/.exec(b);
  if (ma && mb && ma[1] === mb[1]) return Number(ma[2]) - Number(mb[2]);
  return a < b ? -1 : a > b ? 1 : 0;
}

function groupRows(fps: BomFp[]): BomRow[] {
  const groups = new Map<string, BomRow>();
  for (const fp of fps) {
    if (!fp.ref) continue;
    const footprint = fp.libId ? fp.libId.split(":").pop() || fp.libId : "";
    const ipn = fp.ipn?.trim() ?? "";
    const manufacturer = fp.manufacturer?.trim() ?? "";
    const mpn = fp.mpn?.trim() ?? "";
    const key = `${ipn}\u0000${manufacturer}\u0000${mpn}\u0000${fp.value}\u0000${footprint}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        id: `line-${groups.size + 1}`,
        value: fp.value,
        footprint,
        refs: [],
        ipn,
        manufacturer,
        mpn,
        properties: fp.properties ?? {},
      };
      groups.set(key, group);
    }
    group.refs.push(fp.ref);
  }
  const rows = [...groups.values()];
  for (const row of rows) row.refs.sort(compareRefs);
  rows.sort((a, b) => compareRefs(a.refs[0] || a.value, b.refs[0] || b.value));
  return rows.map((row, index) => ({ ...row, id: `line-${index + 1}` }));
}

function jsonHeaders(): HeadersInit {
  return { "content-type": "application/json", accept: "application/json" };
}

async function jsonResponse<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}

function catalogFile(file: RefFileMeta): boolean {
  return /\.(catalog\.json|csv|tsv|json|jsonl|ndjson)$/i.test(file.name);
}

function normalizedCatalogFile(file: RefFileMeta): boolean {
  return /\.catalog\.json$/i.test(file.name);
}

interface Props {
  /** False with no account signed in here: the catalog service is not asked for (EditorSurfaceProps.accountServices). */
  accountServices?: boolean;
  footprints: BomFp[];
  boardName: string;
  /** The circuit file's Drive id; the saved product BOM links here outside the KiCad source text. */
  fileId?: string;
  onExportCsv: () => void;
  onExportArtifact: (data: string, name: string, contentType?: string) => Promise<void>;
  listFiles?: (scope: RefScope, pathPrefix?: string) => Promise<RefFileMeta[]>;
  onSetIdentity?: (
    refs: string[],
    identity: { ipn: string; manufacturer: string; mpn: string },
  ) => void;
  /**
   * The row's parts' supplier offers as one edit (`[]`: none), written as their `<name> Part` and `<name> Terms`
   * fields (`docs/formats.md` § logistics). Absent: the panel lists no offers.
   */
  onSetOffers?: (refs: string[], offers: Record<string, unknown>[], alternates: Record<string, unknown>[], need?: Record<string, number>) => void;
  /** The editor's op-panel root (`data-op-root`): this panel is drawn in the shell's dock, outside it. */
  opRoot?: () => HTMLElement | null;
}

const OVERRIDE_OFFER = BOM_OPERATIONS[0];

/** Live BOM, private-catalog import, federated quote, offer override, and reproducible lock export. */
export default function BomPanel({
  accountServices = true,
  footprints,
  boardName,
  fileId,
  onExportCsv,
  onExportArtifact,
  listFiles,
  onSetIdentity,
  onSetOffers,
  opRoot,
}: Props) {
  const t = useTranslations("editors.eda.bomPanel");
  const tf = useFullKeys("");
  const [query, setQuery] = useState("");
  const [sources, setSources] = useState<CatalogSource[]>([]);
  const [selectedSources, setSelectedSources] = useState<Set<string>>(new Set());
  const [files, setFiles] = useState<RefFileMeta[]>([]);
  const [selectedCatalogs, setSelectedCatalogs] = useState<Set<string>>(new Set());
  const [catalogsOpen, setCatalogsOpen] = useState(false);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [buildQuantity, setBuildQuantity] = useState(1);
  const [preferredSupplier, setPreferredSupplier] = useState("");
  const [authorizedOnly, setAuthorizedOnly] = useState(false);
  // ELIGIBILITY, not the answer to "does this bind" (that still follows from `liableParty` alone,
  // `packages/domain/core/src/bom-catalog.ts` `BomPolicy.bindingOnly`'s own header). Without this filter a
  // relisted offer's markup means it always loses on price to the observed distributor row it was
  // relisted from, so a buyer who actually wants a quote somebody will honour has no way to ask for
  // one through this panel — the same gap W15d closed for `/catalogs/quote` itself.
  const [bindingOnly, setBindingOnly] = useState(false);
  const [maxLeadTimeDays, setMaxLeadTimeDays] = useState("");
  const [policyOpen, setPolicyOpen] = useState(false);
  const [busy, setBusy] = useState<"quote" | "files" | "preview" | "import" | null>(null);
  const [quote, setQuote] = useState<BomQuote | null>(null);
  const [overrides, setOverrides] = useState<
    Array<{ lineId: string; offerId: string; reason: string }>
  >([]);
  const [editingIdentity, setEditingIdentity] = useState<string | null>(null);
  const [editingOffers, setEditingOffers] = useState<string | null>(null);
  const [identityDraft, setIdentityDraft] = useState({ ipn: "", manufacturer: "", mpn: "" });

  const rows = useMemo(() => groupRows(footprints), [footprints]);
  const q = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      q
        ? rows.filter((row) =>
            `${row.value} ${row.footprint} ${row.refs.join(" ")}`.toLowerCase().includes(q),
          )
        : rows,
    [rows, q],
  );
  const totalParts = rows.reduce((count, row) => count + row.refs.length, 0);
  const stem = boardName.replace(/\.[^.]+$/, "");

  useEffect(() => {
    // No account here (a signed-out visitor): there is no catalog service to ask, and asking would be a 401.
    if (!accountServices) return;
    let active = true;
    fetch("/platform/v1/catalogs", { cache: "no-store" })
      .then((response) => jsonResponse<{ sources: CatalogSource[] }>(response))
      .then((result) => {
        if (!active) return;
        setSources(result.sources);
        setSelectedSources(
          new Set(result.sources.filter((source) => source.configured).map((source) => source.id)),
        );
      })
      .catch(() => {
        // The CSV BOM remains useful when the host has no authenticated catalog service.
      });
    return () => {
      active = false;
    };
  }, [accountServices]);

  const loadFiles = useCallback(async () => {
    if (!listFiles) return;
    setBusy("files");
    try {
      const next = (await listFiles("folder")).filter(catalogFile);
      setFiles(next);
      setSelectedCatalogs((current) => {
        const selected = new Set(current);
        for (const file of next) if (normalizedCatalogFile(file)) selected.add(file.id);
        return selected;
      });
    } catch {
      toastError(t("catalogs.listError"));
    } finally {
      setBusy(null);
    }
  }, [listFiles, t]);

  useEffect(() => {
    if (catalogsOpen && files.length === 0) void loadFiles();
  }, [catalogsOpen, files.length, loadFiles]);

  const previewImport = useCallback(
    async (file: RefFileMeta) => {
      setBusy("preview");
      try {
        const result = await jsonResponse<ImportPreview>(
          await fetch("/platform/v1/catalogs/import/preview", {
            method: "POST",
            headers: jsonHeaders(),
            body: JSON.stringify({ fileId: file.id }),
          }),
        );
        setPreview(result);
        track("eda_catalog_import_previewed", {
          format: result.preview.format,
          rows: result.preview.rowCount,
        });
      } catch {
        toastError(t("catalogs.previewError", { name: file.name }));
      } finally {
        setBusy(null);
      }
    },
    [t],
  );

  const importPreviewed = useCallback(async () => {
    if (!preview) return;
    setBusy("import");
    try {
      const result = await jsonResponse<{ normalizedFile: RefFileMeta }>(
        await fetch("/platform/v1/catalogs/import", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ fileId: preview.originalFile.id }),
        }),
      );
      setSelectedCatalogs((current) => new Set([...current, result.normalizedFile.id]));
      setPreview(null);
      await loadFiles();
      toastSuccess(t("catalogs.importSuccess", { name: result.normalizedFile.name }));
      track("eda_catalog_imported", { source: preview.originalFile.name });
    } catch {
      toastError(t("catalogs.importError"));
    } finally {
      setBusy(null);
    }
  }, [loadFiles, preview, t]);

  const runQuote = useCallback(
    async (nextOverrides = overrides) => {
      if (rows.length === 0) return;
      setBusy("quote");
      try {
        const bom = {
          id: `board:${stem}`,
          name: `${stem} BOM`,
          lines: rows.map((row) => ({
            id: row.id,
            quantity: row.refs.length,
            refs: row.refs,
            value: row.value || undefined,
            footprint: row.footprint || undefined,
            engineeringPartId: row.ipn || undefined,
            manufacturer: row.manufacturer || undefined,
            mpn: row.mpn || undefined,
          })),
        };
        const result = await jsonResponse<BomQuote>(
          await fetch("/platform/v1/catalogs/quote", {
            method: "POST",
            headers: jsonHeaders(),
            body: JSON.stringify({
              bom,
              sources: [...selectedSources],
              catalogFileIds: [...selectedCatalogs],
              buildQuantity,
              policy: {
                preferredSuppliers: preferredSupplier ? [preferredSupplier] : [],
                authorizedOnly,
                bindingOnly,
                maxLeadTimeDays: maxLeadTimeDays ? Number(maxLeadTimeDays) : undefined,
                currency: "USD",
                preferredSupplierPremiumPercent: preferredSupplier ? 5 : 0,
              },
              overrides: nextOverrides,
            }),
          }),
        );
        setQuote(result);
        setOverrides(nextOverrides);
        track("eda_bom_quoted", {
          lines: rows.length,
          resolved: result.lock.selections.length,
          unresolved: result.lock.unresolved.length,
          buildQuantity,
        });
        if (result.lock.selections.length === 0) {
          toastError(t("quote.noOffers"));
        }
      } catch {
        toastError(t("quote.failed"));
      } finally {
        setBusy(null);
      }
    },
    [
      authorizedOnly,
      bindingOnly,
      buildQuantity,
      maxLeadTimeDays,
      overrides,
      preferredSupplier,
      rows,
      selectedCatalogs,
      selectedSources,
      stem,
      t,
    ],
  );

  const offersForLine = useCallback(
    (lineId: string): CatalogOffer[] => {
      if (!quote) return [];
      const line = quote.bom.lines.find((candidate) => candidate.id === lineId);
      const engineering = quote.catalog.engineeringParts.find(
        (part) => part.id === line?.engineeringPartId,
      );
      const manufacturerIds = new Set(engineering?.approvedManufacturerPartIds ?? []);
      return quote.catalog.offers
        .filter((offer) => manufacturerIds.has(offer.manufacturerPartId))
        .sort((a, b) => a.supplier.localeCompare(b.supplier) || a.sku.localeCompare(b.sku));
    },
    [quote],
  );

  // Another offer for a line is the declared Override offer operation (operations.ts): choosing one in the line's list
  // opens its panel with the line and the offer, and the panel asks why.
  const [overriding, setOverriding] = useState<{ line: string; offer: string } | null>(null);
  const chooseOffer = useCallback(
    (lineId: string, offerId: string) => {
      const current = quote?.lock.selections.find((selection) => selection.lineId === lineId);
      setOverriding(offerId === current?.offerId ? null : { line: lineId, offer: offerId });
    },
    [quote],
  );
  const overrideContext = useMemo<BomOperationContext>(
    () => ({
      overrides,
      requote: async (next) => {
        track("eda_bom_offer_overridden", { lineId: next.at(-1)?.lineId });
        await runQuote(next);
      },
    }),
    [overrides, runQuote],
  );
  const overridePicks = useMemo<PickContext>(
    () => ({
      bomLine: {
        value: () => overriding?.line,
        describe: (id) => rows.find((row) => row.id === id)?.refs.join(", ") ?? String(id),
      },
      offer: {
        value: () => overriding?.offer,
        options: () =>
          (overriding ? offersForLine(overriding.line) : []).map((offer) => ({ value: offer.id, label: `${offer.supplier} · ${offer.sku}` })),
      },
    }),
    [offersForLine, overriding, rows],
  );

  const saveArtifact = useCallback(
    async (kind: "bom" | "lock") => {
      if (!quote) return;
      let payload: unknown = quote.lock;
      if (kind === "bom") {
        const made = await jsonResponse<{ bom: unknown }>(
          await fetch("/platform/v1/boms/from-purchase-list", {
            method: "POST",
            headers: jsonHeaders(),
            body: JSON.stringify({
              list: quote.bom,
              catalog: quote.catalog,
              artifactName: boardName,
              artifactFormat: "circuit",
              source: fileId
                ? {
                    id: `eda:${fileId}`,
                    kind: "drive-file",
                    provider: "commandagi-eda",
                    locator: `drive:${fileId}`,
                    mode: "linked",
                    refreshPolicy: "manual",
                    writable: false,
                  }
                : undefined,
            }),
          }),
        );
        payload = made.bom;
      }
      const name = `${stem}.${kind === "bom" ? "bom" : "bom-lock"}.json`;
      await onExportArtifact(JSON.stringify(payload, null, 2), name, "application/json");
      toastSuccess(t("save.success", { name }));
      track("eda_bom_artifact_saved", {
        kind,
        schema: kind === "bom" ? "commandagi.bom" : "commandagi.bom-lock/v1",
        linkedDesign: kind === "bom" && Boolean(fileId),
      });
    },
    [boardName, fileId, onExportArtifact, quote, stem, t],
  );

  return (
    <div className="bom-panel">
      <div className="bom-head">
        <input
          aria-label={t("search.placeholder")}
          placeholder={t("search.placeholder")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <IconAction label={t("exportCsv.title")} onClick={onExportCsv} disabled={rows.length === 0}>
          <FileDown size={14} />
        </IconAction>
      </div>

      <div className="bom-count muted">{t("count", { lines: rows.length, parts: totalParts })}</div>

      <div className="bom-source-list" aria-label={t("sources.aria")}>
        {sources.map((source) => {
          const selected = selectedSources.has(source.id);
          return (
            <button
              key={source.id}
              type="button"
              className={`bom-source ${selected ? "active" : ""}`}
              disabled={!source.configured}
              title={
                source.configured
                  ? t("sources.includeTitle", { name: source.name })
                  : t("sources.unconfiguredTitle", { name: source.name })
              }
              onClick={() =>
                setSelectedSources((current) => {
                  const next = new Set(current);
                  if (selected) next.delete(source.id);
                  else next.add(source.id);
                  return next;
                })
              }
            >
              {source.name}
              <span>
                {source.configured
                  ? selected
                    ? t("sources.status.on")
                    : t("sources.status.off")
                  : t("sources.status.setup")}
              </span>
            </button>
          );
        })}
      </div>

      {listFiles && (
        <>
          <button
            type="button"
            className="bom-disclosure"
            onClick={() => setCatalogsOpen((open) => !open)}
          >
            {t("catalogs.disclosure")}
            <span>
              {selectedCatalogs.size || "—"} {catalogsOpen ? "▾" : "▸"}
            </span>
          </button>
          {catalogsOpen && (
            <div className="bom-catalog-files">
              {busy === "files" && <div className="muted">{t("catalogs.loading")}</div>}
              {busy !== "files" && files.length === 0 && (
                <div className="muted">{t("catalogs.empty")}</div>
              )}
              {files.map((file) =>
                normalizedCatalogFile(file) ? (
                  <label key={file.id} className="bom-file-row">
                    <input
                      type="checkbox"
                      checked={selectedCatalogs.has(file.id)}
                      onChange={(event) =>
                        setSelectedCatalogs((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(file.id);
                          else next.delete(file.id);
                          return next;
                        })
                      }
                    />
                    <span title={file.name}>{file.name}</span>
                  </label>
                ) : onSetIdentity ? (
                  <div key={file.id} className="bom-file-row">
                    <span title={file.name}>{file.name}</span>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={busy === "preview" || busy === "import"}
                      onClick={() => void previewImport(file)}
                    >
                      {t("catalogs.preview")}
                    </button>
                  </div>
                ) : null,
              )}
            </div>
          )}
        </>
      )}

      {preview && (
        <div className="bom-import-preview">
          <div>
            <strong>{preview.originalFile.name}</strong>
            <span>
              {t("import.rowSummary", {
                rows: preview.preview.rowCount,
                mpns: preview.preview.summary.manufacturerParts,
                offers: preview.preview.summary.offers,
              })}
            </span>
          </div>
          <div className="bom-mapping">
            {preview.preview.columns.map((column) => (
              <span key={column.source}>
                {column.source} → {column.field ?? t("import.mappingKept")}
              </span>
            ))}
          </div>
          <div className="bom-inline-actions">
            <button type="button" className="btn sm" onClick={() => setPreview(null)}>
              {t("import.cancel")}
            </button>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy === "import"}
              onClick={() => void importPreviewed()}
            >
              {busy === "import" ? t("import.importing") : t("import.importButton")}
            </button>
          </div>
        </div>
      )}

      <button
        type="button"
        className="bom-disclosure"
        onClick={() => setPolicyOpen((open) => !open)}
      >
        {t("policy.disclosure")}
        <span>{policyOpen ? "▾" : "▸"}</span>
      </button>
      {policyOpen && (
        <div className="bom-policy">
          <label>
            {t("policy.builds")}
            <input
              type="number"
              min={1}
              max={1000000}
              value={buildQuantity}
              onChange={(event) => setBuildQuantity(Math.max(1, Number(event.target.value) || 1))}
            />
          </label>
          <label>
            {t("policy.preferred")}
            <select
              value={preferredSupplier}
              onChange={(event) => setPreferredSupplier(event.target.value)}
            >
              <option value="">{t("policy.lowestCost")}</option>
              {sources.map((source) => (
                <option key={source.id} value={source.name}>
                  {source.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("policy.maxLeadDays")}
            <input
              type="number"
              min={0}
              placeholder={t("policy.anyPlaceholder")}
              value={maxLeadTimeDays}
              onChange={(event) => setMaxLeadTimeDays(event.target.value)}
            />
          </label>
          <label className="bom-check">
            <input
              type="checkbox"
              checked={authorizedOnly}
              onChange={(event) => setAuthorizedOnly(event.target.checked)}
            />
            {t("policy.authorizedOnly")}
          </label>
          <label className="bom-check">
            <input
              type="checkbox"
              checked={bindingOnly}
              onChange={(event) => setBindingOnly(event.target.checked)}
            />
            {t("policy.bindingOnly")}
          </label>
          <div className="muted">{t("policy.note")}</div>
        </div>
      )}

      <button
        type="button"
        className="btn primary bom-quote"
        disabled={
          rows.length === 0 ||
          busy === "quote" ||
          (selectedSources.size === 0 && selectedCatalogs.size === 0)
        }
        onClick={() => void runQuote()}
      >
        {busy === "quote" ? t("quote.quoting") : t("quote.button", { count: buildQuantity })}
      </button>

      {quote && (
        <>
          <div className="bom-quote-summary">
            <span>
              {t("quote.resolved", {
                resolved: quote.lock.selections.length,
                total: rows.length,
              })}
            </span>
            <span>
              {Object.entries(quote.lock.totals)
                .map(([currency, total]) => `${currency} ${total.toFixed(2)}`)
                .join(" · ") || t("quote.noTotal")}
            </span>
          </div>
          <div className="bom-source-status">
            {sources
              .filter((source) => selectedSources.has(source.id))
              .map((source) => {
                const statuses = quote.searches.flatMap((search) =>
                  search.sources
                    .filter((candidate) => candidate.id === source.id)
                    .map((candidate) => candidate.status),
                );
                const status = statuses.includes("error")
                  ? "error"
                  : statuses.includes("ok")
                    ? "ok"
                    : (statuses[0] ?? "unknown");
                return (
                  <span key={source.id} className={status === "ok" ? "" : "bad"}>
                    {source.name} {t(`sourceStatus.${status}`)}
                  </span>
                );
              })}
          </div>
        </>
      )}

      <div className="bom-list">
        {filtered.length === 0 ? (
          <div className="muted bom-empty">
            {rows.length === 0 ? t("list.empty") : t("list.noMatch")}
          </div>
        ) : (
          filtered.map((row) => {
            const selection = quote?.lock.selections.find(
              (candidate) => candidate.lineId === row.id,
            );
            const unresolved = quote?.lock.unresolved.find(
              (candidate) => candidate.lineId === row.id,
            );
            const offers = offersForLine(row.id);
            return (
              <div key={row.id} className="bom-row">
                <div className="bom-row-top">
                  <span className="bom-value">{row.value || "—"}</span>
                  <span className="bom-row-actions">
                    {onSetIdentity && (
                      <button
                        type="button"
                        className="bom-identity-button"
                        onClick={() => {
                          if (editingIdentity === row.id) {
                            setEditingIdentity(null);
                            return;
                          }
                          setIdentityDraft({
                            ipn: row.ipn,
                            manufacturer: row.manufacturer,
                            mpn: row.mpn,
                          });
                          setEditingIdentity(row.id);
                        }}
                      >
                        {row.ipn || row.mpn
                          ? t("list.identityButton")
                          : t("list.addIdentityButton")}
                      </button>
                    )}
                    <span className="bom-qty">×{row.refs.length}</span>
                  </span>
                </div>
                {onSetOffers && (
                  <div className="bom-inline-actions">
                    <button
                      type="button"
                      className="bom-suppliers-button"
                      onClick={() =>
                        setEditingOffers((open) => (open === row.id ? null : row.id))
                      }
                    >
                      {Object.keys(row.properties).some((name) => / (Part|Terms)$/.test(name))
                        ? t("list.suppliersButton")
                        : t("list.addSuppliersButton")}
                    </button>
                  </div>
                )}
                <div className="bom-fp">{row.footprint || "—"}</div>
                <div className="bom-refs">{row.refs.join(", ")}</div>
                {(row.ipn || row.mpn) && (
                  <div className="bom-identity">
                    {row.ipn && <span>{t("list.ipnValue", { ipn: row.ipn })}</span>}
                    {row.manufacturer && row.mpn && (
                      <span>
                        {row.manufacturer} · {row.mpn}
                      </span>
                    )}
                  </div>
                )}
                {editingIdentity === row.id && onSetIdentity && (
                  <div className="bom-identity-form">
                    <label>
                      {t("identityForm.ipnLabel")}
                      <input
                        value={identityDraft.ipn}
                        placeholder={t("identityForm.ipnPlaceholder")}
                        onChange={(event) =>
                          setIdentityDraft((draft) => ({ ...draft, ipn: event.target.value }))
                        }
                      />
                    </label>
                    <label>
                      {t("identityForm.manufacturerLabel")}
                      <input
                        value={identityDraft.manufacturer}
                        onChange={(event) =>
                          setIdentityDraft((draft) => ({
                            ...draft,
                            manufacturer: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label>
                      {t("identityForm.mpnLabel")}
                      <input
                        value={identityDraft.mpn}
                        onChange={(event) =>
                          setIdentityDraft((draft) => ({ ...draft, mpn: event.target.value }))
                        }
                      />
                    </label>
                    <div className="bom-inline-actions">
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => setEditingIdentity(null)}
                      >
                        {t("identityForm.cancel")}
                      </button>
                      <button
                        type="button"
                        className="btn sm primary"
                        onClick={() => {
                          onSetIdentity(row.refs, {
                            ipn: identityDraft.ipn.trim(),
                            manufacturer: identityDraft.manufacturer.trim(),
                            mpn: identityDraft.mpn.trim(),
                          });
                          setEditingIdentity(null);
                          setQuote(null);
                          setOverrides([]);
                          track("eda_bom_identity_updated", {
                            refs: row.refs.length,
                            hasIpn: Boolean(identityDraft.ipn.trim()),
                            hasMpn: Boolean(
                              identityDraft.manufacturer.trim() && identityDraft.mpn.trim(),
                            ),
                          });
                        }}
                      >
                        {t("identityForm.save")}
                      </button>
                    </div>
                  </div>
                )}
                {editingOffers === row.id && onSetOffers && (
                  <div className="bom-offers-form">
                    <PartSuppliers
                      fields={Object.entries(row.properties).map(([name, value]) => ({ name, value }))}
                      onOffers={(offers, alternates, need) => {
                        onSetOffers(row.refs, offers, alternates, need);
                        // A quote prices the offers it read when it was asked: the offers changed, so it does not.
                        setQuote(null);
                        setOverrides([]);
                        track("eda_bom_offers_updated", { refs: row.refs.length, offers: offers.length });
                      }}
                    />
                  </div>
                )}
                {selection && (
                  <div className="bom-offer">
                    <div>
                      <strong>{selection.supplier}</strong>
                      <span>{selection.sku}</span>
                    </div>
                    <span>
                      {t("list.orderSummary", {
                        currency: selection.currency,
                        price: selection.extendedPrice.toFixed(2),
                        qty: selection.orderedQuantity,
                      })}
                    </span>
                    {offers.length > 1 && (
                      <select
                        aria-label={t("list.offerAria", { refs: row.refs.join(", ") })}
                        value={overriding?.line === row.id ? overriding.offer : selection.offerId}
                        onChange={(event) => chooseOffer(row.id, event.target.value)}
                      >
                        {offers.map((offer) => (
                          <option key={offer.id} value={offer.id}>
                            {offer.supplier} · {offer.sku}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
                {unresolved && (
                  <div className="bom-unresolved">
                    {t("list.unresolvedPrefix", {
                      reason: unresolved.reason.replaceAll("_", " "),
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {quote && (
        <div className="bom-inline-actions">
          <button type="button" className="btn sm" onClick={() => void saveArtifact("bom")}>
            {t("save.bom")}
          </button>
          <button type="button" className="btn sm" onClick={() => void saveArtifact("lock")}>
            {t("save.lock")}
          </button>
        </div>
      )}
      <OpPanel
        id={OVERRIDE_OFFER.id}
        button={false}
        root={opRoot}
        open={!!overriding}
        onOpenChange={(open) => !open && setOverriding(null)}
        label={tf(OVERRIDE_OFFER.label)}
        render={(close) =>
          overriding && (
            <OperationPanelBody
              key={`${overriding.line}:${overriding.offer}`}
              op={OVERRIDE_OFFER}
              ctx={overrideContext}
              pick={overridePicks}
              values={overriding}
              onDone={close}
            />
          )
        }
      />
    </div>
  );
}
