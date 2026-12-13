"use client";
/**
 * THE MACHINE'S DIGITAL TWIN — the centre of the 3D app's CAM and slicing modes (docs/wave-g.md, owner decision
 * 2): a workplate with the part on it, the program's path over it, a tool, and the annotations beside the machine.
 *
 * Two sources drive the tool, never mixed and always labelled:
 *
 *   simulation  the program played at its commanded feeds (`programTimeline` / `simulateAt` in
 *               packages/domain/world/twin.js). A preview of what the program asks for.
 *   live        a unit's channel records (`twinFromRecords`): the position the machine last REPORTED, its
 *               status, the line it was last sent, spindle / laser / extruder values it measured, alarms, and
 *               how far its reported position sits from the commanded move (a deviation beyond tolerance is
 *               annotated). A lost link is "state unknown" and no tool is drawn — never the last place it was.
 *
 * The run button sends the program through the workbench's door (`twin.run`, devices.js): recorded first with its
 * principal; a simulated unit runs in the simulator only; a physical one takes a standing grant. A unit with a declared
 * travel runs a program only once its session has homed and read the work offset (docs/devices.md § the admission
 * gate): the home button sends the unit's homing verb (its answer reads the offset), and a run before it offers that home
 * in the pane. A home is a real motion on a physical unit, so it is only ever the person's own press.
 *
 * three is loaded inside the effect, as in every 3D view of this package, so it lands in this chunk only.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  annotate,
  deviation,
  liveLine,
  programTimeline,
  simulateAt,
  twinFromRecords,
  type Annotation,
  type LiveState,
  type SimState,
  type Timeline,
  type Vec3,
} from "../../../../../domain/world/twin.js";
import { House, Play, Square, X } from "lucide-react";
import { useTranslations } from "./messages";
import type { TwinService, TwinTarget, TwinUnit } from "./service";

export interface TwinProgram {
  id: string;
  label: string;
  /** The G-code, as text. */
  text: string;
}

/** What stands on the workplate, in the program's work frame (mm). */
export interface TwinWorkpiece {
  /** The stock block: [0, x] × [0, y] × [-z, 0] (Z0 at its top), or null when not stated. */
  stock: { x: number; y: number; z: number } | null;
  /** The part's footprint, drawn as an outline box inside the stock (or on the plate). */
  part: { x: number; y: number; atX: number; atY: number; z: number } | null;
  fixtures: readonly { name: string; x: number; y: number; w: number; d: number; z: number }[];
  /** Work Z of the workplate's top face. */
  plateZ: number;
  /** A mesh standing on the plate (triangle positions, work frame), or null. */
  mesh: Float32Array | null;
  /** The cutter's diameter, for the tool drawn (mm). */
  toolDiameterMm?: number;
}

export interface TwinViewProps {
  programs: readonly TwinProgram[];
  activeId: string | null;
  workpiece: TwinWorkpiece;
  twin?: TwinService;
  target: TwinTarget | null;
  onTarget?: (t: TwinTarget | null) => void;
  /** Show the layer slider (a program that builds up in layers). */
  layers?: boolean;
}

const SPEEDS = [1, 10, 60, 300];
interface TwinPalette {
  bg: number;
  ahead: number;
  other: number;
  rapid: number;
  cut: number;
  extrude: number;
  laser: number;
  feed: number;
  current: number;
  stock: number;
  stockEdge: number;
  part: number;
  partEdge: number;
  fixture: number;
  fixtureEdge: number;
  plate: number;
  plateEdge: number | null;
  grid: number;
  tool: number;
  toolBody: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  sunIntensity: number;
  fillIntensity: number;
  contactShadow: boolean;
}
const DARK_PALETTE: TwinPalette = {
  bg: 0x0b0d10,
  ahead: 0x8d9aa8,
  other: 0x46505b,
  rapid: 0x3a4148,
  cut: 0x3ddc84,
  extrude: 0xff8a3d,
  laser: 0xff4d4d,
  feed: 0x9fb4c8,
  current: 0xffffff,
  stock: 0x9aa7b4,
  stockEdge: 0x9aa7b4,
  part: 0x4fb3ff,
  partEdge: 0x4fb3ff,
  fixture: 0x6d6457,
  fixtureEdge: 0x6d6457,
  plate: 0x1b1f24,
  plateEdge: null,
  grid: 0x2c333b,
  tool: 0xe8edf2,
  toolBody: 0x59636e,
  hemiSky: 0xdfe8f2,
  hemiGround: 0x20242a,
  hemiIntensity: 1.1,
  sunIntensity: 1.3,
  fillIntensity: 0,
  contactShadow: false,
};
const LIGHT_PALETTE: TwinPalette = {
  bg: 0xffffff,
  ahead: 0x6b7a8c,
  other: 0xa2aebc,
  rapid: 0xd97706,
  cut: 0x059669,
  extrude: 0xd95f02,
  laser: 0xdc2626,
  feed: 0x1d4ed8,
  current: 0x111827,
  stock: 0x8d9aa8,
  stockEdge: 0x526071,
  part: 0x0f62fe,
  partEdge: 0x0f62fe,
  fixture: 0x8a6d48,
  fixtureEdge: 0x574229,
  plate: 0xf4f6f9,
  plateEdge: 0xcbd4df,
  grid: 0xdde3eb,
  tool: 0x64748b,
  toolBody: 0x1f2937,
  hemiSky: 0xffffff,
  hemiGround: 0xcbd5e1,
  hemiIntensity: 1.45,
  sunIntensity: 1.35,
  fillIntensity: 0.55,
  contactShadow: true,
};
const isLightTheme = () => typeof document !== "undefined" && document.documentElement.dataset.theme === "light";

const fmt = (n: number, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : "–");
const clock = (s: number) => {
  if (!Number.isFinite(s)) return "–";
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};

type ToolKind = "cutter" | "nozzle" | "beam";
const toolOf = (tl: Timeline | null): ToolKind => (tl?.flavor === "fdm" ? "nozzle" : tl?.flavor === "laser" ? "beam" : "cutter");

/** The index of the first move of `line` or later (moves run in line order). */
function moveOfLine(tl: Timeline, line: number | null | undefined): number {
  if (!Number.isFinite(line as number)) return -1;
  const i = tl.moves.findIndex((m) => m.line >= (line as number));
  return i < 0 ? tl.moves.length - 1 : i;
}

export function TwinView({ programs, activeId, workpiece, twin, target: given, onTarget, layers = false }: TwinViewProps) {
  const t = useTranslations("editors.twin");
  const mountRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(10);
  const [seconds, setSeconds] = useState(0);
  const [layer, setLayer] = useState(0);
  const [showRapids, setShowRapids] = useState(false);
  const [follow, setFollow] = useState(false);
  const [units, setUnits] = useState<TwinUnit[]>(() => twin?.units() ?? []);
  const [records, setRecords] = useState<number>(0); // a tick: the unit's records changed
  const [runMsg, setRunMsg] = useState<{ text: string; bad: boolean } | null>(null);
  // The offer to home the unit, then run: shown when a run needs a place the session does not know yet.
  const [homeOffer, setHomeOffer] = useState(false);
  const [homing, setHoming] = useState(false);
  const [notes, setNotes] = useState<Annotation[]>([]);
  const [light, setLight] = useState<boolean>(isLightTheme);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setLight(isLightTheme());
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);

  const active = useMemo(() => programs.find((p) => p.id === activeId) ?? programs[0] ?? null, [programs, activeId]);
  const timeline = useMemo<Timeline | null>(() => {
    if (!active) return null;
    try {
      return programTimeline(active.text);
    } catch {
      return null;
    }
  }, [active]);
  const tool = toolOf(timeline);
  const programsKey = programs.map((p) => `${p.id}:${p.text.length}`).join("|");
  const workpieceKey = JSON.stringify({ ...workpiece, mesh: workpiece.mesh?.length ?? 0 });

  // ─── the units the door lists, kept fresh ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!twin) return;
    setUnits(twin.units());
    const off = twin.onChange(() => setUnits(twin.units()));
    const poll = setInterval(() => setUnits(twin.units()), 3000);
    return () => {
      off();
      clearInterval(poll);
    };
  }, [twin]);

  // The unit the document names may be a design's that no pane shows yet: the door reads it, then lists it.
  const namedUnit = given?.unit ?? null;
  useEffect(() => {
    if (!twin?.see || !namedUnit) return;
    let live = true;
    void twin.see(namedUnit).then(() => live && setUnits(twin.units()), () => {});
    return () => {
      live = false;
    };
  }, [twin, namedUnit]);

  // A target may name only its unit (a dashboard pane's `view.unit`): its first channel that runs programs is taken.
  const unit = given ? units.find((u) => u.key === given.unit) ?? null : null;
  const channel = unit?.channels.find((c) => c.id === given?.channel) ?? (given && !given.channel ? unit?.channels[0] ?? null : null);
  const targetUnit = given?.unit ?? null;
  const targetChannel = given?.channel || channel?.id || null;
  const targetName = given?.name || unit?.name || targetUnit || "";
  const target: TwinTarget | null = useMemo(
    () => (targetUnit && targetChannel ? { unit: targetUnit, channel: targetChannel, name: targetName } : null),
    [targetUnit, targetChannel, targetName],
  );
  const connected = !!channel?.bound;

  // ─── the live stream of the chosen unit ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (!twin || !target || !connected) return;
    const off = twin.subscribe(target.unit, target.channel, () => setRecords((n) => n + 1));
    setRecords((n) => n + 1);
    return off;
  }, [twin, target, connected]);

  const live: (LiveState & { line?: number | null; of?: number; text?: string }) | null = useMemo(() => {
    if (!twin || !target || !connected) return null;
    const recs = twin.records(target.unit, target.channel);
    if (!recs) return null;
    const st = twinFromRecords(recs);
    const at = active ? liveLine(active.text, st) : null;
    return { ...st, ...(at ? { line: at.line, of: at.of, text: at.text, progress: st.progress ?? at.progress } : {}) };
    // `records` is the tick that says the stream grew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [twin, target, connected, records, active]);

  const liveOn = follow && !!live;
  // A unit already running a job when the twin opens on it (another pane sent it, or an agent did) is followed live
  // at once: what the machine is doing now is the first thing the twin shows. Once per target; the person may leave it.
  const autoFollowed = useRef<string | null>(null);
  const busy = !!channel?.busy;
  useEffect(() => {
    const key = target ? `${target.unit}|${target.channel}` : null;
    if (key && busy && live && autoFollowed.current !== key) {
      autoFollowed.current = key;
      setFollow(true);
    }
  }, [target, busy, live]);

  // ─── the simulation clock ─────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    setSeconds(0);
    setPlaying(false);
    setLayer(Math.max(0, (timeline?.levels.length ?? 1) - 1));
  }, [timeline]);
  useEffect(() => {
    if (!playing || !timeline) return;
    let last = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setSeconds((s) => {
        const next = s + dt * speed;
        if (next >= timeline.seconds) {
          setPlaying(false);
          return timeline.seconds;
        }
        return next;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, timeline]);

  const sim: SimState | null = useMemo(() => (timeline ? simulateAt(timeline, seconds) : null), [timeline, seconds]);

  // What the tool and the path show now: the live machine when following, else the simulation.
  const shown = useMemo(() => {
    // The live machine is shown with or without a program here: without one there is no path to follow and nothing to
    // compare with, but the tool is where the machine reported it and the line it was last sent is said.
    if (liveOn && live) {
      const index = timeline ? moveOfLine(timeline, live.line) : -1;
      // The program's frame: the reported work position, or the machine position less the offset the controller reported.
      const at = live.workAt ?? (live.frame === "work" ? live.at : null);
      const dev = timeline ? deviation(timeline, live, live.line ?? null) : null;
      // The feed the program commands at the line the machine is on (what the machine was told, not a measurement).
      const feed = timeline && index >= 0 ? timeline.moves[index]?.feed ?? null : null;
      return { at, index, state: live as LiveState, dev, feed };
    }
    if (!timeline || !sim) return null;
    return { at: sim.at, index: sim.index, state: sim as SimState, dev: null, feed: null };
  }, [timeline, liveOn, live, sim]);

  useEffect(() => {
    if (!shown) {
      setNotes([]);
      return;
    }
    const ns = annotate(shown.state, { program: active ? { text: active.text, lines: timeline?.lines ?? 0 } : null, dev: shown.dev, feed: shown.feed });
    setNotes(ns);
  }, [shown, active, timeline]);

  // ─── the scene ────────────────────────────────────────────────────────────────────────────────────
  const apiRef = useRef<{
    set: (at: Vec3 | null, index: number, fraction: number) => void;
    setRapids: (on: boolean) => void;
    setLayer: (k: number) => void;
  } | null>(null);

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | null = null;
    setReady(false);
    setError(null);
    void (async () => {
      try {
        const THREE = await import("three");
        const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
        const mount = mountRef.current;
        if (!mount || disposed) return;
        const palette = light ? LIGHT_PALETTE : DARK_PALETTE;
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(palette.bg);
        const camera = new THREE.PerspectiveCamera(45, Math.max(1, mount.clientWidth) / Math.max(1, mount.clientHeight), 0.5, 200000);
        camera.up.set(0, 0, 1);
        const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        renderer.setSize(Math.max(1, mount.clientWidth), Math.max(1, mount.clientHeight));
        renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
        mount.appendChild(renderer.domElement);
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        scene.add(new THREE.HemisphereLight(palette.hemiSky, palette.hemiGround, palette.hemiIntensity));
        const sun = new THREE.DirectionalLight(0xffffff, palette.sunIntensity);
        sun.position.set(0.6, -0.8, 1.4);
        scene.add(sun);
        if (palette.fillIntensity > 0) {
          const fill = new THREE.DirectionalLight(0xeef4ff, palette.fillIntensity);
          fill.position.set(-0.8, 0.7, 0.9);
          scene.add(fill);
        }
        const disposables: { dispose: () => void }[] = [];
        const keep = <T extends { dispose: () => void }>(x: T) => (disposables.push(x), x);

        // Bounds of everything on the plate, for the plate's size and the camera.
        const min: Vec3 = [Infinity, Infinity, Infinity];
        const max: Vec3 = [-Infinity, -Infinity, -Infinity];
        const grow = (p: readonly number[]) => {
          for (let i = 0; i < 3; i++) {
            if (Number.isFinite(p[i]!)) {
              min[i] = Math.min(min[i]!, p[i]!);
              max[i] = Math.max(max[i]!, p[i]!);
            }
          }
        };
        const { stock, part, fixtures, plateZ, mesh } = workpiece;
        if (stock) {
          grow([0, 0, -stock.z]);
          grow([stock.x, stock.y, 0]);
        }
        if (part) {
          grow([part.atX, part.atY, plateZ]);
          grow([part.atX + part.x, part.atY + part.y, plateZ + part.z]);
        }
        for (const f of fixtures) {
          grow([f.x, f.y, plateZ]);
          grow([f.x + f.w, f.y + f.d, f.z]);
        }
        if (timeline?.bounds) {
          grow(timeline.bounds.min);
          grow(timeline.bounds.max);
        }
        if (mesh) for (let i = 0; i < mesh.length; i += 3) grow([mesh[i]!, mesh[i + 1]!, mesh[i + 2]!]);
        for (let i = 0; i < 3; i++) {
          if (!Number.isFinite(min[i]!)) min[i] = 0;
          if (!Number.isFinite(max[i]!)) max[i] = i === 2 ? 10 : 100;
        }
        const span = Math.max(max[0] - min[0], max[1] - min[1], 20);

        // The workplate: a slab under everything, with a 10 mm grid (and soft studio contact shadow in light mode).
        const margin = span * 0.25;
        const px0 = min[0] - margin, px1 = max[0] + margin, py0 = min[1] - margin, py1 = max[1] + margin;
        const plateW = px1 - px0, plateD = py1 - py0;
        const plateGeom = keep(new THREE.BoxGeometry(plateW, plateD, 4));
        const plate = new THREE.Mesh(plateGeom, keep(new THREE.MeshStandardMaterial({ color: palette.plate, roughness: 0.88, metalness: light ? 0.04 : 0.0 })));
        plate.position.set((px0 + px1) / 2, (py0 + py1) / 2, plateZ - 2);
        scene.add(plate);
        if (palette.plateEdge !== null) {
          const plateEdges = new THREE.LineSegments(keep(new THREE.EdgesGeometry(plateGeom)), keep(new THREE.LineBasicMaterial({ color: palette.plateEdge })));
          plateEdges.position.copy(plate.position);
          scene.add(plateEdges);
        }
        if (palette.contactShadow) {
          const sz = 64;
          const data = new Uint8Array(sz * sz * 4);
          for (let y = 0; y < sz; y++) {
            for (let x = 0; x < sz; x++) {
              const dx = (x + 0.5) / sz * 2 - 1;
              const dy = (y + 0.5) / sz * 2 - 1;
              const d = Math.min(1, Math.hypot(dx, dy));
              const falloff = Math.pow(1 - d, 1.8);
              const idx = (y * sz + x) * 4;
              data[idx] = 15;
              data[idx + 1] = 23;
              data[idx + 2] = 42;
              data[idx + 3] = Math.round(falloff * 38);
            }
          }
          const shadowTex = keep(new THREE.DataTexture(data, sz, sz, THREE.RGBAFormat));
          shadowTex.magFilter = THREE.LinearFilter;
          shadowTex.minFilter = THREE.LinearFilter;
          shadowTex.needsUpdate = true;
          const shadowPlane = new THREE.Mesh(
            keep(new THREE.PlaneGeometry(plateW * 1.28, plateD * 1.28)),
            keep(new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false })),
          );
          shadowPlane.position.set((px0 + px1) / 2, (py0 + py1) / 2, plateZ - 4.15);
          scene.add(shadowPlane);
        }
        const step = span > 400 ? 50 : 10;
        const grid: number[] = [];
        for (let x = Math.ceil(px0 / step) * step; x <= px1; x += step) grid.push(x, py0, plateZ + 0.02, x, py1, plateZ + 0.02);
        for (let y = Math.ceil(py0 / step) * step; y <= py1; y += step) grid.push(px0, y, plateZ + 0.02, px1, y, plateZ + 0.02);
        const gridGeom = keep(new THREE.BufferGeometry());
        gridGeom.setAttribute("position", new THREE.Float32BufferAttribute(grid, 3));
        scene.add(new THREE.LineSegments(gridGeom, keep(new THREE.LineBasicMaterial({ color: palette.grid }))));

        const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number, edgeColor: number, opacity: number) => {
          const g = keep(new THREE.BoxGeometry(Math.max(0.01, x1 - x0), Math.max(0.01, y1 - y0), Math.max(0.01, z1 - z0)));
          const m = new THREE.Mesh(g, keep(new THREE.MeshStandardMaterial({ color, transparent: opacity < 1, opacity, roughness: 0.55, metalness: 0.22, depthWrite: opacity >= 1 })));
          m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
          scene.add(m);
          const e = keep(new THREE.EdgesGeometry(g));
          const edges = new THREE.LineSegments(e, keep(new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: Math.min(1, opacity + 0.45) })));
          edges.position.copy(m.position);
          scene.add(edges);
        };
        if (stock) box(0, 0, -stock.z, stock.x, stock.y, 0, palette.stock, palette.stockEdge, light ? 0.24 : 0.28);
        if (part) box(part.atX, part.atY, plateZ, part.atX + part.x, part.atY + part.y, plateZ + part.z, palette.part, palette.partEdge, light ? 0.14 : 0.12);
        for (const f of fixtures) box(f.x, f.y, plateZ, f.x + f.w, f.y + f.d, f.z, palette.fixture, palette.fixtureEdge, 0.94);
        if (mesh && mesh.length) {
          const g = keep(new THREE.BufferGeometry());
          g.setAttribute("position", new THREE.BufferAttribute(mesh, 3));
          g.computeVertexNormals();
          scene.add(new THREE.Mesh(g, keep(new THREE.MeshStandardMaterial({ color: palette.part, transparent: true, opacity: 0.35, roughness: 0.5 }))));
        }

        // The program: every move ahead (dim), the moves done (bright, by type), the move running (to the tool).
        const moves = timeline?.moves ?? [];
        const all = new Float32Array(moves.length * 6);
        const doneColors = new Float32Array(moves.length * 6);
        const colorOf = (type: string) => new THREE.Color(type === "extrude" ? palette.extrude : type === "laser" ? palette.laser : type === "cut" ? palette.cut : type === "rapid" || type === "travel" || type === "retract" ? palette.rapid : palette.feed);
        moves.forEach((m, i) => {
          all.set([...m.from, ...m.to], i * 6);
          const c = colorOf(m.type);
          doneColors.set([c.r, c.g, c.b, c.r, c.g, c.b], i * 6);
        });
        const isRapid = moves.map((m) => m.type === "rapid" || m.type === "travel" || m.type === "retract");
        const aheadCut = new Float32Array(all.length);
        const aheadRapid = new Float32Array(all.length);
        moves.forEach((_, i) => (isRapid[i] ? aheadRapid : aheadCut).set(all.subarray(i * 6, i * 6 + 6), i * 6));
        const aheadGeom = keep(new THREE.BufferGeometry());
        aheadGeom.setAttribute("position", new THREE.BufferAttribute(aheadCut, 3));
        scene.add(new THREE.LineSegments(aheadGeom, keep(new THREE.LineBasicMaterial({ color: palette.ahead, transparent: true, opacity: light ? 0.72 : 0.8 }))));
        // The OTHER programs of the setup, complete and dim: the material they take is gone by the time this one runs
        // (or has yet to go), and hiding them would show a pocket floating in air.
        for (const other of programs) {
          if (other.id === active?.id) continue;
          let otl: Timeline;
          try {
            otl = programTimeline(other.text);
          } catch {
            continue;
          }
          const pts = new Float32Array(otl.moves.length * 6);
          otl.moves.forEach((m, i) => { if (m.type !== "rapid" && m.type !== "travel") pts.set([...m.from, ...m.to], i * 6); });
          const g = keep(new THREE.BufferGeometry());
          g.setAttribute("position", new THREE.BufferAttribute(pts, 3));
          scene.add(new THREE.LineSegments(g, keep(new THREE.LineBasicMaterial({ color: palette.other, transparent: true, opacity: light ? 0.55 : 0.7 }))));
        }
        const rapidGeom = keep(new THREE.BufferGeometry());
        rapidGeom.setAttribute("position", new THREE.BufferAttribute(aheadRapid, 3));
        const rapidLines = new THREE.LineSegments(rapidGeom, keep(new THREE.LineBasicMaterial({ color: palette.rapid, transparent: true, opacity: light ? 0.7 : 0.6 })));
        rapidLines.visible = showRapids;
        scene.add(rapidLines);
        const doneGeom = keep(new THREE.BufferGeometry());
        doneGeom.setAttribute("position", new THREE.BufferAttribute(all, 3));
        doneGeom.setAttribute("color", new THREE.BufferAttribute(doneColors, 3));
        doneGeom.setDrawRange(0, 0);
        const done = new THREE.LineSegments(doneGeom, keep(new THREE.LineBasicMaterial({ vertexColors: true })));
        scene.add(done);
        const curGeom = keep(new THREE.BufferGeometry());
        const cur = new Float32Array(6);
        curGeom.setAttribute("position", new THREE.BufferAttribute(cur, 3));
        scene.add(new THREE.LineSegments(curGeom, keep(new THREE.LineBasicMaterial({ color: palette.current }))));

        // The tool, its tip at the origin of its group.
        const toolGroup = new THREE.Group();
        const toolMat = keep(new THREE.MeshStandardMaterial({ color: palette.tool, metalness: 0.65, roughness: 0.28 }));
        const bodyMat = keep(new THREE.MeshStandardMaterial({ color: palette.toolBody, metalness: 0.4, roughness: 0.45 }));
        const cyl = (r0: number, r1: number, h: number, z: number, mat: InstanceType<typeof THREE.MeshStandardMaterial>) => {
          const g = keep(new THREE.CylinderGeometry(r1, r0, h, 24));
          const m = new THREE.Mesh(g, mat);
          m.rotation.x = Math.PI / 2;
          m.position.z = z + h / 2;
          toolGroup.add(m);
        };
        const r = Math.max(0.5, (workpiece.toolDiameterMm ?? 6) / 2);
        const scale = Math.max(1, span / 120);
        if (tool === "nozzle") {
          cyl(0.2 * scale, 3 * scale, 6 * scale, 0, toolMat);
          cyl(8 * scale, 8 * scale, 14 * scale, 6 * scale, bodyMat);
        } else if (tool === "beam") {
          cyl(0.3 * scale, 0.3 * scale, 12 * scale, 0, keep(new THREE.MeshStandardMaterial({ color: palette.laser, emissive: palette.laser, emissiveIntensity: 1 })));
          cyl(6 * scale, 6 * scale, 16 * scale, 12 * scale, bodyMat);
        } else {
          cyl(r, r, Math.max(20, 4 * r), 0, toolMat);
          cyl(r * 2.2, r * 2.2, 18 * scale, Math.max(20, 4 * r), bodyMat);
        }
        toolGroup.visible = false;
        scene.add(toolGroup);

        const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2, cz = (min[2] + max[2]) / 2;
        camera.position.set(cx + span * 0.75, cy - span * 1.15, cz + span * 0.85);
        controls.target.set(cx, cy, cz);
        controls.update();

        // The label beside the tool follows it on screen.
        const screen = new THREE.Vector3();
        let toolAt: Vec3 | null = null;
        const placeLabel = () => {
          const el = labelRef.current;
          if (!el) return;
          if (!toolAt) {
            el.style.display = "none";
            return;
          }
          screen.set(toolAt[0], toolAt[1], toolAt[2] + Math.max(20, 4 * r)).project(camera);
          const w = mount.clientWidth, h = mount.clientHeight;
          el.style.display = "block";
          el.style.transform = `translate(${((screen.x + 1) / 2) * w + 14}px, ${((1 - screen.y) / 2) * h - 10}px)`;
        };

        // Moves above the chosen layer are hidden (a layer scrub shows the part up to that layer).
        let layerEnd = moves.length;
        let lastIndex = 0;
        const applyRanges = () => {
          aheadGeom.setDrawRange(0, layerEnd * 2);
          rapidGeom.setDrawRange(0, layerEnd * 2);
          doneGeom.setDrawRange(0, Math.min(lastIndex, layerEnd) * 2);
        };
        apiRef.current = {
          set: (at, index, fraction) => {
            lastIndex = Math.max(0, index);
            applyRanges();
            const m = moves[index];
            if (m && at) {
              cur.set([...m.from, ...at]);
              curGeom.attributes.position!.needsUpdate = true;
            } else {
              cur.fill(0);
              curGeom.attributes.position!.needsUpdate = true;
            }
            void fraction;
            toolAt = at;
            toolGroup.visible = !!at;
            if (at) toolGroup.position.set(at[0], at[1], at[2]);
          },
          setRapids: (on) => {
            rapidLines.visible = on;
          },
          setLayer: (k) => {
            const levels = timeline?.levels ?? [];
            const i = k >= levels.length - 1 ? -1 : moves.findIndex((m) => m.level > k);
            layerEnd = i < 0 ? moves.length : i;
            applyRanges();
          },
        };

        let raf = 0;
        const tick = () => {
          controls.update();
          renderer.render(scene, camera);
          placeLabel();
          raf = requestAnimationFrame(tick);
        };
        tick();
        const onResize = () => {
          const w = Math.max(1, mount.clientWidth), h = Math.max(1, mount.clientHeight);
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
        };
        const ro = new ResizeObserver(onResize);
        ro.observe(mount);
        setReady(true);
        cleanup = () => {
          cancelAnimationFrame(raf);
          ro.disconnect();
          controls.dispose();
          for (const d of disposables) d.dispose();
          renderer.dispose();
          if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
          apiRef.current = null;
        };
      } catch (err) {
        if (!disposed) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      disposed = true;
      cleanup?.();
    };
    // Rapids and the layer are applied through the handle, not by rebuilding the scene; the scene is rebuilt only when
    // what stands on the plate, the theme, or the programs change, not when a document field beside them does (the camera stays).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, workpieceKey, tool, programsKey, light]);

  useEffect(() => {
    if (!ready || !apiRef.current) return;
    if (!shown) {
      apiRef.current.set(null, 0, 0);
      return;
    }
    apiRef.current.set(shown.at, shown.index, shown.state.source === "simulation" ? (shown.state as SimState).fraction : 1);
  }, [ready, shown]);
  useEffect(() => {
    apiRef.current?.setRapids(showRapids);
  }, [showRapids, ready]);
  useEffect(() => {
    apiRef.current?.setLayer(layer);
  }, [layer, ready]);

  // ─── run on the chosen unit ───────────────────────────────────────────────────────────────────────
  // `homedNow`: the press of the offer just homed the unit, so the place the door listed before it is stale.
  const run = useCallback(async (homedNow = false) => {
    if (!twin || !target || !active) return;
    setRunMsg(null);
    setHomeOffer(false);
    // The program cannot be held to the travel before the session's home and read: offer the home, send nothing.
    if (!homedNow && channel?.homed === false) {
      setHomeOffer(true);
      return;
    }
    try {
      const name = `${active.label.replace(/[^\w.-]+/g, "_") || "program"}.gcode`;
      await twin.run({ key: target.unit, channel: target.channel, program: active.text, name });
      setFollow(true);
      setPlaying(false);
      setRunMsg({ text: t("view.running", { name, unit: target.name }), bad: false });
    } catch (err) {
      setRunMsg({ text: t("view.runFailed", { error: err instanceof Error ? err.message : String(err) }), bad: true });
      if ((err as { home?: boolean })?.home) setHomeOffer(true);
    }
  }, [twin, target, active, channel?.homed, t]);

  /** The unit's homing cycle and the read of its work offset; `then` runs the program after it, as the offer says. */
  const home = useCallback(
    async (then?: () => Promise<void>) => {
      if (!twin || !target) return;
      setHomeOffer(false);
      setRunMsg(null);
      setHoming(true);
      try {
        await twin.home(target.unit, target.channel);
        setUnits(twin.units());
        setRunMsg({ text: t("view.homed", { unit: target.name }), bad: false });
      } catch (err) {
        setRunMsg({ text: t("view.homeFailed", { error: err instanceof Error ? err.message : String(err) }), bad: true });
        return;
      } finally {
        setHoming(false);
      }
      await then?.();
    },
    [twin, target, t],
  );

  const stop = useCallback(async () => {
    if (!twin || !target) return;
    try {
      await twin.stop(target.unit, target.channel);
    } catch (err) {
      setRunMsg({ text: err instanceof Error ? err.message : String(err), bad: true });
    }
  }, [twin, target]);

  const options = useMemo(
    () =>
      units.flatMap((u) =>
        u.channels.map((c) => ({
          value: `${u.key}|${c.id}`,
          label: t("view.machineOption", { name: u.name, channel: c.id, world: u.worldName, kind: u.physical ? t("view.physical") : t("view.simulation") }),
          target: { unit: u.key, channel: c.id, name: u.name } as TwinTarget,
        })),
      ),
    [units, t],
  );

  const noteText = (n: Annotation): string => {
    switch (n.kind) {
      case "simulated":
        return t("note.simulated");
      case "line":
        return t("note.line", { line: n.line, of: n.of === null ? "none" : String(n.of), text: n.text ?? "" });
      case "feed":
        return n.commanded ? t("note.feedCommanded", { feed: fmt(n.mmPerMin) }) : t("note.feed", { feed: fmt(n.mmPerMin) });
      case "spindle":
        return t("note.spindle", { rpm: n.rpm === null ? "–" : fmt(n.rpm), target: n.target === null ? "none" : fmt(n.target) });
      case "laser":
        return t("note.laser", { percent: fmt(n.power * 100) });
      case "extruder":
        return t("note.extruder", { nozzle: n.nozzle === null ? "–" : fmt(n.nozzle), target: n.target === null ? "none" : fmt(n.target), bed: n.bed === null ? "–" : fmt(n.bed) });
      case "progress":
        return t("note.progress", { percent: fmt(n.fraction * 100) });
      case "alarm":
        return t("note.alarm", { text: n.text });
      case "deviation":
        return t("note.deviation", { mm: fmt(n.mm, 2), line: n.line });
      case "unknown":
        return t("note.unknown", { since: n.since ?? "none" });
      case "sent":
        return t("note.sent", { text: n.text });
    }
  };
  const status = liveOn && live ? t("note.live", { status: live.status }) : null;
  const lineNote = notes.find((n) => n.kind === "line");
  const levelCount = timeline?.levels.length ?? 0;

  return (
    <div className="bg-bg relative flex h-full w-full min-w-0 flex-col overflow-hidden" data-twin={liveOn ? "live" : !timeline ? "empty" : "simulation"}>
      <div className="relative min-h-0 flex-1" role="img" aria-label={t("view.label")}>
        <div ref={mountRef} className="h-full w-full" />
        {!ready && !error && (
          <div className="text-muted pointer-events-none absolute inset-0 grid place-items-center text-[13px]">{t("view.loading")}</div>
        )}
        {error && (
          <div className="absolute inset-0 grid place-items-center px-6 text-center">
            <p className="text-bad max-w-[42ch] text-[13px] leading-5">{t("view.failed", { error })}</p>
          </div>
        )}
        {/* The annotations, beside the machine. */}
        <div className="pointer-events-none absolute left-2 top-2 flex max-w-[46ch] flex-col gap-1" data-twin-notes>
          {status && (
            <div className={`rounded-md px-2 py-1 text-[11.5px] font-medium backdrop-blur ${light ? "border border-neutral-900/12 bg-white/90 text-neutral-900 shadow-xs" : "bg-black/60 text-white"}`}>{status}</div>
          )}
          {notes.map((n, i) => (
            <div
              key={`${n.kind}-${i}`}
              data-note={n.kind}
              className={`rounded-md px-2 py-1 text-[11.5px] leading-4 backdrop-blur ${
                n.level === "error"
                  ? light ? "border border-red-700/25 bg-red-50/95 text-red-950 shadow-xs" : "bg-red-900/80 text-white"
                  : n.level === "warn"
                    ? light ? "border border-amber-700/25 bg-amber-50/95 text-amber-950 shadow-xs" : "bg-amber-800/80 text-white"
                    : light ? "border border-neutral-900/10 bg-white/88 text-neutral-800 shadow-xs" : "bg-black/55 text-white/90"
              }`}
            >
              {noteText(n)}
            </div>
          ))}
          {liveOn && live && live.frame === "machine" && !live.workAt && (
            <div className={`rounded-md px-2 py-1 text-[11.5px] backdrop-blur ${light ? "border border-neutral-900/10 bg-white/88 text-neutral-700 shadow-xs" : "bg-black/55 text-white/80"}`}>{t("note.machineFrame")}</div>
          )}
          {!timeline && !liveOn && (
            <div className={`rounded-md px-2 py-1 text-[12px] backdrop-blur ${light ? "border border-neutral-900/10 bg-white/88 text-neutral-800 shadow-xs" : "bg-black/55 text-white/85"}`} data-twin-empty>
              {t("view.noProgram")}
            </div>
          )}
          {timeline && timeline.untimed > 0 && (
            <div className={`rounded-md px-2 py-1 text-[11px] backdrop-blur ${light ? "border border-neutral-900/10 bg-white/85 text-neutral-600 shadow-xs" : "bg-black/55 text-white/70"}`}>
              {t("view.assumedRapid", { rate: timeline.rapidMmPerMin, count: timeline.untimed })}
            </div>
          )}
        </div>
        <div
          ref={labelRef}
          className={`pointer-events-none absolute left-0 top-0 hidden rounded px-1.5 py-0.5 font-mono text-[11px] ${light ? "border border-neutral-900/15 bg-white/94 text-neutral-900 shadow-sm" : "bg-black/70 text-white"}`}
          data-twin-label
        >
          {lineNote && lineNote.kind === "line" ? lineNote.text : ""}
        </div>
      </div>

      {/* The controls: the simulation, the layers, the machine. */}
      <div className="border-line bg-panel-2 flex shrink-0 flex-wrap items-center gap-2 border-t px-2 py-1.5 text-[12px]">
        {timeline && (
        <>
        <button
          type="button"
          className="bg-accent rounded px-2.5 py-1 font-medium text-white disabled:opacity-40"
          onClick={() => {
            setFollow(false);
            if (sim?.done) setSeconds(0);
            setPlaying((p) => !p);
          }}
          title={t("view.simulateHint")}
          data-twin-action="simulate"
        >
          {playing ? t("view.pause") : t("view.simulate")}
        </button>
        <label className="text-muted flex items-center gap-1">
          {t("view.speed")}
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="bg-panel rounded border px-1 py-0.5">
            {SPEEDS.map((s) => (
              <option key={s} value={s}>
                ×{s}
              </option>
            ))}
          </select>
        </label>
        <input
          type="range"
          min={0}
          max={timeline.seconds || 1}
          step={Math.max(0.01, timeline.seconds / 1000)}
          value={Math.min(seconds, timeline.seconds)}
          onChange={(e) => {
            setFollow(false);
            setSeconds(Number(e.target.value));
          }}
          aria-label={t("view.scrub")}
          className="min-w-[80px] flex-1"
        />
        <span className="text-muted tabular-nums">{t("view.time", { now: clock(sim?.seconds ?? 0), total: clock(timeline.seconds) })}</span>
        {layers && levelCount > 1 && (
          <label className="text-muted flex items-center gap-1">
            {t("view.layer")}
            <input type="range" min={0} max={levelCount - 1} value={layer} onChange={(e) => setLayer(Number(e.target.value))} aria-label={t("view.layer")} />
            <span className="tabular-nums">{t("view.layerCounter", { current: layer + 1, total: levelCount })}</span>
          </label>
        )}
        <button type="button" aria-pressed={showRapids} title={t("view.rapidsHint")} onClick={() => setShowRapids((s) => !s)} className={`rounded border px-2 py-0.5 ${showRapids ? "bg-panel" : "opacity-70"}`}>
          {t("view.rapids")}
        </button>
        <span className="bg-line mx-1 h-5 w-px" />
        </>
        )}
        {twin ? (
          <>
            <label className="text-muted flex items-center gap-1">
              {t("view.machine")}
              <select
                value={target ? `${target.unit}|${target.channel}` : ""}
                onChange={(e) => onTarget?.(options.find((o) => o.value === e.target.value)?.target ?? null)}
                className="bg-panel max-w-[26ch] rounded border px-1 py-0.5"
                data-twin-machine
              >
                <option value="">{options.length ? t("view.noMachine") : t("view.noMachines")}</option>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            {typeof channel?.homed === "boolean" && (
              <button type="button" disabled={!target || !!channel?.busy || homing} onClick={() => void home()} title={t("view.homeHint")} aria-label={t("view.home")} className="rounded border p-1 disabled:opacity-40" data-twin-action="home" data-homed={channel?.homed ? "yes" : "no"}>
                <House size={14} aria-hidden />
              </button>
            )}
            <button type="button" disabled={!target || !active || !!channel?.busy || homing} onClick={() => void run()} title={t("view.runHint")} aria-label={t("view.run")} className="rounded border p-1 disabled:opacity-40" data-twin-action="run">
              <Play size={14} aria-hidden />
            </button>
            <button type="button" disabled={!target || !channel?.busy} onClick={() => void stop()} title={t("view.stopHint")} aria-label={t("view.stop")} className="rounded border p-1 disabled:opacity-40" data-twin-action="stop">
              <Square size={14} aria-hidden />
            </button>
            <button type="button" aria-pressed={liveOn} disabled={!live} onClick={() => setFollow((f) => !f)} title={t("view.followHint")} className={`rounded border px-2 py-0.5 disabled:opacity-40 ${liveOn ? "bg-accent text-white" : ""}`} data-twin-action="follow">
              {t("view.follow")}
            </button>
          </>
        ) : (
          <span className="text-muted">{t("view.noDoor")}</span>
        )}
      </div>
      {homeOffer && target && (
        <div className="border-line text-muted flex shrink-0 items-center gap-2 border-t px-3 py-1 text-[12px]" role="status" data-twin-home-offer>
          <span className="flex-1">{t("view.homeOffer", { unit: target.name })}</span>
          <button type="button" disabled={homing} onClick={() => void home(() => run(true))} title={t("view.homeRunHint", { unit: target.name })} aria-label={t("view.homeRun")} className="rounded border p-1 disabled:opacity-40" data-twin-action="home-run">
            <House size={14} aria-hidden />
          </button>
          <button type="button" onClick={() => setHomeOffer(false)} title={t("view.dismiss")} aria-label={t("view.dismiss")} className="rounded border p-1" data-twin-action="dismiss">
            <X size={14} aria-hidden />
          </button>
        </div>
      )}
      {(runMsg || (target && unit && !connected && twin && unit.physical)) && (
        <div className={`border-line shrink-0 border-t px-3 py-1 text-[12px] ${runMsg?.bad ? "text-bad" : "text-muted"}`} role="status">
          {runMsg ? runMsg.text : t("view.notConnected", { unit: target?.name ?? "" })}
        </div>
      )}
    </div>
  );
}
