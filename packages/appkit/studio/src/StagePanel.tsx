"use client";

/**
 * **Graph** — the under-the-hood pane, in the bottom region beside Compare.
 *
 * The bottom region is where a studio keeps the things you deliberately go and open: Compare, a
 * terminal, the hood. This is the hood. It shows the STAGE GRAPH
 * (`@commandagi/document/stage`) that decides what a trial is actually made of and what runs
 * over it — the same DAG the 3D editor's dock renders, projected through the same adapter, because it is
 * the same substrate.
 *
 * Why a studio has one at all: the stage graph is where multi-level resolution LIVES. A bundle member is
 * a physical thing carrying every representation of itself, and a `resolution` node picks which one is
 * live downstream — so "the heart as a b-rep shell", "as a 40k-tet contraction" and "as one lumped
 * elastance ODE" differ by a wire, not by a rewrite. The layer controls in the Parameters panel are the consumer-facing projection of
 * that choice; this pane is the thing being projected, and a studio user who wants to know *why* a layer
 * says what it says has exactly one place to look.
 *
 * **It is READ-ONLY, and the strip above it says what actually runs.** A studio's graph is derived from
 * its trial, not authored, so editing a node here would be editing a projection. And a compiled plan
 * distinguishes three states that a graph picture cannot: a stage that executes, a stage that is
 * declared but has no registered solver, and a route that could not be satisfied at all. Drawing all
 * three as identical boxes is exactly the failure this whole area invites — a diagram that reads like a
 * running simulation because the boxes have the right names on them.
 *
 * "Executes" is not taken on trust. The studio's declaration is CROSS-CHECKED against the families the
 * studio can actually build (`stageGraph.registered`), so a studio that claims a family nothing is registered for is reported as a
 * bug in that studio instead of being drawn as running — see `./stageExecution.ts` for why the
 * declaration still has to exist alongside the registry.
 */
import { useMemo } from "react";
import { useTranslations } from "./intl";
import type { StudioStageGraph } from "@commandagi/appkit-ui/studio/types";
import { GraphNodeButton, NodeGraphEditor, makeOpGraphBinding } from "@commandagi/app-node-graph/ui";
import { cn } from "@commandagi/ui";
import type { OpGraph } from "@commandagi/document/graph";
import {
  STAGE_REGISTRY,
  stagePlan,
  type StageCtx,
  type StagePlan,
} from "@commandagi/document/stage";
import {
  stageExecutionCounts,
  stageExecutions,
  unregisteredDeclarations,
  type StageExecutionFact,
} from "@commandagi/appkit-ui/studio/stageExecution";

export function StagePanel({ stageGraph }: { stageGraph: StudioStageGraph }) {
  const t = useTranslations("app.studio.stagePanel");
  const plan = useMemo<StagePlan>(() => stagePlan(stageGraph.graph, stageGraph.ctx), [stageGraph]);
  // The families this studio can build, handed over with its graph (its own factory table).
  const registered = stageGraph.registered ?? [];
  const facts = useMemo(
    () =>
      stageExecutions(plan.stages, {
        declared: stageGraph.executes,
        registered,
        errors: plan.errors,
      }),
    [plan, stageGraph.executes, registered],
  );
  const factOf = useMemo(() => new Map(facts.map((f) => [f.id, f])), [facts]);
  const counts = useMemo(() => stageExecutionCounts(facts), [facts]);
  // A declared family no stage names is still evidence: unregistered, it means the studio's solver
  // import was dropped, and nothing in the stage rows would ever show it.
  const orphanClaims = useMemo(
    () =>
      unregisteredDeclarations({
        declared: stageGraph.executes,
        registered,
        staged: plan.stages.map((s) => s.solver),
      }),
    [plan, stageGraph.executes, registered],
  );

  const binding = useMemo(
    () =>
      makeOpGraphBinding<StageCtx>({
        id: stageGraph.graph.id,
        title: t("graphTitle"),
        // Derived from the trial: there is nothing here that editing could write back to.
        readOnly: true,
        getGraph: () => stageGraph.graph,
        registry: STAGE_REGISTRY,
        mutate: () => {},
        subscribe: () => () => {},
      }),
    [stageGraph, t],
  );

  const errors = Object.entries(plan.errors);

  // One sentence naming why a stage is (or is not) executing, for the row's tooltip.
  const reasonFor = (fact: StageExecutionFact): string => {
    switch (fact.state) {
      case "unsatisfiable":
        return t("reasonUnsatisfiable", { error: fact.error ?? "" });
      case "unsupported-claim":
        return t("reasonUnsupportedClaim", { solver: fact.solver });
      case "executing":
        return t("reasonExecuting", { solver: fact.solver });
      case "not-executing":
        return fact.registered
          ? t("reasonNotExecutingRegistered", { solver: fact.solver })
          : t("reasonNotExecutingUnregistered", { solver: fact.solver });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-line flex shrink-0 flex-wrap items-center gap-1.5 border-b px-2 py-1.5">
        <span className="text-muted text-xs font-semibold uppercase tracking-wider">
          {t("stagesHeading")}
        </span>
        {plan.stages.length === 0 ? (
          <span className="text-muted text-xs">{t("nothingRouted")}</span>
        ) : (
          plan.stages.map((s, i) => {
            // Every compiled stage is classified, so a missing fact would be a silent gap in the pane's
            // central claim rather than a cosmetic one.
            const fact = factOf.get(s.id);
            if (!fact)
              throw new Error(`stage ${s.id} was not classified against the solver registry`);
            return (
              <span key={s.id} className="flex items-center gap-1.5">
                {i > 0 && <span className="text-muted/50">→</span>}
                <span
                  title={
                    fact.state === "executing"
                      ? `${reasonFor(fact)} ${t("memberCountAtScale", { count: s.members.length, level: s.level })}`
                      : reasonFor(fact)
                  }
                  className={cn(
                    "rounded-pill inline-flex items-center gap-1 border px-2 py-0.5 text-xs",
                    // Three states, three treatments: solid = running, dashed+muted = declared only, and
                    // `bad` for the two ways a box that looks routed is not something that can run.
                    fact.state === "executing" && "border-line bg-surface text-text-strong",
                    fact.state === "not-executing" && "border-line text-muted border-dashed",
                    (fact.state === "unsupported-claim" || fact.state === "unsatisfiable") &&
                      "border-bad text-bad border-dashed",
                  )}
                >
                  {s.label ?? s.solver}
                  <span className="text-muted font-mono text-xs tabular-nums">
                    {s.members.length}
                  </span>
                </span>
                {/* THE GRAPH AFFORDANCE. A compiled stage IS a `solver` node — `SolverStage.id` is that
                    node's id — so the icon is present here because the resolution succeeds, not because
                    this surface was put on a list. The strip names the stages that run and the canvas
                    below draws the graph they came from; this is the one gesture that connects them. */}
                <GraphNodeButton
                  graph={stageGraph.graph}
                  nodeId={s.id}
                  nodeLabel={s.label ?? s.solver}
                  surface="studio-stage-strip"
                />
              </span>
            );
          })
        )}
        <span className="flex-1" />
        {/* Declared-not-executing is stated as a count, not left to be inferred from a dashed border. */}
        {counts.notExecuting > 0 && (
          <span className="text-warn text-xs">
            {t("declaredNotExecuting", { count: counts.notExecuting })}
          </span>
        )}
        {/* A studio claiming a family the registry does not have is a bug in the studio. It is named in
            the pane rather than absorbed into the "executing" pills, which is what trusting the
            declaration used to do. */}
        {counts.unsupportedClaims > 0 && (
          <span className="text-bad text-xs" title={t("unsupportedClaimsTooltip")}>
            {t("unsupportedClaimsCount", { count: counts.unsupportedClaims })}
          </span>
        )}
        {orphanClaims.length > 0 && (
          <span className="text-bad text-xs" title={t("orphanClaimsTooltip")}>
            {t("unregisteredList", { list: orphanClaims.join(", ") })}
          </span>
        )}
        {errors.length > 0 && (
          <span className="text-bad text-xs">
            {t("unsatisfiableCount", { count: errors.length })}
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1">
        <NodeGraphEditor binding={binding} />
      </div>
    </div>
  );
}
