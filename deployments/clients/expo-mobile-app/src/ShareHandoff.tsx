import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  dismissPendingShareProposal,
  getPendingShareProposal,
  openPendingShareFromForeground,
  subscribePendingShareProposal,
  type PendingShareProposal,
} from "../modules/commandagi-edge";
import { trackNative } from "./diagnostics";
import { l10n } from "./i18n";

/** Owner-controlled confirmation surface for a destination-neutral system share sheet. */
export function ShareHandoff() {
  const [proposal, setProposal] = useState<PendingShareProposal | null>(() =>
    getPendingShareProposal(),
  );
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openingRef = useRef(false);

  useEffect(() => subscribePendingShareProposal(setProposal), []);
  useEffect(() => {
    openingRef.current = false;
    setOpening(false);
    setError(null);
    if (proposal?.id) trackNative("share_handoff_shown");
  }, [proposal?.id]);

  if (!proposal) return null;

  const openShareSheet = async () => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError(null);
    trackNative("share_sheet_open_started");
    try {
      await openPendingShareFromForeground(proposal.id);
      // This only means the OS-owned sheet opened and returned. Its result is deliberately discarded.
      trackNative("share_sheet_opened");
    } catch {
      trackNative("share_sheet_open_failed");
      setError(l10n("phone.ui.couldn-t-open-the-system-share", "Couldn’t open the system share sheet."));
      openingRef.current = false;
      setOpening(false);
    }
  };

  return (
    <View style={styles.positioner} pointerEvents="box-none">
      <View style={styles.card} accessibilityLiveRegion="assertive">
        <Text style={styles.eyebrow}>{l10n("phone.ui.share-suggested", "Share suggested")}</Text>
        <Text style={styles.title} numberOfLines={2}>
          {proposal.title}
        </Text>
        <Text style={styles.textPreview} numberOfLines={8} selectable>
          {proposal.text}
        </Text>
        {proposal.url ? (
          <Text style={styles.urlPreview} numberOfLines={3} selectable>
            {proposal.url}
          </Text>
        ) : null}
        <Text style={styles.disclosure}>
          {proposal.integration === "whatsapp-consumer" ? l10n("phone.ui.you-choose-the-app-in-the", "You choose the app in the system share sheet. WhatsApp is not targeted or guaranteed, and CommandAGI does not learn whether you select it or complete a share.") : l10n("phone.ui.you-choose-the-destination-in-the", "You choose the destination in the system share sheet. CommandAGI does not learn which app you choose or whether you complete the share.")}
        </Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.dismiss-suggested-share-title", "Dismiss suggested share: {title}", { title: proposal.title })}
            disabled={opening}
            onPress={() => {
              trackNative("share_handoff_dismissed");
              dismissPendingShareProposal(proposal.id);
            }}
            style={[styles.button, styles.dismiss, opening && styles.disabled]}
          >
            <Text style={styles.dismissText}>{l10n("phone.ui.dismiss", "Dismiss")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.open-system-share-sheet-for-title", "Open system share sheet for {title}", { title: proposal.title })}
            accessibilityHint={l10n("phone.ui.you-choose-the-destination-in-the-2", "You choose the destination in the system-owned sheet.")}
            disabled={opening}
            onPress={() => void openShareSheet()}
            style={[styles.button, styles.open, opening && styles.disabled]}
          >
            <Text style={styles.openText}>{opening ? l10n("phone.ui.opening", "Opening…") : l10n("phone.ui.open-share-sheet", "Open Share Sheet")}</Text>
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
    zIndex: 1002,
    elevation: 1002,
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
    gap: 6,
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
  textPreview: {
    color: "#fff",
    backgroundColor: "#252529",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 21,
    marginTop: 3,
  },
  urlPreview: { color: "#d7d7dd", fontSize: 13, lineHeight: 18 },
  disclosure: { color: "#a9a9b2", fontSize: 12, lineHeight: 17, marginTop: 3 },
  error: { color: "#ff8d8d", fontSize: 13, marginTop: 3 },
  actions: { flexDirection: "row", gap: 10, marginTop: 10 },
  button: { alignItems: "center", borderRadius: 999, paddingVertical: 12 },
  dismiss: { flex: 0.8, backgroundColor: "#303036" },
  open: { flex: 1.4, backgroundColor: "#70d98a" },
  disabled: { opacity: 0.55 },
  dismissText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  openText: { color: "#07150b", fontSize: 15, fontWeight: "800" },
});
