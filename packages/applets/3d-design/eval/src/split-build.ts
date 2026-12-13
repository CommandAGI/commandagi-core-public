// A SPLIT BUILD: one document's ready groups (ui/model/ready-groups.ts) built on several kernels at once, placed by the
// kernel scheduler (packages/domain/world/kernel-scheduler.js; docs/local-platform.md § kernels, the scheduler).
//
// The groups hand their work over through one frontier (ui/model/frontier.ts): each executor's rebuild queues the steps
// it ran, and they are written as binary BRep where a shape reads back as itself (`settledBytes`). A group that reads
// other groups is built on its executor from the document's features up to it, with an empty feature cache of that
// kernel's and the frontier: every step another kernel wrote is read from its bytes (`carried`), and a step whose shapes
// did not settle (a mirror's image, a fused cylinder) is built again there (`built`). Binary, because BRep text holds
// 15 digits and a body read from it is not the body (docs/research/3d-performance.md § the frontier). So the result is
// always what one rebuild makes, to the byte; only where each step is built changes.
import type { Id } from "@commandagi/3d-core/ids";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { rebuild, type RebuildResult, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { FeatureCache } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { Frontier } from "@commandagi/app-3d-design/ui/model/frontier";
import { readyGroups, type ReadyGroup } from "@commandagi/app-3d-design/ui/model/ready-groups";
import { createKernelScheduler, type Executor, type KernelScheduler } from "@commandagi/world/kernel-scheduler.js";
import type { NodeKernel } from "./kernel.js";

/** A kernel the split build may place groups on. */
export interface SplitExecutor extends Executor {
  kernel: NodeKernel;
}

/** A body a group left: the feature that made it (its first), its BRep text and its binary BRep (each number whole). */
export interface SplitBody {
  made: Id;
  brep: string;
  bytes: Uint8Array | null;
}

export interface SplitOutcome {
  /**
   * Each group: where it ran; the features it built (its own, and those of groups it reads whose shapes did not settle);
   * the features it read from the frontier; whether every step it ran settled (another kernel may continue from it);
   * and the bodies it last changed.
   */
  groups: { id: string; executor: string; built: Id[]; carried: Id[]; settled: boolean; bodies: SplitBody[]; ms: number }[];
  /** The document's bodies: those of the groups no other group reads, whose rebuilds hold every body still there. */
  bodies: SplitBody[];
  errors: Record<string, string>;
}

const brepOf = (k: NodeKernel, shape: unknown): string => {
  const occ = k.occ as unknown as { brepAlone?(h: unknown): string; exportBREP?(h: unknown): string | null };
  return occ.brepAlone?.(shape) ?? occ.exportBREP?.(shape) ?? "";
};

/**
 * Build `doc` split over `executors`. The groups run in waves: each wave is the groups whose reads are built, placed at
 * once (`scheduler`'s measured times; each group's time is recorded after it runs).
 */
export async function splitBuild(doc: ThreeDDocument, executors: SplitExecutor[], scheduler: KernelScheduler = createKernelScheduler()): Promise<SplitOutcome> {
  const groups = readyGroups(doc);
  const byId = new Map(groups.map((g) => [g.id, g]));
  const done = new Map<string, SplitOutcome["groups"][number]>();
  const errors: Record<string, string> = {};
  const readers = new Set(groups.flatMap((g) => g.reads));
  /** The bodies of each group no other group reads: its rebuild holds every body before it that is still there. */
  const finals = new Map<string, SplitBody & { id: string }>();
  const frontier = new Frontier();
  /** Each executor's feature cache: a kernel's shapes are its own (`FeatureCache.serves`). */
  const caches = new Map<string, FeatureCache<StepEntry>>();
  while (done.size < groups.length) {
    const wave = groups.filter((g) => !done.has(g.id) && g.reads.every((r) => done.has(r)));
    if (!wave.length) throw new Error("the groups read each other in a cycle");
    const { placements, refused } = scheduler.place(
      wave.map((g) => ({ id: g.id, opClass: "rebuild", work: g.features.length, reads: g.reads.map((r) => ({ group: r, settled: done.get(r)!.settled })) })),
      executors,
    );
    if (refused.length) throw new Error(`no executor may build ${refused.map((r) => `${r.group} (${r.why})`).join(", ")}`);
    await Promise.all(
      placements.flatMap((p) =>
        p.units.map(async (id) => {
          const g = byId.get(id)!;
          const e = executors.find((x) => x.id === p.executor)!;
          const cache = caches.get(e.id) ?? caches.set(e.id, new FeatureCache<StepEntry>()).get(e.id)!;
          const began = performance.now();
          const sub = upTo(doc, g, byId);
          const unsettled = frontier.unsettled;
          const result = rebuild(sub, e.kernel as never, undefined, { cache, frontier });
          frontier.settle(e.kernel.occ as never, (key) => {
            const kept = cache.peek(key);
            return kept?.kind === "delta" ? kept : undefined;
          });
          Object.assign(errors, result.errors);
          if (!readers.has(g.id)) for (const b of result.bodies) if (!finals.has(b.id)) finals.set(b.id, { id: b.id, ...bodyOf(e.kernel, b) });
          const ran = Object.keys(result.featureMs ?? {});
          const ms = performance.now() - began;
          scheduler.record(e.id, "rebuild", g.features.length, ms);
          done.set(g.id, {
            id: g.id,
            executor: e.id,
            built: ran,
            carried: (result.reused ?? []).filter((f) => !g.features.includes(f)),
            settled: frontier.unsettled === unsettled,
            bodies: bodiesOf(e.kernel, result, g),
            ms,
          });
        }),
      ),
    );
  }
  return { groups: groups.map((g) => done.get(g.id)!), bodies: [...finals.values()].map(({ id: _id, ...b }) => b), errors };
}

const bodyOf = (k: NodeKernel, b: RebuildResult["bodies"][number]): SplitBody => ({ made: b.featureIds[0]!, brep: brepOf(k, b.shape), bytes: k.occ.exportBREPBinary?.(b.shape) ?? null });

/** The bodies a group's rebuild left whose last feature is the group's: what it changed (`featureIds` grow). */
function bodiesOf(k: NodeKernel, result: RebuildResult, g: ReadyGroup): SplitBody[] {
  const own = new Set(g.features);
  return result.bodies.filter((b) => own.has(b.featureIds.at(-1)!)).map((b) => bodyOf(k, b));
}

/** The document as far as `g` reads: its own features and those of every group it reads, at any depth, in order. */
export function upTo(doc: ThreeDDocument, g: ReadyGroup, byId: Map<string, ReadyGroup>): ThreeDDocument {
  const keep = new Set<Id>();
  const seen = new Set<string>();
  const take = (r: ReadyGroup) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    for (const up of r.reads) take(byId.get(up)!);
    for (const f of r.features) keep.add(f);
  };
  take(g);
  return { ...doc, features: Object.fromEntries(Object.entries(doc.features).filter(([id]) => keep.has(id))) } as ThreeDDocument;
}
