/**
 * `useRobotHost` — wires `@commandagi/host-core`'s HostClient into a phone "robot". The phone has no
 * CaptureAdapter (frames are pushed from the camera) and an InputAdapter that *surfaces* actions to
 * the UI instead of executing them — the human performs them. Same wire protocol as the cloud VM
 * runtime, so the platform/agent drives the phone identically.
 */
import {
  HostClient,
  processClockEpoch,
  ROBOT_DRIVER_PAYLOAD_SCHEMAS,
  WAIT_PAYLOAD_SCHEMAS,
  type FileBroker,
  type HostStatus,
  type InputAdapter,
  type OfferedFolder,
  type StructureProvider,
  type StructureSource,
} from "@commandagi/host-core";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Speech from "expo-speech";
import { humanText, spokenText } from "./instructions";
import { reportPerf } from "./diagnostics";
import {
  PhoneAudioSource,
  makeExpoAudioBackend,
  type PhoneAudioSessionController,
} from "./phoneAudio";
import { PhoneAudioSink } from "./phoneAudioSink";
import { PhoneLidarSource } from "./phoneLidar";
import { PhoneOutputProvider } from "./phoneOutputs";
import { PhoneScreenSource, type PhoneScreenSessionController } from "./phoneScreen";
import { PresenceController } from "./phonePresence";
import { makeNativeLidarBackend, PhoneForceSource } from "../modules/commandagi-sensors";
import { makeUsbArmDriver } from "../modules/commandagi-robot";
import { addDisplaysChangedListener } from "../modules/commandagi-display";
import { makeHealthEdgeIntegrations } from "../modules/commandagi-health";
import { makeMobileEdgeIntegrations } from "../modules/commandagi-edge";
import type { AndroidA11ySessionController } from "../modules/commandagi-a11y";
import { l10n } from "./i18n";
import { PHONE_FOLDER, PhoneFolderBroker } from "./phoneFolder";

export interface RobotHost {
  status: HostStatus;
  instruction: string;
  /** Last host error message, if any (surfaced for UI). Cleared when a connection goes live. */
  error: string | null;
  pushFrame: (base64: string, mime: string, w?: number, h?: number) => void;
  /** False when an operator has remotely turned the phone's camera (`cam-head`) off — the capture
   *  loop should stop taking pictures (host-core also drops the frames either way). */
  camEnabled: boolean;
  /** The presence controller — the phone's OUTPUT brain (present/say/whiteboard/face). Mount
   *  `<PhonePresenceOverlay controller={presence} />` to render the on-screen present takeover. */
  presence: PresenceController;
}

/** The host options of the phone's offered folder: its broker and the offer, or none and an empty offer. */
function offeredFolder(offer: boolean): { homeDriveBrokers: Map<string, FileBroker> | undefined; offeredFolders: OfferedFolder[] } {
  return offer
    ? { homeDriveBrokers: new Map([[PHONE_FOLDER.mountId, new PhoneFolderBroker()]]), offeredFolders: [PHONE_FOLDER] }
    : { homeDriveBrokers: undefined, offeredFolders: [] };
}

export function useRobotHost(params: {
  baseUrl: string;
  apiKey: string | null;
  embodimentName: string;
  dictate: boolean;
  enabled: boolean;
  /** Offer the phone mic as an `audio` channel (capability-gated on mic permission). Default true. */
  mic?: boolean;
  /** Foreground-owned authority shared by the Mic toggle, source, and realtime-voice edge shim. */
  voiceSession?: PhoneAudioSessionController;
  /** Drive a physical robot (the SO-101 arm) attached over USB-OTG: register as a `robot` and actuate
   *  the control verbs on real servos instead of surfacing them to a human. Capability-gated — if no
   *  arm is attached the driver reports unavailable and nothing actuates. Default false. */
  arm?: boolean;
  /** Also publish the owner-started phone screen as an extra `screen` modality. */
  screen?: boolean;
  /** Foreground-owned authority shared by the Screen toggle, visual source, and edge shim. */
  screenSession: PhoneScreenSessionController;
  /** Android's owner-started, package-scoped accessibility session, when linked. */
  accessibilitySession?: AndroidA11ySessionController | null;
  /**
   * "Control my embodiment" mode: instead of surfacing actions to a human, EXECUTE them on the phone itself.
   * `input` is the control adapter (Android AccessibilityService or the BLE HID relay); `structure` /
   * `structureSource` optionally publish the phone's a11y/UI tree — on-demand (`capture_structure`) and
   * as a continuous `<screen>.structure.jsonl` stream. Screen pixels remain a separate owner-controlled
   * grant; enabling control never opens screen-capture consent. Takes priority over human-surfacing but
   * NOT over a physically-attached arm. Callers pass a stable object (memoize it) — identity changes are
   * ignored unless `control` toggles on/off; re-key the host (e.g. via `embodimentId`) to swap adapters live. */
  control?: {
    input: InputAdapter;
    structure?: StructureProvider | null;
    structureSource?: StructureSource | null;
  } | null;
  /** A stable per-install embodiment id (docs/architecture/economy/WORKER_MODE.md §8). When provided, the phone registers under
   *  this identity (passed to connect-embodiment as `hwid`) so it presents as a persistent embodiment across
   *  worker sessions rather than a fresh one each time. */
  embodimentId?: string | null;
  /** The person offers the phone's folder (`./phoneFolder.ts`) to their account: it is `<phone>/Files` in their home while
   *  the phone is online. Changed live: no new registration. Default false. */
  offerFolder?: boolean;
}): RobotHost {
  const {
    baseUrl,
    apiKey,
    embodimentName,
    dictate,
    enabled,
    mic = true,
    voiceSession,
    arm = false,
    screen = false,
    screenSession,
    accessibilitySession,
    control = null,
    embodimentId,
    offerFolder = false,
  } = params;
  const [status, setStatus] = useState<HostStatus>("idle");
  const [instruction, setInstruction] = useState(l10n("phone.ui.connect-to-start", "Connect to start"));
  const [error, setError] = useState<string | null>(null);
  const [camEnabled, setCamEnabled] = useState(true);
  const clientRef = useRef<HostClient | null>(null);
  const dictateRef = useRef(dictate);
  dictateRef.current = dictate;
  // Control adapter held in a ref (like dictate) so its object identity doesn't churn the host; the
  // effect re-registers only when control toggles on/off (see `controlEnabled` in the deps).
  const controlRef = useRef(control);
  controlRef.current = control;
  const controlEnabled = !!control;
  // The offered folder changes live (`setHomeDriveBrokers`): the ref gives a new registration the choice of now.
  const offerRef = useRef(offerFolder);
  offerRef.current = offerFolder;
  // Pixels remain separately owner-enabled; a control/a11y grant cannot silently grant screen capture.
  const wantScreen = screen;
  // The presence controller persists across host reconnects/re-registrations so the on-screen overlay
  // (which attaches to it independently) keeps a stable handle. Created once.
  const presenceRef = useRef<PresenceController | null>(null);
  if (!presenceRef.current) presenceRef.current = new PresenceController();
  const presence = presenceRef.current;
  // Robot-mode stream-health counters (reported as a `$perf` `robot_stream` sample on teardown).
  const camEnabledRef = useRef(true);
  const statsRef = useRef({
    frames: 0,
    dropped: 0,
    reconnects: 0,
    lives: 0,
    liveStart: 0,
    lastLive: 0,
  });

  useEffect(() => {
    if (!enabled || !apiKey) return;
    // When `arm` is on, the phone IS the robot's brain: drive a USB-attached SO-101 with the control
    // verbs (embodimentKind "robot") instead of surfacing them to a human (embodimentKind "phone"). The driver
    // reports its actions/errors back so the on-screen instruction still reflects what the arm did.
    const armDriver = arm
      ? makeUsbArmDriver(undefined, {
          onAction: (label) => setInstruction(label),
          onError: (message) => setError(message),
        })
      : null;
    // "Control my embodiment" adapter (a11y / HID relay), if this session is in control mode.
    const ctrl = controlRef.current;
    const audioSource = mic
      ? new PhoneAudioSource({ backend: makeExpoAudioBackend(), session: voiceSession })
      : undefined;
    const audioSink = new PhoneAudioSink();
    // Human-surface input: show (and optionally speak) each action for a person to perform.
    const humanInput: InputAdapter = {
      controls: [
        {
          channelId: "ctrl",
          kind: "ctrl",
          // i18n-ignore: a channel's label is data the account's other devices read, not this screen's words
          label: "Human-performed instructions",
          actions: ["move", "back", "turn", "joint", "pose", "gripper", "home", "stop", "wait"],
          payloadSchema: {
            ...ROBOT_DRIVER_PAYLOAD_SCHEMAS,
            wait: WAIT_PAYLOAD_SCHEMAS.wait,
          },
        },
      ],
      execute: (action) => {
        const { type, ...payload } = action;
        const text = humanText(type, payload as Record<string, unknown>);
        setInstruction(text);
        if (dictateRef.current) {
          Speech.stop();
          Speech.speak(spokenText(type, payload as Record<string, unknown>));
        }
      },
    };
    const client = new HostClient({
      baseUrl,
      apiKey,
      // ONE EPOCH PER APP PROCESS, not per mount of this hook. Robot mode is entered and left — and
      // this effect re-runs — on a phone that is still the same phone, with the same state; the epoch
      // means "this machine restarted" and nothing here is one. The phone session's clear FINISH that
      // Jacob describes comes from leaving robot mode (the socket closes, the grant goes) and from the
      // OS killing the app (a genuinely new realm, a genuinely new epoch) — never from a remount.
      clockEpoch: processClockEpoch(),
      embodimentKind: armDriver ? "robot" : "phone",
      embodimentName,
      // Stable identity so the phone is a persistent embodiment in the registry, not a per-session twin.
      hwid: embodimentId ?? undefined,
      title: embodimentName,
      // i18n-ignore: a channel's label is data the account's other devices read, not this screen's words
      channel: { channelId: "cam-head", label: "Camera", kind: "camera" },
      greeting: armDriver
        ? l10n("phone.ui.your-phone-is-online-driving-the", "Your phone is online, driving the arm.")
        : ctrl
          ? l10n("phone.ui.your-phone-is-online-and-controllable", "Your phone is online and controllable.")
          : l10n("phone.ui.your-phone-is-online", "Your phone is online."),
      // Capability-gated extra streams. Audio is announced only once mic permission is granted;
      // lidar is backed by the native ARKit/ARCore depth module (gated on isLidarSupported) and falls
      // back to the always-unavailable stub when the module isn't linked / the embodiment lacks depth, so
      // phones that can't produce a point cloud simply never announce a lidar channel. Force is the
      // native BLE seam — announced only when a configured force peripheral is connected.
      audio: audioSource,
      lidar: new PhoneLidarSource({ backend: makeNativeLidarBackend() }),
      force: new PhoneForceSource(),
      // i18n-ignore: a channel's label is data the account's other devices read, not this screen's words
      audioChannel: { channelId: "mic", label: "Microphone" },
      // The owner-started phone screen as an extra visual modality alongside the camera. The `visuals`
      // array generalizes to additional cameras on multi-cam embodiments. Control/a11y remains separate.
      visuals: wantScreen
        ? [
            {
              source: new PhoneScreenSource({
                session: screenSession,
              }),
              // i18n-ignore: a channel's label is data the account's other devices read, not this screen's words
              channel: { channelId: "screen", label: "Screen", kind: "screen" },
            },
          ]
        : undefined,
      // On-demand DOM-eyes (capture_structure) for the phone's a11y tree, in control mode.
      structure: ctrl?.structure ?? undefined,
      // Continuous a11y/UI-tree stream riding the screen channel (<screen>.structure.jsonl) — pixels AND
      // structure together. Only when the control adapter provides a streaming source.
      structureSources: ctrl?.structureSource
        ? [{ source: ctrl.structureSource, channelId: "screen" }]
        : undefined,
      // Priority: a physically-attached arm drives real servos; else control-mode executes on the phone
      // itself (a11y / HID relay); else surface actions for a human to perform.
      input: armDriver ?? ctrl?.input ?? humanInput,
      // The phone's offered folder, when the person offers it; an empty list withdraws one offered before.
      ...offeredFolder(offerRef.current),
      // Edge integrations are compiled into the owning target and keep their permission authority
      // local. The React Native build registers only the current OS provider; runtime availability
      // probing still decides whether it is advertised to the agent.
      edgeIntegrations: [
        ...makeHealthEdgeIntegrations(),
        ...makeMobileEdgeIntegrations({
          realtimeVoice: voiceSession
            ? { session: voiceSession, playbackAvailable: () => audioSink.available() }
            : undefined,
          screenContext: { session: screenSession },
          accessibility: accessibilitySession ? { session: accessibilitySession } : undefined,
        }),
      ],
      // Encoder-backed policy state. HostClient only activates this for a RobotDriver implementing
      // readJointState + describeRobot, so phone-control/human modes do not gain a fake joints stream.
      // i18n-ignore: a channel's label is data the account's other devices read, not this screen's words
      robotStateChannel: armDriver ? { channelId: "joints", label: "Joints" } : undefined,
      robotStateIntervalMs: armDriver ? 100 : undefined,
      // ── Presence outputs (docs/architecture/platform/PRESENCE.md) ──────────────────────────────────────────────────────
      // Advertise the phone's own screen + speaker (+ any external display) as physical outputs, and
      // provide an audio sink so host-core plays `say`/`play_audio` through the speaker itself (it then
      // ducks the mic + drives the face mouth for the clip duration). The present/whiteboard/speaking
      // callbacks all fan into the persistent PresenceController, which owns the WebView scene takeover.
      outputs: new PhoneOutputProvider(),
      audioSink,
      onPresent: (program) => presence.present(program),
      onPresentStop: () => presence.stop(),
      onOverlay: (program) => presence.drawOverlay(program),
      onWhiteboard: (payload) => presence.whiteboard(payload),
      onSpeaking: (active) => presence.setSpeaking(active),
      onStatus: (s) => {
        setStatus(s);
        if (s === "live") {
          setInstruction(l10n("phone.ui.your-embodiment-is-online", "Your embodiment is online"));
          setError(null);
          // First "live" starts the session clock; subsequent "live"s after a drop are reconnects.
          const st = statsRef.current;
          st.lives += 1;
          if (!st.liveStart) st.liveStart = Date.now();
          else st.reconnects += 1; // a "live" after the first means we dropped and recovered
          st.lastLive = Date.now();
        }
      },
      // An operator remotely toggled a sensor — reflect the camera's state so the capture loop pauses.
      onSensorState: (channelId, enabled) => {
        if (channelId === "cam-head") {
          setCamEnabled(enabled);
          camEnabledRef.current = enabled;
        }
      },
      onError: (err: unknown) => {
        // Surface a human-readable message; the client keeps trying to reconnect on its own.
        const message =
          err instanceof Error ? err.message : typeof err === "string" ? err : l10n("phone.ui.connection-problem", "Connection problem");
        setError(message);
      },
    });
    clientRef.current = client;
    setError(null);
    statsRef.current = {
      frames: 0,
      dropped: 0,
      reconnects: 0,
      lives: 0,
      liveStart: 0,
      lastLive: 0,
    };
    void client.start();
    // Re-announce outputs when an external display is plugged/unplugged or AirPlay connects (hotplug).
    const offDisplays = addDisplaysChangedListener(() => {
      void clientRef.current?.refreshOutputs();
    });
    return () => {
      offDisplays();
      client.stop();
      clientRef.current = null;
      // Hand any active present takeover back when the host tears down (connection ended / tab blurred).
      presence.stop();
      setStatus("idle");
      // Report robot-mode stream health for this session (fps + dropped frames + reconnects).
      const st = statsRef.current;
      const durationMs = st.liveStart ? Date.now() - st.liveStart : 0;
      if (st.frames > 0 && durationMs > 1000) {
        const fps = Math.round((st.frames / (durationMs / 1000)) * 10) / 10;
        reportPerf("robot_stream", fps, {
          frames: st.frames,
          dropped: st.dropped,
          reconnects: st.reconnects,
          duration_s: Math.round(durationMs / 1000),
        });
      }
    };
  }, [
    baseUrl,
    apiKey,
    embodimentName,
    enabled,
    mic,
    voiceSession,
    screenSession,
    accessibilitySession,
    arm,
    wantScreen,
    controlEnabled,
    embodimentId,
  ]);

  // Offering or withdrawing the folder reaches the live host at once: its brokers and the account's mount.
  useEffect(() => {
    const client = clientRef.current;
    if (!client) return;
    const { homeDriveBrokers, offeredFolders } = offeredFolder(offerFolder);
    void client.setHomeDriveBrokers(homeDriveBrokers, offeredFolders).catch((e: unknown) => setError(String(e)));
  }, [offerFolder]);

  const pushFrame = useCallback((base64: string, mime: string, w?: number, h?: number) => {
    const st = statsRef.current;
    st.frames += 1;
    if (!camEnabledRef.current) st.dropped += 1; // operator turned the camera off; host-core drops it
    clientRef.current?.pushFrame("cam-head", `data:${mime};base64,${base64}`, w, h);
  }, []);

  return { status, instruction, error, pushFrame, camEnabled, presence };
}
