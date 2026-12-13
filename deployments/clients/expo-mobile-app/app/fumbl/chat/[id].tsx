/**
 * A conversation: only the two people who liked each other read it. Report and block sit in the header, one tap from
 * anywhere the member is reading (charter rule 3); a block closes the conversation at once and the other person is not
 * told. The message limit (20 a minute, 300 a day) is the server's, and its refusal is shown as plain words.
 */
import { useCallback, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, TextInput, View } from "react-native";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useFumbl } from "@/fumbl/useFumbl";
import { FumblError, type Message } from "@/fumbl/api";
import { refusalWords } from "@/fumbl/flow";
import { colors, styles } from "@/fumbl/theme";
import { l10n } from "@/i18n";

export default function FumblChat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const navigation = useNavigation();
  const { run } = useFumbl();
  const match = String(id);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setMessages((await run((api) => api.messages(match))).messages);
      setFailed(null);
    } catch (e) {
      setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
    }
  }, [run, match]);

  useFocusEffect(
    useCallback(() => {
      void load();
      navigation.setOptions({
        headerRight: () => (
          <View style={[styles.row, { gap: 4 }]}>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push({ pathname: "/fumbl/report", params: { subject: match, from: "chat" } })}
            >
              <Text style={[styles.danger, { paddingHorizontal: 8 }]}>{l10n("phone.ui.fumbl.report", "Report")}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={async () => {
                await run((api) => api.block(match));
                router.replace("/fumbl/matches");
              }}
            >
              <Text style={[styles.danger, { paddingHorizontal: 8 }]}>{l10n("phone.ui.fumbl.block", "Block")}</Text>
            </Pressable>
          </View>
        ),
      });
    }, [load, navigation, router, match]),
  );

  const send = async () => {
    const body = draft.trim();
    if (!body) return;
    try {
      const { message } = await run((api) => api.send(match, body));
      setMessages((old) => [...(old ?? []), message]);
      setDraft("");
      setFailed(null);
    } catch (e) {
      setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.plum }}>
      {!messages ? (
        <View style={styles.center}>{failed ? <Text style={styles.dim}>{failed}</Text> : <ActivityIndicator />}</View>
      ) : (
        <FlatList
          contentContainerStyle={{ padding: 20 }}
          data={messages}
          keyExtractor={(m) => m.id}
          renderItem={({ item }) => (
            <View
              style={[
                styles.card,
                { alignSelf: item.mine ? "flex-end" : "flex-start", maxWidth: "85%", backgroundColor: item.mine ? "#3a2347" : colors.card },
              ]}
            >
              <Text style={styles.body}>{item.body}</Text>
            </View>
          )}
        />
      )}
      {failed ? <Text style={[styles.dim, { color: colors.coral, paddingHorizontal: 20 }]}>{failed}</Text> : null}
      <View style={[styles.row, { padding: 12 }]}>
        <TextInput
          style={[styles.input, { flex: 1, marginBottom: 0 }]}
          value={draft}
          onChangeText={setDraft}
          maxLength={1000}
          placeholder={l10n("phone.ui.fumbl.message-placeholder", "Write a message")}
          placeholderTextColor="#8b7a95"
        />
        <Pressable style={styles.button} accessibilityRole="button" accessibilityLabel={l10n("phone.ui.fumbl.send", "Send")} onPress={send}>
          <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.send", "Send")}</Text>
        </Pressable>
      </View>
    </View>
  );
}
