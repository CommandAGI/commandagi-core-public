/**
 * CommandAGI Companion — Manifest V3 browser-edge service worker.
 *
 * The browser binding speaks one generic request protocol over native messaging:
 * `{id, method, params}` → `{id, result|error}`. Every non-core operation maps to an independently
 * revocable Chromium permission in capabilities.js. Site content additionally requires activeTab
 * or an explicit optional host grant.
 *
 * There is deliberately no cloud transport here. The browser can only reach `com.commandagi.host`;
 * that native host relays through a user-private loopback socket to the running background service.
 */

importScripts("capabilities.js", "user-notifications.js");

const HOST = "com.commandagi.host";
const contract = globalThis.CommandAgiBrowserCapabilities;
const userNotifications = globalThis.CommandAgiUserNotifications.createController({
  chrome,
  iconUrl: chrome.runtime.getURL("icon-192.png"),
  emit(event, payload, eventId) {
    emitEdgeEvent(event, payload, eventId, "user-notifications");
  },
});
const MAX_CLIPBOARD_CODE_POINTS = 4000;
const MAX_CLIPBOARD_UTF8_BYTES = 12288;
const CLIPBOARD_SELECTION_TTL_MS = 5 * 60_000;
const CLIPBOARD_GRANT_ID = /^clipboard-grant-[a-f0-9]{32}$/u;
const DANGEROUS_CLIPBOARD_CONTROLS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
let port = null;
let backoffMs = 1000;
let reconnectTimer = null;
let pendingClipboardGrant = null;
let pendingClipboardGrantTimer = null;

function connect() {
  if (port) return;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch {
    scheduleReconnect();
    return;
  }
  backoffMs = 1000;
  port.onMessage.addListener((message) => void handleNative(message));
  port.onDisconnect.addListener(() => {
    port = null;
    void userNotifications.transportDisconnected();
    scheduleReconnect();
  });
  try {
    port.postMessage({
      hello: "commandagi-companion",
      version: chrome.runtime.getManifest().version,
      binding: "chromium-native-messaging",
    });
  } catch {
    port = null;
    void userNotifications.transportDisconnected();
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (reconnectTimer != null) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, backoffMs);
  backoffMs = Math.min(backoffMs * 2, 60_000);
}

chrome.runtime.onStartup?.addListener(connect);
chrome.runtime.onInstalled.addListener(() => {
  connect();
  void userNotifications.initialize();
});
chrome.alarms.create("cagi-keepalive", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => {
  if (!port) connect();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return undefined;
  if (
    message?.type === "cagi.whatsapp.message" &&
    sender.tab?.id != null &&
    /^https:\/\/web\.whatsapp\.com\//.test(sender.tab.url || "")
  ) {
    const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
    emitEdgeEvent(
      "message-received",
      {
        tabId: sender.tab.id,
        thread: String(payload.thread || "").slice(0, 256),
        preview: String(payload.preview || "").slice(0, 500),
        unread: Math.min(9999, Math.max(1, Number(payload.unread || 1))),
        source: "visible-unread-indicator",
      },
      `whatsapp:${sender.tab.id}:${String(payload.thread || "").slice(0, 128)}:${Date.now()}`,
      "whatsapp-consumer",
    );
    sendResponse({ accepted: true });
    return undefined;
  }
  if (message?.type === "cagi.clipboard.selectLocal") {
    if (!isPopupSender(sender)) {
      sendResponse({ error: "clipboard_local_action_required" });
      return undefined;
    }
    void selectClipboardFromPopup(message).then(
      (grant) => sendResponse({ grant }),
      (cause) => sendResponse({ error: errorMessage(cause) }),
    );
    return true;
  }
  if (message?.type === "cagi.clipboard.status") {
    if (!isPopupSender(sender)) return undefined;
    void clipboardStatus().then(sendResponse, (cause) =>
      sendResponse({ error: errorMessage(cause) }),
    );
    return true;
  }
  if (message?.type === "cagi.provider.status") {
    void providerStatus().then(sendResponse, (cause) =>
      sendResponse({ error: errorMessage(cause) }),
    );
    return true;
  }
  if (message?.type === "cagi.userNotifications.status") {
    if (!isPopupSender(sender)) return undefined;
    void userNotifications
      .status()
      .then(sendResponse, (cause) => sendResponse({ error: errorMessage(cause) }));
    return true;
  }
  if (message?.type === "cagi.userNotifications.configure") {
    if (!isPopupSender(sender)) {
      sendResponse({ error: "notification_local_action_required" });
      return undefined;
    }
    void userNotifications
      .configure(message.policy)
      .then(sendResponse, (cause) => sendResponse({ error: errorMessage(cause) }));
    return true;
  }
  if (message?.type === "cagi.provider.disconnect") {
    void disconnectAll().then(sendResponse, (cause) =>
      sendResponse({ error: errorMessage(cause) }),
    );
    return true;
  }
  return undefined;
});

function isPopupSender(sender) {
  return (
    sender.id === chrome.runtime.id &&
    sender.tab == null &&
    sender.url === chrome.runtime.getURL("popup.html")
  );
}

function emitEdgeEvent(event, payload, eventId, integration = "browser-context") {
  try {
    port?.postMessage({
      type: "edge-event",
      integration,
      event,
      payload,
      observedAt: Date.now(),
      eventId,
    });
  } catch {
    /* Event loss is preferable to buffering private browser state after the daemon disconnects. */
  }
}

chrome.tabs.onCreated.addListener((tab) => {
  void chrome.permissions.contains({ permissions: ["tabs"] }).then((granted) => {
    if (granted)
      emitEdgeEvent(
        "tab-changed",
        { change: "created", tab: tabRecord(tab) },
        `tab-created:${tab.id}`,
      );
  });
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  void chrome.permissions.contains({ permissions: ["tabs"] }).then((granted) => {
    if (!granted) return;
    emitEdgeEvent(
      "tab-changed",
      {
        change: "updated",
        tabId,
        windowId: tab.windowId,
        status: changeInfo.status,
        url: /^https?:/.test(changeInfo.url || "") ? changeInfo.url : undefined,
        title: typeof changeInfo.title === "string" ? changeInfo.title.slice(0, 2048) : undefined,
      },
      `tab-updated:${tabId}:${Date.now()}`,
    );
  });
  if (
    changeInfo.status === "complete" &&
    /^https:\/\/web\.whatsapp\.com\//.test(tab.url || changeInfo.url || "")
  ) {
    void installWhatsAppObserver(tabId);
  }
});
chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  void chrome.permissions.contains({ permissions: ["tabs"] }).then((granted) => {
    if (granted) {
      emitEdgeEvent(
        "tab-changed",
        {
          change: "removed",
          tabId,
          windowId: removeInfo.windowId,
          windowClosing: removeInfo.isWindowClosing,
        },
        `tab-removed:${tabId}`,
      );
    }
  });
});
chrome.tabs.onActivated.addListener((activeInfo) => {
  void chrome.permissions.contains({ permissions: ["tabs"] }).then((granted) => {
    if (granted) {
      emitEdgeEvent(
        "tab-changed",
        { change: "activated", tabId: activeInfo.tabId, windowId: activeInfo.windowId },
        `tab-activated:${activeInfo.windowId}:${activeInfo.tabId}:${Date.now()}`,
      );
    }
  });
});
chrome.downloads.onChanged.addListener((delta) => {
  void chrome.permissions.contains({ permissions: ["downloads"] }).then((granted) => {
    if (!granted) return;
    emitEdgeEvent(
      "download-changed",
      {
        downloadId: delta.id,
        state: delta.state?.current,
        paused: delta.paused?.current,
        danger: delta.danger?.current,
        error: delta.error?.current,
        exists: delta.exists?.current,
      },
      `download:${delta.id}:${Date.now()}`,
    );
  });
});
chrome.permissions.onAdded.addListener((permissions) => {
  if ((permissions.origins || []).some((origin) => origin === "https://web.whatsapp.com/*")) {
    void findWhatsAppTabs().then((tabs) =>
      Promise.all(tabs.map((tab) => installWhatsAppObserver(tab.id))),
    );
  }
});
chrome.permissions.onRemoved.addListener((permissions) => {
  if ((permissions.permissions || []).includes("clipboardRead")) clearClipboardGrant();
  if ((permissions.permissions || []).includes("notifications")) {
    void userNotifications.permissionRevoked();
  }
});

connect();
void userNotifications.initialize();

function reply(message) {
  try {
    port?.postMessage(message);
  } catch {
    /* The port died between handling and reply; reconnect will re-establish it. */
  }
}

async function handleNative(request) {
  if (!request || typeof request !== "object" || typeof request.id !== "number") return;
  const { id, method, params = {} } = request;
  try {
    const result = await dispatch(method, params);
    reply({ id, result });
  } catch (cause) {
    reply({ id, error: errorMessage(cause) });
  }
}

function errorMessage(cause) {
  return String((cause && cause.message) || cause);
}

async function providerStatus() {
  const granted = await chrome.permissions.getAll();
  return {
    id: "browser.chromium",
    connected: Boolean(port),
    transport: "native-messaging",
    intelligenceLocation: "cloud",
    executionLocation: "edge",
    consentAuthority: "browser",
    permissions: granted.permissions || [],
    origins: granted.origins || [],
    capabilities: contract.publicCatalog(),
    pageAccess: "active-tab-or-explicit-http-origin",
    credentialBoundary: "no-cookie-password-or-browser-storage-apis",
  };
}

async function disconnectAll() {
  clearClipboardGrant();
  await userNotifications.reset();
  const granted = await chrome.permissions.getAll();
  const permissions = (granted.permissions || []).filter((permission) =>
    contract.OPTIONAL_PERMISSIONS.includes(permission),
  );
  const origins = granted.origins || [];
  if (permissions.length || origins.length)
    await chrome.permissions.remove({ permissions, origins });
  return providerStatus();
}

async function assertPermission(method) {
  if (method === "notifications.status" || method === "notifications.disconnect") return;
  const capability = contract.capabilityForMethod(method);
  if (!capability) return;
  const spec = contract.CAPABILITIES[capability];
  const required = spec.permissions;
  const requiredOrigins = spec.origins || [];
  if (required.length === 0 && requiredOrigins.length === 0) return;
  const granted = await chrome.permissions.contains({
    permissions: [...required],
    origins: [...requiredOrigins],
  });
  if (!granted) {
    throw new Error(
      `browser capability '${capability}' is not authorized; grant it from the CommandAGI toolbar popup`,
    );
  }
}

function requireConfirmation(method, params) {
  if (contract.DESTRUCTIVE_METHODS.has(method) && params.confirmed !== true) {
    throw new Error(`operation '${method}' requires confirmed:true`);
  }
}

function positiveInteger(value, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0)
    throw new Error(`${name} must be a non-negative integer`);
  return number;
}

function boundedString(value, name, cap) {
  const text = String(value ?? "");
  if (text.length > cap) throw new Error(`${name} exceeds ${cap} characters`);
  return text;
}

function exactKeys(value, allowed, error) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  ) {
    throw new Error(error);
  }
}

function clipboardUtf8Length(value) {
  let length = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint == null || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return Infinity;
    if (codePoint <= 0x7f) length += 1;
    else if (codePoint <= 0x7ff) length += 2;
    else if (codePoint <= 0xffff) length += 3;
    else length += 4;
  }
  return length;
}

function normalizeClipboardText(value) {
  if (typeof value !== "string") throw new Error("clipboard_text_invalid");
  const text = value.replace(/\r\n?/gu, "\n").normalize("NFC");
  if (
    !text.trim() ||
    DANGEROUS_CLIPBOARD_CONTROLS.test(text) ||
    Array.from(text).length > MAX_CLIPBOARD_CODE_POINTS ||
    clipboardUtf8Length(text) > MAX_CLIPBOARD_UTF8_BYTES
  ) {
    throw new Error("clipboard_text_invalid");
  }
  return text;
}

function clipboardGrantMetadata(grant = currentClipboardGrant()) {
  if (!grant) return null;
  return {
    grantId: grant.grantId,
    createdAt: grant.createdAt,
    expiresAt: grant.expiresAt,
    mediaType: "text/plain",
    codePoints: grant.codePoints,
    utf8Bytes: grant.utf8Bytes,
  };
}

function currentClipboardGrant() {
  if (pendingClipboardGrant && pendingClipboardGrant.expiresAt <= Date.now()) {
    clearClipboardGrant();
  }
  return pendingClipboardGrant;
}

function clearClipboardGrant(expectedGrantId) {
  if (expectedGrantId !== undefined && pendingClipboardGrant?.grantId !== expectedGrantId) {
    return false;
  }
  if (pendingClipboardGrant) pendingClipboardGrant.text = "";
  pendingClipboardGrant = null;
  if (pendingClipboardGrantTimer != null) clearTimeout(pendingClipboardGrantTimer);
  pendingClipboardGrantTimer = null;
  return true;
}

function mintClipboardGrantId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `clipboard-grant-${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

async function clipboardStatus() {
  const [clipboardReadGranted, clipboardWriteGranted] = await Promise.all([
    chrome.permissions.contains({ permissions: ["clipboardRead"] }),
    chrome.permissions.contains({ permissions: ["clipboardWrite"] }),
  ]);
  if (!clipboardReadGranted) clearClipboardGrant();
  return {
    provider: "chromium-offscreen-clipboard",
    clipboardReadGranted,
    clipboardWriteGranted,
    pendingGrant: clipboardGrantMetadata(),
  };
}

async function selectClipboardFromPopup(message) {
  exactKeys(message, ["type"], "clipboard_payload_unsupported");
  const clipboardReadGranted = await chrome.permissions.contains({
    permissions: ["clipboardRead"],
  });
  if (!clipboardReadGranted) throw new Error("clipboard_read_permission_required");
  const text = normalizeClipboardText(await clipboard("read"));
  if (
    !(await chrome.permissions.contains({
      permissions: ["clipboardRead"],
    }))
  ) {
    throw new Error("clipboard_read_permission_required");
  }
  clearClipboardGrant();
  const createdAt = Date.now();
  const grantId = mintClipboardGrantId();
  pendingClipboardGrant = {
    grantId,
    createdAt,
    expiresAt: createdAt + CLIPBOARD_SELECTION_TTL_MS,
    codePoints: Array.from(text).length,
    utf8Bytes: clipboardUtf8Length(text),
    text,
  };
  pendingClipboardGrantTimer = setTimeout(
    () => clearClipboardGrant(grantId),
    CLIPBOARD_SELECTION_TTL_MS,
  );
  const metadata = clipboardGrantMetadata(pendingClipboardGrant);
  emitEdgeEvent(
    "clipboard-selection-ready",
    { grant: metadata },
    `clipboard-selection-ready:${grantId}`,
    "clipboard-share",
  );
  return metadata;
}

function consumeClipboardSelection(params) {
  exactKeys(params, ["grantId"], "clipboard_payload_unsupported");
  if (typeof params.grantId !== "string" || !CLIPBOARD_GRANT_ID.test(params.grantId)) {
    throw new Error("clipboard_grant_id_invalid");
  }
  const grant = currentClipboardGrant();
  if (!grant || grant.grantId !== params.grantId) {
    throw new Error("clipboard_grant_missing_or_expired");
  }
  const result = { ...clipboardGrantMetadata(grant), text: grant.text };
  clearClipboardGrant(grant.grantId);
  return result;
}

function safeWebUrl(value, name = "url") {
  const raw = boundedString(value, name, 8192);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an absolute HTTP(S) URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must use HTTP or HTTPS`);
  }
  return url.href;
}

async function dispatch(method, params = {}) {
  if (typeof method !== "string") throw new Error("method must be a string");
  await assertPermission(method);
  requireConfirmation(method, params);

  switch (method) {
    case "ping":
      return "pong";
    case "provider.status":
      return providerStatus();
    case "provider.capabilities":
      return contract.publicCatalog();
    case "provider.authorize": {
      const plan = contract.permissionPlan(params.capabilities || [], params.origins || []);
      const granted = await chrome.permissions.contains(plan);
      return {
        granted,
        plan,
        requiresUserGesture: !granted,
        instruction: granted
          ? undefined
          : "Open the CommandAGI toolbar popup to grant these permissions.",
      };
    }
    case "provider.disconnect":
      return disconnectAll();

    case "notifications.status":
      exactKeys(params, [], "notification_payload_unsupported");
      return userNotifications.status();
    case "notifications.show":
      return userNotifications.show(params);
    case "notifications.active":
      exactKeys(params, [], "notification_payload_unsupported");
      return userNotifications.active();
    case "notifications.close":
      return userNotifications.close(params);
    case "notifications.disconnect":
      exactKeys(params, [], "notification_payload_unsupported");
      return userNotifications.disconnect();

    case "tabs.current": {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab ? tabRecord(tab) : null;
    }
    case "tabs.list": {
      const tabs = await chrome.tabs.query(params.query || {});
      return tabs.filter((tab) => tab.id != null).map(tabRecord);
    }
    case "tabs.get":
      return tabRecord(await chrome.tabs.get(positiveInteger(params.tabId, "tabId")));
    case "tabs.create": {
      const tab = await chrome.tabs.create({
        url: params.url == null ? undefined : safeWebUrl(params.url),
        active: params.active == null ? undefined : Boolean(params.active),
        windowId:
          params.windowId == null ? undefined : positiveInteger(params.windowId, "windowId"),
        index: params.index == null ? undefined : positiveInteger(params.index, "index"),
      });
      return tabRecord(tab);
    }
    case "tabs.update": {
      const tab = await chrome.tabs.update(positiveInteger(params.tabId, "tabId"), {
        active: params.active == null ? undefined : Boolean(params.active),
        highlighted: params.highlighted == null ? undefined : Boolean(params.highlighted),
        muted: params.muted == null ? undefined : Boolean(params.muted),
        pinned: params.pinned == null ? undefined : Boolean(params.pinned),
        url: params.url == null ? undefined : safeWebUrl(params.url),
      });
      return tab ? tabRecord(tab) : null;
    }
    case "tabs.remove":
      await chrome.tabs.remove(normalizeIds(params.tabIds ?? params.tabId, "tabIds"));
      return true;
    case "tabs.reload":
      await chrome.tabs.reload(positiveInteger(params.tabId, "tabId"), {
        bypassCache: Boolean(params.bypassCache),
      });
      return true;
    case "tabs.navigate":
      await chrome.tabs.update(positiveInteger(params.tabId, "tabId"), {
        url: safeWebUrl(params.url),
      });
      return true;

    case "windows.list": {
      const windows = await chrome.windows.getAll({
        populate: true,
        windowTypes: ["normal", "popup"],
      });
      return windows.map(windowRecord);
    }
    case "windows.get":
      return windowRecord(
        await chrome.windows.get(positiveInteger(params.windowId, "windowId"), { populate: true }),
      );
    case "windows.create":
      return windowRecord(
        await chrome.windows.create({
          url: params.url == null ? undefined : safeWebUrl(params.url),
          focused: params.focused == null ? undefined : Boolean(params.focused),
          incognito: false,
          type: params.type === "popup" ? "popup" : "normal",
        }),
      );
    case "windows.update":
      return windowRecord(
        await chrome.windows.update(positiveInteger(params.windowId, "windowId"), {
          focused: params.focused == null ? undefined : Boolean(params.focused),
          state: ["normal", "minimized", "maximized", "fullscreen"].includes(params.state)
            ? params.state
            : undefined,
          left: optionalInteger(params.left, "left"),
          top: optionalInteger(params.top, "top"),
          width: optionalPositiveInteger(params.width, "width"),
          height: optionalPositiveInteger(params.height, "height"),
        }),
      );
    case "windows.remove":
      await chrome.windows.remove(positiveInteger(params.windowId, "windowId"));
      return true;

    case "groups.list":
      return chrome.tabGroups.query(params.query || {});
    case "groups.get":
      return chrome.tabGroups.get(positiveInteger(params.groupId, "groupId"));
    case "groups.create": {
      const groupId = await chrome.tabs.group({
        tabIds: normalizeIds(params.tabIds, "tabIds"),
        createProperties:
          params.windowId == null
            ? undefined
            : { windowId: positiveInteger(params.windowId, "windowId") },
      });
      if (params.title != null || params.color != null || params.collapsed != null) {
        return chrome.tabGroups.update(groupId, groupUpdate(params));
      }
      return chrome.tabGroups.get(groupId);
    }
    case "groups.update":
      return chrome.tabGroups.update(
        positiveInteger(params.groupId, "groupId"),
        groupUpdate(params),
      );
    case "groups.move":
      return chrome.tabGroups.move(positiveInteger(params.groupId, "groupId"), {
        index: positiveInteger(params.index, "index"),
        windowId:
          params.windowId == null ? undefined : positiveInteger(params.windowId, "windowId"),
      });
    case "groups.ungroup":
      await chrome.tabs.ungroup(normalizeIds(params.tabIds, "tabIds"));
      return true;

    case "bookmarks.search":
      return chrome.bookmarks.search(params.query ?? boundedString(params.text, "text", 1024));
    case "bookmarks.tree":
      return chrome.bookmarks.getTree();
    case "bookmarks.create":
      return chrome.bookmarks.create({
        parentId:
          params.parentId == null ? undefined : boundedString(params.parentId, "parentId", 128),
        index: params.index == null ? undefined : positiveInteger(params.index, "index"),
        title: boundedString(params.title, "title", 2048),
        url: params.url == null ? undefined : safeWebUrl(params.url),
      });
    case "bookmarks.update":
      return chrome.bookmarks.update(boundedString(params.id, "id", 128), {
        title: params.title == null ? undefined : boundedString(params.title, "title", 2048),
        url: params.url == null ? undefined : safeWebUrl(params.url),
      });
    case "bookmarks.move":
      return chrome.bookmarks.move(boundedString(params.id, "id", 128), {
        parentId:
          params.parentId == null ? undefined : boundedString(params.parentId, "parentId", 128),
        index: params.index == null ? undefined : positiveInteger(params.index, "index"),
      });
    case "bookmarks.remove":
      if (params.recursive) await chrome.bookmarks.removeTree(boundedString(params.id, "id", 128));
      else await chrome.bookmarks.remove(boundedString(params.id, "id", 128));
      return true;

    case "history.search":
      return chrome.history.search({
        text: boundedString(params.text, "text", 2048),
        startTime: params.startTime == null ? undefined : Number(params.startTime),
        endTime: params.endTime == null ? undefined : Number(params.endTime),
        maxResults: Math.min(1000, positiveInteger(params.maxResults ?? 100, "maxResults")),
      });
    case "history.visits":
      return chrome.history.getVisits({ url: safeWebUrl(params.url) });
    case "history.deleteUrl":
      await chrome.history.deleteUrl({ url: safeWebUrl(params.url) });
      return true;
    case "history.deleteRange":
      await chrome.history.deleteRange({
        startTime: Number(params.startTime),
        endTime: Number(params.endTime),
      });
      return true;

    case "downloads.search":
      return chrome.downloads.search({
        ...(params.query || {}),
        limit: Math.min(1000, positiveInteger(params.limit ?? 100, "limit")),
      });
    case "downloads.download":
      if (params.conflictAction === "overwrite" && params.confirmed !== true) {
        throw new Error("downloads.download with overwrite requires confirmed:true");
      }
      return chrome.downloads.download({
        url: safeWebUrl(params.url),
        filename:
          params.filename == null ? undefined : boundedString(params.filename, "filename", 4096),
        saveAs: params.saveAs !== false,
        conflictAction: ["uniquify", "overwrite", "prompt"].includes(params.conflictAction)
          ? params.conflictAction
          : "uniquify",
      });
    case "downloads.pause":
    case "downloads.resume":
    case "downloads.cancel": {
      const action = method.slice("downloads.".length);
      await chrome.downloads[action](positiveInteger(params.downloadId, "downloadId"));
      return true;
    }
    case "downloads.open":
      await chrome.downloads.open(positiveInteger(params.downloadId, "downloadId"));
      return true;
    case "downloads.show":
      return chrome.downloads.show(positiveInteger(params.downloadId, "downloadId"));
    case "downloads.erase":
      return chrome.downloads.erase(params.query || {});

    case "sessions.recent":
      return chrome.sessions.getRecentlyClosed({
        maxResults: Math.min(25, positiveInteger(params.maxResults ?? 10, "maxResults")),
      });
    case "sessions.devices":
      return chrome.sessions.getDevices({
        maxResults: Math.min(10, positiveInteger(params.maxResults ?? 10, "maxResults")),
      });
    case "sessions.restore":
      return chrome.sessions.restore(
        params.sessionId == null ? undefined : boundedString(params.sessionId, "sessionId", 256),
      );

    case "clipboard.status":
      exactKeys(params, [], "clipboard_payload_unsupported");
      return clipboardStatus();
    case "clipboard.consumeSelection":
      return consumeClipboardSelection(params);
    case "clipboard.selectLocal":
      throw new Error("clipboard_local_action_required");
    case "clipboard.write":
      exactKeys(params, ["text"], "clipboard_payload_unsupported");
      return clipboard("write", normalizeClipboardText(params.text));

    case "whatsapp.status":
      return whatsappStatus();
    case "whatsapp.threads":
      return whatsappThreads(params);
    case "whatsapp.send":
      return whatsappSend(params);

    case "tabs.capture": {
      const tab = await chrome.tabs.get(positiveInteger(params.tabId, "tabId"));
      if (!tab.active) return null;
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
        format: "jpeg",
        quality: 70,
      });
      return { data: dataUrl.replace(/^data:image\/jpeg;base64,/, "") };
    }
    case "tabs.viewport":
      return exec(params.tabId, () => ({ w: innerWidth, h: innerHeight }));
    case "tabs.domText": {
      const snapshot = await extractPage(params.tabId, params.cap);
      return JSON.stringify(snapshot);
    }
    case "tabs.selection":
    case "page.selection":
      return exec(params.tabId, () => String(getSelection()?.toString() || "").slice(0, 100_000));
    case "page.extract":
      return extractPage(params.tabId, params.cap);
    case "tabs.click":
      return actAtPoint(params.tabId, params.x, params.y);
    case "tabs.type":
      return typeIntoActiveElement(params.tabId, params.text);
    case "tabs.key":
      return keyIntoActiveElement(params.tabId, params.key);
    case "tabs.scroll":
      return exec(params.tabId, (dy) => (scrollBy({ top: dy * 60, behavior: "instant" }), true), [
        Number(params.dy || 0),
      ]);
    case "page.act":
      return pageAction(params);
    case "share.current":
      return {
        available: false,
        requiresUserGesture: true,
        instruction: "Use Share current page in the extension popup.",
      };
    default:
      throw new Error(`unknown browser operation '${method}'`);
  }
}

function normalizeIds(value, name) {
  const values = Array.isArray(value) ? value : [value];
  if (values.length === 0) throw new Error(`${name} must not be empty`);
  return values.map((item) => positiveInteger(item, name));
}

function optionalInteger(value, name) {
  if (value == null) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number)) throw new Error(`${name} must be an integer`);
  return number;
}

function optionalPositiveInteger(value, name) {
  if (value == null) return undefined;
  return positiveInteger(value, name);
}

function tabRecord(tab) {
  return {
    id: tab.id,
    title: tab.title || "",
    url: /^https?:/.test(tab.url || "") ? tab.url : "",
    active: Boolean(tab.active),
    audible: Boolean(tab.audible),
    discarded: Boolean(tab.discarded),
    groupId: tab.groupId,
    highlighted: Boolean(tab.highlighted),
    index: tab.index,
    muted: Boolean(tab.mutedInfo?.muted),
    pinned: Boolean(tab.pinned),
    status: tab.status,
    windowId: tab.windowId,
  };
}

function windowRecord(window) {
  return {
    id: window.id,
    focused: Boolean(window.focused),
    incognito: Boolean(window.incognito),
    state: window.state,
    type: window.type,
    left: window.left,
    top: window.top,
    width: window.width,
    height: window.height,
    tabs: (window.tabs || []).map(tabRecord),
  };
}

function groupUpdate(params) {
  const colors = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"];
  return {
    title: params.title == null ? undefined : boundedString(params.title, "title", 256),
    color: colors.includes(params.color) ? params.color : undefined,
    collapsed: params.collapsed == null ? undefined : Boolean(params.collapsed),
  };
}

async function ensureOffscreenDocument() {
  const url = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url],
  });
  if (contexts.length === 0) {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["CLIPBOARD"],
      justification:
        "Perform a user-authorized clipboard operation for the local CommandAGI daemon.",
    });
  }
}

async function clipboard(operation, text) {
  await ensureOffscreenDocument();
  const request = {
    type: "cagi.offscreen.clipboard",
    operation,
  };
  if (operation === "write") request.text = text;
  const reply = await chrome.runtime.sendMessage(request);
  if (reply?.error) throw new Error(reply.error);
  return reply?.result;
}

async function findWhatsAppTabs() {
  const tabs = await chrome.tabs.query({ url: "https://web.whatsapp.com/*" });
  return tabs.filter((tab) => tab.id != null);
}

async function whatsappTab(rawTabId) {
  const tabs = await findWhatsAppTabs();
  if (rawTabId != null) {
    const tabId = positiveInteger(rawTabId, "tabId");
    const tab = tabs.find((candidate) => candidate.id === tabId);
    if (!tab) throw new Error("whatsapp_tab_not_found_or_not_authorized");
    return tab;
  }
  if (tabs.length === 0) throw new Error("whatsapp_web_not_open");
  if (tabs.length > 1) throw new Error("multiple_whatsapp_tabs_open:tabId_required");
  return tabs[0];
}

async function whatsappStatus() {
  const tabs = await findWhatsAppTabs();
  const surfaces = [];
  for (const tab of tabs.slice(0, 8)) {
    try {
      const state = await exec(tab.id, () => {
        const app = document.querySelector("#app");
        const side = document.querySelector("#pane-side");
        const loginSurface = document.querySelector(
          "canvas, [data-ref], [aria-label*='QR'], [data-testid*='qrcode']",
        );
        const main = document.querySelector("#main");
        const composer = main?.querySelector("footer [contenteditable='true'][role='textbox']");
        const title =
          main
            ?.querySelector(
              "header [data-testid*='conversation-info'] [title], header span[title], header [role='button'] span[dir='auto']",
            )
            ?.getAttribute("title") ||
          main
            ?.querySelector(
              "header [data-testid*='conversation-info'] [title], header span[title], header [role='button'] span[dir='auto']",
            )
            ?.textContent?.trim() ||
          "";
        const signedIn = Boolean(side);
        const compatible = Boolean(app && (side || loginSurface));
        return {
          signedIn,
          compatible,
          conversationOpen: Boolean(main && composer && title),
          selectedConversation: title.slice(0, 256) || null,
          domSignals: {
            app: Boolean(app),
            threadList: Boolean(side),
            loginSurface: Boolean(loginSurface),
            composer: Boolean(composer),
          },
        };
      });
      surfaces.push({ tabId: tab.id, active: Boolean(tab.active), ...state });
      if (state.signedIn && state.compatible) void installWhatsAppObserver(tab.id);
    } catch (cause) {
      surfaces.push({
        tabId: tab.id,
        active: Boolean(tab.active),
        signedIn: false,
        compatible: false,
        error: errorMessage(cause),
      });
    }
  }
  const compatible = surfaces.some((surface) => surface.compatible);
  const signedIn = surfaces.some((surface) => surface.compatible && surface.signedIn);
  return {
    available: compatible && signedIn,
    authorized: true,
    signedIn,
    compatible,
    adapter: "whatsapp-web-accessibility-v1",
    tabs: surfaces,
    limitations: [
      "Uses the signed-in WhatsApp Web accessibility DOM, not a consumer or private API.",
      "Only currently rendered thread summaries are readable.",
      "DOM changes or localization may temporarily make the adapter incompatible.",
      "Send submission does not prove delivery or receipt.",
    ],
  };
}

async function whatsappThreads(params) {
  const tab = await whatsappTab(params.tabId);
  const limit = Math.min(50, Math.max(1, positiveInteger(params.limit ?? 30, "limit")));
  const result = await exec(
    tab.id,
    (cap) => {
      const side = document.querySelector("#pane-side");
      if (!side) throw new Error("whatsapp_not_signed_in_or_thread_list_unavailable");
      const rows = [
        ...side.querySelectorAll("[role='listitem'], [data-testid='cell-frame-container']"),
      ];
      const seen = new Set();
      const threads = [];
      for (const row of rows) {
        if (threads.length >= cap) break;
        const titled = row.querySelector("span[title]");
        const title = String(titled?.getAttribute("title") || titled?.textContent || "")
          .trim()
          .slice(0, 256);
        if (!title || seen.has(title)) continue;
        seen.add(title);
        const lines = String(row.innerText || "")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);
        const unreadNode = [...row.querySelectorAll("[aria-label], [data-testid]")].find((node) => {
          const signal = `${node.getAttribute("aria-label") || ""} ${node.getAttribute("data-testid") || ""}`;
          return /unread/i.test(signal);
        });
        const unreadSignal =
          unreadNode?.getAttribute("aria-label") || unreadNode?.textContent || "";
        const unreadMatch = String(unreadSignal).match(/\d+/);
        threads.push({
          title,
          preview:
            lines
              .filter((line) => line !== title)
              .slice(-1)[0]
              ?.slice(0, 500) || "",
          unread: unreadNode ? Number(unreadMatch?.[0] || 1) : 0,
          visible: true,
        });
      }
      return {
        schema: "whatsapp-visible-threads-v1",
        renderedOnly: true,
        threads,
      };
    },
    [limit],
  );
  void installWhatsAppObserver(tab.id);
  return { tabId: tab.id, ...result };
}

async function whatsappSend(params) {
  if (params.tabId == null) throw new Error("whatsapp_send_requires_explicit_tabId");
  const tab = await whatsappTab(params.tabId);
  const expectedConversation = boundedString(
    params.conversation ?? params.recipient,
    "conversation",
    256,
  ).trim();
  if (!expectedConversation) {
    throw new Error("conversation_required:must_exactly_match_the_open_conversation");
  }
  const text = boundedString(params.text, "text", 4096);
  if (!text.trim()) throw new Error("message_text_required");
  const result = await exec(
    tab.id,
    async (expected, message) => {
      const main = document.querySelector("#main");
      if (!main) throw new Error("no_open_whatsapp_conversation");
      const titleNode = main.querySelector(
        "header [data-testid*='conversation-info'] [title], header span[title], header [role='button'] span[dir='auto']",
      );
      const selected = String(
        titleNode?.getAttribute("title") || titleNode?.textContent || "",
      ).trim();
      if (!selected)
        throw new Error("selected_conversation_not_detectable:dom_adapter_incompatible");
      if (selected.normalize("NFKC") !== expected.normalize("NFKC")) {
        throw new Error("recipient_mismatch:open_conversation_does_not_match_expected");
      }
      const composer = main.querySelector("footer [contenteditable='true'][role='textbox']");
      if (!composer) throw new Error("composer_not_detectable:dom_adapter_incompatible");
      if (String(composer.textContent || "").trim()) {
        throw new Error("composer_not_empty:refusing_to_overwrite_or_append_to_existing_draft");
      }
      composer.focus();
      const inserted = document.execCommand("insertText", false, message);
      if (!inserted) {
        composer.textContent = message;
        composer.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: message, inputType: "insertText" }),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      const selectedAfter = String(
        main
          .querySelector(
            "header [data-testid*='conversation-info'] [title], header span[title], header [role='button'] span[dir='auto']",
          )
          ?.getAttribute("title") ||
          main.querySelector(
            "header [data-testid*='conversation-info'] [title], header span[title], header [role='button'] span[dir='auto']",
          )?.textContent ||
          "",
      ).trim();
      if (selectedAfter.normalize("NFKC") !== expected.normalize("NFKC")) {
        composer.focus();
        document.execCommand("selectAll", false);
        document.execCommand("delete", false);
        composer.textContent = "";
        composer.dispatchEvent(
          new InputEvent("input", { bubbles: true, inputType: "deleteContent" }),
        );
        throw new Error("recipient_changed_before_send:draft_cleared");
      }
      const send = main.querySelector(
        "footer [data-testid='send'], footer button[aria-label='Send'], footer [role='button'][aria-label='Send']",
      );
      if (!send) {
        composer.focus();
        document.execCommand("selectAll", false);
        document.execCommand("delete", false);
        composer.textContent = "";
        composer.dispatchEvent(
          new InputEvent("input", { bubbles: true, inputType: "deleteContent" }),
        );
        throw new Error("send_control_not_detectable:dom_adapter_incompatible:draft_cleared");
      }
      send.click();
      return {
        submitted: true,
        conversation: selectedAfter,
        deliveryConfirmed: false,
      };
    },
    [expectedConversation, text],
  );
  return { tabId: tab.id, ...result };
}

async function installWhatsAppObserver(rawTabId) {
  const authorized = await chrome.permissions.contains({
    origins: ["https://web.whatsapp.com/*"],
  });
  if (!authorized) return false;
  const tabId = positiveInteger(rawTabId, "tabId");
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: "ISOLATED",
      func: () => {
        if (globalThis.__commandAgiWhatsAppObserver) return;
        const unread = new Map();
        let initialized = false;
        let timer = null;
        const scan = () => {
          timer = null;
          const side = document.querySelector("#pane-side");
          if (!side) return;
          const rows = [
            ...side.querySelectorAll("[role='listitem'], [data-testid='cell-frame-container']"),
          ];
          for (const row of rows) {
            const titled = row.querySelector("span[title]");
            const thread = String(titled?.getAttribute("title") || titled?.textContent || "")
              .trim()
              .slice(0, 256);
            if (!thread) continue;
            const unreadNode = [...row.querySelectorAll("[aria-label], [data-testid]")].find(
              (node) => {
                const signal = `${node.getAttribute("aria-label") || ""} ${node.getAttribute("data-testid") || ""}`;
                return /unread/i.test(signal);
              },
            );
            if (!unreadNode) {
              unread.set(thread, 0);
              continue;
            }
            const signal = unreadNode.getAttribute("aria-label") || unreadNode.textContent || "";
            const next = Number(String(signal).match(/\d+/)?.[0] || 1);
            const previous = unread.get(thread) || 0;
            unread.set(thread, next);
            if (!initialized || next <= previous) continue;
            const lines = String(row.innerText || "")
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean);
            void chrome.runtime.sendMessage({
              type: "cagi.whatsapp.message",
              payload: {
                thread,
                preview:
                  lines
                    .filter((line) => line !== thread)
                    .slice(-1)[0]
                    ?.slice(0, 500) || "",
                unread: next,
              },
            });
          }
          initialized = true;
        };
        const schedule = () => {
          if (timer != null) clearTimeout(timer);
          timer = setTimeout(scan, 250);
        };
        const observer = new MutationObserver(schedule);
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["aria-label", "data-testid"],
        });
        globalThis.__commandAgiWhatsAppObserver = observer;
        scan();
      },
    });
    return true;
  } catch {
    return false;
  }
}

async function extractPage(tabId, requestedCap) {
  const cap = Math.min(250_000, Math.max(1_000, Number(requestedCap || 20_000)));
  return exec(
    tabId,
    (limit) => {
      const sensitive = (element) =>
        element instanceof HTMLInputElement &&
        (element.type === "password" ||
          /password|one-time-code|cc-|current-password|new-password/.test(element.autocomplete));
      const valueFor = (element) => {
        if (sensitive(element)) return "[REDACTED]";
        if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
          return String(element.value || element.placeholder || "").slice(0, 200);
        }
        return String(element.innerText || "")
          .trim()
          .slice(0, 200);
      };
      const interactables = [
        ...document.querySelectorAll("a,button,input,select,textarea,[role='button']"),
      ]
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        })
        .slice(0, 300)
        .map((element) => ({
          tag: element.tagName.toLowerCase(),
          role: element.getAttribute("role") || undefined,
          text: valueFor(element),
          href:
            element instanceof HTMLAnchorElement && /^https?:/.test(element.href)
              ? element.href.slice(0, 2048)
              : undefined,
          sensitive: sensitive(element) || undefined,
          ariaLabel: (element.getAttribute("aria-label") || "").slice(0, 200) || undefined,
        }));
      return {
        schema: "browser-page-v1",
        title: document.title.slice(0, 2048),
        url: location.href,
        selection: String(getSelection()?.toString() || "").slice(0, limit),
        text: String(document.body?.innerText || "").slice(0, limit),
        interactables,
        truncated: String(document.body?.innerText || "").length > limit,
      };
    },
    [cap],
  );
}

async function actAtPoint(tabId, x, y) {
  return exec(
    tabId,
    (clientX, clientY) => {
      const element = document.elementFromPoint(clientX, clientY);
      if (!element) return false;
      const options = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX,
        clientY,
        button: 0,
      };
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
        element.dispatchEvent(
          type.startsWith("pointer")
            ? new PointerEvent(type, options)
            : new MouseEvent(type, options),
        );
      }
      element.focus?.();
      return true;
    },
    [Number(x), Number(y)],
  );
}

async function typeIntoActiveElement(tabId, value) {
  const text = boundedString(value, "text", 100_000);
  return exec(
    tabId,
    (inserted) => {
      const element = document.activeElement;
      if (!element) return false;
      if (
        element instanceof HTMLInputElement &&
        (element.type === "password" || /password|one-time-code|cc-/.test(element.autocomplete))
      ) {
        throw new Error("credential fields require a future local credential-broker binding");
      }
      if (element.isContentEditable) {
        document.execCommand("insertText", false, inserted);
      } else if ("value" in element) {
        const prototype = Object.getPrototypeOf(element);
        const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
        const start = element.selectionStart ?? element.value.length;
        const end = element.selectionEnd ?? element.value.length;
        const next = element.value.slice(0, start) + inserted + element.value.slice(end);
        if (descriptor?.set) descriptor.set.call(element, next);
        else element.value = next;
        element.selectionStart = element.selectionEnd = start + inserted.length;
        element.dispatchEvent(
          new InputEvent("input", { bubbles: true, data: inserted, inputType: "insertText" }),
        );
      } else {
        return false;
      }
      return true;
    },
    [text],
  );
}

async function keyIntoActiveElement(tabId, value) {
  const combo = boundedString(value, "key", 128);
  return exec(
    tabId,
    (raw) => {
      const parts = raw.split("+");
      const name = parts.pop() || "";
      const modifiers = parts.map((part) => part.toLowerCase());
      const aliases = {
        Return: "Enter",
        BackSpace: "Backspace",
        space: " ",
        Up: "ArrowUp",
        Down: "ArrowDown",
        Left: "ArrowLeft",
        Right: "ArrowRight",
      };
      const key = aliases[name] || name;
      const init = {
        key,
        bubbles: true,
        cancelable: true,
        ctrlKey: modifiers.includes("ctrl") || modifiers.includes("control"),
        altKey: modifiers.includes("alt"),
        metaKey:
          modifiers.includes("meta") || modifiers.includes("cmd") || modifiers.includes("super"),
        shiftKey: modifiers.includes("shift"),
      };
      const element = document.activeElement || document.body;
      element.dispatchEvent(new KeyboardEvent("keydown", init));
      element.dispatchEvent(new KeyboardEvent("keyup", init));
      if (key === "Enter" && element.form?.requestSubmit) element.form.requestSubmit();
      return true;
    },
    [combo],
  );
}

async function pageAction(params) {
  const tabId = positiveInteger(params.tabId, "tabId");
  const action = boundedString(params.action, "action", 32);
  const selector =
    params.selector == null ? null : boundedString(params.selector, "selector", 2048);
  if (!["click", "focus", "setValue", "scrollIntoView", "selectOption"].includes(action)) {
    throw new Error(`unsupported page action '${action}'`);
  }
  return exec(
    tabId,
    (kind, query, value) => {
      const element = query ? document.querySelector(query) : document.activeElement;
      if (!element) return { ok: false, reason: "element-not-found" };
      if (
        element instanceof HTMLInputElement &&
        (element.type === "password" || /password|one-time-code|cc-/.test(element.autocomplete))
      ) {
        throw new Error("credential fields require a future local credential-broker binding");
      }
      if (kind === "click") element.click();
      if (kind === "focus") element.focus();
      if (kind === "scrollIntoView")
        element.scrollIntoView({ block: "center", behavior: "instant" });
      if (kind === "setValue") {
        if (!("value" in element)) return { ok: false, reason: "element-has-no-value" };
        const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value");
        if (descriptor?.set) descriptor.set.call(element, String(value || ""));
        else element.value = String(value || "");
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (kind === "selectOption") {
        if (!(element instanceof HTMLSelectElement))
          return { ok: false, reason: "element-is-not-select" };
        element.value = String(value || "");
        element.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return { ok: true };
    },
    [action, selector, boundedString(params.value, "value", 100_000)],
  );
}

/** Run a fixed function in the page's main world. Arbitrary source/eval is never accepted. */
async function exec(rawTabId, func, args = []) {
  const tabId = positiveInteger(rawTabId, "tabId");
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func,
      args,
      world: "MAIN",
    });
    return result ? result.result : null;
  } catch (cause) {
    if (/Cannot access|permission|host/i.test(errorMessage(cause))) {
      throw new Error(
        "page access is not authorized; activate the tab from the toolbar or grant its origin in the CommandAGI popup",
      );
    }
    throw cause;
  }
}

// Node's VM-based tests inspect the same production dispatcher without introducing a test-only
// network surface. This property exists only in the extension service-worker global.
globalThis.CommandAgiBrowserWorker = Object.freeze({ dispatch, providerStatus, disconnectAll });
