import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useJobNotificationRouter } from "@/push";
import { initDiagnostics } from "@/diagnostics";
import { DiagnosticsBoundary } from "@/DiagnosticsBoundary";
import { applyDirection } from "@/direction";
import { l10n } from "@/i18n";

// Install first-party crash/diagnostics/perf capture as early as possible (module load), so global
// errors during the very first render are still caught. Idempotent.
initDiagnostics();
// Right to left for ar, left to right otherwise, whatever the device's language (src/i18n.ts).
applyDirection();

/**
 * The mobile app is the web app (in a WebView) with its own LHS drawer nav — NOT a native bottom tab
 * bar. So the shell is a plain Stack: `index` is the full-screen WebView (its own header/drawer), and
 * the phone's native-only surfaces (Worker mode, the native jobs-supplier + settings screens) are
 * pushed on top when reached from the web nav's bridge (window.commandagi → app/index.tsx) or a
 * deep-link / push tap. Removing the tab bar means one nav system, the web's, instead of two.
 */
export default function RootLayout() {
  // Route a tapped "job" push notification to the Jobs screen.
  useJobNotificationRouter();
  return (
    <DiagnosticsBoundary>
      <StatusBar style="light" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: "#0a0a0a" },
          headerTintColor: "#fff",
          contentStyle: { backgroundColor: "#0a0a0a" },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen
          name="available"
          options={{ title: l10n("phone.ui.make-phone-available", "Make phone available"), presentation: "modal" }}
        />
        <Stack.Screen
          name="robot"
          options={{ headerShown: false, presentation: "fullScreenModal" }}
        />
        <Stack.Screen name="rent" options={{ title: l10n("phone.ui.rent-this-phone-out", "Rent this phone out") }} />
        <Stack.Screen name="jobs" options={{ title: l10n("phone.ui.jobs-near-me", "Jobs near me") }} />
        <Stack.Screen name="captures" options={{ title: l10n("phone.ui.capture-requests", "Capture requests") }} />
        <Stack.Screen
          name="nearby-hardware"
          options={{ title: l10n("phone.ui.nearby-bluetooth-embodiment", "Nearby Bluetooth embodiment"), presentation: "modal" }}
        />
        <Stack.Screen
          name="worker-onboarding"
          options={{ title: l10n("phone.ui.worker-mode", "Worker mode"), presentation: "modal" }}
        />
        <Stack.Screen name="settings" options={{ title: l10n("phone.ui.settings", "Settings"), presentation: "modal" }} />
        {/* Fumbl is a native app inside the phone app (the charter: mobile-app first), not a page in the WebView. */}
        <Stack.Screen name="fumbl" options={{ headerShown: false }} />
      </Stack>
    </DiagnosticsBoundary>
  );
}
