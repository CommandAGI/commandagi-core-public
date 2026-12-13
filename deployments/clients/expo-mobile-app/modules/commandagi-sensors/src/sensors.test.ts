/**
 * Pure-logic tests for the native sensor bridge's TS glue. The native module is mocked via the
 * `__setNativeModuleForTests` seam (and `expo`'s `requireOptionalNativeModule` is mocked to return
 * null at import time), so no native code (ARKit / ARCore / CoreBluetooth) is touched. We exercise:
 *  - capability gating (unsupported when the module is unlinked / reports false),
 *  - cagipcd1 base64 passthrough (the bytes the native layer emits are forwarded verbatim),
 *  - force-v1 JSON → readings mapping (including malformed / sparse handling).
 */

// requireOptionalNativeModule returns null when unlinked (the default in jest-expo/node).
jest.mock("expo", () => ({
  requireOptionalNativeModule: () => null,
}));

import {
  __setNativeModuleForTests,
  isLidarSupported,
  startDepth,
  stopDepth,
  pullPointCloud,
  isForceAvailable,
  pullForce,
  getStorefrontCountry,
  NativeLidarBackend,
  makeNativeLidarBackend,
  PhoneForceSource,
  parseForceV1,
  type CommandagiSensorsNativeModule,
} from "../index";

function nativeMock(
  over: Partial<CommandagiSensorsNativeModule> = {},
): CommandagiSensorsNativeModule {
  return {
    isLidarSupported: async () => true,
    startDepth: async () => {},
    stopDepth: async () => {},
    pullPointCloud: async () => null,
    isForceAvailable: async () => false,
    pullForce: async () => null,
    isScreenCaptureSupported: async () => false,
    startScreenCapture: async () => false,
    stopScreenCapture: async () => {},
    pullScreenFrame: async () => null,
    storefrontCountry: async () => null,
    ...over,
  };
}

afterEach(() => {
  __setNativeModuleForTests(null);
});

describe("capability gating (no native module linked)", () => {
  it("reports lidar unsupported and pulls null when the module is unlinked", async () => {
    __setNativeModuleForTests(null);
    expect(await isLidarSupported()).toBe(false);
    expect(await pullPointCloud()).toBeNull();
    expect(await isForceAvailable()).toBe(false);
    expect(await pullForce()).toBeNull();
    // start/stop are safe no-ops.
    await expect(startDepth()).resolves.toBeUndefined();
    await expect(stopDepth()).resolves.toBeUndefined();
  });

  it("makeNativeLidarBackend returns undefined when unlinked (keeps the stub)", () => {
    __setNativeModuleForTests(null);
    expect(makeNativeLidarBackend()).toBeUndefined();
  });

  it("storefrontCountry is null when unlinked", async () => {
    __setNativeModuleForTests(null);
    expect(await getStorefrontCountry()).toBeNull();
  });
});

describe("storefront country (Apple payment jurisdiction)", () => {
  it("normalizes a valid storefront code to upper-case", async () => {
    __setNativeModuleForTests(nativeMock({ storefrontCountry: async () => "usa" }));
    expect(await getStorefrontCountry()).toBe("USA");
  });

  it("rejects malformed / empty codes (→ null, so the caller falls back to locale)", async () => {
    __setNativeModuleForTests(nativeMock({ storefrontCountry: async () => "United States" }));
    expect(await getStorefrontCountry()).toBeNull();
    __setNativeModuleForTests(nativeMock({ storefrontCountry: async () => "" }));
    expect(await getStorefrontCountry()).toBeNull();
  });

  it("swallows native errors (→ null)", async () => {
    __setNativeModuleForTests(
      nativeMock({
        storefrontCountry: async () => {
          throw new Error("StoreKit unavailable");
        },
      }),
    );
    expect(await getStorefrontCountry()).toBeNull();
  });
});

describe("lidar wrapper + NativeLidarBackend", () => {
  it("reflects native isLidarSupported and starts depth on first support check", async () => {
    let started = 0;
    __setNativeModuleForTests(
      nativeMock({ isLidarSupported: async () => true, startDepth: async () => void started++ }),
    );
    const backend = new NativeLidarBackend();
    expect(await backend.isSupported()).toBe(true);
    expect(await backend.isSupported()).toBe(true);
    expect(started).toBe(1); // depth session started once, lazily
  });

  it("does not start depth when the embodiment is unsupported", async () => {
    let started = 0;
    __setNativeModuleForTests(
      nativeMock({ isLidarSupported: async () => false, startDepth: async () => void started++ }),
    );
    const backend = new NativeLidarBackend();
    expect(await backend.isSupported()).toBe(false);
    expect(started).toBe(0);
  });

  it("passes the cagipcd1 base64 through verbatim with format 'cagipcd1'", async () => {
    const blob = "Q0FHSVBDRDEAAAA="; // arbitrary base64 — the native layer owns the bytes
    __setNativeModuleForTests(nativeMock({ pullPointCloud: async () => blob }));
    const backend = new NativeLidarBackend();
    expect(await backend.pullPointCloud()).toEqual({ base64: blob, format: "cagipcd1" });
  });

  it("returns null from the backend when the native layer has no frame", async () => {
    __setNativeModuleForTests(nativeMock({ pullPointCloud: async () => null }));
    const backend = new NativeLidarBackend();
    expect(await backend.pullPointCloud()).toBeNull();
  });

  it("dispose stops the depth session only after it was started", async () => {
    let stopped = 0;
    __setNativeModuleForTests(
      nativeMock({ isLidarSupported: async () => true, stopDepth: async () => void stopped++ }),
    );
    const backend = new NativeLidarBackend();
    await backend.dispose();
    expect(stopped).toBe(0); // never started → nothing to stop
    await backend.isSupported();
    await backend.dispose();
    expect(stopped).toBe(1);
  });

  it("swallows native errors and degrades to unsupported/null", async () => {
    __setNativeModuleForTests(
      nativeMock({
        isLidarSupported: async () => {
          throw new Error("ar boom");
        },
        pullPointCloud: async () => {
          throw new Error("pull boom");
        },
      }),
    );
    expect(await isLidarSupported()).toBe(false);
    expect(await pullPointCloud()).toBeNull();
  });
});

describe("parseForceV1 (force JSON → readings)", () => {
  it("maps a full force-v1 frame into a ForceSample", () => {
    const json = JSON.stringify({
      readings: [
        { id: "thumb", pos: [0, 0, 0], f: [0, 0, 1.5], n: 1.5, unit: "N" },
        { id: "index", n: 0.2, unit: "N" },
      ],
      t: 123.4,
      frame: "glove",
    });
    expect(parseForceV1(json)).toEqual({
      readings: [
        { id: "thumb", pos: [0, 0, 0], f: [0, 0, 1.5], n: 1.5, unit: "N" },
        { id: "index", n: 0.2, unit: "N" },
      ],
      t: 123.4,
      frame: "glove",
    });
  });

  it("drops readings without a string id, keeps the valid ones", () => {
    const json = JSON.stringify({
      readings: [{ id: "ok", n: 1 }, { n: 2 }, { id: 5 }],
    });
    expect(parseForceV1(json)).toEqual({ readings: [{ id: "ok", n: 1 }] });
  });

  it("ignores malformed pos/f (wrong arity / non-numeric)", () => {
    const json = JSON.stringify({
      readings: [{ id: "a", pos: [1, 2], f: [1, 2, "x"], n: 3 }],
    });
    expect(parseForceV1(json)).toEqual({ readings: [{ id: "a", n: 3 }] });
  });

  it("returns null for invalid JSON, missing readings, or empty readings", () => {
    expect(parseForceV1("not json")).toBeNull();
    expect(parseForceV1(JSON.stringify({ t: 1 }))).toBeNull();
    expect(parseForceV1(JSON.stringify({ readings: [] }))).toBeNull();
    expect(parseForceV1(JSON.stringify({ readings: [{ n: 1 }] }))).toBeNull();
  });
});

describe("PhoneForceSource", () => {
  it("is unavailable when no peripheral is connected (native false)", async () => {
    __setNativeModuleForTests(nativeMock({ isForceAvailable: async () => false }));
    const src = new PhoneForceSource();
    expect(await src.available()).toBe(false);
  });

  it("is available and decodes force-v1 JSON into readings when connected", async () => {
    __setNativeModuleForTests(
      nativeMock({
        isForceAvailable: async () => true,
        pullForce: async () => JSON.stringify({ readings: [{ id: "tip", n: 2, unit: "N" }], t: 9 }),
      }),
    );
    const src = new PhoneForceSource();
    expect(await src.available()).toBe(true);
    expect(await src.pull()).toEqual({ readings: [{ id: "tip", n: 2, unit: "N" }], t: 9 });
  });

  it("pulls null when the native layer has no force frame", async () => {
    __setNativeModuleForTests(nativeMock({ pullForce: async () => null }));
    const src = new PhoneForceSource();
    expect(await src.pull()).toBeNull();
  });

  it("pulls null (not a throw) on malformed force JSON", async () => {
    __setNativeModuleForTests(nativeMock({ pullForce: async () => "{ broken" }));
    const src = new PhoneForceSource();
    expect(await src.pull()).toBeNull();
  });
});
