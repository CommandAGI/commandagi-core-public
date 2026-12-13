import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  dialPendingProposalFromForeground,
  dismissPendingDialProposal,
  getPendingDialProposal,
  subscribePendingDialProposal,
  type PendingDialProposal,
} from "../modules/commandagi-edge";
import { l10n } from "./i18n";

/** User-owned confirmation surface for remote dial proposals. */
export function PhoneDialHandoff() {
  const [proposal, setProposal] = useState<PendingDialProposal | null>(() =>
    getPendingDialProposal(),
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => subscribePendingDialProposal(setProposal), []);
  useEffect(() => setError(null), [proposal?.id]);

  if (!proposal) return null;

  return (
    <View style={styles.positioner} pointerEvents="box-none">
      <View style={styles.card} accessibilityLiveRegion="assertive">
        <Text style={styles.eyebrow}>{l10n("phone.ui.call-suggested", "Call suggested")}</Text>
        <Text style={styles.label} numberOfLines={2}>
          {proposal.label}
        </Text>
        <Text style={styles.number} selectable>
          {proposal.number}
        </Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.dismiss-call-to-label", "Dismiss call to {label}", { label: proposal.label })}
            onPress={() => dismissPendingDialProposal(proposal.id)}
            style={[styles.button, styles.dismiss]}
          >
            <Text style={styles.dismissText}>{l10n("phone.ui.dismiss", "Dismiss")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={l10n("phone.ui.open-dialer-for-label-at-number", "Open dialer for {label} at {number}", { label: proposal.label, number: proposal.number })}
            onPress={() => {
              setError(null);
              void dialPendingProposalFromForeground(proposal.id).catch(() => {
                setError(l10n("phone.ui.couldn-t-open-the-system-dialer", "Couldn’t open the system dialer."));
              });
            }}
            style={[styles.button, styles.dial]}
          >
            <Text style={styles.dialText}>{l10n("phone.ui.dial", "Dial")}</Text>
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
    zIndex: 1000,
    elevation: 1000,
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
  number: { color: "#d7d7dd", fontSize: 17, fontVariant: ["tabular-nums"] },
  error: { color: "#ff8d8d", fontSize: 13, marginTop: 3 },
  actions: { flexDirection: "row", gap: 10, marginTop: 10 },
  button: { flex: 1, alignItems: "center", borderRadius: 999, paddingVertical: 12 },
  dismiss: { backgroundColor: "#303036" },
  dial: { backgroundColor: "#70d98a" },
  dismissText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  dialText: { color: "#07150b", fontSize: 15, fontWeight: "800" },
});
