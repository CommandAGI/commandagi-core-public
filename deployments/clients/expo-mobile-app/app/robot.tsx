/**
 * Go online — the phone comes online as a CommandAGI embodiment. It streams its camera up on `cam-head`
 * and shows the control actions the platform sends down as big on-screen instructions (optionally
 * spoken) for the person to perform. A cross-platform Expo port of examples/ios-human-as-robot.
 *
 * Copy note: the UI describes the EMBODIMENT, never the person — a phone held by someone is a "Embodiment"
 * that's online, not a "Robot"/"Worker". Only a literal attached arm is labeled "Arm".
 *
 * Frames are sampled with `takePictureAsync` on an interval (a few fps) — enough for the
 * human-control loop. A higher-fps path would use react-native-vision-camera frame processors.
 *
 * Production hardening: gated behind sign-in, explicit connection-status surface (connecting / live /
 * reconnecting / error), camera permission + facing/torch controls, screen kept awake while live, and
 * clean teardown when the tab loses focus (so we never stream a backgrounded camera).
 */
import {
  CameraView,
  useCameraPermissions,
  useMicrophonePermissions,
  type CameraType,
} from "expo-camera";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useKeepAwake } from "expo-keep-awake";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { HostStatus } from "@commandagi/host-core";
import { getApiKey, getBaseUrl } from "@/config";
import { jobEmbodimentKind } from "@/jobs";
import { deliverCaptureRequest } from "@/captures";
import { useRobotHost } from "@/useRobotHost";
import { useWorkerStatus } from "@/useWorkerStatus";
import { PhonePresenceOverlay } from "@/PhonePresenceOverlay";
import { PhoneOverlayLayer } from "@/PhoneOverlayLayer";
import { PhoneDialHandoff } from "@/PhoneDialHandoff";
import { MessageComposeHandoff } from "@/MessageComposeHandoff";
import { ShareHandoff } from "@/ShareHandoff";
import { FilePickerHandoff } from "@/FilePickerHandoff";
import { PhotoPickerHandoff } from "@/PhotoPickerHandoff";
import { CameraCaptureHandoff } from "@/CameraCaptureHandoff";
import { PhoneAudioSessionController } from "@/phoneAudio";
import { PhoneScreenSessionController } from "@/phoneScreen";
import { getPhoneEmbodimentId, workerReady } from "@/worker";
import { isLidarSupported, makeNativeScreenBackend } from "../modules/commandagi-sensors";
import { setMobileVisibleCameraBackend } from "../modules/commandagi-edge";
import { isArmAttached } from "../modules/commandagi-robot";
import {
  getAndroidA11ySessionController,
  makeAndroidA11yControl,
} from "../modules/commandagi-a11y";
import { getRelay, useRelay } from "@/relayController";
import { l10n } from "@/i18n";

const FRAME_INTERVAL_MS = 700;

/** Map host status to a short label + a dot color for the on-screen pill. */
function statusView(status: HostStatus, hasError: boolean): { label: string; color: string } {
  if (hasError && status !== "live") return { label: l10n("phone.ui.error", "error"), color: "#ff6b6b" };
  switch (status) {
    case "live":
      return { label: l10n("phone.ui.live", "live"), color: "#7bd88f" };
    case "connecting":
    case "registering":
      return { label: l10n("phone.ui.connecting-2", "connecting"), color: "#e3b341" };
    case "reconnecting":
      return { label: l10n("phone.ui.reconnecting", "reconnecting"), color: "#e3b341" };
    case "stopped":
      return { label: l10n("phone.ui.stopped", "stopped"), color: "#888" };
    case "error":
      return { label: l10n("phone.ui.error", "error"), color: "#ff6b6b" };
    default:
      return { label: l10n("phone.ui.idle", "idle"), color: "#888" };
  }
}

export default function WorkerMode() {
  // Worker mode is reachable two ways: (1) accepting a job (app/jobs.tsx) passes params describing what
  // the phone is fulfilling so we can frame it (camera vs robot vs worker) and name the embodiment; (2)
  // directly, with no params — a standalone "be a worker now" session that registers the phone as a
  // generic `byo.robot` embodiment (from Settings, or the web bridge's openWorkerMode()).
  const params = useLocalSearchParams<{
    jobId?: string;
    rc?: string;
    label?: string;
    control?: string;
    requestId?: string;
  }>();
  const router = useRouter();
  // Request mode: the phone came here from a capture request this person claimed (app/captures.tsx). It
  // captures the place, then delivers a link to the capture to the request; the poster's accept pays them.
  const requestId = typeof params.requestId === "string" && params.requestId ? params.requestId : null;
  const requestMode = !!requestId;
  // "Control my embodiment" mode (from the "Make this phone available" screen): the phone EXECUTES agent
  // actions on itself via the on-embodiment Android AccessibilityService, and publishes its a11y/UI tree
  // (on-demand + streamed) alongside the screen pixels. `makeAndroidA11yControl()` returns null until the
  // native a11y module is linked (and reports unavailable until the user enables the service in settings),
  // so control mode gracefully falls back to human-surfacing on embodiments/builds without it.
  // Whether control ACTUATES is decided by the real capabilities below (is the a11y module linked and
  // enabled? is a relay paired?) — a build without them falls back to human-surfacing on its own.
  const controlParam = params.control === "1" || params.control === "true";
  const accessibilitySession = useMemo(
    () => (Platform.OS === "android" ? getAndroidA11ySessionController() : null),
    [],
  );
  // Android AccessibilityService control is ANDROID-ONLY: iOS registers only an inert module name, so we
  // must gate on the platform here (else the iOS build would bind a non-functional adapter and shadow the
  // relay path). On iOS, on-embodiment control goes through the BLE relay below.
  const a11yControl = useMemo(
    () =>
      controlParam && accessibilitySession ? makeAndroidA11yControl(accessibilitySession) : null,
    [accessibilitySession, controlParam],
  );
  // Relay: the cross-app / iOS control path (a paired BT HID pointer). Used when a11y isn't available
  // (iOS, or the a11y service isn't enabled) but a relay is connected. Pixels-only — the relay carries no
  // a11y tree, so the agent drives via the screen stream (the general fallback).
  const { connected: relayConnected } = useRelay();
  const [accessibilityControlOn, setAccessibilityControlOn] = useState(
    () => accessibilitySession?.status().sessionEnabled === true,
  );
  const control = useMemo(() => {
    if (!controlParam) return null;
    if (a11yControl && accessibilityControlOn)
      return { input: a11yControl, structure: a11yControl, structureSource: a11yControl };
    if (relayConnected) return { input: getRelay() };
    return null;
  }, [a11yControl, accessibilityControlOn, controlParam, relayConnected]);
  // A job-accept entry (jobId present) is already past worker onboarding; a *direct* "be a worker now"
  // entry (Settings / web bridge) must be gated on worker mode.
  const fromJob = (typeof params.jobId === "string" && !!params.jobId) || requestMode;
  const worker = useWorkerStatus();
  const rc = typeof params.rc === "string" && params.rc ? params.rc : "byo.robot";
  const kind = jobEmbodimentKind(rc);
  // The pill describes the EMBODIMENT, never the person — a phone held by someone is a "Embodiment" that is
  // online, not a "Robot"/"Worker". Camera/recording jobs stay "Camera" (stream-only).
  const kindLabel = kind === "camera" ? "Camera" : "Embodiment";
  const jobName = typeof params.label === "string" ? params.label : null;

  const [permission, requestPermission] = useCameraPermissions();
  const [micPermission, requestMicPermission] = useMicrophonePermissions();
  const [voiceSession] = useState(() => new PhoneAudioSessionController());
  const [screenSession] = useState(
    () => new PhoneScreenSessionController({ backend: makeNativeScreenBackend() }),
  );
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [embodimentId, setEmbodimentId] = useState<string | null>(null);
  const [loadedCreds, setLoadedCreds] = useState(false);
  const [dictate, setDictate] = useState(false);
  const [micOn, setMicOn] = useState(false);
  // The person offers the app's folder to their account (src/phoneFolder.ts): an explicit tap, off at each start.
  const [offerFolder, setOfferFolder] = useState(false);
  const [active, setActive] = useState(false);
  const [facing, setFacing] = useState<CameraType>("back");
  const [torch, setTorch] = useState(false);
  const [lidar, setLidar] = useState(false);
  // A physical arm plugged into USB-OTG → the phone drives it (camera + screen + motor at once).
  const [armAttached, setArmAttached] = useState(false);
  const [screenSupported, setScreenSupported] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [screenStarting, setScreenStarting] = useState(false);
  const [screenStopNotice, setScreenStopNotice] = useState<string | null>(null);
  const screenWasOn = useRef(false);
  const cameraRef = useRef<CameraView | null>(null);
  const capturing = useRef(false);

  // The delivery (requestMode only): after capturing, the claimer sends a link to the capture to the request.
  const [showSubmit, setShowSubmit] = useState(false);
  const [artifactUrl, setArtifactUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState<string | null>(null);
  const deliver = useCallback(async () => {
    if (!requestId) return;
    const url = artifactUrl.trim();
    if (!/^https?:\/\/.+/.test(url)) {
      setSubmitMsg(l10n("phone.ui.enter-a-valid-https-link-to", "Enter a valid https link to your capture."));
      return;
    }
    setSubmitting(true);
    setSubmitMsg(null);
    try {
      await deliverCaptureRequest(requestId, url);
      setSubmitMsg(l10n("phone.ui.submitted-the-requester-will-review-it", "Submitted — the requester will review it."));
      setShowSubmit(false);
    } catch (e) {
      setSubmitMsg(e instanceof Error ? e.message : l10n("phone.ui.submit-failed", "Submit failed."));
    } finally {
      setSubmitting(false);
    }
  }, [requestId, artifactUrl]);

  useEffect(() => {
    void Promise.all([getApiKey(), getBaseUrl(), getPhoneEmbodimentId()]).then(([k, b, id]) => {
      setApiKey(k);
      setBaseUrl(b);
      setEmbodimentId(id);
      setLoadedCreds(true);
    });
  }, []);

  // The visible Mic pill and the remotely stoppable audio provider observe one bounded,
  // per-screen authority. A remote operation can turn this false; only `toggleMic` can turn it true.
  useEffect(
    () => voiceSession.subscribe(({ captureEnabled }) => setMicOn(captureEnabled)),
    [voiceSession],
  );

  // The ongoing Android notification can stop a cross-app session while this React view is
  // backgrounded. Subscription handles in-process changes; the bounded poll reconciles notification,
  // expiry, lock, and OS-revocation changes when JS is scheduled again.
  useEffect(() => {
    if (!accessibilitySession) return;
    const unsubscribe = accessibilitySession.subscribe((accessibilityStatus) =>
      setAccessibilityControlOn(accessibilityStatus.sessionEnabled),
    );
    const refresh = () => void accessibilitySession.refresh();
    refresh();
    const interval = setInterval(refresh, 2_000);
    return () => {
      clearInterval(interval);
      unsubscribe();
    };
  }, [accessibilitySession]);
  useEffect(() => {
    if (micPermission && !micPermission.granted) voiceSession.stop();
  }, [micPermission, voiceSession]);

  // Screen capture has one foreground-owned authority. Only `toggleScreen` starts it; the host and
  // edge provider can stop it, which synchronizes this UI immediately.
  useEffect(
    () =>
      screenSession.subscribe((screenStatus) => {
        setScreenSupported(screenStatus.platformSupported);
        setScreenStarting(screenStatus.startRequested && !screenStatus.captureEnabled);
        setScreenOn(screenStatus.captureEnabled);
        if (screenStatus.captureEnabled) {
          setScreenStopNotice(null);
        } else if (screenWasOn.current && Platform.OS === "ios") {
          setScreenStopNotice(
            l10n("phone.ui.commandagi-stopped-receiving-your-screen-if", "CommandAGI stopped receiving your screen. If iOS still shows an active broadcast, end it in the system broadcast controls."),
          );
        }
        screenWasOn.current = screenStatus.captureEnabled;
      }),
    [screenSession],
  );

  // Detect real depth (ARKit LiDAR / ARCore depth) once, to surface an indicator. The lidar channel
  // itself is capability-gated in host-core; this is only a UI hint.
  useEffect(() => {
    let alive = true;
    void isLidarSupported().then((ok) => {
      if (alive) setLidar(ok);
    });
    void screenSession.refreshSupport();
    return () => {
      alive = false;
    };
  }, [screenSession]);

  // Poll for a USB-attached arm so plugging one in flips the phone into "driving the robot" mode (and
  // unplugging it back to camera/worker). Cheap probe; re-registers the host via the hook's deps.
  useEffect(() => {
    let alive = true;
    const check = () => void isArmAttached().then((ok) => alive && setArmAttached(ok));
    check();
    const id = setInterval(check, 3000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  // Only stream while this tab is focused — teardown happens via the host effect's cleanup when
  // `active` flips to false (camera stops sampling, HostClient.stop() runs).
  useFocusEffect(
    useCallback(() => {
      setActive(true);
      return () => {
        setActive(false);
        setTorch(false); // never leave the torch on after leaving the tab
        void screenSession.stop();
        void accessibilitySession?.stop();
      };
    }, [accessibilitySession, screenSession]),
  );

  // The mic stream is capability-gated in host-core on the granted permission; we only pass `mic`
  // when the user has opted in AND granted RECORD_AUDIO, so we never even probe otherwise.
  const micReady = micOn && !!micPermission?.granted;
  const { status, instruction, error, pushFrame, camEnabled, presence } = useRobotHost({
    baseUrl: baseUrl || "https://api.commandagi.com",
    apiKey,
    embodimentName: jobName ?? (armAttached ? l10n("phone.ui.my-robot-arm", "My robot arm") : l10n("phone.ui.my-phone", "My phone")),
    dictate,
    enabled: active && !!apiKey && !!baseUrl,
    mic: micReady,
    voiceSession,
    // Drive the SO-101 over USB when one is attached — the phone becomes camera + screen + motor.
    arm: armAttached,
    screen: screenOn,
    screenSession,
    accessibilitySession,
    // Control mode executes on-embodiment and may stream its a11y tree. Screen pixels require their own tap.
    control,
    embodimentId,
    offerFolder,
  });

  // Toggle the mic: request RECORD_AUDIO the first time it's turned on.
  const toggleMic = useCallback(async () => {
    if (!micOn) {
      const res = micPermission?.granted ? micPermission : await requestMicPermission();
      if (res?.granted) voiceSession.startFromForeground();
    } else {
      voiceSession.stop();
    }
  }, [micOn, micPermission, requestMicPermission, voiceSession]);

  // Opening MediaProjection/ReplayKit is always a direct owner action. A second tap while the system
  // UI is pending cancels local authority; remote paths have no corresponding start method.
  const toggleScreen = useCallback(async () => {
    if (screenOn || screenStarting) await screenSession.stop();
    else await screenSession.startFromForeground();
  }, [screenOn, screenSession, screenStarting]);

  const toggleAccessibilityControl = useCallback(async () => {
    if (!accessibilitySession) return;
    if (accessibilityControlOn) {
      await accessibilitySession.stop();
      return;
    }
    if (accessibilitySession.selectedApps().length === 0) {
      router.push("/available");
      return;
    }
    await accessibilitySession.startFromForeground();
  }, [accessibilityControlOn, accessibilitySession, router]);

  // Keep the screen awake only while a live session is on this (focused) tab.
  useKeepAwake(active && status === "live" ? "robot-mode" : undefined);

  // Camera sampling loop. Pauses when an operator remotely turns the camera off (camEnabled).
  useEffect(() => {
    if (!active || status !== "live" || !camEnabled) return;
    const id = setInterval(async () => {
      if (capturing.current || !cameraRef.current) return;
      capturing.current = true;
      try {
        const photo = await cameraRef.current.takePictureAsync({
          base64: true,
          quality: 0.4,
          skipProcessing: true,
          shutterSound: false,
        });
        if (photo?.base64) pushFrame(photo.base64, "image/jpeg", photo.width, photo.height);
      } catch {
        /* dropped frame */
      } finally {
        capturing.current = false;
      }
    }, FRAME_INTERVAL_MS);
    return () => clearInterval(id);
  }, [active, status, camEnabled, pushFrame]);

  // The edge camera provider can only use this already-visible CameraView. Its local approval
  // overlay is the sole shutter authority; the remote provider can stage a request but cannot call
  // this backend directly.
  useEffect(() => {
    const cameraBackend = {
      available: () => active && permission?.granted === true && cameraRef.current !== null,
      capture: async () => {
        if (capturing.current || !cameraRef.current) throw new Error("camera_capture_busy");
        capturing.current = true;
        try {
          const photo = await cameraRef.current.takePictureAsync({
            base64: true,
            quality: 0.25,
            skipProcessing: true,
            shutterSound: true,
          });
          if (!photo?.base64) throw new Error("camera_capture_empty");
          return { base64: photo.base64, width: photo.width, height: photo.height };
        } finally {
          capturing.current = false;
        }
      },
    };
    setMobileVisibleCameraBackend(cameraBackend);
    return () => setMobileVisibleCameraBackend(null);
  }, [active, permission?.granted]);

  // Gate: must be signed in. (Wait until creds are loaded to avoid a flash of the prompt.)
  if (loadedCreds && !apiKey) {
    return (
      <View style={[styles.fill, styles.center]}>
        <Text style={styles.title}>{l10n("phone.ui.sign-in-to-go-online", "Sign in to go online")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.connect-your-commandagi-account-in-settings-3", "Connect your CommandAGI account in Settings to put this phone online.")}</Text>
      </View>
    );
  }

  // Could not READ the status — fail closed, and say which. This used to fail open: the probe left
  // `loaded` false on error and the gate below is skipped while that is false, so a network blip
  // removed a compliance check entirely. Sending somebody to onboarding they may have already
  // finished would be the wrong repair, so this offers a retry instead of a verdict.
  if (!fromJob && !controlParam && apiKey && worker.error) {
    return (
      <View style={[styles.fill, styles.center]}>
        <Text style={styles.title}>{l10n("phone.ui.couldn-t-check-your-work-setup", "Couldn't check your work setup")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.we-couldn-t-reach-commandagi-to", "We couldn't reach CommandAGI to confirm this account can go online. Check your connection and try again.")}</Text>
        <Pressable style={styles.btn} onPress={() => void worker.refresh()}>
          <Text style={styles.btnText}>{l10n("phone.ui.try-again", "Try again")}</Text>
        </Pressable>
      </View>
    );
  }

  // Going online FOR PAY requires worker mode. Once status is loaded and the account isn't a ready
  // worker, send them through onboarding instead of streaming (docs/architecture/economy/WORKER_MODE.md §9). Job entries
  // skip this — accepting a job already implies an onboarded worker.
  //
  // `controlParam` skips it too, and that is the point rather than an exception: "Control my
  // embodiment" is this phone answering to ITS OWNER'S agent, which is not selling anything.
  // `packages/applets/worker/src/app.ts` states the rule for the neighbouring apps — "owning a computer is
  // not opting into selling its time" — and Computers and Robots honour it through `connectEmbodiment`
  // with no worker check at all. Phones inherited a KYC + payout-entity gate purely because the host
  // happened to be mounted only inside worker mode; nothing on the server ever asked for it.
  if (!fromJob && !controlParam && apiKey && worker.loaded && !workerReady(worker.status)) {
    return (
      <View style={[styles.fill, styles.center]}>
        <Text style={styles.title}>{l10n("phone.ui.finish-work-setup", "Finish work setup")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.before-this-phone-can-go-online", "Before this phone can go online to stream and follow actions, finish setting up work on your account.")}</Text>
        <Pressable style={styles.btn} onPress={() => router.replace("/worker-onboarding")}>
          <Text style={styles.btnText}>{l10n("phone.ui.continue-setup", "Continue setup")}</Text>
        </Pressable>
      </View>
    );
  }

  if (!permission) return <View style={styles.fill} />;
  if (!permission.granted) {
    return (
      <View style={[styles.fill, styles.center]}>
        <Text style={styles.body}>{l10n("phone.ui.going-online-needs-your-camera", "Going online needs your camera.")}</Text>
        {permission.canAskAgain ? (
          <Pressable style={styles.btn} onPress={requestPermission}>
            <Text style={styles.btnText}>{l10n("phone.ui.grant-camera-access", "Grant camera access")}</Text>
          </Pressable>
        ) : (
          <Text style={styles.hint}>
            {l10n("phone.ui.enable-camera-access-in-your-phone-settings", "Enable camera access for CommandAGI in your phone settings.")}</Text>
        )}
      </View>
    );
  }

  const sv = statusView(status, !!error);
  // A real arm attached → the embodiment genuinely is a robot arm (not a person holding a phone).
  const liveKindLabel = armAttached ? "Arm" : kindLabel;

  return (
    <View style={styles.fill}>
      <CameraView
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        facing={facing}
        // Torch only applies to the back camera; expo-camera ignores it on the front lens.
        enableTorch={facing === "back" && torch}
      />
      <View style={styles.overlay} pointerEvents="box-none">
        <View style={styles.topRow}>
          <View style={styles.statusGroup}>
            <View style={styles.statusPill}>
              <View style={[styles.dot, { backgroundColor: sv.color }]} />
              <Text style={styles.pillText}>
                {liveKindLabel} · {sv.label}
              </Text>
            </View>
            {armAttached ? (
              <View style={styles.statusPill}>
                <View style={[styles.dot, { backgroundColor: "#7bd88f" }]} />
                <Text style={styles.pillText}>{l10n("phone.ui.arm", "Arm")}</Text>
              </View>
            ) : null}
            {lidar ? (
              <View style={styles.statusPill}>
                <View style={[styles.dot, { backgroundColor: "#7bd88f" }]} />
                <Text style={styles.pillText}>{l10n("phone.ui.lidar", "LiDAR")}</Text>
              </View>
            ) : null}
            {screenOn ? (
              <View style={styles.statusPill}>
                <View style={[styles.dot, { backgroundColor: "#7bd88f" }]} />
                <Text style={styles.pillText}>{l10n("phone.ui.screen", "Screen")}</Text>
              </View>
            ) : null}
          </View>
          <View style={styles.controls}>
            <Pressable
              style={styles.iconPill}
              onPress={() => setFacing((f) => (f === "back" ? "front" : "back"))}
            >
              <Text style={styles.pillText}>{l10n("phone.ui.flip", "Flip")}</Text>
            </Pressable>
            {facing === "back" ? (
              <Pressable style={styles.iconPill} onPress={() => setTorch((t) => !t)}>
                <Text style={styles.pillText}>{torch ? l10n("phone.ui.torch-on", "Torch on") : l10n("phone.ui.torch-off", "Torch off")}</Text>
              </Pressable>
            ) : null}
            <Pressable style={styles.iconPill} onPress={() => setDictate((d) => !d)}>
              <Text style={styles.pillText}>{dictate ? l10n("phone.ui.speak-on", "Speak on") : l10n("phone.ui.speak-off", "Speak off")}</Text>
            </Pressable>
            <Pressable style={styles.iconPill} onPress={() => void toggleMic()}>
              <Text style={styles.pillText}>{micReady ? l10n("phone.ui.mic-on", "Mic on") : l10n("phone.ui.mic-off", "Mic off")}</Text>
            </Pressable>
            <Pressable style={styles.iconPill} onPress={() => setOfferFolder((o) => !o)}>
              <Text style={styles.pillText}>{offerFolder ? l10n("phone.ui.files-offered", "Files offered") : l10n("phone.ui.files-not-offered", "Files not offered")}</Text>
            </Pressable>
            {screenSupported ? (
              <Pressable style={styles.iconPill} onPress={() => void toggleScreen()}>
                <Text style={styles.pillText}>
                  {screenStarting
                    ? l10n("phone.ui.screen-starting", "Screen starting…")
                    : screenOn
                      ? l10n("phone.ui.screen-on", "Screen on")
                      : l10n("phone.ui.screen-off", "Screen off")}
                </Text>
              </Pressable>
            ) : null}
            {controlParam && accessibilitySession ? (
              <Pressable style={styles.iconPill} onPress={() => void toggleAccessibilityControl()}>
                <Text style={styles.pillText}>{accessibilityControlOn ? l10n("phone.ui.control-on", "Control on") : l10n("phone.ui.control-off", "Control off")}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {status === "reconnecting" ? (
          <View style={styles.banner}>
            <Text style={styles.bannerText}>{l10n("phone.ui.reconnecting-2", "Reconnecting…")}</Text>
          </View>
        ) : error && status !== "live" ? (
          <View style={[styles.banner, styles.bannerError]}>
            <Text style={styles.bannerText}>{error}</Text>
          </View>
        ) : null}

        {screenStopNotice ? (
          <Pressable style={styles.banner} onPress={() => setScreenStopNotice(null)}>
            <Text style={styles.bannerText}>{screenStopNotice}</Text>
          </Pressable>
        ) : null}

        <View style={styles.bottom}>
          {jobName ? <Text style={styles.jobLabel}>{l10n("phone.ui.fulfilling-jobname", "Fulfilling · {jobName}", { jobName })}</Text> : null}
          {requestMode ? (
            <View style={styles.capturePanel}>
              <Text style={styles.captureTitle}>{l10n("phone.ui.deliver-to-the-request", "Deliver to the request")}</Text>
              <Text style={styles.captureHint}>
                {l10n("phone.ui.capture-the-place-then-submit", "Capture the place, then submit a link to your artifact.")}
              </Text>
              {showSubmit ? (
                <View style={styles.submitRow}>
                  <TextInput
                    value={artifactUrl}
                    onChangeText={setArtifactUrl}
                    // i18n-ignore: an example address, the same in every language
                    placeholder="https://…/my-capture.mp4"
                    placeholderTextColor="#777"
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    style={styles.submitInput}
                  />
                  <Pressable
                    disabled={submitting}
                    onPress={() => void deliver()}
                    style={[styles.submitBtn, submitting && styles.claimBtnDisabled]}
                  >
                    <Text style={styles.submitBtnText}>{submitting ? "…" : l10n("phone.ui.send", "Send")}</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable style={styles.submitCta} onPress={() => setShowSubmit(true)}>
                  <Text style={styles.submitCtaText}>{l10n("phone.ui.submit-capture", "Submit capture")}</Text>
                </Pressable>
              )}
              {submitMsg ? <Text style={styles.captureHint}>{submitMsg}</Text> : null}
            </View>
          ) : (
            <Text style={styles.instruction}>{instruction}</Text>
          )}
        </View>
      </View>

      {/* Transparent draw-over layer: the agent's `computer_annotate` drawings show on a
          click-through layer over the live camera (never intercepts touches, never occludes the feed). */}
      <PhoneOverlayLayer controller={presence} />

      {/* Present takeover: when the agent presents a scene onto the phone's own screen, this renders
          fullscreen above worker mode (a persistent status pill + hold-to-exit stay visible). It is a
          no-op (renders null) until a `present` arrives, so worker mode is unaffected otherwise. */}
      <PhonePresenceOverlay controller={presence} />

      {/* Remote agents may only propose a call. This user-owned card stays above agent-controlled
          presence output, and its foreground Dial press is the sole path to the OS `tel:` handoff. */}
      <PhoneDialHandoff />

      {/* Remote agents may only propose a message draft. The owner must press Open Messages here,
          then review the OS-owned composer and press Send there; no remote path can send it. */}
      <MessageComposeHandoff />

      {/* Remote agents may only stage a bounded share draft. The owner chooses whether and where to
          share it in the OS-owned sheet; no destination or delivery result returns to the agent. */}
      <ShareHandoff />

      {/* Remote agents may request one bounded file selection. This foreground card is the only path
          to the OS picker; the resulting process-memory grant expires after one read or five minutes. */}
      <FilePickerHandoff />

      {/* A remote agent may request a library photo. The system picker discloses the selection and
          returns only a bounded, metadata-stripped JPEG through a short-lived one-read grant. */}
      <PhotoPickerHandoff />

      {/* A remote agent may request one still, but only this visible foreground shutter can take it. */}
      <CameraCaptureHandoff />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#000" },
  center: { alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  overlay: { flex: 1, justifyContent: "space-between", padding: 16 },
  topRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 8,
  },
  statusGroup: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  controls: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    backgroundColor: "rgba(0,0,0,0.55)",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  iconPill: {
    backgroundColor: "rgba(0,0,0,0.55)",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  pillText: { color: "#fff", fontSize: 13 },
  banner: {
    alignSelf: "center",
    backgroundColor: "rgba(0,0,0,0.7)",
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
  },
  bannerError: { backgroundColor: "rgba(120,20,20,0.8)" },
  bannerText: { color: "#fff", fontSize: 14, fontWeight: "600" },
  bottom: { paddingBottom: 24, gap: 10 },
  jobLabel: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "600",
    textAlign: "center",
    alignSelf: "center",
    overflow: "hidden",
    backgroundColor: "rgba(0,0,0,0.55)",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  instruction: {
    color: "#fff",
    fontSize: 38,
    fontWeight: "800",
    textAlign: "center",
    backgroundColor: "rgba(0,0,0,0.65)",
    paddingVertical: 28,
    borderRadius: 20,
  },
  title: { color: "#fff", fontSize: 18, fontWeight: "700", textAlign: "center" },
  body: { color: "#ccc", fontSize: 15, textAlign: "center" },
  capturePanel: {
    backgroundColor: "rgba(0,0,0,0.7)",
    borderRadius: 20,
    padding: 18,
    gap: 10,
  },
  captureTitle: { color: "#fff", fontSize: 17, fontWeight: "700" },
  captureHint: { color: "#bbb", fontSize: 13 },
  submitRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  submitInput: {
    flex: 1,
    color: "#fff",
    fontSize: 15,
    backgroundColor: "rgba(255,255,255,0.08)",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  submitBtn: {
    backgroundColor: "#fff",
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 999,
  },
  submitBtnText: { color: "#000", fontWeight: "700" },
  submitCta: {
    alignSelf: "flex-start",
    backgroundColor: "#fff",
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 999,
  },
  submitCtaText: { color: "#000", fontWeight: "700", fontSize: 15 },
  claimBtnDisabled: { opacity: 0.5 },
  hint: { color: "#888", fontSize: 13, textAlign: "center" },
  btn: { backgroundColor: "#fff", paddingHorizontal: 20, paddingVertical: 12, borderRadius: 999 },
  btnText: { color: "#000", fontWeight: "700" },
});
