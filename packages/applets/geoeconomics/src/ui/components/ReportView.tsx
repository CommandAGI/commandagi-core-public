"use client";
// The REPORT COMPOSER (spec §19) — a `.georeport.tsx` is a document of blocks: markdown + LIVE references to
// analytical artifacts (a scenario, a simulation, a saved view, a dataset). A live ref re-resolves from
// its source file every render; a FROZEN ref preserves the summary + source hash captured at freeze time.
// Opens as a center overlay over the workspace. Insert current view / active scenario / latest simulation.

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "../intl";
import { Icons, MarkdownTree, cn } from "@commandagi/ui";
import { parseMarkdown } from "@commandagi/world/markdown.js";
import { useGeo, useGeoStore } from "../lib/store";
import { hashString } from "@commandagi/app-geoeconomics/project-operations";
import { fmtPct, fmtValue } from "@commandagi/app-geoeconomics/format";
import { countryName } from "@commandagi/app-geoeconomics/world";
import type { CacheEntry } from "../lib/store";
import type {
  DatasetData,
  GeoFile,
  ReportData,
  ScenarioData,
  SimulationData,
  ViewData,
} from "@commandagi/app-geoeconomics/schemas";

type Block = ReportData["blocks"][number];

export function ReportView() {
  const t = useTranslations("app.geo.report");
  const openReport = useGeo((s) => s.openReport);
  const setOpenReport = useGeo((s) => s.setOpenReport);
  const cache = useGeo((s) => s.cache);
  const loadFile = useGeo((s) => s.loadFile);
  const writeFile = useGeo((s) => s.writeFile);
  const activeScenario = useGeo((s) => s.activeScenario);
  const geoStore = useGeoStore();

  const entry = openReport ? cache[openReport] : undefined;
  const file = entry && "ok" in entry && entry.ok ? (entry.file as GeoFile<"report">) : null;
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (file) setBlocks(file.data.blocks as Block[]);
  }, [openReport, file?.updatedAt]);

  if (!openReport) return null;

  const save = async () => {
    if (!file) return;
    await writeFile(openReport, { ...file, data: { blocks } });
    setDirty(false);
  };
  const edit = (next: Block[]) => {
    setBlocks(next);
    setDirty(true);
  };
  const add = (b: Block) => edit([...blocks, b]);
  const latestSim = findLatestSim(cache);

  return (
    <div className="bg-bg absolute inset-0 z-20 flex flex-col">
      <div className="border-line flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <Icons.FileText className="text-muted h-4 w-4" />
        <span className="text-text-strong text-sm font-semibold">
          {openReport.split("/").pop()}
        </span>
        {dirty && <span className="bg-warn h-1.5 w-1.5 rounded-full" title={t("unsaved")} />}
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={save}
            disabled={!dirty}
            className="rounded-pill bg-text-strong text-bg px-2.5 py-1 text-xs font-medium disabled:opacity-40"
          >
            {t("save")}
          </button>
          <button
            type="button"
            onClick={() => setOpenReport(null)}
            aria-label={t("close")}
            className="text-muted hover:text-text-strong"
          >
            <Icons.X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div className="cagi-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl px-6 py-6">
          {blocks.length === 0 && (
            <p className="text-muted py-8 text-center text-sm">{t("empty")}</p>
          )}
          {blocks.map((b, i) => (
            <BlockView
              key={i}
              block={b}
              cache={cache}
              loadFile={loadFile}
              onChange={(nb) => edit(blocks.map((x, j) => (j === i ? nb : x)))}
              onRemove={() => edit(blocks.filter((_, j) => j !== i))}
              onFreeze={(snapshot) =>
                edit(
                  blocks.map((x, j) =>
                    j === i && x.kind === "ref"
                      ? {
                          ...x,
                          frozen: !x.frozen,
                          snapshot: !x.frozen ? snapshot : undefined,
                          hash: !x.frozen ? String(hashString(snapshot)) : undefined,
                        }
                      : x,
                  ),
                )
              }
            />
          ))}
        </div>
      </div>

      {/* Insert toolbar. */}
      <div className="border-line flex shrink-0 flex-wrap items-center gap-1.5 border-t px-3 py-2">
        <span className="text-muted mr-1 text-xs font-medium uppercase tracking-wider">
          {t("insertLabel")}
        </span>
        <Ins onClick={() => add({ kind: "markdown", text: t("newTextBlockSeed") })}>
          {t("insertText")}
        </Ins>
        {activeScenario && (
          <Ins
            onClick={() =>
              add({ kind: "ref", refType: "scenario", path: activeScenario, frozen: false })
            }
          >
            {t("insertActiveScenario")}
          </Ins>
        )}
        {latestSim && (
          <Ins
            onClick={() =>
              add({ kind: "ref", refType: "simulation", path: latestSim, frozen: false })
            }
          >
            {t("insertLatestSimulation")}
          </Ins>
        )}
        <Ins
          onClick={async () => {
            const p = await geoStore.getState().saveView(`report-view-${Date.now().toString(36)}`);
            add({
              kind: "ref",
              refType: "view",
              path: p,
              frozen: false,
              title: t("mapViewTitle"),
            });
          }}
        >
          {t("insertCurrentView")}
        </Ins>
      </div>
    </div>
  );
}

function Ins({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-pill border-line text-text-soft hover:text-text-strong inline-flex items-center gap-1 border px-2 py-0.5 text-xs transition"
    >
      <Icons.Plus className="h-3 w-3" />
      {children}
    </button>
  );
}

function BlockView({
  block,
  cache,
  loadFile,
  onChange,
  onRemove,
  onFreeze,
}: {
  block: Block;
  cache: Record<string, CacheEntry>;
  loadFile: (p: string) => Promise<CacheEntry>;
  onChange: (b: Block) => void;
  onRemove: () => void;
  onFreeze: (snapshot: string) => void;
}) {
  const t = useTranslations("app.geo.report");
  const restoreView = useGeo((s) => s.restoreView);

  // Defined here (closing over `t`) rather than as a module-level function taking `t` as a parameter,
  // so check-catalog-freshness.mjs's static resolver can still see the t(...) calls.
  function refTypeLabel(refType: string): string {
    switch (refType) {
      case "scenario":
        return t("refType.scenario");
      case "simulation":
        return t("refType.simulation");
      case "view":
        return t("refType.view");
      case "dataset":
        return t("refType.dataset");
      default:
        return refType;
    }
  }

  /** Resolve a live ref to a rendered node + a plain-text summary (used for freezing). */
  function renderRef(
    block: Extract<Block, { kind: "ref" }>,
    cache: Record<string, CacheEntry>,
  ): { node: React.ReactNode; text: string } {
    const entry = cache[block.path];
    if (!entry || !("ok" in entry) || !entry.ok) return { node: null, text: t("resolving") };
    const data = entry.file.data;
    switch (block.refType) {
      case "scenario": {
        const s = data as ScenarioData;
        const text = t("scenarioSummary", {
          start: s.timeHorizon.start,
          end: s.timeHorizon.end,
          count: s.events.length,
          tags: s.tags.join(", ") || "—",
        });
        return { node: <p className="text-text-soft text-xs">{text}</p>, text };
      }
      case "simulation": {
        const s = data as SimulationData;
        const ranked = [...(s.output?.deltas ?? [])]
          .sort((a, b) => a.deltaPct - b.deltaPct)
          .slice(0, 5);
        const text = t("simulationSummary", {
          status: s.status,
          impacts: ranked.map((d) => `${countryName(d.entity)} ${fmtPct(d.deltaPct)}`).join(", "),
        });
        return {
          node: (
            <div className="text-xs">
              <div className="text-muted mb-1">
                {t("simulationStatusLine", {
                  status: s.status,
                  count: s.output?.deltas.length ?? 0,
                })}
              </div>
              {ranked.map((d) => (
                <div key={d.entity} className="flex justify-between">
                  <span className="text-text-soft">{countryName(d.entity)}</span>
                  <span className="text-text-strong tabular-nums">
                    {fmtPct(d.deltaPct)}{" "}
                    <span className="text-muted">
                      ({fmtValue(d.baseline)}→{fmtValue(d.scenario)})
                    </span>
                  </span>
                </div>
              ))}
            </div>
          ),
          text,
        };
      }
      case "view": {
        return {
          node: (
            <button
              type="button"
              onClick={() => restoreView(entry.file.data as ViewData)}
              className="rounded-pill border-line text-text-soft hover:text-text-strong inline-flex items-center gap-1 border px-2 py-0.5 text-xs"
            >
              <Icons.Crosshair className="h-3 w-3" /> {t("viewRestore")}
            </button>
          ),
          text: t("viewSummary"),
        };
      }
      case "dataset": {
        const d = data as DatasetData;
        const text = t("datasetSummary", {
          units: d.units,
          count: d.observations.length,
          source: d.provenance.source,
        });
        return { node: <p className="text-text-soft text-xs">{text}</p>, text };
      }
      default:
        return { node: null, text: `${block.refType} · ${block.path.split("/").pop()}` };
    }
  }

  useEffect(() => {
    if (block.kind === "ref" && !cache[block.path]) void loadFile(block.path);
  }, [block, cache, loadFile]);

  if (block.kind === "markdown") return <MarkdownBlock text={block.text} onChange={(text) => onChange({ kind: "markdown", text })} onRemove={onRemove} />;
  // ref block
  const live = renderRef(block, cache);
  const summaryText = block.frozen && block.snapshot ? block.snapshot : live.text;
  return (
    <div className="border-line bg-panel-2/20 group relative mb-3 rounded-2xl border p-3">
      <div className="mb-1 flex items-center gap-2">
        <span className="bg-panel-2 text-muted rounded px-1.5 py-0.5 text-xs font-medium uppercase tracking-wide">
          {refTypeLabel(block.refType)}
        </span>
        <span className="text-text-strong truncate text-xs font-medium">
          {block.title ?? block.path.split("/").pop()}
        </span>
        <span className={cn("ml-auto text-xs", block.frozen ? "text-warn" : "text-good")}>
          {block.frozen ? t("frozenState") : t("liveState")}
        </span>
        <button
          type="button"
          onClick={() => onFreeze(live.text)}
          title={block.frozen ? t("unfreezeTitle") : t("freezeTitle")}
          className="text-muted hover:text-text-strong"
        >
          <Icons.Bookmark className="h-3.5 w-3.5" />
        </button>
      </div>
      {live.node ?? <p className="text-text-soft whitespace-pre-wrap text-xs">{summaryText}</p>}
      {block.frozen && block.hash && (
        <p className="text-muted mt-1 text-xs">{t("sourceHash", { hash: block.hash })}</p>
      )}
      <RemoveBtn onRemove={onRemove} />
    </div>
  );
}

/**
 * A block of words. It reads as Markdown; focus (a click, or Tab) opens its source in place, and leaving the source
 * shows the words again. An empty block stays open, so a new one is ready to type in.
 */
function MarkdownBlock({ text, onChange, onRemove }: { text: string; onChange: (text: string) => void; onRemove: () => void }) {
  const [editing, setEditing] = useState(false);
  const tree = useMemo(() => parseMarkdown(text), [text]);
  const open = editing || !text.trim();
  return (
    <div className="group relative mb-3">
      {open ? (
        <textarea
          autoFocus={editing}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setEditing(false)}
          rows={Math.max(2, text.split("\n").length)}
          className="text-text-strong focus:border-line w-full resize-none rounded-xl border border-transparent bg-transparent px-3 py-2 text-sm leading-relaxed outline-none"
        />
      ) : (
        <div tabIndex={0} onFocus={() => setEditing(true)} className="text-text-strong cursor-text px-3 py-2 text-sm leading-relaxed" data-report-words="">
          <MarkdownTree tree={tree} />
        </div>
      )}
      <RemoveBtn onRemove={onRemove} />
    </div>
  );
}

function RemoveBtn({ onRemove }: { onRemove: () => void }) {
  const t = useTranslations("app.geo.report");
  return (
    <button
      type="button"
      onClick={onRemove}
      aria-label={t("removeBlock")}
      className="text-muted hover:text-bad absolute right-1 top-1 opacity-0 transition group-hover:opacity-100"
    >
      <Icons.Trash className="h-3.5 w-3.5" />
    </button>
  );
}

function findLatestSim(cache: Record<string, CacheEntry>): string | null {
  let best: { path: string; at: string } | null = null;
  for (const [p, e] of Object.entries(cache)) {
    if (!p.endsWith(".simulation") || !("ok" in e) || !e.ok) continue;
    const d = e.file.data as SimulationData;
    if (d.status !== "complete") continue;
    if (!best || d.startedAt > best.at) best = { path: p, at: d.startedAt };
  }
  return best?.path ?? null;
}
