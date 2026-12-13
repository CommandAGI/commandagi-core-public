jest.mock("react-native-web", () => ({ Platform: { OS: "android" } }), { virtual: true });
jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });
jest.mock("react-native-web/dist/exports/AppState", () => ({ currentState: "active" }), {
  virtual: true,
});
jest.mock(
  "react-native-web/dist/exports/Share",
  () => ({ share: jest.fn(async () => ({ action: "dismissedAction" })) }),
  { virtual: true },
);
jest.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3 },
  PermissionStatus: { GRANTED: "granted", DENIED: "denied", UNDETERMINED: "undetermined" },
  getForegroundPermissionsAsync: jest.fn(async () => ({
    status: "denied",
    canAskAgain: true,
    granted: false,
    expires: "never",
  })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({
    status: "denied",
    canAskAgain: true,
    granted: false,
    expires: "never",
  })),
  getCurrentPositionAsync: jest.fn(async () => {
    throw new Error("unused");
  }),
}));
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  getRandomBytes: jest.fn((length: number) => new Uint8Array(length)),
  digestStringAsync: jest.fn(async () => "0".repeat(64)),
}));
jest.mock("expo-file-system", () => ({
  documentDirectory: "file:///documents/",
  readAsStringAsync: jest.fn(async () => {
    throw new Error("not found");
  }),
  writeAsStringAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
}));
jest.mock("expo-notifications", () => ({
  DEFAULT_ACTION_IDENTIFIER: "expo.modules.notifications.actions.DEFAULT",
  AndroidImportance: { DEFAULT: 5 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
  AndroidNotificationPriority: { DEFAULT: "default" },
  IosAuthorizationStatus: {
    NOT_DETERMINED: 0,
    DENIED: 1,
    AUTHORIZED: 2,
    PROVISIONAL: 3,
    EPHEMERAL: 4,
  },
  setNotificationHandler: jest.fn(),
}));
jest.mock("expo-linking", () => ({
  canOpenURL: jest.fn(async () => true),
  openURL: jest.fn(async () => true),
}));

import * as Location from "expo-location";
import * as SecureStore from "expo-secure-store";
import * as Linking from "expo-linking";

import {
  __setNativeModuleForTests,
  AndroidNotificationCenterShim,
  AndroidWhatsAppNotificationShim,
  AndroidCalendarProviderShim,
  AndroidContactsShim,
  DIAL_PROPOSAL_TTL_MS,
  ExpoEmbodimentLocationShim,
  MESSAGE_COMPOSE_PROPOSAL_TTL_MS,
  MobileDialerShim,
  NearbyHardwareController,
  MobileSystemMessagingShim,
  buildSystemMessageComposeUri,
  currentEmbodimentLocation,
  dialPendingProposalFromForeground,
  approvePendingEdgeActionHandoff,
  dismissPendingEdgeActionHandoff,
  dismissPendingDialProposal,
  dismissPendingMessageComposeProposal,
  getPendingEdgeActionHandoff,
  getPendingDialProposal,
  getPendingMessageComposeProposal,
  makeMobileEdgeIntegrations,
  normalizeMessageBody,
  normalizeNotification,
  normalizeContact,
  openPendingMessageComposeFromForeground,
  replacePendingEdgeActionHandoff,
  setNearbyHardwareControllerForTests,
  type NearbyHardwareAdapter,
  type CommandagiEdgeNativeModule,
} from "../index";

function nativeMock(over: Partial<CommandagiEdgeNativeModule> = {}): CommandagiEdgeNativeModule {
  return {
    notificationStatus: async () => ({
      provider: "android-notification-listener",
      platformSupported: true,
      sharingEnabled: true,
      permissionGranted: true,
      serviceConnected: true,
    }),
    openNotificationSettings: async () => true,
    setNotificationSharingEnabled: async (enabled) => ({
      provider: "android-notification-listener",
      platformSupported: true,
      sharingEnabled: enabled,
      permissionGranted: true,
      serviceConnected: enabled,
    }),
    listNotifications: async () => [],
    openNotification: async () => ({}),
    replyToNotification: async () => ({}),
    replyToNotificationForPackages: async () => ({}),
    dismissNotification: async () => ({}),
    mediaSessionStatus: async () => ({
      provider: "android-media-session",
      platformSupported: true,
      sharingEnabled: true,
      permissionGranted: true,
      serviceConnected: true,
      activeSessionCount: 0,
    }),
    setMediaSessionSharingEnabled: async () => ({}),
    listMediaSessions: async () => ({ capturedAt: 0, sessions: [] }),
    controlMediaSession: async () => ({ requested: true }),
    embodimentContextSnapshot: async () => ({
      platform: "android",
      osVersion: "15",
      model: "test",
      locale: "en-US",
      timeZone: "UTC",
      powerSaveMode: false,
    }),
    contactsStatus: async () => ({
      provider: "android-contacts-provider",
      platformSupported: true,
      sharingEnabled: true,
      permissionStatus: "granted",
    }),
    authorizeContacts: async () => ({}),
    setContactsSharingEnabled: async () => ({}),
    searchContacts: async () => [],
    upsertContact: async () => ({}),
    pickContacts: async () => [],
    calendarStatus: async () => ({
      provider: "android-calendar-provider",
      platformSupported: true,
      sharingEnabled: true,
      eventsPermission: "granted",
      remindersPermission: "unsupported",
      remindersSupported: false,
    }),
    authorizeCalendarReminders: async () => ({}),
    setCalendarRemindersSharingEnabled: async () => ({}),
    queryCalendar: async () => ({}),
    upsertCalendarEvent: async () => ({}),
    upsertReminder: async () => ({}),
    pickDocument: async () => null,
    pickPhoto: async () => null,
    ...over,
  };
}

afterEach(() => {
  __setNativeModuleForTests(null);
  setNearbyHardwareControllerForTests(null);
});

test("registry supplies semantic integrations through target-specific shims", () => {
  __setNativeModuleForTests(nativeMock());
  const nearbyAdapter: NearbyHardwareAdapter = {
    available: () => true,
    permissionGranted: () => true,
    scanFromForeground: async () => [],
    inspectFromForeground: async (embodimentId) => ({ embodimentId, characteristics: [] }),
    connectFromForeground: async () => {
      throw new Error("unused");
    },
    connected: () => false,
    read: async () => new Uint8Array(),
    monitor: () => () => {},
    disconnect: async () => {},
  };
  setNearbyHardwareControllerForTests(new NearbyHardwareController(nearbyAdapter));
  expect(makeMobileEdgeIntegrations().map(({ id, shim }) => [id, shim])).toEqual([
    ["notification-center", "notifications/android-listener"],
    ["whatsapp-consumer", "whatsapp/android-notifications"],
    ["media-session", "media/android-session"],
    ["embodiment-context", "embodiment-context/react-native"],
    ["embodiment-location", "embodiment-location/expo"],
    ["nearby-hardware", "hardware/mobile-ble-read-session"],
    ["camera-photo-library", "camera/mobile-visible-camera"],
    ["camera-photo-library", "camera/mobile-photo-picker"],
    ["embodiment-files", "files/mobile-document-picker"],
    ["mobile-push-notifications", "mobile-push-notifications/expo"],
    ["clipboard-share", "clipboard-share/mobile-share-sheet"],
    ["whatsapp-consumer", "whatsapp/mobile-share-sheet"],
    ["user-notifications", "user-notifications/mobile-local"],
    ["phone-telephony", "phone-telephony/mobile-dialer"],
    ["system-messaging", "system-messaging/mobile-composer"],
    ["contacts", "contacts/android-provider"],
    ["calendar-reminders", "calendar/android-provider"],
  ]);
});

test("generic edge action handoff owns replacement, approval, and dismissal lifecycle", async () => {
  const dismissals: string[] = [];
  let approvals = 0;
  replacePendingEdgeActionHandoff({
    id: "first",
    integration: "messages",
    operation: "compose",
    display: { title: "Review message", subtitle: "Alex" },
    payload: { draftId: "draft-1" },
    ttlMs: 60_000,
    approve: async () => {
      approvals += 1;
    },
    dismiss: (reason) => dismissals.push(`first:${reason}`),
  });
  replacePendingEdgeActionHandoff({
    id: "second",
    integration: "wallet",
    operation: "present-pass",
    display: { title: "Present pass", detail: "Boarding pass" },
    payload: { passId: "pass-1" },
    ttlMs: 60_000,
    approve: async () => {
      approvals += 1;
    },
    dismiss: (reason) => dismissals.push(`second:${reason}`),
  });

  expect(dismissals).toEqual(["first:replaced"]);
  expect(getPendingEdgeActionHandoff()).toMatchObject({
    id: "second",
    integration: "wallet",
    operation: "present-pass",
    display: { title: "Present pass", detail: "Boarding pass" },
    payload: { passId: "pass-1" },
  });
  await approvePendingEdgeActionHandoff("second");
  expect(approvals).toBe(1);
  expect(getPendingEdgeActionHandoff()).toBeNull();
  expect(dismissals).toEqual(["first:replaced"]);

  replacePendingEdgeActionHandoff({
    id: "third",
    integration: "share",
    operation: "open-sheet",
    display: { title: "Share file" },
    payload: { fileId: "file-1" },
    ttlMs: 60_000,
    approve: async () => {},
    dismiss: (reason) => dismissals.push(`third:${reason}`),
  });
  expect(dismissPendingEdgeActionHandoff("third")).toBe(true);
  expect(dismissals).toEqual(["first:replaced", "third:dismissed"]);

  jest.useFakeTimers();
  replacePendingEdgeActionHandoff({
    id: "fourth",
    integration: "system-sheet",
    operation: "present",
    display: { title: "Review system sheet" },
    payload: {},
    ttlMs: 100,
    approve: async () => {},
    dismiss: (reason) => dismissals.push(`fourth:${reason}`),
  });
  jest.advanceTimersByTime(100);
  expect(getPendingEdgeActionHandoff()).toBeNull();
  expect(dismissals).toEqual(["first:replaced", "third:dismissed", "fourth:expired"]);
  jest.useRealTimers();
});

test("generic edge action approval is single-flight", async () => {
  let release!: () => void;
  const approval = new Promise<void>((resolve) => {
    release = resolve;
  });
  replacePendingEdgeActionHandoff({
    id: "single-flight",
    integration: "system-sheet",
    operation: "present",
    display: { title: "Review system sheet" },
    payload: {},
    ttlMs: 60_000,
    approve: () => approval,
  });

  const first = approvePendingEdgeActionHandoff("single-flight");
  await expect(approvePendingEdgeActionHandoff("single-flight")).rejects.toThrow(
    "edge_action_handoff_already_approving",
  );
  release();
  await first;
  expect(getPendingEdgeActionHandoff()).toBeNull();
});

test("telephony only creates one bounded normalized pending user handoff", async () => {
  const provider = new MobileDialerShim();
  const first = (await provider.call("propose-dial", {
    number: "+1 (415) 555-0123",
    label: "  Front   desk ",
  })) as { proposal: { id: string; label: string; number: string } };
  expect(first.proposal).toMatchObject({
    label: "Front desk",
    number: "+14155550123",
  });

  const second = (await provider.call("propose-dial", {
    number: "212-555-0199",
    label: "Replacement",
  })) as { proposal: { id: string } };
  expect(second.proposal.id).not.toBe(first.proposal.id);
  expect(getPendingDialProposal()).toMatchObject({
    id: second.proposal.id,
    label: "Replacement",
    number: "2125550199",
  });

  await expect(provider.call("dial", { proposalId: second.proposal.id })).rejects.toThrow(
    "user_initiated_operation_required",
  );
  expect(Linking.openURL).not.toHaveBeenCalled();
  dismissPendingDialProposal(second.proposal.id);
});

test.each([
  "911",
  "112",
  "12345",
  "*123#",
  "tel:+14155550123",
  "+1,415,555,0123",
  "+14155550123;1234",
  "+14155550123\u0000",
  "https://user:pass@example.com",
])("telephony blocks emergency, short-code, and URI/control number %p", async (number) => {
  await expect(new MobileDialerShim().call("propose-dial", { number })).rejects.toThrow(
    /dial_number_(blocked|invalid)/,
  );
});

test("dial proposal expires and only a foreground helper opens the OS dialer", async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-07-24T12:00:00Z"));
  const provider = new MobileDialerShim();
  const result = (await provider.call("propose-dial", {
    number: "+44 20 7946 0958",
  })) as { proposal: { id: string } };

  await dialPendingProposalFromForeground(result.proposal.id);
  expect(Linking.openURL).toHaveBeenCalledWith("tel:+442079460958");
  expect(getPendingDialProposal()).toBeNull();

  const expiring = (await provider.call("propose-dial", {
    number: "4155550123",
  })) as { proposal: { id: string } };
  jest.advanceTimersByTime(DIAL_PROPOSAL_TTL_MS);
  expect(getPendingDialProposal()).toBeNull();
  await expect(dialPendingProposalFromForeground(expiring.proposal.id)).rejects.toThrow(
    "dial_proposal_missing_or_expired",
  );
  jest.useRealTimers();
});

test("system messaging keeps one bounded normalized draft and cannot remotely compose", async () => {
  (Linking.openURL as jest.Mock).mockClear();
  const provider = new MobileSystemMessagingShim();
  const first = (await provider.call("propose-compose", {
    recipient: "+1 (415) 555-0123",
    body: "Cafe\u0301 says hello 👋\r\nSecond line",
    label: "  Front   desk ",
  })) as {
    delivery: string;
    proposal: { id: string; createdAt: number; expiresAt: number };
  };
  expect(first).toMatchObject({
    delivery: "not-sent",
    proposal: {
      id: expect.any(String),
      createdAt: expect.any(Number),
      expiresAt: expect.any(Number),
    },
  });
  expect(first.proposal).not.toHaveProperty("recipient");
  expect(first.proposal).not.toHaveProperty("body");
  expect(first.proposal).not.toHaveProperty("label");
  expect(getPendingMessageComposeProposal()).toMatchObject({
    id: first.proposal.id,
    recipient: "+14155550123",
    body: "Café says hello 👋\nSecond line",
    label: "Front desk",
  });
  const status = (await provider.call("status", {})) as {
    pendingProposal: Record<string, unknown> | null;
  };
  expect(status.pendingProposal).toEqual(first.proposal);
  expect(status.pendingProposal).not.toHaveProperty("recipient");
  expect(status.pendingProposal).not.toHaveProperty("body");
  expect(status.pendingProposal).not.toHaveProperty("label");
  expect(Linking.openURL).not.toHaveBeenCalled();

  const second = (await provider.call("propose-compose", {
    recipient: "212-555-0199",
    body: "Replacement",
  })) as { proposal: { id: string } };
  expect(second.proposal.id).not.toBe(first.proposal.id);
  expect(getPendingMessageComposeProposal()).toMatchObject({
    id: second.proposal.id,
    recipient: "2125550199",
    body: "Replacement",
    label: "Suggested message",
  });

  await expect(provider.call("compose", { proposalId: second.proposal.id })).rejects.toThrow(
    "user_initiated_operation_required",
  );
  expect(Linking.openURL).not.toHaveBeenCalled();
  dismissPendingMessageComposeProposal(second.proposal.id);
});

test.each([
  [{ recipients: ["+14155550123"], body: "Hello" }, "message_recipients_invalid"],
  [{ recipient: "911", body: "Hello" }, "dial_number_blocked"],
  [{ recipient: "sms:+14155550123", body: "Hello" }, "dial_number_invalid"],
  [{ recipient: "+14155550123;ext=5", body: "Hello" }, "dial_number_invalid"],
  [{ recipient: "+14155550123", body: "" }, "message_body_invalid"],
  [{ recipient: "+14155550123", body: "safe\u0000unsafe" }, "message_body_invalid"],
  [{ recipient: "+14155550123", body: "safe\u202eunsafe" }, "message_body_invalid"],
  [{ recipient: "+14155550123", body: "safe\u2066unsafe" }, "message_body_invalid"],
  [{ recipient: "+14155550123", body: "Hello", label: "name\u200bspoof" }, "message_label_invalid"],
  [
    { recipient: "+14155550123", body: "Hello", attachments: [] },
    "message_attachments_unsupported",
  ],
])(
  "system messaging rejects fanout, unsafe text, URI recipients, and attachments",
  async (args, code) => {
    await expect(new MobileSystemMessagingShim().call("propose-compose", args)).rejects.toThrow(
      code,
    );
  },
);

test("system messaging bounds Unicode by code points and encoded bytes", async () => {
  const provider = new MobileSystemMessagingShim();
  await expect(
    provider.call("propose-compose", {
      recipient: "+14155550123",
      body: "x".repeat(4_001),
    }),
  ).rejects.toThrow("message_body_invalid");
  await expect(
    provider.call("propose-compose", {
      recipient: "+14155550123",
      body: "😀".repeat(3_001),
    }),
  ).rejects.toThrow("message_body_invalid");
  await expect(
    provider.call("propose-compose", {
      recipient: "+14155550123",
      body: "Hello",
      label: "😀".repeat(81),
    }),
  ).rejects.toThrow("message_label_invalid");
  await expect(
    provider.call("propose-compose", {
      recipient: "+14155550123",
      body: "unpaired \ud800",
    }),
  ).rejects.toThrow("message_body_invalid");
});

test("message composer URI uses platform delimiters and percent-encodes the Unicode body", () => {
  const body = "Hi & café\n👋";
  expect(buildSystemMessageComposeUri("+1 (415) 555-0123", body, "ios")).toBe(
    "sms:+14155550123&body=Hi%20%26%20caf%C3%A9%0A%F0%9F%91%8B",
  );
  expect(buildSystemMessageComposeUri("+1 (415) 555-0123", body, "android")).toBe(
    "sms:+14155550123?body=Hi%20%26%20caf%C3%A9%0A%F0%9F%91%8B",
  );
  expect(normalizeMessageBody("family 👨‍👩‍👧‍👦")).toBe("family 👨‍👩‍👧‍👦");
});

test("only the foreground helper opens Messages once and expiry invalidates the proposal", async () => {
  (Linking.openURL as jest.Mock).mockClear();
  const provider = new MobileSystemMessagingShim();
  const result = (await provider.call("propose-compose", {
    recipient: "+44 20 7946 0958",
    body: "Are you available?",
  })) as { proposal: { id: string } };

  const firstOpen = openPendingMessageComposeFromForeground(result.proposal.id);
  await expect(openPendingMessageComposeFromForeground(result.proposal.id)).rejects.toThrow(
    "edge_action_handoff_already_approving",
  );
  await firstOpen;
  expect(Linking.openURL).toHaveBeenCalledTimes(1);
  expect(Linking.openURL).toHaveBeenCalledWith("sms:+442079460958?body=Are%20you%20available%3F");
  expect(getPendingMessageComposeProposal()).toBeNull();

  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-07-24T12:00:00Z"));
  const expiring = (await provider.call("propose-compose", {
    recipient: "4155550123",
    body: "This expires",
  })) as { proposal: { id: string } };
  jest.advanceTimersByTime(MESSAGE_COMPOSE_PROPOSAL_TTL_MS);
  expect(getPendingMessageComposeProposal()).toBeNull();
  await expect(openPendingMessageComposeFromForeground(expiring.proposal.id)).rejects.toThrow(
    "message_compose_proposal_missing_or_expired",
  );
  jest.useRealTimers();
});

test("remote calls cannot open settings or disconnect notification sharing", async () => {
  let localMutationCalls = 0;
  __setNativeModuleForTests(
    nativeMock({
      openNotificationSettings: async () => {
        localMutationCalls += 1;
        return true;
      },
      setNotificationSharingEnabled: async () => {
        localMutationCalls += 1;
        throw new Error("must not be called");
      },
    }),
  );
  const provider = new AndroidNotificationCenterShim();
  await expect(provider.call("authorize", {})).rejects.toThrow("user_initiated_operation_required");
  await expect(provider.call("disconnect", {})).rejects.toThrow(
    "user_initiated_operation_required",
  );
  expect(localMutationCalls).toBe(0);
});

test("location authorization remains a foreground-only provider operation", async () => {
  const provider = new ExpoEmbodimentLocationShim();
  await expect(provider.call("authorize")).rejects.toThrow("user_initiated_operation_required");
  await expect(provider.call("disconnect")).rejects.toThrow("user_initiated_operation_required");
  expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
});

test("current location requires the local sharing toggle and returns normalized coordinates", async () => {
  (Location.getForegroundPermissionsAsync as jest.Mock).mockResolvedValue({
    status: "granted",
    canAskAgain: true,
    granted: true,
    expires: "never",
  });
  (SecureStore.getItemAsync as jest.Mock).mockResolvedValue("1");
  (Location.getCurrentPositionAsync as jest.Mock).mockResolvedValue({
    timestamp: 42,
    coords: {
      latitude: 91,
      longitude: -181,
      accuracy: 12.5,
      altitude: null,
      altitudeAccuracy: Number.NaN,
      heading: 361,
      speed: -1,
    },
  });
  await expect(currentEmbodimentLocation()).resolves.toEqual({
    timestamp: 42,
    latitude: 90,
    longitude: -180,
    accuracyMeters: 12.5,
    headingDegrees: 360,
    speedMetersPerSecond: 0,
  });
  expect(Location.getCurrentPositionAsync).toHaveBeenCalledWith({
    accuracy: Location.Accuracy.Balanced,
  });
});

test("reply requires explicit bounded notification and RemoteInput action identifiers", async () => {
  const replies: Array<[string, string, string]> = [];
  __setNativeModuleForTests(
    nativeMock({
      replyToNotification: async (notificationId, actionId, text) => {
        replies.push([notificationId, actionId, text]);
        return { replied: true };
      },
    }),
  );
  const provider = new AndroidNotificationCenterShim();
  await expect(provider.call("reply", { notificationId: "n1", text: "hello" })).rejects.toThrow(
    "notification_action_id_invalid",
  );
  await expect(
    provider.call("reply", {
      notificationId: "n1",
      actionId: "1",
      text: "x".repeat(4001),
    }),
  ).rejects.toThrow("notification_reply_invalid");
  await provider.call("reply", { notificationId: "n1", actionId: "1", text: "hello" });
  expect(replies).toEqual([["n1", "1", "hello"]]);
});

test("WhatsApp binding package-scopes inline reply and exposes no inbox or silent send", async () => {
  const replies: Array<[string, string, string, string[]]> = [];
  __setNativeModuleForTests(
    nativeMock({
      replyToNotificationForPackages: async (notificationId, actionId, text, packageNames) => {
        replies.push([notificationId, actionId, text, packageNames]);
        return { replied: true };
      },
    }),
  );
  const provider = new AndroidWhatsAppNotificationShim();
  await provider.call("reply", {
    notificationId: "com.whatsapp|message",
    actionId: "0",
    text: "On my way",
  });
  expect(replies).toEqual([
    ["com.whatsapp|message", "0", "On my way", ["com.whatsapp", "com.whatsapp.w4b"]],
  ]);
  await expect(provider.call("share", {})).rejects.toThrow(
    "unsupported_whatsapp_notification_operation:share",
  );
  await expect(provider.call("threads", {})).rejects.toThrow(
    "unsupported_whatsapp_notification_operation:threads",
  );
  await expect(provider.call("send", {})).rejects.toThrow(
    "unsupported_whatsapp_notification_operation:send",
  );
});

test("WhatsApp message events include only consumer and Business notification packages", () => {
  const listeners = new Map<string, (value: unknown) => void>();
  let removed = false;
  __setNativeModuleForTests(
    nativeMock({
      addListener: (name, listener) => {
        listeners.set(name, listener);
        return { remove: () => void (removed = true) };
      },
    }),
  );
  const emitted: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const unsubscribe = new AndroidWhatsAppNotificationShim().subscribe((event) =>
    emitted.push(event),
  );
  const event = (packageName: string, id: string) => ({
    observedAt: 100,
    notification: { id, packageName, postedAt: 90, title: "A message" },
  });
  listeners.get("onNotificationPosted")?.(event("com.example.chat", "other"));
  listeners.get("onNotificationPosted")?.(event("com.whatsapp", "consumer"));
  listeners.get("onNotificationPosted")?.(event("com.whatsapp.w4b", "business"));
  expect(
    emitted.map(({ event: eventId, payload }) => [
      eventId,
      (payload.notification as { id?: string }).id,
    ]),
  ).toEqual([
    ["message-received", "consumer"],
    ["message-received", "business"],
  ]);
  unsubscribe();
  expect(removed).toBe(true);
});

test("notification normalization is deterministic, bounded, and drops invalid records", async () => {
  const long = `  ${"private ".repeat(700)} `;
  expect(
    normalizeNotification({
      id: "n1",
      packageName: "com.example.chat",
      postedAt: Number.NaN,
      title: "  Alice\n Smith ",
      text: long,
      canOpen: 1,
      canDismiss: true,
      replyActions: [
        {
          id: "10",
          title: " Answer ",
          allowsFreeForm: true,
          choices: ["Yes", "No", "Yes"],
        },
        { id: "2", title: "Reply", choices: [] },
        { title: "invalid" },
      ],
    }),
  ).toEqual({
    id: "n1",
    packageName: "com.example.chat",
    appLabel: "com.example.chat",
    postedAt: 0,
    title: "Alice Smith",
    text: expect.stringMatching(/^private/),
    isGroupSummary: false,
    canOpen: false,
    canDismiss: true,
    replyActions: [
      { id: "2", title: "Reply", allowsFreeForm: false, choices: [] },
      {
        id: "10",
        title: "Answer",
        allowsFreeForm: true,
        choices: ["No", "Yes"],
      },
    ],
  });
  expect(normalizeNotification({ id: "n1" })).toBeNull();
  expect(normalizeNotification({ packageName: "com.example" })).toBeNull();
});

test("list clamps the request, sorts identically, and limits results after normalization", async () => {
  let nativeLimit = 0;
  __setNativeModuleForTests(
    nativeMock({
      listNotifications: async (limit) => {
        nativeLimit = limit;
        return [
          { id: "b", packageName: "b.app", postedAt: 5 },
          { id: "invalid" },
          { id: "a", packageName: "a.app", postedAt: 5 },
          { id: "new", packageName: "new.app", postedAt: 10 },
        ];
      },
    }),
  );
  const result = (await new AndroidNotificationCenterShim().call("list", {
    limit: 9999,
  })) as Array<{ id: string }>;
  expect(nativeLimit).toBe(100);
  expect(result.map(({ id }) => id)).toEqual(["new", "a", "b"]);
});

test("native posted, removed, and ranking events are normalized and unsubscribed", () => {
  const listeners = new Map<string, (value: unknown) => void>();
  const removed: string[] = [];
  __setNativeModuleForTests(
    nativeMock({
      addListener: (name, listener) => {
        listeners.set(name, listener);
        return { remove: () => removed.push(name) };
      },
    }),
  );
  const emitted: Array<{
    event: string;
    payload: Record<string, unknown>;
    id?: string;
  }> = [];
  const provider = new AndroidNotificationCenterShim();
  const unsubscribe = provider.subscribe((event) => emitted.push(event));

  listeners.get("onNotificationPosted")?.({
    observedAt: 100,
    notification: {
      id: "message",
      packageName: "com.example.chat",
      postedAt: 90,
      title: " Alice\n ",
      replyActions: [{ id: "0", title: "Reply", allowsFreeForm: true }],
    },
  });
  listeners.get("onNotificationRemoved")?.({
    observedAt: 110,
    reason: 2.8,
    notification: {
      id: "message",
      packageName: "com.example.chat",
      postedAt: 90,
    },
  });
  listeners.get("onNotificationRankingChanged")?.({
    observedAt: 120,
    notificationIds: Array.from({ length: 120 }, (_, index) => `n${index}`),
  });

  expect(emitted.map(({ event }) => event)).toEqual(["posted", "removed", "ranking-changed"]);
  expect(emitted[0]).toMatchObject({
    id: "posted:message:90",
    payload: { notification: { id: "message", title: "Alice" } },
  });
  expect(emitted[1]).toMatchObject({
    payload: { notification: { id: "message" }, reason: 2 },
  });
  expect((emitted[2]?.payload.notificationIds as string[] | undefined)?.length).toBe(100);

  unsubscribe();
  expect(removed.sort()).toEqual([
    "onNotificationPosted",
    "onNotificationRankingChanged",
    "onNotificationRemoved",
  ]);
});

test("contacts picker remains foreground-only and contact results are deterministically bounded", async () => {
  let pickerCalls = 0;
  __setNativeModuleForTests(
    nativeMock({
      pickContacts: async () => {
        pickerCalls += 1;
        return [];
      },
      searchContacts: async () => [
        {
          id: "2",
          displayName: " Zoe\n Person ",
          phoneNumbers: [{ label: " mobile ", value: " +1 555 0102 " }],
          emailAddresses: [],
        },
        {
          id: "1",
          displayName: "Alice",
          phoneNumbers: [],
          emailAddresses: [{ value: "alice@example.com" }],
        },
        { displayName: "invalid" },
      ],
    }),
  );
  const provider = new AndroidContactsShim();
  await expect(provider.call("pick", {})).rejects.toThrow("user_initiated_operation_required");
  expect(pickerCalls).toBe(0);
  await expect(provider.call("search", { query: "", limit: 50 })).resolves.toEqual([
    {
      id: "1",
      displayName: "Alice",
      phoneNumbers: [],
      emailAddresses: [{ value: "alice@example.com" }],
    },
    {
      id: "2",
      displayName: "Zoe Person",
      phoneNumbers: [{ label: "mobile", value: "+1 555 0102" }],
      emailAddresses: [],
    },
  ]);
  expect(normalizeContact({ id: "x".repeat(513) })).toBeNull();
});

test("Android calendar exposes events only and bounds schedule queries to 366 days", async () => {
  let range: [number, number, number] | null = null;
  __setNativeModuleForTests(
    nativeMock({
      queryCalendar: async (from, to, limit) => {
        range = [from, to, limit];
        return { from, to, events: [], reminders: [], remindersSupported: false };
      },
    }),
  );
  const provider = new AndroidCalendarProviderShim();
  await provider.call("query", {
    from: 0,
    to: 1000 * 24 * 60 * 60 * 1000,
    limit: 999,
  });
  expect(range).toEqual([0, 366 * 24 * 60 * 60 * 1000, 100]);
  await expect(provider.call("reminder", {})).rejects.toThrow(
    "unsupported_android_calendar_operation:reminder",
  );
  await expect(provider.call("respond", { eventId: "1", response: "accept" })).rejects.toThrow(
    "unsupported_android_calendar_operation:respond",
  );
});

test("personal-data change events carry no unbounded native payload", () => {
  const listeners = new Map<string, (value: unknown) => void>();
  __setNativeModuleForTests(
    nativeMock({
      addListener: (name, listener) => {
        listeners.set(name, listener);
        return { remove: () => listeners.delete(name) };
      },
    }),
  );
  const emitted: unknown[] = [];
  const offContacts = new AndroidContactsShim().subscribe((event) => emitted.push(event));
  const offCalendar = new AndroidCalendarProviderShim().subscribe((event) => emitted.push(event));
  listeners.get("onContactsChanged")?.({ observedAt: 10, ignored: "x".repeat(10_000) });
  listeners.get("onCalendarStoreChanged")?.({ observedAt: 20, ignored: { arbitrary: true } });
  expect(emitted).toEqual([
    { event: "contacts-changed", payload: {}, observedAt: 10 },
    { event: "store-changed", payload: {}, observedAt: 20 },
  ]);
  offContacts();
  offCalendar();
  expect(listeners.size).toBe(0);
});
