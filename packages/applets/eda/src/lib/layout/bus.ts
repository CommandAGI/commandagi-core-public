/**
 * BUS COHERENCE — the nets of a `<bus>` run together: where two of their tracks run side by side on one layer, they
 * are parallel and their centres are one pitch apart (docs/eda-layout.md § the checks; the research's bus coherence,
 * docs/research/engineering-agents.md § agentic PCB layout).
 *
 * Two legs of two nets of a bus run side by side when they are parallel (within 2°), overlap along their length by
 * more than 0.2 mm, and are nearer than the window: 1.5 pitches, or, with no pitch stated, three times the bus's
 * widest track plus its clearance. Each leg has at most one neighbour on each side: the nearest. The pitch is the
 * bus's `pitch`, else the distance the neighbours keep over the most length. Findings:
 *   - two neighbours further than 0.02 mm from the pitch, with how long they run so;
 *   - two legs that run side by side and are not parallel (they close or open by more than 0.02 mm over their run);
 *   - a net of a bus with routed copper that runs beside no other net of the bus for half its length.
 *
 * PURE.
 */
import type { Pt } from "../core/geometry";
import type { BoardView } from "../model/board-view";
import { namesNet, ruleOf, type ConstraintModel } from "./constraints";

export interface BusFinding {
  message: string;
  net: string;
  at?: Pt;
  value: number;
}

const TOLERANCE = 0.02;
const round = (v: number) => Math.round(v * 1000) / 1000;

interface Leg {
  net: string;
  layer: string;
  a: Pt;
  b: Pt;
  len: number;
  u: Pt;
  n: Pt;
}

/** What each `<bus>` of the model finds on the board. */
export function busFindings(board: BoardView, model: ConstraintModel): BusFinding[] {
  const out: BusFinding[] = [];
  const names = [...board.nets().values()];
  for (const bus of model.buses) {
    const nets = new Set(names.filter((n) => bus.nets.some((p) => namesNet(p, n))));
    const legs: Leg[] = [];
    for (const t of board.tracks()) {
      const net = board.netName(t.net) ?? "";
      if (!nets.has(net)) continue;
      const [a, b] = t.points;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 1e-6) continue;
      const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
      legs.push({ net, layer: t.layer, a, b, len, u, n: { x: -u.y, y: u.x } });
    }
    const routed = new Set(legs.map((l) => l.net));
    if (routed.size < 2) continue;
    const reach = Math.max(...[...nets].map((n) => ruleOf(model, n).width + ruleOf(model, n).clearance));
    const window = bus.pitch !== undefined ? 1.5 * bus.pitch : 3 * reach;

    // Each leg's nearest neighbour on each side: the other leg's ends against this leg's axis.
    interface Beside { i: number; j: number; d: number; along: number; from: Pt; skew: number }
    const beside: Beside[] = [];
    const besideLength = new Map<string, number>();
    for (let i = 0; i < legs.length; i++) {
      const s = legs[i]!;
      const nearest: (Beside | undefined)[] = [undefined, undefined];
      for (let j = 0; j < legs.length; j++) {
        const t = legs[j]!;
        if (j === i || t.net === s.net || t.layer !== s.layer) continue;
        if (Math.abs(s.u.x * t.u.y - s.u.y * t.u.x) > Math.sin((2 * Math.PI) / 180)) continue;
        const along = (p: Pt) => (p.x - s.a.x) * s.u.x + (p.y - s.a.y) * s.u.y;
        const across = (p: Pt) => (p.x - s.a.x) * s.n.x + (p.y - s.a.y) * s.n.y;
        const ta = along(t.a), tb = along(t.b);
        const lo = Math.max(0, Math.min(ta, tb)), hi = Math.min(s.len, Math.max(ta, tb));
        if (hi - lo <= 0.2) continue;
        const da = across(t.a), db = across(t.b);
        const d = Math.abs((da + db) / 2);
        if (d > window || Math.sign(da) !== Math.sign(db)) continue;
        const side = da > 0 ? 0 : 1;
        const cur = nearest[side];
        if (!cur || d < cur.d) nearest[side] = { i, j, d, along: hi - lo, from: { x: s.a.x + s.u.x * lo, y: s.a.y + s.u.y * lo }, skew: Math.abs(Math.abs(da) - Math.abs(db)) };
      }
      for (const n of nearest) if (n) beside.push(n);
      // A leg runs beside the bus as far as its longer side does (a leg at the bus's edge has one side).
      const along = Math.max(0, ...nearest.map((n) => n?.along ?? 0));
      besideLength.set(s.net, (besideLength.get(s.net) ?? 0) + along);
    }

    // The pitch: stated, else the distance kept over the most length (to 0.01 mm).
    let pitch = bus.pitch;
    if (pitch === undefined) {
      const byD = new Map<number, number>();
      for (const b of beside) byD.set(Math.round(b.d * 100) / 100, (byD.get(Math.round(b.d * 100) / 100) ?? 0) + b.along);
      pitch = [...byD].sort((x, y) => y[1] - x[1])[0]?.[0];
    }
    const said = new Set<string>();
    for (const b of beside) {
      const s = legs[b.i]!, t = legs[b.j]!;
      const key = [Math.min(b.i, b.j), Math.max(b.i, b.j)].join(":");
      if (said.has(key)) continue;
      said.add(key);
      const pair = [s.net, t.net].sort().join(" and ");
      if (b.skew > TOLERANCE)
        out.push({ message: `<bus ${bus.name}>: ${pair} run side by side on ${s.layer} for ${round(b.along)} mm and are not parallel (${round(b.skew)} mm closer at one end)`, net: s.net, at: b.from, value: round(b.skew) });
      else if (pitch !== undefined && Math.abs(b.d - pitch) > TOLERANCE)
        out.push({ message: `<bus ${bus.name}>: ${pair} run ${round(b.d)} mm apart on ${s.layer} for ${round(b.along)} mm; the bus's pitch is ${round(pitch)} mm`, net: s.net, at: b.from, value: round(Math.abs(b.d - pitch)) });
    }
    for (const net of routed) {
      const total = legs.filter((l) => l.net === net).reduce((a, l) => a + l.len, 0);
      const with_ = Math.min(total, besideLength.get(net) ?? 0);
      if (with_ < total / 2)
        out.push({ message: `<bus ${bus.name}>: ${net} runs beside the bus for ${round(with_)} of its ${round(total)} mm`, net, value: round(total / 2 - with_) });
    }
  }
  return out;
}
