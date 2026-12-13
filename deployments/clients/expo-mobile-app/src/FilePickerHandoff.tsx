import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  dismissPendingDocumentPickProposal,
  getPendingDocumentPickProposal,
  mobileDocumentPickerStatus,
  openPendingDocumentPickerFromForeground,
  subscribePendingDocumentPickProposal,
  type PendingDocumentPickProposal,
} from "../modules/commandagi-edge";
import { trackNative } from "./diagnostics";
import { l10n } from "./i18n";

/** Foreground owner confirmation for a bounded, single-use system document picker. */
export function FilePickerHandoff() {
  const [proposal, setProposal] = useState<PendingDocumentPickProposal | null>(() =>
    getPendingDocumentPickProposal(),
  );
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openingRef = useRef(false);

  useEffect(() => subscribePendingDocumentPickProposal(setProposal), []);
  useEffect(() => {
    openingRef.current = false;
    setOpening(false);
    setError(null);
    if (proposal?.id) trackNative("file_picker_handoff_shown");
  }, [proposal?.id]);

  if (!proposal) return null;

  const chooseFile = async () => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError(null);
    trackNative("file_picker_open_started");
    try {
      await openPendingDocumentPickerFromForeground(proposal.id);
      // The proposal is cleared whether the OS picker was cancelled or a file was selected. Only
      // this content-free distinction is recorded; file names/types/sizes never enter analytics.
      trackNative(
        mobileDocumentPickerStatus().grant ? "file_picker_selected" : "file_picker_cancelled",
      );
    } catch {
      trackNative("file_picker_open_failed");
      setError(l10n("phone.ui.couldn-t-open-or-read-that", "Couldn’t open or read that file."));
      openingRef.current = false;
      setOpening(false);
    }
  };

  return (
    <View style={styles.positioner} pointerEvents="box-none">
      <View style={styles.card} accessibilityLiveRegion="assertive">
        <Text style={styles.eyebrow}>{l10n("phone.ui.file-requested", "File requested")}</Text>
        <Text style={styles.title}>{l10n("phone.ui.choose-one-file", "Choose one file")}</Text>
        <Text style={styles.disclosure}>
          {l10n("phone.ui.the-system-picker-is-controlled-by", "The system picker is controlled by you. CommandAGI can read only the file you select, once, for five minutes. Files over 512 KB, folders, paths, and background searches are not available.")}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.dismiss-file-request", "Dismiss file request")}
            disabled={opening}
            onPress={() => {
              trackNative("file_picker_handoff_dismissed");
              dismissPendingDocumentPickProposal(proposal.id);
            }}
            style={[styles.button, styles.dismiss, opening && styles.disabled]}
          >
            <Text style={styles.dismissText}>{l10n("phone.ui.dismiss", "Dismiss")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.choose-one-file-in-the-system", "Choose one file in the system picker")}
            accessibilityHint={l10n("phone.ui.only-the-file-you-select-can", "Only the file you select can be read once.")}
            disabled={opening}
            onPress={() => void chooseFile()}
            style={[styles.button, styles.choose, opening && styles.disabled]}
          >
            <Text style={styles.chooseText}>{opening ? l10n("phone.ui.opening", "Opening…") : l10n("phone.ui.choose-file", "Choose File")}</Text>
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
