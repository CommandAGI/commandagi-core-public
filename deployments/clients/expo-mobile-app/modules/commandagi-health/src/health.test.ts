jest.mock("react-native-web", () => ({ Platform: { OS: "ios" } }), { virtual: true });
jest.mock("react-native-web/dist/exports/Platform", () => ({ OS: "ios" }), { virtual: true });
jest.mock("expo", () => ({ requireOptionalNativeModule: () => null }));

import { __setNativeModuleForTests, ReactNativeHealthShim, WELLNESS_DATA_TYPES } from "../index";

afterEach(() => __setNativeModuleForTests(null));

test("summary is bounded to 30 days before crossing the native shim", async () => {
  let range: [number, number] | null = null;
  __setNativeModuleForTests({
    providerId: async () => "apple-health",
    isAvailable: async () => true,
    status: async () => ({
      provider: "apple-health",
      available: true,
      sharingEnabled: true,
      granted: [],
    }),
    authorize: async () => ({
      provider: "apple-health",
      available: true,
      sharingEnabled: true,
      granted: [...WELLNESS_DATA_TYPES],
    }),
    disconnect: async () => ({
      provider: "apple-health",
      available: true,
      sharingEnabled: false,
      granted: [],
    }),
    summary: async (_id, from, to) => {
      range = [from, to];
      return { from, to, steps: 1 };
    },
  });
  const to = 100 * 24 * 60 * 60 * 1000;
  await new ReactNativeHealthShim("apple-health").call("summary", { from: 0, to });
  expect(range).toEqual([to - 30 * 24 * 60 * 60 * 1000, to]);
});

test("the shim rejects invalid ranges before native access", async () => {
  __setNativeModuleForTests({
    providerId: async () => "health-connect",
    isAvailable: async () => true,
    status: async () => ({
      provider: "health-connect",
      available: true,
      sharingEnabled: true,
      granted: [],
    }),
    authorize: async () => {
      throw new Error("unused");
    },
    disconnect: async () => {
      throw new Error("unused");
    },
    summary: async () => {
      throw new Error("unused");
    },
  });
  await expect(
    new ReactNativeHealthShim("health-connect").call("summary", { from: 10, to: 1 }),
  ).rejects.toThrow("health_summary_invalid_range");
});
