/**
 * "Make this phone available" — the mode chooser for putting a phone online as a CommandAGI embodiment.
 *
 * One phone, three ways to make it available to the agent system (the affordance is the same wire either
 * way — see docs/architecture/economy/WORKER_MODE.md + useRobotHost):
 *
 *   1. Control my embodiment   — the agent EXECUTES actions on the phone itself. On Android that's the
 *                            on-embodiment AccessibilityService (taps/swipes + the a11y/UI tree published
 *                            alongside the screen pixels). Cross-app / games / iOS need a paired BLE
 *                            control relay (packages/domain/core → kind "relay"). Routes to /robot?control=1.
 *   2. Human worker mode   — the phone streams its camera and shows the agent's actions as on-screen
 *                            instructions for a person to perform. Routes to /robot.
 *   3. Draw on external     — go online and let the agent present / draw onto a plugged-in external
 *      display              display (HDMI/AirPlay) via the phone (commandagi-display). Routes to /robot.
 *
 * A fourth card is NOT one of those three, and is styled apart for that reason:
 *
 *   4. Rent this phone out — list the phone on the marketplace, where a paying STRANGER's agent drives
 *                            it (src/rental.ts + src/useStandbyHost.ts, host-core's StandbyLoop —
 *                            the same runtime the desktop daemon's rental standby uses). Routes to
 *                            /rent, which owns the gates and the withheld-capability disclosure.
 *
 * These modes are also reachable elsewhere (Settings, the web bridge); this screen is the consumer-facing
 * front door. Everything short of on-embodiment Android control also works today; on-embodiment control degrades to
 * human-surfacing until the native a11y service (Android) or a control relay is present.
 */
import { useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import {
  getAndroidA11ySessionController,
  getNativeModule as getA11yModule,
  isAndroidA11yAvailable,
  listAndroidControllableApps,
  openA11yNotificationSettings,
  openA11ySettings,
  type AndroidControllableApp,
} from "../modules/commandagi-a11y";
import { listExternalDisplays } from "../modules/commandagi-display";
import { connectFirstRelay, disconnectRelay, useRelay } from "@/relayController";
import { l10n } from "@/i18n";

export default function MakeAvailable() {
  const router = useRouter();
  // Live capability probes so each card tells the truth about THIS embodiment.
  const [a11yLinked] = useState(() => !!getA11yModule());
  const [a11yEnabled, setA11yEnabled] = useState(false);
  const [controllableApps, setControllableApps] = useState<AndroidControllableApp[]>([]);
  const [selectedPackages, setSelectedPackages] = useState<string[]>([]);
  const [appSearch, setAppSearch] = useState("");
  const [controlBusy, setControlBusy] = useState(false);
  const [controlError, setControlError] = useState<string | null>(null);
  const [externalDisplays, setExternalDisplays] = useState(0);
  const { info: relayInfo, connected: relayConnected } = useRelay();
  const [relayBusy, setRelayBusy] = useState(false);

  const onConnectRelay = async () => {
    setRelayBusy(true);
    try {
      await connectFirstRelay(6000);
    } catch {
      /* surfaced via the (dis)connected state */
    } finally {
      setRelayBusy(false);
    }
  };

  useEffect(() => {
    let alive = true;
    const probe = () => {
      void isAndroidA11yAvailable().then((ok) => alive && setA11yEnabled(ok));
      if (Platform.OS === "android" && a11yLinked && controllableApps.length === 0) {
        void listAndroidControllableApps().then((apps) => alive && setControllableApps(apps));
      }
      void listExternalDisplays()
        .then((d) => alive && setExternalDisplays(d.length))
        .catch(() => {});
    };
    probe();
    // Re-probe on focus-ish cadence so returning from the a11y settings screen updates the card.
    const id = setInterval(probe, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [a11yLinked, controllableApps.length]);

  const startAccessibilityControl = async () => {
    const session = getAndroidA11ySessionController();
    if (!session || selectedPackages.length === 0) return;
    setControlBusy(true);
    setControlError(null);
    try {
      const permission = await Notifications.getPermissionsAsync();
      const notifications = permission.granted
        ? permission
        : await Notifications.requestPermissionsAsync();
      if (!notifications.granted) {
        setControlError(
          l10n("phone.ui.control-needs-an-ongoing-notification-with", "Control needs an ongoing notification with Stop. Enable notifications, then try again."),
        );
        return;
      }
      if (!(await session.startFromForeground(selectedPackages))) {
        const status = await session.refresh();
        setControlError(
          status.embodimentLocked
            ? l10n("phone.ui.unlock-this-embodiment-before-starting-control", "Unlock this embodiment before starting control.")
            : !status.serviceConnected
              ? l10n("phone.ui.commandagi-accessibility-is-not-connected-re", "CommandAGI accessibility is not connected. Re-enable it in Android Settings.")
              : l10n("phone.ui.control-could-not-start-check-accessibility", "Control could not start. Check Accessibility and notification settings."),
        );
        return;
      }
      router.push("/robot?control=1");
    } catch {
      setControlError(l10n("phone.ui.control-could-not-start-check-accessibility", "Control could not start. Check Accessibility and notification settings."));
    } finally {
      setControlBusy(false);
    }
  };

  const toggleSelectedApp = (packageName: string) => {
    setSelectedPackages((current) =>
      current.includes(packageName)
        ? current.filter((candidate) => candidate !== packageName)
        : current.length < 64
          ? [...current, packageName]
          : current,
    );
  };

  const androidControl = Platform.OS === "android";

  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
      <Text style={styles.intro}>
        {l10n("phone.ui.put-this-phone-online-and-choose", "Put this phone online and choose how the agent can use it. You can switch modes anytime.")}</Text>

      {/* 1 — Control my embodiment */}
      <View style={styles.card}>
        <Text style={styles.title}>{l10n("phone.ui.control-my-embodiment", "Control my embodiment")}</Text>
        <Text style={styles.sub}>
          {l10n("phone.ui.let-an-agent-tap-type-and", "Let an agent tap, type, and swipe on this phone — and read its screen as both pixels and a structured UI tree.")}</Text>
        {androidControl && a11yLinked && !a11yEnabled ? (
          <>
            <Pressable style={styles.btn} onPress={() => void openA11ySettings()}>
              <Text style={styles.btnText}>{l10n("phone.ui.enable-accessibility-control", "Enable accessibility control")}</Text>
            </Pressable>
            <Text style={styles.hint}>
              {l10n("phone.ui.turn-on-commandagi-in-accessibility-then", "Turn on “CommandAGI” in Accessibility, then come back — on-embodiment control needs it.")}</Text>
          </>
        ) : (
          <>
            {androidControl && a11yEnabled ? (
              <>
                <Text style={styles.scopeTitle}>{l10n("phone.ui.choose-apps-for-this-30-minute", "Choose apps for this 30-minute session")}</Text>
                <TextInput
                  value={appSearch}
                  onChangeText={setAppSearch}
                  placeholder={l10n("phone.ui.search-installed-apps", "Search installed apps")}
                  placeholderTextColor="#666"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.search}
                />
                <View style={styles.appList}>
                  {controllableApps
                    .filter((app) => {
                      const query = appSearch.trim().toLowerCase();
                      return (
                        !query ||
                        app.label.toLowerCase().includes(query) ||
                        app.packageName.toLowerCase().includes(query)
                      );
                    })
                    .slice(0, 20)
                    .map((app) => {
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
                    (selectedPackages.length === 0 || controlBusy) && styles.btnDisabled,
                  ]}
                  disabled={selectedPackages.length === 0 || controlBusy}
                  onPress={() => void startAccessibilityControl()}
                >
                  <Text style={styles.btnText}>
                    {controlBusy ? l10n("phone.ui.starting", "Starting…") : selectedPackages.length
                        ? l10n("phone.ui.go-online-control-count-apps", "Go online — control {count, plural, one {# app} other {# apps}}", { count: selectedPackages.length })
                        : l10n("phone.ui.go-online-control-selected-apps", "Go online — control selected apps")}
                  </Text>
                </Pressable>
                <Text style={styles.hint}>
                  {l10n("phone.ui.android-permission-remains-in-settings-but", "Android permission remains in Settings, but CommandAGI control ends after 30 minutes, when you leave, or when you tap Stop in the ongoing notification.")}</Text>
                {controlError ? (
                  <>
                    <Text style={styles.controlError}>{controlError}</Text>
                    <Pressable onPress={() => void openA11yNotificationSettings()}>
                      <Text style={styles.relayLink}>{l10n("phone.ui.open-notification-settings", "Open notification settings")}</Text>
                    </Pressable>
                  </>
                ) : null}
              </>
            ) : (
              <>
                <Pressable style={styles.btn} onPress={() => router.push("/robot?control=1")}>
                  <Text style={styles.btnText}>{l10n("phone.ui.go-online-controllable", "Go online — controllable")}</Text>
                </Pressable>
                <Text style={styles.hint}>
                  {l10n("phone.ui.cross-app-control-on-ios-or", "Cross-app control on iOS or without Android accessibility uses a CommandAGI control relay; without it, actions are shown for you to perform.")}</Text>
              </>
            )}
          </>
        )}
        {/* Control relay — the cross-app / iOS pointer. Optional; pairs over Bluetooth. */}
        <View style={styles.relayRow}>
          {relayConnected ? (
            <>
              <Text style={styles.relayOk}>
                {l10n("phone.ui.relay-connected-name", "Relay connected · {name}", { name: relayInfo?.name ?? l10n("phone.ui.control-relay", "Control relay") })}
              </Text>
              <Pressable onPress={() => void disconnectRelay()} hitSlop={8}>
                <Text style={styles.relayLink}>{l10n("phone.ui.disconnect", "Disconnect")}</Text>
              </Pressable>
            </>
          ) : (
            <Pressable onPress={() => void onConnectRelay()} disabled={relayBusy} hitSlop={8}>
              <Text style={styles.relayLink}>
                {relayBusy ? l10n("phone.ui.scanning", "Scanning…") : l10n("phone.ui.connect-a-control-relay", "Connect a control relay")}
              </Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* 2 — Human worker mode */}
      <View style={styles.card}>
        <Text style={styles.title}>{l10n("phone.ui.human-worker-mode", "Human worker mode")}</Text>
        <Text style={styles.sub}>
          {l10n("phone.ui.stream-your-camera-and-follow-the", "Stream your camera and follow the agent’s on-screen instructions yourself — earn by doing real-world tasks.")}</Text>
        <Pressable style={styles.btn} onPress={() => router.push("/robot")}>
          <Text style={styles.btnText}>{l10n("phone.ui.go-online-worker", "Go online — worker")}</Text>
        </Pressable>
      </View>

      {/* 3 — Draw on external display */}
      <View style={styles.card}>
        <Text style={styles.title}>{l10n("phone.ui.draw-on-external-display", "Draw on external display")}</Text>
        <Text style={styles.sub}>
          {l10n("phone.ui.let-the-agent-present-and-draw", "Let the agent present and draw onto a screen plugged into this phone (HDMI / AirPlay).")}</Text>
        <Pressable style={styles.btn} onPress={() => router.push("/robot?mode=display")}>
          <Text style={styles.btnText}>{l10n("phone.ui.go-online-display", "Go online — display")}</Text>
        </Pressable>
        <Text style={styles.hint}>
          {externalDisplays > 0 ? l10n("phone.ui.count-external-displays-detected", "{count, plural, one {# external display} other {# external displays}} detected.", { count: externalDisplays }) : l10n("phone.ui.connect-an-external-display-to-use", "Connect an external display to use this mode.")}
        </Text>
      </View>

      {/* 4 — Rent this phone out. The odd one out, and marked as such: the three modes above answer to
          the owner's OWN agent, this one puts the phone on the marketplace for strangers to drive for
          money. It gets its own screen because listing it has real gates (worker payouts, a screen
          grant, a control path) and a boundary the user must read before agreeing to it. */}
      <View style={[styles.card, styles.rentCard]}>
        <Text style={styles.title}>{l10n("phone.ui.rent-this-phone-out", "Rent this phone out")}</Text>
        <Text style={styles.sub}>
          {l10n("phone.ui.put-this-phone-on-the-commandagi", "Put this phone on the CommandAGI marketplace and get paid for the time strangers use it. Unlike the modes above, the person driving is not you and not your agent — they see this screen and tap on it. Your files, photos, contacts, mic and camera are never offered.")}</Text>
        <Pressable style={styles.btn} onPress={() => router.push("/rent")}>
          <Text style={styles.btnText}>{l10n("phone.ui.set-up-renting", "Set up renting")}</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#0a0a0a" },
  content: { padding: 16, gap: 14 },
  intro: { color: "#ccc", fontSize: 15, lineHeight: 21 },
  card: { backgroundColor: "#161616", borderRadius: 16, padding: 18, gap: 10 },
  // The marketplace card is visually separated from the three own-account modes on purpose.
  rentCard: { borderWidth: 1, borderColor: "#5a4110", backgroundColor: "#151008" },
  title: { color: "#fff", fontSize: 18, fontWeight: "700" },
  sub: { color: "#aaa", fontSize: 14, lineHeight: 20 },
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
  scopeTitle: { color: "#ddd", fontSize: 13, fontWeight: "700" },
  search: {
    color: "#fff",
    backgroundColor: "#0d0d0d",
    borderColor: "#333",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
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
  controlError: { color: "#ff8a8a", fontSize: 12, lineHeight: 17 },
  relayRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    marginTop: 2,
  },
  relayOk: { color: "#7bd88f", fontSize: 12, flexShrink: 1 },
  relayLink: { color: "#fff", fontSize: 13, fontWeight: "600", textDecorationLine: "underline" },
});
