/**
 * THE RENTAL STANDBY STATE MACHINE.
 *
 * Renting a phone out is the one path where a stranger drives the hardware, so three properties of
 * the controller are worth pinning down away from any screen:
 *
 *  1. it registers a listing ONCE per install — a second toggle must reuse the persisted poll
 *     credentials, not mint another marketplace listing;
 *  2. it reports what is actually happening — waiting vs being driven by N renters;
 *  3. toggling off really takes the phone off the market, including when the user toggles off DURING
 *     registration (the window where a naive implementation leaves a loop polling behind their back).
 *
 * Driven through a real `StandbyLoop` with an injected `fetchImpl` (the option exists for this), so
 * the test exercises the actual poll/claim path rather than a second copy of it.
 */
// `./config` pulls expo-secure-store (globally mocked) — fine. `expo-crypto` is not on this path.
import type { ConnectCommand } from "@commandagi/host-core";
import * as SecureStore from "expo-secure-store";
import {
  RentalStandbyController,
  clearRentalCredentials,
  ensureRentalEmbodiment,
  loadRentalCredentials,
  registerRentalEmbodiment,
} from "./rental";
import { setApiKey, setBaseUrl } from "./config";
import type { PhoneScreenSessionController } from "./phoneScreen";
import { PhoneScreenCapture, makeRenterAdapters } from "./useStandbyHost";

/**
 * A stand-in for the platform WebSocket. `StandbyLoop` hands a claimed connect command to a
 * `HostClient`, which opens one — without a global there is an unhandled rejection and the "renting"
 * transition can't be observed. Nothing is asserted about it; it only has to exist and stay inert.
 */
class InertWebSocket {
  static readonly CONNECTING = 0;
  readyState = 0;
  constructor(readonly url: string) {}
  addEventListener(): void {}
  removeEventListener(): void {}
  send(): void {}
  close(): void {}
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const REGISTRATION = {
  id: "rd_1",
  token: "runtime-token",
  pollUrl: "https://api.example.test/v1/rental-embodiments/rd_1/poll",
};

const CONNECT: ConnectCommand = {
  controlUrl: "https://api.example.test/rt/run/thr_1",
  token: "thread-token",
  threadId: "thr_1",
  embodimentId: "emb_1",
};

/** A fetch that answers registration once and then serves a scripted queue of poll results. */
function fakeFetch(pollQueue: ConnectCommand[][]): jest.Mock & {
  registrations: number;
  polls: number;
} {
  const fn = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/v1/rental-embodiments")) {
      fn.registrations += 1;
      return jsonResponse(REGISTRATION);
    }
    fn.polls += 1;
    return jsonResponse({ commands: pollQueue.shift() ?? [] });
  }) as jest.Mock & { registrations: number; polls: number };
  fn.registrations = 0;
  fn.polls = 0;
  return fn;
}

function controller(fetchImpl: typeof fetch): RentalStandbyController {
  return new RentalStandbyController({
    embodimentName: "My phone",
    fetchImpl,
    pollIntervalMs: 5,
    // The renter-facing set: screen + input. Stubs here — WHAT is in this object is asserted by the
    // withheld-capability test below, which is the safety-relevant half.
    makeAdapters: () => ({
      capture: {
        screenshot: async () => ({ base64: "x", mime: "image/jpeg", width: 1, height: 1 }),
      },
      input: { execute: () => {} },
    }),
  });
}

/** Spin the event loop until `predicate` holds or the budget runs out. */
async function until(predicate: () => boolean, budgetMs = 500): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for the expected state");
    await new Promise((r) => setTimeout(r, 2));
  }
}

beforeEach(async () => {
  await clearRentalCredentials();
  await setApiKey("cagi_test");
  await setBaseUrl("https://api.example.test");
  (globalThis as { WebSocket?: unknown }).WebSocket = InertWebSocket;
});

describe("rental credentials", () => {
  it("registers as kind=phone and persists the poll credentials", async () => {
    const f = fakeFetch([]);
    const creds = await ensureRentalEmbodiment("My phone", {
      fetchImpl: f as unknown as typeof fetch,
    });

    expect(creds).toEqual(REGISTRATION);
    const [, init] = f.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("POST");
    // A kind the API does not recognise silently registers this handset as a ROBOT.
    expect(JSON.parse(String(init.body))).toEqual({ kind: "phone", name: "My phone" });
    expect(await loadRentalCredentials()).toEqual(REGISTRATION);
  });

  it("reuses the persisted listing instead of registering a second one", async () => {
    const f = fakeFetch([]);
    await ensureRentalEmbodiment("My phone", { fetchImpl: f as unknown as typeof fetch });
    await ensureRentalEmbodiment("My phone", { fetchImpl: f as unknown as typeof fetch });
    expect(f.registrations).toBe(1);
  });

  it("refuses to register without a signed-in account", async () => {
    await SecureStore.deleteItemAsync("commandagi.apiKey");
    const f = fakeFetch([]);
    await expect(
      registerRentalEmbodiment("My phone", { fetchImpl: f as unknown as typeof fetch }),
    ).rejects.toThrow(/Sign in/);
    expect(f.registrations).toBe(0);
  });

  it("treats a corrupt keychain blob as 'never registered' rather than a broken listing", async () => {
    await SecureStore.setItemAsync("commandagi.rentalEmbodiment", "{not json");
    expect(await loadRentalCredentials()).toBeNull();
  });
});

describe("RentalStandbyController", () => {
  it("registers once, goes online, reports renting to N, and stops", async () => {
    const f = fakeFetch([[], [CONNECT]]);
    const c = controller(f as unknown as typeof fetch);
    const seen: string[] = [];
    c.subscribe((s) => seen.push(`${s.state}:${s.activeRentals}`));

    expect(c.snapshot().state).toBe("off");
    await c.start();

    await until(() => c.snapshot().state === "online");
    expect(c.snapshot().activeRentals).toBe(0);

    await until(() => c.snapshot().state === "renting");
    expect(c.snapshot().activeRentals).toBe(1);

    c.stop();
    expect(c.snapshot()).toEqual({ state: "off", activeRentals: 0, error: null });
    expect(f.registrations).toBe(1);
    expect(seen[0]).toBe("off:0");
    expect(seen).toContain("connecting:0");
    expect(seen).toContain("renting:1");

    // Stopped means stopped: no further polls after the loop is torn down.
    const pollsAtStop = f.polls;
    await new Promise((r) => setTimeout(r, 30));
    expect(f.polls).toBe(pollsAtStop);
  });

  it("does not re-register when availability is toggled off and on again", async () => {
    const f = fakeFetch([[], [], [], []]);
    const c = controller(f as unknown as typeof fetch);
    await c.start();
    await until(() => c.snapshot().state === "online");
    c.stop();
    await c.start();
    await until(() => c.snapshot().state === "online");
    c.stop();
    expect(f.registrations).toBe(1);
  });

  it("surfaces a registration failure as an error state and lists nothing", async () => {
    const f = jest.fn(async () => jsonResponse({ error: "no_worker_account" }, 403));
    const c = controller(f as unknown as typeof fetch);
    await c.start();
    expect(c.snapshot().state).toBe("error");
    expect(c.snapshot().error).toBe("no_worker_account");
    expect(await loadRentalCredentials()).toBeNull();
  });

  it("does not start polling when the user toggles off during registration", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/v1/rental-embodiments")) {
        await gate;
        return jsonResponse(REGISTRATION);
      }
      return jsonResponse({ commands: [] });
    });
    const c = controller(f as unknown as typeof fetch);
    const started = c.start();
    expect(c.snapshot().state).toBe("connecting");
    c.stop();
    release();
    await started;

    expect(c.snapshot().state).toBe("off");
    await new Promise((r) => setTimeout(r, 30));
    // One call: the registration itself. Never a poll — the loop was never started.
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("the renter capability boundary", () => {
  /**
   * The list below is NOT read off the current output — it is every optional slot `StandbyOptions`
   * offers a host (packages/runtime/host-core/src/standby.ts), minus the three this product deliberately
   * rents out. If host-core grows a new capability, this stays the statement of intent: a stranger
   * gets the screen and the ability to touch it, and a new slot has to be argued for explicitly.
   */
  const WITHHELD = [
    "windows",
    "files",
    "shell",
    "processes",
    "audio",
    "lidar",
    "terminals",
    "tabBridge",
  ] as const;

  const session = {
    pullFrame: async () => "AAAA",
    status: () => ({ captureEnabled: true }),
    stop: async () => {},
  } as unknown as PhoneScreenSessionController;

  it("offers a renter the screen, input and the a11y tree of that screen — nothing else", () => {
    const a11y = { execute: () => {}, capture: async () => ({}) };
    const adapters = makeRenterAdapters({
      screenSession: session,
      control: { input: a11y as never, structure: a11y as never },
    }) as Record<string, unknown>;

    expect(adapters.capture).toBeDefined();
    expect(adapters.input).toBe(a11y);
    expect(adapters.structure).toBe(a11y);
    for (const slot of WITHHELD) expect(adapters[slot]).toBeUndefined();
  });

  it("offers no UI tree when a relay (not accessibility) is the control path", () => {
    const relay = { execute: () => {} };
    const adapters = makeRenterAdapters({
      screenSession: session,
      control: { input: relay as never },
    }) as Record<string, unknown>;
    expect(adapters.input).toBe(relay);
    expect(adapters.structure).toBeUndefined();
  });

  it("keeps the owner's screen session running when a rental's capture is disposed", async () => {
    const stop = jest.fn(async () => {});
    const owner = {
      pullFrame: async () => "AAAA",
      stop,
    } as unknown as PhoneScreenSessionController;
    const capture = new PhoneScreenCapture(owner);
    await capture.dispose();
    // One renter disconnecting must not revoke the owner's grant (or a second renter's stream).
    expect(stop).not.toHaveBeenCalled();
  });

  it("fails loudly rather than streaming a blank frame when the screen grant is not live", async () => {
    const dark = { pullFrame: async () => null } as unknown as PhoneScreenSessionController;
    await expect(new PhoneScreenCapture(dark).screenshot()).rejects.toThrow(
      "screen_capture_not_running",
    );
  });
});
