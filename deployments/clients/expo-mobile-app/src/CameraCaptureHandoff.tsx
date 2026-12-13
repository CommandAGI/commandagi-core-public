import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  capturePendingPhotoFromForeground,
  dismissPendingCameraCaptureProposal,
  getPendingCameraCaptureProposal,
  subscribePendingCameraCaptureProposal,
  type PendingCameraCaptureProposal,
} from "../modules/commandagi-edge";
import { trackNative } from "./diagnostics";
import { l10n } from "./i18n";

export function CameraCaptureHandoff() {
  const [proposal, setProposal] = useState<PendingCameraCaptureProposal | null>(() =>
    getPendingCameraCaptureProposal(),
  );
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  useEffect(() => subscribePendingCameraCaptureProposal(setProposal), []);
  useEffect(() => {
    busy.current = false;
    setCapturing(false);
    setError(null);
    if (proposal?.id) trackNative("camera_capture_handoff_shown");
  }, [proposal?.id]);
  if (!proposal) return null;

  const capture = async () => {
    if (busy.current) return;
    busy.current = true;
    setCapturing(true);
    setError(null);
    trackNative("camera_capture_started");
    try {
      await capturePendingPhotoFromForeground(proposal.id);
      trackNative("camera_capture_completed");
    } catch {
      trackNative("camera_capture_failed");
      setError(l10n("phone.ui.couldn-t-capture-a-bounded-photo", "Couldn’t capture a bounded photo. Try again with a simpler scene."));
      busy.current = false;
      setCapturing(false);
    }
  };

  return (
    <View style={styles.positioner} pointerEvents="box-none">
      <View style={styles.card} accessibilityLiveRegion="assertive">
        <Text style={styles.eyebrow}>{l10n("phone.ui.photo-requested", "Photo requested")}</Text>
        <Text style={styles.title}>{l10n("phone.ui.capture-this-view", "Capture this view?")}</Text>
        <Text style={styles.disclosure}>
          {l10n("phone.ui.your-tap-takes-one-photo-from", "Your tap takes one photo from the camera visible behind this card. It can be read once for five minutes. No photo library, location, EXIF, path, or background capture is included.")}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            disabled={capturing}
            onPress={() => {
              trackNative("camera_capture_dismissed");
              dismissPendingCameraCaptureProposal(proposal.id);
            }}
            style={[styles.button, styles.dismiss, capturing && styles.disabled]}
          >
            <Text style={styles.dismissText}>{l10n("phone.ui.dismiss", "Dismiss")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.capture-one-photo-from-the-visible", "Capture one photo from the visible camera")}
            disabled={capturing}
            onPress={() => void capture()}
            style={[styles.button, styles.capture, capturing && styles.disabled]}
          >
            <Text style={styles.captureText}>{capturing ? l10n("phone.ui.capturing", "Capturing…") : l10n("phone.ui.capture-photo", "Capture Photo")}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  positioner: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1004,
    elevation: 1004,
    alignItems: "center",
    justifyContent: "flex-start",
    paddingHorizontal: 16,
    paddingTop: 88,
  },
  card: {
    width: "100%",
    maxWidth: 420,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.2)",
    backgroundColor: "rgba(16,16,18,0.97)",
    padding: 18,
    gap: 8,
  },
  eyebrow: { color: "#a9a9b2", fontSize: 12, fontWeight: "700", textTransform: "uppercase" },
  title: { color: "#fff", fontSize: 19, fontWeight: "700" },
  disclosure: { color: "#d7d7dd", fontSize: 14, lineHeight: 20 },
  error: { color: "#ff8d8d", fontSize: 13 },
  actions: { flexDirection: "row", gap: 10, marginTop: 8 },
  button: { alignItems: "center", borderRadius: 999, paddingVertical: 12 },
  dismiss: { flex: 0.8, backgroundColor: "#303036" },
  capture: { flex: 1.4, backgroundColor: "#70d98a" },
  disabled: { opacity: 0.55 },
  dismissText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  captureText: { color: "#07150b", fontSize: 15, fontWeight: "800" },
});
