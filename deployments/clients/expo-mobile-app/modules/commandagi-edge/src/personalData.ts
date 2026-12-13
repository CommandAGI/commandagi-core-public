import type { EdgeIntegrationEvent, EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform } from "react-native";
import { getNativeModule } from "./CommandagiEdgeModule";

const MAX_RESULTS = 100;
const MAX_TEXT = 1024;
const MAX_ID = 512;
const MAX_CALENDAR_RANGE = 366 * 24 * 60 * 60 * 1000;

export interface PersonalDataStatus {
  provider: string;
  platformSupported: boolean;
  sharingEnabled: boolean;
  permissionStatus?: string;
  eventsPermission?: string;
  remindersPermission?: string;
  remindersSupported?: boolean;
  note?: string;
}

export interface EdgeContact {
  id: string;
  givenName?: string;
  familyName?: string;
  middleName?: string;
  nickname?: string;
  displayName?: string;
  organizationName?: string;
  jobTitle?: string;
  phoneNumbers: Array<{ label?: string; value: string }>;
  emailAddresses: Array<{ label?: string; value: string }>;
}

export class AppleContactsShim implements EdgeIntegrationProvider {
  readonly id = "contacts";
  readonly shim = "contacts/apple";
  readonly events = ["contacts-changed"] as const;
  available = () => contactsAvailable("ios");
  call = (operation: string, args: Record<string, unknown>) => contactsCall(operation, args, "ios");
  subscribe = (emit: (event: EdgeIntegrationEvent) => void) =>
    subscribeNativeChange("onContactsChanged", "contacts-changed", emit);
}

export class AndroidContactsShim implements EdgeIntegrationProvider {
  readonly id = "contacts";
  readonly shim = "contacts/android-provider";
  readonly events = ["contacts-changed"] as const;
  available = () => contactsAvailable("android");
  call = (operation: string, args: Record<string, unknown>) =>
    contactsCall(operation, args, "android");
  subscribe = (emit: (event: EdgeIntegrationEvent) => void) =>
    subscribeNativeChange("onContactsChanged", "contacts-changed", emit);
}

export class AppleCalendarRemindersShim implements EdgeIntegrationProvider {
  readonly id = "calendar-reminders";
  readonly shim = "calendar/apple-eventkit";
  readonly events = ["store-changed"] as const;
  available = () => calendarAvailable("ios");
  call = (operation: string, args: Record<string, unknown>) => calendarCall(operation, args, "ios");
  subscribe = (emit: (event: EdgeIntegrationEvent) => void) =>
    subscribeNativeChange("onCalendarStoreChanged", "store-changed", emit);
}

export class AndroidCalendarProviderShim implements EdgeIntegrationProvider {
  readonly id = "calendar-reminders";
  readonly shim = "calendar/android-provider";
  readonly events = ["store-changed"] as const;
  available = () => calendarAvailable("android");

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    if (operation === "reminder" || operation === "respond") {
      throw new Error(`unsupported_android_calendar_operation:${operation}`);
    }
    return calendarCall(operation, args, "android");
  }

  subscribe = (emit: (event: EdgeIntegrationEvent) => void) =>
    subscribeNativeChange("onCalendarStoreChanged", "store-changed", emit);
}

export function makePersonalDataEdgeIntegrations(): EdgeIntegrationProvider[] {
  if (Platform.OS === "ios") {
    return [new AppleContactsShim(), new AppleCalendarRemindersShim()];
  }
  if (Platform.OS === "android") {
    return [new AndroidContactsShim(), new AndroidCalendarProviderShim()];
  }
  return [];
}

export async function contactsStatus(): Promise<PersonalDataStatus | null> {
  const module = getNativeModule();
  return module ? normalizeStatus(await module.contactsStatus()) : null;
}

export async function authorizeContacts(): Promise<PersonalDataStatus | null> {
  const module = getNativeModule();
  return module ? normalizeStatus(await module.authorizeContacts()) : null;
}

export async function disconnectContacts(): Promise<PersonalDataStatus | null> {
  const module = getNativeModule();
  return module ? normalizeStatus(await module.setContactsSharingEnabled(false)) : null;
}

export async function pickContactsFromForeground(): Promise<EdgeContact[]> {
  const module = getNativeModule();
  if (!module) return [];
  return (await module.pickContacts())
    .map(normalizeContact)
    .filter((contact): contact is EdgeContact => contact !== null)
    .slice(0, MAX_RESULTS);
}

export async function calendarRemindersStatus(): Promise<PersonalDataStatus | null> {
  const module = getNativeModule();
  return module ? normalizeStatus(await module.calendarStatus()) : null;
}

export async function authorizeCalendarReminders(): Promise<PersonalDataStatus | null> {
  const module = getNativeModule();
  return module ? normalizeStatus(await module.authorizeCalendarReminders()) : null;
}

export async function disconnectCalendarReminders(): Promise<PersonalDataStatus | null> {
  const module = getNativeModule();
  return module ? normalizeStatus(await module.setCalendarRemindersSharingEnabled(false)) : null;
}

async function contactsAvailable(platform: "ios" | "android"): Promise<boolean> {
  if (Platform.OS !== platform) return false;
  const module = getNativeModule();
  if (!module) return false;
  try {
    return normalizeStatus(await module.contactsStatus()).platformSupported;
  } catch {
    return false;
  }
}

async function contactsCall(
  operation: string,
  args: Record<string, unknown>,
  platform: "ios" | "android",
): Promise<unknown> {
  if (Platform.OS !== platform) throw new Error("contacts_provider_wrong_platform");
  const module = getNativeModule();
  if (!module) throw new Error("contacts_native_module_unavailable");
  if (operation === "status") return normalizeStatus(await module.contactsStatus());
  if (operation === "search") {
    const limit = integer(args.limit, 25, 1, MAX_RESULTS);
    return (await module.searchContacts(text(args.query, "", 256), limit))
      .map(normalizeContact)
      .filter((contact): contact is EdgeContact => contact !== null)
      .sort(contactOrder)
      .slice(0, limit);
  }
  if (operation === "upsert") {
    return normalizeContact(
      await module.upsertContact(normalizeContactInput(args.contact ?? args)),
    );
  }
  if (operation === "pick") throw new Error("user_initiated_operation_required");
  throw new Error(`unsupported_contacts_operation:${operation}`);
}

async function calendarAvailable(platform: "ios" | "android"): Promise<boolean> {
  if (Platform.OS !== platform) return false;
  const module = getNativeModule();
  if (!module) return false;
  try {
    return normalizeStatus(await module.calendarStatus()).platformSupported;
  } catch {
    return false;
  }
}

async function calendarCall(
  operation: string,
  args: Record<string, unknown>,
  platform: "ios" | "android",
): Promise<unknown> {
  if (Platform.OS !== platform) throw new Error("calendar_provider_wrong_platform");
  const module = getNativeModule();
  if (!module) throw new Error("calendar_native_module_unavailable");
  if (operation === "status") return normalizeStatus(await module.calendarStatus());
  if (operation === "query") {
    const now = Date.now();
    const from = finite(args.from, now - 30 * 24 * 60 * 60 * 1000);
    const requestedTo = finite(args.to, now + 365 * 24 * 60 * 60 * 1000);
    if (from >= requestedTo) throw new Error("calendar_query_invalid_range");
    return module.queryCalendar(
      from,
      Math.min(requestedTo, from + MAX_CALENDAR_RANGE),
      integer(args.limit, 100, 1, MAX_RESULTS),
    );
  }
  if (operation === "event") {
    return module.upsertCalendarEvent(normalizeCalendarItem(args.event ?? args, "event"));
  }
  if (operation === "reminder") {
    return module.upsertReminder(normalizeCalendarItem(args.reminder ?? args, "reminder"));
  }
  throw new Error(`unsupported_calendar_operation:${operation}`);
}

export function normalizeContact(value: unknown): EdgeContact | null {
  const raw = object(value);
  const id = optionalIdentifier(raw.id);
  if (!id) return null;
  const contact: EdgeContact = {
    id,
    phoneNumbers: labeledValues(raw.phoneNumbers),
    emailAddresses: labeledValues(raw.emailAddresses),
  };
  for (const key of [
    "givenName",
    "familyName",
    "middleName",
    "nickname",
    "displayName",
    "organizationName",
    "jobTitle",
  ] as const) {
    const normalized = optionalText(raw[key], MAX_TEXT);
    if (normalized) contact[key] = normalized;
  }
  return contact;
}

function normalizeContactInput(value: unknown): Record<string, unknown> {
  const raw = object(value);
  const result: Record<string, unknown> = {};
  const id = optionalIdentifier(raw.id);
  if (id) result.id = id;
  for (const key of [
    "givenName",
    "familyName",
    "middleName",
    "nickname",
    "organizationName",
    "jobTitle",
  ]) {
    const normalized = optionalText(raw[key], MAX_TEXT);
    if (normalized) result[key] = normalized;
  }
  result.phoneNumbers = labeledValues(raw.phoneNumbers);
  result.emailAddresses = labeledValues(raw.emailAddresses);
  if (
    !result.id &&
    !result.givenName &&
    !result.familyName &&
    !result.organizationName &&
    !(result.phoneNumbers as unknown[]).length &&
    !(result.emailAddresses as unknown[]).length
  ) {
    throw new Error("contact_input_empty");
  }
  return result;
}

function normalizeCalendarItem(
  value: unknown,
  kind: "event" | "reminder",
): Record<string, unknown> {
  const raw = object(value);
  const result: Record<string, unknown> = {};
  const id = optionalIdentifier(raw.id);
  const calendarId = optionalIdentifier(raw.calendarId);
  if (id) result.id = id;
  if (calendarId) result.calendarId = calendarId;
  result.title = text(raw.title, kind === "event" ? "Untitled event" : "Reminder", MAX_TEXT);
  for (const key of ["notes", "location", "timeZone", "url"] as const) {
    const normalized = optionalText(raw[key], MAX_TEXT);
    if (normalized) result[key] = normalized;
  }
  for (const key of ["start", "end", "due"] as const) {
    const normalized = finite(raw[key], Number.NaN);
    if (Number.isFinite(normalized)) result[key] = normalized;
  }
  if (typeof raw.completed === "boolean") result.completed = raw.completed;
  if (typeof raw.allDay === "boolean") result.allDay = raw.allDay;
  return result;
}

function subscribeNativeChange(
  nativeEvent: "onContactsChanged" | "onCalendarStoreChanged",
  event: "contacts-changed" | "store-changed",
  emit: (event: EdgeIntegrationEvent) => void,
): () => void {
  const module = getNativeModule();
  if (!module?.addListener) return () => {};
  const subscription = module.addListener(nativeEvent, (value) => {
    const observedAt = finite(object(value).observedAt, Date.now());
    emit({ event, payload: {}, observedAt });
  });
  return () => subscription.remove();
}

function normalizeStatus(value: unknown): PersonalDataStatus {
  const raw = object(value);
  const result: PersonalDataStatus = {
    provider: text(raw.provider, "unavailable", 128),
    platformSupported: raw.platformSupported === true,
    sharingEnabled: raw.platformSupported === true && raw.sharingEnabled === true,
  };
  for (const key of ["permissionStatus", "eventsPermission", "remindersPermission"] as const) {
    const status = optionalText(raw[key], 64);
    if (status) result[key] = status;
  }
  if (typeof raw.remindersSupported === "boolean") {
    result.remindersSupported = raw.remindersSupported;
  }
  const note = optionalText(raw.note, 512);
  if (note) result.note = note;
  return result;
}

function labeledValues(value: unknown): Array<{ label?: string; value: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const raw = object(item);
      const normalized = optionalText(raw.value, MAX_TEXT);
      if (!normalized) return null;
      const label = optionalText(raw.label, 128);
      return { ...(label ? { label } : {}), value: normalized };
    })
    .filter((item): item is { label?: string; value: string } => item !== null)
    .slice(0, 20);
}

function contactOrder(a: EdgeContact, b: EdgeContact): number {
  const aName = a.displayName ?? `${a.givenName ?? ""} ${a.familyName ?? ""}`.trim();
  const bName = b.displayName ?? `${b.givenName ?? ""} ${b.familyName ?? ""}`.trim();
  return aName.localeCompare(bName) || a.id.localeCompare(b.id);
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function optionalText(value: unknown, maximum: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized ? normalized.slice(0, maximum) : null;
}

function optionalIdentifier(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized && normalized.length <= MAX_ID ? normalized : null;
}

function text(value: unknown, fallback: string, maximum: number): string {
  return optionalText(value, maximum) ?? fallback;
}

function integer(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.trunc(value)))
    : fallback;
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
