/**
 * The profile the member writes: a file in their own Drive (`Fumbl/profile.json`). No photos at launch (charter: the
 * photo decision waits for image screening), so a profile is words. "Who I want to meet" is sensitive data: it needs the
 * member's explicit tick, it is used only to match, and no other member sees it.
 */
import { useState } from "react";
import { Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { useFumbl } from "@/fumbl/useFumbl";
import { FumblError, type Gender, type Looking, type Meet } from "@/fumbl/api";
import { choiceWords, refusalWords, type ProfileChoice } from "@/fumbl/flow";
import { colors, styles } from "@/fumbl/theme";
import { l10n } from "@/i18n";

const GENDERS: readonly Gender[] = ["woman", "man", "nonbinary"];
const MEETS: readonly Meet[] = ["everyone", "woman", "man", "nonbinary"];
const LOOKING: readonly Looking[] = ["long-term", "casual", "not-sure", "friends"];

function Choice<T extends string>(props: { options: readonly T[]; value: T; onPick: (v: T) => void }) {
  return (
    <View style={[styles.row, { flexWrap: "wrap", marginBottom: 12 }]}>
      {props.options.map((option) => (
        <Pressable
          key={option}
          accessibilityRole="radio"
          accessibilityState={{ selected: props.value === option }}
          onPress={() => props.onPick(option)}
          style={[styles.quiet, { flexGrow: 0, paddingHorizontal: 14, borderColor: props.value === option ? colors.coral : colors.line }]}
        >
          <Text style={styles.quietText}>{choiceWords(option as ProfileChoice)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export default function FumblProfile() {
  const router = useRouter();
  const { me, run } = useFumbl();
  const mine = me?.profile;
  const [firstName, setFirstName] = useState(mine?.firstName ?? "");
  const [pronouns, setPronouns] = useState(mine?.pronouns ?? "");
  const [gender, setGender] = useState<Gender>(mine?.gender ?? "woman");
  const [meet, setMeet] = useState<Meet>(mine?.meet ?? "everyone");
  const [looking, setLooking] = useState<Looking>(mine?.looking ?? "long-term");
  const [prompts, setPrompts] = useState(mine?.prompts ?? [{ q: "", a: "" }]);
  const [consent, setConsent] = useState(!!mine);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await run((api) => api.writeProfile({ firstName, pronouns, gender, meet, looking, prompts }));
      router.replace("/fumbl");
    } catch (e) {
      setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Text style={styles.heading}>{l10n("phone.ui.fumbl.first-name", "First name")}</Text>
      <TextInput style={styles.input} value={firstName} onChangeText={setFirstName} maxLength={30} />
      <Text style={styles.heading}>{l10n("phone.ui.fumbl.pronouns", "Pronouns")}</Text>
      <TextInput style={styles.input} value={pronouns} onChangeText={setPronouns} maxLength={20} placeholder="she/her" placeholderTextColor="#8b7a95" />

      <Text style={styles.heading}>{l10n("phone.ui.fumbl.gender", "I am a")}</Text>
      <Choice options={GENDERS} value={gender} onPick={setGender} />

      <Text style={styles.heading}>{l10n("phone.ui.fumbl.looking", "I am looking for")}</Text>
      <Choice options={LOOKING} value={looking} onPick={setLooking} />

      <Text style={styles.heading}>{l10n("phone.ui.fumbl.meet", "Who I want to meet")}</Text>
      <Text style={styles.dim}>
        {l10n("phone.ui.fumbl.meet-why", "Only used to match you. Never shown to anyone else. This is sensitive information, so we ask your permission first.")}
      </Text>
      <Choice options={MEETS} value={meet} onPick={setMeet} />
      <View style={styles.row}>
        <Switch value={consent} onValueChange={setConsent} accessibilityLabel={l10n("phone.ui.fumbl.consent", "I agree that Fumbl uses it to match me, and for nothing else.")} />
        <Text style={[styles.body, { flex: 1 }]}>
          {l10n("phone.ui.fumbl.consent", "I agree that Fumbl uses it to match me, and for nothing else.")}
        </Text>
      </View>

      {prompts.map((prompt, index) => (
        <View key={index}>
          <Text style={[styles.heading, { marginTop: 12 }]}>{l10n("phone.ui.fumbl.prompt", "A prompt ({n})", { n: index + 1 })}</Text>
          <TextInput
            style={styles.input}
            value={prompt.q}
            maxLength={80}
            onChangeText={(q) => setPrompts(prompts.map((p, i) => (i === index ? { ...p, q } : p)))}
            placeholder={l10n("phone.ui.fumbl.prompt-question", "A question for you")}
            placeholderTextColor="#8b7a95"
          />
          <TextInput
            style={styles.input}
            value={prompt.a}
            maxLength={300}
            onChangeText={(a) => setPrompts(prompts.map((p, i) => (i === index ? { ...p, a } : p)))}
            placeholder={l10n("phone.ui.fumbl.prompt-answer", "Your answer")}
            placeholderTextColor="#8b7a95"
          />
        </View>
      ))}
      {prompts.length < 3 ? (
        <Pressable style={styles.quiet} accessibilityRole="button" onPress={() => setPrompts([...prompts, { q: "", a: "" }])}>
          <Text style={styles.quietText}>{l10n("phone.ui.fumbl.add-prompt", "Add another prompt")}</Text>
        </Pressable>
      ) : null}

      {failed ? <Text style={[styles.dim, { color: colors.coral, marginTop: 12 }]}>{failed}</Text> : null}
      <Pressable
        style={[styles.button, { marginTop: 16 }, (!consent || busy || !firstName) && { opacity: 0.4 }]}
        accessibilityRole="button"
        disabled={!consent || busy || !firstName}
        onPress={save}
      >
        <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.save", "Save")}</Text>
      </Pressable>
    </ScrollView>
  );
}
