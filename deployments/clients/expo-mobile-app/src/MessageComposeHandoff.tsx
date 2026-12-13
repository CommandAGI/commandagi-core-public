import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  dismissPendingMessageComposeProposal,
  getPendingMessageComposeProposal,
  openPendingMessageComposeFromForeground,
  subscribePendingMessageComposeProposal,
  type PendingMessageComposeProposal,
} from "../modules/commandagi-edge";
import { trackNative } from "./diagnostics";
import { l10n } from "./i18n";

/** User-owned confirmation surface for a remote draft proposed to the OS Messages composer. */
export function MessageComposeHandoff() {
  const [proposal, setProposal] = useState<PendingMessageComposeProposal | null>(() =>
    getPendingMessageComposeProposal(),
  );
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openingRef = useRef(false);

  useEffect(() => subscribePendingMessageComposeProposal(setProposal), []);
  useEffect(() => {
    openingRef.current = false;
    setOpening(false);
    setError(null);
    if (proposal?.id) trackNative("message_compose_handoff_shown");
  }, [proposal?.id]);

  if (!proposal) return null;

  const openMessages = async () => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpening(true);
    setError(null);
    trackNative("message_compose_open_started");
    try {
      await openPendingMessageComposeFromForeground(proposal.id);
      trackNative("message_compose_opened");
    } catch {
      trackNative("message_compose_open_failed");
      setError(l10n("phone.ui.couldn-t-open-the-system-messages", "Couldn’t open the system Messages composer."));
      openingRef.current = false;
      setOpening(false);
    }
  };

  return (
    <View style={styles.positioner} pointerEvents="box-none">
      <View style={styles.card} accessibilityLiveRegion="assertive">
        <Text style={styles.eyebrow}>{l10n("phone.ui.message-suggested", "Message suggested")}</Text>
        <Text style={styles.label} numberOfLines={2}>
          {proposal.label}
        </Text>
        <Text style={styles.recipient} selectable>
          {proposal.recipient}
        </Text>
        <Text style={styles.body} numberOfLines={6} selectable>
          {proposal.body}
        </Text>
        <Text style={styles.disclosure}>
          {l10n("phone.ui.messages-will-open-with-this-draft", "Messages will open with this draft. Review it and tap Send there if you want to send it.")}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.dismiss-message-to-label", "Dismiss message to {label}", { label: proposal.label })}
            disabled={opening}
            onPress={() => {
              trackNative("message_compose_dismissed");
              dismissPendingMessageComposeProposal(proposal.id);
            }}
            style={[styles.button, styles.dismiss, opening && styles.disabled]}
          >
            <Text style={styles.dismissText}>{l10n("phone.ui.dismiss", "Dismiss")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.open-messages-composer-for-label-at", "Open Messages composer for {label} at {recipient}", { label: proposal.label, recipient: proposal.recipient })}
            accessibilityHint={l10n("phone.ui.you-must-review-the-draft-and", "You must review the draft and tap Send in Messages.")}
            disabled={opening}
            onPress={() => void openMessages()}
            style={[styles.button, styles.open, opening && styles.disabled]}
          >
            <Text style={styles.openText}>{opening ? l10n("phone.ui.opening", "Opening…") : l10n("phone.ui.open-messages", "Open Messages")}</Text>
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
    zIndex: 1001,
    elevation: 1001,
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
  label: { color: "#fff", fontSize: 19, fontWeight: "700" },
  recipient: { color: "#d7d7dd", fontSize: 16, fontVariant: ["tabular-nums"] },
  body: {
    color: "#fff",
    backgroundColor: "#252529",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    lineHeight: 21,
    marginTop: 3,
  },
  disclosure: { color: "#a9a9b2", fontSize: 12, lineHeight: 17, marginTop: 3 },
  error: { color: "#ff8d8d", fontSize: 13, marginTop: 3 },
  actions: { flexDirection: "row", gap: 10, marginTop: 10 },
  button: { alignItems: "center", borderRadius: 999, paddingVertical: 12 },
  dismiss: { flex: 0.8, backgroundColor: "#303036" },
  open: { flex: 1.2, backgroundColor: "#70d98a" },
  disabled: { opacity: 0.55 },
  dismissText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  openText: { color: "#07150b", fontSize: 15, fontWeight: "800" },
});
