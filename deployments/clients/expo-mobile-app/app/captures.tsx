/**
 * Capture requests near me: the supplier browse for "capture this place". Lists the open capture requests (a
 * marketplace request of kind `capture`, posted from the marketplace app or by an agent) within reach of the phone,
 * nearest first, with the budget, the deadline and the brief. Claiming one makes the request name this person; the
 * phone then drops into Worker mode (robot.tsx) framed as a camera, to go and capture the place and deliver to it.
 * Above them, the requests this person claimed: what is to deliver (Deliver opens Worker mode on it), what waits for
 * the poster, what was sent back and why, and what was paid.
 */
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { getApiKey } from "@/config";
import { getCurrentCoords, type Coords } from "@/presence";
import {
  fetchNearbyCaptureRequests,
  fetchClaimedRequests,
  claimCaptureRequest,
  formatDistance,
  requestRef,
  type CaptureRequest,
} from "@/captures";
import { REPORT_REASONS, blockAccountOf, refusalWords, reportContent } from "@/moderation";
import { l10n, locale } from "@/i18n";

const money = (cents: number) =>
  new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(cents / 100);
const day = (ms: number) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(ms));

export default function Captures() {
  const router = useRouter();
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [loadedCreds, setLoadedCreds] = useState(false);
  const [requests, setRequests] = useState<CaptureRequest[]>([]);
  const [claimed, setClaimed] = useState<CaptureRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState<string | null>(null);
  // The request whose report/block sheet is open, and what a report or a block said when it was done.
  const [sheet, setSheet] = useState<CaptureRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    void getApiKey().then((k) => {
      setApiKey(k);
      setLoadedCreds(true);
    });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setClaimed(await fetchClaimedRequests());
      const coords: Coords | null = await getCurrentCoords();
      if (!coords) {
        setError(l10n("phone.ui.turn-on-location-to-find-capture-requests", "Turn on location to find capture requests near you."));
        setRequests([]);
        return;
      }
      setRequests(await fetchNearbyCaptureRequests({ lat: coords.lat, lng: coords.lng, radiusKm: 25 }));
    } catch (e) {
      setError(e instanceof Error ? e.message : l10n("phone.ui.could-not-load-capture-requests", "Could not load capture requests."));
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (apiKey) void load();
    }, [apiKey, load]),
  );

  // rc "data.capture" frames the phone as a camera (stream only, no arm or control); requestId is what it delivers to.
  const openDelivery = useCallback(
    (r: CaptureRequest) => router.push({ pathname: "/robot", params: { rc: "data.capture", label: r.title, requestId: r.id } }),
    [router],
  );

  const onClaim = useCallback(
    async (r: CaptureRequest) => {
      setClaiming(r.id);
      setError(null);
      try {
        await claimCaptureRequest(r.id);
        setRequests((list) => list.filter((x) => x.id !== r.id));
        setSaid(l10n("phone.ui.claimed-go-to-the-place", "Claimed. The request names you now: go to the place and capture it."));
        void fetchClaimedRequests().then(setClaimed, () => {});
        openDelivery(r);
      } catch (e) {
        setError(e instanceof Error ? e.message : l10n("phone.ui.could-not-claim-this-request", "Could not claim this request."));
      } finally {
        setClaiming(null);
      }
    },
    [openDelivery],
  );

  const act = useCallback(async (run: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    try {
      await run();
      setSheet(null);
      setSaid(done);
    } catch (e) {
      setError(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }, []);

  // The open sheet's ref as a const, so the handlers below keep their narrowing.
  const sheetRef = sheet ? requestRef(sheet) : null;

  if (loadedCreds && !apiKey) {
    return (
      <View style={[styles.fill, styles.center]}>
        <Text style={styles.title}>{l10n("phone.ui.sign-in-to-find-capture-requests", "Sign in to find capture requests")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.connect-your-account-to-claim-requests", "Connect your CommandAGI account in Settings to claim requests near you.")}</Text>
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      <View style={styles.header}>
        <Text style={styles.title}>{l10n("phone.ui.capture-requests", "Capture requests")}</Text>
        <Text style={styles.body}>{l10n("phone.ui.get-paid-to-capture-a-place", "Get paid to capture a place near you.")}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {said ? <Text style={styles.said}>{said}</Text> : null}
      </View>

      <FlatList
        data={requests}
        keyExtractor={(r) => r.id}
        contentContainerStyle={requests.length ? styles.list : styles.listEmpty}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor="#fff" />}
        ListHeaderComponent={
          claimed.length ? (
            <View style={styles.claimed}>
              <Text style={styles.sectionTitle}>{l10n("phone.ui.claimed-by-you", "Claimed by you")}</Text>
              {claimed.map((item) => (
                <View key={item.id} style={styles.card}>
                  <View style={styles.cardMain}>
                    <Text style={styles.cardTitle}>{item.title || l10n("phone.ui.untitled-request", "Untitled request")}</Text>
                    <Text style={styles.cardMeta}>
                      {l10n(
                        "phone.ui.claimed-request-status",
                        "{status, select, claimed {To deliver} delivered {Waiting for the poster} accepted {Paid} rejected {Sent back, closed} expired {Lapsed} other {Closed}}",
                        { status: item.status },
                      )}
                    </Text>
                    {item.rejectedReason ? (
                      <Text style={styles.cardMeta}>{l10n("phone.ui.sent-back-reason", "Sent back: {reason}", { reason: item.rejectedReason })}</Text>
                    ) : null}
                    <Text style={styles.price}>{money(item.budgetCents)}</Text>
                  </View>
                  {item.status === "claimed" ? (
                    <Pressable onPress={() => openDelivery(item)} style={styles.claimBtn}>
                      <Text style={styles.claimText}>{l10n("phone.ui.deliver", "Deliver")}</Text>
                    </Pressable>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null
        }
        ListEmptyComponent={
          loading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.empty}>{l10n("phone.ui.no-capture-requests-near-you", "No capture requests near you right now.")}</Text>
          )
        }
        renderItem={({ item }) => {
          const dist = formatDistance(item.distanceM ?? null);
          return (
            <View style={styles.card}>
              <View style={styles.cardMain}>
                <Text style={styles.cardTitle}>{item.title || l10n("phone.ui.untitled-request", "Untitled request")}</Text>
                <View style={styles.badges}>
                  {dist ? (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{dist}</Text>
                    </View>
                  ) : null}
                  {item.deadline ? (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{l10n("phone.ui.due-date", "due {date}", { date: day(item.deadline) })}</Text>
                    </View>
                  ) : null}
                </View>
                {item.brief ? (
                  <Text style={styles.cardMeta} numberOfLines={2}>
                    {item.brief}
                  </Text>
                ) : null}
                <Text style={styles.price}>{money(item.budgetCents)}</Text>
              </View>
              <View style={styles.cardActions}>
                <Pressable
                  disabled={claiming === item.id}
                  onPress={() => void onClaim(item)}
                  style={[styles.claimBtn, claiming === item.id && styles.claimBtnDisabled]}
                >
                  <Text style={styles.claimText}>{claiming === item.id ? "…" : l10n("phone.ui.claim", "Claim")}</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setSaid(null);
                    setSheet(item);
                  }}
                  accessibilityLabel={l10n("phone.ui.report-or-block", "report or block")}
                  style={styles.moreBtn}
                >
                  <Text style={styles.moreText}>⋯</Text>
                </Pressable>
              </View>
            </View>
          );
        }}
      />

      <Modal visible={!!sheet} transparent animationType="fade" onRequestClose={() => setSheet(null)}>
        <Pressable style={styles.backdrop} onPress={() => setSheet(null)}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            <Text style={styles.sheetTitle}>{l10n("phone.ui.report-this-request", "Report this request")}</Text>
            {REPORT_REASONS.map((r) => (
              <Pressable
                key={r.id}
                disabled={busy || !sheetRef}
                onPress={() =>
                  sheetRef &&
                  void act(
                    () => reportContent({ ref: sheetRef, reason: r.id }),
                    l10n("phone.ui.reported-we-review-every-report", "Reported. We review every report within 24 hours."),
                  )
                }
              >
                <Text style={styles.sheetRow}>{r.label()}</Text>
              </Pressable>
            ))}
            <Pressable
              disabled={busy || !sheetRef}
              onPress={() =>
                sheetRef &&
                void act(async () => {
                  await blockAccountOf(sheetRef);
                  await load();
                }, l10n("phone.ui.blocked-their-requests-are-hidden", "Blocked. Their requests are hidden from you."))
              }
            >
              <Text style={[styles.sheetRow, styles.sheetDanger]}>
                {l10n("phone.ui.block-this-account", "Block this account")}</Text>
            </Pressable>
            <Pressable onPress={() => setSheet(null)}>
              <Text style={[styles.sheetRow, styles.sheetCancel]}>{l10n("phone.ui.cancel", "Cancel")}</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#0a0a0a" },
  center: { alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  title: { color: "#fff", fontSize: 18, fontWeight: "700" },
  body: { color: "#ccc", fontSize: 14, marginTop: 4 },
  header: {
    padding: 18,
    gap: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#222",
  },
  list: { padding: 16, gap: 12 },
  claimed: { gap: 12, marginBottom: 12 },
  sectionTitle: { color: "#fff", fontSize: 15, fontWeight: "700" },
  listEmpty: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  empty: { color: "#777", fontSize: 14 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#121212",
    borderRadius: 16,
    padding: 16,
  },
  cardMain: { flex: 1, gap: 6 },
  cardTitle: { color: "#fff", fontSize: 16, fontWeight: "700" },
  badges: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  badge: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#333",
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  badgeText: { color: "#aaa", fontSize: 12, fontWeight: "600" },
  cardMeta: { color: "#888", fontSize: 13 },
  price: { color: "#7bd88f", fontSize: 14, fontWeight: "700", marginTop: 2 },
  cardActions: { alignItems: "center", gap: 10 },
  moreBtn: { paddingHorizontal: 10, paddingVertical: 4 },
  moreText: { color: "#888", fontSize: 20, fontWeight: "700" },
  said: { color: "#7bd88f", fontSize: 13, marginTop: 6 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "flex-end" },
  sheet: { backgroundColor: "#161616", borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 20, gap: 14 },
  sheetTitle: { color: "#fff", fontSize: 16, fontWeight: "700", marginBottom: 2 },
  sheetRow: { color: "#eee", fontSize: 15, paddingVertical: 6 },
  sheetDanger: { color: "#ff6b6b", fontWeight: "700" },
  sheetCancel: { color: "#888" },
  claimBtn: {
    backgroundColor: "#fff",
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 999,
  },
  claimBtnDisabled: { opacity: 0.4 },
  claimText: { color: "#000", fontWeight: "700" },
  error: { color: "#ff6b6b", fontSize: 13, marginTop: 6 },
});
