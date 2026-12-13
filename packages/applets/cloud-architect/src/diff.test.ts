import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyDiff, diffSystems } from "./diff";
import { parseMermaidClassDiagram } from "./uml";
import { type CloudSystem, type Resource, emptySystem, formatResourceRef } from "./model";

function resource(kind: string, id: string, label: string, attrs: { name: string; value?: string }[] = []): Resource {
  return {
    ref: { kind, id },
    label,
    environments: [],
    attributes: attrs,
    origin: { source: "manual" },
  };
}

describe("diff.ts compares two systems and applies the result within the schema", () => {
  it("reports no changes for two identical systems", () => {
    const system: CloudSystem = {
      ...emptySystem(),
      resources: [resource("service", "checkout", "Checkout")],
    };
    const diff = diffSystems(system, system);
    assert.deepEqual(diff.summary, {
      added: 0,
      removed: 0,
      modified: 0,
      renamed: 0,
      unchanged: 1,
      relationsAdded: 0,
      relationsRemoved: 0,
    });
  });

  it("detects an added resource", () => {
    const current: CloudSystem = { ...emptySystem(), resources: [resource("service", "checkout", "Checkout")] };
    const candidate: CloudSystem = {
      ...emptySystem(),
      resources: [resource("service", "checkout", "Checkout"), resource("database", "orders", "Orders")],
    };
    const diff = diffSystems(current, candidate);
    assert.equal(diff.summary.added, 1);
    assert.equal(diff.summary.unchanged, 1);
    const added = diff.resources.find((c) => c.kind === "added");
    assert.ok(added && added.kind === "added");
    assert.equal(added.resource.ref.id, "orders");

    const applied = applyDiff(diff, candidate);
    assert.equal(applied.resources.length, 2);
  });

  it("detects a removed resource", () => {
    const current: CloudSystem = {
      ...emptySystem(),
      resources: [resource("service", "checkout", "Checkout"), resource("database", "orders", "Orders")],
    };
    const candidate: CloudSystem = { ...emptySystem(), resources: [resource("service", "checkout", "Checkout")] };
    const diff = diffSystems(current, candidate);
    assert.equal(diff.summary.removed, 1);
    const removed = diff.resources.find((c) => c.kind === "removed");
    assert.ok(removed && removed.kind === "removed");
    assert.equal(removed.resource.ref.id, "orders");

    const applied = applyDiff(diff, candidate);
    assert.equal(applied.resources.length, 1);
    assert.equal(applied.resources[0]!.ref.id, "checkout");
  });

  it("detects a rename and PRESERVES THE STABLE IDENTITY on apply", () => {
    const current: CloudSystem = {
      ...emptySystem(),
      resources: [
        resource("service", "Checkout", "Checkout", [{ name: "id" }]),
        resource("database", "Orders", "Orders"),
      ],
      relations: [{ kind: "depends_on", from: { kind: "service", id: "Checkout" }, to: { kind: "database", id: "Orders" } }],
    };

    // A fresh UML import where the class was renamed CheckoutService — a DIFFERENT id string, since
    // Mermaid class names double as their own identity in the text.
    const candidate = parseMermaidClassDiagram(
      [
        "classDiagram",
        "  class CheckoutService {",
        "    <<Service>>",
        "    +id",
        "  }",
        "  class Orders {",
        "    <<Database>>",
        "  }",
        "  CheckoutService --> Orders",
      ].join("\n"),
    );

    const diff = diffSystems(current, candidate);
    assert.equal(diff.summary.renamed, 1, "the similarity pass must recognize the same resource");
    assert.equal(diff.summary.added, 0);
    assert.equal(diff.summary.removed, 0);

    const rename = diff.resources.find((c) => c.kind === "renamed");
    assert.ok(rename && rename.kind === "renamed");
    assert.equal(rename.from.ref.id, "Checkout");
    assert.equal(rename.to.ref.id, "CheckoutService");
    assert.equal(rename.match.method, "similarity");
    assert.ok(rename.match.confidence > 0);
    assert.ok(rename.match.evidence.length > 0);

    // Relations survive the rename too: the current Checkout→Orders edge reads as UNCHANGED, not a
    // spurious remove+add, because the diff remaps the candidate's endpoints through the match.
    assert.equal(diff.summary.relationsAdded, 0);
    assert.equal(diff.summary.relationsRemoved, 0);

    const applied = applyDiff(diff, candidate);
    const survivor = applied.resources.find((r) => r.ref.id === "Checkout");
    assert.ok(survivor, "the OLD id must survive the rename — that is the entire point");
    assert.equal(survivor!.label, "CheckoutService", "but the label/content updates to the candidate's");
    assert.equal(applied.resources.some((r) => r.ref.id === "CheckoutService"), false);
    assert.equal(applied.relations.length, 1);
    assert.equal(formatResourceRef(applied.relations[0]!.from), formatResourceRef({ kind: "service", id: "Checkout" }));
  });

  it("refuses to diff a candidate that failed to import (fail loudly, no fallback)", () => {
    const current = emptySystem();
    const broken = parseMermaidClassDiagram("flowchart TD\n  A --> B\n");
    assert.throws(() => diffSystems(current, broken));
  });
});
