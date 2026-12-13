import { requireOptionalNativeModule } from "expo";

export interface NotificationCenterStatus {
  provider: "android-notification-listener" | "ios-unavailable";
  platformSupported: boolean;
  sharingEnabled: boolean;
  permissionGranted: boolean;
  serviceConnected: boolean;
  note?: string;
}

export interface AndroidMediaSessionStatus {
  provider: "android-media-session" | "ios-unavailable";
  platformSupported: boolean;
  sharingEnabled: boolean;
  permissionGranted: boolean;
  serviceConnected: boolean;
  activeSessionCount: number;
  note?: string;
}

export type AndroidMediaPlaybackState =
  | "none"
  | "playing"
  | "paused"
  | "stopped"
  | "buffering"
  | "connecting"
  | "fast-forwarding"
  | "rewinding"
  | "skipping-next"
  | "skipping-previous"
  | "skipping-queue"
  | "error";

export type AndroidMediaTransportAction = "play" | "pause" | "stop" | "seek" | "next" | "previous";

export interface AndroidMediaSession {
  sessionId: string;
  revision: number;
  packageName: string;
  appLabel: string;
  state: AndroidMediaPlaybackState;
  supportedActions: AndroidMediaTransportAction[];
  title?: string;
  artist?: string;
  album?: string;
  positionMs?: number;
  durationMs?: number;
  speed?: number;
}

export interface AndroidMediaSessionSnapshot {
  capturedAt: number;
  sessions: AndroidMediaSession[];
}

export interface NotificationReplyAction {
  id: string;
  title: string;
  allowsFreeForm: boolean;
  choices: string[];
}

export interface EdgeNotification {
  id: string;
  packageName: string;
  appLabel: string;
  postedAt: number;
  title?: string;
  text?: string;
  subText?: string;
  summaryText?: string;
  conversationTitle?: string;
  category?: string;
  groupId?: string;
  isGroupSummary: boolean;
  canOpen: boolean;
  canDismiss: boolean;
  replyActions: NotificationReplyAction[];
}

export interface EmbodimentContextSnapshot {
  platform: "android" | "ios";
  osVersion: string;
  model: string;
  manufacturer?: string;
  apiLevel?: number;
  locale: string;
  timeZone: string;
  powerSaveMode: boolean;
  thermalState?: number;
  batteryLevel?: number | null;
  batteryState?: number;
  notificationsEnabled?: boolean;
}

export interface CommandagiEdgeNativeModule {
  addListener?(
    eventName:
      | "onNotificationPosted"
      | "onNotificationRemoved"
      | "onNotificationRankingChanged"
      | "onMediaPlaybackChanged"
      | "onContactsChanged"
      | "onCalendarStoreChanged",
    listener: (event: unknown) => void,
  ): { remove(): void };
  notificationStatus(): Promise<NotificationCenterStatus>;
  openNotificationSettings(): Promise<boolean>;
  setNotificationSharingEnabled(enabled: boolean): Promise<NotificationCenterStatus>;
  listNotifications(limit: number): Promise<unknown[]>;
  openNotification(notificationId: string): Promise<unknown>;
  replyToNotification(notificationId: string, actionId: string, text: string): Promise<unknown>;
  replyToNotificationForPackages(
    notificationId: string,
    actionId: string,
    text: string,
    packageNames: string[],
  ): Promise<unknown>;
  dismissNotification(notificationId: string): Promise<unknown>;
  mediaSessionStatus(): Promise<unknown>;
  setMediaSessionSharingEnabled(enabled: boolean): Promise<unknown>;
  listMediaSessions(): Promise<unknown>;
  controlMediaSession(
    sessionId: string,
    revision: number,
    action: AndroidMediaTransportAction,
    positionMs: number | null,
  ): Promise<unknown>;
  embodimentContextSnapshot(): Promise<unknown>;
  contactsStatus(): Promise<unknown>;
  authorizeContacts(): Promise<unknown>;
  setContactsSharingEnabled(enabled: boolean): Promise<unknown>;
  searchContacts(query: string, limit: number): Promise<unknown[]>;
  upsertContact(contact: Record<string, unknown>): Promise<unknown>;
  pickContacts(): Promise<unknown[]>;
  calendarStatus(): Promise<unknown>;
  authorizeCalendarReminders(): Promise<unknown>;
  setCalendarRemindersSharingEnabled(enabled: boolean): Promise<unknown>;
  queryCalendar(fromMs: number, toMs: number, limit: number): Promise<unknown>;
  upsertCalendarEvent(event: Record<string, unknown>): Promise<unknown>;
  upsertReminder(reminder: Record<string, unknown>): Promise<unknown>;
  /** Foreground-only OS picker. Returns copied bytes and safe metadata, never a URI or path. */
  pickDocument?(): Promise<unknown>;
  /** Foreground-only OS photo picker. Returns a bounded JPEG copy without library identifiers. */
  pickPhoto?(): Promise<unknown>;
}

let nativeModule: CommandagiEdgeNativeModule | null =
  requireOptionalNativeModule<CommandagiEdgeNativeModule>("CommandagiEdge");

export function __setNativeModuleForTests(module: CommandagiEdgeNativeModule | null): void {
  nativeModule = module;
}

export function getNativeModule(): CommandagiEdgeNativeModule | null {
  return nativeModule;
}
