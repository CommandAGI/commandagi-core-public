/**
 * Settings — connect the phone to a CommandAGI account.
 *
 * Primary path is the real OAuth2 + PKCE sign-in (`useSignIn`), which opens the system browser, runs
 * the authorize → token round-trip, and stores the `cagi_…` access token + refresh token. An "advanced"
 * field takes a pasted API key instead. A link never sets the key: a link from anywhere could otherwise sign the
 * phone into another account.
 */
import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import * as Linking from "expo-linking";
import { confirmDisclosure, MEDIA_SESSIONS, NOTIFICATION_ACCESS } from "../src/disclosure";
import Constants from "expo-constants";
import { useFocusEffect, useRouter } from "expo-router";
import {
  DEFAULT_BASE_URL,
  DEFAULT_STATUS_URL,
  DEFAULT_WEB_URL,
  clearSession,
  getWorkbenchUrl,
  setWorkbenchUrl,
  getApiKey,
  getBaseUrl,
  getStatusUrl,
  getWebUrl,
  setApiKey,
  setBaseUrl,
  setStatusUrl,
  setWebUrl,
} from "@/config";
import { useSignIn } from "@/oauth";
import { getPhoneEmbodimentId } from "@/worker";
import { trackNative } from "../src/diagnostics";
import {
  authorizeHealth,
  disconnectHealth,
  healthProviderForPlatform,
  healthStatus,
  type HealthStatus,
} from "../modules/commandagi-health";
import {
  authorizeNotificationCenter,
  authorizeEmbodimentLocation,
  authorizeCalendarReminders,
  authorizeContacts,
  authorizeAndroidMediaSessions,
  androidMediaSessionStatus,
  calendarRemindersStatus,
  configureMobilePushNotificationsFromForeground,
  configureMobileUserNotificationsFromForeground,
  contactsStatus,
  embodimentLocationStatus,
  disconnectCalendarReminders,
  disconnectContacts,
  disconnectEmbodimentLocation,
  disconnectNearbyHardware,
  disconnectNotificationCenter,
  getNearbyHardwareController,
  mobilePushNotificationsStatus,
  mobileUserNotificationsStatus,
  nearbyHardwareStatus,
  notificationCenterStatus,
  resetMobileUserNotifications,
  resetMobilePushNotificationEnrollment,
  stopAndroidMediaSessionSharing,
  type AndroidMediaSessionStatus,
  type EmbodimentLocationStatus,
  type MobilePushNotificationsStatus,
  type MobileUserNotificationsStatus,
  type NearbyHardwareStatus,
  type NotificationCenterStatus,
  type PersonalDataStatus,
} from "../modules/commandagi-edge";
import { l10n } from "@/i18n";

/** Mask a token for display: keep the `cagi_` prefix + last 4 chars. */
function maskKey(key: string): string {
  if (key.length <= 10) return "••••";
  return `${key.slice(0, 5)}…${key.slice(-4)}`;
}

function expoProjectId(): string | null {
  const eas = Constants.easConfig?.projectId;
  if (typeof eas === "string" && eas) return eas;
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: unknown } } | undefined;
  return typeof extra?.eas?.projectId === "string" ? extra.eas.projectId : null;
}

export default function Settings() {
  const [apiKey, setApiKeyState] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [base, setBase] = useState(DEFAULT_BASE_URL);
  const [web, setWeb] = useState(DEFAULT_WEB_URL);
  const [status, setStatus] = useState(DEFAULT_STATUS_URL);
  const [workbench, setWorkbench] = useState("");
  const [saved, setSaved] = useState(false);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [healthBusy, setHealthBusy] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [notificationCenter, setNotificationCenter] = useState<NotificationCenterStatus | null>(
    null,
  );
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [userNotifications, setUserNotifications] = useState<MobileUserNotificationsStatus | null>(
    null,
  );
  const [userNotificationsBusy, setUserNotificationsBusy] = useState(false);
  const [userNotificationsError, setUserNotificationsError] = useState<string | null>(null);
  const [mobilePush, setMobilePush] = useState<MobilePushNotificationsStatus | null>(null);
  const [mobilePushBusy, setMobilePushBusy] = useState(false);
  const [mobilePushError, setMobilePushError] = useState<string | null>(null);
  const [mediaSessions, setMediaSessions] = useState<AndroidMediaSessionStatus | null>(null);
  const [mediaSessionsBusy, setMediaSessionsBusy] = useState(false);
  const [mediaSessionsError, setMediaSessionsError] = useState<string | null>(null);
  const [embodimentLocation, setEmbodimentLocation] = useState<EmbodimentLocationStatus | null>(
    null,
  );
  const [locationBusy, setLocationBusy] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [contacts, setContacts] = useState<PersonalDataStatus | null>(null);
  const [contactsBusy, setContactsBusy] = useState(false);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [calendar, setCalendar] = useState<PersonalDataStatus | null>(null);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [nearbyHardware, setNearbyHardware] = useState<NearbyHardwareStatus | null>(null);
  const [nearbyHardwareBusy, setNearbyHardwareBusy] = useState(false);
  const [nearbyHardwareError, setNearbyHardwareError] = useState<string | null>(null);
  const { state: signInState, error: signInError, signIn } = useSignIn();
  const router = useRouter();

  const refresh = useCallback(() => {
    void getApiKey().then(setApiKeyState);
    void getBaseUrl().then(setBase);
    void getWebUrl().then(setWeb);
    void getStatusUrl().then(setStatus);
    void getWorkbenchUrl(Constants.expoConfig?.extra?.workbenchUrl).then(setWorkbench);
    void healthStatus()
      .then(setHealth)
      .catch(() => setHealth(null));
    void notificationCenterStatus()
      .then(setNotificationCenter)
      .catch(() => setNotificationCenter(null));
    void mobileUserNotificationsStatus()
      .then(setUserNotifications)
      .catch(() => setUserNotifications(null));
    void mobilePushNotificationsStatus()
      .then(setMobilePush)
      .catch(() => setMobilePush(null));
    void androidMediaSessionStatus()
      .then(setMediaSessions)
      .catch(() => setMediaSessions(null));
    void embodimentLocationStatus()
      .then(setEmbodimentLocation)
      .catch(() => setEmbodimentLocation(null));
    void contactsStatus()
      .then(setContacts)
      .catch(() => setContacts(null));
    void calendarRemindersStatus()
      .then(setCalendar)
      .catch(() => setCalendar(null));
    const nearbyController = getNearbyHardwareController();
    if (nearbyController) {
      void Promise.resolve(nearbyHardwareStatus(nearbyController))
        .then(setNearbyHardware)
        .catch(() => setNearbyHardware(null));
    } else {
      setNearbyHardware(null);
    }
  }, []);

  useEffect(refresh, [refresh]);
  // Re-read on focus so the signed-in state reflects a token that arrived via deep link / browser.
  useFocusEffect(refresh);
  // Android's notification-listener grant lives in system Settings. Refresh when that external
  // foreground handoff returns without requiring the user to navigate away from this screen.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  async function onSignIn() {
    const ok = await signIn();
    if (ok) refresh();
  }

  async function saveAdvanced() {
    if (keyDraft.trim()) {
      await setApiKey(keyDraft.trim());
      setApiKeyState(keyDraft.trim());
      setKeyDraft("");
    }
    await setBaseUrl(base.trim() || DEFAULT_BASE_URL);
    await setWebUrl(web.trim() || DEFAULT_WEB_URL);
    await setStatusUrl(status.trim() || DEFAULT_STATUS_URL);
    if (/^https?:\/\//i.test(workbench.trim())) await setWorkbenchUrl(workbench.trim());
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  async function signOut() {
    setMobilePushError(null);
    try {
      await resetMobilePushNotificationEnrollment();
    } catch {
      setMobilePushError(
        l10n("phone.ui.push-enrollment-could-not-be-revoked", "Push enrollment could not be revoked. Sign-out was stopped so you can retry without leaving an active embodiment enrollment behind."),
      );
      return;
    }
    await resetMobileUserNotifications().catch(() => {});
    await clearSession();
    setApiKeyState(null);
    refresh();
  }

  async function connectHealth() {
    trackNative("health_connect_started", { provider: healthProviderForPlatform() });
    setHealthBusy(true);
    setHealthError(null);
    try {
      setHealth(await authorizeHealth());
    } catch (error) {
      setHealthError(
        error instanceof Error ? error.message : l10n("phone.ui.health-access-could-not-be-updated", "Health access could not be updated."),
      );
    } finally {
      setHealthBusy(false);
    }
  }

  async function stopHealthSharing() {
    trackNative("health_disconnect_started", { provider: healthProviderForPlatform() });
    setHealthBusy(true);
    setHealthError(null);
    try {
      setHealth(await disconnectHealth());
    } catch (error) {
      setHealthError(
        error instanceof Error ? error.message : l10n("phone.ui.health-sharing-could-not-be-stopped", "Health sharing could not be stopped."),
      );
    } finally {
      setHealthBusy(false);
    }
  }

  async function connectNotificationCenter() {
    if (!(await confirmDisclosure(NOTIFICATION_ACCESS, Alert.alert))) return;
    trackNative("notification_center_connect_started", { platform: "android" });
    setNotificationBusy(true);
    setNotificationError(null);
    try {
      setNotificationCenter(await authorizeNotificationCenter());
    } catch (error) {
      setNotificationError(
        error instanceof Error ? error.message : l10n("phone.ui.notification-access-could-not-be-updated", "Notification access could not be updated."),
      );
    } finally {
      setNotificationBusy(false);
    }
  }

  async function stopNotificationSharing() {
    trackNative("notification_center_disconnect_started", { platform: "android" });
    setNotificationBusy(true);
    setNotificationError(null);
    try {
      setNotificationCenter(await disconnectNotificationCenter());
    } catch (error) {
      setNotificationError(
        error instanceof Error ? error.message : l10n("phone.ui.notification-sharing-could-not-be-stopped", "Notification sharing could not be stopped."),
      );
    } finally {
      setNotificationBusy(false);
    }
  }

  async function updateUserNotifications(
    next: Partial<{
      enabled: boolean;
      previewMode: "generic" | "title-only" | "full";
      soundEnabled: boolean;
    }>,
  ) {
    const current = userNotifications;
    if (!current) return;
    setUserNotificationsBusy(true);
    setUserNotificationsError(null);
    try {
      setUserNotifications(
        await configureMobileUserNotificationsFromForeground({
          enabled: next.enabled ?? current.enabled,
          previewMode: next.previewMode ?? current.previewMode,
          soundEnabled: next.soundEnabled ?? current.soundEnabled,
        }),
      );
    } catch (error) {
      setUserNotificationsError(
        error instanceof Error
          ? error.message
          : l10n("phone.ui.commandagi-notification-access-could-not-be", "CommandAGI notification access could not be updated."),
      );
      refresh();
    } finally {
      setUserNotificationsBusy(false);
    }
  }

  async function updateMobilePush(
    next: Partial<{
      enabled: boolean;
      previewMode: "generic" | "title-only" | "full";
      soundEnabled: boolean;
    }>,
  ) {
    const current = mobilePush;
    if (!current) return;
    setMobilePushBusy(true);
    setMobilePushError(null);
    try {
      if (next.enabled === false) {
        setMobilePush(await configureMobilePushNotificationsFromForeground({ enabled: false }));
        return;
      }
      if (!apiKey) throw new Error(l10n("phone.ui.sign-in-before-enabling-mobile-push", "Sign in before enabling mobile push."));
      const projectId = expoProjectId();
      if (!projectId) throw new Error(l10n("phone.ui.this-native-build-has-no-expo", "This native build has no Expo project identity."));
      const embodimentId = await getPhoneEmbodimentId();
      setMobilePush(
        await configureMobilePushNotificationsFromForeground({
          enabled: true,
          embodimentId,
          projectId,
          previewMode: next.previewMode ?? current.previewMode,
          soundEnabled: next.soundEnabled ?? current.soundEnabled,
        }),
      );
    } catch (error) {
      setMobilePushError(
        error instanceof Error ? error.message : l10n("phone.ui.mobile-push-enrollment-could-not-be", "Mobile push enrollment could not be updated."),
      );
      refresh();
    } finally {
      setMobilePushBusy(false);
    }
  }

  async function connectMediaSessions() {
    if (!(await confirmDisclosure(MEDIA_SESSIONS, Alert.alert))) return;
    trackNative("media_session_connect_started", { platform: "android" });
    setMediaSessionsBusy(true);
    setMediaSessionsError(null);
    try {
      setMediaSessions(await authorizeAndroidMediaSessions());
    } catch (error) {
      setMediaSessionsError(
        error instanceof Error ? error.message : l10n("phone.ui.media-session-access-could-not-be", "Media-session access could not be updated."),
      );
    } finally {
      setMediaSessionsBusy(false);
    }
  }

  async function stopMediaSessionSharing() {
    trackNative("media_session_disconnect_started", { platform: "android" });
    setMediaSessionsBusy(true);
    setMediaSessionsError(null);
    try {
      setMediaSessions(await stopAndroidMediaSessionSharing());
    } catch (error) {
      setMediaSessionsError(
        error instanceof Error ? error.message : l10n("phone.ui.media-session-sharing-could-not-be", "Media-session sharing could not be stopped."),
      );
    } finally {
      setMediaSessionsBusy(false);
    }
  }

  async function connectEmbodimentLocation() {
    trackNative("embodiment_location_connect_started", {});
    setLocationBusy(true);
    setLocationError(null);
    try {
      setEmbodimentLocation(await authorizeEmbodimentLocation());
    } catch (error) {
      setLocationError(
        error instanceof Error ? error.message : l10n("phone.ui.location-access-could-not-be-updated", "Location access could not be updated."),
      );
    } finally {
      setLocationBusy(false);
    }
  }

  async function stopEmbodimentLocationSharing() {
    trackNative("embodiment_location_disconnect_started", {});
    setLocationBusy(true);
    setLocationError(null);
    try {
      setEmbodimentLocation(await disconnectEmbodimentLocation());
    } catch (error) {
      setLocationError(
        error instanceof Error ? error.message : l10n("phone.ui.location-sharing-could-not-be-stopped", "Location sharing could not be stopped."),
      );
    } finally {
      setLocationBusy(false);
    }
  }

  async function connectContacts() {
    trackNative("contacts_connect_started", {});
    setContactsBusy(true);
    setContactsError(null);
    try {
      setContacts(await authorizeContacts());
    } catch (error) {
      setContactsError(
        error instanceof Error ? error.message : l10n("phone.ui.contacts-access-could-not-be-updated", "Contacts access could not be updated."),
      );
    } finally {
      setContactsBusy(false);
    }
  }

  async function stopContactsSharing() {
    trackNative("contacts_disconnect_started", {});
    setContactsBusy(true);
    setContactsError(null);
    try {
      setContacts(await disconnectContacts());
    } catch (error) {
      setContactsError(
        error instanceof Error ? error.message : l10n("phone.ui.contacts-sharing-could-not-be-stopped", "Contacts sharing could not be stopped."),
      );
    } finally {
      setContactsBusy(false);
    }
  }

  async function connectCalendar() {
    trackNative("calendar_reminders_connect_started", {});
    setCalendarBusy(true);
    setCalendarError(null);
    try {
      setCalendar(await authorizeCalendarReminders());
    } catch (error) {
      setCalendarError(
        error instanceof Error ? error.message : l10n("phone.ui.calendar-access-could-not-be-updated", "Calendar access could not be updated."),
      );
    } finally {
      setCalendarBusy(false);
    }
  }

  async function stopCalendarSharing() {
    trackNative("calendar_reminders_disconnect_started", {});
    setCalendarBusy(true);
    setCalendarError(null);
    try {
      setCalendar(await disconnectCalendarReminders());
    } catch (error) {
      setCalendarError(
        error instanceof Error ? error.message : l10n("phone.ui.calendar-sharing-could-not-be-stopped", "Calendar sharing could not be stopped."),
      );
    } finally {
      setCalendarBusy(false);
    }
  }

  async function stopNearbyHardwareSharing() {
    const controller = getNearbyHardwareController();
    if (!controller) return;
    setNearbyHardwareBusy(true);
    setNearbyHardwareError(null);
    trackNative("nearby_hardware_disconnect_started", { source: "settings" });
    try {
      setNearbyHardware(await disconnectNearbyHardware(controller));
      trackNative("nearby_hardware_disconnect_completed", { source: "settings" });
    } catch {
      setNearbyHardwareError(l10n("phone.ui.the-nearby-embodiment-session-could-not", "The nearby-embodiment session could not be closed cleanly."));
      trackNative("nearby_hardware_disconnect_failed", { source: "settings" });
      refresh();
    } finally {
      setNearbyHardwareBusy(false);
    }
  }

  const healthProvider = healthProviderForPlatform();
  // i18n-ignore: product names, the same in every language
  const healthLabel = healthProvider === "apple-health" ? "Apple Health" : "Health Connect";

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {apiKey ? (
        <View style={styles.card}>
          <Text style={styles.connectedLabel}>{l10n("phone.ui.signed-in", "Signed in")}</Text>
          <Text style={styles.connectedKey}>{maskKey(apiKey)}</Text>
          <Pressable style={[styles.btn, styles.ghost]} onPress={signOut}>
            <Text style={styles.ghostText}>{l10n("phone.ui.sign-out", "Sign out")}</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.title}>{l10n("phone.ui.connect-your-account", "Connect your account")}</Text>
          <Text style={styles.sub}>{l10n("phone.ui.sign-in-to-drive-this-phone", "Sign in to drive this phone from CommandAGI.")}</Text>
          <Pressable
            style={[styles.btn, signInState === "running" && styles.btnDisabled]}
            disabled={signInState === "running"}
            onPress={onSignIn}
          >
            <Text style={styles.btnText}>
              {signInState === "running" ? l10n("phone.ui.opening-browser", "Opening browser…") : l10n("phone.ui.sign-in-to-commandagi", "Sign in to CommandAGI")}
            </Text>
          </Pressable>
          {signInError ? <Text style={styles.error}>{signInError}</Text> : null}
        </View>
      )}

      {/* Fumbl is a native flow of its own, not a workbench pane (the charter: mobile-app first). */}
      <View style={styles.card}>
        <Text style={styles.title}>{l10n("phone.ui.fumbl.welcome", "Fumbl")}</Text>
        <Text style={styles.sub}>
          {l10n("phone.ui.fumbl.settings-row", "A dating app for adults. Your profile, matches and messages are here on the phone.")}
        </Text>
        <Pressable style={styles.btn} onPress={() => router.push("/fumbl")} disabled={!apiKey}>
          <Text style={styles.btnText}>{l10n("phone.ui.fumbl.open", "Open Fumbl")}</Text>
        </Pressable>
        {!apiKey ? <Text style={styles.hint}>{l10n("phone.ui.sign-in-first-to-go-online", "Sign in first to go online.")}</Text> : null}
      </View>

      <View style={styles.card}>
        <Text style={styles.title}>{l10n("phone.ui.make-this-phone-available", "Make this phone available")}</Text>
        <Text style={styles.sub}>
          {l10n("phone.ui.put-this-phone-online-let-an", "Put this phone online — let an agent control it, be a human worker, or draw on an external display. Choose how on the next screen.")}</Text>
        <Pressable style={styles.btn} onPress={() => router.push("/available")} disabled={!apiKey}>
          <Text style={styles.btnText}>{l10n("phone.ui.make-available", "Make available")}</Text>
        </Pressable>
        {!apiKey ? <Text style={styles.hint}>{l10n("phone.ui.sign-in-first-to-go-online", "Sign in first to go online.")}</Text> : null}
      </View>

      {healthProvider && health?.available ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.title}>{healthLabel}</Text>
            <Text style={health.sharingEnabled ? styles.connectedLabel : styles.hint}>
              {health.sharingEnabled ? l10n("phone.ui.sharing-enabled", "Sharing enabled") : l10n("phone.ui.not-connected", "Not connected")}
            </Text>
          </View>
          <Text style={styles.sub}>
            {l10n("phone.ui.with-your-permission-an-agent-can", "With your permission, an agent can request a read-only summary of steps, active energy, heart rate, sleep, and workouts while this phone is online. Each request is limited to 30 days. Clinical records, medications, reproductive health, and mental health data are not included.")}</Text>
          <Text style={styles.hint}>
            {l10n("phone.ui.the-system-permission-sheet-controls-each", "The system permission sheet controls each data type. When requested, the selected summary values are sent through CommandAGI to the agent and its configured model provider to answer you. No health credential is kept in the cloud, and you can stop this local bridge at any time.")}</Text>
          <Pressable
            style={[
              styles.btn,
              healthBusy && styles.btnDisabled,
              health.sharingEnabled && styles.ghost,
            ]}
            disabled={healthBusy}
            onPress={health.sharingEnabled ? stopHealthSharing : connectHealth}
          >
            <Text style={health.sharingEnabled ? styles.ghostText : styles.btnText}>
              {healthBusy ? l10n("phone.ui.updating", "Updating…") : health.sharingEnabled ? l10n("phone.ui.stop-sharing-with-commandagi", "Stop sharing with CommandAGI") : l10n("phone.ui.connect-healthlabel", "Connect {healthLabel}", { healthLabel })}
            </Text>
          </Pressable>
          {healthError ? <Text style={styles.error}>{healthError}</Text> : null}
          {health.note ? <Text style={styles.hint}>{health.note}</Text> : null}
        </View>
      ) : null}

      {contacts?.platformSupported ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.title}>{l10n("phone.ui.contacts", "Contacts")}</Text>
            <Text style={contacts.sharingEnabled ? styles.connectedLabel : styles.hint}>
              {contacts.sharingEnabled ? l10n("phone.ui.sharing-enabled", "Sharing enabled") : l10n("phone.ui.not-connected", "Not connected")}
            </Text>
          </View>
          <Text style={styles.sub}>
            {l10n("phone.ui.connect-the-address-books-authorized-by", "Connect the address books authorized by this phone so an agent can search people and organizations or save a contact while the phone is online.")}</Text>
          <Text style={styles.hint}>
            {l10n("phone.ui.contact-names-phone-numbers-and-email", "Contact names, phone numbers, and email addresses requested by an agent are sent through CommandAGI to your configured model provider. The operating system controls which contacts are available. Stopping this bridge immediately blocks agent reads and writes without changing permission used by other apps.")}</Text>
          <Pressable
            style={[
              styles.btn,
              contactsBusy && styles.btnDisabled,
              contacts.sharingEnabled && styles.ghost,
            ]}
            disabled={contactsBusy}
            onPress={contacts.sharingEnabled ? stopContactsSharing : connectContacts}
          >
            <Text style={contacts.sharingEnabled ? styles.ghostText : styles.btnText}>
              {contactsBusy ? l10n("phone.ui.updating", "Updating…") : contacts.sharingEnabled ? l10n("phone.ui.stop-sharing-contacts", "Stop sharing contacts") : l10n("phone.ui.connect-contacts", "Connect contacts")}
            </Text>
          </Pressable>
          {contactsError ? <Text style={styles.error}>{contactsError}</Text> : null}
        </View>
      ) : null}

      {calendar?.platformSupported ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.title}>
              {calendar.remindersSupported ? l10n("phone.ui.calendars-and-reminders", "Calendars and reminders") : l10n("phone.ui.calendars", "Calendars")}
            </Text>
            <Text style={calendar.sharingEnabled ? styles.connectedLabel : styles.hint}>
              {calendar.sharingEnabled ? l10n("phone.ui.sharing-enabled", "Sharing enabled") : l10n("phone.ui.not-connected", "Not connected")}
            </Text>
          </View>
          <Text style={styles.sub}>
            {calendar.remindersSupported
              ? l10n("phone.ui.connect-schedules-with-reminders", "Connect schedules configured on this phone so an agent can query and save calendar events and reminders while the phone is online.")
              : l10n("phone.ui.connect-schedules-no-reminders", "Connect schedules configured on this phone so an agent can query and save calendar events. Android does not provide a universal reminders store while the phone is online.")}
          </Text>
          <Text style={styles.hint}>
            {l10n("phone.ui.event-and-reminder-details-requested-by", "Event and reminder details requested by an agent are sent through CommandAGI to your configured model provider. Stopping this bridge blocks further access locally without removing your calendars or changing permission for other apps.")}</Text>
          <Pressable
            style={[
              styles.btn,
              calendarBusy && styles.btnDisabled,
              calendar.sharingEnabled && styles.ghost,
            ]}
            disabled={calendarBusy}
            onPress={calendar.sharingEnabled ? stopCalendarSharing : connectCalendar}
          >
            <Text style={calendar.sharingEnabled ? styles.ghostText : styles.btnText}>
              {calendarBusy ? l10n("phone.ui.updating", "Updating…") : calendar.sharingEnabled ? l10n("phone.ui.stop-sharing-schedules", "Stop sharing schedules") : calendar.remindersSupported ? l10n("phone.ui.connect-calendars-and-reminders", "Connect calendars and reminders") : l10n("phone.ui.connect-calendars", "Connect calendars")}
            </Text>
          </Pressable>
          {calendar.note ? <Text style={styles.hint}>{calendar.note}</Text> : null}
          {calendarError ? <Text style={styles.error}>{calendarError}</Text> : null}
        </View>
      ) : null}

      {userNotifications?.platformSupported ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.title}>{l10n("phone.ui.commandagi-attention-prompts", "CommandAGI attention prompts")}</Text>
            <Text style={userNotifications.enabled ? styles.connectedLabel : styles.hint}>
              {userNotifications.enabled ? l10n("phone.ui.enabled", "Enabled") : l10n("phone.ui.off", "Off")}
            </Text>
          </View>
          <Text style={styles.sub}>
            {l10n("phone.ui.let-an-agent-show-a-bounded", "Let an agent show a bounded notification created by CommandAGI while this phone is actively connected. Once submitted, iOS or Android may keep and display it after the app leaves the foreground.")}</Text>
          <Text style={styles.hint}>
            {l10n("phone.ui.prompts-default-to-generic-text-and", "Prompts default to generic text and silence. Supplied title and body text are never written to CommandAGI's local metadata file or returned to the cloud, though the operating system may retain displayed notification content and history. Focus, Do Not Disturb, lock-screen previews, and final presentation remain under system control.")}</Text>
          {userNotifications.enabled ? (
            <>
              <Text style={styles.label}>{l10n("phone.ui.preview-detail", "Preview detail")}</Text>
              <View style={styles.choiceRow}>
                {(["generic", "title-only", "full"] as const).map((previewMode) => (
                  <Pressable
                    key={previewMode}
                    style={[
                      styles.choice,
                      userNotifications.previewMode === previewMode && styles.choiceSelected,
                    ]}
                    disabled={userNotificationsBusy}
                    onPress={() => void updateUserNotifications({ previewMode })}
                  >
                    <Text
                      style={
                        userNotifications.previewMode === previewMode
                          ? styles.choiceTextSelected
                          : styles.choiceText
                      }
                    >
                      {previewMode === "generic" ? l10n("phone.ui.generic", "Generic") : previewMode === "title-only" ? l10n("phone.ui.title-only", "Title only") : l10n("phone.ui.full", "Full")}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.row}>
                <View style={styles.switchCopy}>
                  <Text style={styles.label}>{l10n("phone.ui.allow-requested-sounds", "Allow requested sounds")}</Text>
                  <Text style={styles.hint}>
                    {l10n("phone.ui.the-os-channel-and-current-phone-settings", "The OS notification channel and current phone settings take precedence.")}</Text>
                </View>
                <Switch
                  value={userNotifications.soundEnabled}
                  disabled={userNotificationsBusy}
                  onValueChange={(soundEnabled) => void updateUserNotifications({ soundEnabled })}
                />
              </View>
              <Text style={styles.hint}>
                {l10n("phone.ui.activecount-of-maxactive-active-at-most", "{activeCount} of {maxActive} active; at most {minuteLimit} new prompts per minute and {hourLimit} per hour.", { activeCount: userNotifications.activeCount, maxActive: userNotifications.maxActive, minuteLimit: userNotifications.minuteLimit, hourLimit: userNotifications.hourLimit })}</Text>
            </>
          ) : null}
          <Pressable
            style={[
              styles.btn,
              userNotificationsBusy && styles.btnDisabled,
              userNotifications.enabled && styles.ghost,
            ]}
            disabled={userNotificationsBusy}
            onPress={() =>
              void updateUserNotifications({
                enabled: !userNotifications.enabled,
                ...(userNotifications.enabled
                  ? { previewMode: "generic" as const, soundEnabled: false }
                  : {}),
              })
            }
          >
            <Text style={userNotifications.enabled ? styles.ghostText : styles.btnText}>
              {userNotificationsBusy ? l10n("phone.ui.updating", "Updating…") : userNotifications.enabled ? l10n("phone.ui.stop-commandagi-notifications", "Stop CommandAGI notifications") : l10n("phone.ui.enable-commandagi-notifications", "Enable CommandAGI notifications")}
            </Text>
          </Pressable>
          {userNotifications.permissionStatus === "denied" && !userNotifications.canAskAgain ? (
            <Pressable
              style={[styles.btn, styles.ghost]}
              onPress={() => void Linking.openSettings()}
            >
              <Text style={styles.ghostText}>{l10n("phone.ui.open-system-notification-settings", "Open system notification settings")}</Text>
            </Pressable>
          ) : null}
          {userNotifications.permissionStatus === "provisional" ? (
            <Text style={styles.hint}>
              {l10n("phone.ui.ios-granted-provisional-delivery-prompts-may", "iOS granted provisional delivery. Prompts may arrive quietly and stay off the lock screen until you change the system setting.")}</Text>
          ) : null}
          {userNotificationsError ? (
            <Text style={styles.error}>{userNotificationsError}</Text>
          ) : null}
        </View>
      ) : null}

      {mobilePush?.platformSupported ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.title}>{l10n("phone.ui.cloud-attention-on-this-phone", "Cloud attention on this phone")}</Text>
            <Text style={mobilePush.effective ? styles.connectedLabel : styles.hint}>
              {mobilePush.effective ? l10n("phone.ui.enrolled", "Enrolled") : mobilePush.ownerEnabled ? l10n("phone.ui.permission-unavailable", "Permission unavailable") : l10n("phone.ui.off", "Off")}
            </Text>
          </View>
          <Text style={styles.sub}>
            {l10n("phone.ui.let-authenticated-commandagi-agents-send-bounded", "Let authenticated CommandAGI agents send bounded notifications to this installed app even when its live phone host is offline, backgrounded, or terminated.")}</Text>
          <Text style={styles.hint}>
            {l10n("phone.ui.this-is-separate-from-foreground-only", "This is separate from foreground-only local attention prompts. Enrollment needs this app switch, operating-system permission, and a current server registration. The Expo token is treated as a credential and is never shown in status, logs, analytics, or delivery results.")}</Text>
          {mobilePush.ownerEnabled ? (
            <>
              <Text style={styles.label}>{l10n("phone.ui.cloud-preview-detail", "Cloud preview detail")}</Text>
              <View style={styles.choiceRow}>
                {(["generic", "title-only", "full"] as const).map((previewMode) => (
                  <Pressable
                    key={previewMode}
                    style={[
                      styles.choice,
                      mobilePush.previewMode === previewMode && styles.choiceSelected,
                    ]}
                    disabled={mobilePushBusy}
                    onPress={() => void updateMobilePush({ previewMode })}
                  >
                    <Text
                      style={
                        mobilePush.previewMode === previewMode
                          ? styles.choiceTextSelected
                          : styles.choiceText
                      }
                    >
                      {previewMode === "generic" ? l10n("phone.ui.generic", "Generic") : previewMode === "title-only" ? l10n("phone.ui.title-only", "Title only") : l10n("phone.ui.full", "Full")}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.row}>
                <View style={styles.switchCopy}>
                  <Text style={styles.label}>{l10n("phone.ui.allow-cloud-notification-sounds", "Allow cloud notification sounds")}</Text>
                  <Text style={styles.hint}>
                    {l10n("phone.ui.silent-remains-the-default-and-the", "Silent remains the default, and the OS can always suppress sound.")}</Text>
                </View>
                <Switch
                  value={mobilePush.soundEnabled}
                  disabled={mobilePushBusy}
                  onValueChange={(soundEnabled) => void updateMobilePush({ soundEnabled })}
                />
              </View>
              <Text style={styles.hint}>
                {l10n("phone.ui.registration-generation-expo-ticket", "Registration generation {generation} · Expo ticket and receipt states report relay processing only, never embodiment display, opening, or reading.", { generation: mobilePush.generation ?? l10n("phone.ui.unknown", "unknown") })}
              </Text>
            </>
          ) : null}
          <Pressable
            style={[
              styles.btn,
              (mobilePushBusy || !mobilePush.available || (!apiKey && !mobilePush.ownerEnabled)) &&
                styles.btnDisabled,
              mobilePush.ownerEnabled && styles.ghost,
            ]}
            disabled={
              mobilePushBusy || !mobilePush.available || (!apiKey && !mobilePush.ownerEnabled)
            }
            onPress={() => void updateMobilePush({ enabled: !mobilePush.ownerEnabled })}
          >
            <Text style={mobilePush.ownerEnabled ? styles.ghostText : styles.btnText}>
              {mobilePushBusy ? l10n("phone.ui.updating", "Updating…") : mobilePush.ownerEnabled ? l10n("phone.ui.revoke-cloud-push-enrollment", "Revoke cloud push enrollment") : l10n("phone.ui.enable-cloud-attention", "Enable cloud attention")}
            </Text>
          </Pressable>
          {mobilePush.permissionStatus === "denied" && !mobilePush.canAskAgain ? (
            <Pressable
              style={[styles.btn, styles.ghost]}
              onPress={() => void Linking.openSettings()}
            >
              <Text style={styles.ghostText}>{l10n("phone.ui.open-system-notification-settings", "Open system notification settings")}</Text>
            </Pressable>
          ) : null}
          {!mobilePush.available ? (
            <Text style={styles.hint}>
              {l10n("phone.ui.this-build-or-its-secure-enrollment", "This build or its secure enrollment store cannot currently register for push.")}</Text>
          ) : null}
          {mobilePushError ? <Text style={styles.error}>{mobilePushError}</Text> : null}
        </View>
      ) : null}

      {notificationCenter?.platformSupported ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.title}>{l10n("phone.ui.android-notifications", "Android notifications")}</Text>
            <Text style={notificationCenter.sharingEnabled ? styles.connectedLabel : styles.hint}>
              {notificationCenter.sharingEnabled ? l10n("phone.ui.sharing-enabled", "Sharing enabled") : l10n("phone.ui.not-connected", "Not connected")}
            </Text>
          </View>
          <Text style={styles.sub}>
            {l10n("phone.ui.android-can-let-commandagi-inspect-your", "Android can let CommandAGI inspect your current notifications while this phone is online. An agent can open or dismiss a notification and can reply only when its app provides an explicit inline-reply action.")}</Text>
          <Text style={styles.hint}>
            {l10n("phone.ui.notification-text-can-contain-private-messages", "Notification text can contain private messages, security alerts, purchases, and health information. Requested content and action results are sent through CommandAGI to your configured model provider. Android owns the permission; you can revoke it in system Settings at any time. CommandAGI does not copy notifications into a local archive.")}</Text>
          <Pressable
            style={[
              styles.btn,
              notificationBusy && styles.btnDisabled,
              notificationCenter.sharingEnabled && styles.ghost,
            ]}
            disabled={notificationBusy}
            onPress={
              notificationCenter.sharingEnabled
                ? stopNotificationSharing
                : connectNotificationCenter
            }
          >
            <Text style={notificationCenter.sharingEnabled ? styles.ghostText : styles.btnText}>
              {notificationBusy ? l10n("phone.ui.updating", "Updating…") : notificationCenter.sharingEnabled ? l10n("phone.ui.stop-sharing-notifications", "Stop sharing notifications") : l10n("phone.ui.open-android-notification-access", "Open Android notification access")}
            </Text>
          </Pressable>
          {notificationCenter.permissionGranted && !notificationCenter.serviceConnected ? (
            <Text style={styles.hint}>
              {l10n("phone.ui.android-has-granted-access-the-listener", "Android has granted access. The listener is reconnecting; reopen CommandAGI if this message does not clear.")}</Text>
          ) : null}
          {notificationError ? <Text style={styles.error}>{notificationError}</Text> : null}
        </View>
      ) : null}

      {mediaSessions?.platformSupported ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.title}>{l10n("phone.ui.android-media-sessions", "Android media sessions")}</Text>
            <Text style={mediaSessions.sharingEnabled ? styles.connectedLabel : styles.hint}>
              {mediaSessions.sharingEnabled ? l10n("phone.ui.sharing-enabled", "Sharing enabled") : l10n("phone.ui.not-connected", "Not connected")}
            </Text>
          </View>
          <Text style={styles.sub}>
            {l10n("phone.ui.let-an-agent-see-bounded-now", "Let an agent see bounded Now Playing metadata and request the play, pause, stop, seek, next, or previous actions that an active media app advertises.")}</Text>
          <Text style={styles.hint}>
            {l10n("phone.ui.this-uses-android-s-notification-access", "This uses Android's notification-access role but has its own CommandAGI switch. Media sharing does not enable notification-content sharing. Up to eight active sessions may expose app, title, artist, album, playback state, position, and duration through CommandAGI to your configured model provider. Artwork, media URLs, queues, routes, volume, and installed-app inventory are excluded. You can stop this bridge here or revoke the system role in Android Settings.")}</Text>
          <Pressable
            style={[
              styles.btn,
              mediaSessionsBusy && styles.btnDisabled,
              mediaSessions.sharingEnabled && styles.ghost,
            ]}
            disabled={mediaSessionsBusy}
            onPress={mediaSessions.sharingEnabled ? stopMediaSessionSharing : connectMediaSessions}
          >
            <Text style={mediaSessions.sharingEnabled ? styles.ghostText : styles.btnText}>
              {mediaSessionsBusy ? l10n("phone.ui.updating", "Updating…") : mediaSessions.sharingEnabled ? l10n("phone.ui.stop-sharing-media-sessions", "Stop sharing media sessions") : l10n("phone.ui.connect-android-media-sessions", "Connect Android media sessions")}
            </Text>
          </Pressable>
          {mediaSessions.permissionGranted && !mediaSessions.serviceConnected ? (
            <Text style={styles.hint}>
              {l10n("phone.ui.android-has-granted-access-the-listener", "Android has granted access. The listener is reconnecting; reopen CommandAGI if this message does not clear.")}</Text>
          ) : null}
          {mediaSessionsError ? <Text style={styles.error}>{mediaSessionsError}</Text> : null}
        </View>
      ) : null}

      {embodimentLocation?.platformSupported ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.title}>{l10n("phone.ui.embodiment-location", "Embodiment location")}</Text>
            <Text style={embodimentLocation.sharingEnabled ? styles.connectedLabel : styles.hint}>
              {embodimentLocation.sharingEnabled ? l10n("phone.ui.sharing-enabled", "Sharing enabled") : l10n("phone.ui.not-connected", "Not connected")}
            </Text>
          </View>
          <Text style={styles.sub}>
            {l10n("phone.ui.with-your-permission-an-agent-can-2", "With your permission, an agent can request this phone's current location while the phone is online. CommandAGI requests a fresh balanced-accuracy reading; it does not run a background location-history collector.")}</Text>
          <Text style={styles.hint}>
            {l10n("phone.ui.requested-coordinates-are-sent-through-commandag", "Requested coordinates are sent through CommandAGI to your configured model provider. Stopping this bridge leaves the system permission available for nearby-embodiment setup; you can revoke that permission separately in system Settings.")}</Text>
          <Pressable
            style={[
              styles.btn,
              locationBusy && styles.btnDisabled,
              embodimentLocation.sharingEnabled && styles.ghost,
            ]}
            disabled={locationBusy}
            onPress={
              embodimentLocation.sharingEnabled
                ? stopEmbodimentLocationSharing
                : connectEmbodimentLocation
            }
          >
            <Text style={embodimentLocation.sharingEnabled ? styles.ghostText : styles.btnText}>
              {locationBusy ? l10n("phone.ui.updating", "Updating…") : embodimentLocation.sharingEnabled ? l10n("phone.ui.stop-sharing-location", "Stop sharing location") : l10n("phone.ui.connect-embodiment-location", "Connect embodiment location")}
            </Text>
          </Pressable>
          {embodimentLocation.permissionStatus === "denied" && !embodimentLocation.canAskAgain ? (
            <Text style={styles.hint}>{l10n("phone.ui.location-permission-is-disabled-in-system", "Location permission is disabled in system Settings.")}</Text>
          ) : null}
          {locationError ? <Text style={styles.error}>{locationError}</Text> : null}
        </View>
      ) : null}

      {nearbyHardware?.platformSupported ? (
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.title}>{l10n("phone.ui.nearby-bluetooth-readings", "Nearby Bluetooth readings")}</Text>
            <Text style={nearbyHardware.session ? styles.connectedLabel : styles.hint}>
              {nearbyHardware.session ? l10n("phone.ui.session-active", "Session active") : l10n("phone.ui.not-connected", "Not connected")}
            </Text>
          </View>
          <Text style={styles.sub}>
            {l10n("phone.ui.choose-one-nearby-bluetooth-low-energy", "Choose one nearby Bluetooth Low Energy embodiment and up to eight readable or notifiable characteristics. Discovery and embodiment identifiers stay on this phone.")}</Text>
          <Text style={styles.hint}>
            {l10n("phone.ui.raw-values-from-characteristics-you-explicitly", "Raw values from characteristics you explicitly select can pass through CommandAGI to your configured model provider while this phone is online. The read-only session lasts at most 30 minutes, is not OS Bluetooth bonding, does not persist or automatically reconnect, and does not run in the background or permit writes.")}</Text>
          {nearbyHardware.session ? (
            <Text style={styles.hint}>
              {l10n("phone.ui.count-opaque-reading-capabilities", "{count, plural, one {# opaque reading capability is} other {# opaque reading capabilities are}} currently available. Names, embodiment addresses, signal strength, and GATT UUIDs are not exposed to cloud callers.", { count: nearbyHardware.session.capabilities.length })}
            </Text>
          ) : null}
          <Pressable
            style={[
              styles.btn,
              nearbyHardwareBusy && styles.btnDisabled,
              nearbyHardware.session && styles.ghost,
            ]}
            disabled={nearbyHardwareBusy}
            onPress={
              nearbyHardware.session
                ? () => void stopNearbyHardwareSharing()
                : () => router.push("/nearby-hardware")
            }
          >
            <Text style={nearbyHardware.session ? styles.ghostText : styles.btnText}>
              {nearbyHardwareBusy ? l10n("phone.ui.disconnecting", "Disconnecting…") : nearbyHardware.session ? l10n("phone.ui.disconnect-nearby-embodiment", "Disconnect nearby embodiment") : l10n("phone.ui.choose-a-nearby-ble-embodiment", "Choose a nearby BLE embodiment")}
            </Text>
          </Pressable>
          {nearbyHardwareError ? <Text style={styles.error}>{nearbyHardwareError}</Text> : null}
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.title}>{l10n("phone.ui.about", "About")}</Text>
        {/* Opens in the system browser rather than a WebView: the status page is a separate
            deployment so that it answers when the app's own hosts do not, and routing it back
            through anything of ours would give that away. */}
        <Pressable
          style={[styles.btn, styles.ghost]}
          onPress={() => void Linking.openURL(status)}
          accessibilityRole="link"
        >
          <Text style={styles.ghostText}>{l10n("phone.ui.service-status", "Service status")}</Text>
        </Pressable>
        <Text style={styles.hint}>
          {l10n("phone.ui.live-health-of-commandagi-and-the", "Live health of CommandAGI and the providers it depends on, hosted separately so it stays reachable during an outage.")}</Text>
      </View>

      <Pressable onPress={() => setAdvanced((a) => !a)} hitSlop={8}>
        <Text style={styles.advancedToggle}>{advanced ? l10n("phone.ui.hide-advanced", "Hide advanced") : l10n("phone.ui.advanced", "Advanced")}</Text>
      </Pressable>

      {advanced ? (
        <View style={styles.card}>
          <Text style={styles.label}>{l10n("phone.ui.api-key-paste-a-cagi-key", "API key (paste a cagi_… key directly)")}</Text>
          <TextInput
            style={styles.input}
            value={keyDraft}
            onChangeText={setKeyDraft}
            // i18n-ignore: the key's prefix, the same in every language
            placeholder="cagi_…"
            placeholderTextColor="#666"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
          <Text style={styles.label}>{l10n("phone.ui.api-base-url", "API base URL")}</Text>
          <TextInput
            style={styles.input}
            value={base}
            onChangeText={setBase}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={styles.label}>{l10n("phone.ui.web-base-url-sign-in-page", "Web base URL (sign-in page)")}</Text>
          <TextInput
            style={styles.input}
            value={web}
            onChangeText={setWeb}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={styles.label}>{l10n("phone.ui.workbench-url-the-home-screen-reload", "Workbench URL (the home screen; reload the app after saving)")}</Text>
          <TextInput
            style={styles.input}
            value={workbench}
            onChangeText={setWorkbench}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Text style={styles.label}>{l10n("phone.ui.status-page-url", "Status page URL")}</Text>
          <TextInput
            style={styles.input}
            value={status}
            onChangeText={setStatus}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Pressable style={styles.btn} onPress={saveAdvanced}>
            <Text style={styles.btnText}>{saved ? l10n("phone.ui.saved", "Saved") : l10n("phone.ui.save", "Save")}</Text>
          </Pressable>
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0a0a0a" },
  content: { padding: 20, gap: 16 },
  card: { backgroundColor: "#121212", borderRadius: 16, padding: 18, gap: 12 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  title: { color: "#fff", fontSize: 18, fontWeight: "700" },
  sub: { color: "#999", fontSize: 14 },
  connectedLabel: { color: "#7bd88f", fontSize: 13, fontWeight: "600" },
  connectedKey: { color: "#fff", fontSize: 16, fontFamily: "monospace" },
  label: { color: "#aaa", fontSize: 13 },
  choiceRow: { flexDirection: "row", gap: 8 },
  choice: {
    borderWidth: 1,
    borderColor: "#333",
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  choiceSelected: { backgroundColor: "#fff", borderColor: "#fff" },
  choiceText: { color: "#aaa", fontSize: 13, fontWeight: "600" },
  choiceTextSelected: { color: "#000", fontSize: 13, fontWeight: "700" },
  switchCopy: { flex: 1, gap: 3 },
  input: {
    backgroundColor: "#1c1c1c",
    color: "#fff",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  advancedToggle: { color: "#888", fontSize: 13, textAlign: "center" },
  hint: { color: "#777", fontSize: 13 },
  btn: {
    backgroundColor: "#fff",
    paddingHorizontal: 22,
    paddingVertical: 13,
    borderRadius: 999,
    alignItems: "center",
  },
  btnDisabled: { opacity: 0.6 },
  btnText: { color: "#000", fontWeight: "700" },
  ghost: { backgroundColor: "transparent", borderWidth: 1, borderColor: "#333" },
  ghostText: { color: "#fff", fontWeight: "600" },
  error: { color: "#ff6b6b", fontSize: 13 },
});
