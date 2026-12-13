/**
 * PhonePresenceOverlay — the on-embodiment present takeover (docs/architecture/platform/PRESENCE.md §4b, §6).
 *
 * A fullscreen WebView that renders whatever scene the agent `present`s onto the phone's OWN screen,
 * layered above worker mode. It registers itself with a {@link PresenceController} as the own-screen
 * host: the controller pushes a {@link SceneRender} (WebView source + backing color) and injects live
 * JS (face amplitude, whiteboard ops, canvas program) through this component's WebView ref.
 *
 * §6 escape hatch: a persistent status pill + a hold-to-exit affordance stay visible over every scene,
 * so the operator can always hand the screen back — the presented HTML can't cover them.
 */
import { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";
import type { PresenceController, PresenceOverlayHost, SceneRender } from "./phonePresence";
import { l10n } from "./i18n";

export function PhonePresenceOverlay({ controller }: { controller: PresenceController }) {
  const [render, setRender] = useState<SceneRender | null>(null);
  const webRef = useRef<WebView>(null);
  const lastHtml = useRef<string | null>(null);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    const host: PresenceOverlayHost = {
      setScene: (r) => {
        setRender(r);
        // Same document already mounted (e.g. a face expression change) → re-hydrate in place, since
        // the WebView won't reload and onLoadEnd won't fire again.
        if (r && r.html === lastHtml.current) controller.hydrateSelf();
        lastHtml.current = r?.html ?? null;
      },
      inject: (js) => {
        webRef.current?.injectJavaScript(js);
      },
    };
    const detach = controller.attachOverlay(host);
    return detach;
  }, [controller]);

  if (!render) return null;

  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: render.background }]}>
      <WebView
        // Key on the document so switching scenes reloads (and fires onLoadEnd → hydrateSelf).
        key={`${render.kind}:${render.html.length}`}
        ref={webRef}
        source={{ html: render.html }}
        originWhitelist={["*"]}
        // Transparent WebView background lets the container's backing color show for the canvas scene
        // (its renderer draws on a transparent canvas); every other scene paints its own opaque body.
        style={styles.web}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        scrollEnabled={false}
        overScrollMode="never"
        androidLayerType={Platform.OS === "android" ? "hardware" : undefined}
        onLoadEnd={() => controller.hydrateSelf()}
      />
      <View style={[styles.pillRow, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        <Pressable
          style={styles.exitPill}
          onLongPress={() => controller.stop()}
          delayLongPress={600}
          accessibilityLabel={l10n("phone.ui.presenting-hold-to-exit", "Presenting — hold to exit")}
        >
          <View style={styles.dot} />
          <Text style={styles.pillText}>{l10n("phone.ui.presenting-hold-to-exit-2", "Presenting · hold to exit")}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  web: { flex: 1, backgroundColor: "transparent" },
  pillRow: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    paddingHorizontal: 16,
  },
  exitPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    backgroundColor: "rgba(0,0,0,0.6)",
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#7bd88f" },
  pillText: { color: "#fff", fontSize: 13, fontWeight: "600" },
});
