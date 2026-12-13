/**
 * Me: the member's profile, pause, the reports they filed and how each was decided, export, delete, sign out, and the
 * legal pages. Deleting removes the profile, likes, matches, every conversation and the blocks the member made, at once
 * (`DELETE /fumbl/me`); what stays is named in the privacy notice. Pause, report and delete each start with one tap and
 * cancelling costs no more steps than going on (charter rule 6).
 */
import { useCallback, useState } from "react";
import { Alert, Pressable, ScrollView, Switch, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";
import * as WebBrowser from "expo-web-browser";
import { clearSession, getWebUrl } from "@/config";
import { useFumbl } from "@/fumbl/useFumbl";
import { FumblError, type FiledReport } from "@/fumbl/api";
import { refusalWords, reasonWords } from "@/fumbl/flow";
import { colors, styles } from "@/fumbl/theme";
import { l10n } from "@/i18n";

export default function FumblMe() {
  const router = useRouter();
  const { me, run, reload } = useFumbl();
  const [reports, setReports] = useState<FiledReport[]>([]);
  const [failed, setFailed] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      void (async () => {
        try {
          setReports((await run((api) => api.myReports())).reports);
        } catch {
          // A member with no reports is not an error the app shows here.
        }
      })();
    }, [run]),
  );

  const open = async (path: string) => {
    await WebBrowser.openBrowserAsync(`${(await getWebUrl()).replace(/\/$/, "")}${path}`);
  };

  const exportMine = async () => {
    setFailed(null);
    try {
      const data = await run((api) => api.exportMine());
      const file = `${FileSystem.cacheDirectory}fumbl-export.json`;
      await FileSystem.writeAsStringAsync(file, JSON.stringify(data, null, 2));
      await Sharing.shareAsync(file, { mimeType: "application/json" });
    } catch (e) {
      setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
    }
  };

  const deleteMine = () => {
    Alert.alert(
      l10n("phone.ui.fumbl.delete", "Delete my Fumbl data"),
      l10n(
        "phone.ui.fumbl.delete-body",
        "This removes your profile, your likes and matches, every conversation you are in and the blocks you made. It cannot be undone.",
      ),
      [
        { text: l10n("phone.ui.fumbl.cancel", "Cancel"), style: "cancel" },
        {
          text: l10n("phone.ui.fumbl.delete", "Delete my Fumbl data"),
          style: "destructive",
          onPress: async () => {
            try {
              await run((api) => api.deleteMine());
              await reload();
              router.replace("/fumbl");
            } catch (e) {
              setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
            }
          },
        },
      ],
    );
  };

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <View style={styles.card}>
        <Text style={styles.heading}>{me?.profile?.firstName ?? l10n("phone.ui.fumbl.tab-me", "Me")}</Text>
        <Text style={styles.dim}>
          {me?.profile?.prompts?.[0]?.a ?? l10n("phone.ui.fumbl.no-profile", "No profile yet")}
        </Text>
        <Pressable style={[styles.quiet, { marginTop: 12 }]} accessibilityRole="button" onPress={() => router.push("/fumbl/profile")}>
          <Text style={styles.quietText}>{l10n("phone.ui.fumbl.edit-profile", "Edit my profile")}</Text>
        </Pressable>
      </View>

      <View style={[styles.card, styles.row]}>
        <Switch
          value={!!me?.member?.paused}
          onValueChange={async (paused) => {
            try {
              await run((api) => api.setPaused(paused));
            } catch (e) {
              setFailed(e instanceof FumblError ? refusalWords(e.code) : String(e));
            }
          }}
          accessibilityLabel={l10n("phone.ui.fumbl.pause", "Pause my profile")}
        />
        <Text style={[styles.body, { flex: 1 }]}>{l10n("phone.ui.fumbl.pause", "Pause my profile")}</Text>
      </View>

      <View style={styles.card}>
        <Text style={styles.heading}>{l10n("phone.ui.fumbl.my-reports", "My reports")}</Text>
        {reports.length === 0 ? (
          <Text style={styles.dim}>{l10n("phone.ui.fumbl.no-reports", "You have not reported anyone.")}</Text>
        ) : (
          reports.map((r) => (
            <View key={r.id} style={{ marginTop: 10 }}>
              <Text style={styles.body}>{reasonWords(r.reason as never)}</Text>
              <Text style={styles.dim}>
                {r.status === "open"
                  ? l10n("phone.ui.fumbl.report-open", "A person is looking at it.")
                  : l10n("phone.ui.fumbl.report-decided", "Decided: rule {rule}, {action}", {
                      rule: r.rule ?? "-",
                      action: r.action ?? "-",
                    })}
              </Text>
            </View>
          ))
        )}
      </View>

      <Pressable style={[styles.card, { flexDirection: "row" }]} accessibilityRole="button" onPress={exportMine}>
        <Text style={styles.body}>{l10n("phone.ui.fumbl.export", "Download my data")}</Text>
      </Pressable>

      <Pressable style={styles.card} accessibilityRole="button" onPress={() => void open("/safety.html")}>
        <Text style={styles.body}>{l10n("phone.ui.fumbl.safety", "Safety and help")}</Text>
      </Pressable>
      <Pressable style={styles.card} accessibilityRole="button" onPress={() => void open("/terms.html")}>
        <Text style={styles.body}>{l10n("phone.ui.fumbl.terms", "Terms of use")}</Text>
      </Pressable>
      <Pressable style={styles.card} accessibilityRole="button" onPress={() => void open("/privacy.html")}>
        <Text style={styles.body}>{l10n("phone.ui.fumbl.privacy", "Privacy notice")}</Text>
      </Pressable>

      {failed ? <Text style={[styles.dim, { color: colors.coral }]}>{failed}</Text> : null}

      <Pressable style={styles.card} accessibilityRole="button" onPress={deleteMine}>
        <Text style={styles.danger}>{l10n("phone.ui.fumbl.delete", "Delete my Fumbl data")}</Text>
      </Pressable>

      <Pressable
        style={styles.card}
        accessibilityRole="button"
        onPress={async () => {
          await clearSession();
          await reload();
          router.replace("/fumbl");
        }}
      >
        <Text style={styles.body}>{l10n("phone.ui.fumbl.sign-out", "Sign out")}</Text>
      </Pressable>
    </ScrollView>
  );
}
