"use client";

/**
 * The project's operations in one row over the studio (docs/operations-and-tools.md § geoeconomics): a scenario, a run,
 * an import, a model's fit. Each tile is the button of its operation's panel, drawn from the declaration
 * (`OperationPanelBody` in `OpPanel`); the tile also lists the operation in the palette. The studio has no other form
 * of these operations.
 */
import { useMemo, type ReactNode } from "react";
import { Icons } from "@commandagi/ui";
import { OpPanel, Ribbon, RibbonGroup } from "@commandagi/appkit-ui";
import { OperationPanelBody, type PickContext, type PickSource } from "@commandagi/appkit-ui/operations";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { GEO_OPERATIONS, type GeoEditorContext, type GeoOperation } from "@commandagi/app-geoeconomics/operations";
import { useGeo, useGeoStore } from "../lib/store";
import { scenarioName } from "../lib/studio";
import { geoFileName } from "@commandagi/app-geoeconomics/code-files";
import { useGeoMessages as useTranslations } from "../messages";

const ICONS: Record<string, (p: { className?: string }) => ReactNode> = {
  createScenario: Icons.Fork,
  runScenario: Icons.Play,
  planWhatIf: Icons.Compass,
  compareRun: Icons.Chart,
  calibrateModel: Icons.Wrench,
};
const GROUPS = ["scenarios", "data", "models"] as const;

interface ProjectFile {
  path: string;
  name: string;
}

/** The files of one kind as a picked field offers them: a list to choose from, opened on `current` or the only one. */
function fileSource(files: readonly { path: string; label: string }[], current: string | null): PickSource {
  return {
    value: () => (current && files.some((f) => f.path === current) ? current : files.length === 1 ? files[0]!.path : undefined),
    options: () => files.map((f) => ({ value: f.path, label: f.label })),
  };
}

/** The context the studio's operations run in: this project's files, the month its timeline shows, its lists. */
export function useGeoOperationContext(scenarioFiles: readonly ProjectFile[], modelFiles: readonly ProjectFile[]): { ctx: GeoEditorContext; pick: PickContext } {
  const store = useGeoStore();
  const activeScenario = useGeo((s) => s.activeScenario);
  return useMemo(() => {
    const base = store.getState().operations();
    const scenarios = scenarioFiles.map((f) => ({ path: f.path, label: scenarioName(f.path) }));
    const models = modelFiles.map((f) => ({ path: f.path, label: geoFileName(f.name) }));
    const ctx: GeoEditorContext = {
      io: base.io,
      // Read when an operation runs: the project is set after the studio mounts.
      get root() {
        return base.root;
      },
      ...(base.follow ? { follow: base.follow } : {}),
      ...(base.cancel ? { cancel: base.cancel } : {}),
      files: (kind) => (kind === "scenario" ? scenarios : models),
      month: () => store.getState().timeline.current,
    };
    return { ctx, pick: { scenario: fileSource(scenarios, activeScenario), model: fileSource(models, null) } };
  }, [store, scenarioFiles, modelFiles, activeScenario]);
}

export function OperationsBar({ ctx, pick, canEdit }: { ctx: GeoEditorContext; pick: PickContext; canEdit: boolean }) {
  const t = useTranslations("editors.geoeconomics");
  const full = useFullKeys("");
  const tile = (op: GeoOperation) => {
    const Icon = ICONS[op.id] ?? Icons.Download;
    // The tile is the group's own child (the ribbon styles a group's buttons one level down): no wrapper around it.
    return (
      <OpPanel
        key={op.id}
        id={op.id}
        name={full(op.label)}
        label={
          <>
            <Icon className="h-4 w-4 shrink-0" />
            <span data-op-short="">{t(`bar.short.${op.id}`)}</span>
            <span data-op-full="">{full(op.label)}</span>
          </>
        }
        title={full(op.label)}
        buttonClassName={`geo-operation-${op.id}`}
        disabled={!canEdit || (op.when ? !op.when(ctx) : false)}
        render={(close) => <OperationPanelBody op={op} ctx={ctx} pick={pick} onDone={close} />}
      />
    );
  };
  return (
    <div role="toolbar" aria-label={t("bar.label")} data-geo-operations="" className="border-line bg-bg shrink-0 border-b">
      <Ribbon tone="friendly" overflow="menu">
        {GROUPS.map((g) => (
          <RibbonGroup key={g} label={t(`groups.${g}`)}>
            {GEO_OPERATIONS.filter((op) => op.group === `editors.geoeconomics.groups.${g}`).map(tile)}
          </RibbonGroup>
        ))}
      </Ribbon>
    </div>
  );
}
