import { describe, expect, it } from "vitest";
import {
  SUBSTANTIVE_MUTATIONS,
  editGate as rawEditGate,
  isSubstantive,
  projectionPrompt,
  type GraphProjection,
} from "./graphEditability";

/** A test states its own strings — the sentence a binding that locked itself without a reason gets.
 *  Wrapped so every case supplies it, which is what the production callers do from their catalog. */
const READ_ONLY_FALLBACK = "This graph is open for reading only, so it cannot be edited here.";
const editGate = (input: Omit<Parameters<typeof rawEditGate>[0], "readOnlyFallback">) =>
  rawEditGate({ readOnlyFallback: READ_ONLY_FALLBACK, ...input });

// This gate replaced a flat `readOnly: true` on the one editor whose graph is derived. The thing worth
// pinning down is that the two reasons a graph might resist an edit — you may not write this document,
// versus this edit has no way back into the file — stayed SEPARATE. Collapsing them is how you end up
// either locking a document you own or silently writing one you don't. Each block has a control that
// fails if they were merged.

const projection: GraphProjection = {
  of: "the schematic and board",
  summary: "Editing it writes the change into the board, and the schematic no longer matches.",
  consequences: ["The schematic will disagree with the board until you redraw it."],
};

describe("editGate", () => {
  it("lets an authored graph through with no ceremony", () => {
    expect(editGate({ confirmed: false, mutation: "connect" })).toEqual({ kind: "allow" });
    expect(editGate({ projection: null, confirmed: false, mutation: "connect" })).toEqual({
      kind: "allow",
    });
  });

  it("asks once before the first edit of a projected graph", () => {
    expect(editGate({ projection, confirmed: false, mutation: "connect" })).toEqual({
      kind: "confirm",
      projection,
    });
  });

  it("stops asking once the user has said yes", () => {
    expect(editGate({ projection, confirmed: true, mutation: "connect" })).toEqual({
      kind: "allow",
    });
  });

  it("refuses a read-only binding with a reason, not silence", () => {
    const gate = editGate({ readOnly: true, confirmed: false, mutation: "connect" });
    expect(gate.kind).toBe("refuse");
    if (gate.kind === "refuse") expect(gate.reason).toMatch(/reading only/i);
  });

  it("prefers the editor's OWN reason, which is the one that says what to do about it", () => {
    const reason = "This project has no board yet. Add a board and the graph becomes editable.";
    const gate = editGate({
      readOnly: true,
      readOnlyReason: reason,
      confirmed: false,
      mutation: "connect",
    });
    expect(gate.kind === "refuse" && gate.reason).toBe(reason);
  });

  // Must-fail control: the reason is only ever shown for an actual refusal. A binding that carries one
  // but is not read-only must not be blocked by the mere presence of the string.
  it("ignores a reason on a binding that is not read-only", () => {
    expect(editGate({ readOnlyReason: "…", confirmed: false, mutation: "connect" })).toEqual({
      kind: "allow",
    });
  });

  // Must-fail control: PERMISSION outranks the projection handshake. A confirmed projection on a
  // document the user may not write must still refuse — if the two ever collapse into one flag, this
  // is the assertion that catches it.
  it("keeps refusing a read-only binding even after the projection was confirmed", () => {
    expect(
      editGate({ readOnly: true, projection, confirmed: true, mutation: "connect" }).kind,
    ).toBe("refuse");
  });

  // Must-fail control the other way: read-only must be about permission ALONE. A projection with no
  // read-only flag must never be turned into a refusal.
  it("never turns a projection into a refusal", () => {
    expect(editGate({ projection, confirmed: false, mutation: "connect" }).kind).not.toBe("refuse");
    expect(editGate({ projection, confirmed: true, mutation: "connect" }).kind).not.toBe("refuse");
  });
});

describe("moving a node is not editing the document", () => {
  it("never asks about a projection just because a node was dragged", () => {
    expect(editGate({ projection, confirmed: false, mutation: "move" })).toEqual({ kind: "allow" });
  });

  it("still refuses a move on a read-only binding — permission is about writes, not meaning", () => {
    expect(editGate({ readOnly: true, projection, confirmed: false, mutation: "move" }).kind).toBe(
      "refuse",
    );
  });

  it("treats every other mutation as substantive", () => {
    expect(isSubstantive("move")).toBe(false);
    for (const m of [
      "connect",
      "disconnect",
      "setParam",
      "addNode",
      "removeNode",
      "setMuted",
      "setOutput",
      "wrapNodes",
      "runNode",
      // The three verbs of an ordered input set: how many inputs a node has, and which one is first,
      // are facts about what it computes.
      "setPortCount",
      "removePort",
      "movePortBinding",
      "appendChannel",
    ] as const) {
      expect(isSubstantive(m)).toBe(true);
      expect(editGate({ projection, confirmed: false, mutation: m }).kind).toBe("confirm");
    }
  });

  // Must-fail control: the exemption is `move` and nothing else. If a second mutation ever slips out of
  // the substantive set, the count trips before anyone finds out by editing a board they meant to read.
  it("exempts exactly one mutation", () => {
    expect(SUBSTANTIVE_MUTATIONS.size).toBe(13);
    expect(SUBSTANTIVE_MUTATIONS.has("move" as never)).toBe(false);
  });
});

describe("projectionPrompt — what the sheet actually says", () => {
  // The four fixed lines are the caller's (they come from the catalog, in the viewer's language); what
  // this module owns is the SHAPE, and specifically what it does with the projection's own consequences.
  const copy = {
    title: "TITLE",
    body: "BODY",
    footer: "FOOTER",
    confirmLabel: "CONFIRM",
    cancelLabel: "CANCEL",
  };
  const prompt = projectionPrompt(projection, copy);

  it("passes the caller's sentences through untouched", () => {
    expect(prompt.title).toBe(copy.title);
    expect(prompt.body).toBe(copy.body);
    expect(prompt.footer).toBe(copy.footer);
    expect(prompt.confirmLabel).toBe(copy.confirmLabel);
    expect(prompt.cancelLabel).toBe(copy.cancelLabel);
  });

  it("carries the editor's declared consequences verbatim, in order", () => {
    expect(prompt.consequences).toEqual(projection.consequences);
  });

  // Must-fail control: an empty consequence list would make the sheet a bare "are you sure?", which is
  // the modal the user was right to object to. A projection that declares nothing must still be
  // representable — but the prompt must not invent a consequence to fill the space.
  it("does not invent consequences a projection did not declare", () => {
    expect(projectionPrompt({ ...projection, consequences: [] }, copy).consequences).toEqual([]);
  });
});
