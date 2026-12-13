/**
 * Browser capability contract shared by the service worker and permission UI.
 *
 * This is deliberately data-driven: the stable semantic operation is separate from the Chromium
 * permission/shim that implements it. Adding Firefox, Safari, a desktop browser, or a cloud browser
 * later means adding another binding, not inventing another ontology.
 */
(function installCapabilityContract(root) {
  "use strict";

  const CAPABILITIES = Object.freeze({
    tabs: Object.freeze({
      label: "Tabs and windows",
      description: "List and organize tabs, windows, and tab groups.",
      permissions: Object.freeze(["tabs", "tabGroups"]),
      methods: Object.freeze([
        "tabs.current",
        "tabs.list",
        "tabs.get",
        "tabs.create",
        "tabs.update",
        "tabs.remove",
        "tabs.reload",
        "windows.list",
        "windows.get",
        "windows.create",
        "windows.update",
        "windows.remove",
        "groups.list",
        "groups.get",
        "groups.create",
        "groups.update",
        "groups.move",
        "groups.ungroup",
      ]),
    }),
    bookmarks: Object.freeze({
      label: "Bookmarks",
      description: "Search, create, organize, and remove bookmarks.",
      permissions: Object.freeze(["bookmarks"]),
      methods: Object.freeze([
        "bookmarks.search",
        "bookmarks.tree",
        "bookmarks.create",
        "bookmarks.update",
        "bookmarks.move",
        "bookmarks.remove",
      ]),
    }),
    history: Object.freeze({
      label: "History",
      description: "Search visit history and, only with confirmation, remove entries.",
      permissions: Object.freeze(["history"]),
      methods: Object.freeze([
        "history.search",
        "history.visits",
        "history.deleteUrl",
        "history.deleteRange",
      ]),
    }),
    downloads: Object.freeze({
      label: "Downloads",
      description: "Search, start, pause, resume, cancel, reveal, and erase download records.",
      permissions: Object.freeze(["downloads"]),
      methods: Object.freeze([
        "downloads.search",
        "downloads.download",
        "downloads.pause",
        "downloads.resume",
        "downloads.cancel",
        "downloads.open",
        "downloads.show",
        "downloads.erase",
      ]),
    }),
    sessions: Object.freeze({
      label: "Recent sessions",
      description: "Inspect and restore recently closed tabs and synchronized device sessions.",
      permissions: Object.freeze(["sessions"]),
      methods: Object.freeze(["sessions.recent", "sessions.devices", "sessions.restore"]),
    }),
    "clipboard-write": Object.freeze({
      label: "Write clipboard",
      description:
        "Let CommandAGI place bounded plain text on your clipboard through an isolated extension document.",
      permissions: Object.freeze(["clipboardWrite"]),
      methods: Object.freeze(["clipboard.write"]),
    }),
    "clipboard-read": Object.freeze({
      label: "Select clipboard text",
      description:
        "Use the dedicated popup button to select bounded plain text once; permission alone never sends clipboard content.",
      permissions: Object.freeze(["clipboardRead"]),
      methods: Object.freeze(["clipboard.consumeSelection"]),
    }),
    "user-notifications": Object.freeze({
      label: "CommandAGI notifications",
      description:
        "Let CommandAGI show bounded, owner-previewed notifications from this browser profile.",
      permissions: Object.freeze(["notifications"]),
      methods: Object.freeze([
        "notifications.status",
        "notifications.show",
        "notifications.active",
        "notifications.close",
        "notifications.disconnect",
      ]),
    }),
    page: Object.freeze({
      label: "Current page",
      description: "Read the selected page or act on it after an explicit tab/site grant.",
      permissions: Object.freeze([]),
      methods: Object.freeze([
        "tabs.capture",
        "tabs.viewport",
        "tabs.domText",
        "tabs.selection",
        "tabs.click",
        "tabs.type",
        "tabs.key",
        "tabs.scroll",
        "tabs.navigate",
        "page.extract",
        "page.selection",
        "page.act",
      ]),
    }),
    whatsapp: Object.freeze({
      label: "WhatsApp Web",
      description:
        "Read visible thread summaries and send to the explicitly open conversation in WhatsApp Web.",
      permissions: Object.freeze([]),
      origins: Object.freeze(["https://web.whatsapp.com/*"]),
      methods: Object.freeze(["whatsapp.status", "whatsapp.threads", "whatsapp.send"]),
    }),
  });

  const OPTIONAL_PERMISSIONS = Object.freeze([
    "tabs",
    "tabGroups",
    "bookmarks",
    "history",
    "downloads",
    "sessions",
    "clipboardRead",
    "clipboardWrite",
    "notifications",
  ]);
  const OPTIONAL_ORIGINS = Object.freeze(["http://*/*", "https://*/*"]);
  const DESTRUCTIVE_METHODS = Object.freeze(
    new Set([
      "tabs.remove",
      "windows.remove",
      "bookmarks.remove",
      "history.deleteUrl",
      "history.deleteRange",
      "downloads.cancel",
      "downloads.erase",
      "whatsapp.send",
    ]),
  );

  const methodToCapability = new Map();
  for (const [id, spec] of Object.entries(CAPABILITIES)) {
    for (const method of spec.methods) {
      if (methodToCapability.has(method))
        throw new Error(`duplicate browser operation '${method}'`);
      methodToCapability.set(method, id);
    }
  }

  function capabilityForMethod(method) {
    return methodToCapability.get(method) || null;
  }

  function permissionPlan(capabilityIds, origins) {
    const permissions = new Set();
    const normalizedFixedOrigins = new Set();
    for (const id of capabilityIds || []) {
      const spec = CAPABILITIES[id];
      if (!spec) throw new Error(`unknown browser capability '${id}'`);
      for (const permission of spec.permissions) permissions.add(permission);
      for (const origin of spec.origins || []) normalizedFixedOrigins.add(origin);
    }
    const normalizedOrigins = [...normalizedFixedOrigins];
    for (const origin of origins || []) {
      if (!OPTIONAL_ORIGINS.includes(origin) && !/^https?:\/\/[^/*]+(?::\d+)?\/\*$/.test(origin)) {
        throw new Error(`unsupported site origin '${origin}'`);
      }
      normalizedOrigins.push(origin);
    }
    return {
      permissions: [...permissions].sort(),
      origins: [...new Set(normalizedOrigins)].sort(),
    };
  }

  function publicCatalog() {
    return Object.entries(CAPABILITIES).map(([id, spec]) => ({
      id,
      label: spec.label,
      description: spec.description,
      permissions: [...spec.permissions],
      origins: [...(spec.origins || [])],
      operations: [...spec.methods],
    }));
  }

  root.CommandAgiBrowserCapabilities = Object.freeze({
    CAPABILITIES,
    OPTIONAL_PERMISSIONS,
    OPTIONAL_ORIGINS,
    DESTRUCTIVE_METHODS,
    capabilityForMethod,
    permissionPlan,
    publicCatalog,
  });
})(globalThis);
