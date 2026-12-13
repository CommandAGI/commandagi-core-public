import { describe, expect, it } from "vitest";
import { agreementOfParts, explorerTx, intentFields, streamFactsOf } from "./agreement";

// The part the contract files an agreement's case with (api-worker routes/services/cases.ts).
const spec = {
  leaves: [
    { kind: "structural", id: "delivered", check: "artifact_present" },
    {
      kind: "stream",
      id: "cold-at-signing",
      stream: "cloud://home/u1/worlds/cell/runs/r1/streams/fridge-1.temp@host-a",
      at: "signed",
      beforeMs: 60000,
      pick: "last",
      kinds: ["state"],
      test: { field: "values.temp", op: "<=", value: 4 },
      require: { trust: ["commandagi-device"], anchored: true },
    },
  ],
  intents: {
    onPass: [
      { kind: "command", unit: "local://h1/home/shop/worlds/shop/world.tsx#cnc-1", channel: "gcode", verb: "send", record: { line: "M3" }, executor: "sha256:abababababababababababababababababababababababababababababababab", nonce: "0011223344556677" },
      { kind: "command", unit: "local://h1/home/shop/worlds/shop/world.tsx#cnc-1", channel: "gcode", verb: "stop", nonce: "0011223344556678" },
    ],
    onFail: [{ kind: "message", run: "local://h1/home/shop/worlds/shop/runs/r1", text: "", nonce: "0011223344556677" }],
  },
};
const part = { type: "text" as const, label: "agreement", text: JSON.stringify({ title: "keep it cold", brief: "b", evaluatorSpec: spec }) };

describe("an agreement's terms in its case", () => {
  it("reads the stream leaves with the schema's defaults, and checks every intent as signing does", () => {
    const terms = agreementOfParts([{ type: "text", text: "other" }, part])!;
    expect(terms.title).toBe("keep it cold");
    expect(terms.leaves).toHaveLength(1);
    expect(terms.leaves[0]).toMatchObject({ id: "cold-at-signing", afterMs: 0, require: { sealed: true, complete: true, anchored: true, hardwareKey: false, trust: ["commandagi-device"] } });
    expect(terms.intents.map((i) => [i.on, i.problem])).toEqual([
      ["pass", null],
      ["pass", expect.stringMatching(/an intent on a host names its executor key/)],
      ["fail", "a message names its run (an address) and its text"],
    ]);
    expect(intentFields(terms.intents[0]!.intent)).toEqual([
      ["unit", "local://h1/home/shop/worlds/shop/world.tsx#cnc-1"],
      ["channel", "gcode"],
      ["verb", "send"],
      ["record", '{"line":"M3"}'],
      ["executor", "sha256:abababababababababababababababababababababababababababababababab"],
    ]);
    expect(agreementOfParts([{ type: "text", text: "x" }])).toBeNull();
  });

  it("finds the facts the contract kept for a stream window", () => {
    expect(streamFactsOf({ type: "text", label: "stream cloud://home/u1/x", text: "facts" })).toBe("cloud://home/u1/x");
    expect(streamFactsOf({ type: "text", label: "agreement", text: "{}" })).toBeNull();
  });

  it("links a transaction to the explorer only on a chain it knows", () => {
    expect(explorerTx("5sig", "devnet")).toBe("https://explorer.solana.com/tx/5sig?cluster=devnet");
    expect(explorerTx("5sig", "mainnet-beta")).toBe("https://explorer.solana.com/tx/5sig");
    expect(explorerTx("5sig", null)).toBeNull();
    expect(explorerTx("5sig", "localnet")).toBeNull();
    expect(explorerTx(null, "devnet")).toBeNull();
  });
});
