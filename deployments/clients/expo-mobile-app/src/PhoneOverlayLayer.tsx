/**
 * PhoneOverlayLayer — the transparent draw-over-the-live-screen layer (docs/computer-use.md § the overlay).
 *
 * The dual of {@link PhonePresenceOverlay} (an opaque `present` takeover): a persistent, click-through WebView pinned
 * over the camera preview that shows the agent's overlay — a drawing, as the SVG the api worker rendered from it, in
 * the scriptless `overlayPage` (no JavaScript runs in it) — WITHOUT occluding the live worker feed. It registers with
 * a {@link PresenceController} as its overlay-layer host; each overlay replaces the page.
 *
 * It never intercepts touches (`pointerEvents="none"`), so worker mode underneath stays fully interactive.
 */
import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { overlayPage } from "@commandagi/primitives";
import type { PhoneOverlayHost, PresenceController } from "./phonePresence";

export function PhoneOverlayLayer({ controller }: { controller: PresenceController }) {
  const [html, setHtml] = useState(() => overlayPage(undefined));

  useEffect(() => {
    const host: PhoneOverlayHost = { apply: setHtml };
    return controller.attachOverlayLayer(host);
  }, [controller]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <WebView
        source={{ html }}
        originWhitelist={["*"]}
        style={styles.web}
        javaScriptEnabled={false}
        scrollEnabled={false}
        overScrollMode="never"
        androidLayerType={Platform.OS === "android" ? "hardware" : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  web: { flex: 1, backgroundColor: "transparent" },
});
