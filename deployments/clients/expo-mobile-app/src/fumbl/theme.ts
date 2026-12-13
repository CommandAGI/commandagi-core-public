/**
 * Fumbl's look on the phone: deep plum and a warm coral on a dark surface (the site's cream and plum, made legible
 * beside the app's dark chrome). One place, so every Fumbl screen is the same app and not a web page in a frame.
 */
import { StyleSheet } from "react-native";

export const colors = {
  plum: "#1d1224",
  card: "#2a1a33",
  coral: "#ff6f59",
  cream: "#fff6ee",
  dim: "#b9a8c2",
  pass: "#6b5d74",
  line: "#3d2b47",
} as const;

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.plum, padding: 20 },
  center: { flex: 1, backgroundColor: colors.plum, padding: 20, justifyContent: "center" },
  card: { backgroundColor: colors.card, borderRadius: 24, padding: 20, marginBottom: 14 },
  title: { color: colors.cream, fontSize: 24, fontWeight: "700", marginBottom: 8 },
  heading: { color: colors.cream, fontSize: 18, fontWeight: "700", marginBottom: 6 },
  body: { color: colors.cream, fontSize: 16, lineHeight: 22 },
  dim: { color: colors.dim, fontSize: 14, lineHeight: 20 },
  notice: { color: colors.cream, fontSize: 12, fontWeight: "700", lineHeight: 17 },
  input: {
    backgroundColor: colors.plum,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 14,
    color: colors.cream,
    fontSize: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 10,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  button: {
    backgroundColor: colors.coral,
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: "center",
    flex: 1,
  },
  buttonText: { color: colors.plum, fontSize: 16, fontWeight: "700" },
  quiet: {
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: "center",
    flex: 1,
  },
  quietText: { color: colors.cream, fontSize: 16, fontWeight: "600" },
  danger: { color: colors.coral, fontSize: 16, fontWeight: "700" },
});
