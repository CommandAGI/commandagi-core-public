/**
 * Fumbl's native stack: the gate at `index`, the three bottom tabs, and the screens a member pushes on top of them
 * (join, the age check, the profile, a conversation, a report). Native because Fumbl is mobile-app first.
 */
import { Stack } from "expo-router";
import { colors } from "@/fumbl/theme";
import { l10n } from "@/i18n";

export default function FumblLayout() {
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.plum },
        headerTintColor: colors.cream,
        contentStyle: { backgroundColor: colors.plum },
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="join" options={{ title: l10n("phone.ui.fumbl.join", "Join Fumbl") }} />
      <Stack.Screen name="verify" options={{ title: l10n("phone.ui.fumbl.age-check", "Age check") }} />
      <Stack.Screen
        name="profile"
        options={{ title: l10n("phone.ui.fumbl.profile", "Your profile"), presentation: "modal" }}
      />
      <Stack.Screen name="chat/[id]" options={{ title: l10n("phone.ui.fumbl.conversation", "Conversation") }} />
      <Stack.Screen
        name="report"
        options={{ title: l10n("phone.ui.fumbl.report", "Report"), presentation: "modal" }}
      />
    </Stack>
  );
}
