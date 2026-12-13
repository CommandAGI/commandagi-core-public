import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import type { EdgeIntegrationEvent } from "@commandagi/host-core";

import {
  DESKTOP_CLIPBOARD_GRANT_TTL_MS,
  DesktopClipboardProvider,
  MAX_DESKTOP_CLIPBOARD_CODE_POINTS,
  MAX_DESKTOP_CLIPBOARD_UTF8_BYTES,
  desktopClipboardPlatform,
  normalizeDesktopClipboardText,
  type DesktopClipboardBackend,
} from "./desktop-clipboard.js";

interface Harness {
  provider: DesktopClipboardProvider;
  reads: { count: number };
  writes: string[];
  policy: { read: boolean; write: boolean };
  clock: { now: number };
  timer: { callback?: () => void; delay?: number; cleared: number };
}

function harness(
  options: {
    text?: string;
    backend?: DesktopClipboardBackend | null;
    read?: boolean;
    write?: boolean;
  } = {},
): Harness {
  const reads = { count: 0 };
  const writes: string[] = [];
  const policy = { read: options.read ?? true, write: options.write ?? true };
  const clock = { now: 1_700_000_000_000 };
  const timer: { callback?: () => void; delay?: number; cleared: number } = { cleared: 0 };
  let randomByte = 0;
  const backend =
    options.backend === undefined
      ? {
          readText() {
            reads.count += 1;
            return options.text ?? "selected text";
          },
          writeText(text: string) {
            writes.push(text);
          },
        }
      : options.backend;
  const provider = new DesktopClipboardProvider({
    backend,
    policy: {
      readEnabled: () => policy.read,
      writeEnabled: () => policy.write,
    },
    platform: "macos",
    now: () => clock.now,
    secureRandomBytes: (length) => {
      randomByte += 1;
      return new Uint8Array(length).fill(randomByte);
    },
    setTimer: (callback, delay) => {
      timer.callback = callback;
      timer.delay = delay;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: () => {
      timer.cleared += 1;
    },
  });
  return { provider, reads, writes, policy, clock, timer };
}

test("declares stable desktop clipboard identity, event, availability, and metadata-only status", async () => {
  const { provider } = harness();
  assert.equal(provider.id, "clipboard-share");
  assert.equal(provider.shim, "clipboard-share/desktop-clipboard");
  assert.deepEqual(provider.events, ["clipboard-selection-ready"]);
  assert.equal(await provider.available(), true);
  assert.deepEqual(await provider.call("status", {}), {
    provider: "electron-main-clipboard",
    platform: "macos",
    readEnabled: true,
    writeEnabled: true,
    readAvailable: false,
    writeAvailable: true,
    readMode: "fresh-local-one-shot-grant",
    writeMode: "bounded-plain-text",
    mediaTypes: ["text/plain"],
    maxCodePoints: MAX_DESKTOP_CLIPBOARD_CODE_POINTS,
    maxUtf8Bytes: MAX_DESKTOP_CLIPBOARD_UTF8_BYTES,
    persistence: "none",
    pendingGrant: null,
  });
});

test("availability depends on the injected backend, while policy independently gates directions", async () => {
  const { provider } = harness({ backend: null, read: true, write: false });
  assert.equal(await provider.available(), false);
  assert.deepEqual(await provider.call("status", {}), {
    provider: "electron-main-clipboard",
    platform: "macos",
    readEnabled: true,
    writeEnabled: false,
    readAvailable: false,
    writeAvailable: false,
    readMode: "fresh-local-one-shot-grant",
    writeMode: "bounded-plain-text",
    mediaTypes: ["text/plain"],
    maxCodePoints: MAX_DESKTOP_CLIPBOARD_CODE_POINTS,
    maxUtf8Bytes: MAX_DESKTOP_CLIPBOARD_UTF8_BYTES,
    persistence: "none",
    pendingGrant: null,
  });
  assert.throws(() => provider.selectLocal(), /desktop_clipboard_unavailable/);
  await assert.rejects(
    provider.call("write-clipboard", { text: "hello" }),
    /desktop_clipboard_unavailable/,
  );
});

test("remote select is forbidden even with a backend and never reads ambient clipboard", async () => {
  const { provider, reads } = harness();
  await assert.rejects(provider.call("select-clipboard", {}), /user_initiated_operation_required/);
  await assert.rejects(
    provider.call("select-clipboard", { anything: true }),
    /user_initiated_operation_required/,
  );
  assert.equal(reads.count, 0);
});

test("a foreground selection creates a bounded grant and emits metadata only", async () => {
  const { provider, reads, timer } = harness({ text: "Cafe\u0301\r\nnext" });
  const events: EdgeIntegrationEvent[] = [];
  provider.subscribe((event) => events.push(event));

  const grant = provider.selectLocal();
  assert.match(grant.grantId, /^clipboard-grant-[a-f0-9]{32}$/u);
  assert.equal(grant.createdAt, 1_700_000_000_000);
  assert.equal(grant.expiresAt, grant.createdAt + DESKTOP_CLIPBOARD_GRANT_TTL_MS);
  assert.equal(grant.mediaType, "text/plain");
  assert.equal(grant.codePoints, 9);
  assert.equal(grant.utf8Bytes, 10);
  assert.equal(reads.count, 1);
  assert.equal(timer.delay, DESKTOP_CLIPBOARD_GRANT_TTL_MS);
  assert.deepEqual(events, [
    {
      event: "clipboard-selection-ready",
      payload: { grant },
      observedAt: grant.createdAt,
      id: `clipboard-selection-ready:${grant.grantId}`,
    },
  ]);
  assert.equal(JSON.stringify(events).includes("Café"), false);

  const status = await provider.call("status", {});
  assert.deepEqual(status, {
    provider: "electron-main-clipboard",
    platform: "macos",
    readEnabled: true,
    writeEnabled: true,
    readAvailable: true,
    writeAvailable: true,
    readMode: "fresh-local-one-shot-grant",
    writeMode: "bounded-plain-text",
    mediaTypes: ["text/plain"],
    maxCodePoints: MAX_DESKTOP_CLIPBOARD_CODE_POINTS,
    maxUtf8Bytes: MAX_DESKTOP_CLIPBOARD_UTF8_BYTES,
    persistence: "none",
    pendingGrant: grant,
  });
  assert.equal(JSON.stringify(status).includes("Café"), false);
  provider.clearGrant();
});

test("unsubscribe stops readiness delivery and a throwing subscriber cannot invalidate a grant", async () => {
  const { provider } = harness();
  const events: EdgeIntegrationEvent[] = [];
  provider.subscribe(() => {
    throw new Error("observer failure");
  });
  const unsubscribe = provider.subscribe((event) => events.push(event));
  const first = provider.selectLocal();
  assert.equal(events.length, 1);
  unsubscribe();
  const second = provider.selectLocal();
  assert.equal(events.length, 1);
  await assert.rejects(
    provider.call("read-selection", { grantId: first.grantId }),
    /clipboard_grant_missing_or_expired/,
  );
  assert.equal(
    ((await provider.call("read-selection", { grantId: second.grantId })) as { text: string }).text,
    "selected text",
  );
});

test("read-selection requires an exact fresh grant and consumes it atomically", async () => {
  const { provider } = harness({ text: "hello\rworld" });
  const grant = provider.selectLocal();
  await assert.rejects(
    provider.call("read-selection", { grantId: "bad" }),
    /clipboard_grant_id_invalid/,
  );
  await assert.rejects(
    provider.call("read-selection", { grantId: grant.grantId, extra: true }),
    /clipboard_payload_unsupported/,
  );
  assert.deepEqual(await provider.call("read-selection", { grantId: grant.grantId }), {
    ...grant,
    text: "hello\nworld",
  });
  await assert.rejects(
    provider.call("read-selection", { grantId: grant.grantId }),
    /clipboard_grant_missing_or_expired/,
  );
  assert.equal(
    ((await provider.call("status", {})) as { pendingGrant: unknown }).pendingGrant,
    null,
  );
});

test("replacement, expiry, read revocation, disconnect, and clearGrant erase only memory authority", async () => {
  const { provider, policy, clock, timer } = harness();
  const first = provider.selectLocal();
  const second = provider.selectLocal();
  assert.notEqual(second.grantId, first.grantId);
  await assert.rejects(
    provider.call("read-selection", { grantId: first.grantId }),
    /clipboard_grant_missing_or_expired/,
  );
  assert.equal(timer.cleared, 1);

  clock.now = second.expiresAt;
  assert.equal(
    ((await provider.call("status", {})) as { pendingGrant: unknown }).pendingGrant,
    null,
  );
  assert.equal(timer.cleared, 2);

  provider.selectLocal();
  policy.read = false;
  const revoked = (await provider.call("status", {})) as {
    readEnabled: boolean;
    readAvailable: boolean;
    pendingGrant: unknown;
  };
  assert.equal(revoked.readEnabled, false);
  assert.equal(revoked.readAvailable, false);
  assert.equal(revoked.pendingGrant, null);

  policy.read = true;
  provider.selectLocal();
  await provider.call("disconnect", {});
  assert.equal(
    ((await provider.call("status", {})) as { pendingGrant: unknown }).pendingGrant,
    null,
  );
  assert.deepEqual(policy, { read: true, write: true });
  assert.equal(provider.clearGrant(), true);
});

test("the timer expires only the grant it was created for", async () => {
  const { provider, timer } = harness();
  const first = provider.selectLocal();
  const firstTimer = timer.callback;
  const second = provider.selectLocal();
  firstTimer?.();
  assert.deepEqual(
    ((await provider.call("status", {})) as { pendingGrant: unknown }).pendingGrant,
    second,
  );
  timer.callback?.();
  assert.equal(
    ((await provider.call("status", {})) as { pendingGrant: unknown }).pendingGrant,
    null,
  );
  assert.notEqual(first.grantId, second.grantId);
});

test("writes are independently authorized, normalized, bounded, metadata-only, and exact", async () => {
  const { provider, writes, policy } = harness({ read: false, write: true });
  const result = await provider.call("write-clipboard", { text: "Cafe\u0301\r\nnext" });
  assert.deepEqual(result, {
    written: true,
    mediaType: "text/plain",
    codePoints: 9,
    utf8Bytes: 10,
  });
  assert.deepEqual(writes, ["Café\nnext"]);
  assert.equal(JSON.stringify(result).includes("Café"), false);
  await assert.rejects(
    provider.call("write-clipboard", { text: "ok", extra: true }),
    /clipboard_payload_unsupported/,
  );
  policy.write = false;
  await assert.rejects(
    provider.call("write-clipboard", { text: "no" }),
    /desktop_clipboard_write_disabled/,
  );
});

test("clipboard text rejects emptiness, controls, unpaired surrogates, and both size bounds", () => {
  assert.throws(() => normalizeDesktopClipboardText(" \r\n "), /clipboard_text_invalid/);
  assert.throws(() => normalizeDesktopClipboardText("secret\u202e"), /clipboard_text_invalid/);
  assert.throws(() => normalizeDesktopClipboardText("\ud800"), /clipboard_text_invalid/);
  assert.throws(
    () => normalizeDesktopClipboardText("a".repeat(MAX_DESKTOP_CLIPBOARD_CODE_POINTS + 1)),
    /clipboard_text_invalid/,
  );
  assert.throws(
    () => normalizeDesktopClipboardText("😀".repeat(MAX_DESKTOP_CLIPBOARD_CODE_POINTS)),
    /clipboard_text_invalid/,
  );
  assert.deepEqual(normalizeDesktopClipboardText("a".repeat(MAX_DESKTOP_CLIPBOARD_CODE_POINTS)), {
    text: "a".repeat(MAX_DESKTOP_CLIPBOARD_CODE_POINTS),
    codePoints: MAX_DESKTOP_CLIPBOARD_CODE_POINTS,
    utf8Bytes: MAX_DESKTOP_CLIPBOARD_CODE_POINTS,
  });
});

test("backend failures and unsupported calls are fixed, non-sensitive errors", async () => {
  const readFailure = harness({
    backend: {
      readText() {
        throw new Error("private backend details");
      },
      writeText() {},
    },
  }).provider;
  assert.throws(() => readFailure.selectLocal(), /desktop_clipboard_read_failed/);

  const writeFailure = harness({
    backend: {
      readText() {
        return "ok";
      },
      writeText() {
        throw new Error("private backend details");
      },
    },
  }).provider;
  await assert.rejects(
    writeFailure.call("write-clipboard", { text: "ok" }),
    /desktop_clipboard_write_failed/,
  );
  await assert.rejects(
    writeFailure.call("status", { extra: true }),
    /clipboard_payload_unsupported/,
  );
  await assert.rejects(writeFailure.call("unknown", {}), /unsupported_desktop_clipboard_operation/);
});

test("platform mapping is explicit and rejects unsupported deployment targets", () => {
  assert.equal(desktopClipboardPlatform("darwin"), "macos");
  assert.equal(desktopClipboardPlatform("win32"), "windows");
  assert.equal(desktopClipboardPlatform("linux"), "linux");
  assert.throws(
    () => desktopClipboardPlatform("freebsd"),
    /unsupported_desktop_clipboard_platform:freebsd/,
  );
});

test("embedded edge shims coexist in direct hosts and never enter rental standby", () => {
  const hostSource = readFileSync(new URL("../host.ts", import.meta.url), "utf8");
  const standbySource = readFileSync(
    new URL("../../../../../packages/runtime/host-core/src/standby.ts", import.meta.url),
    "utf8",
  );
  assert.match(hostSource, /edgeIntegrations\?: EdgeIntegrationProvider\[\]/);
  assert.match(hostSource, /edgeIntegrations: \[\.\.\.builtInEdgeIntegrations/);
  assert.match(hostSource, /new HostClient\(\{[\s\S]*?edgeIntegrations,/);
  assert.doesNotMatch(standbySource, /edgeIntegrations/);
});
