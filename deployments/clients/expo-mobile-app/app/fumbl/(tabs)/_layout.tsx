/**
 * Fumbl's three bottom tabs. Native tabs, not a web menu in a frame: the app is the product (charter § mobile app first).
 * The conversation is not a tab; it opens from a match.
 */
import { Tabs } from "expo-router";
import { Text } from "react-native";
import { colors } from "@/fumbl/theme";
import { l10n } from "@/i18n";

const glyph = (mark: string) => ({ color }: { color: string }) => (
  <Text style={{ color, fontSize: 20 }} accessibilityElementsHidden>
    {mark}
  </Text>
);

export default function FumblTabs() {
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: colors.plum },
        headerTintColor: colors.cream,
        tabBarStyle: { backgroundColor: colors.plum, borderTopColor: colors.line },
        tabBarActiveTintColor: colors.coral,
        tabBarInactiveTintColor: colors.dim,
        sceneStyle: { backgroundColor: colors.plum },
      }}
    >
      <Tabs.Screen
        name="browse"
        options={{
          title: l10n("phone.ui.fumbl.tab-browse", "Browse"),
          tabBarIcon: glyph("◆"),
          tabBarAccessibilityLabel: l10n("phone.ui.fumbl.tab-browse", "Browse"),
        }}
      />
      <Tabs.Screen
        name="matches"
        options={{
          title: l10n("phone.ui.fumbl.tab-matches", "Matches"),
          tabBarIcon: glyph("♥"),
          tabBarAccessibilityLabel: l10n("phone.ui.fumbl.tab-matches", "Matches"),
        }}
      />
      <Tabs.Screen
        name="me"
        options={{
          title: l10n("phone.ui.fumbl.tab-me", "Me"),
          tabBarIcon: glyph("●"),
          tabBarAccessibilityLabel: l10n("phone.ui.fumbl.tab-me", "Me"),
        }}
      />
    </Tabs>
  );
}
