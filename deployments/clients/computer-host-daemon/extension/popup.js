(function popup() {
  "use strict";

  const contract = globalThis.CommandAgiBrowserCapabilities;
  const list = document.querySelector("#capabilities");
  const status = document.querySelector("#status");
  const clipboardStatus = document.querySelector("#clipboard-status");
  const notificationStatus = document.querySelector("#notification-status");
  const error = document.querySelector("#error");

  function selectedCapabilities() {
    return [...document.querySelectorAll("[data-capability]:checked")].map(
      (el) => el.dataset.capability,
    );
  }

  async function currentOrigin() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !/^https?:/.test(tab.url)) return null;
    const url = new URL(tab.url);
    return `${url.protocol}//${url.host}/*`;
  }

  async function refresh() {
    const [reply, clipboardReply, notificationReply] = await Promise.all([
      chrome.runtime.sendMessage({ type: "cagi.provider.status" }),
      chrome.runtime.sendMessage({ type: "cagi.clipboard.status" }),
      chrome.runtime.sendMessage({ type: "cagi.userNotifications.status" }),
    ]);
    status.textContent = reply?.connected
      ? "Local daemon connected"
      : "Local daemon is not running";
    if (clipboardReply?.error) throw new Error(clipboardReply.error);
    if (notificationReply?.error) throw new Error(notificationReply.error);
    if (clipboardReply?.pendingGrant) {
      clipboardStatus.textContent = `Plain text selected for one use; expires ${new Date(
        clipboardReply.pendingGrant.expiresAt,
      ).toLocaleTimeString()}.`;
    } else if (clipboardReply?.clipboardReadGranted) {
      clipboardStatus.textContent = "Clipboard permission granted. No text is selected.";
    } else {
      clipboardStatus.textContent =
        "No text is selected. Clipboard permission is requested only when you press Select.";
    }
    document.querySelector("#notifications-enabled").checked = notificationReply.enabled === true;
    document.querySelector("#notification-preview").value =
      notificationReply.previewMode || "generic";
    document.querySelector("#notifications-sound").checked =
      notificationReply.soundEnabled === true;
    notificationStatus.textContent = notificationReply.enabled
      ? `${notificationReply.activeCount} active; ${notificationReply.previewMode} previews; ${
          notificationReply.soundEnabled ? "sound allowed" : "silent"
        }.`
      : notificationReply.permissionGranted
        ? "Notifications are disabled. The browser permission remains granted until settings are applied."
        : "Notifications are disabled and browser permission is not granted.";
    const granted = new Set(reply?.permissions || []);
    const origins = new Set(reply?.origins || []);
    for (const input of document.querySelectorAll("[data-capability]")) {
      const spec = contract.CAPABILITIES[input.dataset.capability];
      const requested = spec.permissions.length > 0 || (spec.origins || []).length > 0;
      input.checked =
        requested &&
        spec.permissions.every((permission) => granted.has(permission)) &&
        (spec.origins || []).every((origin) => origins.has(origin));
    }
    document.querySelector("#all-sites").checked =
      origins.has("http://*/*") && origins.has("https://*/*");
    const origin = await currentOrigin();
    document.querySelector("#current-site").checked = Boolean(origin && origins.has(origin));
  }

  for (const item of contract
    .publicCatalog()
    .filter(
      (item) =>
        item.id !== "page" && item.id !== "clipboard-read" && item.id !== "user-notifications",
    )) {
    const label = document.createElement("label");
    label.className = "capability";
    label.innerHTML =
      `<input type="checkbox" data-capability="${item.id}" />` +
      `<span><strong>${item.label}</strong><small>${item.description}</small></span>`;
    list.append(label);
  }

  document.querySelector("#authorize").addEventListener("click", async () => {
    error.textContent = "";
    try {
      const origins = [];
      if (document.querySelector("#all-sites").checked) origins.push(...contract.OPTIONAL_ORIGINS);
      else if (document.querySelector("#current-site").checked) {
        const origin = await currentOrigin();
        if (origin) origins.push(origin);
      }
      const plan = contract.permissionPlan(selectedCapabilities(), origins);
      const granted = await chrome.permissions.request(plan);
      if (!granted) error.textContent = "The requested browser permission was not granted.";
      await refresh();
    } catch (cause) {
      error.textContent = String(cause?.message || cause);
    }
  });

  document.querySelector("#select-clipboard").addEventListener("click", async () => {
    const button = document.querySelector("#select-clipboard");
    error.textContent = "";
    button.disabled = true;
    try {
      const granted = await chrome.permissions.request({
        permissions: ["clipboardRead"],
      });
      if (!granted) throw new Error("Clipboard read permission was not granted.");
      const reply = await chrome.runtime.sendMessage({
        type: "cagi.clipboard.selectLocal",
      });
      if (reply?.error) throw new Error(reply.error);
      const grant = reply?.grant;
      clipboardStatus.textContent = `Plain text selected for one use; expires ${new Date(
        grant.expiresAt,
      ).toLocaleTimeString()}.`;
      await refresh();
    } catch (cause) {
      error.textContent = String(cause?.message || cause);
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector("#save-notifications").addEventListener("click", async () => {
    const button = document.querySelector("#save-notifications");
    const enabled = document.querySelector("#notifications-enabled").checked;
    const previewMode = document.querySelector("#notification-preview").value;
    const soundEnabled = enabled && document.querySelector("#notifications-sound").checked;
    error.textContent = "";
    button.disabled = true;
    try {
      if (enabled) {
        const granted = await chrome.permissions.request({ permissions: ["notifications"] });
        if (!granted) throw new Error("Notification permission was not granted.");
      }
      const reply = await chrome.runtime.sendMessage({
        type: "cagi.userNotifications.configure",
        policy: { enabled, previewMode, soundEnabled },
      });
      if (reply?.error) throw new Error(reply.error);
      if (!enabled) await chrome.permissions.remove({ permissions: ["notifications"] });
      await refresh();
    } catch (cause) {
      error.textContent = String(cause?.message || cause);
    } finally {
      button.disabled = false;
    }
  });

  document.querySelector("#disconnect").addEventListener("click", async () => {
    error.textContent = "";
    await chrome.runtime.sendMessage({ type: "cagi.provider.disconnect" });
    await refresh();
  });

  document.querySelector("#share").addEventListener("click", async () => {
    error.textContent = "";
    try {
      if (!navigator.share) throw new Error("Web Share is not available in this browser.");
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.url || !/^https?:/.test(tab.url))
        throw new Error("The current page cannot be shared.");
      await navigator.share({ title: tab.title || "", url: tab.url });
    } catch (cause) {
      if (cause?.name !== "AbortError") error.textContent = String(cause?.message || cause);
    }
  });

  void refresh().catch((cause) => {
    error.textContent = String(cause?.message || cause);
  });
})();
