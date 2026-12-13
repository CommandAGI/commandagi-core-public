/**
 * "Rent this phone out" — the marketplace supply screen, and the ONLY mode in this app where someone
 * who is not the owner drives the handset.
 *
 * The three modes on "Make this phone available" all answer to the OWNER'S OWN agent. This one lists
 * the phone on the CommandAGI marketplace: a stranger pays in advance, their agent connects, and it
 * taps and types on this screen. The copy on this page has one job — making that distinction
 * impossible to miss before the switch flips.
 *
 * What a renter can reach is decided in `src/useStandbyHost.ts` (screen + input only; files, mic,
 * camera, sensors, integrations and outputs are all withheld) and that list is repeated on this page
 * so the user reads it before agreeing, not after.
 *
 * Two hard gates before the phone can be listed, both of which fail loudly rather than listing a
 * phone that would take a renter's money and do nothing:
 *   1. Worker onboarding (KYC + a payout entity) — renting out is selling.
 *   2. A live screen grant AND a working control path (Android accessibility, or a paired BLE relay).
 */
import { useKeepAwake } from "expo-keep-awake";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import {
  getAndroidA11ySessionController,
  isAndroidA11yAvailable,
  listAndroidControllableApps,
  makeAndroidA11yControl,
  openA11ySettings,
  type AndroidControllableApp,
} from "../modules/commandagi-a11y";
import { makeNativeScreenBackend } from "../modules/commandagi-sensors";
import { PhoneScreenSessionController } from "@/phoneScreen";
import { connectFirstRelay, getRelay, useRelay } from "@/relayController";
import { useStandbyHost, type StandbyControl } from "@/useStandbyHost";
import { useWorkerStatus } from "@/useWorkerStatus";
import { workerReady } from "@/worker";
import type { RentalState } from "@/rental";
import { l10n } from "@/i18n";

function stateView(state: RentalState, activeRentals: number): { label: string; color: string } {
  switch (state) {
    case "renting":
      return {
        label: l10n("phone.ui.renting-to-count-people", "renting to {count, plural, one {# person} other {# people}}", { count: activeRentals }),
        color: "#7bd88f",
      };
    case "online":
      return { label: l10n("phone.ui.online-waiting-for-a-renter", "online — waiting for a renter"), color: "#7bd88f" };
    case "connecting":
      return { label: l10n("phone.ui.listing", "listing…"), color: "#e3b341" };
    case "error":
      return { label: l10n("phone.ui.error", "error"), color: "#ff6b6b" };
    default:
      return { label: l10n("phone.ui.offline", "offline"), color: "#888" };
  }
}

export default function RentPhone() {
  const router = useRouter();
  const worker = useWorkerStatus();

  // The OWNER-granted screen session. Only a foreground action can open MediaProjection/ReplayKit, so
  // this is the user's grant, held for this screen and handed to renters read-only.
  const [screenSession] = useState(
    () => new PhoneScreenSessionController({ backend: makeNativeScreenBackend() }),
  );
  const [screenSupported, setScreenSupported] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [screenBusy, setScreenBusy] = useState(false);

  // Control paths. Android's AccessibilityService is preferred; a paired BLE relay is the cross-app /
  // iOS route. Without either, a renter would see the screen and be unable to touch it.
  const accessibilitySession = useMemo(
    () => (Platform.OS === "android" ? getAndroidA11ySessionController() : null),
    [],
  );
  const a11yControl = useMemo(
    () => (accessibilitySession ? makeAndroidA11yControl(accessibilitySession) : null),
    [accessibilitySession],
  );
  const [a11yEnabled, setA11yEnabled] = useState(false);
  const [a11yOn, setA11yOn] = useState(
    () => accessibilitySession?.status().sessionEnabled === true,
  );
  // Android's accessibility session is package-scoped by construction — it refuses to start without an
  // allowlist. That is exactly the right shape here: a renter can only touch the apps the OWNER named,
  // so the picker is a safety control, not a settings chore.
  const [controllableApps, setControllableApps] = useState<AndroidControllableApp[]>([]);
  const [selectedPackages, setSelectedPackages] = useState<string[]>([]);
  const [a11yError, setA11yError] = useState<string | null>(null);
  const { connected: relayConnected, info: relayInfo } = useRelay();
  const [relayBusy, setRelayBusy] = useState(false);

  const control: StandbyControl | null = useMemo(() => {
    if (a11yControl && a11yOn) return { input: a11yControl, structure: a11yControl };
    if (relayConnected) return { input: getRelay() };
    return null;
  }, [a11yControl, a11yOn, relayConnected]);

  const standby = useStandbyHost({
    embodimentName: l10n("phone.ui.my-phone", "My phone"),
    screenSession,
    control,
  });

  const listed = standby.state !== "off" && standby.state !== "error";
  useKeepAwake(listed ? "rent-standby" : undefined);

  // Live capability probes so each row tells the truth about THIS phone (and so returning from the
  // Android accessibility settings screen updates without a manual refresh).
  useEffect(() => {
    let alive = true;
    const probe = () => {
      void screenSession.refreshSupport().then((ok) => alive && setScreenSupported(ok));
      void isAndroidA11yAvailable().then((ok) => alive && setA11yEnabled(ok));
      if (accessibilitySession) setA11yOn(accessibilitySession.status().sessionEnabled === true);
      if (Platform.OS === "android" && controllableApps.length === 0)
        void listAndroidControllableApps().then((apps) => alive && setControllableApps(apps));
    };
    probe();
    const id = setInterval(probe, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [accessibilitySession, controllableApps.length, screenSession]);

  useEffect(
    () => screenSession.subscribe(({ captureEnabled }) => setScreenOn(captureEnabled)),
    [screenSession],
  );

  const toggleScreen = useCallback(async () => {
    setScreenBusy(true);
    try {
      if (screenOn) await screenSession.stop();
      else await screenSession.startFromForeground();
    } finally {
      setScreenBusy(false);
    }
  }, [screenOn, screenSession]);

  const startAccessibility = useCallback(async () => {
    if (!accessibilitySession || selectedPackages.length === 0) return;
    setA11yError(null);
    try {
      if (!(await accessibilitySession.startFromForeground(selectedPackages))) {
        const status = await accessibilitySession.refresh();
        setA11yError(
          status.embodimentLocked
            ? l10n("phone.ui.unlock-this-phone-before-starting-control", "Unlock this phone before starting control.")
            : !status.serviceConnected
              ? l10n("phone.ui.commandagi-accessibility-is-not-connected-re", "CommandAGI accessibility is not connected. Re-enable it in Android Settings.")
              : l10n("phone.ui.control-could-not-start-check-accessibility", "Control could not start. Check Accessibility and notification settings."),
        );
      }
    } catch {
      setA11yError(l10n("phone.ui.control-could-not-start-check-accessibility", "Control could not start. Check Accessibility and notification settings."));
    }
    setA11yOn(accessibilitySession.status().sessionEnabled === true);
  }, [accessibilitySession, selectedPackages]);

  const toggleSelectedApp = useCallback((packageName: string) => {
    setSelectedPackages((current) =>
      current.includes(packageName)
        ? current.filter((p) => p !== packageName)
        : current.length < 64
          ? [...current, packageName]
          : current,
    );
  }, []);

  const pairRelay = useCallback(async () => {
    setRelayBusy(true);
    try {
      await connectFirstRelay(6000);
    } catch {
      /* surfaced by the connected state */
    } finally {
      setRelayBusy(false);
    }
  }, []);

  const ready = workerReady(worker.status);
  const canList = ready && screenOn && !!control;
  const view = stateView(standby.state, standby.activeRentals);

  const onToggle = useCallback(
    (next: boolean) => {
      if (next) void standby.start();
      else standby.stop();
    },
    [standby],
  );

  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
      <View style={styles.warn}>
        <Text style={styles.warnTitle}>{l10n("phone.ui.strangers-will-drive-this-phone", "Strangers will drive this phone")}</Text>
        <Text style={styles.warnBody}>
          {l10n("phone.ui.this-is-not-the-same-as", "This is not the same as the other availability modes. Those connect this phone to YOUR agent. This one lists it on the CommandAGI marketplace: somebody you do not know pays for time on it, and their agent taps, types and swipes on this screen while you watch. You are paid for the time they use.")}</Text>
      </View>

      <View style={styles.card}>
        <View style={styles.stateRow}>
          <View style={[styles.dot, { backgroundColor: view.color }]} />
          <Text style={styles.stateLabel}>{view.label}</Text>
        </View>
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>{l10n("phone.ui.available-for-rent", "Available for rent")}</Text>
          <Switch
            value={listed}
            onValueChange={onToggle}
            disabled={!canList && !listed}
            trackColor={{ true: "#7bd88f", false: "#333" }}
            thumbColor="#fff"
          />
        </View>
        {standby.error ? <Text style={styles.error}>{standby.error}</Text> : null}
        <Text style={styles.hint}>
          {l10n("phone.ui.turning-this-off-ends-every-session", "Turning this off ends every session immediately and takes the phone off the market. Leaving this screen does the same.")}</Text>
      </View>

      {/* Gate 1 — worker onboarding. Renting out is selling; payouts need KYC + a payout entity. */}
      {!ready ? (
        <View style={styles.card}>
          <Text style={styles.title}>{l10n("phone.ui.finish-worker-setup", "Finish worker setup")}</Text>
          <Text style={styles.sub}>
            {worker.error ? l10n("phone.ui.we-could-not-read-your-worker", "We could not read your worker status, so renting stays off. Check your connection and try again.") : l10n("phone.ui.renting-this-phone-out-pays-you", "Renting this phone out pays you, so it needs identity verification and a payout account first.")}
          </Text>
          <Pressable style={styles.btn} onPress={() => router.push("/worker-onboarding")}>
            <Text style={styles.btnText}>{l10n("phone.ui.set-up-payouts", "Set up payouts")}</Text>
          </Pressable>
        </View>
      ) : null}

      {/* Gate 2a — the screen a renter sees. */}
      <View style={styles.card}>
        <Text style={styles.title}>
          {screenOn
            ? l10n("phone.ui.screen-sharing-on", "Screen sharing · on")
            : l10n("phone.ui.screen-sharing-off", "Screen sharing · off")}
        </Text>
        <Text style={styles.sub}>
          {l10n("phone.ui.a-renter-sees-this-phone-s", "A renter sees this phone's screen, and only while this is on. Everything visible here is visible to them — close anything private first.")}</Text>
        <Pressable
          style={[styles.btn, screenBusy && styles.btnDisabled]}
          disabled={screenBusy || !screenSupported}
          onPress={() => void toggleScreen()}
        >
          <Text style={styles.btnText}>
            {screenBusy ? l10n("phone.ui.working", "Working…") : screenOn ? l10n("phone.ui.stop-sharing-screen", "Stop sharing screen") : l10n("phone.ui.share-screen", "Share screen")}
          </Text>
        </Pressable>
        {!screenSupported ? (
          <Text style={styles.hint}>{l10n("phone.ui.this-build-cannot-capture-the-screen", "This build cannot capture the screen on this device.")}</Text>
        ) : null}
      </View>

      {/* Gate 2b — the control path a renter drives through. */}
      <View style={styles.card}>
        <Text style={styles.title}>
          {control
            ? l10n("phone.ui.control-ready", "Control · ready")
            : l10n("phone.ui.control-not-set-up", "Control · not set up")}
        </Text>
        <Text style={styles.sub}>
          {l10n("phone.ui.a-renter-needs-a-way-to", "A renter needs a way to actually touch the screen. Without one there is nothing to rent, so the switch above stays locked.")}</Text>
        {Platform.OS === "android" && a11yControl ? (
          a11yEnabled ? (
            <>
              <Text style={styles.scopeTitle}>{l10n("phone.ui.apps-a-renter-may-touch", "Apps a renter may touch")}</Text>
              <View style={styles.appList}>
                {controllableApps.slice(0, 20).map((app) => {
                  const selected = selectedPackages.includes(app.packageName);
                  return (
                    <Pressable
                      key={app.packageName}
                      style={[styles.appRow, selected && styles.appRowSelected]}
                      onPress={() => toggleSelectedApp(app.packageName)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: selected }}
                    >
                      <Text style={styles.appLabel}>{app.label || app.packageName}</Text>
                      <Text style={styles.appChoice}>{selected ? l10n("phone.ui.selected", "Selected") : l10n("phone.ui.select", "Select")}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Pressable
                style={[
                  styles.btn,
                  (a11yOn || selectedPackages.length === 0) && styles.btnDisabled,
                ]}
                disabled={a11yOn || selectedPackages.length === 0}
                onPress={() => void startAccessibility()}
              >
                <Text style={styles.btnText}>
                  {a11yOn ? l10n("phone.ui.accessibility-control-running", "Accessibility control running") : l10n("phone.ui.start-accessibility-control", "Start accessibility control")}
                </Text>
              </Pressable>
              <Text style={styles.hint}>
                {l10n("phone.ui.a-renter-can-only-touch-the", "A renter can only touch the apps you selected, and control ends after 30 minutes or when you tap Stop in the ongoing notification.")}</Text>
              {a11yError ? <Text style={styles.error}>{a11yError}</Text> : null}
            </>
          ) : (
            <>
              <Pressable style={styles.btn} onPress={() => void openA11ySettings()}>
                <Text style={styles.btnText}>{l10n("phone.ui.enable-accessibility-control", "Enable accessibility control")}</Text>
              </Pressable>
              <Text style={styles.hint}>
                {l10n("phone.ui.turn-on-commandagi-in-android-accessibility", "Turn on CommandAGI in Android Accessibility, then come back.")}</Text>
            </>
          )
        ) : null}
        <View style={styles.relayRow}>
          {relayConnected ? (
            <Text style={styles.relayOk}>
              {l10n("phone.ui.relay-connected-name", "Relay connected · {name}", { name: relayInfo?.name ?? l10n("phone.ui.control-relay", "Control relay") })}
            </Text>
          ) : (
            <Pressable onPress={() => void pairRelay()} disabled={relayBusy} hitSlop={8}>
              <Text style={styles.relayLink}>
                {relayBusy ? l10n("phone.ui.scanning", "Scanning…") : l10n("phone.ui.pair-a-control-relay-instead", "Pair a control relay instead")}
              </Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* The boundary, stated to the person taking the risk. Mirrors src/useStandbyHost.ts. */}
      <View style={styles.card}>
        <Text style={styles.title}>{l10n("phone.ui.what-a-renter-can-never-reach", "What a renter can never reach")}</Text>
        <Text style={styles.sub}>
          {l10n("phone.ui.they-get-the-screen-and-the", "They get the screen and the ability to touch it. Nothing else is offered to them: not your files or photos, not your contacts or messages, not the microphone, not the camera, not the depth or motion sensors, not your Health data or any connected account, and no way to run a command or take over your display or speaker.")}</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#0a0a0a" },
  content: { padding: 16, gap: 14 },
  warn: {
    backgroundColor: "#1d1408",
    borderColor: "#5a4110",
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
    gap: 8,
  },
  warnTitle: { color: "#e3b341", fontSize: 17, fontWeight: "700" },
  warnBody: { color: "#d6c9a8", fontSize: 14, lineHeight: 20 },
  card: { backgroundColor: "#161616", borderRadius: 16, padding: 18, gap: 10 },
  title: { color: "#fff", fontSize: 18, fontWeight: "700" },
  sub: { color: "#aaa", fontSize: 14, lineHeight: 20 },
  stateRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 9, height: 9, borderRadius: 999 },
  stateLabel: { color: "#ddd", fontSize: 13, fontWeight: "600" },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  toggleLabel: { color: "#fff", fontSize: 16, fontWeight: "700" },
  btn: {
    backgroundColor: "#fff",
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 999,
    alignItems: "center",
  },
  btnDisabled: { opacity: 0.4 },
  btnText: { color: "#000", fontWeight: "700", fontSize: 15 },
  hint: { color: "#777", fontSize: 12, lineHeight: 17 },
  error: { color: "#ff8a8a", fontSize: 12, lineHeight: 17 },
  scopeTitle: { color: "#ddd", fontSize: 13, fontWeight: "700" },
  appList: { gap: 6 },
  appRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#2a2a2a",
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  appRowSelected: { borderColor: "#7bd88f", backgroundColor: "#122018" },
  appLabel: { color: "#ddd", fontSize: 13, flex: 1 },
  appChoice: { color: "#7bd88f", fontSize: 12, fontWeight: "600" },
  relayRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 2 },
  relayOk: { color: "#7bd88f", fontSize: 12, flexShrink: 1 },
  relayLink: { color: "#fff", fontSize: 13, fontWeight: "600", textDecorationLine: "underline" },
});
