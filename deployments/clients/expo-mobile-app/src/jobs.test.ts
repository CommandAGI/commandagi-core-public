/**
 * Pure-logic tests for the jobs (Exchange supplier) helpers: parsing/sorting the `/jobs/nearby`
 * response, distance derivation/formatting, and query building. The native module (config) is stubbed
 * since the functions under test are import-free.
 */
jest.mock("./config", () => ({
  getApiKey: jest.fn(),
  getBaseUrl: jest.fn(),
}));
// jobs.ts pulls DEFAULT_REGION from presence.ts, which imports the native expo-location module —
// stub it (the jest-expo/node preset doesn't transform that ESM) since none of it is under test here.
jest.mock("expo-location", () => ({
  requestForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  Accuracy: { Balanced: 3 },
}));
// jobs.ts also pulls `measureApi` from diagnostics.ts, which imports the native react-native AppState
// + expo modules the node preset can't resolve. Stub it — it just times the wrapped fn (not tested here).
jest.mock("./diagnostics", () => ({
  measureApi: (_label: string, fn: () => Promise<unknown>) => fn(),
}));

import {
  formatDistance,
  haversineMeters,
  jobEmbodimentKind,
  jobLabel,
  nearbyQuery,
  parseJob,
  parseNearbyJobs,
} from "./jobs";
import { DEFAULT_REGION } from "./presence";

describe("jobEmbodimentKind", () => {
  it("maps seat.* gigs to human", () => {
    expect(jobEmbodimentKind("seat.human")).toBe("human");
    expect(jobEmbodimentKind("seat.delivery")).toBe("human");
  });
  it("maps recording/camera/data-stream classes to camera", () => {
    expect(jobEmbodimentKind("byo.recording")).toBe("camera");
    expect(jobEmbodimentKind("data.stream")).toBe("camera");
    expect(jobEmbodimentKind("camera.head")).toBe("camera");
  });
  it("maps robots (incl. humanoid) to robot by default", () => {
    expect(jobEmbodimentKind("byo.robot")).toBe("robot");
    expect(jobEmbodimentKind("robot.humanoid")).toBe("robot");
    expect(jobEmbodimentKind("unknown.class")).toBe("robot");
  });
});

describe("haversineMeters", () => {
  it("is ~0 for the same point", () => {
    expect(haversineMeters({ lat: 30, lng: -97 }, { lat: 30, lng: -97 })).toBeCloseTo(0, 5);
  });

  it("approximates a known distance (Austin → Round Rock ~28 km)", () => {
    const d = haversineMeters({ lat: 30.2672, lng: -97.7431 }, { lat: 30.5083, lng: -97.6789 });
    expect(d).toBeGreaterThan(25_000);
    expect(d).toBeLessThan(32_000);
  });
});

describe("formatDistance", () => {
  it("renders meters under 1km", () => {
    expect(formatDistance(120)).toBe("120 m");
  });
  it("renders kilometers above 1km", () => {
    expect(formatDistance(3421)).toBe("3.4 km");
  });
  it("returns null when unknown", () => {
    expect(formatDistance(null)).toBeNull();
    expect(formatDistance(NaN)).toBeNull();
  });
});

describe("parseJob", () => {
  it("parses a full job", () => {
    const job = parseJob({
      id: "o1",
      marketId: "mkt-1",
      resourceClass: "byo.robot",
      region: "us-central1",
      side: "bid",
      price: 5,
      qty: 2,
      geo: { lat: 30, lng: -97, radiusM: 1000 },
      job: { label: "Fetch coffee", estMinutes: 10, setupCost: 1 },
      createdAt: 123,
    });
    expect(job).toMatchObject({
      id: "o1",
      marketId: "mkt-1",
      resourceClass: "byo.robot",
      price: 5,
      qty: 2,
      geo: { lat: 30, lng: -97, radiusM: 1000 },
      job: { label: "Fetch coffee", estMinutes: 10, setupCost: 1 },
    });
  });

  it("returns null without required id/resourceClass/marketId", () => {
    expect(parseJob({ resourceClass: "x" })).toBeNull();
    expect(parseJob({ id: "x" })).toBeNull();
    expect(parseJob({ id: "x", resourceClass: "x" })).toBeNull();
    expect(parseJob(null)).toBeNull();
    expect(parseJob("nope")).toBeNull();
  });

  it("defaults region/side/price/qty and drops a malformed geo", () => {
    const job = parseJob({ id: "o2", marketId: "mkt-1", resourceClass: "seat.human", geo: { lat: 1 } });
    expect(job).toMatchObject({
      region: DEFAULT_REGION,
      side: "bid",
      price: 0,
      qty: 1,
      createdAt: 0,
    });
    expect(job?.geo).toBeUndefined();
  });
});

describe("jobLabel", () => {
  it("prefers the explicit label", () => {
    expect(
      jobLabel({
        id: "a",
        marketId: "mkt-1",
        resourceClass: "byo.robot",
        region: "r",
        side: "bid",
        price: 0,
        qty: 1,
        job: { label: "Walk the dog" },
        createdAt: 0,
      }),
    ).toBe("Walk the dog");
  });

  it("humanizes the resource class as a fallback", () => {
    expect(
      jobLabel({
        id: "a",
        marketId: "mkt-1",
        resourceClass: "robot.humanoid",
        region: "r",
        side: "bid",
        price: 0,
        qty: 1,
        createdAt: 0,
      }),
    ).toBe("robot humanoid");
  });
});

describe("parseNearbyJobs", () => {
  const body = {
    jobs: [
      { id: "far", marketId: "mkt-1", resourceClass: "byo.robot", geo: { lat: 30.5, lng: -97 }, createdAt: 1 },
      { id: "near", marketId: "mkt-1", resourceClass: "byo.robot", geo: { lat: 30.01, lng: -97 }, createdAt: 2 },
      { id: "nogeo", marketId: "mkt-1", resourceClass: "byo.robot", createdAt: 5 },
      { id: "nogeo-older", marketId: "mkt-1", resourceClass: "byo.robot", createdAt: 3 },
      { bad: true },
    ],
  };

  it("sorts geolocated jobs nearest-first, then keyed jobs by newest", () => {
    const origin = { lat: 30, lng: -97 };
    const out = parseNearbyJobs(body, origin);
    expect(out.map((j) => j.id)).toEqual(["near", "far", "nogeo", "nogeo-older"]);
    // distances annotated for geo jobs, null otherwise
    expect(out[0].distanceM).not.toBeNull();
    expect(out[2].distanceM).toBeNull();
  });

  it("falls back to newest-first when there is no origin", () => {
    const out = parseNearbyJobs(body, null);
    expect(out.every((j) => j.distanceM === null)).toBe(true);
    expect(out.map((j) => j.id)).toEqual(["nogeo", "nogeo-older", "near", "far"]);
  });

  it("returns [] for a malformed body", () => {
    expect(parseNearbyJobs({}, null)).toEqual([]);
    expect(parseNearbyJobs(null, null)).toEqual([]);
    expect(parseNearbyJobs({ jobs: "x" }, null)).toEqual([]);
  });
});

describe("nearbyQuery", () => {
  it("builds a query with coords, radius, class and region", () => {
    const qs = nearbyQuery({
      lat: 30.1,
      lng: -97.7,
      radiusM: 5000,
      resourceClass: "byo.robot",
      region: "eu-west1",
    });
    const q = new URLSearchParams(qs);
    expect(q.get("lat")).toBe("30.1");
    expect(q.get("lng")).toBe("-97.7");
    expect(q.get("radiusM")).toBe("5000");
    expect(q.get("class")).toBe("byo.robot");
    expect(q.get("region")).toBe("eu-west1");
  });

  it("defaults region and omits absent fields", () => {
    const q = new URLSearchParams(nearbyQuery({}));
    expect(q.get("region")).toBe(DEFAULT_REGION);
    expect(q.has("lat")).toBe(false);
    expect(q.has("class")).toBe(false);
  });
});
