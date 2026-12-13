/**
 * A report, from a profile or a conversation: a reason (the server's list), an optional note, and — when the member is in
 * a conversation — the last 20 messages, which are the only part a reviewer reads. Blocking is offered beside it, and a
 * block is never announced to the other person. An urgent reason suspends the subject at once and reaches a person
 * (charter rule 3); the app tells the reporter what happens next.
 */
import { useState } from "react";
import { Pressable, ScrollView, Switch, Text, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useFumbl } from "@/fumbl/useFumbl";
import { FumblError, type Reason } from "@/fumbl/api";
import { REPORT_REASONS, refusalWords, reasonWords } from "@/fumbl/flow";
import { colors, styles } from "@/fumbl/theme";
import { l10n } from "@/i18n";

export default function FumblReport() {
  const { subject, from } = useLocalSearchParams<{ subject: string; from?: string }>();
  const router = useRouter();
  const { run } = useFumbl();
  const [reason, setReason] = useState<Reason | null>(null);
  const [note, setNote] = useState("");
  const [includeMessages, setIncludeMessages] = useState(from === "chat");
  const [blockToo, setBlockToo] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async () => {
    if (!reason) return;
    setFailed(null);
    try {
      await run((api) =>
        api.report({ subject: String(subject), reason, note: note || undefined, includeMessages, block: blockToo }),
      );
      setSent(true);
    } catch (e) {
      setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
    }
  };

  if (sent) {
    return (
      <View style={styles.center}>
        <Text style={styles.heading}>{l10n("phone.ui.fumbl.report-sent", "Thank you. We have your report.")}</Text>
        <Text style={styles.body}>
          {l10n(
            "phone.ui.fumbl.report-sent-body",
            "A person reads urgent reports at once; another report is decided with a rule and a plain reason, and you are told here. You can follow it in Me.",
          )}
        </Text>
        <Pressable style={[styles.button, { marginTop: 16 }]} accessibilityRole="button" onPress={() => router.back()}>
          <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.done", "Done")}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Text style={styles.heading}>{l10n("phone.ui.fumbl.report-why", "Why are you reporting this person?")}</Text>
      {REPORT_REASONS.map((option) => (
        <Pressable
          key={option}
          accessibilityRole="radio"
          accessibilityState={{ selected: reason === option }}
          onPress={() => setReason(option)}
          style={[styles.card, { borderColor: reason === option ? colors.coral : colors.card, borderWidth: 1 }]}
        >
          <Text style={styles.body}>{reasonWords(option)}</Text>
        </Pressable>
      ))}
      <TextInput
        style={[styles.input, { minHeight: 90 }]}
        multiline
        maxLength={500}
        value={note}
        onChangeText={setNote}
        placeholder={l10n("phone.ui.fumbl.report-note", "Anything else we should know (optional)")}
        placeholderTextColor="#8b7a95"
      />
      {from === "chat" ? (
        <View style={styles.row}>
          <Switch value={includeMessages} onValueChange={setIncludeMessages} accessibilityLabel={l10n("phone.ui.fumbl.report-messages", "Send the last messages of this conversation")} />
          <Text style={[styles.body, { flex: 1 }]}>
            {l10n("phone.ui.fumbl.report-messages", "Send the last messages of this conversation")}
          </Text>
        </View>
      ) : null}
      <View style={[styles.row, { marginTop: 12 }]}>
        <Switch value={blockToo} onValueChange={setBlockToo} accessibilityLabel={l10n("phone.ui.fumbl.report-block", "Also block this person")} />
        <Text style={[styles.body, { flex: 1 }]}>{l10n("phone.ui.fumbl.report-block", "Also block this person")}</Text>
      </View>
      {failed ? <Text style={[styles.dim, { color: colors.coral }]}>{failed}</Text> : null}
      <Pressable
        style={[styles.button, { marginTop: 16 }, !reason && { opacity: 0.4 }]}
        accessibilityRole="button"
        disabled={!reason}
        onPress={submit}
      >
        <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.report-send", "Send the report")}</Text>
      </Pressable>
    </ScrollView>
  );
}
