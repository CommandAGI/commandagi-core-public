/**
 * CommandAGI-owned Chromium notifications.
 *
 * Policy is owner-controlled and durable in storage.local. Notification records, rate timestamps,
 * and request digests are metadata-only and live in storage.session so service-worker suspension
 * cannot duplicate a notification. Title/body content is passed directly to chrome.notifications
 * and is never written to extension storage.
 */
(function installUserNotifications(root) {
  "use strict";

  const POLICY_KEY = "commandagi.userNotifications.policy.v1";
  const SESSION_KEY = "commandagi.userNotifications.session.v1";
  const NOTIFICATION_ID = /^user-notification-[a-f0-9]{32}$/u;
  const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
  const MAX_TITLE_CODE_POINTS = 64;
  const MAX_TITLE_UTF8_BYTES = 128;
  const MAX_BODY_CODE_POINTS = 160;
  const MAX_UTF8_BYTES = 240;
  const MAX_ACTIVE = 16;
  const MAX_PER_MINUTE = 3;
  const MAX_PER_HOUR = 20;
  const DANGEROUS_CONTROLS =
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
  const DEFAULT_POLICY = Object.freeze({
    enabled: false,
    previewMode: "generic",
    soundEnabled: false,
  });
  const PREVIEW_MODES = Object.freeze(["generic", "title-only", "full"]);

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

  function utf8Length(value) {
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

  function normalizeText(value, name, maximumCodePoints, required) {
    if (typeof value !== "string") throw new Error("notification_payload_invalid");
    const text = value.replace(/\r\n?/gu, "\n").normalize("NFC");
    if (
      (required && !text.trim()) ||
      DANGEROUS_CONTROLS.test(text) ||
      Array.from(text).length > maximumCodePoints ||
      utf8Length(text) === Infinity
    ) {
      throw new Error("notification_payload_invalid");
    }
    if (name === "title" && text.includes("\n")) {
      throw new Error("notification_payload_invalid");
    }
    return text;
  }

  function normalizeShowPayload(params) {
    exactKeys(params, ["requestId", "title", "body", "silent"], "notification_payload_unsupported");
    if (typeof params.requestId !== "string" || !REQUEST_ID.test(params.requestId)) {
      throw new Error("notification_request_id_invalid");
    }
    if (params.silent !== undefined && typeof params.silent !== "boolean") {
      throw new Error("notification_payload_invalid");
    }
    const title = normalizeText(params.title, "title", MAX_TITLE_CODE_POINTS, true);
    const body =
      params.body === undefined
        ? ""
        : normalizeText(params.body, "body", MAX_BODY_CODE_POINTS, true);
    const titleCodePoints = Array.from(title).length;
    const bodyCodePoints = Array.from(body).length;
    const titleBytes = utf8Length(title);
    const sizeBytes = titleBytes + utf8Length(body);
    if (titleBytes > MAX_TITLE_UTF8_BYTES || sizeBytes > MAX_UTF8_BYTES) {
      throw new Error("notification_payload_invalid");
    }
    return {
      requestId: params.requestId,
      title,
      body,
      requestedSilent: params.silent !== false,
      titleCodePoints,
      bodyCodePoints,
      sizeBytes,
    };
  }

  function normalizePolicy(value) {
    const candidate = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return {
      enabled: candidate.enabled === true,
      previewMode: PREVIEW_MODES.includes(candidate.previewMode)
        ? candidate.previewMode
        : DEFAULT_POLICY.previewMode,
      soundEnabled: candidate.enabled === true && candidate.soundEnabled === true,
    };
  }

  function emptySession() {
    return { records: {}, requests: {}, rateTimestamps: [] };
  }

  function normalizeMetadata(value) {
    if (
      !value ||
      typeof value !== "object" ||
      typeof value.notificationId !== "string" ||
      !NOTIFICATION_ID.test(value.notificationId) ||
      !Number.isSafeInteger(value.createdAt) ||
      value.createdAt < 0 ||
      value.submitted !== true ||
      value.mediaType !== "text/plain" ||
      !Number.isSafeInteger(value.titleCodePoints) ||
      value.titleCodePoints < 1 ||
      value.titleCodePoints > MAX_TITLE_CODE_POINTS ||
      !Number.isSafeInteger(value.bodyCodePoints) ||
      value.bodyCodePoints < 0 ||
      value.bodyCodePoints > MAX_BODY_CODE_POINTS ||
      !Number.isSafeInteger(value.utf8Bytes) ||
      value.utf8Bytes < 1 ||
      value.utf8Bytes > MAX_UTF8_BYTES ||
      value.utf8Bytes < value.titleCodePoints + value.bodyCodePoints ||
      typeof value.silent !== "boolean"
    ) {
      return null;
    }
    return {
      notificationId: value.notificationId,
      createdAt: value.createdAt,
      submitted: true,
      mediaType: "text/plain",
      titleCodePoints: value.titleCodePoints,
      bodyCodePoints: value.bodyCodePoints,
      utf8Bytes: value.utf8Bytes,
      silent: value.silent,
    };
  }

  function normalizeSession(value) {
    const normalized = emptySession();
    if (!value || typeof value !== "object" || Array.isArray(value)) return normalized;
    for (const [notificationId, record] of Object.entries(value.records || {}).slice(
      0,
      MAX_ACTIVE,
    )) {
      const metadata = normalizeMetadata(record?.metadata);
      if (
        metadata &&
        metadata.notificationId === notificationId &&
        typeof record.requestDigest === "string" &&
        /^[a-f0-9]{64}$/u.test(record.requestDigest)
      ) {
        normalized.records[notificationId] = {
          metadata,
          requestDigest: record.requestDigest,
        };
      }
    }
    for (const [requestKey, request] of Object.entries(value.requests || {}).slice(0, MAX_ACTIVE)) {
      if (
        /^[a-f0-9]{64}$/u.test(requestKey) &&
        typeof request?.notificationId === "string" &&
        normalized.records[request.notificationId] &&
        typeof request.digest === "string" &&
        request.digest === normalized.records[request.notificationId].requestDigest
      ) {
        normalized.requests[requestKey] = {
          notificationId: request.notificationId,
          digest: request.digest,
        };
      }
    }
    normalized.rateTimestamps = Array.isArray(value.rateTimestamps)
      ? value.rateTimestamps
          .filter((timestamp) => Number.isSafeInteger(timestamp) && timestamp >= 0)
          .slice(-MAX_PER_HOUR)
      : [];
    return normalized;
  }

  function randomId(cryptoObject) {
    const bytes = cryptoObject.getRandomValues(new Uint8Array(16));
    return `user-notification-${[...bytes]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")}`;
  }

  async function sha256(cryptoObject, value) {
    const bytes = new TextEncoder().encode(value);
    const digest = await cryptoObject.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function renderContent(policy, payload) {
    if (policy.previewMode === "full") {
      return { title: payload.title, message: payload.body || "Open CommandAGI to continue." };
    }
    if (policy.previewMode === "title-only") {
      return { title: payload.title, message: "Open CommandAGI to view details." };
    }
    return { title: "CommandAGI", message: "CommandAGI needs your attention." };
  }

  function createController(options) {
    const browser = options.chrome;
    const cryptoObject = options.crypto || root.crypto;
    const now = options.now || (() => Date.now());
    const emit = options.emit || (() => {});
    const iconUrl = options.iconUrl || "icon-192.png";
    let serialized = Promise.resolve();

    function serialize(operation) {
      const result = serialized.then(operation, operation);
      serialized = result.catch(() => {});
      return result;
    }

    async function authorizationState() {
      const permissionGranted = await browser.permissions.contains({
        permissions: ["notifications"],
      });
      if (!permissionGranted) {
        return { permissionGranted: false, browserPermissionLevel: "not-granted" };
      }
      try {
        return {
          permissionGranted: true,
          browserPermissionLevel:
            (await browser.notifications.getPermissionLevel()) === "granted"
              ? "granted"
              : "not-granted",
        };
      } catch {
        return { permissionGranted: true, browserPermissionLevel: "not-granted" };
      }
    }

    async function readPolicy() {
      const stored = await browser.storage.local.get(POLICY_KEY);
      return normalizePolicy(stored[POLICY_KEY]);
    }

    async function writePolicy(policy) {
      const normalized = normalizePolicy(policy);
      await browser.storage.local.set({ [POLICY_KEY]: normalized });
      return normalized;
    }

    async function readSession() {
      const stored = await browser.storage.session.get(SESSION_KEY);
      return normalizeSession(stored[SESSION_KEY]);
    }

    async function writeSession(session) {
      await browser.storage.session.set({ [SESSION_KEY]: session });
    }

    async function reconcileUnlocked(existingSession) {
      const session = existingSession || (await readSession());
      const all = await browser.notifications.getAll();
      const live = new Set(Object.keys(all || {}));
      let changed = false;
      for (const notificationId of Object.keys(session.records)) {
        if (!live.has(notificationId)) {
          delete session.records[notificationId];
          changed = true;
        }
      }
      for (const [requestId, request] of Object.entries(session.requests)) {
        if (!session.records[request.notificationId]) {
          delete session.requests[requestId];
          changed = true;
        }
      }
      for (const notificationId of live) {
        if (NOTIFICATION_ID.test(notificationId) && !session.records[notificationId]) {
          await browser.notifications.clear(notificationId);
        }
      }
      const cutoff = now() - 60 * 60_000;
      const retained = session.rateTimestamps.filter((timestamp) => timestamp > cutoff);
      if (retained.length !== session.rateTimestamps.length) {
        session.rateTimestamps = retained;
        changed = true;
      }
      if (changed) await writeSession(session);
      return session;
    }

    async function statusUnlocked() {
      const [policy, authorization] = await Promise.all([readPolicy(), authorizationState()]);
      const session =
        authorization.permissionGranted && authorization.browserPermissionLevel === "granted"
          ? await reconcileUnlocked()
          : normalizeSession(null);
      const enabled =
        authorization.permissionGranted &&
        authorization.browserPermissionLevel === "granted" &&
        policy.enabled;
      return {
        provider: "chromium-extension-notifications",
        platformSupported: Boolean(browser.notifications),
        permissionGranted: authorization.permissionGranted,
        browserPermissionLevel: authorization.browserPermissionLevel,
        enabled,
        soundEnabled: enabled && policy.soundEnabled,
        previewMode: policy.previewMode,
        activeCount: Object.keys(session.records).length,
        maxActive: MAX_ACTIVE,
        minuteLimit: MAX_PER_MINUTE,
        hourLimit: MAX_PER_HOUR,
        delivery: "best-effort-submission",
        persistence: "extension-memory-only",
      };
    }

    async function configureUnlocked(params) {
      exactKeys(
        params,
        ["enabled", "previewMode", "soundEnabled"],
        "notification_policy_unsupported",
      );
      if (
        typeof params.enabled !== "boolean" ||
        !PREVIEW_MODES.includes(params.previewMode) ||
        typeof params.soundEnabled !== "boolean" ||
        (params.soundEnabled && !params.enabled)
      ) {
        throw new Error("notification_policy_invalid");
      }
      const authorization = await authorizationState();
      if (
        params.enabled &&
        (!authorization.permissionGranted || authorization.browserPermissionLevel !== "granted")
      ) {
        throw new Error("notification_permission_required");
      }
      const previousPolicy = await readPolicy();
      if (previousPolicy.previewMode !== params.previewMode) {
        await clearActiveUnlocked("preview-policy-changed", true);
      }
      const policy = await writePolicy(params);
      if (!policy.enabled) await disconnectUnlocked(false);
      return statusUnlocked();
    }

    async function showUnlocked(params) {
      const payload = normalizeShowPayload(params);
      const [policy, authorization] = await Promise.all([readPolicy(), authorizationState()]);
      if (
        !authorization.permissionGranted ||
        authorization.browserPermissionLevel !== "granted" ||
        !policy.enabled
      ) {
        throw new Error("notification_not_authorized");
      }
      const session = await reconcileUnlocked();
      const digest = await sha256(
        cryptoObject,
        JSON.stringify([payload.title, payload.body, payload.requestedSilent]),
      );
      const requestKey = await sha256(cryptoObject, `request:${payload.requestId}`);
      const previous = session.requests[requestKey];
      if (previous) {
        if (previous.digest !== digest) throw new Error("notification_request_conflict");
        return session.records[previous.notificationId].metadata;
      }
      const createdAt = now();
      const minuteCutoff = createdAt - 60_000;
      const hourCutoff = createdAt - 60 * 60_000;
      const recent = session.rateTimestamps.filter((timestamp) => timestamp > hourCutoff);
      if (recent.filter((timestamp) => timestamp > minuteCutoff).length >= MAX_PER_MINUTE) {
        throw new Error("notification_rate_limited");
      }
      if (recent.length >= MAX_PER_HOUR) throw new Error("notification_rate_limited");
      if (Object.keys(session.records).length >= MAX_ACTIVE) {
        throw new Error("notification_active_limit");
      }
      if (!payload.requestedSilent && !policy.soundEnabled) {
        throw new Error("notification_sound_not_authorized");
      }
      const notificationId = randomId(cryptoObject);
      const silent = payload.requestedSilent;
      const rendered = renderContent(policy, payload);
      try {
        await browser.notifications.create(notificationId, {
          type: "basic",
          iconUrl,
          title: rendered.title,
          message: rendered.message,
          silent,
        });
      } catch {
        emit(
          "delivery-failed",
          { notificationId, createdAt, reason: "browser-rejected" },
          `user-notification-delivery-failed:${notificationId}`,
        );
        throw new Error("notification_delivery_failed");
      }
      const metadata = {
        notificationId,
        createdAt,
        submitted: true,
        mediaType: "text/plain",
        titleCodePoints: payload.titleCodePoints,
        bodyCodePoints: payload.bodyCodePoints,
        utf8Bytes: payload.sizeBytes,
        silent,
      };
      session.records[notificationId] = { metadata, requestDigest: digest };
      session.requests[requestKey] = { notificationId, digest };
      session.rateTimestamps = [...recent, createdAt];
      await writeSession(session);
      return metadata;
    }

    async function activeUnlocked() {
      const [policy, authorization] = await Promise.all([readPolicy(), authorizationState()]);
      if (
        !authorization.permissionGranted ||
        authorization.browserPermissionLevel !== "granted" ||
        !policy.enabled
      ) {
        throw new Error("notification_not_authorized");
      }
      const session = await reconcileUnlocked();
      const notifications = Object.values(session.records)
        .map((record) => record.metadata)
        .sort((left, right) => left.createdAt - right.createdAt);
      return { notifications, activeCount: notifications.length };
    }

    async function closeEventUnlocked(notificationId, byUser, reason) {
      const session = await readSession();
      const record = session.records[notificationId];
      if (!record) return;
      delete session.records[notificationId];
      for (const [requestId, request] of Object.entries(session.requests)) {
        if (request.notificationId === notificationId) delete session.requests[requestId];
      }
      await writeSession(session);
      emit(
        "closed",
        {
          notificationId,
          createdAt: record.metadata.createdAt,
          byUser: Boolean(byUser),
          reason,
        },
        `user-notification-closed:${notificationId}`,
      );
    }

    async function closeUnlocked(params) {
      exactKeys(params, ["notificationId"], "notification_payload_unsupported");
      if (
        typeof params.notificationId !== "string" ||
        !NOTIFICATION_ID.test(params.notificationId)
      ) {
        throw new Error("notification_id_invalid");
      }
      const [policy, authorization] = await Promise.all([readPolicy(), authorizationState()]);
      if (
        !authorization.permissionGranted ||
        authorization.browserPermissionLevel !== "granted" ||
        !policy.enabled
      ) {
        throw new Error("notification_not_authorized");
      }
      const session = await reconcileUnlocked();
      if (!session.records[params.notificationId]) throw new Error("notification_not_active");
      const cleared = await browser.notifications.clear(params.notificationId);
      if (!cleared) throw new Error("notification_not_active");
      await closeEventUnlocked(params.notificationId, false, "requested");
      return { notificationId: params.notificationId, closeRequested: true };
    }

    async function clearActiveUnlocked(reason, preserveRates) {
      const session = await readSession();
      const ids = Object.keys(session.records);
      await Promise.all(
        ids.map(async (notificationId) => {
          try {
            await browser.notifications.clear(notificationId);
          } catch {
            /* Revocation can race cleanup; extension metadata is still discarded below. */
          }
        }),
      );
      for (const notificationId of ids) {
        const record = session.records[notificationId];
        if (!record) continue;
        emit(
          "closed",
          {
            notificationId,
            createdAt: record.metadata.createdAt,
            byUser: false,
            reason,
          },
          `user-notification-closed:${notificationId}`,
        );
      }
      if (preserveRates) {
        session.records = {};
        session.requests = {};
        await writeSession(session);
      } else {
        await browser.storage.session.remove(SESSION_KEY);
      }
      return ids.length;
    }

    async function disconnectUnlocked(resetPolicy = true) {
      await clearActiveUnlocked("disconnected", false);
      if (resetPolicy) await writePolicy(DEFAULT_POLICY);
      return statusUnlocked();
    }

    async function initialize() {
      if (browser.storage.session.setAccessLevel) {
        await browser.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      }
      await serialize(async () => {
        if ((await authorizationState()).permissionGranted) await reconcileUnlocked();
        else await browser.storage.session.remove(SESSION_KEY);
      });
    }

    browser.notifications.onClicked.addListener((notificationId) => {
      if (!NOTIFICATION_ID.test(notificationId)) return;
      void serialize(async () => {
        const session = await reconcileUnlocked();
        const record = session.records[notificationId];
        if (!record) return;
        emit(
          "activated",
          {
            notificationId,
            createdAt: record.metadata.createdAt,
          },
          `user-notification-activated:${notificationId}:${now()}`,
        );
      });
    });
    browser.notifications.onClosed.addListener((notificationId, byUser) => {
      if (!NOTIFICATION_ID.test(notificationId)) return;
      void serialize(() => closeEventUnlocked(notificationId, byUser, byUser ? "user" : "system"));
    });

    return Object.freeze({
      initialize,
      status: () => serialize(statusUnlocked),
      configure: (params) => serialize(() => configureUnlocked(params)),
      show: (params) => serialize(() => showUnlocked(params)),
      active: () => serialize(activeUnlocked),
      close: (params) => serialize(() => closeUnlocked(params)),
      disconnect: () => serialize(() => disconnectUnlocked(false)),
      reset: () => serialize(() => disconnectUnlocked(true)),
      transportDisconnected: () => serialize(() => disconnectUnlocked(false)),
      permissionRevoked: () =>
        serialize(async () => {
          await disconnectUnlocked(true);
          return statusUnlocked();
        }),
      constants: Object.freeze({
        MAX_TITLE_CODE_POINTS,
        MAX_TITLE_UTF8_BYTES,
        MAX_BODY_CODE_POINTS,
        MAX_UTF8_BYTES,
        MAX_ACTIVE,
        MAX_PER_MINUTE,
        MAX_PER_HOUR,
      }),
    });
  }

  root.CommandAgiUserNotifications = Object.freeze({
    createController,
    normalizeShowPayload,
    normalizePolicy,
    constants: Object.freeze({
      POLICY_KEY,
      SESSION_KEY,
      MAX_TITLE_CODE_POINTS,
      MAX_TITLE_UTF8_BYTES,
      MAX_BODY_CODE_POINTS,
      MAX_UTF8_BYTES,
      MAX_ACTIVE,
      MAX_PER_MINUTE,
      MAX_PER_HOUR,
    }),
  });
})(globalThis);
