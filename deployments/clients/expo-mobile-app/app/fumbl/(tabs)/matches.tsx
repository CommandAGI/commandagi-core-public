/**
 * Matches: the people who liked back, with the last line of each conversation. A tap opens it. Nothing here counts
 * something that was not counted, and there is no "someone liked you" teaser to buy.
 */
import { useCallback, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { useFumbl } from "@/fumbl/useFumbl";
import { FumblError, type Match } from "@/fumbl/api";
import { refusalWords } from "@/fumbl/flow";
import { colors, styles } from "@/fumbl/theme";
import { l10n } from "@/i18n";

export default function FumblMatches() {
  const router = useRouter();
  const { run } = useFumbl();
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      void (async () => {
        try {
          setMatches((await run((api) => api.matches())).matches);
          setFailed(null);
        } catch (e) {
          setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
        }
      })();
    }, [run]),
  );

  if (!matches) {
    return (
      <View style={styles.center}>
        {failed ? <Text style={styles.dim}>{failed}</Text> : <ActivityIndicator />}
      </View>
    );
  }

  return (
    <FlatList
      style={{ backgroundColor: colors.plum }}
      contentContainerStyle={{ padding: 20 }}
      data={matches}
      keyExtractor={(m) => m.id}
      ListEmptyComponent={
        <View>
          <Text style={styles.heading}>{l10n("phone.ui.fumbl.no-matches", "No matches yet")}</Text>
          <Text style={styles.dim}>{l10n("phone.ui.fumbl.no-matches-body", "When you both like each other, the conversation opens here.")}</Text>
        </View>
      }
      renderItem={({ item }) => (
        <Pressable style={styles.card} accessibilityRole="button" onPress={() => router.push(`/fumbl/chat/${item.id}`)}>
          <Text style={styles.heading}>{item.firstName}</Text>
          <Text style={styles.dim} numberOfLines={1}>
            {item.last
              ? `${item.last.mine ? l10n("phone.ui.fumbl.you", "You: ") : ""}${item.last.body}`
              : l10n("phone.ui.fumbl.say-hello", "Say hello")}
          </Text>
        </Pressable>
      )}
    />
  );
}
