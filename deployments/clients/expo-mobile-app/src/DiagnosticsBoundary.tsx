/**
 * Top-level React error boundary for the native app. Catches render-time errors anywhere in the tree,
 * reports them into the first-party crash pipeline (no third party), and shows a minimal recovery UI
 * instead of an unrecoverable white screen.
 */
import { Component, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { reportCrash } from "./diagnostics";
import { l10n } from "./i18n";

interface Props {
  children: ReactNode;
}
interface State {
  error: Error | null;
}

export class DiagnosticsBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error): void {
    reportCrash(error, { fatal: true, source: "react-boundary" });
  }

  reset = () => this.setState({ error: null });

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <View style={styles.root}>
        <Text style={styles.title}>{l10n("phone.ui.something-went-wrong", "Something went wrong")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.an-unexpected-error-occurred-we-ve", "An unexpected error occurred. We've logged it — try again.")}</Text>
        <Pressable style={styles.button} onPress={this.reset}>
          <Text style={styles.buttonText}>{l10n("phone.ui.try-again", "Try again")}</Text>
        </Pressable>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    backgroundColor: "#0a0a0a",
  },
  title: { color: "#fff", fontSize: 18, fontWeight: "600", marginBottom: 8 },
  body: { color: "#aaa", fontSize: 14, textAlign: "center", maxWidth: 320, marginBottom: 16 },
  button: {
    backgroundColor: "#fff",
    borderRadius: 999,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  buttonText: { color: "#0a0a0a", fontSize: 14, fontWeight: "500" },
});
