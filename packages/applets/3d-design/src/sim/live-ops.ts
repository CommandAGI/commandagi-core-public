// A PLANT IN THE VIEWPORT'S LIVE WORLD: every `operations` system of the document's scene, inspected from the numbers
// and the events each frame carries (EngineFrame.plant, EngineFrame.plantEvents; docs/factories.md § 2). Its machines are
// the design's units: each one is tinted by its state (ui/ui/unitLayer.ts `tint`), so nothing is drawn from primitives.
// The dynamics panel (ui/ui/dynamics/OperationsPanel.tsx) reads `opsReadout`: each plant's metrics, said to be
// simulated; its stations' states, queues and OEE; its stock, its orders, and its events with playback.
// Edits are the simulation editor's (open the file with Simulation): the viewport inspects.
import { opsState, resolvedOps, machinesOf, opsReplay, OPS_RULES, OPS_STATES, type OpsSpec, type OpsEvent } from "@commandagi/world/sim-ops.js";

/** A machine state's colour (the stack light's), by OPS_STATES: the simulation editor's (appkit editors/sim-ops.js). */
export const OPS_COLORS: Record<string, string> = { idle: "#8f9499", starved: "#d9a13b", ready: "#5b8fdb", active: "#4cae76", blocked: "#e6893a", faulted: "#d94b45", maintenance: "#9b6fd0", "e-stopped": "#b3261e" };

export interface OpsStationReadout { id: string; label: string; state: string; machines: { id: string; state: string }[]; queue: number; done: number; scrap: number; oee: number; utilization: number; blockedShare: number; starvedShare: number; downShare: number }
export interface OpsSystemReadout {
  id: string; t: number; takt: number; rate: number; wip: number; completed: number; oee: number; bottleneck: string | null; rule: string;
  stations: OpsStationReadout[]; locations: { id: string; label: string; count: number; capacity: number }[]; orders: { id: string; done: number; qty: number; due: number | null; late: boolean }[];
  events: OpsEvent[]; played: number | null;
}
export interface OpsReadout { systems: OpsSystemReadout[]; basis: "simulated" }

let readout: OpsReadout | null = null;
const listeners = new Set<() => void>();
export const opsReadout = {
  get: (): OpsReadout | null => readout,
  set(next: OpsReadout | null): void {
    readout = next;
    for (const l of listeners) l();
  },
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

interface Plant { spec: OpsSpec; index: Map<string, number>; events: OpsEvent[]; seen: number }

export class LiveOps {
  private readonly plants: Plant[];
  private last: Record<string, Float64Array> | null = null;
  private shownAt = -1;
  private played: number | null = null;
  private static current: LiveOps | null = null;

  /** The scene's plants, or null when it has none. `tint(map)`: each machine unit's colour, null to clear. */
  static of(scene: Record<string, unknown>, tint: (states: Map<string, string | null>) => void): LiveOps | null {
    const systems = ((scene.systems ?? []) as Record<string, unknown>[]).filter((y) => y.kind === "operations");
    if (!systems.length) return null;
    return new LiveOps(systems.map((y) => resolvedOps(y, scene.parameters as Record<string, { value: number }> | undefined)), tint);
  }

  private constructor(specs: OpsSpec[], private readonly tint: (states: Map<string, string | null>) => void) {
    this.plants = specs.map((spec) => ({ spec, index: new Map(opsState(spec).map((n, i) => [n, i])), events: [], seen: 0 }));
    LiveOps.current = this;
  }

  /** The live plant the panel's playback asks (null when none). */
  static active(): LiveOps | null {
    return LiveOps.current;
  }

  /** A frame's numbers and events; the readout and the tints follow a few times a second. */
  apply(plant: Record<string, Float64Array> | undefined, events: Record<string, { total: number; last: OpsEvent[] }> | undefined, t: number): void {
    if (!plant) return;
    this.last = plant;
    for (const p of this.plants) {
      const got = events?.[p.spec.id];
      if (!got) continue;
      // The frames carry the newest events; the page keeps every one it has seen, in their order, for playback.
      for (const e of got.last) if (e.seq >= p.seen) p.events.push(e);
      p.seen = Math.max(p.seen, ...got.last.map((e) => e.seq + 1));
    }
    if (Math.abs(t - this.shownAt) >= 0.25 || t < this.shownAt) {
      this.shownAt = t;
      this.publish();
    }
  }

  /**
   * A recorded run's plant at one of its frames: its numbers from the frame's `sys.<plant>.<name>` fields (sim.js
   * simLayout), its events from the run's `operations-<plant>` stream, as far as the frame's working clock has come.
   */
  replayed(fields: readonly string[], row: readonly number[], events: Record<string, OpsEvent[]>): void {
    const plant: Record<string, Float64Array> = {};
    for (const p of this.plants) {
      const at = new Map(fields.map((f, i) => [f, i]));
      const names = [...p.index.keys()];
      if (!names.every((n) => at.has(`sys.${p.spec.id}.${n}`))) continue;
      const values = Float64Array.from(names.map((n) => row[at.get(`sys.${p.spec.id}.${n}`)!] ?? NaN));
      plant[p.spec.id] = values;
      const now = values[p.index.get("work_s")!] ?? Infinity, all = events[p.spec.id] ?? [];
      p.events = all.filter((e) => e.t <= now);
      p.seen = all.length;
    }
    this.last = plant;
    this.publish();
  }

  /** Show the plant at working second `t` of what it has done, read from its events (null: as it runs). */
  playAt(t: number | null): void {
    this.played = t;
    this.publish();
  }

  private publish(): void {
    const tints = new Map<string, string | null>();
    const words = (s: number) => OPS_STATES[s] ?? "idle";
    const systems = this.plants.flatMap((p): OpsSystemReadout[] => {
      const values = this.last?.[p.spec.id];
      if (!values) return [];
      const read = (n: string) => values[p.index.get(n) ?? -1] ?? NaN, replay = this.played === null ? null : opsReplay(p.events, this.played);
      const b = p.spec.stations[read("bottleneck")];
      const stations = p.spec.stations.map((s): OpsStationReadout => {
        const machines = machinesOf(s).map((id) => ({ id, state: replay ? (replay.machines[id]?.state ?? "idle") : words(read(`${s.id}.state`)) }));
        for (const m of machines) tints.set(m.id, OPS_COLORS[m.state] ?? null);
        return {
          id: s.id, label: (s.label as string | undefined) ?? s.id, state: replay ? machines[0]!.state : words(read(`${s.id}.state`)), machines, queue: read(`${s.id}.queue`), done: read(`${s.id}.done`), scrap: read(`${s.id}.scrap`),
          oee: read(`${s.id}.oee`), utilization: read(`${s.id}.utilization`), blockedShare: read(`${s.id}.blocked_share`), starvedShare: read(`${s.id}.starved_share`), downShare: read(`${s.id}.down_share`),
        };
      });
      const now = read("work_s");
      return [{
        id: p.spec.id, t: now, takt: read("takt_s"), rate: read("throughput_per_h"), wip: read("wip"), completed: read("completed"), oee: read("oee"), bottleneck: b ? ((b.label as string | undefined) ?? b.id) : null,
        rule: OPS_RULES[read("bottleneck_rule")] ?? "none", stations,
        locations: p.spec.locations.map((l) => ({ id: l.id, label: (l.label as string | undefined) ?? l.id, count: replay ? (replay.counts[l.id] ?? 0) : read(`${l.id}.count`), capacity: l.capacity })),
        orders: (p.spec.orders ?? []).map((o) => { const done = read(`${o.id}.done`), due = (o.due_s as number | undefined) ?? null; return { id: o.id, done, qty: o.qty, due, late: due !== null && now > due && done < o.qty }; }),
        events: p.events.slice(-40), played: this.played,
      }];
    });
    this.tint(tints);
    opsReadout.set({ systems, basis: "simulated" });
  }

  /** Every event seen of the first plant (the playback's range). */
  events(): OpsEvent[] {
    return this.plants[0]?.events ?? [];
  }

  dispose(): void {
    this.tint(new Map());
    if (LiveOps.current === this) LiveOps.current = null;
    opsReadout.set(null);
  }
}
