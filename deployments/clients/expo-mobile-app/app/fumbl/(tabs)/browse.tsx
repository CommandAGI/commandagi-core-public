/**
 * Browse: one person at a time. A swipe decides — right is a like, left is a pass, and a flick counts (the gesture is
 * the card's, `flow.ts` § swipeAction) — and the two buttons are the same size and do the same thing (charter rule 6).
 * Report and block are one tap from the card, always. There is nothing to buy to see more.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, PanResponder, Pressable, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useFumbl } from "@/fumbl/useFumbl";
import { FumblError, type Shown } from "@/fumbl/api";
import { refusalWords, swipeAction } from "@/fumbl/flow";
import { colors, styles } from "@/fumbl/theme";
import { l10n } from "@/i18n";

export default function FumblBrowse() {
  const router = useRouter();
  const { me, step, run } = useFumbl();
  const [person, setPerson] = useState<Shown | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const pan = useRef(new Animated.Value(0)).current;
  const drawn = useRef<string | null>(null);

  const draw = useCallback(async () => {
    setLoading(true);
    setFailed(null);
    pan.setValue(0);
    try {
      const { profile } = await run((api) => api.discover());
      drawn.current = profile?.id ?? null;
      setPerson(profile);
    } catch (e) {
      setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
    } finally {
      setLoading(false);
    }
  }, [run, pan]);

  useEffect(() => {
    if (step === "ready") void draw();
  }, [step, draw]);

  const decide = (like: boolean, to = person?.id) => {
    if (!to) return;
    void (async () => {
      try {
        const { matched } = await run((api) => api.decide(to, like));
        setPerson(null);
        if (matched) router.push(`/fumbl/chat/${to}`);
        else await draw();
      } catch (e) {
        setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
      }
    })();
  };

  const responder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 6,
      onPanResponderMove: (_e, g) => pan.setValue(g.dx),
      onPanResponderRelease: (_e, g) => {
        const action = swipeAction({ dx: g.dx, vx: g.vx, width: 320 });
        if (!action) {
          Animated.spring(pan, { toValue: 0, useNativeDriver: true }).start();
          return;
        }
        const off = action === "like" ? 400 : -400;
        Animated.timing(pan, { toValue: off, duration: 160, useNativeDriver: true }).start(() => {
          setPerson(null);
          decide(action === "like", drawn.current ?? undefined);
        });
      },
    }),
  ).current;

  if (me?.member?.paused) {
    return (
      <View style={styles.center}>
        <Text style={styles.heading}>{l10n("phone.ui.fumbl.paused", "You are paused")}</Text>
        <Text style={styles.dim}>{l10n("phone.ui.fumbl.paused-body", "Nobody new sees you. Your matches can still write.")}</Text>
        <Pressable
          style={[styles.button, { marginTop: 16 }]}
          accessibilityRole="button"
          onPress={async () => {
            await run((api) => api.setPaused(false));
            await draw();
          }}
        >
          <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.resume", "Resume")}</Text>
        </Pressable>
      </View>
    );
  }

  if (loading) return <View style={styles.center}><ActivityIndicator /></View>;

  if (!person) {
    return (
      <View style={styles.center}>
        <Text style={styles.heading}>{l10n("phone.ui.fumbl.nobody", "No one right now")}</Text>
        <Text style={styles.dim}>{l10n("phone.ui.fumbl.nobody-body", "Come back later, or widen who you want to meet in your profile.")}</Text>
        {failed ? <Text style={[styles.dim, { color: colors.coral }]}>{failed}</Text> : null}
        <Pressable style={[styles.quiet, { marginTop: 16 }]} accessibilityRole="button" onPress={draw}>
          <Text style={styles.quietText}>{l10n("phone.ui.fumbl.refresh", "Look again")}</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <View style={[styles.row, { justifyContent: "space-between", marginBottom: 8 }]}>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push({ pathname: "/fumbl/report", params: { subject: person.id, from: "profile" } })}
        >
          <Text style={styles.danger}>{l10n("phone.ui.fumbl.report", "Report")}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={async () => {
            await run((api) => api.block(person.id));
            setPerson(null);
            await draw();
          }}
        >
          <Text style={styles.danger}>{l10n("phone.ui.fumbl.block", "Block")}</Text>
        </Pressable>
      </View>

      <Animated.View
        style={[styles.card, { flex: 1, transform: [{ translateX: pan }, { rotate: pan.interpolate({ inputRange: [-400, 0, 400], outputRange: ["-12deg", "0deg", "12deg"] }) }] }]}
        {...responder.panHandlers}
      >
        <Text style={styles.title}>{person.firstName}</Text>
        <Text style={styles.dim}>
          {person.pronouns ? `${person.pronouns} · ` : ""}
          {l10n("phone.ui.fumbl.verified-adult", "Age-checked adult")}
        </Text>
        {person.prompts.map((prompt) => (
          <View key={prompt.q} style={{ marginTop: 18 }}>
            <Text style={styles.dim}>{prompt.q}</Text>
            <Text style={styles.body}>{prompt.a}</Text>
          </View>
        ))}
      </Animated.View>

      <View style={[styles.row, { marginTop: 14 }]}>
        <Pressable
          style={styles.quiet}
          accessibilityRole="button"
          accessibilityLabel={l10n("phone.ui.fumbl.pass", "Pass")}
          onPress={() => decide(false)}
        >
          <Text style={styles.quietText}>{l10n("phone.ui.fumbl.pass", "Pass")}</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          accessibilityRole="button"
          accessibilityLabel={l10n("phone.ui.fumbl.like", "Like")}
          onPress={() => decide(true)}
        >
          <Text style={styles.buttonText}>{l10n("phone.ui.fumbl.like", "Like")}</Text>
        </Pressable>
      </View>
      {failed ? <Text style={[styles.dim, { color: colors.coral, marginTop: 8 }]}>{failed}</Text> : null}
    </View>
  );
}
