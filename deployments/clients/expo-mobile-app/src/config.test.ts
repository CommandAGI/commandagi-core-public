/**
 * config behavior with a mocked keychain. We back expo-secure-store with an in-memory map so we can
 * assert the get/set/clear semantics and the default-URL fallbacks without touching native code.
 */
// `mock`-prefixed names are the one exception jest-hoist allows a mock factory to reference.
const mockStore = new Map<string, string>();

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(async (k: string) => (mockStore.has(k) ? mockStore.get(k)! : null)),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockStore.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockStore.delete(k);
  }),
}));

import {
  DEFAULT_BASE_URL,
  DEFAULT_WEB_URL,
  clearApiKey,
  clearSession,
  getApiKey,
  getBaseUrl,
  getRefreshToken,
  getWebUrl,
  setApiKey,
  setBaseUrl,
  setRefreshToken,
  setWebUrl,
} from "./config";

beforeEach(() => mockStore.clear());

describe("api key", () => {
  it("round-trips and clears", async () => {
    expect(await getApiKey()).toBeNull();
    await setApiKey("cagi_abc123");
    expect(await getApiKey()).toBe("cagi_abc123");
    await clearApiKey();
    expect(await getApiKey()).toBeNull();
  });
});

describe("refresh token", () => {
  it("round-trips", async () => {
    expect(await getRefreshToken()).toBeNull();
    await setRefreshToken("cagirefresh_xyz");
    expect(await getRefreshToken()).toBe("cagirefresh_xyz");
  });
});

describe("base/web url defaults", () => {
  it("returns defaults when unset", async () => {
    expect(await getBaseUrl()).toBe(DEFAULT_BASE_URL);
    expect(await getWebUrl()).toBe(DEFAULT_WEB_URL);
  });

  it("returns stored values once set", async () => {
    await setBaseUrl("https://api-dev.commandagi.com");
    await setWebUrl("https://dev.commandagi.com");
    expect(await getBaseUrl()).toBe("https://api-dev.commandagi.com");
    expect(await getWebUrl()).toBe("https://dev.commandagi.com");
  });
});

describe("clearSession", () => {
  it("clears credentials but keeps endpoint preferences", async () => {
    await setApiKey("cagi_k");
    await setRefreshToken("cagirefresh_r");
    await setBaseUrl("https://api-dev.commandagi.com");

    await clearSession();

    expect(await getApiKey()).toBeNull();
    expect(await getRefreshToken()).toBeNull();
    // endpoints are preferences, not credentials — preserved
    expect(await getBaseUrl()).toBe("https://api-dev.commandagi.com");
  });
});
