/**
 * WHAT A HAND ASKS OF THE WALKER (docs/fpv-walker.md § the `steer` goal, § what a person does): the keys, the thumbpad and
 * a gamepad as one set of hands, turned into the one `goal { do: "steer" }` a session takes. Pure: no DOM, no engine.
 *
 * The page sends a steer 10 times a second while a hand is on the walker (a key held, the thumbpad pushed, the look
 * moving) and one with no speed when every hand lets go: a held command never outlives the hand (the goal lapses after
 * `seconds`). Nothing else moves the walker.
 */
import { STEER } from "@commandagi/world/sim-humanoid.js";

/** The hands now: `forward` and `side` from -1 to 1 (side to the left), `run` pushed to the edge or Shift, `crouch`. */
export interface WalkHands {
  forward: number;
  side: number;
  run: boolean;
  crouch: boolean;
}

/** Where the walker looks: `heading` (rad about z, from +x) and `pitch` (rad, positive down). */
export interface WalkLook {
  heading: number;
  pitch: number;
}

/** A person's walking pace (m/s): docs/fpv-walker.md § the `steer` goal. */
export const WALK_SPEED = 0.7;
/** How often the page steers while a hand is on the walker (ms). */
export const STEER_EVERY_MS = 100;
/**
 * How long one steer holds (s): the most a steer may (`STEER.seconds`), so a page that stalls (Factory C's, recording
 * its run, answers nothing for 2 to 6 s at a time) stops the walk as little as it can; letting go still sends a steer
 * with no speed at once.
 */
export const STEER_HOLDS_S = STEER.seconds;
/** The camera's own pitch range (rad, positive down): beyond the neck's range the camera alone turns, to look at the feet. */
export const LOOK_PITCH: readonly [number, number] = [-1.35, 1.45];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** No hand on the walker. */
export const NO_HANDS: WalkHands = Object.freeze({ forward: 0, side: 0, run: false, crouch: false });

/** Whether a hand moves the walker (a speed asked for). */
export const moving = (h: WalkHands): boolean => h.forward !== 0 || h.side !== 0;

/**
 * The steer goal for hands and a look (the body of a session's `goal` command, without its `unit`). Forward: 0.7 m/s at
 * full push, 1.6 m/s running; back at most 0.5 m/s; to the side at most 0.3 m/s. A diagonal keeps each axis's own share.
 * `pitch` is the look's, held to the neck's range (`neck`, rad: the definition's `neck_nod`): the camera looks further
 * by itself (decisions 7).
 */
export function steerOf(h: WalkHands, look: WalkLook, neck: readonly [number, number]): Record<string, unknown> {
  const f = clamp(h.forward, -1, 1), s = clamp(h.side, -1, 1);
  const top = h.run && f > 0 ? STEER.forward[1] : WALK_SPEED;
  const forward = f >= 0 ? f * top : -f * STEER.forward[0];
  const side = s * STEER.side[1];
  return {
    do: "steer",
    forward: round(clamp(forward, STEER.forward[0], STEER.forward[1])),
    side: round(clamp(side, STEER.side[0], STEER.side[1])),
    heading: round(wrap(look.heading)),
    pitch: round(clamp(look.pitch, neck[0], neck[1])),
    crouch: h.crouch,
    seconds: STEER_HOLDS_S,
  };
}

/** An angle in (-π, π]. */
export function wrap(a: number): number {
  const t = 2 * Math.PI;
  const x = ((a % t) + t) % t;
  return x > Math.PI ? x - t : x;
}

/** The neck's nod range of a person's definition (its joints channel's `neck_nod`), rad, positive down. */
export function neckRange(definition: unknown): readonly [number, number] {
  const channels = (definition as { channels?: { joints?: { name?: string; min?: number; max?: number }[] }[] } | null)?.channels ?? [];
  for (const c of channels) for (const j of c.joints ?? []) if (j.name === "neck_nod" && Number.isFinite(j.min) && Number.isFinite(j.max)) return [j.min!, j.max!];
  return [0, 0];
}

/**
 * The thumbpad's hands from where the finger is on it (`x`, `y` from -1 to 1, y up): eight ways as Minecraft's pad
 * has them (forward, back, to each side, and the four diagonals), each axis on or off past a dead centre; pushed to the
 * edge forward, it runs.
 */
export function padHands(x: number, y: number, crouch: boolean): WalkHands {
  const r = Math.hypot(x, y);
  if (r < 0.25) return { ...NO_HANDS, crouch };
  const a = Math.atan2(y, x), sector = Math.round(a / (Math.PI / 4));
  // Sector 0 is to the right; 2 forward; ±4 to the left; -2 back.
  const way: Record<number, [number, number]> = { 0: [0, -1], 1: [1, -1], 2: [1, 0], 3: [1, 1], 4: [0, 1], [-4]: [0, 1], [-3]: [-1, 1], [-2]: [-1, 0], [-1]: [-1, -1] };
  const [forward, side] = way[sector] ?? [0, 0];
  return { forward, side, run: forward > 0 && r > 0.92, crouch };
}

/** The keys' hands: W A S D and the arrows, Shift runs, `crouch` as the C key left it. */
export function keyHands(held: ReadonlySet<string>, crouch: boolean): WalkHands {
  const has = (...k: string[]) => k.some((x) => held.has(x));
  const forward = (has("w", "arrowup") ? 1 : 0) - (has("s", "arrowdown") ? 1 : 0);
  const side = (has("a", "arrowleft") ? 1 : 0) - (has("d", "arrowright") ? 1 : 0);
  return { forward, side, run: has("shift"), crouch };
}

/** Two sets of hands as one (keys and a pad at once): each axis summed and held to -1…1. */
export function addHands(a: WalkHands, b: WalkHands): WalkHands {
  return { forward: clamp(a.forward + b.forward, -1, 1), side: clamp(a.side + b.side, -1, 1), run: a.run || b.run, crouch: a.crouch || b.crouch };
}

/**
 * When to send a steer (`now` ms): every STEER_EVERY_MS while a hand is on the walker (moving, or the look changed
 * since the last send), and once with no speed when the hands let go. → the goal to send, or null.
 */
export class SteerClock {
  private lastAt = -Infinity;
  private lastSent: string | null = null;
  private wasMoving = false;

  tick(now: number, hands: WalkHands, look: WalkLook, neck: readonly [number, number]): Record<string, unknown> | null {
    const goal = steerOf(hands, look, neck), key = JSON.stringify(goal), on = moving(hands);
    const released = this.wasMoving && !on;
    const changed = key !== this.lastSent;
    if (!released && !on && !changed) return null;
    if (!released && now - this.lastAt < STEER_EVERY_MS) return null;
    // On the beat while it keeps up (frames of 16 ms would make it 9 a second), anew after a pause.
    this.lastAt = now - this.lastAt < 2 * STEER_EVERY_MS ? this.lastAt + STEER_EVERY_MS : now;
    this.lastSent = key;
    this.wasMoving = on;
    return goal;
  }

  /** Forget what was sent (a new walk). */
  reset(): void {
    this.lastAt = -Infinity;
    this.lastSent = null;
    this.wasMoving = false;
  }
}
