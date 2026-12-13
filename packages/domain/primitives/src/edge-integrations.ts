/**
 * Edge-consented integrations.
 *
 * CommandAGI's intelligence remains in the cloud. A binding is a revocable, user-authorized
 * interface to a embodiment, browser, local application, account session, sensor, or peripheral. The
 * edge owns consent and performs the operation that its platform allows; observations may be
 * returned or streamed to cloud intelligence according to the binding's explicit egress policy.
 *
 * An integration is semantic ("consumer WhatsApp"). A binding is concrete ("Android notification
 * reply", "WhatsApp Web extension", or "iOS share sheet"). Operations and events are declared per
 * binding because platform support is never safely inferred from an integration-level boolean.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";

const Id = lazySchema(() => z.string().regex(/^[a-z0-9]+(?:[._/-][a-z0-9]+)*$/));
const NonEmptyString = lazySchema(() => z.string().min(1));

export const EdgePlatform = lazySchema(() => z.enum([
  "ios",
  "ipados",
  "watchos",
  "tvos",
  "visionos",
  "android",
  "wearos",
  "android-automotive",
  "android-xr",
  "macos",
  "windows",
  "linux",
  "chromeos",
]));
export type EdgePlatform = z.infer<typeof EdgePlatform>;

/** The software surface which owns the adapter, separate from its operating system. */
export const EdgeSurface = lazySchema(() => z.enum([
  "browser",
  "browser-extension",
  "mobile-app",
  "desktop-app",
  "host-daemon",
  "wearable-app",
  "headset-app",
  "vehicle-app",
  "embedded-host",
]));
export type EdgeSurface = z.infer<typeof EdgeSurface>;

/** The build graph which must compile and register a shim. */
export const EdgeCompileTarget = lazySchema(() => z.enum([
  "web",
  "react-native",
  "electron",
  "node",
  "swift",
  "kotlin",
  "extension",
  "native",
  "embedded",
]));
export type EdgeCompileTarget = z.infer<typeof EdgeCompileTarget>;

export const EdgeIntegrationCategory = lazySchema(() => z.enum([
  "health",
  "personal",
  "communication",
  "attention",
  "perception",
  "media",
  "mobility",
  "home",
  "hardware",
  "browser",
  "system",
  "security",
  "accessibility",
  "spatial",
  "vehicle",
  "developer",
]));
export type EdgeIntegrationCategory = z.infer<typeof EdgeIntegrationCategory>;

export const EdgeIntegrationAccess = lazySchema(() => z.enum(["read", "write", "execute"]));
export type EdgeIntegrationAccess = z.infer<typeof EdgeIntegrationAccess>;

export const EdgeConsentMechanism = lazySchema(() => z.enum([
  "system-permission",
  "per-action",
  "app-install",
  "app-settings",
  "notification-access",
  "default-app-role",
  "browser-permission",
  "browser-host-permission",
  "accessibility-permission",
  "account-session",
  "enterprise-policy",
  "hardware-pairing",
  "biometric-confirmation",
]));
export type EdgeConsentMechanism = z.infer<typeof EdgeConsentMechanism>;

export const EdgeRevocationMechanism = lazySchema(() => z.enum([
  "os-settings",
  "app-settings",
  "browser-settings",
  "extension-uninstall",
  "sign-out",
  "disconnect-embodiment",
  "enterprise-admin",
  "per-action",
]));
export type EdgeRevocationMechanism = z.infer<typeof EdgeRevocationMechanism>;

export const EdgeExecutionLocation = lazySchema(() => z.enum(["edge", "coordinated"]));
export type EdgeExecutionLocation = z.infer<typeof EdgeExecutionLocation>;

/**
 * How a binding may return observations to cloud intelligence. `allowed` still means only data
 * produced by a granted operation, never ambient access outside the declared scopes.
 */
export const EdgeEgressMode = lazySchema(() => z.enum([
  "none",
  "metadata-only",
  "selected-data",
  "allowed",
  "stream",
]));
export type EdgeEgressMode = z.infer<typeof EdgeEgressMode>;

export const EdgeBackgroundMode = lazySchema(() => z.enum(["none", "best-effort", "event-driven", "continuous"]));
export type EdgeBackgroundMode = z.infer<typeof EdgeBackgroundMode>;

export const EdgeIntegrationOperationSpecSchema = lazySchema(() => z
  .object({
    id: Id,
    label: NonEmptyString,
    access: EdgeIntegrationAccess,
    blurb: NonEmptyString,
    userInitiated: z.boolean().optional(),
    userPresence: z.boolean().optional(),
    sensitive: z.boolean().optional(),
    /** Narrows the binding egress policy for this operation; it can never widen that policy. */
    egress: EdgeEgressMode.optional(),
  })
  .strict());
export type EdgeIntegrationOperationSpec = z.infer<typeof EdgeIntegrationOperationSpecSchema>;

export const EdgeIntegrationEventSpecSchema = lazySchema(() => z
  .object({
    id: Id,
    label: NonEmptyString,
    blurb: NonEmptyString,
    sensitive: z.boolean().optional(),
  })
  .strict());
export type EdgeIntegrationEventSpec = z.infer<typeof EdgeIntegrationEventSpecSchema>;

export const EdgeIntegrationBindingSchema = lazySchema(() => z
  .object({
    id: Id,
    compileTarget: EdgeCompileTarget,
    surface: EdgeSurface,
    /** Empty means platform-neutral, as for a standards-based browser extension. */
    platforms: z.array(EdgePlatform),
    minimumVersion: z.record(EdgePlatform, NonEmptyString).optional(),
    /** Stable adapter key registered by this target's build; not a dynamic import path. */
    shim: Id,
    /** Semantic operation and event ids from the owning integration. */
    operationIds: z.array(Id).min(1),
    eventIds: z.array(Id).default([]),
    consent: z
      .object({
        authority: z.literal("edge"),
        mechanism: EdgeConsentMechanism,
        scopes: z.array(NonEmptyString).min(1),
        revocation: EdgeRevocationMechanism,
      })
      .strict(),
    execution: z
      .object({
        location: EdgeExecutionLocation,
        egress: EdgeEgressMode,
        networkRequired: z.boolean().optional(),
      })
      .strict(),
    runtime: z
      .object({
        background: EdgeBackgroundMode,
        requiresForeground: z.boolean().optional(),
        requiresUnlocked: z.boolean().optional(),
        requiresUserPresence: z.boolean().optional(),
        constraints: z.array(NonEmptyString).default([]),
      })
      .strict(),
  })
  .strict());
export type EdgeIntegrationBinding = z.infer<typeof EdgeIntegrationBindingSchema>;

export const EdgeIntegrationSpecSchema = lazySchema(() => z
  .object({
    id: Id,
    label: NonEmptyString,
    category: EdgeIntegrationCategory,
    blurb: NonEmptyString,
    icon: NonEmptyString,
    intelligence: z.literal("cloud"),
    bindings: z.array(EdgeIntegrationBindingSchema).min(1),
    operations: z.array(EdgeIntegrationOperationSpecSchema).min(1),
    events: z.array(EdgeIntegrationEventSpecSchema).default([]),
    distributionGate: NonEmptyString.optional(),
    setupNote: NonEmptyString,
    website: z.string().url(),
  })
  .strict());
export type EdgeIntegrationSpec = z.infer<typeof EdgeIntegrationSpecSchema>;
type EdgeIntegrationDefinition = z.input<typeof EdgeIntegrationSpecSchema>;

const read = (
  id: string,
  label: string,
  blurb: string,
  options: Pick<
    EdgeIntegrationOperationSpec,
    "sensitive" | "userInitiated" | "userPresence" | "egress"
  > = {},
): EdgeIntegrationOperationSpec => ({ id, label, access: "read", blurb, ...options });
const write = (
  id: string,
  label: string,
  blurb: string,
  options: Pick<
    EdgeIntegrationOperationSpec,
    "sensitive" | "userInitiated" | "userPresence" | "egress"
  > = {},
): EdgeIntegrationOperationSpec => ({ id, label, access: "write", blurb, ...options });
const execute = (
  id: string,
  label: string,
  blurb: string,
  options: Pick<
    EdgeIntegrationOperationSpec,
    "sensitive" | "userInitiated" | "userPresence" | "egress"
  > = {},
): EdgeIntegrationOperationSpec => ({ id, label, access: "execute", blurb, ...options });
const event = (
  id: string,
  label: string,
  blurb: string,
  sensitive = false,
): EdgeIntegrationEventSpec => ({ id, label, blurb, ...(sensitive ? { sensitive: true } : {}) });

type BindingInput = Omit<
  z.input<typeof EdgeIntegrationBindingSchema>,
  "consent" | "execution" | "runtime"
> & {
  consent: [EdgeConsentMechanism, string[], EdgeRevocationMechanism];
  execution?: [EdgeExecutionLocation, EdgeEgressMode, boolean?];
  runtime?: [EdgeBackgroundMode, boolean?, boolean?, boolean?, string[]?];
};

const binding = (input: BindingInput): EdgeIntegrationBinding =>
  EdgeIntegrationBindingSchema.parse({
    ...input,
    consent: {
      authority: "edge",
      mechanism: input.consent[0],
      scopes: input.consent[1],
      revocation: input.consent[2],
    },
    execution: {
      location: input.execution?.[0] ?? "edge",
      egress: input.execution?.[1] ?? "allowed",
      ...(input.execution?.[2] === undefined ? {} : { networkRequired: input.execution[2] }),
    },
    runtime: {
      background: input.runtime?.[0] ?? "none",
      ...(input.runtime?.[1] ? { requiresForeground: true } : {}),
      ...(input.runtime?.[2] ? { requiresUnlocked: true } : {}),
      ...(input.runtime?.[3] ? { requiresUserPresence: true } : {}),
      constraints: input.runtime?.[4] ?? [],
    },
  });

function defineIntegration(input: EdgeIntegrationDefinition): EdgeIntegrationSpec {
  const parsed = EdgeIntegrationSpecSchema.parse(input);
  const operationIds = new Set(parsed.operations.map((operation) => operation.id));
  const eventIds = new Set(parsed.events.map((item) => item.id));
  if (operationIds.size !== parsed.operations.length) {
    throw new Error(`${parsed.id}: duplicate operation id`);
  }
  if (eventIds.size !== parsed.events.length) throw new Error(`${parsed.id}: duplicate event id`);
  const bindingIds = new Set<string>();
  const shims = new Set<string>();
  for (const item of parsed.bindings) {
    if (bindingIds.has(item.id)) throw new Error(`${parsed.id}: duplicate binding ${item.id}`);
    if (shims.has(item.shim)) throw new Error(`${parsed.id}: duplicate shim ${item.shim}`);
    bindingIds.add(item.id);
    shims.add(item.shim);
    if (new Set(item.operationIds).size !== item.operationIds.length) {
      throw new Error(`${parsed.id}/${item.id}: duplicate operation reference`);
    }
    if (new Set(item.eventIds).size !== item.eventIds.length) {
      throw new Error(`${parsed.id}/${item.id}: duplicate event reference`);
    }
    for (const id of item.operationIds) {
      if (!operationIds.has(id))
        throw new Error(`${parsed.id}/${item.id}: unknown operation ${id}`);
    }
    for (const id of item.eventIds) {
      if (!eventIds.has(id)) throw new Error(`${parsed.id}/${item.id}: unknown event ${id}`);
    }
  }
  return parsed;
}

const status = read(
  "status",
  "Check access",
  "Report availability, permission, and connection state.",
);
const disconnect = execute(
  "disconnect",
  "Disconnect",
  "Disable this edge bridge without changing unrelated embodiment permissions.",
  { userInitiated: true, sensitive: true },
);

/**
 * The catalog describes honest public integration surfaces, including constrained handoffs.
 * Vendor-specific apps in the long tail can reuse notification, share, browser, accessibility,
 * local-network, or peripheral bindings without pretending that a private native API exists.
 */
const defineCatalog = (): EdgeIntegrationSpec[] => [
  defineIntegration({
    id: "apple-health",
    label: "Apple Health",
    category: "health",
    blurb: "Permission-scoped HealthKit wellness and workout data from Apple embodiments.",
    icon: "apple",
    intelligence: "cloud",
    website: "https://developer.apple.com/health-fitness/",
    distributionGate: "Apple HealthKit entitlement, privacy disclosure, and App Review acceptance",
    setupNote:
      "The system Health sheet grants individual data types and Health settings revoke them.",
    operations: [
      status,
      execute("authorize", "Choose health access", "Open the HealthKit authorization sheet.", {
        userInitiated: true,
        sensitive: true,
      }),
      disconnect,
      read(
        "summary",
        "Read wellness summary",
        "Read bounded activity, heart, sleep, and workout data.",
        {
          sensitive: true,
        },
      ),
      write("workout", "Save workout", "Save a user-approved workout to HealthKit.", {
        sensitive: true,
        userPresence: true,
      }),
    ],
    events: [
      event("health-changed", "Health changed", "A granted HealthKit data type changed.", true),
      event("workout-live", "Live workout samples", "Stream samples from an active workout.", true),
    ],
    bindings: [
      binding({
        id: "iphone-ipad",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados"],
        minimumVersion: { ios: "15.1", ipados: "17.0" },
        shim: "apple-health/react-native",
        operationIds: ["status", "authorize", "disconnect", "summary"],
        eventIds: [],
        consent: ["system-permission", ["health.read"], "os-settings"],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "apple-watch",
        compileTarget: "swift",
        surface: "wearable-app",
        platforms: ["watchos"],
        minimumVersion: { watchos: "8.0" },
        shim: "apple-health/watchkit",
        operationIds: ["status", "authorize", "disconnect", "summary", "workout"],
        eventIds: ["health-changed", "workout-live"],
        consent: ["system-permission", ["health.read", "workouts.write"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["continuous", false, true],
      }),
      binding({
        id: "vision-pro",
        compileTarget: "swift",
        surface: "headset-app",
        platforms: ["visionos"],
        minimumVersion: { visionos: "1.0" },
        shim: "apple-health/visionos",
        operationIds: ["status", "authorize", "disconnect", "summary"],
        eventIds: ["health-changed"],
        consent: ["system-permission", ["health.read"], "os-settings"],
        runtime: ["event-driven", false, true],
      }),
    ],
  }),
  defineIntegration({
    id: "health-connect",
    label: "Health Connect",
    category: "health",
    blurb: "Permission-scoped Android health, fitness, sleep, and workout records.",
    icon: "android",
    intelligence: "cloud",
    website: "https://developer.android.com/health-and-fitness/guides/health-connect",
    distributionGate: "Google Play Health apps declaration and approval for requested data types",
    setupNote:
      "Health Connect grants individual data types and exposes its own revocation controls.",
    operations: [
      status,
      execute("authorize", "Choose health access", "Open the Health Connect permission sheet.", {
        userInitiated: true,
        sensitive: true,
      }),
      disconnect,
      read(
        "summary",
        "Read wellness summary",
        "Read bounded activity, heart, sleep, and workout data.",
        {
          sensitive: true,
        },
      ),
    ],
    events: [],
    bindings: [
      binding({
        id: "android-health-connect",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["android"],
        minimumVersion: { android: "9 (API 28) with Google Play services" },
        shim: "health-connect/react-native",
        operationIds: ["status", "authorize", "disconnect", "summary"],
        eventIds: [],
        consent: ["system-permission", ["health.read"], "os-settings"],
        runtime: ["event-driven", false, true],
      }),
    ],
  }),
  defineIntegration({
    id: "notification-center",
    label: "Notification center",
    category: "attention",
    blurb: "Observe and act on other applications' notifications where the OS exposes that role.",
    icon: "bell",
    intelligence: "cloud",
    website:
      "https://developer.android.com/reference/android/service/notification/NotificationListenerService",
    setupNote:
      "Android users explicitly grant special notification access and may revoke it at any time.",
    operations: [
      status,
      execute(
        "authorize",
        "Choose notification access",
        "Open the OS notification-access settings.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
        },
      ),
      disconnect,
      read("list", "List notifications", "Read active notification metadata and visible content.", {
        sensitive: true,
      }),
      execute(
        "open",
        "Open notification",
        "Open the application destination exposed by a notification.",
        {
          sensitive: true,
        },
      ),
      write(
        "reply",
        "Reply",
        "Submit text through a notification's supported direct-reply action.",
        {
          sensitive: true,
        },
      ),
      execute("dismiss", "Dismiss", "Dismiss a notification from the embodiment."),
    ],
    events: [
      event(
        "posted",
        "Notification posted",
        "A visible application notification was posted.",
        true,
      ),
      event("removed", "Notification removed", "A notification was removed."),
      event("ranking-changed", "Notification ranking changed", "Notification priority changed."),
    ],
    bindings: [
      binding({
        id: "android-listener",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["android"],
        minimumVersion: { android: "7.0 (API 24)" },
        shim: "notifications/android-listener",
        operationIds: ["status", "authorize", "disconnect", "list", "open", "reply", "dismiss"],
        eventIds: ["posted", "removed", "ranking-changed"],
        consent: [
          "notification-access",
          ["notifications.read", "notifications.act"],
          "os-settings",
        ],
        execution: ["edge", "allowed", true],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          ["Reply exists only when the source app supplies RemoteInput."],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "user-notifications",
    label: "CommandAGI notifications",
    category: "attention",
    blurb:
      "Present bounded, CommandAGI-owned attention prompts through a consented local notification surface.",
    icon: "bell",
    intelligence: "cloud",
    website: "https://www.electronjs.org/docs/latest/api/notification",
    setupNote:
      "This is separate from observing other apps' notification centers. It is off by default, and the owner controls notification access, preview detail, and sound on each edge.",
    operations: [
      read(
        "status",
        "Check notification access",
        "Report runtime support, owner policy, lock state, and bounded active counts without returning notification content.",
        { egress: "metadata-only" },
      ),
      execute(
        "authorize",
        "Choose notification access",
        "Open the local platform's owner-controlled notification permission prompt or settings.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      disconnect,
      write(
        "show",
        "Show notification",
        "Submit a bounded CommandAGI-owned text notification under the edge's preview and sound policy.",
        { sensitive: true, egress: "metadata-only" },
      ),
      read(
        "active",
        "List active notifications",
        "List bounded identifiers and lifecycle metadata for notifications owned by this provider, never their title or body.",
        { sensitive: true, egress: "metadata-only" },
      ),
      execute(
        "close",
        "Close notification",
        "Request closure of the exact active CommandAGI-owned notification identifier.",
        { sensitive: true, egress: "metadata-only" },
      ),
    ],
    events: [
      event(
        "activated",
        "Notification activated",
        "The local platform reported that the owner activated a CommandAGI notification.",
        true,
      ),
      event(
        "closed",
        "Notification closed",
        "The local platform reported that a CommandAGI notification closed.",
        true,
      ),
      event(
        "delivery-failed",
        "Notification delivery failed",
        "The local provider reported a metadata-only notification submission failure.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "desktop-electron",
        compileTarget: "electron",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "notifications/electron-owned",
        operationIds: ["status", "disconnect", "show", "active", "close"],
        eventIds: ["activated", "closed", "delivery-failed"],
        consent: [
          "app-settings",
          [
            "notifications.show",
            "notifications.preview.generic",
            "notifications.preview.title-only",
            "notifications.preview.full",
            "notifications.sound",
          ],
          "app-settings",
        ],
        execution: ["coordinated", "metadata-only", true],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Concrete Electron main-process provider on macOS, Windows, and Linux; the renderer, bare Node host, and rental hosts do not claim this binding.",
            "The independently persisted Allow notifications and Allow sounds owner toggles default off; previewMode defaults to generic and may be generic, title-only, or full. A remote call cannot enable any toggle or widen preview detail.",
            "show accepts exactly {requestId,title,body?,silent?}: requestId is 1-128 ASCII letters, digits, dot, underscore, colon, or hyphen; text is CRLF-normalized, NFC-normalized plain text with dangerous controls and unpaired surrogates rejected.",
            "A title is required and limited to 64 Unicode code points and 128 UTF-8 bytes; body is optional and limited to 160 Unicode code points; normalized title plus body is limited to 240 UTF-8 bytes.",
            "silent defaults true. silent:false is honored only while the owner has independently enabled notification sounds.",
            "generic preview renders fixed CommandAGI attention text, title-only omits the proposed body, and full renders the bounded proposed title and body.",
            "The provider keeps at most 16 active memory-only records, accepts at most 3 new submissions per minute and 20 per hour, rejects excess work without queuing, and treats a repeated live requestId as idempotent without creating a duplicate.",
            "show results contain only notificationId, createdAt, submitted, mediaType, titleCodePoints, bodyCodePoints, utf8Bytes, and effective silent state. submitted means handed to Electron, never displayed, delivered, or read.",
            "active returns at most 16 identifiers and lifecycle metadata and never title, body, preview text, or OS notification history. close accepts only an exact currently active notificationId and reports a best-effort close request.",
            "activated, closed, and delivery-failed events contain identifiers and lifecycle metadata only. Electron 33 exposes the asynchronous failed callback only on Windows; synchronous submission rejection remains an operation failure elsewhere.",
            "Disable, disconnect, sign-out, host disconnect, screen lock, suspend, process quit, native close, and provider failure clear matching in-memory content and request records; show is rejected while the screen is locked.",
            "Native close is best-effort: the OS may retain or display notification history after process exit, and this Electron version cannot enumerate or remove prior-process history.",
            "Actions, inline reply, scheduling, deep links, images, icons, attachments, custom or critical sounds, delivery/read receipts, DND or Focus bypass, and access to other applications' notifications are excluded.",
          ],
        ],
      }),
      binding({
        id: "mobile-local-notifications",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        minimumVersion: {
          ios: "15.1",
          ipados: "15.1",
          android: "7.0 (API 24)",
        },
        shim: "user-notifications/mobile-local",
        operationIds: ["status", "authorize", "disconnect", "show", "active", "close"],
        eventIds: ["activated", "closed", "delivery-failed"],
        consent: [
          "system-permission",
          ["notifications.show", "notifications.sound"],
          "os-settings",
        ],
        execution: ["coordinated", "metadata-only", true],
        runtime: [
          "none",
          true,
          false,
          false,
          [
            "Concrete Expo SDK 52 provider using expo-notifications 0.29 on signed iOS, iPadOS, and Android native builds; it schedules only CommandAGI-owned local notifications and does not register for remote push tokens.",
            "The provider is reachable only while the owner-facing mobile app and its HostClient are foregrounded. It declares no headless task, background service, background fetch, silent-push wakeup, or durable cloud-to-embodiment delivery path.",
            "authorize is rejected over the remote integration channel. Only a fresh owner action in the visible foreground settings surface may show permission education and invoke the operating-system notification prompt.",
            "The independently persisted Allow notifications and Allow sounds owner toggles default off; previewMode defaults to generic and may be generic, title-only, or full. A remote call cannot enable any toggle or widen preview detail.",
            "show accepts exactly {requestId,title,body?,silent?}: requestId is 1-128 ASCII letters, digits, dot, underscore, colon, or hyphen; text is CRLF-normalized, NFC-normalized plain text with dangerous controls and unpaired surrogates rejected.",
            "A title is required and limited to 64 Unicode code points and 128 UTF-8 bytes; body is optional and limited to 160 Unicode code points; normalized title plus body is limited to 240 UTF-8 bytes.",
            "silent defaults true. silent:false is honored only while the owner has independently enabled notification sounds; Android uses one stable commandagi-attention-v1 channel and per-notification silence without recreating the owner-controlled channel.",
            "generic preview renders fixed CommandAGI attention text, title-only omits the proposed body, and full renders the bounded proposed title and body.",
            "The provider keeps at most 16 active metadata records, accepts at most 3 new submissions per minute and 20 per hour, rejects excess work without queuing, and treats a repeated live requestId as idempotent without creating a duplicate.",
            "Only bounded owner policy, active metadata, SHA-256 request keys and content fingerprints, rate timestamps, and pending activation metadata are persisted locally. Proposed or rendered notification text and raw request identifiers are never persisted; status, active, results, and events expose identifiers and lifecycle metadata only.",
            "show means submitted for immediate handling by the local Expo notification scheduler, never displayed, delivered, read, or retained. Activated and closed observations are best-effort lifecycle signals; expo-notifications does not provide a portable delivery-failure receipt.",
            "Disable, disconnect, sign-out, terminal host stop, and provider failure cancel matching scheduled notifications where the OS permits and clear in-memory content, request records, and listeners.",
            "Lock-screen presentation, Focus or Do Not Disturb, OS notification history, user dismissal, and removal remain OS-authoritative. Closing an identifier is best-effort and cannot erase already retained platform history.",
            "Actions, inline reply, scheduling for future delivery, deep links supplied by callers, images, attachments, caller-supplied icons, badges, custom or critical sounds, delivery or read receipts, Focus or DND bypass, and access to other applications' notifications are excluded.",
          ],
        ],
      }),
      binding({
        id: "chromium-extension",
        compileTarget: "extension",
        surface: "browser-extension",
        platforms: [],
        shim: "user-notifications/chromium-extension",
        operationIds: ["status", "authorize", "disconnect", "show", "active", "close"],
        eventIds: ["activated", "closed", "delivery-failed"],
        consent: ["browser-permission", ["notifications"], "browser-settings"],
        execution: ["coordinated", "metadata-only", true],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          [
            "Concrete Chromium extension provider using chrome.notifications; the notifications API permission remains optional and authorize may request it only from a visible extension popup after a fresh local owner action.",
            "The owner controls independently persisted notification access, generic, title-only, or full preview detail, and sound. silent defaults true and silent:false is honored only while the owner has independently enabled sound; remote calls cannot grant permission, enable access or sound, or widen preview detail.",
            "The provider keeps at most 16 active records, accepts at most 3 new submissions per minute and 20 per hour, rejects excess work without queuing, and treats a repeated live requestId as idempotent without creating a duplicate.",
            "Active records, operation results, and activated, closed, and delivery-failed events contain identifiers and lifecycle metadata only; proposed and rendered notification text is never persisted or returned.",
            "The Manifest V3 service worker may be suspended between events. Runtime records are reconstructed only from bounded metadata storage, and provider availability is event-driven rather than continuous.",
            "Chromium extensions cannot reliably detect operating-system lock state. Lock-screen presentation and retained OS notification history remain platform-authoritative, and close or clear is best-effort.",
            "Notification buttons, inline reply, external links, deep links, caller-supplied images or icons, scheduling, custom or critical sounds, delivery or read receipts, DND or Focus bypass, and access to other applications' notifications are excluded; the extension uses only its fixed packaged icon.",
            "Chrome 116 or newer is required for the implemented extension host and its service-worker lifecycle assumptions.",
          ],
        ],
      }),
      binding({
        id: "browser-notifications",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "user-notifications/browser",
        operationIds: ["status", "authorize", "disconnect", "show", "active", "close"],
        eventIds: ["activated", "closed", "delivery-failed"],
        consent: ["system-permission", ["notifications.show"], "browser-settings"],
        execution: ["coordinated", "metadata-only", true],
        runtime: [
          "event-driven",
          true,
          false,
          false,
          [
            "Concrete standards-web provider using Notification.requestPermission, ServiceWorkerRegistration.showNotification/getNotifications, Cache Storage, and the Web Locks API in a secure same-origin CommandAGI page controlled by an active service worker; availability is determined by exact method and controller probes rather than browser or operating-system names, and service-worker readiness is bounded to five seconds.",
            "authorize is rejected over the remote integration channel. Only a fresh owner action in a visible top-level CommandAGI page may invoke Notification.requestPermission; iframe, hidden-page, startup, timer, and service-worker permission requests are rejected.",
            "The independently persisted Allow notifications owner toggle defaults off. This binding always renders fixed generic CommandAGI attention text with silent:true; proposed title and body are validated only for the bounded semantic envelope and are never displayed by this binding.",
            "show accepts exactly {requestId,title,body?,silent?}: requestId is 1-128 ASCII letters, digits, dot, underscore, colon, or hyphen; text is CRLF-normalized, NFC-normalized plain text with dangerous controls and unpaired surrogates rejected.",
            "A title is required and limited to 64 Unicode code points and 128 UTF-8 bytes; body is optional and limited to 160 Unicode code points; normalized title plus body is limited to 240 UTF-8 bytes. silent defaults true and silent:false is rejected.",
            "The provider uses an account-scoped Web Lock around reload-modify-persist operations across tabs, keeps at most 16 active records, accepts at most 3 new submissions per minute and 20 per hour, rejects excess work without queuing, and treats a repeated live requestId as idempotent without creating a duplicate.",
            "Only owner policy, a non-secret SHA-256 account scope, salted SHA-256 request keys and content fingerprints, bounded active lifecycle metadata, rate timestamps, and at most 64 pending service-worker lifecycle events for 24 hours are persisted in provider-controlled same-origin storage. Raw account ids, raw request ids, and proposed caller content are never placed in notifications, event storage, operation results, or event egress; the browser or operating system may retain the fixed rendered generic text.",
            "show results contain only notificationId, createdAt, submitted, mediaType, titleCodePoints, bodyCodePoints, utf8Bytes, and silent:true. submitted means the service worker accepted the showNotification request, never displayed, delivered, seen, opened, or read.",
            "active returns at most 16 provider-owned identifiers and lifecycle metadata after best-effort reconciliation with ServiceWorkerRegistration.getNotifications. close accepts only an exact active identifier and calls Notification.close best-effort; neither operation exposes browser notification history or content.",
            "The remote provider is available only while a visible same-origin CommandAGI page is connected and controls the service worker. The service worker may later wake for bounded notificationclick or notificationclose events, but it is not continuously alive, a Web Push subscription, or a durable cloud-to-browser delivery channel.",
            "activated, closed, and delivery-failed events contain identifiers and lifecycle metadata only. Service-worker events may be persisted briefly until a same-origin page reconnects; browsers may omit close events, and delivery-failed covers only synchronous or promise-level submission failure, never an asynchronous delivery receipt.",
            "Activation may focus an already-open same-origin CommandAGI client but does not navigate to a caller-supplied URL. Exact tag, data-marker, notification-id, and account-scope checks keep Web Push outside this provider. Disable, disconnect, sign-out, cross-tab account reset, page-provider disposal, metadata corruption recovery, and permission loss clear bounded provider metadata and request only matching account-owned notifications to close where the browser permits.",
            "Permission state, lock-screen display, retained notification history, Focus or Do Not Disturb, batching, replacement, dismissal, service-worker scheduling, and notification event delivery remain browser and operating-system authoritative.",
            "Arbitrary or caller-supplied URLs, navigation targets, actions, buttons, inline reply, images, icons, badges, data payloads, vibration, sound, scheduling, Web Push subscriptions, background wakeups, delivery or read receipts, Focus or DND bypass, and access to another origin's notifications are excluded.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "mobile-push-notifications",
    label: "Mobile push notifications",
    category: "attention",
    blurb:
      "Enroll an installed mobile app for bounded, owner-controlled push delivery through an authenticated cloud relay.",
    icon: "bell",
    intelligence: "cloud",
    website: "https://docs.expo.dev/push-notifications/overview/",
    distributionGate:
      "Signed native build with an Expo project, APNs and FCM credentials, and the CommandAGI authenticated push service",
    setupNote:
      "Enrollment is an owner-controlled foreground action in the installed app. Once enrolled, the authenticated cloud push service can submit a bounded notification without a live HostClient connection; this is distinct from the foreground-only user-notifications/mobile-local provider.",
    operations: [
      read(
        "status",
        "Check push enrollment",
        "Report bounded permission, enrollment, generation, and revocation metadata without exposing a push token or notification content.",
        { sensitive: true, egress: "metadata-only" },
      ),
      execute(
        "authorize",
        "Enroll push notifications",
        "From a fresh foreground owner action, request operating-system permission and enroll this installed app with the authenticated push service.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      execute(
        "disconnect",
        "Disconnect push notifications",
        "From a fresh foreground owner action, revoke the server enrollment and clear local registration metadata without changing unrelated operating-system settings.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      execute(
        "rotate",
        "Rotate push registration",
        "From a fresh foreground owner action, atomically replace the server-side registration generation using the platform's current push token.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "metadata-only",
        },
      ),
    ],
    events: [],
    bindings: [
      binding({
        id: "expo-mobile-push",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        minimumVersion: {
          ios: "15.1",
          ipados: "15.1",
          android: "7.0 (API 24)",
        },
        shim: "mobile-push-notifications/expo",
        operationIds: ["status", "authorize", "disconnect", "rotate"],
        eventIds: [],
        consent: [
          "system-permission",
          ["notifications.push.receive", "notifications.push.sound"],
          "os-settings",
        ],
        execution: ["coordinated", "metadata-only", true],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          [
            "Concrete Expo SDK 52 enrollment shim using expo-notifications 0.29 on signed iOS, iPadOS, and Android native builds; Expo Go, web builds, simulators without push support, and unsigned development shells do not claim availability.",
            "authorize, disconnect, and rotate are edge-local controls that require the installed app in the visible foreground and a fresh owner action. HostClient and other remote callers must reject them.",
            "Enrollment requires all three independent trust conditions: the in-app Allow push notifications policy is on, operating-system notification permission is granted, and an authenticated current server registration exists. No one condition implies another.",
            "The in-app policy defaults off. The owner may disconnect in app, revoke notification permission in operating-system settings, or uninstall the app; disconnect invalidates the server registration but does not claim to revoke the operating-system permission.",
            "Each enrollment has owner-controlled generic, title-only, or full preview detail plus an independent sound switch. Preview defaults generic and sound defaults off; the cloud service renders each target's payload from that persisted policy and a caller cannot widen it.",
            "The Expo shim obtains and sends only the raw Expo push token, never an underlying APNs or FCM embodiment token. Every push token is a credential: it may travel only from the installed app to the authenticated enrollment endpoint and into the server's secret-bearing registration store, and is never returned by status, HostClient operations, events, analytics, logs, or push receipts.",
            "Status exposes only provider, platform, permission state, enabled state, opaque enrollment id, registration generation, and bounded timestamps. Local persistence contains only owner policy and bounded registration metadata; notification title and body are not persisted by this shim.",
            "rotate replaces the authenticated registration generation and invalidates the prior generation atomically; it does not claim that Expo, APNs, or FCM issued a different underlying token.",
            "After enrollment, delivery uses a separate authenticated cloud API and the Expo push relay. It does not invoke this HostClient provider and remains addressable when the app's HostClient or WebSocket is offline, backgrounded, or terminated.",
            "Cloud delivery requires an exact active owner-and-embodiment enrollment id and cannot create an enrollment, grant operating-system permission, enable the in-app policy, target another owner, or revive a revoked generation.",
            "The cloud API accepts only a bounded CommandAGI notification envelope and an idempotency key. It stores a domain-separated HMAC-SHA-256 idempotency key and metadata-only outcome for at most 24 hours, never a raw request id or notification title or body.",
            "The service accepts at most 3 submissions per minute and 20 per hour per enrollment and per owner, with no queue on rate rejection; fan-out to several enrolled embodiments is charged and bounded once for every target.",
            "An Expo push ticket means only that Expo accepted or rejected the submission. A push receipt means only that Expo and the upstream APNs or FCM service processed it; neither is evidence that the operating system displayed it or that the owner received, opened, or read it.",
            "A terminal invalid-registration response such as DeviceNotRegistered disables that exact generation. Transient provider errors use bounded retry with the same idempotency key and never bypass the rate envelope.",
            "OS background execution, notification display, sound, Focus or Do Not Disturb, batching, collapse, user dismissal, and retained notification history remain platform-authoritative and best-effort.",
            "Silent data pushes, background task wakeups, arbitrary caller-supplied data or deep links, caller-supplied images or icons, custom or critical sounds, badges, actions, inline reply, scheduling, delivery or read receipts, Focus or DND bypass, and access to other applications' notifications are excluded.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "system-messaging",
    label: "Phone messages",
    category: "communication",
    blurb: "SMS, MMS, and RCS through the system-supported messaging surface.",
    icon: "message",
    intelligence: "cloud",
    website: "https://developer.android.com/guide/topics/permissions/default-handlers",
    setupNote:
      "The shared mobile composer only stages a bounded proposal and opens a visible OS composer after a fresh local action. The owner must tap Send in the system UI. Full inbox or direct-send access remains a separate, declaration-only Android default-handler surface.",
    operations: [
      status,
      read("threads", "Read threads", "Read message threads and attachments.", { sensitive: true }),
      write("send", "Send message", "Send a message through the active messaging role.", {
        sensitive: true,
      }),
      write(
        "propose-compose",
        "Propose message",
        "Stage bounded text and recipient input for a short-lived, owner-visible message proposal.",
        {
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      execute(
        "compose",
        "Open message composer",
        "After a fresh local owner action, open the visible system message composer from a staged proposal; the owner must tap Send in the OS UI.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
    ],
    events: [event("message-received", "Message received", "A phone message arrived.", true)],
    bindings: [
      binding({
        id: "mobile-message-composer",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "system-messaging/mobile-composer",
        operationIds: ["status", "propose-compose", "compose"],
        eventIds: [],
        consent: ["per-action", ["message.system-composer"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          false,
          false,
          false,
          [
            "The implemented React Native provider stages one five-minute proposal; compose runs only from a fresh foreground owner action.",
            "Exactly one normalized phone-number recipient and a nonempty NFC body of at most 4,000 code points or 12,000 UTF-8 bytes; a proposal replaces any pending edge-action handoff and expires after five minutes.",
            "Open only the platform-registered visible SMS/message URI composer; the owner must tap Send in the OS UI.",
            "No inbox access, silent send, background send, delivery claim, or read-state claim.",
            "Text only; attachments are unsupported by this URI-composer binding and must be rejected.",
          ],
        ],
      }),
      binding({
        id: "android-default-sms",
        compileTarget: "kotlin",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "system-messaging/android-default",
        operationIds: ["status", "threads", "send", "propose-compose", "compose"],
        eventIds: ["message-received"],
        consent: ["default-app-role", ["sms", "mms"], "os-settings"],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only; role, permissions, carrier capabilities, Play policy, and runtime availability are authoritative.",
            "Inbox access and direct send exist only while CommandAGI is the eligible Android default SMS handler.",
            "compose is a visible user-owned handoff; it never claims that the owner sent or delivered the message.",
          ],
        ],
      }),
      binding({
        id: "apple-compose",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados"],
        shim: "system-messaging/apple-compose",
        operationIds: ["status", "propose-compose", "compose"],
        eventIds: [],
        consent: ["per-action", ["message.compose"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          false,
          false,
          false,
          [
            "Declaration only; a native MessageUI shim may present Apple's visible composer but cannot access a general Messages inbox or silently send.",
            "The owner chooses whether to tap Send or Cancel; presentation does not claim send or delivery.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "phone-telephony",
    label: "Phone and telephony",
    category: "communication",
    blurb:
      "User-visible dialer handoff plus separately authorized call-role, screening, owned-VoIP, and desktop protocol surfaces.",
    icon: "phone",
    intelligence: "cloud",
    website: "https://developer.android.com/develop/connectivity/telecom",
    distributionGate:
      "Default-phone, call-screening, call-directory, and VoIP surfaces require their platform roles, extensions, declarations, and store-policy eligibility",
    setupNote:
      "The concrete mobile binding only proposes a number and opens the system dialer after a local user action. It never places a call. Emergency numbers, emergency-call control, cellular call audio, and call recording are excluded from every binding.",
    operations: [
      status,
      write(
        "propose-dial",
        "Propose number",
        "Normalize and present a candidate phone number and display label without opening a dialer.",
        { sensitive: true, egress: "selected-data" },
      ),
      execute(
        "dial",
        "Open system dialer",
        "After a fresh local user action, visibly open the system dialer with a non-emergency number; never place the call.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      read(
        "call-state",
        "Read call state",
        "Read the coarse state of calls exposed by an eligible phone role.",
        {
          sensitive: true,
        },
      ),
      execute(
        "answer",
        "Answer call",
        "Answer a non-emergency cellular call through an eligible Android default-phone role.",
        {
          userPresence: true,
          sensitive: true,
        },
      ),
      execute(
        "reject",
        "Reject call",
        "Reject a non-emergency cellular call through an eligible Android default-phone role.",
        {
          userPresence: true,
          sensitive: true,
        },
      ),
      execute(
        "disconnect-call",
        "End call",
        "End a non-emergency cellular call through an eligible Android default-phone role.",
        {
          userPresence: true,
          sensitive: true,
        },
      ),
      execute(
        "screen-call",
        "Screen incoming call",
        "Return an allow, silence, or reject decision for an eligible incoming-call screening request.",
        {
          sensitive: true,
        },
      ),
      read(
        "identify-caller",
        "Identify caller",
        "Resolve caller-identification metadata exposed to an approved screening or directory extension.",
        {
          sensitive: true,
        },
      ),
      read(
        "call-log",
        "Read call log",
        "Read bounded call-log entries exposed to an eligible default-phone role.",
        {
          sensitive: true,
        },
      ),
      read(
        "voicemail",
        "Read voicemail",
        "Read bounded voicemail metadata exposed to an eligible carrier/default-phone surface.",
        {
          sensitive: true,
        },
      ),
      write(
        "update-call-directory",
        "Update call directory",
        "Update the caller-identification and blocking entries owned by CommandAGI's Apple Call Directory extension.",
        { sensitive: true, egress: "none" },
      ),
      execute(
        "start-owned-voip",
        "Start owned VoIP call",
        "Start a CommandAGI-owned VoIP session and report it through the platform calling UI.",
        {
          userPresence: true,
          sensitive: true,
        },
      ),
      execute(
        "answer-owned-voip",
        "Answer owned VoIP call",
        "Answer an incoming CommandAGI-owned VoIP session.",
        {
          userPresence: true,
          sensitive: true,
        },
      ),
      execute("end-owned-voip", "End owned VoIP call", "End a CommandAGI-owned VoIP session.", {
        sensitive: true,
      }),
    ],
    events: [
      event(
        "incoming-call",
        "Incoming call",
        "An eligible phone-role surface reported a non-emergency incoming call.",
        true,
      ),
      event(
        "call-state-changed",
        "Call state changed",
        "An exposed cellular call changed coarse state.",
        true,
      ),
      event("call-ended", "Call ended", "An exposed cellular call ended.", true),
      event(
        "screening-requested",
        "Screening requested",
        "An eligible non-emergency incoming call requested a screening decision.",
        true,
      ),
      event("voicemail-changed", "Voicemail changed", "An eligible voicemail store changed.", true),
      event(
        "owned-voip-state-changed",
        "Owned VoIP state changed",
        "A CommandAGI-owned VoIP session changed state.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "mobile-dialer-handoff",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "phone-telephony/mobile-dialer",
        operationIds: ["status", "propose-dial", "dial"],
        eventIds: [],
        consent: ["per-action", ["phone.dialer-handoff"], "per-action"],
        execution: ["coordinated", "allowed", true],
        runtime: [
          "none",
          false,
          false,
          false,
          [
            "dial is foreground, user-initiated, user-present, and local-only; it opens a visible system dialer and never places a call.",
            "Emergency numbers and emergency-call control are excluded.",
          ],
        ],
      }),
      binding({
        id: "android-default-phone",
        compileTarget: "kotlin",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "phone-telephony/android-default-phone",
        operationIds: [
          "status",
          "propose-dial",
          "dial",
          "call-state",
          "answer",
          "reject",
          "disconnect-call",
          "call-log",
          "voicemail",
        ],
        eventIds: ["incoming-call", "call-state-changed", "call-ended", "voicemail-changed"],
        consent: [
          "default-app-role",
          ["phone.default-role", "calls.control", "call-log.read", "voicemail.read"],
          "os-settings",
        ],
        execution: ["coordinated", "allowed", true],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          [
            "Declaration only; Android role, permission, carrier, OEM, Play policy, and runtime availability are authoritative.",
            "Emergency numbers, emergency-call control, cellular call audio, and recording are excluded.",
          ],
        ],
      }),
      binding({
        id: "android-call-screening",
        compileTarget: "kotlin",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "phone-telephony/android-call-screening",
        operationIds: ["status", "screen-call", "identify-caller"],
        eventIds: ["screening-requested"],
        consent: ["default-app-role", ["phone.call-screening"], "os-settings"],
        execution: ["coordinated", "allowed", true],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          [
            "Declaration only; the Android call-screening role and strict response deadline are authoritative.",
            "Emergency calls and numbers unavailable to the screening service are excluded.",
          ],
        ],
      }),
      binding({
        id: "apple-owned-voip",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados"],
        shim: "phone-telephony/apple-callkit-voip",
        operationIds: ["status", "start-owned-voip", "answer-owned-voip", "end-owned-voip"],
        eventIds: ["owned-voip-state-changed"],
        consent: ["system-permission", ["microphone", "owned-voip"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only; CallKit presents and coordinates CommandAGI-owned VoIP calls, not cellular call control.",
            "Emergency calling, cellular call audio, and cellular call recording are excluded.",
          ],
        ],
      }),
      binding({
        id: "apple-call-directory",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios"],
        shim: "phone-telephony/apple-call-directory",
        operationIds: ["status", "update-call-directory"],
        eventIds: [],
        consent: ["app-install", ["phone.call-directory-owned-entries"], "app-settings"],
        execution: ["edge", "none"],
        runtime: [
          "best-effort",
          false,
          true,
          false,
          [
            "Declaration only; the extension supplies CommandAGI-owned identification/blocking entries and cannot read the call log or observe calls.",
            "Emergency-number entries are excluded.",
          ],
        ],
      }),
      binding({
        id: "desktop-protocol-handoff",
        compileTarget: "electron",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "phone-telephony/desktop-protocol",
        operationIds: ["status", "propose-dial", "dial"],
        eventIds: [],
        consent: ["per-action", ["phone.tel-protocol-handoff"], "per-action"],
        execution: ["coordinated", "allowed", true],
        runtime: [
          "none",
          false,
          false,
          false,
          [
            "Declaration only; dial opens the registered tel: protocol handler after a local user action and never claims call placement.",
            "Emergency numbers and emergency-call control are excluded.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "whatsapp-consumer",
    label: "WhatsApp",
    category: "communication",
    blurb:
      "Consumer WhatsApp through honest notification, browser-session, share, and UI bindings.",
    icon: "message",
    intelligence: "cloud",
    website: "https://www.whatsapp.com/",
    setupNote:
      "Capabilities depend on the chosen local surface; the Business Platform is a separate cloud integration.",
    operations: [
      status,
      read("threads", "Read threads", "Read conversations exposed by the active binding.", {
        sensitive: true,
      }),
      write("send", "Send message", "Send text or media in an exposed conversation.", {
        sensitive: true,
      }),
      write("reply", "Reply", "Reply through an available notification action.", {
        sensitive: true,
      }),
      write(
        "propose-share",
        "Propose share",
        "Stage bounded text and an optional URL for later local review without choosing a destination.",
        {
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      execute(
        "share",
        "Open share sheet",
        "Open the system share chooser from a fresh local action without claiming WhatsApp was selected.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
    ],
    events: [
      event("message-received", "Message received", "A WhatsApp message became visible.", true),
    ],
    bindings: [
      binding({
        id: "android-notifications",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "whatsapp/android-notifications",
        operationIds: ["status", "reply"],
        eventIds: ["message-received"],
        consent: ["notification-access", ["whatsapp.notifications"], "os-settings"],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          ["Reply depends on WhatsApp exposing a direct-reply action."],
        ],
      }),
      binding({
        id: "mobile-share-sheet",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "whatsapp/mobile-share-sheet",
        operationIds: ["status", "propose-share", "share"],
        eventIds: [],
        consent: ["per-action", ["share.text", "share.url"], "per-action"],
        execution: ["coordinated", "metadata-only", true],
        runtime: [
          "none",
          true,
          true,
          true,
          [
            "Concrete provider: a proposal expires after five minutes and the share sheet opens only after a fresh owner tap.",
            "Text is limited to 4,000 Unicode code points and 12,000 UTF-8 bytes; an optional title is limited to 80 code points and 320 UTF-8 bytes.",
            "At most one HTTP(S) URL of 2,048 characters is accepted; it cannot contain credentials or a fragment.",
            "Files, attachments, media, recipient lists, preselected destinations, and activity-type hints are rejected.",
            "The system chooser is destination-neutral: availability does not prove WhatsApp is installed, shown, or selected.",
            "Remote proposal results contain only proposal identity and timestamps; no text, URL, title, destination, send, completion, or delivery result leaves the embodiment.",
            "No public consumer WhatsApp inbox or silent-send API is claimed on iOS, iPadOS, or Android.",
          ],
        ],
      }),
      binding({
        id: "web-session",
        compileTarget: "extension",
        surface: "browser-extension",
        platforms: [],
        shim: "whatsapp/web-session",
        operationIds: ["status", "threads", "send"],
        eventIds: ["message-received"],
        consent: ["browser-host-permission", ["web.whatsapp.com"], "browser-settings"],
        execution: ["coordinated", "allowed", true],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          ["Requires a signed-in WhatsApp Web session."],
        ],
      }),
      binding({
        id: "desktop-ui",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "whatsapp/desktop-accessibility",
        operationIds: ["status", "threads", "send"],
        eventIds: ["message-received"],
        consent: ["accessibility-permission", ["WhatsApp UI"], "os-settings"],
        execution: ["coordinated", "allowed", true],
        runtime: [
          "best-effort",
          false,
          true,
          false,
          ["UI automation is version-sensitive and high trust."],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "realtime-voice",
    label: "Realtime voice",
    category: "communication",
    blurb:
      "Cloud-agent speech through embodiment microphones and speakers, with separate bindings for host audio and owned VoIP.",
    icon: "mic",
    intelligence: "cloud",
    website: "https://developer.mozilla.org/docs/Web/API/WebRTC_API",
    setupNote:
      "Microphone capture starts only from a visible local action; WebRTC, owned VoIP, and route control require separate providers.",
    operations: [
      read(
        "status",
        "Check access",
        "Report bounded audio platform and session state without returning audio.",
        { egress: "metadata-only" },
      ),
      execute(
        "start",
        "Start voice session",
        "Locally start an audio session with cloud intelligence.",
        {
          userInitiated: true,
          sensitive: true,
          egress: "none",
        },
      ),
      execute("stop", "Stop voice session", "Stop capture and realtime audio transport.", {
        egress: "metadata-only",
      }),
      execute("call", "Place owned VoIP call", "Start a CommandAGI-owned VoIP call.", {
        userPresence: true,
        sensitive: true,
      }),
      execute(
        "route",
        "Select audio route",
        "Choose an available speaker, headset, hearing aid, or vehicle route.",
      ),
    ],
    events: [
      event(
        "audio-stream",
        "Realtime audio",
        "Stream microphone and synthesized speech audio.",
        true,
      ),
      event("call-state", "Call state changed", "An owned VoIP session changed state.", true),
    ],
    bindings: [
      binding({
        id: "mobile-host-audio",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "realtime-voice/mobile-host-audio",
        operationIds: ["status", "start", "stop"],
        eventIds: [],
        consent: ["system-permission", ["microphone", "audio-output"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "best-effort",
          true,
          true,
          false,
          [
            "Concrete mobile host audio provider: the owner starts microphone capture from the visible Robot mode microphone control.",
            "Microphone audio is recorded as short encoded clips (about one second by default) and published near-continuously on the existing host audio data channel, not as edge-event-v1 events.",
            "Cloud-provided clips and text-to-speech play through the embodiment speaker; microphone capture is ducked during playback, so this binding does not claim simultaneous full-duplex audio.",
            "The stop operation may disable capture remotely, but remote start cannot manufacture microphone consent or the owner's foreground action.",
            "No WebRTC session, audio-route selection, owned VoIP, cellular-call control, cellular-call audio, or call recording is implied.",
          ],
        ],
      }),
      binding({
        id: "mobile-webrtc",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "realtime-voice/mobile-webrtc",
        operationIds: ["status", "start", "stop", "call", "route"],
        eventIds: ["audio-stream", "call-state"],
        consent: ["system-permission", ["microphone", "audio-output"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "continuous",
          false,
          true,
          false,
          [
            "Declaration only: this is not implemented by the chunked mobile host audio transport.",
            "Owned VoIP does not imply cellular-call control, cellular-call audio, or call recording.",
          ],
        ],
      }),
      binding({
        id: "browser-webrtc",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "realtime-voice/browser-webrtc",
        operationIds: ["status", "start", "stop", "call", "route"],
        eventIds: ["audio-stream", "call-state"],
        consent: ["system-permission", ["microphone"], "browser-settings"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "continuous",
          true,
          false,
          false,
          [
            "Declaration only: requires a dedicated browser WebRTC provider and visible capture state.",
            "No cellular-call control, cellular-call audio, or call recording is implied.",
          ],
        ],
      }),
      binding({
        id: "desktop-webrtc",
        compileTarget: "electron",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "realtime-voice/desktop-webrtc",
        operationIds: ["status", "start", "stop", "call", "route"],
        eventIds: ["audio-stream", "call-state"],
        consent: ["system-permission", ["microphone", "audio-output"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "continuous",
          false,
          false,
          false,
          [
            "Declaration only: requires a dedicated desktop WebRTC provider and route discovery.",
            "No cellular-call control, cellular-call audio, or call recording is implied.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "contacts",
    label: "Contacts",
    category: "personal",
    blurb: "Permission-scoped local and synchronized address books.",
    icon: "contact",
    intelligence: "cloud",
    website: "https://developer.apple.com/documentation/contacts",
    setupNote:
      "The OS controls contact scope; supported systems may offer selected or write-only access.",
    operations: [
      status,
      read(
        "search",
        "Search contacts",
        "Search authorized people, organizations, groups, and fields.",
        {
          sensitive: true,
        },
      ),
      write("upsert", "Save contact", "Create or update an authorized contact.", {
        sensitive: true,
      }),
      execute("pick", "Choose contacts", "Open a system contact picker.", {
        userInitiated: true,
        userPresence: true,
        sensitive: true,
      }),
    ],
    events: [
      event("contacts-changed", "Contacts changed", "The authorized contact store changed.", true),
    ],
    bindings: [
      binding({
        id: "apple-contacts",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados"],
        shim: "contacts/apple",
        operationIds: ["status", "search", "upsert", "pick"],
        eventIds: ["contacts-changed"],
        consent: ["system-permission", ["contacts"], "os-settings"],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "android-contacts",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "contacts/android-provider",
        operationIds: ["status", "search", "upsert", "pick"],
        eventIds: ["contacts-changed"],
        consent: ["system-permission", ["contacts.read", "contacts.write"], "os-settings"],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "visionos-contacts",
        compileTarget: "swift",
        surface: "headset-app",
        platforms: ["visionos"],
        shim: "contacts/visionos",
        operationIds: ["status", "search", "upsert", "pick"],
        eventIds: ["contacts-changed"],
        consent: ["system-permission", ["contacts"], "os-settings"],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "macos-contacts",
        compileTarget: "swift",
        surface: "desktop-app",
        platforms: ["macos"],
        shim: "contacts/macos",
        operationIds: ["status", "search", "upsert", "pick"],
        eventIds: ["contacts-changed"],
        consent: ["system-permission", ["contacts"], "os-settings"],
        runtime: ["event-driven"],
      }),
    ],
  }),
  defineIntegration({
    id: "calendar-reminders",
    label: "Calendars and reminders",
    category: "personal",
    blurb: "Embodiment calendar events, reminders, recurrence, attendees, and alarms.",
    icon: "calendar",
    intelligence: "cloud",
    website: "https://developer.apple.com/documentation/eventkit",
    setupNote: "Access applies to the accounts and stores configured on the embodiment.",
    operations: [
      status,
      read(
        "query",
        "Query schedule",
        "Read authorized events, reminders, recurrence, and alarms.",
        {
          sensitive: true,
        },
      ),
      write("event", "Save event", "Create or update a calendar event.", { sensitive: true }),
      write("reminder", "Save reminder", "Create or update a reminder or task.", {
        sensitive: true,
      }),
      execute(
        "respond",
        "Respond to invitation",
        "Accept, decline, or tentatively respond where supported.",
        {
          userPresence: true,
          sensitive: true,
        },
      ),
    ],
    events: [
      event(
        "store-changed",
        "Schedule changed",
        "An authorized calendar or reminder store changed.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "apple-eventkit",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados"],
        shim: "calendar/apple-eventkit",
        operationIds: ["status", "query", "event", "reminder"],
        eventIds: ["store-changed"],
        consent: ["system-permission", ["calendar", "reminders"], "os-settings"],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "macos-eventkit",
        compileTarget: "swift",
        surface: "desktop-app",
        platforms: ["macos"],
        shim: "calendar/macos-eventkit",
        operationIds: ["status", "query", "event", "reminder"],
        eventIds: ["store-changed"],
        consent: ["system-permission", ["calendar", "reminders"], "os-settings"],
        runtime: ["event-driven"],
      }),
      binding({
        id: "android-provider",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "calendar/android-provider",
        operationIds: ["status", "query", "event"],
        eventIds: ["store-changed"],
        consent: ["system-permission", ["calendar.read", "calendar.write"], "os-settings"],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          ["Android has no universal reminders provider."],
        ],
      }),
      binding({
        id: "visionos-eventkit",
        compileTarget: "swift",
        surface: "headset-app",
        platforms: ["visionos"],
        shim: "calendar/visionos-eventkit",
        operationIds: ["status", "query", "event", "reminder"],
        eventIds: ["store-changed"],
        consent: ["system-permission", ["calendar", "reminders"], "os-settings"],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "local-client-plugin",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "calendar/local-client-plugin",
        operationIds: ["status", "query", "event", "reminder", "respond"],
        eventIds: ["store-changed"],
        consent: ["account-session", ["selected-calendar-account"], "app-settings"],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          ["Invitation response depends on the selected client/account exposing it."],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "embodiment-files",
    label: "Files and documents",
    category: "personal",
    blurb:
      "User-selected documents and capability-scoped grants without implied filesystem access.",
    icon: "folder",
    intelligence: "cloud",
    website: "https://developer.android.com/training/data-storage/shared/documents-files",
    setupNote:
      "A visible system picker grants only the selected item; persistence, directories, search, and change observation are binding-specific capabilities.",
    operations: [
      read(
        "status",
        "Check access",
        "Report picker availability and bounded opaque grant state without returning file content, names, paths, or URIs.",
        { egress: "metadata-only" },
      ),
      write(
        "propose-pick",
        "Request a file",
        "Stage a bounded request for the owner to choose one file from a visible system picker.",
        { sensitive: true, egress: "metadata-only" },
      ),
      execute(
        "pick",
        "Choose a file",
        "Open a visible system picker after a fresh owner action and retain only the capability granted by that selection.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      read("read", "Read granted file", "Read a bounded file through an opaque selected grant.", {
        sensitive: true,
        egress: "selected-data",
      }),
      write("write", "Write granted file", "Create or update a file through a writable grant.", {
        sensitive: true,
        egress: "metadata-only",
      }),
      read("search", "Search files", "Search metadata and content inside granted roots.", {
        sensitive: true,
        egress: "selected-data",
      }),
    ],
    events: [
      event(
        "file-selected",
        "File selected",
        "The owner selected one bounded file and created an opaque short-lived read grant.",
        true,
      ),
      event("file-changed", "File changed", "A granted file or watched root changed.", true),
    ],
    bindings: [
      binding({
        id: "mobile-document-picker",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "files/mobile-document-picker",
        operationIds: ["status", "propose-pick", "pick", "read"],
        eventIds: ["file-selected"],
        consent: ["per-action", ["selected-file-once"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          true,
          true,
          false,
          [
            "Concrete provider: a remote call with no arguments may stage a picker request, but only a fresh foreground owner action opens the system document picker.",
            "Exactly one regular file of at most 524,288 raw bytes may be selected; directories, multiple selection, and background picking are rejected.",
            "The selected item is represented by an opaque memory-only grant for at most five minutes; it is consumed by one successful read and is never persisted.",
            "Status exposes only bounded availability plus proposal/grant identity and timestamps; selected-file name, media type, and byte size may emit once through file-selected, but content, local paths, and provider URIs never do.",
            "Read accepts only the opaque grant id, returns bounded base64 content plus normalized name, media type, and size, then consumes the grant.",
            "This binding declares no write, search, enumeration, watch, directory, path, URI, offset, append, rename, delete, or arbitrary filesystem access.",
          ],
        ],
      }),
      binding({
        id: "apple-persistent-documents",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados"],
        shim: "files/apple-security-scoped",
        operationIds: ["status", "pick", "read", "write"],
        eventIds: [],
        consent: ["per-action", ["selected-documents"], "app-settings"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          false,
          true,
          false,
          [
            "Declaration only: a future native provider may persist security-scoped document capabilities, independently of the one-shot React Native provider.",
            "A persisted capability must remain scoped to the owner's picker selection and expose explicit in-app revocation.",
            "This declaration does not advertise directory search, watching, paths, provider URLs, or unrestricted Files access.",
          ],
        ],
      }),
      binding({
        id: "android-persistent-documents",
        compileTarget: "kotlin",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "files/android-storage-access-framework",
        operationIds: ["status", "pick", "read", "write"],
        eventIds: [],
        consent: ["per-action", ["selected-documents"], "app-settings"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          false,
          true,
          false,
          [
            "Declaration only: a future provider may persist only Storage Access Framework URI permissions returned by an owner-visible picker.",
            "Provider URIs and local paths must stay behind opaque grants with explicit in-app revocation.",
            "This declaration does not advertise broad shared-storage access, directory search, watching, MediaStore access, or app-private files.",
          ],
        ],
      }),
      binding({
        id: "electron-document-grants",
        compileTarget: "electron",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "files/electron-dialog-grants",
        operationIds: ["status", "pick", "read", "write"],
        eventIds: [],
        consent: ["per-action", ["selected-documents"], "app-settings"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          false,
          true,
          false,
          [
            "Declaration only: the cross-platform desktop app may retain opaque grants created exclusively from its visible Electron file dialog.",
            "Platform sandbox, bookmark, portal, and filesystem rules remain authoritative on each supported operating system.",
            "This common binding deliberately omits search and change events; richer native capabilities require the platform-specific bindings.",
          ],
        ],
      }),
      binding({
        id: "macos-document-grants",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["macos"],
        shim: "files/macos-security-scoped",
        operationIds: ["status", "pick", "read", "write", "search"],
        eventIds: ["file-changed"],
        consent: ["per-action", ["selected-files", "selected-directories"], "app-settings"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only: security-scoped bookmarks may persist access only to owner-selected files or directories.",
            "Search and change events are bounded to active grants and do not imply Full Disk Access, Spotlight history, or unrelated mounted volumes.",
          ],
        ],
      }),
      binding({
        id: "windows-document-grants",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["windows"],
        shim: "files/windows-future-access",
        operationIds: ["status", "pick", "read", "write", "search"],
        eventIds: ["file-changed"],
        consent: ["per-action", ["selected-files", "selected-folders"], "app-settings"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only: a future provider may retain only owner-selected StorageFile or StorageFolder capabilities in a bounded future-access list.",
            "Search and change events remain inside retained grants and do not imply broad filesystem, indexed-search, removable-drive, or known-folder access.",
          ],
        ],
      }),
      binding({
        id: "linux-document-portal",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["linux"],
        shim: "files/linux-document-portal",
        operationIds: ["status", "pick", "read", "write"],
        eventIds: [],
        consent: ["per-action", ["selected-documents"], "app-settings"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          false,
          true,
          false,
          [
            "Declaration only: a future sandboxed provider may use the desktop file chooser and document portals for owner-selected documents.",
            "This binding does not advertise directory search, file watching, host paths, arbitrary mounts, or portal capabilities absent at runtime.",
          ],
        ],
      }),
      binding({
        id: "browser-file-system-access",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "files/browser-file-system-access",
        operationIds: ["status", "pick", "read", "write"],
        eventIds: [],
        consent: ["per-action", ["selected-files"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          true,
          false,
          false,
          [
            "Declaration only: capability detection is authoritative because the File System Access API is not uniformly available.",
            "Picker handles are scoped to explicit owner selections; permission may need to be re-requested and revocation remains browser-controlled.",
            "This declaration does not advertise directory search, background watching, native paths, or access outside retained handles.",
          ],
        ],
      }),
      binding({
        id: "browser-file-input",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "files/browser-file-input",
        operationIds: ["status", "pick", "read"],
        eventIds: [],
        consent: ["per-action", ["selected-file-snapshots"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          true,
          false,
          false,
          [
            "Declaration only: the portable input element yields owner-selected file snapshots, not persistent writable handles.",
            "This fallback deliberately omits write, search, change events, directories, native paths, and background access.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "clipboard-share",
    label: "Clipboard and share",
    category: "system",
    blurb:
      "User-owned share sheets, bounded clipboard transfer, share targets, and visible drag-and-drop.",
    icon: "share",
    intelligence: "cloud",
    website: "https://developer.mozilla.org/docs/Web/API/Web_Share_API",
    setupNote:
      "Outbound sharing never chooses or confirms a destination; clipboard reads and inbound items require an explicit visible user action.",
    operations: [
      read(
        "status",
        "Check access",
        "Report available share and clipboard capabilities without returning private content.",
        { egress: "metadata-only" },
      ),
      write(
        "propose-share",
        "Propose share",
        "Stage bounded text and an optional URL for the owner to review locally.",
        {
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      execute(
        "share",
        "Open share sheet",
        "After a fresh owner action, open the visible system share sheet without choosing a destination.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      execute(
        "select-clipboard",
        "Select clipboard text",
        "From a visible local action, snapshot bounded plain text and mint a one-shot opaque grant.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      read(
        "read-selection",
        "Read selected clipboard text",
        "Consume one current opaque clipboard-selection grant and return its bounded plain text.",
        {
          sensitive: true,
          egress: "selected-data",
        },
      ),
      write(
        "write-clipboard",
        "Write clipboard",
        "Replace the plain-text clipboard with bounded NFC-normalized text.",
        {
          sensitive: true,
          egress: "metadata-only",
        },
      ),
    ],
    events: [
      event(
        "shared-item-received",
        "Shared item received",
        "The owner delivered bounded text or one HTTP(S) URL through an OS share target or visible drag-and-drop.",
        true,
      ),
      event(
        "clipboard-selection-ready",
        "Clipboard selection ready",
        "A fresh local clipboard action minted a one-shot grant; the event contains metadata only.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "mobile-share-sheet",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "clipboard-share/mobile-share-sheet",
        operationIds: ["status", "propose-share", "share"],
        eventIds: [],
        consent: ["per-action", ["share.text", "share.url"], "per-action"],
        execution: ["coordinated", "metadata-only", true],
        runtime: [
          "none",
          true,
          true,
          true,
          [
            "Concrete provider: one proposal expires after five minutes and contains required NFC-normalized text plus at most one optional HTTP(S) URL and short title.",
            "Text is limited to 4,000 Unicode code points and 12,000 UTF-8 bytes; the optional URL is limited to 2,048 code units and cannot contain credentials or a fragment; the optional title is limited to 80 code points and 320 UTF-8 bytes.",
            "Files, attachments, media, recipient or destination hints, activity types, and multiple URLs are rejected.",
            "Remote proposal and status results contain only proposal identity and timestamps; the text, URL, and title remain local.",
            "Only a fresh foreground owner tap opens the visible OS share sheet. The owner chooses the destination, may edit or cancel, and the provider reports no destination, send, completion, or delivery result.",
          ],
        ],
      }),
      binding({
        id: "apple-share-in",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados"],
        shim: "clipboard-share/apple-share-extension",
        operationIds: ["status"],
        eventIds: ["shared-item-received"],
        consent: ["per-action", ["share-in.text", "share-in.url"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          true,
          true,
          true,
          [
            "Declaration only: requires an Apple Share extension with an explicit confirmation UI.",
            "Only bounded plain text and one HTTP(S) URL are declared; files and media are not.",
          ],
        ],
      }),
      binding({
        id: "android-share-in",
        compileTarget: "kotlin",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "clipboard-share/android-share-target",
        operationIds: ["status"],
        eventIds: ["shared-item-received"],
        consent: ["per-action", ["share-in.text", "share-in.url"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          true,
          true,
          true,
          [
            "Declaration only: requires an Android ACTION_SEND share target with visible review.",
            "Only bounded text/plain and one HTTP(S) URL are declared; ACTION_SEND_MULTIPLE, files, and media are not.",
          ],
        ],
      }),
      binding({
        id: "browser-web-share",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "clipboard-share/browser-web-share",
        operationIds: ["status", "propose-share", "share"],
        eventIds: [],
        consent: ["per-action", ["share.text", "share.url"], "per-action"],
        execution: ["coordinated", "metadata-only", true],
        runtime: [
          "none",
          true,
          true,
          true,
          [
            "Declaration only: Web Share requires a secure context, runtime capability probing, and transient user activation.",
            "Only bounded text and one HTTP(S) URL are declared; file sharing is not.",
            "The browser and owner choose a target; no destination, send, completion, or delivery result is claimed.",
          ],
        ],
      }),
      binding({
        id: "browser-clipboard",
        compileTarget: "extension",
        surface: "browser-extension",
        platforms: [],
        shim: "clipboard-share/browser-clipboard",
        operationIds: ["status", "select-clipboard", "read-selection", "write-clipboard"],
        eventIds: ["clipboard-selection-ready"],
        consent: [
          "browser-host-permission",
          ["clipboardRead", "clipboardWrite"],
          "browser-settings",
        ],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          false,
          false,
          false,
          [
            "Concrete Chromium extension provider over the isolated extension clipboard document; browser packaging and real-browser permission verification remain.",
            "The clipboardRead and clipboardWrite optional extension permissions are independently runtime-authoritative and revocable in browser extension settings.",
            "A fresh visible extension-popup action may use clipboardRead to snapshot only NFC-normalized plain text capped at 4,000 Unicode code points and 12 KiB of UTF-8.",
            "select-clipboard is local-only, user-initiated, and user-present; it mints a cryptographically random 128-bit opaque memory-only grant after the bounded clipboard snapshot succeeds.",
            "Only one grant may be pending: a new local selection replaces the prior grant. The grant expires after five minutes, is single-use, and is invalidated by extension service-worker loss or restart.",
            "Status and clipboard-selection-ready expose grant identity, timestamps, permission/capability state, and bounded counts only; they never expose clipboard content.",
            "read-selection is remotely callable only with the exact current grantId and atomically consumes the selected text; arbitrary clipboard reads and calls without a current grant are rejected.",
            "HTML, images, files, rich formats, clipboard history, polling, background monitoring, origin data, and persistence are excluded.",
            "write-clipboard is remotely callable: the bounded text request crosses to the edge, while its metadata-only result contains counts and status only and never echoes clipboard content.",
          ],
        ],
      }),
      binding({
        id: "desktop-clipboard",
        compileTarget: "electron",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "clipboard-share/desktop-clipboard",
        operationIds: ["status", "select-clipboard", "read-selection", "write-clipboard"],
        eventIds: ["clipboard-selection-ready"],
        consent: [
          "app-settings",
          ["clipboard.select-text-once", "clipboard.write-text"],
          "app-settings",
        ],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "best-effort",
          false,
          true,
          false,
          [
            "Concrete Electron main-process provider for the installed macOS, Windows, and Linux desktop app; the bare Node host does not claim a graphical clipboard.",
            "Read selection and write access have independent, persisted owner toggles in the native tray and both default off; no environment variable can enable them.",
            "Only a visible local tray action may snapshot the ordinary clipboard and mint a cryptographically random 128-bit opaque memory-only grant; remote calls cannot initiate reads.",
            "One pending grant replaces the prior grant, expires after five minutes, is single-use, and is cleared on consumption, read disable, sign-out, lock, suspend, direct-session stop, or app quit.",
            "Status and clipboard-selection-ready contain only grant identity, timestamps, enablement/capability flags, and bounded counts; they never contain clipboard text.",
            "read-selection requires the exact fresh grantId and atomically consumes NFC-normalized nonempty plain text capped at 4,000 Unicode code points and 12 KiB UTF-8.",
            "write-clipboard requires its independent toggle, accepts the same bounded plain-text shape, and returns counts only without echoing content or claiming a downstream paste.",
            "HTML, images, files, rich formats, source application, clipboard history, polling, change events, persistence, and locked-screen operation are excluded.",
            "Linux primary selection is separate and unsupported; this binding accesses only the ordinary clipboard.",
          ],
        ],
      }),
      binding({
        id: "desktop-share-handoff",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "clipboard-share/desktop-system-share",
        operationIds: ["status", "propose-share", "share"],
        eventIds: [],
        consent: ["per-action", ["share.text", "share.url"], "per-action"],
        execution: ["coordinated", "metadata-only", true],
        runtime: [
          "none",
          true,
          true,
          true,
          [
            "Declaration only: a native sharing service or desktop portal must pass runtime availability probing.",
            "Only bounded text and one HTTP(S) URL are declared; the owner chooses the destination and no send or delivery result is claimed.",
          ],
        ],
      }),
      binding({
        id: "desktop-drag-drop",
        compileTarget: "electron",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "clipboard-share/desktop-drag-drop",
        operationIds: ["status"],
        eventIds: ["shared-item-received"],
        consent: ["per-action", ["drop.text", "drop.url"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          true,
          true,
          true,
          [
            "Declaration only: the item must be dropped into a visible CommandAGI-owned surface.",
            "Only bounded plain text and one HTTP(S) URL are declared; dropped files, directories, HTML, images, and media are not.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "camera-photo-library",
    label: "Camera and photo library",
    category: "perception",
    blurb:
      "Visible camera stills and streams plus one-shot or persistently authorized photos and videos.",
    icon: "camera",
    intelligence: "cloud",
    website: "https://developer.apple.com/documentation/photokit",
    setupNote:
      "Visible camera capture, one-shot photo selection, and persistent library access are separate grants and bindings.",
    operations: [
      read(
        "status",
        "Check access",
        "Report bounded camera, picker, library, and active-session state without returning media.",
        { egress: "metadata-only" },
      ),
      write(
        "propose-capture",
        "Propose capture",
        "Stage a bounded still-camera request for later local review.",
        {
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      execute(
        "capture",
        "Capture photo",
        "Capture one still image from a visible camera after a fresh local action.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      read(
        "read-capture",
        "Read captured photo",
        "Consume one locally approved, bounded, short-lived capture grant.",
        {
          sensitive: true,
          egress: "selected-data",
        },
      ),
      write(
        "propose-pick",
        "Propose photo selection",
        "Stage a request to open a one-shot system photo picker after local review.",
        {
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      execute(
        "pick",
        "Choose photo",
        "Open a foreground system picker for one owner-selected photo.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      read(
        "read-selection",
        "Read selected photo",
        "Consume one bounded, short-lived grant created by the system photo picker.",
        {
          sensitive: true,
          egress: "selected-data",
        },
      ),
      execute(
        "authorize-library",
        "Choose library access",
        "Open the platform permission surface for limited or full persistent photo-library access.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      disconnect,
      read(
        "library",
        "Read authorized library",
        "Read bounded photos, videos, albums, and metadata within the persistent library grant.",
        {
          sensitive: true,
          egress: "selected-data",
        },
      ),
      write("save", "Save media", "Save generated media to the embodiment library.", {
        sensitive: true,
        egress: "metadata-only",
      }),
      execute(
        "stream",
        "Start camera stream",
        "Start a conspicuous foreground camera session for cloud perception.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "stream",
        },
      ),
    ],
    events: [
      event(
        "photo-captured",
        "Photo captured",
        "A local capture created a short-lived grant; the event contains metadata only.",
        true,
      ),
      event(
        "photo-selected",
        "Photo selected",
        "A system picker created a short-lived grant; the event contains metadata only.",
        true,
      ),
      event(
        "library-changed",
        "Photo library changed",
        "The persistently authorized library changed.",
        true,
      ),
      event("camera-stream", "Camera frames", "Stream frames from an active camera session.", true),
    ],
    bindings: [
      binding({
        id: "mobile-visible-camera",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "camera/mobile-visible-camera",
        operationIds: ["status", "propose-capture", "capture", "read-capture"],
        eventIds: ["photo-captured"],
        consent: ["system-permission", ["camera.visible-still"], "os-settings"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          true,
          true,
          true,
          [
            "Concrete provider: a proposal expires after five minutes and only a fresh owner tap on the visible Robot camera opens capture.",
            "Exactly one JPEG still image of at most 512 KiB is retained in process memory behind a five-minute, single-use opaque grant.",
            "Status exposes bounded provider, capability, proposal, and grant metadata; proposal results expose identity and timestamps; photo-captured events expose grant identity, timestamps, dimensions, byte size, and media type.",
            "Status, proposal results, and events contain no image bytes, path, URI, EXIF, location, or embodiment identifier.",
            "Only read-capture returns the granted JPEG bytes, and consuming or expiring the grant clears it.",
            "Video, photo-library access, saving, remote shutter activation, hidden capture, background capture, and ambient monitoring are excluded.",
            "The existing cam-head worker stream is a separately visible host sensor channel; this provider does not advertise or control it.",
          ],
        ],
      }),
      binding({
        id: "mobile-photo-picker",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "camera/mobile-photo-picker",
        operationIds: ["status", "propose-pick", "pick", "read-selection"],
        eventIds: ["photo-selected"],
        consent: ["per-action", ["photo.select-one"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          true,
          true,
          true,
          [
            "Concrete provider: a remote call with no arguments may stage a picker request for five minutes, but only a fresh foreground owner action opens the native system photo picker.",
            "Exactly one owner-selected still image is decoded and normalized to image/jpeg with bounded width and height, then compressed to at most 512 KiB before it enters provider memory.",
            "The selected JPEG is retained only in process memory behind a five-minute, single-use opaque grant; a new selection replaces it and expiry, consumption, or provider disposal clears it.",
            "Status and proposal results expose only bounded provider, capability, proposal, and grant metadata; photo-selected events expose grant identity, timestamps, dimensions, byte size, and media type.",
            "Status, proposal results, and events contain no image bytes, original filename, path, URI, provider identity, EXIF, location, album, or library contents.",
            "Only read-selection returns the granted JPEG bytes and its bounded grant metadata, and one successful read atomically consumes the grant.",
            "Cancellation creates no grant or event. Persistent photo-library authorization, album browsing, library observation, multiple selection, video, saving, editing, hidden picking, background picking, and remote picker activation are excluded.",
          ],
        ],
      }),
      binding({
        id: "apple-photo-library",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados"],
        shim: "camera/apple-photo-library",
        operationIds: ["status", "authorize-library", "disconnect", "library", "save"],
        eventIds: ["library-changed"],
        consent: [
          "system-permission",
          ["photo-library.read-limited-or-full", "photo-library.write"],
          "os-settings",
        ],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only: Photos limited-library selection, full read access, and add-only/write access remain distinguishable at runtime.",
            "Library results must be bounded; location, faces, hidden items, shared items, and destructive edits require narrower future operations.",
          ],
        ],
      }),
      binding({
        id: "android-photo-library",
        compileTarget: "kotlin",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "camera/android-media-store",
        operationIds: ["status", "authorize-library", "disconnect", "library", "save"],
        eventIds: ["library-changed"],
        consent: [
          "system-permission",
          ["media.visual.read-selected-or-granted", "media.visual.write"],
          "os-settings",
        ],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only: selected-photos access, broader MediaStore reads, and writes are separate runtime capabilities whose availability depends on Android version.",
            "Library results must be bounded and must not expose filesystem paths or unrelated shared storage.",
          ],
        ],
      }),
      binding({
        id: "browser-visible-camera",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "camera/browser-media",
        operationIds: ["status", "propose-capture", "capture", "read-capture", "stream"],
        eventIds: ["photo-captured", "camera-stream"],
        consent: ["system-permission", ["camera"], "browser-settings"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "continuous",
          true,
          true,
          true,
          [
            "Declaration only: getUserMedia requires a secure context, browser permission, a live page, and visible capture indication.",
            "No background camera, cross-origin frame access, or durable camera permission is implied.",
          ],
        ],
      }),
      binding({
        id: "browser-photo-picker",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "camera/browser-photo-picker",
        operationIds: ["status", "propose-pick", "pick", "read-selection"],
        eventIds: ["photo-selected"],
        consent: ["per-action", ["photo.select-one"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          true,
          true,
          true,
          [
            "Concrete provider: a remote propose-pick call accepts exactly no arguments and stages one opaque proposal for five minutes, but only a fresh owner action in a visible foreground top-level CommandAGI page opens the one-image system file chooser.",
            "Exactly one owner-selected still image is decoded to pixels, resized so width and height are each at most 2,048 pixels, and rerasterized as image/jpeg at no more than 512 KiB before it enters provider memory.",
            "The normalized JPEG is retained only in process memory behind a five-minute, single-use opaque grant; a new proposal replaces the prior proposal, a new selection replaces the prior grant, and expiry, successful consumption, or provider disposal clears the corresponding state and bytes.",
            "Status and proposal results expose only bounded provider, foreground, capability, proposal, and grant metadata; photo-selected events expose only grant identity, timestamps, dimensions, byte size, and image/jpeg media type.",
            "Status, proposal results, and events contain no image bytes, base64, original filename, path, URI, provider identity, EXIF, location, album, chooser details, or library contents.",
            "read-selection accepts only the exact live grant id, returns the normalized JPEG bytes with bounded grant metadata once, and atomically consumes the grant so concurrent or repeated reads cannot reuse it.",
            "Chooser cancellation creates no grant or event. Replacement, expiry, page unmount, host stop, sign-out, and provider disposal invalidate stale asynchronous chooser/decode completions and remove provider-owned listeners without affecting foreign page inputs.",
            "Persistent file or photo-library permission, File System Access handles, directory access, library enumeration or observation, multiple selection, video, original-byte transfer, saving, editing, hidden or background picking, remote picker activation, and ambient filesystem access are excluded.",
          ],
        ],
      }),
      binding({
        id: "desktop-visible-camera",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "camera/desktop",
        operationIds: ["status", "propose-capture", "capture", "read-capture", "stream"],
        eventIds: ["photo-captured", "camera-stream"],
        consent: ["system-permission", ["camera"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "continuous",
          true,
          true,
          true,
          [
            "Declaration only: capture must remain visibly active in a foreground CommandAGI-owned window.",
            "Camera-embodiment enumeration, background capture, and external capture hardware are not implied.",
          ],
        ],
      }),
      binding({
        id: "desktop-photo-picker",
        compileTarget: "electron",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "camera/desktop-photo-picker",
        operationIds: ["status", "propose-pick", "pick", "read-selection"],
        eventIds: ["photo-selected"],
        consent: ["per-action", ["photo.select-one"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "none",
          true,
          true,
          true,
          [
            "Concrete provider: a remote propose-pick call accepts exactly no arguments and stages one opaque proposal for five minutes, but only a fresh owner action in a visible foreground CommandAGI-owned native tray or menu opens the native system chooser restricted to one image.",
            "Exactly one owner-selected still image is decoded to pixels, resized so width and height are each at most 2,048 pixels, and rerasterized as image/jpeg at no more than 512 KiB before it enters provider memory.",
            "The normalized JPEG is retained only in Electron main-process memory behind a five-minute, single-use opaque grant; a new proposal replaces the prior proposal, a new selection replaces the prior grant, and expiry, successful consumption, or provider disposal clears the corresponding state and bytes.",
            "Status and proposal results expose only bounded provider, foreground, capability, proposal, and grant metadata; photo-selected events expose only grant identity, timestamps, dimensions, byte size, and image/jpeg media type.",
            "Status, proposal results, and events contain no image bytes, base64, original filename, path, URI, provider identity, EXIF, location, album, dialog details, or library contents.",
            "read-selection accepts only the exact live grant id, returns the normalized JPEG bytes with bounded grant metadata once, and atomically consumes the grant so concurrent or repeated reads cannot reuse it.",
            "Chooser cancellation creates no grant or event. Replacement, expiry, host stop, sign-out, app quit, and provider disposal invalidate stale asynchronous chooser/decode completions and remove provider-owned listeners.",
            "Persistent bookmarks or filesystem grants, directory access, watchers, library enumeration or observation, multiple selection, video, original-byte transfer, saving, editing, hidden or background picking, remote picker activation, path egress, and ambient filesystem access are excluded.",
          ],
        ],
      }),
      binding({
        id: "macos-photo-library",
        compileTarget: "swift",
        surface: "desktop-app",
        platforms: ["macos"],
        shim: "camera/macos-photo-library",
        operationIds: ["status", "authorize-library", "disconnect", "library", "save"],
        eventIds: ["library-changed"],
        consent: [
          "system-permission",
          ["photo-library.read-limited-or-full", "photo-library.write"],
          "os-settings",
        ],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only: macOS Photos access is distinct from a file picker and ordinary Pictures-folder access.",
            "Limited/full/read/write capability and bounded result support must be reported at runtime.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "screen-context",
    label: "Screen context",
    category: "perception",
    blurb: "User-selected screen, window, or browser-tab capture for cloud perception.",
    icon: "screen",
    intelligence: "cloud",
    website: "https://developer.mozilla.org/docs/Web/API/Screen_Capture_API",
    setupNote:
      "Owner-started mobile host sharing, platform source choosers, and dedicated capture adapters are unequal bindings.",
    operations: [
      read(
        "status",
        "Check access",
        "Report bounded support, active-sharing, and latest-frame state without returning pixels.",
        { egress: "metadata-only" },
      ),
      execute("choose", "Choose screen source", "Open the system screen, window, or tab chooser.", {
        userInitiated: true,
        userPresence: true,
        sensitive: true,
        egress: "none",
      }),
      execute(
        "start",
        "Start screen sharing",
        "Start publishing an owner-approved source after a fresh local action.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      execute(
        "stop",
        "Stop screen sharing",
        "Stop publishing immediately and release capture where the platform permits.",
        { sensitive: true, egress: "metadata-only" },
      ),
      read(
        "snapshot",
        "Capture snapshot",
        "Read one bounded frame only from an already active, owner-approved source.",
        {
          sensitive: true,
          egress: "selected-data",
        },
      ),
    ],
    events: [
      event(
        "screen-stream",
        "Screen frames",
        "Stream frames from an approved screen source.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "mobile-host-screen",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "screen/mobile-host-screen",
        operationIds: ["status", "start", "stop", "snapshot"],
        eventIds: [],
        consent: ["system-permission", ["screen.host-channel"], "per-action"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "continuous",
          true,
          true,
          true,
          [
            "Concrete coordination provider over the existing visible mobile Host screen source: iOS/iPadOS use ReplayKit and Android uses MediaProjection.",
            "Only the local Robot Screen toggle may construct and start this source; start is owner/UI-only and remote provider dispatch cannot choose, start, or restart capture.",
            "The operating-system broadcast or projection consent surface remains authoritative for every new capture session.",
            "Remote stop is allowed and stops cloud publication immediately; on iOS the owner may still need to end the ReplayKit system broadcast from the system UI.",
            "Snapshot reads only the latest JPEG from an already active approved source and must fit the host's 1 MiB serialized edge-result envelope.",
            "The continuous pixels remain the existing Host screen channel, not a duplicate screen-stream event on the edge-integration bus.",
            "No system audio, input control, accessibility tree, hidden start, background start, lock-screen capture, capture history, OCR, or secure-surface bypass is claimed.",
            "Native screen-capture packaging and physical-embodiment behavior remain release-verification requirements.",
          ],
        ],
      }),
      binding({
        id: "apple-replaykit",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "visionos"],
        shim: "screen/apple-replaykit",
        operationIds: ["status", "choose", "start", "stop", "snapshot"],
        eventIds: ["screen-stream"],
        consent: ["system-permission", ["screen-recording"], "per-action"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "continuous",
          true,
          true,
          true,
          [
            "Declaration only: this is a dedicated native ReplayKit binding, separate from the concrete React Native Host screen coordination provider.",
            "The owner chooses and starts broadcast through system UI; CommandAGI cannot silently start it, include system audio, or stop the system broadcast without platform support.",
          ],
        ],
      }),
      binding({
        id: "desktop-capture",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "screen/desktop-capture",
        operationIds: ["status", "choose", "start", "stop", "snapshot"],
        eventIds: ["screen-stream"],
        consent: ["system-permission", ["screen-recording"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "continuous",
          true,
          true,
          true,
          [
            "Declaration only: the owner must choose a display or window through the platform capture surface and see an active indicator.",
            "Global background recording, protected content, system-audio capture, input control, and permission persistence are not implied.",
          ],
        ],
      }),
      binding({
        id: "browser-display-media",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "screen/browser-display-media",
        operationIds: ["status", "choose", "start", "stop", "snapshot"],
        eventIds: ["screen-stream"],
        consent: ["per-action", ["chosen-display-source"], "per-action"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "continuous",
          true,
          false,
          true,
          [
            "Declaration only: getDisplayMedia requires a fresh browser user gesture and source chooser; permission cannot be silently persisted for later capture.",
            "The chosen tab, window, or screen and available audio tracks are runtime results, not assumed capabilities.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "location-motion",
    label: "Location and motion",
    category: "mobility",
    blurb: "Position, heading, visits, geofences, activity, steps, and routes.",
    icon: "location",
    intelligence: "cloud",
    website: "https://developer.apple.com/documentation/corelocation",
    setupNote: "Approximate, precise, foreground, and background access are separate user choices.",
    operations: [
      status,
      read(
        "current",
        "Read current position",
        "Read the granted position, altitude, heading, and speed.",
        {
          sensitive: true,
        },
      ),
      read("activity", "Read motion", "Read activity classification, steps, and distance.", {
        sensitive: true,
      }),
      write("geofence", "Set geofence", "Register a bounded arrival or departure region.", {
        sensitive: true,
      }),
      execute("stream", "Stream route", "Stream location during an active user-visible session.", {
        userInitiated: true,
        sensitive: true,
      }),
    ],
    events: [
      event("location-changed", "Location changed", "A granted location update arrived.", true),
      event("region-crossed", "Region crossed", "A registered region was entered or exited.", true),
      event("motion-changed", "Motion changed", "Activity classification changed.", true),
    ],
    bindings: [
      binding({
        id: "apple-core-location",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "visionos"],
        shim: "location/apple-core-location",
        operationIds: ["status", "current", "activity", "geofence", "stream"],
        eventIds: ["location-changed", "region-crossed", "motion-changed"],
        consent: ["system-permission", ["location", "motion"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "android-location",
        compileTarget: "kotlin",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "location/android",
        operationIds: ["status", "current", "activity", "geofence", "stream"],
        eventIds: ["location-changed", "region-crossed", "motion-changed"],
        consent: ["system-permission", ["location", "activity-recognition"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "browser-geolocation",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "location/browser-geolocation",
        operationIds: ["status", "current", "stream"],
        eventIds: ["location-changed"],
        consent: ["system-permission", ["location"], "browser-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["continuous", true],
      }),
    ],
  }),
  defineIntegration({
    id: "embodiment-context",
    label: "Embodiment context",
    category: "system",
    blurb: "A bounded snapshot of the connected embodiment's system and runtime context.",
    icon: "embodiment",
    intelligence: "cloud",
    website: "https://nodejs.org/api/os.html",
    setupNote:
      "Installing and connecting the host grants system-read context; disconnecting revokes it.",
    operations: [
      status,
      read(
        "snapshot",
        "Read embodiment snapshot",
        "Read bounded OS, power, network, display, and runtime metadata.",
        {
          sensitive: true,
        },
      ),
    ],
    events: [],
    bindings: [
      binding({
        id: "desktop-node",
        compileTarget: "node",
        surface: "host-daemon",
        platforms: ["macos", "windows", "linux"],
        shim: "embodiment-context/node",
        operationIds: ["status", "snapshot"],
        eventIds: [],
        consent: ["app-install", ["embodiment.system-read"], "disconnect-embodiment"],
        execution: ["edge", "allowed"],
        runtime: ["best-effort"],
      }),
      binding({
        id: "mobile-react-native",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "android"],
        shim: "embodiment-context/react-native",
        operationIds: ["status", "snapshot"],
        eventIds: [],
        consent: ["app-install", ["embodiment.system-read"], "disconnect-embodiment"],
        execution: ["edge", "allowed"],
        runtime: ["best-effort"],
      }),
    ],
  }),
  defineIntegration({
    id: "embodiment-location",
    label: "Embodiment location",
    category: "mobility",
    blurb: "Current mobile-embodiment location through an explicit Expo system-permission bridge.",
    icon: "location",
    intelligence: "cloud",
    website: "https://docs.expo.dev/versions/latest/sdk/location/",
    setupNote: "The system permission sheet grants location; app or OS settings revoke the bridge.",
    operations: [
      status,
      execute("authorize", "Choose location access", "Open the system location permission flow.", {
        userInitiated: true,
        userPresence: true,
        sensitive: true,
      }),
      disconnect,
      read("current", "Read current location", "Read one current authorized position fix.", {
        sensitive: true,
      }),
    ],
    events: [],
    bindings: [
      binding({
        id: "expo",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "android"],
        shim: "embodiment-location/expo",
        operationIds: ["status", "authorize", "disconnect", "current"],
        eventIds: [],
        consent: ["system-permission", ["location.when-in-use"], "os-settings"],
        execution: ["edge", "allowed"],
        runtime: ["best-effort", false, true],
      }),
    ],
  }),
  defineIntegration({
    id: "embodiment-sensors-state",
    label: "Embodiment sensors and state",
    category: "system",
    blurb:
      "Motion sensors, orientation, battery, thermal, network, display, and audio-route state.",
    icon: "embodiment",
    intelligence: "cloud",
    website: "https://developer.android.com/develop/sensors-and-location/sensors/sensors_overview",
    setupNote: "Each OS redacts sensitive identifiers and limits background sampling.",
    operations: [
      status,
      read(
        "state",
        "Read embodiment state",
        "Read battery, charging, thermal, network, display, and audio routes.",
      ),
      read(
        "sensors",
        "Read sensors",
        "Read available accelerometer, gyroscope, compass, light, and pressure samples.",
        {
          sensitive: true,
        },
      ),
      execute("stream", "Stream sensors", "Stream selected sensors during an active session.", {
        userInitiated: true,
        sensitive: true,
      }),
    ],
    events: [
      event(
        "state-changed",
        "Embodiment state changed",
        "A selected embodiment-state signal changed.",
      ),
      event("sensor-stream", "Sensor samples", "Stream selected physical sensor samples.", true),
    ],
    bindings: [
      binding({
        id: "mobile-sensors",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "embodiment/mobile-sensors",
        operationIds: ["status", "state", "sensors", "stream"],
        eventIds: ["state-changed", "sensor-stream"],
        consent: ["system-permission", ["motion", "embodiment-state"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["continuous", false, true],
      }),
      binding({
        id: "desktop-state",
        compileTarget: "node",
        surface: "host-daemon",
        platforms: ["macos", "windows", "linux", "chromeos"],
        shim: "embodiment/desktop-state",
        operationIds: ["status", "state"],
        eventIds: ["state-changed"],
        consent: ["app-install", ["embodiment-state"], "app-settings"],
        runtime: ["event-driven"],
      }),
    ],
  }),
  defineIntegration({
    id: "browser-context",
    label: "Browser context",
    category: "browser",
    blurb: "Tabs, page content, bookmarks, history, downloads, and authenticated web sessions.",
    icon: "browser",
    intelligence: "cloud",
    website: "https://developer.chrome.com/docs/extensions/reference/api",
    setupNote:
      "Host and optional permissions are granted and revoked in browser extension settings.",
    operations: [
      status,
      read("tabs", "Read tabs", "Read authorized tabs, windows, groups, and page metadata.", {
        sensitive: true,
      }),
      read("page", "Read page", "Read the active authorized page's accessible content.", {
        sensitive: true,
      }),
      execute(
        "interact",
        "Interact with page",
        "Navigate, click, type, select, or submit in an authorized page.",
        {
          sensitive: true,
        },
      ),
      read(
        "library",
        "Read browser library",
        "Read granted bookmarks, history, sessions, and downloads.",
        {
          sensitive: true,
        },
      ),
      write(
        "library-write",
        "Update browser library",
        "Create bookmarks or manage downloads where granted.",
        {
          sensitive: true,
        },
      ),
    ],
    events: [
      event("tab-changed", "Tab changed", "An authorized tab navigated or changed state.", true),
      event("download-changed", "Download changed", "A browser download changed state.", true),
    ],
    bindings: [
      binding({
        id: "browser-extension",
        compileTarget: "extension",
        surface: "browser-extension",
        platforms: [],
        shim: "browser/context-extension",
        operationIds: ["status", "tabs", "page", "interact", "library", "library-write"],
        eventIds: ["tab-changed", "download-changed"],
        consent: [
          "browser-host-permission",
          ["chosen-hosts", "optional-browser-apis"],
          "browser-settings",
        ],
        execution: ["coordinated", "allowed", true],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          ["Private windows and restricted pages remain unavailable."],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "media-session",
    label: "Media sessions",
    category: "media",
    blurb:
      "Now Playing state, transport controls, local libraries, playlists, speakers, and casts.",
    icon: "play",
    intelligence: "cloud",
    website: "https://developer.android.com/media/media3/session",
    setupNote:
      "Android media sharing uses a separate app toggle plus the owner-granted notification-listener role; Apple and desktop bindings have narrower, declaration-only reach.",
    operations: [
      read(
        "status",
        "Check access",
        "Report bounded media-session permission, connection, sharing, and active-session state without returning media metadata.",
        { sensitive: true, egress: "metadata-only" },
      ),
      execute(
        "authorize",
        "Choose media access",
        "From a local owner action, enable the app-local media bridge and open Android notification-access settings when required.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      execute(
        "stop-sharing",
        "Stop media sharing",
        "Immediately stop CommandAGI media observation and transport routing without changing notification-content sharing or claiming OS permission revocation.",
        { sensitive: true, egress: "metadata-only" },
      ),
      read(
        "now-playing",
        "Read now playing",
        "Read bounded metadata and playback state for active media sessions exposed by the platform.",
        { sensitive: true, egress: "selected-data" },
      ),
      execute(
        "transport",
        "Control playback",
        "Request a supported transport action on a current active media session.",
        { sensitive: true, egress: "metadata-only" },
      ),
      read(
        "library",
        "Read media library",
        "Search the authorized local music, podcast, audiobook, and video library.",
        {
          sensitive: true,
        },
      ),
      write("playlist", "Update playlist", "Create or update an authorized playlist.", {
        sensitive: true,
      }),
    ],
    events: [
      event(
        "playback-changed",
        "Playback changed",
        "An exposed active media session or its bounded playback metadata changed.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "android-media-session",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["android"],
        minimumVersion: { android: "7.0 (API 24)" },
        shim: "media/android-session",
        operationIds: ["status", "authorize", "stop-sharing", "now-playing", "transport"],
        eventIds: ["playback-changed"],
        consent: [
          "notification-access",
          ["media.active-sessions.read", "media.transport"],
          "os-settings",
        ],
        execution: ["edge", "selected-data", true],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          [
            "Concrete provider contract for Android's active MediaSessionManager surface through the existing owner-granted NotificationListenerService role; no installed-application inventory is exposed.",
            "The app-local media-session.enabled toggle is separate from notification-center.enabled; enabling either bridge never enables the other, and stopping media sharing must not change notification-content sharing.",
            "Only a foreground owner action may enable the local media bridge or open Android notification-access settings; remote authorize is rejected.",
            "Remote stop-sharing is safe and immediately blocks media reads, transport calls, and playback-changed publication without claiming to revoke the OS notification-listener grant.",
            "Status returns permission, service, local-sharing, and bounded active-session-count metadata only; it never returns package, application, title, artist, album, session id, or playback content.",
            "now-playing returns at most 8 currently active sessions with an opaque process-local sessionId and revision plus bounded package name, application label, title, artist, album, playback state, position, duration, speed, and supported-action names.",
            "Artwork, media URIs, raw metadata extras, queues, routes, volume, notification content, and installed-application inventory are excluded.",
            "transport requires the current opaque sessionId and revision and accepts only play, pause, stop, seek, next, or previous; stale sessions, stale revisions, malformed bounds, and actions absent from the session's advertised capabilities are rejected.",
            "A successful platform transport call means only that the request was submitted; it never proves an audible or visible playback result.",
            "playback-changed is sensitive, bounded to the same 8-session schema, coalesced, and deduplicated by the provider; disconnect, service loss, OS revocation, and session removal must stop or update publication immediately.",
            "Notification-listener access is broad OS authority. The separate app toggle narrows CommandAGI routing but does not narrow the underlying Android grant, which the owner revokes in system Settings.",
            "Android Automotive remains declaration-only until a separately packaged vehicle target, driver-distraction policy, and physical-target verification exist.",
          ],
        ],
      }),
      binding({
        id: "apple-media-library",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "tvos", "visionos"],
        shim: "media/apple-library",
        operationIds: ["status", "now-playing", "transport", "library", "playlist"],
        eventIds: ["playback-changed"],
        consent: ["system-permission", ["media-library"], "os-settings"],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only: controls CommandAGI-owned playback and separately authorized Apple media-library surfaces.",
            "Does not claim cross-application Now Playing enumeration or transport control, Android notification-listener semantics, or installed-application inventory.",
          ],
        ],
      }),
      binding({
        id: "desktop-media",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "media/desktop-session",
        operationIds: ["status", "now-playing", "transport"],
        eventIds: ["playback-changed"],
        consent: ["app-install", ["media-session"], "app-settings"],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          [
            "Declaration only: macOS, Windows, and Linux expose unequal session discovery, control, permission, and desktop-environment behavior.",
            "No cross-application inventory, queue, route, volume, or transport result is claimed until a platform-specific provider is implemented and verified.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "smart-home",
    label: "Smart home and buildings",
    category: "home",
    blurb:
      "Matter, HomeKit, local hubs, accessories, scenes, sensors, energy, and media embodiments.",
    icon: "home",
    intelligence: "cloud",
    website: "https://developer.apple.com/documentation/homekit",
    setupNote:
      "The user grants a home or hub; hazardous and security actions require stronger policy.",
    operations: [
      status,
      read(
        "inventory",
        "Read home",
        "Read authorized rooms, accessories, capabilities, and current state.",
        {
          sensitive: true,
        },
      ),
      execute(
        "control",
        "Control accessory",
        "Set an authorized accessory characteristic or run a scene.",
        {
          sensitive: true,
        },
      ),
      write("automation", "Save automation", "Create or update an authorized home automation.", {
        sensitive: true,
        userPresence: true,
      }),
    ],
    events: [
      event(
        "accessory-changed",
        "Accessory changed",
        "An authorized accessory or sensor changed.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "apple-homekit",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "visionos"],
        shim: "home/apple-homekit",
        operationIds: ["status", "inventory", "control", "automation"],
        eventIds: ["accessory-changed"],
        consent: ["system-permission", ["home"], "os-settings"],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          ["Locks, doors, alarms, and heat-producing embodiments require confirmation policy."],
        ],
      }),
      binding({
        id: "matter-android",
        compileTarget: "kotlin",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "home/android-matter",
        operationIds: ["status", "inventory", "control"],
        eventIds: ["accessory-changed"],
        consent: ["system-permission", ["nearby", "matter-fabric"], "os-settings"],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "home-assistant-local",
        compileTarget: "node",
        surface: "host-daemon",
        platforms: ["macos", "windows", "linux", "chromeos"],
        shim: "home/home-assistant-local",
        operationIds: ["status", "inventory", "control", "automation"],
        eventIds: ["accessory-changed"],
        consent: ["account-session", ["selected-home-assistant-instance"], "sign-out"],
        execution: ["coordinated", "allowed", true],
        runtime: ["event-driven"],
      }),
    ],
  }),
  defineIntegration({
    id: "nearby-hardware",
    label: "Nearby hardware",
    category: "hardware",
    blurb:
      "Bluetooth, NFC, UWB, USB, HID, serial, MIDI, printers, scanners, and local peripherals.",
    icon: "bluetooth",
    intelligence: "cloud",
    website: "https://developer.apple.com/documentation/corebluetooth",
    setupNote: "Each paired or selected embodiment grants only its protocol-level capabilities.",
    operations: [
      read(
        "status",
        "Check access",
        "Report bounded permission and session state plus opaque capability handles, without exposing nearby-embodiment identity or GATT topology.",
        { sensitive: true, egress: "metadata-only" },
      ),
      read(
        "discover",
        "Discover embodiments",
        "Discover supported nearby or attached embodiments.",
      ),
      execute(
        "pair",
        "Select embodiment",
        "From a local foreground action, scan for, select, and connect to one supported nearby embodiment.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      read(
        "read",
        "Read embodiment",
        "Read an authorized characteristic, tag, stream, or endpoint.",
        {
          sensitive: true,
          egress: "selected-data",
        },
      ),
      write(
        "write",
        "Write embodiment",
        "Write an authorized characteristic, command, print, or output.",
        {
          sensitive: true,
        },
      ),
      execute(
        "stream",
        "Stream embodiment",
        "Start or stop notifications for an opaque locally selected notifiable capability.",
        {
          sensitive: true,
          egress: "selected-data",
        },
      ),
      execute(
        "disconnect",
        "Disconnect embodiment",
        "Immediately close the selected peripheral session and invalidate its opaque capabilities.",
        {
          sensitive: true,
          egress: "metadata-only",
        },
      ),
    ],
    events: [
      event(
        "embodiment-data",
        "Embodiment data",
        "An authorized nearby embodiment emitted data.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "mobile-ble-read-session",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "hardware/mobile-ble-read-session",
        operationIds: ["status", "pair", "read", "stream", "disconnect"],
        eventIds: ["embodiment-data"],
        consent: [
          "hardware-pairing",
          [
            "selected-ble-embodiment",
            "selected-readable-characteristics",
            "selected-notifiable-characteristics",
          ],
          "disconnect-embodiment",
        ],
        execution: ["coordinated", "stream", true],
        runtime: [
          "event-driven",
          true,
          true,
          false,
          [
            "Concrete owner-selected read-only BLE provider for the React Native mobile target; signed iOS/Android physical-embodiment permission, lifecycle, and interoperability verification remain.",
            "pair is local-only, foreground, user-present scan, selection, and connection; it does not claim OS bonding, remembered-embodiment trust, or cloud-side discovery.",
            "A successful local selection mints a memory-only session lasting at most 30 minutes with at most 8 opaque capability handles chosen from readable or notifiable characteristics.",
            "Status exposes permission/foreground state, expiry, counts, and only the opaque session/capability handles plus readable, notifiable, and streaming flags needed to address the grant; embodiment identifiers, MAC addresses, embodiment names, RSSI, service UUIDs, characteristic UUIDs, and GATT inventory never egress.",
            "Remote read and stream calls accept only current opaque capabilities minted by the local selection flow; callers cannot supply a embodiment address, service UUID, characteristic UUID, or arbitrary GATT path.",
            "Each read result and embodiment-data event carries at most 8,192 bytes from one granted capability; notification publication is capped at 10 events per second across the session.",
            "disconnect is remotely safe and immediately closes the connection, stops notifications and event publication, and invalidates every capability without claiming OS unbonding.",
            "The session and capabilities are never persisted and do not survive expiry, disconnect, process loss, or app restart; no background operation or automatic reconnect is claimed.",
            "Generic characteristic writes, descriptors, pairing secrets, bonding, actuation, firmware updates, embodiment control, medical interpretation, units, calibration, and health-store writes are excluded.",
          ],
        ],
      }),
      binding({
        id: "mobile-nearby",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "hardware/mobile-nearby",
        operationIds: ["status", "discover", "pair", "read", "write", "stream"],
        eventIds: ["embodiment-data"],
        consent: ["hardware-pairing", ["bluetooth", "nearby", "nfc"], "disconnect-embodiment"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only: this broader mobile substrate spans unequal Bluetooth, NFC, UWB, and peripheral capabilities and does not inherit the concrete BLE read-session provider.",
            "Generic discovery, persistent pairing, writes, actuation, and background streams require their own provider, protocol, consent, and embodiment verification.",
          ],
        ],
      }),
      binding({
        id: "desktop-peripherals",
        compileTarget: "native",
        surface: "host-daemon",
        platforms: ["macos", "windows", "linux", "chromeos"],
        shim: "hardware/desktop-peripherals",
        operationIds: ["status", "discover", "pair", "read", "write", "stream"],
        eventIds: ["embodiment-data"],
        consent: [
          "hardware-pairing",
          ["bluetooth", "usb", "hid", "serial", "midi", "printers"],
          "disconnect-embodiment",
        ],
        execution: ["coordinated", "stream", true],
        runtime: ["event-driven"],
      }),
      binding({
        id: "browser-embodiment-apis",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "hardware/browser-embodiment-apis",
        operationIds: ["status", "pair", "read", "write", "stream"],
        eventIds: ["embodiment-data"],
        consent: ["per-action", ["bluetooth", "usb", "hid", "serial"], "browser-settings"],
        execution: ["coordinated", "stream", true],
        runtime: [
          "event-driven",
          true,
          false,
          true,
          ["API availability varies by browser and platform."],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "local-network-services",
    label: "Local network services",
    category: "hardware",
    blurb: "User-authorized LAN embodiments and services discovered through local protocols.",
    icon: "network",
    intelligence: "cloud",
    website:
      "https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy",
    setupNote:
      "Local-network permission and explicit service selection prevent ambient LAN access.",
    operations: [
      status,
      read(
        "discover",
        "Discover services",
        "Discover declared service types on the local network.",
      ),
      read("request", "Read service", "Call a read operation on an authorized local endpoint.", {
        sensitive: true,
      }),
      write(
        "command",
        "Command service",
        "Call a state-changing operation on an authorized endpoint.",
        {
          sensitive: true,
        },
      ),
      execute(
        "stream",
        "Stream service",
        "Bridge an authorized LAN stream to cloud intelligence.",
        {
          sensitive: true,
        },
      ),
    ],
    events: [
      event(
        "service-event",
        "Service event",
        "An authorized local service emitted an event.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "mobile-local-network",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "network/mobile-local",
        operationIds: ["status", "discover", "request", "command", "stream"],
        eventIds: ["service-event"],
        consent: ["system-permission", ["declared-service-types"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "desktop-local-network",
        compileTarget: "node",
        surface: "host-daemon",
        platforms: ["macos", "windows", "linux", "chromeos"],
        shim: "network/desktop-local",
        operationIds: ["status", "discover", "request", "command", "stream"],
        eventIds: ["service-event"],
        consent: ["app-install", ["selected-services"], "app-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["event-driven"],
      }),
    ],
  }),
  defineIntegration({
    id: "credentials-broker",
    label: "Credentials and signatures",
    category: "security",
    blurb: "Passkeys, secure credentials, hardware keys, OTP, and local cryptographic approval.",
    icon: "key",
    intelligence: "cloud",
    website: "https://developer.android.com/identity/sign-in/credential-manager",
    setupNote:
      "The edge returns an assertion or signed result; raw private keys and biometric templates never egress.",
    operations: [
      status,
      execute(
        "authenticate",
        "Authenticate",
        "Request a passkey, credential, or hardware-key assertion.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
        },
      ),
      execute(
        "sign",
        "Approve signature",
        "Request a local cryptographic signature without exporting its key.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
        },
      ),
      read("otp", "Read approved code", "Return a platform-approved one-time code.", {
        userInitiated: true,
        userPresence: true,
        sensitive: true,
      }),
    ],
    events: [],
    bindings: [
      binding({
        id: "mobile-credential-manager",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "credentials/mobile-broker",
        operationIds: ["status", "authenticate", "sign", "otp"],
        eventIds: [],
        consent: ["biometric-confirmation", ["requested-relying-party"], "per-action"],
        execution: ["edge", "selected-data", true],
        runtime: ["none", true, true, true],
      }),
      binding({
        id: "browser-webauthn",
        compileTarget: "web",
        surface: "browser",
        platforms: [],
        shim: "credentials/browser-webauthn",
        operationIds: ["status", "authenticate", "sign"],
        eventIds: [],
        consent: ["biometric-confirmation", ["requested-relying-party"], "per-action"],
        execution: ["edge", "selected-data", true],
        runtime: ["none", true, false, true],
      }),
      binding({
        id: "desktop-credential-broker",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "credentials/desktop-broker",
        operationIds: ["status", "authenticate", "sign", "otp"],
        eventIds: [],
        consent: ["biometric-confirmation", ["requested-credential"], "per-action"],
        execution: ["edge", "selected-data", true],
        runtime: ["none", true, true, true],
      }),
    ],
  }),
  defineIntegration({
    id: "accessibility-automation",
    label: "Accessibility automation",
    category: "accessibility",
    blurb:
      "High-trust visible-UI understanding and interaction for apps without purpose-built APIs.",
    icon: "accessibility",
    intelligence: "cloud",
    website: "https://developer.android.com/guide/topics/ui/accessibility/service",
    setupNote:
      "Android's grant is embodiment-wide and system-owned; CommandAGI session routing is a separate, narrower control.",
    operations: [
      read(
        "status",
        "Check access",
        "Report bounded native-service, observation, and action-routing state without returning UI content.",
        { sensitive: true, egress: "metadata-only" },
      ),
      execute(
        "authorize",
        "Open accessibility settings",
        "Open the local system settings surface where the owner may enable the service.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      execute(
        "start-session",
        "Start control session",
        "Locally start an ephemeral CommandAGI observation and action-routing session after verifying the OS grant.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
          egress: "none",
        },
      ),
      execute(
        "stop-session",
        "Stop agent access",
        "Immediately stop CommandAGI structure publication and action routing without claiming OS permission revocation.",
        {
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      read(
        "tree",
        "Read visible UI",
        "Read the accessible structure and text of the active foreground window.",
        {
          sensitive: true,
          egress: "selected-data",
        },
      ),
      execute(
        "interact",
        "Control visible UI",
        "Tap, long-press, swipe, type into the focused field, or invoke supported global navigation.",
        {
          sensitive: true,
          egress: "metadata-only",
        },
      ),
      execute("shortcut", "Run automation", "Run a user-created shortcut or automation.", {
        sensitive: true,
        egress: "selected-data",
      }),
    ],
    events: [
      event(
        "ui-changed",
        "Visible UI changed",
        "An allowed application's accessible UI changed.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "android-mobile-control-session",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["android"],
        shim: "accessibility/android-mobile-control-session",
        operationIds: ["status", "authorize", "start-session", "stop-session", "tree", "interact"],
        eventIds: [],
        consent: [
          "accessibility-permission",
          [
            "allowed-packages.structure",
            "allowed-packages.gestures",
            "allowed-packages.focused-field.text",
            "system.global-navigation",
          ],
          "os-settings",
        ],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "best-effort",
          false,
          true,
          false,
          [
            "Concrete coordination provider over the existing Android AccessibilityService and mobile Host input/structure seams; no root access is used.",
            "OS authorization, a connected native service, and an active CommandAGI control session are distinct states; status reports them separately.",
            "Remote status exposes booleans, expiry, and allowed-package counts only; package names, active-app identity, and the native session token never egress through status.",
            "Only the owner can open Android Accessibility Settings and enable or revoke the embodiment-wide service; remote dispatch cannot authorize, start, or restart a control session.",
            "Only a fresh local Control my embodiment action starts a session of at most 30 minutes for at most 64 package ids; notifications must be enabled and an ongoing system notification exposes an owner Stop action.",
            "Remote stop-session immediately stops CommandAGI action routing and structure publication but does not claim to revoke the OS grant.",
            "The service reads only rootInActiveWindow for the locally allowed package set, rejects package mismatch, redacts password text, and limits a tree to 500 nodes, 256 KiB after serialization, 512 characters per text field, and 160 characters per class name; Android and applications may omit or suppress content.",
            "The existing Host capture_structure response and <screen>.structure.jsonl stream carry structure; this binding emits no duplicate ui-changed event.",
            "Remote interaction is best-effort and limited to normalized tap, double-tap, long-press, swipe, focused-field text replacement, and global back, home, or recents; the existing Host input adapter may translate its scroll and drag actions into bounded swipes.",
            "Every tree or action call uses a native session token and must verify the active session, connected service, unlocked embodiment, applicable allowed package, and closed bounded payload; typed replacement text is capped at 4,000 characters and a native false result is a failure, never proof that the visible UI changed.",
            "Move/hover, right/middle click, arbitrary keys, notifications shade control, app launch, shell access, files, clipboard, credentials, package inventory, and shortcut execution are not advertised.",
            "Package allowlisting and password redaction narrow CommandAGI routing but do not narrow the underlying embodiment-wide Android accessibility grant.",
            "Screen pixels require the separate screen-context grant and owner-started Host screen source; accessibility authority never implies pixel capture.",
            "Cross-application and background Host connectivity is best-effort and must be verified on physical embodiments; the native session token, expiry, visible notification, and Stop action remain authoritative.",
            "Play policy, signed-build, and physical-embodiment verification remain.",
          ],
        ],
      }),
      binding({
        id: "desktop-accessibility",
        compileTarget: "native",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux"],
        shim: "accessibility/desktop",
        operationIds: ["status", "authorize", "start-session", "stop-session", "tree", "interact"],
        eventIds: ["ui-changed"],
        consent: [
          "accessibility-permission",
          ["visible-ui.structure", "visible-ui.actions"],
          "os-settings",
        ],
        execution: ["coordinated", "allowed", true],
        runtime: [
          "event-driven",
          false,
          true,
          false,
          [
            "Declaration only: macOS Accessibility, Windows UI Automation, and Linux AT-SPI/desktop environments have unequal permission and process-boundary rules.",
            "No selected-application allowlist, secure-screen bypass, shell authority, arbitrary key injection, or shortcut execution is claimed.",
            "Wayland, application sandboxes, integrity levels, and protected content may limit observation or automation.",
          ],
        ],
      }),
      binding({
        id: "apple-shortcuts",
        compileTarget: "swift",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "macos", "watchos", "visionos"],
        shim: "accessibility/apple-app-intents",
        operationIds: ["status", "shortcut"],
        eventIds: [],
        consent: ["per-action", ["user-created-shortcuts"], "app-settings"],
        execution: ["edge", "selected-data"],
        runtime: [
          "none",
          false,
          false,
          true,
          [
            "Declaration only: invokes only an owner-created App Intent or Shortcut exposed to CommandAGI.",
            "Does not grant general third-party iOS UI observation, accessibility-tree access, gesture injection, or cross-app automation.",
          ],
        ],
      }),
    ],
  }),
  defineIntegration({
    id: "wearable-companion",
    label: "Wearables",
    category: "health",
    blurb: "Watches, rings, fitness bands, hearing embodiments, and vendor wearables.",
    icon: "watch",
    intelligence: "cloud",
    website: "https://developer.android.com/health-and-fitness/guides/health-services",
    setupNote:
      "A wearable app or explicit hardware pairing exposes only selected sensors and actions.",
    operations: [
      status,
      read(
        "state",
        "Read wearable state",
        "Read granted embodiment, activity, health, and connectivity state.",
        {
          sensitive: true,
        },
      ),
      execute("stream", "Stream wearable", "Stream selected live workout or sensor samples.", {
        userInitiated: true,
        sensitive: true,
      }),
      execute(
        "notify",
        "Notify wearer",
        "Show a notification, tile, complication, sound, or haptic.",
      ),
    ],
    events: [
      event("wearable-data", "Wearable data", "An authorized wearable emitted data.", true),
      event("wearable-action", "Wearable action", "The wearer invoked an exposed action.", true),
    ],
    bindings: [
      binding({
        id: "apple-watch-app",
        compileTarget: "swift",
        surface: "wearable-app",
        platforms: ["watchos"],
        shim: "wearables/watchos",
        operationIds: ["status", "state", "stream", "notify"],
        eventIds: ["wearable-data", "wearable-action"],
        consent: ["app-install", ["watch-sensors", "notifications"], "app-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "wearos-app",
        compileTarget: "kotlin",
        surface: "wearable-app",
        platforms: ["wearos"],
        shim: "wearables/wearos",
        operationIds: ["status", "state", "stream", "notify"],
        eventIds: ["wearable-data", "wearable-action"],
        consent: ["app-install", ["wear-sensors", "notifications"], "app-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["event-driven", false, true],
      }),
      binding({
        id: "paired-wearable",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "wearables/paired-embodiment",
        operationIds: ["status", "state", "stream", "notify"],
        eventIds: ["wearable-data"],
        consent: ["hardware-pairing", ["selected-wearable"], "disconnect-embodiment"],
        execution: ["coordinated", "stream", true],
        runtime: ["event-driven"],
      }),
    ],
  }),
  defineIntegration({
    id: "spatial-computing",
    label: "Spatial computing",
    category: "spatial",
    blurb:
      "World tracking, anchors, depth, meshes, rooms, hands, eyes, controllers, and spatial audio.",
    icon: "headset",
    intelligence: "cloud",
    website: "https://developer.apple.com/augmented-reality/",
    setupNote:
      "Sensitive tracking is session-scoped and visibly active; camera passthrough may remain unavailable.",
    operations: [
      status,
      execute("start", "Start spatial session", "Start a user-visible spatial sensing session.", {
        userInitiated: true,
        sensitive: true,
      }),
      read(
        "scene",
        "Read scene",
        "Read granted anchors, planes, meshes, depth, and room structure.",
        {
          sensitive: true,
        },
      ),
      execute(
        "present",
        "Present spatial content",
        "Place approved content, guidance, or controls in the scene.",
      ),
      execute("stop", "Stop spatial session", "Stop sensing and spatial streaming."),
    ],
    events: [
      event("scene-changed", "Spatial scene changed", "The granted spatial scene changed.", true),
      event(
        "spatial-input",
        "Spatial input",
        "A granted hand, eye, controller, or body input occurred.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "visionos",
        compileTarget: "swift",
        surface: "headset-app",
        platforms: ["visionos"],
        shim: "spatial/visionos",
        operationIds: ["status", "start", "scene", "present", "stop"],
        eventIds: ["scene-changed", "spatial-input"],
        consent: ["system-permission", ["world-sensing", "hands"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["continuous", true, true],
      }),
      binding({
        id: "arkit-arcore",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "spatial/mobile-ar",
        operationIds: ["status", "start", "scene", "present", "stop"],
        eventIds: ["scene-changed", "spatial-input"],
        consent: ["system-permission", ["camera", "motion"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["continuous", true, true],
      }),
      binding({
        id: "android-xr",
        compileTarget: "kotlin",
        surface: "headset-app",
        platforms: ["android-xr"],
        shim: "spatial/android-xr",
        operationIds: ["status", "start", "scene", "present", "stop"],
        eventIds: ["scene-changed", "spatial-input"],
        consent: ["system-permission", ["world-sensing", "spatial-input"], "os-settings"],
        execution: ["coordinated", "stream", true],
        runtime: ["continuous", true, true],
      }),
    ],
  }),
  defineIntegration({
    id: "vehicle-companion",
    label: "Vehicle companion",
    category: "vehicle",
    blurb: "Permitted vehicle UI, navigation, media, messages, telemetry, OBD-II, and EV charging.",
    icon: "car",
    intelligence: "cloud",
    website: "https://developer.android.com/training/cars",
    distributionGate:
      "Vehicle surfaces require platform categories, templates, and often OEM approval",
    setupNote:
      "Safety-critical driving controls are excluded; moving-vehicle UI and actions remain platform-limited.",
    operations: [
      status,
      read("state", "Read vehicle state", "Read authorized trip, charging, or diagnostic state.", {
        sensitive: true,
      }),
      execute(
        "navigate",
        "Start navigation",
        "Send an approved destination to the vehicle navigation surface.",
        {
          userPresence: true,
          sensitive: true,
        },
      ),
      execute("media", "Control media", "Control an approved vehicle media session."),
      execute("message", "Handle message", "Use a platform-approved voice messaging template.", {
        userPresence: true,
        sensitive: true,
      }),
    ],
    events: [
      event(
        "vehicle-state",
        "Vehicle state changed",
        "An authorized vehicle or trip signal changed.",
        true,
      ),
      event(
        "driver-action",
        "Driver action",
        "The driver invoked an exposed vehicle action.",
        true,
      ),
    ],
    bindings: [
      binding({
        id: "android-auto",
        compileTarget: "kotlin",
        surface: "vehicle-app",
        platforms: ["android"],
        shim: "vehicle/android-auto",
        operationIds: ["status", "navigate", "media", "message"],
        eventIds: ["driver-action"],
        consent: ["app-install", ["approved-car-app-category"], "app-settings"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          false,
          false,
          true,
          ["Only approved templates and categories are exposed."],
        ],
      }),
      binding({
        id: "android-automotive",
        compileTarget: "kotlin",
        surface: "vehicle-app",
        platforms: ["android-automotive"],
        shim: "vehicle/android-automotive",
        operationIds: ["status", "state", "navigate", "media", "message"],
        eventIds: ["vehicle-state", "driver-action"],
        consent: ["system-permission", ["approved-vehicle-properties"], "os-settings"],
        execution: ["coordinated", "allowed", true],
        runtime: [
          "event-driven",
          false,
          false,
          false,
          ["Vehicle properties require OEM and permission support."],
        ],
      }),
      binding({
        id: "carplay",
        compileTarget: "swift",
        surface: "vehicle-app",
        platforms: ["ios"],
        shim: "vehicle/carplay",
        operationIds: ["status", "navigate", "media", "message"],
        eventIds: ["driver-action"],
        consent: ["app-install", ["approved-carplay-category"], "app-settings"],
        execution: ["coordinated", "selected-data", true],
        runtime: [
          "event-driven",
          false,
          false,
          true,
          ["CarPlay entitlements and templates constrain the UI."],
        ],
      }),
      binding({
        id: "obd-paired",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "android"],
        shim: "vehicle/obd-paired",
        operationIds: ["status", "state"],
        eventIds: ["vehicle-state"],
        consent: ["hardware-pairing", ["selected-obd-adapter"], "disconnect-embodiment"],
        execution: ["coordinated", "allowed", true],
        runtime: ["event-driven", false, true],
      }),
    ],
  }),
  defineIntegration({
    id: "wallet-actions",
    label: "Wallet and local approval",
    category: "security",
    blurb: "User-confirmed payment sheets, passes, tickets, wallet handoffs, and local signatures.",
    icon: "wallet",
    intelligence: "cloud",
    website: "https://developer.apple.com/wallet/",
    setupNote:
      "The embodiment mediates confirmation; this never grants general access to secure wallet contents.",
    operations: [
      status,
      execute(
        "pay",
        "Confirm payment",
        "Present a system payment sheet for explicit user confirmation.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
        },
      ),
      execute(
        "pass",
        "Add or present pass",
        "Add or present an approved pass, ticket, key, or credential.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
        },
      ),
      execute(
        "wallet-sign",
        "Approve wallet signature",
        "Request a local wallet signature without exporting keys.",
        {
          userInitiated: true,
          userPresence: true,
          sensitive: true,
        },
      ),
    ],
    events: [],
    bindings: [
      binding({
        id: "mobile-wallet",
        compileTarget: "react-native",
        surface: "mobile-app",
        platforms: ["ios", "ipados", "android"],
        shim: "wallet/mobile",
        operationIds: ["status", "pay", "pass", "wallet-sign"],
        eventIds: [],
        consent: ["biometric-confirmation", ["requested-transaction"], "per-action"],
        execution: ["edge", "selected-data", true],
        runtime: ["none", true, true, true],
      }),
    ],
  }),
  defineIntegration({
    id: "developer-host",
    label: "Developer host",
    category: "developer",
    blurb:
      "User-authorized shell, processes, repositories, IDEs, containers, logs, and local services.",
    icon: "terminal",
    intelligence: "cloud",
    website: "https://code.visualstudio.com/api",
    setupNote:
      "The desktop host exposes selected workspaces and tools, never an implied unrestricted machine.",
    operations: [
      status,
      read(
        "inspect",
        "Inspect workspace",
        "Read authorized workspace, process, repository, and diagnostic state.",
        {
          sensitive: true,
        },
      ),
      execute(
        "command",
        "Run command",
        "Run a command inside an authorized workspace or environment.",
        {
          sensitive: true,
        },
      ),
      write(
        "edit",
        "Edit workspace",
        "Modify files or application state inside an authorized workspace.",
        {
          sensitive: true,
        },
      ),
      execute(
        "service",
        "Control service",
        "Start, stop, or inspect an authorized local service or container.",
        {
          sensitive: true,
        },
      ),
    ],
    events: [
      event(
        "workspace-changed",
        "Workspace changed",
        "An authorized workspace or repository changed.",
        true,
      ),
      event("process-output", "Process output", "An authorized process emitted output.", true),
    ],
    bindings: [
      binding({
        id: "desktop-host",
        compileTarget: "node",
        surface: "host-daemon",
        platforms: ["macos", "windows", "linux", "chromeos"],
        shim: "developer/desktop-host",
        operationIds: ["status", "inspect", "command", "edit", "service"],
        eventIds: ["workspace-changed", "process-output"],
        consent: ["app-install", ["selected-workspaces", "selected-tools"], "app-settings"],
        execution: ["coordinated", "allowed", true],
        runtime: ["event-driven"],
      }),
      binding({
        id: "ide-extension",
        compileTarget: "extension",
        surface: "desktop-app",
        platforms: ["macos", "windows", "linux", "chromeos"],
        shim: "developer/ide-extension",
        operationIds: ["status", "inspect", "command", "edit"],
        eventIds: ["workspace-changed", "process-output"],
        consent: ["app-install", ["open-workspace"], "extension-uninstall"],
        execution: ["coordinated", "allowed", true],
        runtime: ["event-driven"],
      }),
    ],
  }),
];

/**
 * Parse a registry and enforce semantic invariants which cannot be expressed by the structural
 * schema: references must resolve, and no advertised operation/event may be
 * impossible on every binding.
 */
let catalog: EdgeIntegrationSpec[] | undefined;

/**
 * The catalog, parsed on first use: parsing every integration at import cost each process that imports
 * `@commandagi/core` several milliseconds of startup (docs/deploy.md § startup CPU).
 */
export function edgeIntegrations(): EdgeIntegrationSpec[] {
  return (catalog ??= defineCatalog());
}

export function parseEdgeIntegrationCatalog(input: unknown): EdgeIntegrationSpec[] {
  const catalog = z.array(EdgeIntegrationSpecSchema).parse(input);
  const egressRank: Record<EdgeEgressMode, number> = {
    none: 0,
    "metadata-only": 1,
    "selected-data": 2,
    allowed: 3,
    stream: 4,
  };
  const integrationIds = new Set<string>();
  for (const spec of catalog) {
    if (integrationIds.has(spec.id)) throw new Error(`duplicate edge integration ${spec.id}`);
    integrationIds.add(spec.id);
    const operationIds = new Set(spec.operations.map((operation) => operation.id));
    const operationById = new Map(spec.operations.map((operation) => [operation.id, operation]));
    const eventIds = new Set(spec.events.map((item) => item.id));
    const referencedOperations = new Set<string>();
    const referencedEvents = new Set<string>();
    const bindingIds = new Set<string>();
    const shims = new Set<string>();
    for (const item of spec.bindings) {
      if (bindingIds.has(item.id)) throw new Error(`${spec.id}: duplicate binding ${item.id}`);
      if (shims.has(item.shim)) throw new Error(`${spec.id}: duplicate shim ${item.shim}`);
      bindingIds.add(item.id);
      shims.add(item.shim);
      for (const platform of Object.keys(item.minimumVersion ?? {})) {
        if (!item.platforms.includes(platform as EdgePlatform)) {
          throw new Error(`${spec.id}/${item.id}: minimum version for unsupported ${platform}`);
        }
      }
      if (new Set(item.operationIds).size !== item.operationIds.length) {
        throw new Error(`${spec.id}/${item.id}: duplicate operation reference`);
      }
      if (new Set(item.eventIds).size !== item.eventIds.length) {
        throw new Error(`${spec.id}/${item.id}: duplicate event reference`);
      }
      if (item.execution.egress === "none" && item.eventIds.length > 0) {
        throw new Error(`${spec.id}/${item.id}: no-egress binding cannot declare cloud events`);
      }
      for (const id of item.operationIds) {
        if (!operationIds.has(id))
          throw new Error(`${spec.id}/${item.id}: unknown operation ${id}`);
        const operationEgress = operationById.get(id)?.egress;
        if (operationEgress && egressRank[operationEgress] > egressRank[item.execution.egress]) {
          throw new Error(
            `${spec.id}/${item.id}: operation ${id} widens binding egress from ${item.execution.egress} to ${operationEgress}`,
          );
        }
        referencedOperations.add(id);
      }
      for (const id of item.eventIds) {
        if (!eventIds.has(id)) throw new Error(`${spec.id}/${item.id}: unknown event ${id}`);
        referencedEvents.add(id);
      }
    }
    for (const id of operationIds) {
      if (!referencedOperations.has(id)) {
        throw new Error(`${spec.id}: operation ${id} is unsupported by every binding`);
      }
    }
    for (const id of eventIds) {
      if (!referencedEvents.has(id)) {
        throw new Error(`${spec.id}: event ${id} is unsupported by every binding`);
      }
    }
  }
  return catalog;
}

export function edgeIntegrationById(id: string): EdgeIntegrationSpec | undefined {
  return edgeIntegrations().find((spec) => spec.id === id);
}

export interface EdgeIntegrationBindingMatch {
  platform?: EdgePlatform;
  surface?: EdgeSurface;
  compileTarget?: EdgeCompileTarget;
  operationId?: string;
  eventId?: string;
}

export function edgeIntegrationBindings(
  spec: EdgeIntegrationSpec | string,
  match: EdgeIntegrationBindingMatch = {},
): EdgeIntegrationBinding[] {
  const resolved = typeof spec === "string" ? edgeIntegrationById(spec) : spec;
  if (!resolved) return [];
  return resolved.bindings.filter(
    (item) =>
      (!match.platform || item.platforms.length === 0 || item.platforms.includes(match.platform)) &&
      (!match.surface || item.surface === match.surface) &&
      (!match.compileTarget || item.compileTarget === match.compileTarget) &&
      (!match.operationId || item.operationIds.includes(match.operationId)) &&
      (!match.eventId || item.eventIds.includes(match.eventId)),
  );
}

export function edgeIntegrationsForTarget(
  match: EdgeIntegrationBindingMatch,
): EdgeIntegrationSpec[] {
  return edgeIntegrations().filter((spec) => edgeIntegrationBindings(spec, match).length > 0);
}

/**
 * Returns the semantic operation. If `bindingId` is supplied, unsupported operations are rejected.
 */
export function edgeIntegrationOperation(
  integrationId: string,
  operationId: string,
  bindingId?: string,
): EdgeIntegrationOperationSpec | undefined {
  const spec = edgeIntegrationById(integrationId);
  const operation = spec?.operations.find((item) => item.id === operationId);
  if (!operation || !bindingId) return operation;
  return spec?.bindings.find((item) => item.id === bindingId)?.operationIds.includes(operationId)
    ? operation
    : undefined;
}

export function edgeIntegrationOperationsForBinding(
  integrationId: string,
  bindingId: string,
): EdgeIntegrationOperationSpec[] {
  const spec = edgeIntegrationById(integrationId);
  const item = spec?.bindings.find((candidate) => candidate.id === bindingId);
  if (!spec || !item) return [];
  const supported = new Set(item.operationIds);
  return spec.operations.filter((operation) => supported.has(operation.id));
}

export function edgeIntegrationEventsForBinding(
  integrationId: string,
  bindingId: string,
): EdgeIntegrationEventSpec[] {
  const spec = edgeIntegrationById(integrationId);
  const item = spec?.bindings.find((candidate) => candidate.id === bindingId);
  if (!spec || !item) return [];
  const supported = new Set(item.eventIds);
  return spec.events.filter((eventSpec) => supported.has(eventSpec.id));
}
