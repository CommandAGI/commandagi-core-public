/**
 * Joining: a date of birth (never a "yes, I am 18" tick box), the state's safety awareness notice and background-check
 * disclosure as a click-through, then the age check (charter § the launch decisions). A refusal under 18 is kept by
 * the server, so another date does not let the same account in.
 */
import { useState } from "react";
import { Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { useFumbl } from "@/fumbl/useFumbl";
import { FumblError } from "@/fumbl/api";
import { refusalWords } from "@/fumbl/flow";
import { colors, styles } from "@/fumbl/theme";
import { l10n } from "@/i18n";

export default function FumblJoin() {
  const router = useRouter();
  const { run } = useFumbl();
  const [dob, setDob] = useState("");
  const [read, setRead] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const join = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await run((api) => api.join(dob));
      router.replace("/fumbl");
    } catch (e) {
      setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Text style={styles.heading}>{l10n("phone.ui.fumbl.dob", "Your date of birth")}</Text>
      <Text style={styles.dim}>
        {l10n("phone.ui.fumbl.dob-why", "We use it once to keep Fumbl for adults. We do not keep it after the age check.")}
      </Text>
      <TextInput
        style={styles.input}
        value={dob}
        onChangeText={setDob}
        /* i18n-ignore: a date format, not words */
        placeholder="YYYY-MM-DD"
        placeholderTextColor="#8b7a95"
        keyboardType="numbers-and-punctuation"
        autoComplete="birthdate-full"
        accessibilityLabel={l10n("phone.ui.fumbl.dob", "Your date of birth")}
      />

      <View style={styles.card}>
        <Text style={styles.notice}>
          {l10n(
            "phone.ui.fumbl.safety-notice",
            "FUMBL DOES NOT CONDUCT CRIMINAL BACKGROUND CHECKS OR IDENTITY SCREENING OF ITS MEMBERS. You are responsible for your own safety: meet in public, tell a friend, and report anything that worries you.",
          )}
        </Text>
        <View style={[styles.row, { marginTop: 12 }]}>
          <Switch value={read} onValueChange={setRead} accessibilityLabel={l10n("phone.ui.fumbl.notice-read", "I read the notice")} />
          <Text style={[styles.body, { flex: 1 }]}>
            {l10n("phone.ui.fumbl.notice-read", "I read the notice")}
          </Text>
        </View>
      </View>

      {failed ? <Text style={[styles.dim, { color: colors.coral }]}>{failed}</Text> : null}

      <Pressable
        style={[styles.button, (!read || busy || !dob) && { opacity: 0.4 }]}
        accessibilityRole="button"
        disabled={!read || busy || !dob}
        onPress={join}
      >
        <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.continue", "Continue")}</Text>
      </Pressable>
    </ScrollView>
  );
}
