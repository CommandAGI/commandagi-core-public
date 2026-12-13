// THE TOUCH MODE'S INPUT on the viewport (docs/formats.md § simulations, **Touch**; world/sim-touch.js resolves a press,
// the same picker the workbench's simulation editor uses). The
// viewport hands it its pointer events while the Touch domain is on. It acts on the viewport's live world through the
// session's commands (grab, drag, release, move, seat), each recorded with the viewport's principal, and writes to the
// code only what the design keeps: a seated end's socket, a pulled-out end's freedom, a part moved and seated.
//
// Feedback is drawn on the press itself, from the newest frame the page already has (a ring at the target, coloured by
// its connector state), before any command reaches the session. Per frame it reads every rod end's connector state from
// the frame (the engine's `connectors`, sim/connectors.ts names them) and marks the sockets a held end is aligned with.
import * as THREE from "three";
import type { Feature, ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";
import type { LiveWorld } from "@commandagi/app-3d-design/sim/live-world";
import { HAND } from "@commandagi/app-3d-design/sim/engine-world";
import { connectorEnds, seatCommand, type ConnectorEnd, type ConnectorState } from "../../sim/connectors";
import { connectorEdit } from "../../sim/write-back";
import type { PortFrame, RodGeom } from "../model/rods";
import { FINGER_PX, TouchPointers, pressRing, resolvePress, type TouchCandidate } from "@commandagi/world/sim-touch.js";

/** What the controller needs of the viewport: its canvas and camera, its live world, its bodies, its store, its view. */
export interface TouchHost {
  canvas: HTMLElement;
  camera(): THREE.Camera;
  /** The group the controller draws its marks in (above everything, no depth test). */
  marks: THREE.Group;
  world(): LiveWorld | null;
  /** Whether the live world is the editor's (the edit phase): what the design keeps is written only then. */
  editing(): boolean;
  /** The meshes a part is pressed on (each with `userData.bodyId`). */
  bodies(): THREE.Object3D[];
  doc(): ThreeDDocument;
  rods(): readonly RodGeom[];
  ports(): readonly PortFrame[];
  readOnly(): boolean;
  updateFeature(id: string, patch: Partial<Feature>): void;
  /** A socket tapped: the wire tool's start or end (store.rodToolPort, the tool turned on with the default wire). */
  tapPort(ref: string): void;
  orbit(dx: number, dy: number): void;
  zoom(factor: number): void;
  /** Ask for a frame to be drawn now (the press's feedback is drawn on the next animation frame). */
  redraw(): void;
}

type Drag =
  | { kind: "pin"; end: ConnectorEnd; index: number; plane: THREE.Plane }
  | { kind: "part"; bodyId: string; dynamic: boolean; plane: THREE.Plane; grabbedAt: THREE.Vector3; origin: Vec3; center: Vec3 }
  | { kind: "port"; ref: string }
  | { kind: "orbit"; x: number; y: number };

const STATE_COLOR: Record<ConnectorState | "part" | "port", number> = { free: 0xf59e0b, aligned: 0x16a34a, seated: 0x2563eb, "pulled-out": 0xdc2626, part: 0xf59e0b, port: 0x2563eb };
/** The most sockets marked aligned at once (one per held end; a part has a few leads). */
const MARKS = 8;

export class TouchController {
  private readonly pointers = new TouchPointers();
  private drag: Drag | null = null;
  private portMap: Map<string, PortFrame> | null = null;
  private portsOf: readonly PortFrame[] | null = null;
  private readonly ring: THREE.Mesh;
  private readonly aligned: THREE.Mesh[] = [];
  /** The ends whose socket this world has written to the code already (so a frame does not write it twice). */
  private written = new Set<string>();
  /** The ends the last release seated, until a frame shows them in: when it does is `timing.seatedAt`. */
  private awaiting = new Set<string>();
  private writtenFor: unknown = null;
  /** The press's time and when its feedback was drawn (ms, performance.now): the journey and the tests read them. */
  readonly timing = { pressAt: 0, feedbackAt: 0, releaseAt: 0, seatedAt: 0 };

  constructor(private readonly host: TouchHost) {
    const ringGeo = new THREE.RingGeometry(0.72, 1, 32);
    const mat = (c: number) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide });
    this.ring = new THREE.Mesh(ringGeo, mat(STATE_COLOR.free));
    this.ring.renderOrder = 10;
    this.ring.visible = false;
    host.marks.add(this.ring);
    for (let i = 0; i < MARKS; i++) {
      const m = new THREE.Mesh(ringGeo, mat(STATE_COLOR.aligned));
      m.renderOrder = 10;
      m.visible = false;
      this.aligned.push(m);
      host.marks.add(m);
    }
  }

  /** Whether a gesture is going on (a finger down on the view). */
  get active(): boolean {
    return this.pointers.count > 0;
  }

  private ports(): Map<string, PortFrame> {
    const ports = this.host.ports();
    if (ports !== this.portsOf || !this.portMap) {
      this.portMap = new Map(ports.map((p) => [p.ref, p]));
      this.portsOf = ports;
    }
    return this.portMap;
  }
  private ends(world: LiveWorld): ConnectorEnd[] {
    const frame = world.frame();
    return frame ? connectorEnds(world.compiled, frame, this.ports()) : [];
  }
  private screenOf(p: readonly number[]): [number, number] {
    const rect = this.host.canvas.getBoundingClientRect(), v = new THREE.Vector3(p[0], p[1], p[2]).project(this.host.camera());
    return [rect.left + ((v.x + 1) / 2) * rect.width, rect.top + ((1 - v.y) / 2) * rect.height];
  }
  private rayAt(x: number, y: number): THREE.Raycaster {
    const rect = this.host.canvas.getBoundingClientRect(), r = new THREE.Raycaster();
    r.setFromCamera(new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1), this.host.camera());
    return r;
  }
  private planeThrough(p: THREE.Vector3): THREE.Plane {
    const n = new THREE.Vector3();
    this.host.camera().getWorldDirection(n);
    return new THREE.Plane().setFromNormalAndCoplanarPoint(n, p);
  }
  private pointOn(plane: THREE.Plane, x: number, y: number): THREE.Vector3 | null {
    const p = new THREE.Vector3();
    return this.rayAt(x, y).ray.intersectPlane(plane, p) ? p : null;
  }
  /** A ring at `at`, FINGER_PX across on the screen, facing the camera. */
  private place(m: THREE.Mesh, at: readonly number[], color: number, px = FINGER_PX): void {
    const cam = this.host.camera(), p = new THREE.Vector3(at[0], at[1], at[2]), rect = this.host.canvas.getBoundingClientRect();
    // The world's size of one pixel at that depth.
    const a = p.clone().project(cam), b = new THREE.Vector3(a.x + 2 / Math.max(rect.width, 1), a.y, a.z).unproject(cam);
    m.scale.setScalar(Math.max(p.distanceTo(b) * px, 1e-6));
    m.position.copy(p);
    m.quaternion.copy(cam.quaternion);
    (m.material as THREE.MeshBasicMaterial).color.setHex(color);
    m.visible = true;
  }

  /** A part's body under the finger: the press, then two rings round it (pressRing), each a ray into the scene. */
  private partAt(x: number, y: number): { bodyId: string; point: THREE.Vector3 } | null {
    const meshes = this.host.bodies();
    for (const [dx, dy] of pressRing()) {
      const hit = this.rayAt(x + dx, y + dy).intersectObjects(meshes, false)[0];
      const bodyId = hit?.object.userData.bodyId as string | undefined;
      if (hit && bodyId) return { bodyId, point: hit.point };
    }
    return null;
  }

  down(e: PointerEvent): void {
    this.host.canvas.setPointerCapture?.(e.pointerId);
    this.pointers.press(e.pointerId, e.clientX, e.clientY);
    if (this.pointers.count > 1) return this.cancel();
    this.timing.pressAt = performance.now();
    const world = this.host.world(), editable = !this.host.readOnly();
    const ends = world ? this.ends(world) : [];
    const candidates: TouchCandidate[] = [];
    if (world && editable) for (const [k, end] of ends.entries()) candidates.push({ kind: "pin", id: String(k), screen: this.screenOf(end.tip), depth: 0 });
    const part = world && editable ? this.partAt(e.clientX, e.clientY) : null;
    if (part && world!.bodyType(part.bodyId) !== "fixed" && world!.bodyType(part.bodyId) !== null) candidates.push({ kind: "part", id: part.bodyId, screen: [e.clientX, e.clientY], depth: 0 });
    if (editable) for (const p of this.host.ports()) if (p.hold === "insert") candidates.push({ kind: "port", id: p.ref, screen: this.screenOf(p.at), depth: 0 });
    const target = resolvePress([e.clientX, e.clientY], candidates);
    if (!target || (!world && target.kind !== "port")) {
      this.drag = { kind: "orbit", x: e.clientX, y: e.clientY };
      return;
    }
    if (target.kind === "pin" && world) {
      const end = ends[Number(target.id)]!;
      // A seated end is taken a few nodes up its rod, so the pull draws it out of its socket (a held node does not move).
      const index = end.state === "seated" ? end.inner + (end.inner > end.node ? 2 : -2) : end.node;
      const x = world.frame()!.sets[end.sceneId]!, at: Vec3 = [x[3 * index]!, x[3 * index + 1]!, x[3 * index + 2]!];
      this.place(this.ring, end.tip, STATE_COLOR[end.state]);
      world.grabParticle(end.sceneId, index, at, HAND.maxForce, HAND.stiffness);
      this.drag = { kind: "pin", end, index, plane: this.planeThrough(new THREE.Vector3(...at)) };
    } else if (target.kind === "part" && world) {
      const meta = world.compiled.bodies.find((b) => b.bodyId === part!.bodyId)!, dp = world.frame()?.rigid[part!.bodyId]?.dp ?? [0, 0, 0];
      const origin: Vec3 = [meta.center[0] + dp[0], meta.center[1] + dp[1], meta.center[2] + dp[2]];
      const dynamic = world.bodyType(part!.bodyId) === "dynamic";
      this.place(this.ring, part!.point.toArray(), STATE_COLOR.part);
      if (dynamic) world.grab(part!.bodyId, part!.point.toArray() as Vec3, HAND);
      this.drag = { kind: "part", bodyId: part!.bodyId, dynamic, plane: this.planeThrough(part!.point), grabbedAt: part!.point.clone(), origin, center: [...meta.center] as Vec3 };
    } else {
      const port = this.host.ports().find((p) => p.ref === target.id)!;
      this.place(this.ring, port.at, STATE_COLOR.port);
      this.drag = { kind: "port", ref: port.ref };
    }
    this.timing.feedbackAt = performance.now();
    this.host.redraw();
  }

  move(e: PointerEvent): void {
    const two = this.pointers.move(e.pointerId, e.clientX, e.clientY);
    if (two) {
      if (two.zoom !== 1) this.host.zoom(two.zoom);
      if (two.dx || two.dy) this.host.orbit(two.dx, two.dy);
      return;
    }
    const d = this.drag, world = this.host.world();
    if (!d) return;
    if (d.kind === "orbit") {
      this.host.orbit(e.clientX - d.x, e.clientY - d.y);
      d.x = e.clientX;
      d.y = e.clientY;
      return;
    }
    if (!world || d.kind === "port") return;
    const p = this.pointOn(d.plane, e.clientX, e.clientY);
    if (!p) return;
    if (d.kind === "pin") world.dragParticle(p.toArray() as Vec3);
    else if (d.dynamic) world.setKinematicTarget(d.bodyId, p.toArray() as Vec3);
    else {
      const to: Vec3 = [d.origin[0] + p.x - d.grabbedAt.x, d.origin[1] + p.y - d.grabbedAt.y, d.origin[2] + p.z - d.grabbedAt.z];
      void world.move(d.bodyId, to);
      this.place(this.ring, p.toArray(), STATE_COLOR.part);
    }
  }

  up(e: PointerEvent): void {
    this.pointers.lift(e.pointerId);
    const d = this.drag;
    this.drag = null;
    this.ring.visible = false;
    if (!d || this.pointers.count > 0) return;
    const world = this.host.world();
    this.timing.releaseAt = performance.now();
    this.awaiting.clear();
    if (d.kind === "port") return this.host.readOnly() ? undefined : this.host.tapPort(d.ref);
    if (!world || d.kind === "orbit") return;
    if (d.kind === "pin") {
      void world.releaseParticle(false, { sceneId: d.end.sceneId, index: d.index, featureId: d.end.featureId }).then(() => this.seatAligned(world, (e) => e.featureId === d.end.featureId && e.end === d.end.end && e.strand === d.end.strand));
      return;
    }
    if (d.dynamic) world.release(d.bodyId);
    void this.seatPart(world, d);
  }

  /** Another finger, or the OS taking the pointer: what one finger held is let go where it is, and nothing is seated. */
  cancel(): void {
    const d = this.drag, world = this.host.world();
    this.drag = null;
    this.ring.visible = false;
    if (!d || !world) return;
    if (d.kind === "pin") void world.releaseParticle(false, { sceneId: d.end.sceneId, index: d.index, featureId: d.end.featureId });
    else if (d.kind === "part" && d.dynamic) world.release(d.bodyId);
  }
  lift(e: PointerEvent): void {
    this.pointers.lift(e.pointerId);
    if (this.pointers.count === 0) this.cancel();
  }

  /** Each end `which` picks that is aligned with a socket now, seated there by the session's `seat`. → the seated ends. */
  private async seatAligned(world: LiveWorld, which: (e: ConnectorEnd) => boolean): Promise<{ end: ConnectorEnd; port: PortFrame }[]> {
    const seated: { end: ConnectorEnd; port: PortFrame }[] = [];
    for (const end of this.ends(world).filter((e) => which(e) && e.state === "aligned" && e.port)) {
      const r = await world.command("seat", seatCommand(end, end.port!));
      if (!r.error) {
        seated.push({ end, port: end.port! });
        this.awaiting.add(`${end.featureId}:${end.end}:${end.strand}`);
      }
      else console.info("[touch] not seated:", r.error);
    }
    return seated;
  }

  /**
   * A part let go: its leads aligned with sockets are seated; while editing, the part's placement is written where it was
   * moved, with its leads' sockets, in one edit (a placement's `ends`, as a part dragged into a socket row writes them).
   */
  private async seatPart(world: LiveWorld, d: Extract<Drag, { kind: "part" }>): Promise<void> {
    const doc = this.host.doc(), placement = Object.values(doc.features).find((f) => f.type === "externalPart" && (d.bodyId === f.id || d.bodyId.startsWith(`${f.id}/`)));
    const mine = (e: ConnectorEnd) => !!placement && e.featureId.startsWith(`${placement.id}/`);
    const writes = this.host.editing() && !this.host.readOnly() && !d.dynamic && !!placement;
    // Its leads' sockets go into the one edit below, not one edit each as frames show them seated.
    const keys = writes ? this.ends(world).filter(mine).map((e) => `${e.featureId}:${e.end}`).filter((k) => !this.written.has(k)) : [];
    for (const k of keys) this.written.add(k);
    const seated = await this.seatAligned(world, mine);
    for (const k of keys) if (!seated.some(({ end }) => `${end.featureId}:${end.end}` === k)) this.written.delete(k);
    if (!writes || !placement) return;
    const dp = world.frame()?.rigid[d.bodyId]?.dp ?? [0, 0, 0];
    const p = (placement as unknown as { placement: { position: Vec3 } }).placement;
    let next = doc, patch: Partial<Feature> = {};
    for (const { end, port } of seated) {
      const edit = connectorEdit(next, end.featureId, end.end, port.ref);
      if (!edit) continue;
      patch = { ...patch, ...edit.patch } as Partial<Feature>;
      next = { ...next, features: { ...next.features, [edit.feature]: { ...next.features[edit.feature]!, ...edit.patch } as Feature } };
    }
    const moved = Math.hypot(dp[0], dp[1], dp[2]) > 1e-3;
    if (moved) patch = { ...patch, placement: { ...p, position: [p.position[0] + dp[0], p.position[1] + dp[1], p.position[2] + dp[2]].map((v) => Math.round(v * 100) / 100) as Vec3 } } as Partial<Feature>;
    if (Object.keys(patch).length) this.host.updateFeature(placement.id, patch);
  }

  /**
   * A frame of the live world: the sockets the held end (or the held part's leads) is aligned with are marked, and while
   * editing, an end seated or pulled out by anyone (a person here, an agent in the run) is written to the code once.
   */
  frame(world: LiveWorld): void {
    if (world.compiled !== this.writtenFor) {
      this.written = new Set();
      this.writtenFor = world.compiled;
    }
    const ends = this.ends(world), d = this.drag;
    let k = 0;
    for (const end of ends) {
      const held = d?.kind === "pin" ? d.end.featureId === end.featureId && d.end.end === end.end && d.end.strand === end.strand : d?.kind === "part" ? end.featureId.startsWith(`${d.bodyId}/`) : false;
      if (held && end.state === "aligned" && end.port && k < MARKS) this.place(this.aligned[k++]!, end.port.at, STATE_COLOR.aligned, FINGER_PX * 0.6);
      if (held && d?.kind === "pin") this.place(this.ring, end.tip, STATE_COLOR[end.state]);
    }
    for (; k < MARKS; k++) this.aligned[k]!.visible = false;
    if (this.awaiting.size && [...this.awaiting].every((key) => ends.some((e) => `${e.featureId}:${e.end}:${e.strand}` === key && e.state === "seated"))) {
      this.timing.seatedAt = performance.now();
      this.awaiting.clear();
    }
    if (!this.host.editing() || this.host.readOnly()) return;
    const doc = this.host.doc(), rods = new Map(this.host.rods().map((r) => [r.featureId, r]));
    for (const end of ends) {
      const key = `${end.featureId}:${end.end}`, has = end.strand === 0 ? rods.get(end.featureId)?.[end.end]?.port : undefined;
      if (this.written.has(key) || end.strand !== 0) continue;
      const port = end.state === "seated" ? end.port?.ref : end.state === "pulled-out" ? null : undefined;
      if (port === undefined || (port !== null && has === port) || (port === null && !has)) continue;
      const x = world.frame()!.rods[end.featureId]?.strands[0];
      const strand = x ? Array.from({ length: x.length / 3 }, (_, i) => [x[3 * i]!, x[3 * i + 1]!, x[3 * i + 2]!]) : undefined;
      const edit = connectorEdit(doc, end.featureId, end.end, port, strand);
      this.written.add(key);
      if (edit) this.host.updateFeature(edit.feature, edit.patch);
    }
  }

  dispose(): void {
    this.host.marks.remove(this.ring, ...this.aligned);
    this.ring.geometry.dispose();
    for (const m of [this.ring, ...this.aligned]) (m.material as THREE.Material).dispose();
  }
}
