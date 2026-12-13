// CONNECTORS IN THE 3D DOCUMENT'S TERMS (docs/formats.md § simulations, **Touch**): the engine reads each rod end's
// connector state every frame (world/sim-touch.js rodConnectors, the one reader of every surface; the frame's
// `connectors`), and this names each by the document's rod (`j1`, a placed file's `r1/leg1`), strand and end, with
// where its tip is (mm) and the port it is aligned with or seated in (a socket's id is its port's reference).
import type { CompiledScene } from "./compile";
import type { EngineFrame } from "./engine-world";
import type { PortFrame } from "../ui/model/rods";
import type { ConnectorState } from "@commandagi/world/sim-touch.js";

type Vec3 = [number, number, number];
export type { ConnectorState };

/** One end of a rod that can go into a socket. */
export interface ConnectorEnd {
  featureId: string;
  strand: number;
  end: "from" | "to";
  /** Its rod set and its node there (what `seat` and `grab` name), and the node inward of it. */
  sceneId: string;
  node: number;
  inner: number;
  /** Its tip now (mm) and the way its end edge points (out of the rod). */
  tip: Vec3;
  dir: Vec3;
  state: ConnectorState;
  /** The port it is aligned with, or the one it is in. */
  port?: PortFrame;
}

/** Every connector of the frame in the document's terms. `ports`: the rebuild's, by reference. */
export function connectorEnds(compiled: CompiledScene, frame: EngineFrame, ports: ReadonlyMap<string, PortFrame>): ConnectorEnd[] {
  const out: ConnectorEnd[] = [];
  for (const c of frame.connectors ?? []) {
    const x = frame.sets[c.particles];
    if (!x) continue;
    let rod: { featureId: string; strand: number; first: number; n: number } | null = null;
    for (const r of compiled.rods)
      if (r.sceneId === c.particles)
        r.strands.forEach(([first, n], strand) => {
          if (c.node >= first && c.node < first + n) rod = { featureId: r.featureId, strand, first, n };
        });
    if (!rod) continue;
    const { featureId, strand, first } = rod as { featureId: string; strand: number; first: number };
    const tip: Vec3 = [x[3 * c.node]!, x[3 * c.node + 1]!, x[3 * c.node + 2]!];
    const v = [tip[0] - x[3 * c.inner]!, tip[1] - x[3 * c.inner + 1]!, tip[2] - x[3 * c.inner + 2]!], l = Math.hypot(...v) || 1;
    const port = c.socket ? ports.get(c.socket) : undefined;
    out.push({ featureId, strand, end: c.node === first ? "from" : "to", sceneId: c.particles, node: c.node, inner: c.inner, tip, dir: [v[0]! / l, v[1]! / l, v[2]! / l], state: c.state, ...(port ? { port } : {}) });
  }
  return out;
}

/** The session's `seat` of an end into a socket, by the socket's id: what a person's release and an agent send alike. */
export function seatCommand(end: ConnectorEnd, port: PortFrame): Record<string, unknown> {
  return { particles: end.sceneId, node: end.node, socket: port.ref };
}
