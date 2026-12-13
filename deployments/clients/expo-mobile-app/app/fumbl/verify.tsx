/**
 * The age check: Stripe Identity's document and matching selfie, opened in the system browser (a hosted session is the
 * only path; the app never sees the document). The server keeps `adult` or `minor`, never the document, the selfie or the
 * birth date on it, and asks Stripe to redact the session (`routes/stripe.ts` → `Fumbl.recordAgeAssurance`).
 */
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { useRouter } from "expo-router";
import { useFumbl } from "@/fumbl/useFumbl";
import { FumblError } from "@/fumbl/api";
import { refusalWords } from "@/fumbl/flow";
import { colors, styles } from "@/fumbl/theme";
import { l10n } from "@/i18n";

export default function FumblVerify() {
  const router = useRouter();
  const { run, reload } = useFumbl();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const { url } = await run((api) => api.ageCheck("commandagi://fumbl/verify"));
      await WebBrowser.openBrowserAsync(url);
    } catch (e) {
      setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.screen}>
      <Text style={styles.heading}>{l10n("phone.ui.fumbl.age-check-title", "Check that you are 18 or older")}</Text>
      <Text style={styles.body}>
        {l10n(
          "phone.ui.fumbl.age-check-body",
          "We ask for a photo of an identity document and a selfie, through Stripe. We keep only the result: adult or minor. We do not keep the document, the selfie or your birth date.",
        )}
      </Text>
      {failed ? <Text style={[styles.dim, { color: colors.coral }]}>{failed}</Text> : null}
      {busy ? <ActivityIndicator style={{ marginVertical: 16 }} /> : null}
      <Pressable style={[styles.button, { marginTop: 20 }]} accessibilityRole="button" disabled={busy} onPress={start}>
        <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.age-check-start", "Start the check")}</Text>
      </Pressable>
      <Pressable
        style={[styles.quiet, { marginTop: 10 }]}
        accessibilityRole="button"
        onPress={async () => {
          const fresh = await reload();
          if (fresh?.ageCheck === "adult") router.replace("/fumbl");
        }}
      >
        <Text style={styles.quietText}>{l10n("phone.ui.fumbl.age-check-done", "I finished the check")}</Text>
      </Pressable>
    </View>
  );
}
