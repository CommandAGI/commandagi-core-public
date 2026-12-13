/**
 * A KICAD PROJECT'S NET CLASSES AS `<netclass>`, AND ITS BOARD SETUP AS `<fab>` — the board's code is the one home of
 * its rules (docs/eda-layout.md § the constraint model). A `.kicad_pro` brought in with a board is read once, at the
 * import: each class becomes a `<netclass>` of the board, the setup's minima (`design_settings.rules`) the `<fab>`'s
 * least dimensions (`projectFab`), and the project file is carried as it is, not read for rules again.
 *
 * KiCad's Default class holds every net no other class names: it is `<netclass name="Default" nets={["*"]}>`. A class's
 * nets are its own `nets`, the project's `netclass_assignments`, and each `netclass_patterns` pattern that is a prefix
 * (`USB*`); any other pattern is named in `unread`. The board setup's minima (`min_clearance`, `min_track_width` …)
 * raise each class to them, as KiCad's DRC does.
 *
 * PURE: text in, constraints out.
 */
import { FAB_MINIMA, type Fab, type NetClass } from "./constraints";

export interface ProjectClasses {
  classes: NetClass[];
  /** What the project says that a `<netclass>` does not, each a sentence. */
  unread: string[];
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export function projectNetClasses(proText: string): ProjectClasses {
  let raw: any;
  try {
    raw = JSON.parse(proText);
  } catch {
    return { classes: [], unread: ["the project is not JSON: its net classes were not read"] };
  }
  const ns = raw?.net_settings ?? {};
  const minima = raw?.board?.design_settings?.rules ?? {};
  const floor = (v: number | undefined, min: unknown) => (v === undefined ? undefined : Math.max(v, num(min) ?? 0));
  const unread: string[] = [];
  const netsOf = new Map<string, Set<string>>();
  const add = (cls: string, net: string) => {
    if (!netsOf.has(cls)) netsOf.set(cls, new Set());
    netsOf.get(cls)!.add(net);
  };
  for (const [net, cls] of Object.entries((ns.netclass_assignments ?? {}) as Record<string, unknown>))
    if (typeof cls === "string") add(cls, net);
  for (const p of Array.isArray(ns.netclass_patterns) ? ns.netclass_patterns : []) {
    const pattern = String(p?.pattern ?? ""), cls = String(p?.netclass ?? "");
    if (/^[^*?]+\*$/.test(pattern)) add(cls, pattern);
    else unread.push(`the pattern ${JSON.stringify(pattern)} of the class ${cls} is not a prefix (NAME*); its nets were not assigned`);
  }
  const classes: NetClass[] = [];
  for (const c of Array.isArray(ns.classes) ? ns.classes : []) {
    const name = typeof c?.name === "string" ? c.name.trim() : "";
    if (!name) continue;
    for (const n of Array.isArray(c.nets) ? c.nets : []) if (typeof n === "string" && n) add(name, n);
    const isDefault = name.toLowerCase() === "default";
    const nets = isDefault ? ["*"] : [...(netsOf.get(name) ?? [])];
    if (!nets.length) {
      unread.push(`the class ${name} names no net`);
      continue;
    }
    const width = floor(num(c.track_width), minima.min_track_width);
    const clearance = floor(num(c.clearance), minima.min_clearance);
    const viaDiameter = floor(num(c.via_diameter), minima.min_via_diameter);
    const viaDrill = floor(num(c.via_drill), minima.min_through_hole_diameter);
    classes.push({
      constraint: "netclass",
      name: isDefault ? "Default" : name,
      nets,
      ...(width !== undefined ? { width } : {}),
      ...(clearance !== undefined ? { clearance } : {}),
      ...(viaDiameter !== undefined ? { viaDiameter } : {}),
      ...(viaDrill !== undefined ? { viaDrill } : {}),
    });
  }
  return { classes, unread };
}

/** KiCad's board setup key of each `<fab>` least dimension, and of its least ring. */
const SETUP_KEYS: Record<keyof typeof FAB_MINIMA | "annularRing", string> = {
  track: "min_track_width",
  space: "min_clearance",
  drill: "min_through_hole_diameter",
  viaDiameter: "min_via_diameter",
  holeClearance: "min_hole_clearance",
  holeToHole: "min_hole_to_hole",
  edgeClearance: "min_copper_edge_clearance",
  annularRing: "min_via_annular_width",
};

/**
 * The project's board setup minima as the `<fab>`'s least dimensions: `min_track_width` as `minTrack`, `min_clearance`
 * as `minSpace`, `min_through_hole_diameter` as `minDrill`, `min_via_annular_width` as `minAnnularRing`,
 * `min_via_diameter`, `min_hole_clearance`, `min_hole_to_hole` and `min_copper_edge_clearance` as their own. A minimum
 * of 0 states nothing (KiCad writes 0 for "no rule"). Null when the setup states none.
 */
export function projectFab(proText: string): Partial<Fab> | null {
  let rules: Record<string, unknown> = {};
  try {
    rules = JSON.parse(proText)?.board?.design_settings?.rules ?? {};
  } catch {
    return null;
  }
  const out: Record<string, number> = {};
  for (const [k, key] of Object.entries(SETUP_KEYS)) {
    const v = num(rules[key]);
    if (v !== undefined && v > 0) out[k === "annularRing" ? "minAnnularRing" : FAB_MINIMA[k as keyof typeof FAB_MINIMA]] = v;
  }
  return Object.keys(out).length ? (out as Partial<Fab>) : null;
}
