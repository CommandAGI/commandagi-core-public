import { describe, expect, it } from "vitest";
import { Identity } from "@semaphore-protocol/identity";
import { anonymousUrl, ARTIFACTS_BASE, delayMs, identityFileText, inTree, parseIdentityFile, proverArtifacts, semaphoreDepth, IDENTITY_FILE_KIND } from "./anonymity";

describe("the identity file", () => {
  it("round-trips the identity, and refuses a file whose commitment does not match its key", () => {
    const id = new Identity();
    const text = identityFileText(id, new Date("2026-10-03T00:00:00Z"));
    const file = JSON.parse(text);
    expect(file.kind).toBe(IDENTITY_FILE_KIND);
    expect(file.commitment).toBe(id.commitment.toString());
    expect(parseIdentityFile(text)?.commitment).toBe(id.commitment);
    expect(parseIdentityFile(JSON.stringify({ ...file, commitment: "1" }))).toBeNull();
    expect(parseIdentityFile("not json")).toBeNull();
    expect(parseIdentityFile(JSON.stringify({ kind: "other", privateKey: file.privateKey }))).toBeNull();
  });
});

describe("where anonymous requests go", () => {
  it("through this page's public door, which carries no credential", () => {
    expect(anonymousUrl("/public/contract/x")).toBe("/platform/public/public/contract/x");
  });
});

describe("the prover's artifacts", () => {
  it("are this origin's, at the depth Semaphore's tree has", () => {
    expect(semaphoreDepth(0)).toBe(1);
    expect(semaphoreDepth(1)).toBe(1);
    expect(semaphoreDepth(2)).toBe(1);
    expect(semaphoreDepth(3)).toBe(2);
    expect(semaphoreDepth(4)).toBe(2);
    expect(semaphoreDepth(5)).toBe(3);
    expect(semaphoreDepth(1000)).toBe(10);
    expect(proverArtifacts(3)).toEqual({ wasm: "/packages/appkit/workbench/dist-apps/contract/semaphore/semaphore-2.wasm", zkey: "/packages/appkit/workbench/dist-apps/contract/semaphore/semaphore-2.zkey" });
    // Every depth names this origin: a proof never asks a third party for its keys.
    for (const size of [1, 2, 3, 7, 64, 4096]) {
      const { wasm, zkey } = proverArtifacts(size);
      expect([wasm.startsWith(ARTIFACTS_BASE + "/"), zkey.startsWith(ARTIFACTS_BASE + "/")]).toEqual([true, true]);
    }
  });
  it("match the depth a real Semaphore proof is made over", async () => {
    const { Group } = await import("@semaphore-protocol/group");
    for (const size of [1, 2, 3, 4, 5, 8, 9, 17, 33]) {
      const g = new Group(Array.from({ length: size }, (_, i) => new Identity(`member ${i}`).commitment));
      // generateProof reads the depth from the Merkle proof's siblings (a single leaf has none, and it proves at depth 1).
      const siblings = g.size > 1 ? g.generateMerkleProof(0).siblings.length : 1;
      expect([size, semaphoreDepth(size)]).toEqual([size, siblings]);
    }
  });
});

describe("the anonymity helpers", () => {
  it("knows whether this device's identity is in a pinned tree", () => {
    const id = new Identity();
    const tree = { kind: "human", at: 1, leaves: ["5", id.commitment.toString()], root: "r", size: 2 };
    expect(inTree(id, tree)).toBe(true);
    expect(inTree(new Identity(), tree)).toBe(false);
    expect(inTree(null, tree)).toBe(false);
    expect(inTree(id, null)).toBe(false);
  });
  it("waits a random time within the chosen bound", () => {
    expect(delayMs("none")).toBe(0);
    expect(delayMs("minutes", () => 0.5)).toBe(5 * 60_000);
    expect(delayMs("hour", () => 0.999)).toBeLessThan(60 * 60_000);
  });
});
