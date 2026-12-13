import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  dismissPendingPhotoPickProposal,
  getPendingPhotoPickProposal,
  mobilePhotoPickerStatus,
  openPendingPhotoPickerFromForeground,
  subscribePendingPhotoPickProposal,
  type PendingPhotoPickProposal,
} from "../modules/commandagi-edge";
import { trackNative } from "./diagnostics";
import { l10n } from "./i18n";

/** Foreground owner confirmation for a bounded, single-use system photo picker. */
export function PhotoPickerHandoff() {
  const [proposal, setProposal] = useState<PendingPhotoPickProposal | null>(() =>
    getPendingPhotoPickProposal(),
  );
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openingRef = useRef(false);

  useEffect(() => subscribePendingPhotoPickProposal(setProposal), []);
  useEffect(() => {
    openingRef.current = false;
    setOpening(false);
    setError(null);
    if (proposal?.id) trackNative("photo_picker_handoff_shown");
  }, [proposal?.id]);

  if (!proposal) return null;

  const choosePhoto = async () => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError(null);
    trackNative("photo_picker_open_started");
    try {
      await openPendingPhotoPickerFromForeground(proposal.id);
      trackNative(
        mobilePhotoPickerStatus().grant ? "photo_picker_selected" : "photo_picker_cancelled",
      );
    } catch {
      trackNative("photo_picker_open_failed");
      setError(l10n("phone.ui.couldn-t-open-or-read-that-2", "Couldn’t open or read that photo."));
      openingRef.current = false;
      setOpening(false);
    }
  };

  return (
    <View style={styles.positioner} pointerEvents="box-none">
      <View style={styles.card} accessibilityLiveRegion="assertive">
        <Text style={styles.eyebrow}>{l10n("phone.ui.photo-requested", "Photo requested")}</Text>
        <Text style={styles.title}>{l10n("phone.ui.choose-one-photo", "Choose one photo")}</Text>
        <Text style={styles.disclosure}>
          {l10n("phone.ui.the-system-picker-is-controlled-by-2", "The system picker is controlled by you. CommandAGI receives only the still you select, normalized to a JPEG under 512 KB, and can read it once for five minutes. It cannot browse your library or receive a path, provider URI, EXIF data, or location metadata.")}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.dismiss-photo-request", "Dismiss photo request")}
            disabled={opening}
            onPress={() => {
              trackNative("photo_picker_handoff_dismissed");
              dismissPendingPhotoPickProposal(proposal.id);
            }}
            style={[styles.button, styles.dismiss, opening && styles.disabled]}
          >
            <Text style={styles.dismissText}>{l10n("phone.ui.dismiss", "Dismiss")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.choose-one-photo-in-the-system", "Choose one photo in the system picker")}
            accessibilityHint={l10n("phone.ui.only-the-photo-you-select-can", "Only the photo you select can be read once.")}
            disabled={opening}
            onPress={() => void choosePhoto()}
            style={[styles.button, styles.choose, opening && styles.disabled]}
          >
            <Text style={styles.chooseText}>{opening ? l10n("phone.ui.opening", "Opening…") : l10n("phone.ui.choose-photo", "Choose Photo")}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  positioner: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1003,
    elevation: 1003,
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
    shadowColor: "#000",
    shadowOpacity: 0.4,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
  },
  eyebrow: {
    color: "#a9a9b2",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.7,
    textTransform: "uppercase",
  },
  title: { color: "#fff", fontSize: 19, fontWeight: "700" },
  disclosure: { color: "#d7d7dd", fontSize: 14, lineHeight: 20 },
  error: { color: "#ff8d8d", fontSize: 13 },
  actions: { flexDirection: "row", gap: 10, marginTop: 8 },
  button: { alignItems: "center", borderRadius: 999, paddingVertical: 12 },
  dismiss: { flex: 0.8, backgroundColor: "#303036" },
  choose: { flex: 1.4, backgroundColor: "#70d98a" },
  disabled: { opacity: 0.55 },
  dismissText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  chooseText: { color: "#07150b", fontSize: 15, fontWeight: "800" },
});
