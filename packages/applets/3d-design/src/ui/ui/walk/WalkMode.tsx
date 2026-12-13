/**
 * WALK MODE, as a person meets it (docs/fpv-walker.md § what a person does): the Walk icon of the mode bar, the spawn
 * click, the walk file opened in place, and the controls over the picture (the thumbpad, the crouch button, ✕, the eye
 * button on the Matrix, the pause card, Stand up). The viewport's side is ./walkController.
 *
 * Which person the Walk icon steers: the selected person; else the one person of the file whose humanoid policy has
 * no routine (world/walk-file.js `walkedPerson`: the walker of a walk file); else it asks where to stand, writes the
 * walk file (`walks/<name>.3d.tsx` beside the walked file, else in the person's home) and opens it in this pane in
 * place, which walks its walker at once. Leaving opens the walked file in this pane again, its camera as it was (the
 * pane's own navigation: `openHere` with the camera as its first view). A walk file opened from the files walks with no
 * click, and leaving it stays in it.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronsDown, Eye, EyeOff, Footprints, X } from "lucide-react";
import { toastError } from "@commandagi/appkit-ui";
import { walkFileAt, walkMoved, WALKER } from "@commandagi/world/walk-file.js";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { useDocumentStore } from "../../store/context";
import type { WalkState } from "../../store/document";
import { useThreeDHostIfAny, type WalkDoors } from "../host";
import type { ThreeDCameraState, ThreeDViewportApi } from "../viewportApi";
import { useTranslations } from "../../../messages";
import { walkFileCode } from "../../model/walk-file";
import { walkEnded } from "../../model/walk-build";
import { measured, now } from "../../model/timing";
import { WALK_EVENT } from "./walkController";
import { WalkTogether } from "./WalkTogether";

type Store = ReturnType<typeof useDocumentStore>;
type Back = WalkState["back"];
/** What a pane opens a walk file with (its first view): where the walker stands, and the file to go back to. */
interface WalkView {
  at?: [number, number, number];
  yaw?: number;
  back?: Back;
}

const near = (a: readonly number[], b: readonly number[], tol: number) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) <= tol);

/**
 * The live world, played: a walker walks only in a world that steps (Factory C's people stand still until Play). → the
 * world's people, once it has compiled, or null after `ms`.
 */
async function playing(useStore: Store, ms: number, hold?: () => void) {
  // The world is built once what it stands on is: a walk file's placed factory comes from the 3D service after the
  // file opens, and a world built before it had no floor (the walker fell through it).
  const built = await waitFor(() => {
    const s = useStore.getState(), r = s.rebuildResult as { pending?: unknown[] } | null;
    return !!r && !s.rebuilding && !s.partProgress && !(r.pending?.length ?? 0);
  }, ms);
  if (!built) return null;
  // On the Matrix the world is held before it first steps: nothing is under the walker until its ground comes.
  hold?.();
  const st = useStore.getState(), vp = useStore.viewport.get();
  if (st.simState !== "running") st.simPlay();
  return waitFor(() => vp?.walkPeople?.(), ms);
}

/** Wait (a frame at a time, at most `ms`) for `get` to give something. */
function waitFor<T>(get: () => T | null | undefined, ms: number): Promise<T | null> {
  const until = performance.now() + ms;
  return new Promise((resolve) => {
    const tick = () => {
      const v = get();
      if (v) return resolve(v);
      if (performance.now() > until) return resolve(null);
      setTimeout(tick, 100);
    };
    tick();
  });
}

/** The walk's acts, for the mode bar's icon and the controls. */
export function useWalk() {
  const useStore = useDocumentStore();
  const host = useThreeDHostIfAny();
  const t = useTranslations("editors.3d-design.walk");
  const doors = host?.walkDoors ?? null;
  const view = (): ThreeDViewportApi | null => useStore.viewport.get();

  /** Walk `unit` of the live world now (the world has compiled). */
  const begin = useCallback(
    (unit: string, back: Back) => {
      const vp = view(), people = vp?.walkPeople?.();
      if (!vp || !people?.people.includes(unit)) return false;
      const st = useStore.getState();
      st.setWalk({ phase: "starting", unit, harness: people.harness(unit), paused: false, fallen: false, ghost: people.matrix ? true : null, ground: people.matrix ? "loading" : null, back, camera: vp.getCameraState() });
      let started: boolean;
      try {
        // A walk file is named "Walk in …" already; a person of another file walks in a run named for that file.
        const name = st.doc.name || host?.fileName || "";
        started = !!vp.walkStart?.(unit, unit === WALKER ? name : t("runTitle", { name }));
      } catch (e) {
        st.setWalk(null);
        toastError(t("notStarted", { reason: (e as Error)?.message ?? String(e) }));
        return false;
      }
      if (!started) {
        st.setWalk(null);
        toastError(t("notAPerson", { unit }));
        return false;
      }
      return true;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [useStore, host, t],
  );

  /** Stand a walker at `atMm` (the model's frame, mm) facing the way the camera looks: the walk file, opened here. */
  const spawnAt = useCallback(
    async (atMm: readonly number[], yaw: number) => {
      const self = doors?.self();
      if (!doors || !self) return toastError(t("saveFirst"));
      if (!doors.write || !doors.openHere) return toastError(t("noPane"));
      const spawning = now();
      let place: { address: string; walked: string; name: string };
      try {
        place = walkFileAt({ walked: self, writable: doors.writable, home: doors.home() ?? undefined });
      } catch (e) {
        return toastError(t("notWritten", { reason: (e as Error).message }));
      }
      // The ground under the click and the walk file there, read together.
      const there = doors.read(place.address).catch(() => null);
      const stand = (await view()?.walkStandAt?.(atMm)) ?? atMm;
      const at = [stand[0]!, stand[1]!, stand[2]!].map((v) => Math.round(v) / 1000) as [number, number, number];
      const vp = view(), back: Back = vp ? { address: self, camera: vp.getCameraState() } : null;
      try {
        // A walk file there already keeps whatever was added to it: the walker is moved when it opens (`at`, `yaw`).
        if (!(await there)) await doors.write(place.address, walkFileCode({ walked: place.walked, name: useStore.getState().doc.name || undefined, at, yaw }));
      } catch (e) {
        return toastError(t("notWritten", { reason: (e as Error).message }));
      }
      // The page's build of this file goes with the walk: the walk file draws and simulates it without building it
      // again (../../model/walk-build.ts; Factory C's 8,512 bodies took 137 s to enter otherwise).
      useStore.getState().handOverBuild(place.walked);
      measured("walk-spawn", spawning);
      doors.openHere(place.address, { walk: { at, yaw, back } satisfies WalkView });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doors, useStore, t],
  );

  /** The Walk icon: the selected person, else the free one, else a click on where to stand. */
  const enter = useCallback(async () => {
    const st = useStore.getState();
    if (st.walk) return;
    const vp = view();
    if (!vp) return;
    // The world starts now (a walker walks only in a world that steps); who walks is read from the document meanwhile.
    const world = playing(useStore, 600_000);
    const known = vp.walkCandidates?.() ?? { people: [], free: null };
    const selected = st.selectedArmature && known.people.includes(st.selectedArmature) ? st.selectedArmature : null;
    const unit = selected ?? known.free;
    if (unit) {
      st.setWalk({ phase: "starting", unit, harness: null, paused: false, fallen: false, ghost: null, ground: null, back: null, camera: vp.getCameraState() });
      const people = await world;
      useStore.getState().setWalk(null);
      if (!people) return toastError(t("noWorld"));
      return void begin(unit, null);
    }
    st.armPick({
      kind: "point",
      prompt: t("spawn"),
      take: (hit) => {
        if (!("stand" in hit)) return false;
        const look = vp.getViewVectors().toViewer;
        void spawnAt(hit.stand, Math.atan2(-look[1], -look[0]));
        return true;
      },
      end: () => {},
    });
  }, [useStore, begin, spawnAt, t]);

  /** Leave: the walker stands, the camera is the editor's again; a walk entered from a file goes back to it. */
  const leave = useCallback(async () => {
    const st = useStore.getState(), w = st.walk;
    if (!w) return;
    view()?.walkStop?.();
    st.setWalk(null);
    // Shown or hidden is the walk file's `ghost`, written as the walk ends: a file written while it walks would build
    // its world again under the walker. Written before the pane leaves the file.
    const robot = ((st.doc as { scene?: { robots?: { id?: string; at?: number[]; yaw?: number; ghost?: boolean }[] } }).scene?.robots ?? []).find((r) => r.id === w.unit);
    if (w.ghost !== null && robot?.at && robot.yaw !== undefined && !!robot.ghost !== w.ghost && w.unit === WALKER) {
      st.commitDoc(walkMoved(st.doc, { at: robot.at, yaw: robot.yaw, ghost: w.ghost }) as ThreeDDocument);
      await host?.onSave().catch((e: Error) => toastError(t("notWritten", { reason: e.message })));
    }
    // The walked file opened again is drawn from the build that was handed to the walk, when its text is unchanged.
    walkEnded();
    if (w.back && doors?.openHere) doors.openHere(w.back.address, { camera: w.back.camera });
    else if (w.camera) view()?.applyCameraState(w.camera);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useStore, doors, host, t]);

  /** The walker fell: it is stood again where it lies (the walk file's walker moved there; elsewhere a walk file there). */
  const standUp = useCallback(() => {
    const st = useStore.getState(), w = st.walk, vp = view(), r = vp?.walkReading?.();
    if (!w || !vp || !r?.pelvis) return;
    const at: [number, number, number] = [r.pelvis[0]!, r.pelvis[1]!, Math.max(0, r.pelvis[2]! - 0.12)];
    const mine = ((st.doc as { scene?: { robots?: { id?: string }[] } }).scene?.robots ?? []).some((x) => x.id === w.unit);
    vp.walkStop?.();
    st.setWalk(null);
    if (mine && w.unit === WALKER) {
      st.commitDoc(walkMoved(st.doc, { at, yaw: r.heading }) as ThreeDDocument);
      void restart(useStore, begin, at, w.back);
    } else void spawnAt(at.map((v) => v * 1000), r.heading);
  }, [useStore, begin, spawnAt]);

  return { enter, leave, standUp, begin, spawnAt, doors };
}

/** After the walker was moved in the file: walk it once the world is built again with it there. */
async function restart(useStore: Store, begin: (unit: string, back: Back) => boolean, at: readonly number[], back: Back): Promise<void> {
  const vp = useStore.viewport.get();
  const ok = await waitFor(() => {
    const p = vp?.walkPeople?.()?.placed(WALKER);
    return p && near(p.at, at, 0.01) ? p : null;
  }, 60_000);
  if (ok) begin(WALKER, back);
}

/** The Walk icon of the mode bar (an icon button with its tooltip). */
export function WalkButton() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.walk");
  const walking = useStore((s) => !!s.walk);
  const { enter, leave } = useWalk();
  return (
    <button
      type="button"
      data-testid="walk-button"
      className={walking ? "active" : undefined}
      aria-pressed={walking}
      title={t("hint")}
      aria-label={t("label")}
      onClick={() => void (walking ? leave() : enter())}
    >
      <Footprints size={14} /> {t("label")}
    </button>
  );
}

/**
 * The walk's controls over the view, and what a pane's first view asks: `{ walk }` (a walk file opened from a spawn)
 * walks its walker where the spawn put it; `{ camera }` (back from a walk) puts the camera where it was.
 */
export function WalkOverlay() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.walk");
  const walk = useStore((s) => s.walk);
  const { leave, standUp, begin, doors } = useWalk();
  const touch = useTouch();

  // The pane's first view, read once.
  useEffect(() => {
    const first = doors?.firstView();
    if (!doors || !first) return;
    doors.forgetView();
    let gone = false;
    if (first.camera) {
      // Once the file is drawn whole: the view frames a build as it lands, and a camera put before that is framed away
      // (the walked file, handed back from the walk, is drawn at once: ../../model/walk-build.ts).
      const whole = () => {
        const s = useStore.getState(), r = s.rebuildResult as { pending?: unknown[] } | null;
        return !!r && !s.rebuilding && !s.partProgress && !(r.pending?.length ?? 0);
      };
      void waitFor(() => (whole() ? useStore.viewport.get() : null), 600_000).then((vp) => {
        if (!gone) requestAnimationFrame(() => vp?.applyCameraState(first.camera as ThreeDCameraState));
      });
    }
    const w = first.walk as WalkView | undefined;
    if (w) void walkOnOpen(useStore, begin, w, () => gone).catch((e: Error) => toastError(t("notStarted", { reason: e?.message ?? String(e) })));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doors]);

  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent).detail?.do === "leave") void leave();
    };
    addEventListener(WALK_EVENT, on);
    return () => removeEventListener(WALK_EVENT, on);
  }, [leave]);

  // Escape cancels the spawn click (the walk's own Esc is the controller's).
  const spawning = useStore((s) => s.armedPick?.kind === "point");
  useEffect(() => {
    if (!spawning) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape") useStore.getState().cancelArmedPick();
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [spawning, useStore]);

  if (!walk) return null;
  const hands = () => useStore.viewport.get()?.walkHands?.() ?? null;
  return (
    <div className="threed-walk" data-testid="walk-overlay" data-walk-phase={walk.phase} data-walk-paused={walk.paused ? "true" : "false"}>
      <div className="threed-walk-top">
        {walk.ghost !== null && (
          <button
            type="button"
            className="threed-walk-icon"
            data-testid="walk-ghost"
            aria-pressed={!walk.ghost}
            title={walk.ghost ? t("show") : t("hide")}
            aria-label={walk.ghost ? t("show") : t("hide")}
            onClick={() => hands()?.toggleShown()}
          >
            {walk.ghost ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        )}
        <WalkTogether />
        <button type="button" className="threed-walk-icon" data-testid="walk-leave" title={t("leave")} aria-label={t("leave")} onClick={() => void leave()}>
          <X size={18} />
        </button>
      </div>
      {walk.ground === "loading" && (
        <div className="threed-walk-card" data-testid="walk-loading-ground" role="status">
          {t("loadingGround")}
        </div>
      )}
      {walk.ground !== "loading" && walk.phase === "starting" && (
        <div className="threed-walk-card" role="status">
          {t("starting")}
        </div>
      )}
      {walk.paused && !walk.fallen && walk.phase === "walking" && (
        <div className="threed-walk-card" data-testid="walk-pause-card" role="status">
          {touch ? t("pausedTouch") : t("paused")}
        </div>
      )}
      {walk.fallen && (
        <div className="threed-walk-card threed-walk-fallen" role="alert">
          <span>{t("fallen")}</span>
          <button type="button" data-testid="walk-standup" onClick={standUp}>
            {t("standUp")}
          </button>
        </div>
      )}
      {!touch && walk.phase === "walking" && !walk.paused && (
        <div className="threed-walk-hint" data-testid="walk-hint">
          {walk.ghost !== null ? t("keysMatrix") : t("keys")}
        </div>
      )}
      {touch && walk.phase === "walking" && <Thumbpad hands={hands} />}
    </div>
  );
}

/** A walk file opened from a spawn: its walker moved where the spawn asked (the file's own writer), then walked. */
async function walkOnOpen(useStore: Store, begin: (unit: string, back: Back) => boolean, w: WalkView, gone: () => boolean): Promise<void> {
  const vp = await waitFor(() => (useStore.getState().rebuildResult ? useStore.viewport.get() : null), 600_000);
  const hold = () => {
    if (vp?.walkMatrix?.()) useStore.getState().setWalk({ phase: "starting", unit: WALKER, harness: null, paused: false, fallen: false, ghost: true, ground: "loading", back: w.back ?? null, camera: null });
  };
  const placed = vp && (await playing(useStore, 600_000, hold)) && (await waitFor(() => vp.walkPeople?.()?.placed(WALKER), 120_000));
  if (!vp || !placed || gone()) {
    if (!gone()) throw Error(vp ? "the walk file's world did not start" : "the walk file did not open");
    return;
  }
  if (w.at && w.yaw !== undefined && !(near(placed.at, w.at, 0.01) && Math.abs(placed.yaw - w.yaw) < 1e-3)) {
    const st = useStore.getState();
    st.commitDoc(walkMoved(st.doc, { at: w.at, yaw: w.yaw }) as ThreeDDocument);
    const there = await waitFor(() => {
      const p = vp.walkPeople?.()?.placed(WALKER);
      return p && near(p.at, w.at!, 0.01) ? p : null;
    }, 120_000);
    if (!there || gone()) return;
  }
  begin(WALKER, w.back ?? null);
}

/** Whether this screen is touched (a phone, a tablet, the browser's touch emulation). */
function useTouch(): boolean {
  const [touch, setTouch] = useState(() => typeof matchMedia === "function" && (matchMedia("(pointer: coarse)").matches || (navigator.maxTouchPoints ?? 0) > 0));
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const q = matchMedia("(pointer: coarse)");
    const on = () => setTouch(q.matches || (navigator.maxTouchPoints ?? 0) > 0);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return touch;
}

/**
 * The Minecraft-style thumbpad at the bottom right: a finger on it walks (forward, back, to each side and the
 * diagonals; to its edge forward runs); the crouch button over it. The pad itself never moves: the way it walks is lit.
 */
function Thumbpad({ hands }: { hands: () => ReturnType<NonNullable<ThreeDViewportApi["walkHands"]>> | null }) {
  const t = useTranslations("editors.3d-design.walk");
  const [way, setWay] = useState<{ x: number; y: number } | null>(null);
  const [crouch, setCrouch] = useState(() => hands()?.crouching ?? false);
  const finger = useRef<number | null>(null);
  const at = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), half = r.width / 2;
    let x = (e.clientX - r.left - half) / half, y = -(e.clientY - r.top - half) / half;
    const m = Math.hypot(x, y);
    if (m > 1) [x, y] = [x / m, y / m];
    return { x, y };
  };
  const press = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    finger.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = at(e);
    setWay(p);
    hands()?.setPad(p);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (finger.current !== e.pointerId) return;
    e.stopPropagation();
    const p = at(e);
    setWay(p);
    hands()?.setPad(p);
  };
  const lift = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (finger.current !== e.pointerId) return;
    finger.current = null;
    setWay(null);
    hands()?.setPad(null);
  };
  // A way is lit while the finger's direction is within 67.5° of it: a diagonal lights both of its ways.
  const lit = (dx: number, dy: number) => {
    if (!way || Math.hypot(way.x, way.y) <= 0.25) return false;
    const d = Math.atan2(way.y, way.x) - Math.atan2(dy, dx);
    return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) < (3 * Math.PI) / 8;
  };
  return (
    <div className="threed-walk-pad-dock">
      <button
        type="button"
        className="threed-walk-icon threed-walk-crouch"
        data-testid="walk-crouch"
        aria-pressed={crouch}
        title={t("crouch")}
        aria-label={t("crouch")}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => {
          hands()?.toggleCrouch();
          setCrouch(hands()?.crouching ?? false);
        }}
      >
        <ChevronsDown size={20} />
      </button>
      <div
        className="threed-walk-pad"
        data-testid="walk-thumbpad"
        role="application"
        aria-label={t("thumbpad")}
        title={t("thumbpad")}
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={lift}
        onPointerCancel={lift}
      >
        <ArrowUp className={lit(0, 1) ? "lit" : undefined} data-way="forward" />
        <ArrowLeft className={lit(-1, 0) ? "lit" : undefined} data-way="left" />
        <ArrowRight className={lit(1, 0) ? "lit" : undefined} data-way="right" />
        <ArrowDown className={lit(0, -1) ? "lit" : undefined} data-way="back" />
      </div>
    </div>
  );
}

export type { WalkDoors };
