/**
 * Workforce onboarding — the adaptive multi-stage modal that joins a person to the first-party
 * CommandAGI workforce (docs/architecture/economy/WORKER_MODE.md §3 lifecycle, §5 consent). The streamlined self-serve
 * path into the supply side; native + mobile-first and *adaptive*: it skips steps the account already
 * satisfies (kinds pre-filled by an org, permissions already granted, payouts already live/routed).
 *
 * Steps:
 *   1. Explain — join the CommandAGI workforce: camera + location + on-screen instructions; you're a
 *      legal entity responsible for your own conduct.
 *   2. Permissions — request camera + location.
 *   3. Profile — country + which kinds (robot / humanoid / human gig); prefilled from status.
 *   4. Consent — the worker-agreement checkbox → POST /worker/enable { agreed: true } (joins the
 *      first-party workforce + records consent).
 *   5. Payouts — Model A (paid directly): open the web Stripe Connect onboarding in a browser. Model B
 *      (org-managed): skipped — the org is paid. Then we're ready and dismiss.
 *
 * On finish it routes back to /jobs (the worker home). Matches the existing native screens' dark
 * palette + pill controls; no emojis (house design).
 */
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useCameraPermissions } from "expo-camera";
import * as WebBrowser from "expo-web-browser";
import { requestLocationPermission } from "@/presence";
import { useWorkerStatus } from "@/useWorkerStatus";
import {
  enableWorker,
  workerConnectUrl,
  saveProviderProfile,
  type WorkerKind,
  type WorkerStatus,
} from "@/worker";
import { l10n } from "@/i18n";

/** The kinds a phone-as-worker can fill (mirrors jobs.tsx CLASS_OPTIONS, but as worker profile kinds). */
const KIND_OPTIONS: { id: WorkerKind; label: string; desc: string }[] = [
  { id: "robot", label: l10n("phone.ui.robot", "Robot"), desc: l10n("phone.ui.teleoperated-follow-on-screen-control-actions", "Teleoperated — follow on-screen control actions.") },
  { id: "humanoid", label: l10n("phone.ui.humanoid", "Humanoid"), desc: l10n("phone.ui.whole-body-teleop-tasks", "Whole-body teleop tasks.") },
  { id: "human-gig", label: l10n("phone.ui.human-gig", "Human gig"), desc: l10n("phone.ui.located-errands-in-person-tasks", "Located errands & in-person tasks.") },
];

/** Country codes offered (kept short; the web flow handles the full Stripe-supported set). */
const COUNTRIES = ["US", "CA", "GB", "AU", "DE", "FR", "IE", "NL", "ES", "IT"];

type StepId = "explain" | "permissions" | "profile" | "consent" | "payouts";

export default function WorkerOnboarding() {
  const router = useRouter();
  const { status, loading: statusLoading, signedIn, refresh, setStatus } = useWorkerStatus();
  const [camPermission, requestCamPermission] = useCameraPermissions();

  const [locGranted, setLocGranted] = useState<boolean | null>(null);
  const [country, setCountry] = useState<string>("US");
  const [kinds, setKinds] = useState<WorkerKind[]>([]);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const [primed, setPrimed] = useState(false);

  // Prefill profile from the account's existing status once it loads (org may have filled it in).
  useEffect(() => {
    if (!status) return;
    if (status.country) setCountry(status.country);
    const existing = status.providerKinds
      .map((k) => normalizeKind(k))
      .filter((k): k is WorkerKind => k !== null);
    if (existing.length) setKinds((prev) => (prev.length ? prev : existing));
  }, [status]);

  // Build the *adaptive* step list: drop steps already satisfied (permissions granted, profile filled,
  // already enabled/agreed, payouts live). Recomputed as we learn permission/status state.
  const camOk = !!camPermission?.granted;
  const permsOk = camOk && locGranted === true;
  const profileOk = !!status.country && status.providerKinds.length > 0;
  const enabledOk = status.workerEnabled;
  // Managed (Model B) workers are paid via their org — no personal payout account, so skip the step.
  const payoutsOk = status.payoutsEnabled || !!status.managedByOrgId;

  const steps = useMemo<StepId[]>(() => {
    const s: StepId[] = ["explain"];
    if (!permsOk) s.push("permissions");
    if (!profileOk) s.push("profile");
    if (!enabledOk) s.push("consent");
    if (!payoutsOk) s.push("payouts");
    // Always keep at least one actionable step beyond explain so the modal isn't a dead-end.
    return s;
  }, [permsOk, profileOk, enabledOk, payoutsOk]);

  // Clamp the cursor if the step list shrinks (e.g. a permission was just granted).
  useEffect(() => {
    if (stepIdx > steps.length - 1) setStepIdx(Math.max(0, steps.length - 1));
  }, [steps.length, stepIdx]);

  const step = steps[Math.min(stepIdx, steps.length - 1)];
  const isLast = stepIdx >= steps.length - 1;

  // If the account is already fully ready, bounce straight to Jobs (no modal needed). Readiness is the
  // server's `needsOnboarding` (accounts for org-managed payouts + the member's own consent).
  useEffect(() => {
    if (!primed && !statusLoading && signedIn && status.workerEnabled && !status.needsOnboarding) {
      router.replace("/jobs");
    }
  }, [primed, statusLoading, signedIn, status.workerEnabled, status.needsOnboarding, router]);

  // Mark primed once we've seen a real load, so the auto-bounce only fires on a genuinely-ready
  // account, not the empty default before the first fetch.
  useEffect(() => {
    if (!statusLoading && signedIn != null) setPrimed(true);
  }, [statusLoading, signedIn]);

  function toggleKind(k: WorkerKind) {
    setKinds((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));
  }

  async function grantPermissions() {
    setError(null);
    setBusy(true);
    try {
      if (!camOk) await requestCamPermission();
      const loc = await requestLocationPermission();
      setLocGranted(loc);
    } catch (e) {
      setError(e instanceof Error ? e.message : l10n("phone.ui.could-not-request-permissions", "Could not request permissions."));
    } finally {
      setBusy(false);
    }
  }

  /** Save the in-app profile (country + kinds). The API worker's `/connect/profile` is the system of
   *  record for this; from mobile we persist it as part of enable (the kinds ride to the server via
   *  the web Connect step). For now we keep it client-side and let the web flow confirm it. */
  function profileChosen(): boolean {
    return !!country && kinds.length > 0;
  }

  async function doEnable(): Promise<WorkerStatus | null> {
    setError(null);
    setBusy(true);
    try {
      const next = await enableWorker();
      setStatus(next);
      return next;
    } catch (e) {
      setError(e instanceof Error ? e.message : l10n("phone.ui.could-not-join-the-workforce-please", "Could not join the workforce. Please try again."));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function openConnect() {
    setError(null);
    setBusy(true);
    try {
      const url = await workerConnectUrl();
      await WebBrowser.openBrowserAsync(url);
      // Returning from the browser: re-pull status so payouts-enabled reflects.
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : l10n("phone.ui.could-not-open-payouts-setup", "Could not open payouts setup."));
    } finally {
      setBusy(false);
    }
  }

  async function onPrimary() {
    switch (step) {
      case "explain":
        next();
        break;
      case "permissions":
        await grantPermissions();
        break;
      case "profile":
        if (profileChosen()) {
          // Persist country + kinds to the seller account (real save, not client-side only), then
          // advance. A failure surfaces but doesn't block — the web Connect step reconfirms it.
          setBusy(true);
          try {
            await saveProviderProfile({ country, providerKinds: kinds });
            setStatus({ ...status, country, providerKinds: kinds, profileCompletedAt: Date.now() });
          } catch (e) {
            setError(e instanceof Error ? e.message : l10n("phone.ui.couldn-t-save-your-profile", "Couldn't save your profile."));
          } finally {
            setBusy(false);
          }
          next();
        }
        break;
      case "consent": {
        const s = await doEnable();
        if (s) {
          if (s.payoutsEnabled) finish();
          else next();
        }
        break;
      }
      case "payouts":
        await openConnect();
        break;
    }
  }

  function next() {
    setStepIdx((i) => Math.min(i + 1, steps.length - 1));
  }
  function back() {
    if (stepIdx === 0) router.back();
    else setStepIdx((i) => Math.max(0, i - 1));
  }
  function finish() {
    router.replace("/jobs");
  }

  // Whether the primary button is enabled for the current step.
  const canPrimary = step === "profile" ? profileChosen() : step === "consent" ? agreed : !busy;

  const primaryLabel = primaryLabelFor(step, { busy, payoutsOk });

  if (signedIn === false) {
    return (
      <View style={[styles.fill, styles.center]}>
        <Text style={styles.title}>{l10n("phone.ui.sign-in-first", "Sign in first")}</Text>
        <Text style={styles.body}>{l10n("phone.ui.connect-your-commandagi-account-in-settings-4", "Connect your CommandAGI account in Settings to set up work.")}</Text>
      </View>
    );
  }

  if (statusLoading && !primed) {
    return (
      <View style={[styles.fill, styles.center]}>
        <ActivityIndicator color="#fff" />
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      {/* progress dots */}
      <View style={styles.dots}>
        {steps.map((s, i) => (
          <View key={s} style={[styles.dot, i <= stepIdx && styles.dotOn]} />
        ))}
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {step === "explain" && (
          <View style={styles.section}>
            <Text style={styles.title}>{l10n("phone.ui.join-the-commandagi-workforce", "Join the CommandAGI workforce")}</Text>
            <Text style={styles.body}>
              {l10n("phone.ui.put-this-phone-online-and-get", "Put this phone online and get paid for nearby jobs. You stream its camera, share your location for nearby jobs, and follow the on-screen actions the platform sends down. Join or leave anytime.")}</Text>
            <View style={styles.bullets}>
              <Bullet title={l10n("phone.ui.camera", "Camera")}>{l10n("phone.ui.your-camera-streams-while-you-re", "Your camera streams while you're on a job.")}</Bullet>
              <Bullet title={l10n("phone.ui.location", "Location")}>
                {l10n("phone.ui.used-to-match-nearby-jobs-only", "Used to match nearby jobs — only while you're online.")}</Bullet>
              <Bullet title={l10n("phone.ui.on-screen-actions", "On-screen actions")}>
                {l10n("phone.ui.the-platform-shows-you-what-to", "The platform shows you what to do; you do it.")}</Bullet>
            </View>
            <Text style={styles.note}>
              {l10n("phone.ui.you-act-as-a-legal-entity", "You act as a legal entity, responsible for your own conduct and (when paid directly) your own taxes. CommandAGI is the marketplace; you supply the work.")}</Text>
          </View>
        )}

        {step === "permissions" && (
          <View style={styles.section}>
            <Text style={styles.title}>{l10n("phone.ui.permissions", "Permissions")}</Text>
            <Text style={styles.body}>
              {l10n("phone.ui.working-needs-your-camera-to-stream", "Working needs your camera (to stream) and location (to find nearby jobs).")}</Text>
            <View style={styles.bullets}>
              <Perm label={l10n("phone.ui.camera", "Camera")} ok={camOk} />
              <Perm label={l10n("phone.ui.location", "Location")} ok={locGranted === true} />
            </View>
            {camPermission && !camPermission.canAskAgain && !camOk ? (
              <Text style={styles.note}>
                {l10n("phone.ui.camera-access-is-blocked-enable-it-in-phone-settings", "Camera access is blocked. Enable it for CommandAGI in your phone settings.")}</Text>
            ) : null}
            {locGranted === false ? (
              <Text style={styles.note}>
                {l10n("phone.ui.location-was-declined-you-can-still", "Location was declined — you can still set up work, but you won't get nearby jobs until you grant it.")}</Text>
            ) : null}
          </View>
        )}

        {step === "profile" && (
          <View style={styles.section}>
            <Text style={styles.title}>{l10n("phone.ui.your-profile", "Your profile")}</Text>
            <Text style={styles.body}>{l10n("phone.ui.where-are-you-based-and-what", "Where are you based, and what will you supply?")}</Text>

            <Text style={styles.label}>{l10n("phone.ui.country", "Country")}</Text>
            <View style={styles.chips}>
              {COUNTRIES.map((c) => {
                const on = country === c;
                return (
                  <Pressable
                    key={c}
                    onPress={() => setCountry(c)}
                    style={[styles.chip, on && styles.chipOn]}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{c}</Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.label}>{l10n("phone.ui.what-will-you-supply", "What will you supply?")}</Text>
            <View style={styles.kindList}>
              {KIND_OPTIONS.map((k) => {
                const on = kinds.includes(k.id);
                return (
                  <Pressable
                    key={k.id}
                    onPress={() => toggleKind(k.id)}
                    style={[styles.kindCard, on && styles.kindCardOn]}
                  >
                    <View style={styles.kindMain}>
                      <Text style={[styles.kindLabel, on && styles.kindLabelOn]}>{k.label}</Text>
                      <Text style={styles.kindDesc}>{k.desc}</Text>
                    </View>
                    <View style={[styles.check, on && styles.checkOn]}>
                      {on ? <Text style={styles.checkMark}>✓</Text> : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}

        {step === "consent" && (
          <View style={styles.section}>
            <Text style={styles.title}>{l10n("phone.ui.worker-agreement", "Worker agreement")}</Text>
            <Text style={styles.body}>
              {l10n("phone.ui.activating-work-records-your-acceptance-of", "Activating work records your acceptance of the worker agreement.")}</Text>
            <View style={styles.bullets}>
              <Bullet title={l10n("phone.ui.legal-entity", "Legal entity")}>
                {l10n("phone.ui.you-re-responsible-for-your-own", "You're responsible for your own conduct and taxes (when paid directly).")}</Bullet>
              <Bullet title={l10n("phone.ui.capture-consent", "Capture consent")}>
                {l10n("phone.ui.you-consent-to-camera-location-audio", "You consent to camera / location / audio capture during engagements, and its moderation & retention.")}</Bullet>
              <Bullet title={l10n("phone.ui.no-illegal-content", "No illegal content")}>
                {l10n("phone.ui.you-will-not-capture-or-transmit", "You will not capture or transmit illegal content.")}</Bullet>
            </View>
            <Pressable style={styles.consentRow} onPress={() => setAgreed((a) => !a)}>
              <View style={[styles.check, agreed && styles.checkOn]}>
                {agreed ? <Text style={styles.checkMark}>✓</Text> : null}
              </View>
              <Text style={styles.consentText}>
                {l10n("phone.ui.i-have-read-and-agree-to", "I have read and agree to the worker agreement and data policy, and I consent to the liability and legal obligations of supplying labor through CommandAGI.")}</Text>
            </Pressable>
          </View>
        )}

        {step === "payouts" && (
          <View style={styles.section}>
            <Text style={styles.title}>{l10n("phone.ui.set-up-payouts", "Set up payouts")}</Text>
            {status.managedByOrgId ? (
              <Text style={styles.body}>
                {l10n("phone.ui.you-re-managed-by-an-organization", "You're managed by an organization, so your earnings settle to them — no personal payout setup needed. You're ready to work.")}</Text>
            ) : (
              <>
                <Text style={styles.body}>
                  {l10n("phone.ui.last-step-verify-your-identity-and", "Last step: verify your identity and bank with our payments partner, Stripe. It opens in your browser and brings you right back.")}</Text>
                <Text style={styles.note}>
                  {l10n("phone.ui.commandagi-never-sees-your-bank-details", "CommandAGI never sees your bank details or government IDs — Stripe collects them directly; we only get a \"ready to pay out\" signal back.")}</Text>
              </>
            )}
          </View>
        )}

        {error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>

      {/* footer */}
      <View style={styles.footer}>
        <Pressable onPress={back} disabled={busy} hitSlop={8}>
          <Text style={styles.backText}>{stepIdx === 0 ? l10n("phone.ui.cancel", "Cancel") : l10n("phone.ui.back", "Back")}</Text>
        </Pressable>
        {step === "payouts" && status.managedByOrgId ? (
          <Pressable style={styles.primary} onPress={finish}>
            <Text style={styles.primaryText}>{l10n("phone.ui.start-working", "Start working")}</Text>
          </Pressable>
        ) : (
          <Pressable
            style={[styles.primary, !canPrimary && styles.primaryDisabled]}
            disabled={!canPrimary}
            onPress={() => void onPrimary()}
          >
            <Text style={styles.primaryText}>{primaryLabel}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

function primaryLabelFor(step: StepId, opts: { busy: boolean; payoutsOk: boolean }): string {
  if (opts.busy) {
    if (step === "payouts") return "Opening…";
    if (step === "consent") return "Enabling…";
    if (step === "permissions") return "Requesting…";
  }
  switch (step) {
    case "explain":
      return "Continue";
    case "permissions":
      return l10n("phone.ui.grant-access", "Grant access");
    case "profile":
      return "Continue";
    case "consent":
      return "Agree & enable";
    case "payouts":
      return l10n("phone.ui.connect-with-stripe", "Connect with Stripe");
  }
}

/** Map a server provider-kind string to a worker kind, tolerating a few aliases. */
function normalizeKind(k: string): WorkerKind | null {
  const v = k.toLowerCase();
  if (v === "robot") return "robot";
  if (v === "humanoid") return "humanoid";
  if (v === "human-gig" || v === "human" || v === "gig" || v === "phone") return "human-gig";
  return null;
}

function Bullet({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.bulletRow}>
      <View style={styles.bulletDot} />
      <View style={styles.bulletMain}>
        <Text style={styles.bulletTitle}>{title}</Text>
        <Text style={styles.bulletBody}>{children}</Text>
      </View>
    </View>
  );
}

function Perm({ label, ok }: { label: string; ok: boolean }) {
  return (
    <View style={styles.bulletRow}>
      <View style={[styles.permDot, ok && styles.permDotOk]} />
      <Text style={styles.permLabel}>
        {label} · {ok ? l10n("phone.ui.granted", "granted") : l10n("phone.ui.needed", "needed")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#0a0a0a" },
  center: { alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  dots: { flexDirection: "row", gap: 6, paddingHorizontal: 20, paddingTop: 16 },
  dot: { flex: 1, height: 4, borderRadius: 999, backgroundColor: "#333" },
  dotOn: { backgroundColor: "#fff" },
  content: { padding: 24, gap: 20 },
  section: { gap: 16 },
  title: { color: "#fff", fontSize: 24, fontWeight: "800" },
  body: { color: "#ccc", fontSize: 15, lineHeight: 21 },
  note: { color: "#888", fontSize: 13, lineHeight: 19 },
  label: { color: "#aaa", fontSize: 13, fontWeight: "600", marginTop: 4 },
  bullets: { gap: 14 },
  bulletRow: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  bulletDot: { width: 7, height: 7, borderRadius: 999, backgroundColor: "#fff", marginTop: 6 },
  bulletMain: { flex: 1, gap: 2 },
  bulletTitle: { color: "#fff", fontSize: 15, fontWeight: "700" },
  bulletBody: { color: "#999", fontSize: 14, lineHeight: 20 },
  permDot: { width: 9, height: 9, borderRadius: 999, backgroundColor: "#666", marginTop: 5 },
  permDotOk: { backgroundColor: "#7bd88f" },
  permLabel: { color: "#ddd", fontSize: 15 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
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
  kindList: { gap: 10 },
  kindCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "#121212",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#222",
    padding: 16,
  },
  kindCardOn: { borderColor: "#fff" },
  kindMain: { flex: 1, gap: 3 },
  kindLabel: { color: "#fff", fontSize: 16, fontWeight: "700" },
  kindLabelOn: { color: "#fff" },
  kindDesc: { color: "#888", fontSize: 13 },
  check: {
    width: 24,
    height: 24,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#444",
    alignItems: "center",
    justifyContent: "center",
  },
  checkOn: { backgroundColor: "#fff", borderColor: "#fff" },
  checkMark: { color: "#000", fontSize: 14, fontWeight: "800" },
  consentRow: {
    flexDirection: "row",
    gap: 12,
    alignItems: "flex-start",
    backgroundColor: "#121212",
    borderRadius: 16,
    padding: 16,
  },
  consentText: { flex: 1, color: "#ddd", fontSize: 14, lineHeight: 20 },
  error: { color: "#ff6b6b", fontSize: 14 },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 24,
    paddingTop: 14,
    paddingBottom: 28,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#222",
  },
  backText: { color: "#888", fontSize: 15 },
  primary: {
    backgroundColor: "#fff",
    paddingHorizontal: 22,
    paddingVertical: 13,
    borderRadius: 999,
  },
  primaryDisabled: { opacity: 0.4 },
  primaryText: { color: "#000", fontSize: 15, fontWeight: "700" },
});
