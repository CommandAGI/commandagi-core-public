jest.mock(
  "react-native-web",
  () => ({
    Platform: { OS: "android" },
  }),
  { virtual: true },
);
jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "android" }), { virtual: true });
jest.mock(
  "react-native-web/dist/exports/Share",
  () => ({
    share: jest.fn(async () => ({
      action: "dismissedAction",
      activityType: "private",
    })),
  }),
  { virtual: true },
);

import { Share } from "react-native";
import {
  MobileShareSheetShim,
  SHARE_PROPOSAL_TTL_MS,
  WhatsAppConsumerMobileShareSheetShim,
  buildMobileShareContent,
  dismissPendingShareProposal,
  getPendingShareProposal,
  makeMobileShareEdgeIntegrations,
  normalizeShareText,
  normalizeShareUrl,
  openPendingShareFromForeground,
} from "./share";

const share = Share.share as jest.Mock;

afterEach(() => {
  const proposal = getPendingShareProposal();
  if (proposal) dismissPendingShareProposal(proposal.id);
  share.mockReset();
  share.mockResolvedValue({ action: "dismissedAction", activityType: "private" });
  jest.useRealTimers();
});

test("registers the exact mobile share-sheet identity and bounded status", async () => {
  const provider = new MobileShareSheetShim();
  expect(await provider.available()).toBe(true);
  expect(makeMobileShareEdgeIntegrations().map(({ id, shim }) => [id, shim])).toEqual([
    ["clipboard-share", "clipboard-share/mobile-share-sheet"],
    ["whatsapp-consumer", "whatsapp/mobile-share-sheet"],
  ]);
  expect(await provider.call("status", {})).toEqual({
    provider: "mobile-share-sheet",
    platformSupported: true,
    shareSheetAvailable: true,
    shareMode: "foreground-user-handoff",
    destinationMode: "owner-selects-in-system-sheet",
    filesSupported: false,
    targetedDestinationSupported: false,
    pendingProposal: null,
  });
  await expect(provider.call("status", { destination: "whatsapp" })).rejects.toThrow(
    "share_status_payload_unsupported",
  );
  await expect(provider.call("unknown", {})).rejects.toThrow(
    "unsupported_clipboard_share_operation:unknown",
  );
});

test("WhatsApp binding stages the same generic sheet without targeting or claiming WhatsApp", async () => {
  const provider = new WhatsAppConsumerMobileShareSheetShim();
  expect(await provider.available()).toBe(true);
  expect([provider.id, provider.shim]).toEqual([
    "whatsapp-consumer",
    "whatsapp/mobile-share-sheet",
  ]);
  expect(await provider.call("status", {})).toEqual({
    provider: "mobile-share-sheet",
    platformSupported: true,
    shareSheetAvailable: true,
    shareMode: "foreground-user-handoff",
    destinationMode: "owner-selects-in-system-sheet",
    filesSupported: false,
    targetedDestinationSupported: false,
    pendingProposal: null,
  });

  const response = (await provider.call("propose-share", {
    text: "Meet me at 6",
    url: "https://example.com/plan",
    title: "Plans",
  })) as { state: string; proposal: Record<string, unknown> };
  expect(response).toEqual({
    state: "pending-user-confirmation",
    proposal: {
      id: expect.any(String),
      createdAt: expect.any(Number),
      expiresAt: expect.any(Number),
    },
  });
  expect(response.proposal).not.toHaveProperty("text");
  expect(response.proposal).not.toHaveProperty("url");
  expect(response.proposal).not.toHaveProperty("title");
  expect(response.proposal).not.toHaveProperty("destination");
  expect(response.proposal).not.toHaveProperty("recipient");
  expect(response.proposal).not.toHaveProperty("sent");
  expect(getPendingShareProposal()).toMatchObject({
    integration: "whatsapp-consumer",
    id: response.proposal.id,
    title: "Plans",
    text: "Meet me at 6",
    url: "https://example.com/plan",
  });
  expect(await provider.call("status", {})).toMatchObject({
    pendingProposal: response.proposal,
  });
  expect(await new MobileShareSheetShim().call("status", {})).toMatchObject({
    pendingProposal: null,
  });
  expect(share).not.toHaveBeenCalled();

  await expect(provider.call("share", { proposalId: response.proposal.id })).rejects.toThrow(
    "user_initiated_operation_required",
  );
  expect(share).not.toHaveBeenCalled();
  await expect(provider.call("unknown", {})).rejects.toThrow(
    "unsupported_whatsapp_mobile_share_operation:unknown",
  );
});

test("WhatsApp proposal accepts only the closed destination-neutral payload schema", async () => {
  const provider = new WhatsAppConsumerMobileShareSheetShim();
  for (const args of [
    { text: "Hello", destination: "whatsapp" },
    { text: "Hello", packageName: "com.whatsapp" },
    { text: "Hello", activityType: "net.whatsapp.WhatsApp" },
    { text: "Hello", recipient: "+15555550100" },
    { text: "Hello", threadId: "private-thread" },
    { text: "Hello", files: ["private.jpg"] },
  ]) {
    await expect(provider.call("propose-share", args)).rejects.toThrow("share_payload_unsupported");
  }
  expect(share).not.toHaveBeenCalled();
});

test("foreground approval opens the generic sheet once and exposes no selection result", async () => {
  share.mockResolvedValue({
    action: "sharedAction",
    activityType: "com.whatsapp.private-selection",
  });
  const provider = new WhatsAppConsumerMobileShareSheetShim();
  const response = (await provider.call("propose-share", {
    text: "Destination stays private",
  })) as { proposal: { id: string } };

  await expect(openPendingShareFromForeground(response.proposal.id)).resolves.toBeUndefined();
  expect(share).toHaveBeenCalledTimes(1);
  expect(share).toHaveBeenCalledWith({
    message: "Destination stays private",
    title: "Suggested share",
  });
  expect(getPendingShareProposal()).toBeNull();
  expect(await provider.call("status", {})).toMatchObject({ pendingProposal: null });
});

test("remote propose stages one normalized local draft and returns metadata only", async () => {
  const provider = new MobileShareSheetShim();
  const first = (await provider.call("propose-share", {
    text: "Cafe\u0301 update\r\nSecond line",
    url: "HTTPS://Example.COM:443/path?q=1",
    title: "  Weekly   update ",
  })) as { state: string; proposal: Record<string, unknown> };

  expect(first).toEqual({
    state: "pending-user-confirmation",
    proposal: {
      id: expect.any(String),
      createdAt: expect.any(Number),
      expiresAt: expect.any(Number),
    },
  });
  expect(first.proposal).not.toHaveProperty("text");
  expect(first.proposal).not.toHaveProperty("url");
  expect(first.proposal).not.toHaveProperty("title");
  expect(getPendingShareProposal()).toMatchObject({
    id: first.proposal.id,
    title: "Weekly update",
    text: "Café update\nSecond line",
    url: "https://example.com/path?q=1",
  });
  const status = (await provider.call("status", {})) as {
    pendingProposal: Record<string, unknown> | null;
  };
  expect(status.pendingProposal).toEqual(first.proposal);
  expect(status.pendingProposal).not.toHaveProperty("text");
  expect(status.pendingProposal).not.toHaveProperty("url");
  expect(status.pendingProposal).not.toHaveProperty("title");

  const second = (await provider.call("propose-share", {
    text: "Replacement",
  })) as { proposal: { id: string } };
  expect(second.proposal.id).not.toBe(first.proposal.id);
  expect(getPendingShareProposal()).toMatchObject({
    id: second.proposal.id,
    title: "Suggested share",
    text: "Replacement",
  });
  expect(share).not.toHaveBeenCalled();

  await expect(provider.call("share", { proposalId: second.proposal.id })).rejects.toThrow(
    "user_initiated_operation_required",
  );
  expect(share).not.toHaveBeenCalled();
});

test.each([
  [{ text: "" }, "share_text_invalid"],
  [{ text: "safe\u0000unsafe" }, "share_text_invalid"],
  [{ text: "safe\u202eunsafe" }, "share_text_invalid"],
  [{ text: "Hello", url: "javascript:alert(1)" }, "share_url_invalid"],
  [{ text: "Hello", url: "file:///private/file" }, "share_url_invalid"],
  [{ text: "Hello", url: "https://user:pass@example.com" }, "share_url_invalid"],
  [{ text: "Hello", url: "https://example.com/path#private" }, "share_url_invalid"],
  [{ text: "Hello", url: "https://example.com/#" }, "share_url_invalid"],
  [{ text: "Hello", url: " https://example.com/" }, "share_url_invalid"],
  [{ text: "Hello", urls: ["https://example.com"] }, "share_payload_unsupported"],
  [{ text: "Hello", files: [] }, "share_payload_unsupported"],
  [{ text: "Hello", attachments: [] }, "share_payload_unsupported"],
  [{ text: "Hello", recipients: ["someone"] }, "share_payload_unsupported"],
  [{ text: "Hello", destination: "whatsapp" }, "share_payload_unsupported"],
  [{ text: "Hello", activityType: "com.example.private" }, "share_payload_unsupported"],
  [{ text: "Hello", packageName: "com.whatsapp" }, "share_payload_unsupported"],
  [{ text: "Hello", html: "<b>private</b>" }, "share_payload_unsupported"],
  [{ text: "Hello", body: "alternate body" }, "share_payload_unsupported"],
  [{ text: "Hello", secret: "hidden" }, "share_payload_unsupported"],
])("rejects unsafe, file, fanout, and destination-directed payload %#", async (args, code) => {
  await expect(new MobileShareSheetShim().call("propose-share", args)).rejects.toThrow(code);
  expect(share).not.toHaveBeenCalled();
});

test("bounds text, title, URL, and malformed Unicode", async () => {
  const provider = new MobileShareSheetShim();
  await expect(provider.call("propose-share", { text: "x".repeat(4_001) })).rejects.toThrow(
    "share_text_invalid",
  );
  await expect(provider.call("propose-share", { text: "😀".repeat(3_001) })).rejects.toThrow(
    "share_text_invalid",
  );
  await expect(
    provider.call("propose-share", { text: "Hello", title: "😀".repeat(81) }),
  ).rejects.toThrow("share_title_invalid");
  await expect(
    provider.call("propose-share", {
      text: "Hello",
      url: `https://example.com/${"x".repeat(2_100)}`,
    }),
  ).rejects.toThrow("share_url_invalid");
  expect(() => normalizeShareText("unpaired \ud800")).toThrow("share_text_invalid");
});

test("normalizes the one allowed URI and builds destination-neutral share content", () => {
  expect(normalizeShareUrl("http://EXAMPLE.com:80/a%20b?q=c")).toBe("http://example.com/a%20b?q=c");
  expect(
    buildMobileShareContent({
      text: "Café",
      url: "https://Example.com/read",
      title: "  Read   this ",
    }),
  ).toEqual({
    message: "Café\n\nhttps://example.com/read",
    title: "Read this",
  });
});

test("only the foreground helper opens one share sheet and discards its destination result", async () => {
  let resolveShare!: (result: { action: string; activityType: string }) => void;
  share.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveShare = resolve;
      }),
  );
  const result = (await new MobileShareSheetShim().call("propose-share", {
    text: "Review this",
    url: "https://example.com/item",
    title: "Item",
  })) as { proposal: { id: string } };

  const opening = openPendingShareFromForeground(result.proposal.id);
  await expect(openPendingShareFromForeground(result.proposal.id)).rejects.toThrow(
    "edge_action_handoff_already_approving",
  );
  expect(share).toHaveBeenCalledTimes(1);
  expect(share).toHaveBeenCalledWith({
    message: "Review this\n\nhttps://example.com/item",
    title: "Item",
  });
  resolveShare({ action: "sharedAction", activityType: "com.private.destination" });
  await expect(opening).resolves.toBeUndefined();
  expect(getPendingShareProposal()).toBeNull();
});

test("share proposal expires after five minutes and cannot be opened", async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-07-24T12:00:00Z"));
  const result = (await new MobileShareSheetShim().call("propose-share", {
    text: "This expires",
  })) as { proposal: { id: string } };

  jest.advanceTimersByTime(SHARE_PROPOSAL_TTL_MS);
  expect(getPendingShareProposal()).toBeNull();
  await expect(openPendingShareFromForeground(result.proposal.id)).rejects.toThrow(
    "share_proposal_missing_or_expired",
  );
  expect(share).not.toHaveBeenCalled();
});
