/**
 * `useStandbyHost` — the React face of {@link RentalStandbyController}: "rent this phone out".
 *
 * The other availability modes (`useRobotHost`) connect this phone to the OWNER'S OWN agent. This one
 * puts it on the marketplace, where a paying STRANGER's agent drives it. Same wire protocol, same
 * `@commandagi/host-core` runtime as the desktop daemon's rental standby — and, like the daemon, a
 * deliberately smaller adapter set than the owner's own client gets.
 *
 * ─── WHAT A RENTER GETS ────────────────────────────────────────────────────────────────────────
 *   • `capture`   — the phone's screen, and only while the owner's foreground-granted screen-capture
 *                   session is live (MediaProjection / ReplayKit). No grant ⇒ no pixels.
 *   • `input`     — taps/swipes/typing, through whichever control path the owner already enabled: the
 *                   Android AccessibilityService session, or a paired BLE control relay.
 *   • `structure` — the a11y/UI tree of the SAME screen the renter is already looking at, when the
 *                   a11y session is what backs `input`. It adds no new exposure and is what makes the
 *                   control loop usable.
 *
 * ─── WHAT IS WITHHELD FROM A RENTER (the safety boundary) ──────────────────────────────────────
 * `deployments/clients/computer-host-daemon/src/host.ts` draws this line with `buildAdapters(true)` for the owner's own
 * client vs `buildAdapters()` for standby. Mobile draws the same line, by construction: the object
 * `makeAdapters` returns below simply never contains any of these.
 *
 *   • FILES        — no `files` FileProvider, no file/photo/document broker. A renter cannot read,
 *                    write or list anything on this phone's storage.
 *   • SHELL/PROC   — no `shell`, no `processes`, no `terminals`. There is no execution surface.
 *   • MICROPHONE   — no `audio` source. Renting a screen must never open a live mic in someone's
 *                    pocket, and the owner's own mic toggle lives on a different screen for a reason.
 *   • CAMERA       — no camera frames are pushed to a rental thread. A renter gets the screen, not
 *                    the room the phone is sitting in.
 *   • DEPTH/FORCE  — no `lidar`, no force/sensor sources.
 *   • INTEGRATIONS — no edge integrations at all: Health, contacts, messages, share/photo handoffs,
 *                    realtime voice, the accessibility edge shim. `StandbyLoop` has no slot for them,
 *                    and nothing here tries to add one.
 *   • OUTPUTS      — no `outputs` / `audioSink` / `onPresent` / `onSay` / `onOverlay`. A renter cannot
 *                    take over the owner's display or speak out of the owner's speaker.
 *   • TABS         — no `tabBridge`.
 *
 * If a future capability is worth renting, it is added HERE, explicitly, with a line in this list —
 * never by widening a shared builder that the owner's client also uses.
 */
import type {
  CaptureAdapter,
  CapturedFrame,
  InputAdapter,
  StructureProvider,
} from "@commandagi/host-core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PhoneScreenSessionController } from "./phoneScreen";
import { RentalStandbyController, type RentalStandbySnapshot, type RentalState } from "./rental";

/**
 * The owner-granted screen session, presented to host-core as a pull-based {@link CaptureAdapter}.
 *
 * `dispose()` is a deliberate no-op: the OWNER owns the capture session (they started it from the
 * foreground and only they can restart it), so one renter disconnecting must not stop the screen for
 * the owner or for a second concurrent renter. Turning capture off is the owner's toggle, not a
 * side effect of a rental ending.
 */
export class PhoneScreenCapture implements CaptureAdapter {
  constructor(private readonly session: PhoneScreenSessionController) {}

  /** `scale` is ignored: the native capture surface decides its own resolution; there is no CPU
   *  resampler on this path and silently returning an unscaled frame is the honest answer. */
  async screenshot(): Promise<CapturedFrame> {
    const base64 = await this.session.pullFrame();
    if (!base64) throw new Error("screen_capture_not_running");
    return { base64, mime: "image/jpeg", width: 0, height: 0 };
  }

  async dispose(): Promise<void> {
    /* intentionally empty — see the class doc. */
  }
}

/** The owner's already-enabled control path (Android a11y session, or a paired BLE relay). */
export interface StandbyControl {
  input: InputAdapter;
  /** Present only for the a11y path; the relay carries no UI tree. */
  structure?: StructureProvider | null;
}

/**
 * THE RENTER'S CAPABILITY SET, in one place.
 *
 * Screen + input (+ the a11y tree of that same screen). Everything else is withheld — the full list
 * is in this file's header. Exported rather than inlined into the hook so the boundary is assertable
 * in a test: the property that matters is what this object does NOT contain, and that cannot be
 * checked through a renderer.
 *
 * Called fresh per rented thread by `StandbyLoop`, so a control path enabled mid-session is picked up
 * by the NEXT renter without disturbing a live one.
 */
export function makeRenterAdapters(params: {
  screenSession: PhoneScreenSessionController;
  control: StandbyControl | null;
}): {
  capture: CaptureAdapter;
  input?: InputAdapter;
  structure?: StructureProvider;
} {
  return {
    capture: new PhoneScreenCapture(params.screenSession),
    input: params.control?.input,
    structure: params.control?.structure ?? undefined,
  };
}

export interface StandbyHost {
  state: RentalState;
  /** How many renters are driving this phone right now. */
  activeRentals: number;
  error: string | null;
  /** List the phone (registering once) and start polling for renters. */
  start: () => Promise<void>;
  /** Stop polling and drop every live renter. */
  stop: () => void;
}

export interface UseStandbyHostParams {
  /** Name for the marketplace listing. Only used on the first registration. */
  embodimentName: string;
  /** The owner-granted screen-capture session. Renters see this and nothing else. */
  screenSession: PhoneScreenSessionController;
  /** The owner's control path. Null means the phone can be listed but not driven — the screen gates
   *  on this rather than listing a phone a renter would pay for and be unable to use. */
  control: StandbyControl | null;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  frameIntervalMs?: number;
  scale?: number;
}

export function useStandbyHost(params: UseStandbyHostParams): StandbyHost {
  const {
    embodimentName,
    screenSession,
    control,
    fetchImpl,
    pollIntervalMs,
    frameIntervalMs,
    scale,
  } = params;

  // Held in refs so a re-render that hands back a new `control` object identity does not rebuild the
  // controller (and therefore does not re-register or restart the poll loop). `makeAdapters` reads
  // the refs when a rental actually starts, so a control path enabled mid-session is picked up by the
  // NEXT renter without churning the loop.
  const screenRef = useRef(screenSession);
  screenRef.current = screenSession;
  const controlRef = useRef(control);
  controlRef.current = control;

  const [snapshot, setSnapshot] = useState<RentalStandbySnapshot>({
    state: "off",
    activeRentals: 0,
    error: null,
  });

  const controller = useMemo(
    () =>
      new RentalStandbyController({
        embodimentName,
        fetchImpl,
        pollIntervalMs,
        frameIntervalMs,
        scale,
        makeAdapters: () =>
          makeRenterAdapters({ screenSession: screenRef.current, control: controlRef.current }),
      }),
    // The listing identity + loop tuning are what a controller IS; changing any of them is a new
    // controller. `control`/`screenSession` deliberately do not appear (they live in the refs above).
    [embodimentName, fetchImpl, pollIntervalMs, frameIntervalMs, scale],
  );

  useEffect(() => {
    const off = controller.subscribe(setSnapshot);
    return () => {
      off();
      // Leaving the screen must take the phone off the market — an availability the user cannot see
      // is one they cannot revoke.
      controller.stop();
    };
  }, [controller]);

  const start = useCallback(() => controller.start(), [controller]);
  const stop = useCallback(() => controller.stop(), [controller]);

  return {
    state: snapshot.state,
    activeRentals: snapshot.activeRentals,
    error: snapshot.error,
    start,
    stop,
  };
}
