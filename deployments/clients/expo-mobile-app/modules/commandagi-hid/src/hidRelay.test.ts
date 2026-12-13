// `expo`'s entrypoint is ESM and jest-expo/node does not transform it, so the accessor's one import
// is stubbed here. `requireOptionalNativeModule` returning null is ALSO the truth in this
// environment — there is no native module in node — so the stub is the honest value, not a fiction.
jest.mock("expo", () => ({ requireOptionalNativeModule: () => null }), { virtual: true });

import { localHidRelay, hidRelaySupported } from "../index";
import { __setNativeModuleForTests, type CommandagiHidNativeModule } from "./CommandagiHidModule";
import { controlActionToHid } from "@commandagi/primitives";

/**
 * The relay's REPORTABLE behaviour, tested where it is pure.
 *
 * Everything below is logic that would otherwise only fail on a physical phone paired to a physical
 * host — a keycode table, a gesture decomposition, a held-button lifecycle. Those are exactly the
 * things that must not be validated by hand on a device, because the failure mode is a chord that
 * types the wrong glyph into somebody's real screen.
 */

interface Call {
  fn: string;
  args: unknown[];
}

function fakeNative(supported = true): { mod: CommandagiHidNativeModule; calls: Call[] } {
  const calls: Call[] = [];
  const rec =
    (fn: string) =>
    async (...args: unknown[]) => {
      calls.push({ fn, args });
      return true;
    };
  return {
    calls,
    mod: {
      isSupported: () => supported,
      isConnected: () => true,
      connectedHostName: () => "iPhone",
      register: rec("register"),
      unregister: rec("unregister"),
      moveTo: rec("moveTo"),
      move: rec("move"),
      buttonDown: rec("buttonDown"),
      buttonUp: rec("buttonUp"),
      scroll: rec("scroll"),
      key: rec("key"),
    } as unknown as CommandagiHidNativeModule,
  };
}

afterEach(() => __setNativeModuleForTests(null));

describe("localHidRelay", () => {
  it("is null when the device cannot be a peripheral, so a caller can offer something else", () => {
    __setNativeModuleForTests(null);
    expect(localHidRelay()).toBeNull();
    expect(hidRelaySupported()).toBe(false);

    // The iOS shape: the module IS linked, and answers false. Both paths must read the same.
    const { mod } = fakeNative(false);
    __setNativeModuleForTests(mod);
    expect(localHidRelay()).toBeNull();
    expect(hidRelaySupported()).toBe(false);
  });

  it("decomposes a double-click into two full press/release pairs", async () => {
    // A host counts presses, not clicks. Sending one report with a "count" would register as a single
    // tap, which is the difference between opening a file and selecting it.
    const { mod, calls } = fakeNative();
    __setNativeModuleForTests(mod);
    await localHidRelay()!.send({ t: "click", button: "left", count: 2 });
    expect(calls.map((c) => c.fn)).toEqual(["buttonDown", "buttonUp", "buttonDown", "buttonUp"]);
    expect(calls.every((c) => c.args[0] === 0)).toBe(true);
  });

  it("keeps a drag's button held between the move reports", async () => {
    // `down` then `moveTo` then `up` — if `moveTo` cleared the held mask the drag would become a
    // click followed by a hover, and nothing would move.
    const { mod, calls } = fakeNative();
    __setNativeModuleForTests(mod);
    const relay = localHidRelay()!;
    await relay.send({ t: "down", button: "left" });
    await relay.send({ t: "moveTo", x: 0.5, y: 0.25 });
    await relay.send({ t: "up", button: "left" });
    expect(calls.map((c) => c.fn)).toEqual(["buttonDown", "moveTo", "buttonUp"]);
    // A bare move never presses: the tip stays up.
    expect(calls[1].args).toEqual([0.5, 0.25, false]);
  });

  it("maps the right button to its own index rather than defaulting to left", async () => {
    const { mod, calls } = fakeNative();
    __setNativeModuleForTests(mod);
    await localHidRelay()!.send({ t: "down", button: "right" });
    expect(calls[0].args[0]).toBe(1);
  });

  it("types a shifted character with the shift modifier, not a different key", async () => {
    const { mod, calls } = fakeNative();
    __setNativeModuleForTests(mod);
    await localHidRelay()!.send({ t: "type", text: "aA!" });
    // 'a' = 0x04 unmodified; 'A' = same keycode WITH shift; '!' = the '1' key with shift.
    expect(calls.map((c) => c.args)).toEqual([
      [0x00, [0x04]],
      [0x02, [0x04]],
      [0x02, [0x1e]],
    ]);
  });

  it("drops a character it cannot type instead of substituting one", async () => {
    // Typing the wrong glyph is worse than typing nothing: an agent can detect an empty field, but not
    // a field that quietly says something else.
    const { mod, calls } = fakeNative();
    __setNativeModuleForTests(mod);
    await localHidRelay()!.send({ t: "type", text: "a€b" });
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.args[1])).toEqual([[0x04], [0x05]]);
  });

  it("lowers a chord to modifiers plus one key", async () => {
    const { mod, calls } = fakeNative();
    __setNativeModuleForTests(mod);
    await localHidRelay()!.send({ t: "key", key: "ctrl+shift+t" });
    expect(calls[0].args).toEqual([0x01 | 0x02, [0x17]]);
  });

  it("accepts whatever the platform-wide lowering produces, so the vocabularies cannot drift", async () => {
    // `controlActionToHid` is what every OTHER surface uses to turn a canonical control action into an
    // intent. If this relay could not consume its output, the abstraction would be a second dialect.
    const { mod, calls } = fakeNative();
    __setNativeModuleForTests(mod);
    const relay = localHidRelay()!;
    for (const action of [
      { type: "click", x: 100, y: 200 },
      { type: "type", text: "hi" },
      { type: "scroll", dy: 3 },
    ]) {
      const intent = controlActionToHid(action, { width: 1280, height: 800 });
      if (intent) await relay.send(intent);
    }
    expect(calls.length).toBeGreaterThan(0);
  });
});
