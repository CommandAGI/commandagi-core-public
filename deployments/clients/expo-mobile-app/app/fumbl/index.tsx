/**
 * The gate: the one step the member is on (`src/fumbl/flow.ts` § stepFor). Sign-in is this phone's own CommandAGI
 * sign-in (`src/oauth.ts`); everything after it is a screen of its own, and the tabs are reached only when the member is
 * a joined, age-checked adult with a profile.
 */
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { Redirect } from "expo-router";
import { useSignIn } from "@/oauth";
import { useFumbl } from "@/fumbl/useFumbl";
import { FumblError } from "@/fumbl/api";
import { refusalWords } from "@/fumbl/flow";
import { styles } from "@/fumbl/theme";
import { l10n } from "@/i18n";

export default function FumblGate() {
  const fumbl = useFumbl();
  const signIn = useSignIn();
  const [appealText, setAppealText] = useState("");
  const [appealSent, setAppealSent] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  if (fumbl.loading) return <View style={styles.center}><ActivityIndicator /></View>;

  if (fumbl.step === "sign-in") {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>{l10n("phone.ui.fumbl.welcome", "Fumbl")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.fumbl.welcome-body", "A dating app for adults. Sign in with your CommandAGI account to join.")}
        </Text>
        {signIn.error ? <Text style={styles.dim}>{signIn.error}</Text> : null}
        <Pressable
          style={[styles.button, { marginTop: 24 }]}
          accessibilityRole="button"
          onPress={async () => {
            if (await signIn.signIn()) await fumbl.reload();
          }}
        >
          <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.sign-in", "Sign in")}</Text>
        </Pressable>
      </View>
    );
  }

  if (fumbl.step === "join") return <Redirect href="/fumbl/join" />;
  if (fumbl.step === "age-check") return <Redirect href="/fumbl/verify" />;
  if (fumbl.step === "profile") return <Redirect href="/fumbl/profile" />;

  if (fumbl.step === "refused") {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>{l10n("phone.ui.fumbl.adults-only", "Fumbl is for adults")}</Text>
        <Text style={styles.body}>{refusalWords("minor")}</Text>
      </View>
    );
  }

  if (fumbl.step === "held") {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>{l10n("phone.ui.fumbl.held", "Your account is on hold")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.fumbl.held-body", "Someone reported your profile for a reason that cannot wait. A person reads it before anything else happens. You can write to us at hello@fumbl.commandagi.com.")}
        </Text>
      </View>
    );
  }

  if (fumbl.step === "removed") {
    const removal = fumbl.me?.removal;
    return (
      <View style={styles.center}>
        <Text style={styles.title}>{l10n("phone.ui.fumbl.removed", "Your account was removed")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.fumbl.removed-rule", "Rule {rule}. {reason}", {
            rule: removal?.rule ?? "-",
            reason: removal?.reason ?? "",
          })}
        </Text>
        {removal?.appeal?.outcome ? (
          <Text style={styles.dim}>
            {l10n("phone.ui.fumbl.appeal-decided", "Your appeal was decided: {outcome}.", {
              outcome: removal.appeal.outcome,
            })}
          </Text>
        ) : removal?.appeal ? (
          <Text style={styles.dim}>{l10n("phone.ui.fumbl.appeal-waiting", "A person is reading your appeal.")}</Text>
        ) : (
          <>
            <TextInput
              style={[styles.input, { marginTop: 16 }]}
              multiline
              value={appealText}
              onChangeText={setAppealText}
              placeholder={l10n("phone.ui.fumbl.appeal-placeholder", "Why should we look again?")}
              placeholderTextColor="#8b7a95"
            />
            {failed ? <Text style={styles.dim}>{failed}</Text> : null}
            {appealSent ? <Text style={styles.body}>{l10n("phone.ui.fumbl.appeal-sent", "Appeal sent.")}</Text> : null}
            <Pressable
              style={styles.button}
              accessibilityRole="button"
              onPress={async () => {
                setFailed(null);
                try {
                  await fumbl.run((api) => api.appeal(appealText));
                  setAppealSent(true);
                } catch (e) {
                  setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
                }
              }}
            >
              <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.appeal-send", "Appeal once")}</Text>
            </Pressable>
          </>
        )}
      </View>
    );
  }

  return <Redirect href="/fumbl/browse" />;
}
