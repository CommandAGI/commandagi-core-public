import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { trackNative } from "../src/diagnostics";
import {
  connectNearbyHardwareFromForeground,
  disconnectNearbyHardware,
  getNearbyHardwareController,
  inspectNearbyHardwareFromForeground,
  nearbyHardwareStatus,
  scanNearbyHardwareFromForeground,
  type NearbyHardwareLocalCandidate,
  type NearbyHardwareLocalCharacteristic,
  type NearbyHardwareStatus,
} from "../modules/commandagi-edge";
import { l10n } from "@/i18n";

const MAX_SELECTED_CHARACTERISTICS = 8;

/**
 * Local BLE selection surface.
 *
 * Candidate ids and GATT UUIDs are intentionally confined to this visible route and the controller.
 * Analytics receives only aggregate counts, while the cloud provider receives opaque capabilities.
 */
export default function NearbyHardware() {
  const router = useRouter();
  const controller = useMemo(() => getNearbyHardwareController(), []);
  const [status, setStatus] = useState<NearbyHardwareStatus | null>(null);
  const [candidates, setCandidates] = useState<NearbyHardwareLocalCandidate[]>([]);
  const [selectedEmbodiment, setSelectedEmbodiment] = useState<NearbyHardwareLocalCandidate | null>(
    null,
  );
  const [characteristics, setCharacteristics] = useState<NearbyHardwareLocalCharacteristic[]>([]);
  const [selectedCharacteristics, setSelectedCharacteristics] = useState<string[]>([]);
  const [busy, setBusy] = useState<"scan" | "inspect" | "connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    if (!controller) return;
    void nearbyHardwareStatus(controller)
      .then(setStatus)
      .catch(() => setStatus(null));
  }, [controller]);

  useFocusEffect(refresh);
  useEffect(refresh, [refresh]);

  const scan = async () => {
    if (!controller || busy) return;
    setBusy("scan");
    setError(null);
    setCandidates([]);
    setSelectedEmbodiment(null);
    setCharacteristics([]);
    setSelectedCharacteristics([]);
    trackNative("nearby_hardware_scan_started");
    try {
      const found = await scanNearbyHardwareFromForeground(controller);
      setCandidates(found);
      trackNative("nearby_hardware_scan_completed", { candidate_count: found.length });
      if (found.length === 0) setError(l10n("phone.ui.no-bluetooth-low-energy-embodiments-were", "No Bluetooth Low Energy embodiments were found nearby."));
    } catch {
      setError(l10n("phone.ui.bluetooth-scanning-could-not-start-check", "Bluetooth scanning could not start. Check Bluetooth permission and try again."));
      trackNative("nearby_hardware_scan_failed");
    } finally {
      setBusy(null);
    }
  };

  const inspect = async (candidate: NearbyHardwareLocalCandidate) => {
    if (!controller || busy) return;
    setBusy("inspect");
    setError(null);
    setSelectedEmbodiment(candidate);
    setCharacteristics([]);
    setSelectedCharacteristics([]);
    trackNative("nearby_hardware_inspection_started");
    try {
      const inspection = await inspectNearbyHardwareFromForeground(
        candidate.embodimentId,
        controller,
      );
      const selectable = inspection.characteristics.filter(
        (characteristic) => characteristic.readable || characteristic.notifiable,
      );
      setCharacteristics(selectable);
      trackNative("nearby_hardware_inspection_completed", {
        characteristic_count: selectable.length,
        readable_count: selectable.filter((item) => item.readable).length,
        notifiable_count: selectable.filter((item) => item.notifiable).length,
      });
      if (selectable.length === 0) {
        setError(l10n("phone.ui.this-embodiment-did-not-expose-a", "This embodiment did not expose a readable or notifiable characteristic."));
      }
    } catch {
      setError(
        l10n("phone.ui.commandagi-could-not-inspect-that-embodiment", "CommandAGI could not inspect that embodiment. It may be unavailable or require setup."),
      );
      trackNative("nearby_hardware_inspection_failed");
    } finally {
      setBusy(null);
    }
  };

  const toggleCharacteristic = (selectionId: string) => {
    setSelectedCharacteristics((current) =>
      current.includes(selectionId)
        ? current.filter((candidate) => candidate !== selectionId)
        : current.length < MAX_SELECTED_CHARACTERISTICS
          ? [...current, selectionId]
          : current,
    );
  };

  const connect = async () => {
    if (!controller || !selectedEmbodiment || selectedCharacteristics.length === 0 || busy) {
      return;
    }
    setBusy("connect");
    setError(null);
    trackNative("nearby_hardware_connect_started", {
      characteristic_count: selectedCharacteristics.length,
    });
    try {
      const next = await connectNearbyHardwareFromForeground(
        selectedEmbodiment.embodimentId,
        selectedCharacteristics,
        controller,
      );
      setStatus(next);
      trackNative("nearby_hardware_connect_completed", {
        capability_count: next.session?.capabilities.length ?? 0,
      });
      setCandidates([]);
      setSelectedEmbodiment(null);
      setCharacteristics([]);
      setSelectedCharacteristics([]);
    } catch {
      setError(l10n("phone.ui.the-read-only-session-could-not", "The read-only session could not start. Re-scan and select the embodiment again."));
      trackNative("nearby_hardware_connect_failed");
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    if (!controller || busy) return;
    setBusy("disconnect");
    setError(null);
    trackNative("nearby_hardware_disconnect_started");
    try {
      setStatus(await disconnectNearbyHardware(controller));
      trackNative("nearby_hardware_disconnect_completed");
    } catch {
      setError(
        l10n("phone.ui.the-session-could-not-be-closed", "The session could not be closed cleanly. Bluetooth access is no longer being used."),
      );
      trackNative("nearby_hardware_disconnect_failed");
      refresh();
    } finally {
      setBusy(null);
    }
  };

  if (!controller) {
    return (
      <View style={[styles.fill, styles.center]}>
        <Text style={styles.title}>{l10n("phone.ui.bluetooth-embodiment-access-is-unavailable", "Bluetooth embodiment access is unavailable")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.this-build-cannot-create-an-owner", "This build cannot create an owner-selected Bluetooth Low Energy session.")}</Text>
      </View>
    );
  }

  if (status?.session) {
    return (
      <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <Text style={styles.eyebrow}>{l10n("phone.ui.read-only-session-active", "Read-only session active")}</Text>
          <Text style={styles.title}>{l10n("phone.ui.nearby-embodiment-connected", "Nearby embodiment connected")}</Text>
          <Text style={styles.body}>
            {l10n("phone.ui.count-selected-characteristics-available", "{count, plural, one {# selected characteristic is} other {# selected characteristics are}} available through opaque capability handles. Embodiment identity and GATT UUIDs stay on this phone.", { count: status.session.capabilities.length })}
          </Text>
          <Text style={styles.disclosure}>
            {l10n("phone.ui.selected-raw-readings-and-notifications-can", "Selected raw readings and notifications can pass through CommandAGI to your configured model provider while this phone is online. The session expires within 30 minutes and does not reconnect or continue in the background.")}</Text>
          <Pressable
            accessibilityRole="button"
            disabled={busy !== null}
            onPress={() => void disconnect()}
            style={[styles.button, styles.secondaryButton, busy && styles.disabled]}
          >
            <Text style={styles.secondaryButtonText}>
              {busy === "disconnect" ? l10n("phone.ui.disconnecting", "Disconnecting…") : l10n("phone.ui.disconnect-embodiment", "Disconnect embodiment")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={busy !== null}
            onPress={() => router.back()}
            style={styles.textButton}
          >
            <Text style={styles.textButtonLabel}>{l10n("phone.ui.done", "Done")}</Text>
          </Pressable>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
      <View style={styles.card}>
        <Text style={styles.eyebrow}>{l10n("phone.ui.owner-selected-bluetooth", "Owner-selected Bluetooth")}</Text>
        <Text style={styles.title}>{l10n("phone.ui.share-readings-from-one-nearby-embodiment", "Share readings from one nearby embodiment")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.scan-locally-choose-one-bluetooth-low", "Scan locally, choose one Bluetooth Low Energy embodiment, then choose up to eight readable or notifiable characteristics. Nearby embodiments and their technical identifiers are never sent to the cloud during discovery.")}</Text>
        <Text style={styles.disclosure}>
          {l10n("phone.ui.for-each-characteristic-you-select-raw", "For each characteristic you select, raw readings and notifications can be sent through CommandAGI to your configured model provider while this phone is online. Raw values can contain sensitive health, location, home, or activity information.")}</Text>
        <Text style={styles.hint}>
          {l10n("phone.ui.this-creates-a-temporary-read-only", "This creates a temporary read-only connection, not OS Bluetooth bonding. It does not remember or automatically reconnect to the embodiment, run in the background, write characteristics, control hardware, or interpret medical data.")}</Text>
      </View>

      <View style={styles.card}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>{l10n("phone.ui.1-choose-an-embodiment", "1. Choose an embodiment")}</Text>
          {busy === "scan" ? <ActivityIndicator color="#fff" /> : null}
        </View>
        <Pressable
          accessibilityRole="button"
          disabled={busy !== null}
          onPress={() => void scan()}
          style={[styles.button, busy && styles.disabled]}
        >
          <Text style={styles.buttonText}>
            {busy === "scan" ? l10n("phone.ui.scanning-nearby", "Scanning nearby…") : l10n("phone.ui.scan-for-nearby-ble-embodiments", "Scan for nearby BLE embodiments")}
          </Text>
        </Pressable>
        {candidates.map((candidate) => {
          const selected = candidate.embodimentId === selectedEmbodiment?.embodimentId;
          return (
            <Pressable
              key={candidate.embodimentId}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              disabled={busy !== null}
              onPress={() => void inspect(candidate)}
              style={[styles.option, selected && styles.optionSelected, busy && styles.disabled]}
            >
              <View style={styles.optionCopy}>
                <Text style={styles.optionTitle}>{candidate.name || l10n("phone.ui.unnamed-ble-embodiment", "Unnamed BLE embodiment")}</Text>
                <Text style={styles.optionMeta}>
                  {candidate.rssi === null
                    ? l10n("phone.ui.local-embodiment-id", "Local embodiment …{id}", { id: candidate.embodimentId.slice(-6) })
                    : l10n("phone.ui.local-embodiment-id-signal", "Local embodiment …{id} · signal {rssi} dBm", { id: candidate.embodimentId.slice(-6), rssi: candidate.rssi })}
                </Text>
              </View>
              <Text style={styles.optionAction}>{selected ? l10n("phone.ui.selected", "Selected") : l10n("phone.ui.inspect", "Inspect")}</Text>
            </Pressable>
          );
        })}
      </View>

      {selectedEmbodiment ? (
        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{l10n("phone.ui.2-choose-readings", "2. Choose readings")}</Text>
            {busy === "inspect" ? <ActivityIndicator color="#fff" /> : null}
          </View>
          <Text style={styles.hint}>
            {l10n("phone.ui.count-of-max-selected-uuids-below", "{count} of {max} selected. UUIDs below are shown only on this phone so you can identify exactly what you are granting.", { count: selectedCharacteristics.length, max: MAX_SELECTED_CHARACTERISTICS })}</Text>
          {characteristics.map((characteristic) => {
            const selected = selectedCharacteristics.includes(characteristic.selectionId);
            const selectionDisabled =
              !selected && selectedCharacteristics.length >= MAX_SELECTED_CHARACTERISTICS;
            return (
              <Pressable
                key={characteristic.selectionId}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: selected, disabled: selectionDisabled }}
                disabled={busy !== null || selectionDisabled}
                onPress={() => toggleCharacteristic(characteristic.selectionId)}
                style={[
                  styles.option,
                  selected && styles.optionSelected,
                  (busy || selectionDisabled) && styles.disabled,
                ]}
              >
                <View style={styles.optionCopy}>
                  <Text style={styles.optionTitle}>
                    {characteristic.readable && characteristic.notifiable ? l10n("phone.ui.readable-live-notifications", "Readable + live notifications") : characteristic.notifiable ? l10n("phone.ui.live-notifications", "Live notifications") : l10n("phone.ui.readable-value", "Readable value")}
                  </Text>
                  <Text style={styles.uuid}>{l10n("phone.ui.service-serviceuuid", "Service {serviceUuid}", { serviceUuid: characteristic.serviceUuid })}</Text>
                  <Text style={styles.uuid}>
                    {l10n("phone.ui.characteristic-characteristicuuid", "Characteristic {characteristicUuid}", { characteristicUuid: characteristic.characteristicUuid })}
                  </Text>
                </View>
                <Text style={styles.optionAction}>{selected ? l10n("phone.ui.selected", "Selected") : l10n("phone.ui.select", "Select")}</Text>
              </Pressable>
            );
          })}
          <Pressable
            accessibilityRole="button"
            accessibilityHint={l10n("phone.ui.starts-a-temporary-read-only-session", "Starts a temporary read-only session for only the selected characteristics.")}
            disabled={busy !== null || selectedCharacteristics.length === 0}
            onPress={() => void connect()}
            style={[
              styles.button,
              (busy || selectedCharacteristics.length === 0) && styles.disabled,
            ]}
          >
            <Text style={styles.buttonText}>
              {busy === "connect" ? l10n("phone.ui.connecting", "Connecting…") : selectedCharacteristics.length
                  ? l10n("phone.ui.connect-and-share-count-readings", "Connect and share {count, plural, one {# reading} other {# readings}}", { count: selectedCharacteristics.length })
                  : l10n("phone.ui.connect-and-share-selected-readings", "Connect and share selected readings")}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {error ? <Text style={styles.error}>{error}</Text> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#0a0a0a" },
  center: { alignItems: "center", justifyContent: "center", padding: 24, gap: 10 },
  content: { padding: 16, gap: 14 },
  card: { backgroundColor: "#151515", borderRadius: 16, padding: 18, gap: 12 },
  eyebrow: {
    color: "#8d8d94",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  title: { color: "#fff", fontSize: 20, fontWeight: "700" },
  sectionTitle: { color: "#fff", fontSize: 16, fontWeight: "700" },
  body: { color: "#b5b5bc", fontSize: 14, lineHeight: 20 },
  disclosure: {
    color: "#dddde2",
    fontSize: 14,
    lineHeight: 20,
    borderStartWidth: 2,
    borderStartColor: "#777",
    paddingStart: 12,
  },
  hint: { color: "#85858d", fontSize: 12, lineHeight: 18 },
  sectionHeader: {
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  button: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
    backgroundColor: "#fff",
    paddingHorizontal: 18,
    paddingVertical: 12,
  },
  buttonText: { color: "#000", fontSize: 14, fontWeight: "700" },
  secondaryButton: { backgroundColor: "transparent", borderWidth: 1, borderColor: "#3a3a3f" },
  secondaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  textButton: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  textButtonLabel: { color: "#b9b9c0", fontSize: 14, fontWeight: "600" },
  option: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderWidth: 1,
    borderColor: "#2d2d32",
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 11,
  },
  optionSelected: { borderColor: "#888", backgroundColor: "#222226" },
  optionCopy: { flex: 1, gap: 3 },
  optionTitle: { color: "#f1f1f3", fontSize: 14, fontWeight: "600" },
  optionMeta: { color: "#818188", fontSize: 11 },
  optionAction: { color: "#d2d2d8", fontSize: 12, fontWeight: "700" },
  uuid: { color: "#86868d", fontFamily: "monospace", fontSize: 10 },
  error: { color: "#ff8989", fontSize: 13, lineHeight: 18 },
  disabled: { opacity: 0.5 },
});
