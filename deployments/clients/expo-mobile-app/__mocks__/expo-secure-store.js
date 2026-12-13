// Manual jest mock for expo-secure-store — auto-applied to every test (the native module can't load
// under jest-expo/node). Backs the keychain with an in-memory map so any module importing it (config,
// presence, …) is testable. Individual tests may still jest.mock() it for bespoke behavior.
const store = new Map();

module.exports = {
  getItemAsync: jest.fn(async (k) => (store.has(k) ? store.get(k) : null)),
  setItemAsync: jest.fn(async (k, v) => {
    store.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k) => {
    store.delete(k);
  }),
};
