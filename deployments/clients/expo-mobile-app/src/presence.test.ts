/**
 * Pure-logic tests for the presence (supplier availability) helpers. We stub the native modules the
 * module imports (expo-location / config) since only `buildPresencePayload` is exercised here — it's
 * pure and import-free.
 */
jest.mock("expo-location", () => ({
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  Accuracy: { Balanced: 3 },
}));
jest.mock("./config", () => ({
  getApiKey: jest.fn(),
  getBaseUrl: jest.fn(),
}));

import {
  buildPresencePayload,
  DEFAULT_CLASSES,
  DEFAULT_RADIUS_M,
  loadAvailabilityPrefs,
  saveAvailabilityPrefs,
} from "./presence";

describe("availability prefs persistence", () => {
  it("round-trips online + classes through the keychain", async () => {
    await saveAvailabilityPrefs({ online: true, classes: ["byo.robot", "seat.human"] });
    const got = await loadAvailabilityPrefs();
    expect(got).toEqual({ online: true, classes: ["byo.robot", "seat.human"] });
  });
  it("falls back to default classes when none were stored", async () => {
    await saveAvailabilityPrefs({ online: false, classes: [] });
    const got = await loadAvailabilityPrefs();
    expect(got?.online).toBe(false);
    expect(got?.classes).toEqual(DEFAULT_CLASSES.slice());
  });
});

describe("buildPresencePayload", () => {
  it("includes coords + accuracy when a fix is available", () => {
    const payload = buildPresencePayload({
      online: true,
      coords: { lat: 30.1, lng: -97.7, accuracyM: 12 },
    });
    expect(payload).toMatchObject({
      online: true,
      lat: 30.1,
      lng: -97.7,
      accuracyM: 12,
      radiusM: DEFAULT_RADIUS_M,
    });
    expect(payload.classes).toEqual([...DEFAULT_CLASSES]);
  });

  it("omits coordinate fields when there is no fix", () => {
    const payload = buildPresencePayload({ online: true, coords: null });
    expect(payload).not.toHaveProperty("lat");
    expect(payload).not.toHaveProperty("lng");
    expect(payload).not.toHaveProperty("accuracyM");
    expect(payload.online).toBe(true);
  });

  it("omits accuracyM when the coords lack it", () => {
    const payload = buildPresencePayload({ online: true, coords: { lat: 1, lng: 2 } });
    expect(payload.lat).toBe(1);
    expect(payload).not.toHaveProperty("accuracyM");
  });

  it("uses provided classes and radius", () => {
    const payload = buildPresencePayload({
      online: true,
      coords: { lat: 0, lng: 0 },
      radiusM: 1234,
      classes: ["robot.humanoid", "seat.human"],
    });
    expect(payload.radiusM).toBe(1234);
    expect(payload.classes).toEqual(["robot.humanoid", "seat.human"]);
  });

  it("falls back to default classes when an empty list is given", () => {
    const payload = buildPresencePayload({ online: true, classes: [] });
    expect(payload.classes).toEqual([...DEFAULT_CLASSES]);
  });

  it("copies the classes array (no shared reference)", () => {
    const classes = ["byo.robot"];
    const payload = buildPresencePayload({ online: true, classes });
    expect(payload.classes).not.toBe(classes);
    expect(payload.classes).toEqual(classes);
  });

  it("includes notifyEnabled only when provided", () => {
    expect(buildPresencePayload({ online: true })).not.toHaveProperty("notifyEnabled");
    expect(buildPresencePayload({ online: true, notifyEnabled: true }).notifyEnabled).toBe(true);
    expect(buildPresencePayload({ online: false, notifyEnabled: false }).notifyEnabled).toBe(false);
  });

  it("represents going offline", () => {
    const payload = buildPresencePayload({ online: false });
    expect(payload.online).toBe(false);
  });
});
