/**
 * THE OTHER PEOPLE IN A PLACE OF THE MATRIX (docs/matrix/together.md § what a frame is): each one drawn as the same
 * skinned human avatar the walker is (./personLayer), posed by the bodies its own walker's simulation sent, at its place
 * in this document's frame. Never a capsule or a puppet: a person whose frame has no bodies (a flyer) is not drawn as a
 * body at all; the page shows their name only.
 *
 * Also the other way: `walkerFrame` reads this page's walker out of the newest engine frame as the frame the others
 * draw (its pelvis's place on the Earth, each body's offset east, north, up and its turn).
 *
 * The document's frame is east, north, up in metres at the georeference's origin; a peer's frame is the Earth's. Within
 * a room's reach (a few kilometres) the two frames' axes differ by less than 0.05°, so a peer's body offsets are used as
 * they come and only its place goes through the geodesy.
 */
import * as THREE from "three";
import { enuToGeodetic, geodeticToEnu, type GeoReference } from "@commandagi/geo-core/geodesy";
import { framePoser } from "@commandagi/world/sim-mesh.js";
import type { WalkerFrame } from "@commandagi/world/together.js";
import type { CompiledPerson } from "../../sim/compile";
import { PersonLayer, type PersonModel } from "./personLayer";

/** One other person as the page's together client holds them. */
export interface Peer {
  handle: string;
  name: string;
  frame: WalkerFrame;
}

/** The bodies a frame carries, at most (the human avatar has 16). */
const BODY_LIMIT = 24;

/** This page's walker, `unit`, in the newest engine frame, as the frame the others draw; null before a frame. */
export function walkerFrame(geo: GeoReference, unit: string, layout: { bodies: { id: string; at: number }[] }, raw: ArrayLike<number>, yaw: number, pitch: number): WalkerFrame | null {
  const { poseOf } = framePoser(layout, raw);
  const pelvis = poseOf(`${unit}-pelvis`);
  if (!pelvis) return null;
  const g = enuToGeodetic([pelvis.p[0]!, pelvis.p[1]!, pelvis.p[2]!], geo.origin);
  const bodies: NonNullable<WalkerFrame["bodies"]> = [];
  for (const b of layout.bodies) {
    if (!b.id.startsWith(`${unit}-`) || bodies.length >= BODY_LIMIT) continue;
    const p = poseOf(b.id);
    if (!p) continue;
    bodies.push([b.id.slice(unit.length + 1), p.p[0]! - pelvis.p[0]!, p.p[1]! - pelvis.p[1]!, p.p[2]! - pelvis.p[2]!, p.q[0]!, p.q[1]!, p.q[2]!, p.q[3]!]);
  }
  return { at: [g.latDeg, g.lonDeg, g.heightM], yaw, pitch, mode: "walk", bodies };
}

export class PeerLayer {
  readonly group = new THREE.Group();
  private drawn = new Map<string, PersonLayer>();

  /**
   * `person`: this document's walker as the compile placed it (what each peer is drawn as), and `bodies` the compiled
   * scene's bodies (where its bodies start). `models`: the people's models the view has read.
   */
  constructor(
    private geo: GeoReference,
    private person: CompiledPerson,
    private bodies: readonly { id: string; at?: number[]; rot?: number[] }[],
    private models: ReadonlyMap<string, PersonModel>,
  ) {
    this.group.name = "peers";
  }

  /** The handles drawn now. */
  get handles(): string[] {
    return [...this.drawn.keys()];
  }

  /** Draw these people where their frames say, and no one else. → the handles that could not be drawn (no body). */
  set(peers: readonly Peer[]): string[] {
    const keep = new Set<string>(), undrawn: string[] = [];
    for (const peer of peers) {
      const f = peer.frame;
      if (f.mode !== "walk" || !f.bodies?.length) {
        undrawn.push(peer.handle);
        continue;
      }
      let layer = this.drawn.get(peer.handle);
      if (!layer) {
        layer = new PersonLayer([{ ...this.person, ghost: undefined, cloths: [], strands: [] }], this.bodies, this.models);
        if (layer.problems.length) {
          layer.dispose();
          undrawn.push(peer.handle);
          continue;
        }
        layer.group.name = `peer/${peer.handle}`;
        layer.group.userData.peer = { handle: peer.handle, name: peer.name };
        this.group.add(layer.group);
        this.drawn.set(peer.handle, layer);
      }
      keep.add(peer.handle);
      const at = geodeticToEnu({ latDeg: f.at[0], lonDeg: f.at[1], heightM: f.at[2] }, this.geo.origin);
      const byName = new Map(f.bodies.map((b) => [b[0], b]));
      const unit = this.person.id;
      layer.poseOne(unit, (body) => {
        const b = body.startsWith(`${unit}-`) ? byName.get(body.slice(unit.length + 1)) : undefined;
        return b ? { p: [at[0] + b[1], at[1] + b[2], at[2] + b[3]], q: [b[4], b[5], b[6], b[7]] } : null;
      });
    }
    for (const [handle, layer] of this.drawn) {
      if (keep.has(handle)) continue;
      this.group.remove(layer.group);
      layer.dispose();
      this.drawn.delete(handle);
    }
    return undrawn;
  }

  /** Where a drawn peer's head is now (mm, the document's frame), for a name over it; null when not drawn. */
  headOf(handle: string): THREE.Vector3 | null {
    const layer = this.drawn.get(handle);
    if (!layer) return null;
    const box = new THREE.Box3().setFromObject(layer.group);
    return box.isEmpty() ? null : new THREE.Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.max.z + 150);
  }

  dispose(): void {
    for (const layer of this.drawn.values()) layer.dispose();
    this.drawn.clear();
    this.group.clear();
  }
}
