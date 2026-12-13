/**
 * Jobs near me — the supplier screen. Flip "Available" to advertise this phone as a nearby supplier
 * (heartbeats location + the classes it fills via `useAvailability`). An independently enabled
 * push enrollment may be refreshed so the platform can ping you when a geo-pinned job lands nearby.
 * Below, a live list of nearby jobs from `/jobs/nearby`, each with an Accept button
 * (`POST /markets/:id/orders/:orderId/accept`).
 *
 * A phone is a human/robot actuator, so the default class is `byo.robot`; you can also opt into the
 * humanoid and located human-gig (seat.*) classes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { getApiKey } from "@/config";
import { useAvailability, getCurrentCoords, DEFAULT_RADIUS_M, type Coords } from "@/presence";
import { acceptJob, fetchNearbyJobs, formatDistance, jobLabel, type JobWithDistance } from "@/jobs";
import { refreshExistingMobilePushEnrollment } from "@/push";
import { useWorkerStatus } from "@/useWorkerStatus";
import { workerReady, setWorkforceActive } from "@/worker";
import { l10n } from "@/i18n";

/** Selectable supplier classes a phone can fill. */
const CLASS_OPTIONS: { id: string; label: string }[] = [
  { id: "byo.robot", label: l10n("phone.ui.robot", "Robot") },
  { id: "robot.humanoid", label: l10n("phone.ui.humanoid", "Humanoid") },
  { id: "seat.human", label: l10n("phone.ui.human-gig", "Human gig") },
];

export default function Jobs() {
  const router = useRouter();
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [loadedCreds, setLoadedCreds] = useState(false);
  const [jobs, setJobs] = useState<JobWithDistance[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<Record<string, boolean>>({});
  const lastCoords = useRef<Coords | null>(null);

  const worker = useWorkerStatus();
  const availability = useAvailability({ radiusM: DEFAULT_RADIUS_M });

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
      const coords = await getCurrentCoords();
      if (coords) lastCoords.current = coords;
      const list = await fetchNearbyJobs({
        lat: coords?.lat,
        lng: coords?.lng,
        radiusM: DEFAULT_RADIUS_M,
      });
      setJobs(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : l10n("phone.ui.could-not-load-jobs", "Could not load jobs."));
    } finally {
      setLoading(false);
    }
  }, []);

  // Load on focus (when signed in).
  useFocusEffect(
    useCallback(() => {
      if (apiKey) void load();
    }, [apiKey, load]),
  );

  // Refresh an existing owner-controlled enrollment when going online. This never requests
  // permission or creates an enrollment; those actions live only in visible Settings.
  useEffect(() => {
    if (availability.online && apiKey) void refreshExistingMobilePushEnrollment();
  }, [availability.online, apiKey]);

  // Refresh the list shortly after going online (so you immediately see what's around).
  useEffect(() => {
    if (availability.online && apiKey) void load();
  }, [availability.online, apiKey, load]);

  const toggleClass = useCallback(
    (id: string) => {
      const has = availability.classes.includes(id);
      const next = has
        ? availability.classes.filter((c) => c !== id)
        : [...availability.classes, id];
      // Never leave the supplier with zero classes; default back to robot.
      availability.setClasses(next.length ? next : ["byo.robot"]);
    },
    [availability],
  );

  // Pause/resume one workforce. The master Available switch gates all of them; this picks which pools
  // you supply while online. Optimistic, reconciled from the server response.
  const [wfBusy, setWfBusy] = useState<string | null>(null);
  const toggleWorkforce = useCallback(
    (orgId: string, active: boolean) => {
      setWfBusy(orgId);
      worker.setStatus({
        ...worker.status,
        workforces: worker.status.workforces.map((w) => (w.orgId === orgId ? { ...w, active } : w)),
      });
      void setWorkforceActive(orgId, active)
        .then((next) => worker.setStatus(next))
        .catch(() => void worker.refresh())
        .finally(() => setWfBusy(null));
    },
    [worker],
  );

  const onAccept = useCallback(
    async (job: JobWithDistance) => {
      setAccepting(job.id);
      setError(null);
      try {
        const res = await acceptJob(job);
        setAccepted((prev) => ({ ...prev, [job.id]: res.accepted }));
        // Accepting drops straight into Worker mode for this job: a fulfilled job hands the phone over
        // as the embodiment it asked for (camera / robot / human), carrying the job.
        if (res.accepted) {
          router.push({
            pathname: "/robot",
            params: { jobId: job.id, rc: job.resourceClass, label: jobLabel(job) },
          });
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : l10n("phone.ui.could-not-accept-job", "Could not accept job."));
      } finally {
        setAccepting(null);
      }
    },
    [router],
  );

  if (loadedCreds && !apiKey) {
    return (
      <View style={[styles.fill, styles.center]}>
        <Text style={styles.title}>{l10n("phone.ui.sign-in-to-find-jobs", "Sign in to find jobs")}</Text>
        <Text style={styles.body}>
          {l10n("phone.ui.connect-your-commandagi-account-in-settings-2", "Connect your CommandAGI account in Settings to go online and accept nearby jobs.")}</Text>
      </View>
    );
  }

  // Gate the supplier surface on work status: an account that isn't fully set up sees a CTA into
  // the onboarding modal instead of the live jobs list (docs/architecture/economy/WORKER_MODE.md §9). We wait for the
  // status to load to avoid flashing the CTA at an already-onboarded worker. Joining is self-serve —
  // the flagship is the first-party CommandAGI workforce.
  if (apiKey && worker.loaded && !workerReady(worker.status)) {
    const enabledNeedsSetup = worker.status.workerEnabled;
    return (
      <View style={[styles.fill, styles.center]}>
        <Text style={styles.title}>
          {enabledNeedsSetup ? l10n("phone.ui.finish-workforce-setup", "Finish workforce setup") : l10n("phone.ui.join-the-commandagi-workforce", "Join the CommandAGI workforce")}
        </Text>
        <Text style={styles.body}>
          {enabledNeedsSetup ? l10n("phone.ui.you-re-in-finish-the-remaining", "You're in — finish the remaining setup steps to start accepting nearby jobs.") : l10n("phone.ui.join-the-commandagi-workforce-to-put", "Join the CommandAGI workforce to put this phone online and get paid for nearby jobs. Join or leave anytime.")}
        </Text>
        <Pressable style={styles.acceptBtn} onPress={() => router.push("/worker-onboarding")}>
          <Text style={styles.acceptText}>{enabledNeedsSetup ? l10n("phone.ui.continue-setup", "Continue setup") : l10n("phone.ui.join", "Join")}</Text>
        </Pressable>
        {worker.error ? <Text style={styles.error}>{worker.error}</Text> : null}
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      <View style={styles.header}>
        <View style={styles.availRow}>
          <View>
            <Text style={styles.availTitle}>{l10n("phone.ui.available", "Available")}</Text>
            <Text style={styles.availSub}>
              {availability.online ? l10n("phone.ui.you-re-online-for-nearby-jobs", "You're online for nearby jobs") : l10n("phone.ui.go-online-to-get-pinged", "Go online to get pinged")}
            </Text>
          </View>
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: availability.online }}
            disabled={availability.busy}
            onPress={() => void availability.setOnline()}
            style={[
              styles.toggle,
              availability.online && styles.toggleOn,
              availability.busy && styles.toggleBusy,
            ]}
          >
            <View style={[styles.knob, availability.online && styles.knobOn]} />
          </Pressable>
        </View>

        <View style={styles.classes}>
          {CLASS_OPTIONS.map((c) => {
            const on = availability.classes.includes(c.id);
            return (
              <Pressable
                key={c.id}
                onPress={() => toggleClass(c.id)}
                style={[styles.chip, on && styles.chipOn]}
              >
                <Text style={[styles.chipText, on && styles.chipTextOn]}>{c.label}</Text>
              </Pressable>
            );
          })}
        </View>

        {/* Per-workforce presence — the Available switch above gates all of these. While online you
            supply only the pools left active; located jobs reach you only from active pools. */}
        {worker.status.workforces.length > 0 ? (
          <View style={[styles.workforces, !availability.online && styles.workforcesOff]}>
            <Text style={styles.workforcesLabel}>
              {availability.online ? l10n("phone.ui.supplying", "Supplying") : l10n("phone.ui.workforces-go-online-to-supply", "Workforces (go online to supply)")}
            </Text>
            {worker.status.workforces.map((w) => (
              <View key={w.orgId} style={styles.wfRow}>
                <Text style={styles.wfName} numberOfLines={1}>
                  {w.name}
                </Text>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityState={{ checked: w.active }}
                  disabled={!availability.online || wfBusy === w.orgId}
                  onPress={() => toggleWorkforce(w.orgId, !w.active)}
                  style={[styles.toggleSm, w.active && availability.online && styles.toggleOn]}
                >
                  <View style={[styles.knobSm, w.active && styles.knobOn]} />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}

        {availability.error ? <Text style={styles.error}>{availability.error}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>

      <FlatList
        data={jobs}
        keyExtractor={(j) => j.id}
        contentContainerStyle={jobs.length ? styles.list : styles.listEmpty}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor="#fff" />}
        ListEmptyComponent={
          loading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.empty}>{l10n("phone.ui.no-jobs-near-you-right-now", "No jobs near you right now.")}</Text>
          )
        }
        renderItem={({ item }) => {
          const dist = formatDistance(item.distanceM);
          const isAccepted = accepted[item.id];
          return (
            <View style={styles.jobCard}>
              <View style={styles.jobMain}>
                <Text style={styles.jobLabel}>{jobLabel(item)}</Text>
                <Text style={styles.jobMeta}>
                  {item.resourceClass}
                  {dist ? ` · ${dist}` : ""}
                  {item.job?.estMinutes
                    ? ` · ${l10n("phone.ui.about-minutes-min", "~{minutes} min", { minutes: item.job.estMinutes })}`
                    : ""}
                </Text>
                <Text style={styles.price}>
                  {l10n("phone.ui.price-credits-per-minute", "{price} credits/min", { price: item.price })}
                </Text>
              </View>
              <Pressable
                disabled={accepting === item.id || isAccepted}
                onPress={() => void onAccept(item)}
                style={[
                  styles.acceptBtn,
                  (accepting === item.id || isAccepted) && styles.acceptBtnDisabled,
                ]}
              >
                <Text style={styles.acceptText}>
                  {isAccepted ? l10n("phone.ui.accepted", "Accepted") : accepting === item.id ? "…" : l10n("phone.ui.accept", "Accept")}
                </Text>
              </Pressable>
            </View>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#0a0a0a" },
  center: { alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  title: { color: "#fff", fontSize: 18, fontWeight: "700", textAlign: "center" },
  body: { color: "#ccc", fontSize: 15, textAlign: "center" },
  header: {
    padding: 18,
    gap: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#222",
  },
  availRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  availTitle: { color: "#fff", fontSize: 17, fontWeight: "700" },
  availSub: { color: "#999", fontSize: 13, marginTop: 2 },
  toggle: {
    width: 52,
    height: 31,
    borderRadius: 999,
    backgroundColor: "#333",
    padding: 3,
    justifyContent: "center",
  },
  toggleOn: { backgroundColor: "#7bd88f" },
  toggleBusy: { opacity: 0.6 },
  knob: { width: 25, height: 25, borderRadius: 999, backgroundColor: "#fff" },
  knobOn: { alignSelf: "flex-end" },
  classes: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  workforces: { gap: 8, marginTop: 4 },
  workforcesOff: { opacity: 0.5 },
  workforcesLabel: { color: "#888", fontSize: 12, textTransform: "uppercase", letterSpacing: 0.5 },
  wfRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  wfName: { color: "#eee", fontSize: 15, flexShrink: 1 },
  toggleSm: {
    width: 44,
    height: 26,
    borderRadius: 999,
    backgroundColor: "#333",
    padding: 3,
    justifyContent: "center",
  },
  knobSm: { width: 20, height: 20, borderRadius: 999, backgroundColor: "#fff" },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#333",
  },
  chipOn: { backgroundColor: "#fff", borderColor: "#fff" },
  chipText: { color: "#aaa", fontSize: 13, fontWeight: "600" },
  chipTextOn: { color: "#000" },
  list: { padding: 16, gap: 12 },
  listEmpty: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  empty: { color: "#777", fontSize: 14 },
  jobCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#121212",
    borderRadius: 16,
    padding: 16,
  },
  jobMain: { flex: 1, gap: 4 },
  jobLabel: { color: "#fff", fontSize: 16, fontWeight: "700", textTransform: "capitalize" },
  jobMeta: { color: "#888", fontSize: 13 },
  price: { color: "#7bd88f", fontSize: 14, fontWeight: "600", marginTop: 2 },
  acceptBtn: {
    backgroundColor: "#fff",
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 999,
  },
  acceptBtnDisabled: { opacity: 0.5 },
  acceptText: { color: "#000", fontWeight: "700" },
  error: { color: "#ff6b6b", fontSize: 13 },
});
