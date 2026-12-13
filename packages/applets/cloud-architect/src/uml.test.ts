import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseMermaidClassDiagram } from "./uml";
import { fatalDiagnostics } from "./model";

const FIXTURE = `classDiagram
  class Checkout {
    <<Service>>
    +String id
    +total : Decimal
    +charge(amount) bool
  }
  class Orders {
    <<Database>>
    +orderId : String
  }
  class Notifications {
    <<Queue>>
  }
  Checkout --> Orders : writes
  Checkout ..> Notifications
  Orders <|-- Checkout
`;

describe("uml.ts imports a Mermaid class diagram into the deployable-system schema", () => {
  it("round-trips a real class diagram fixture", () => {
    const system = parseMermaidClassDiagram(FIXTURE);
    assert.equal(fatalDiagnostics(system).length, 0);
    assert.equal(system.resources.length, 3);

    const checkout = system.resources.find((r) => r.ref.id === "Checkout");
    assert.ok(checkout);
    assert.equal(checkout!.ref.kind, "service"); // stereotype-derived kind
    assert.deepEqual(
      checkout!.attributes.map((a) => a.name).sort(),
      ["id", "total"],
    );
    const total = checkout!.attributes.find((a) => a.name === "total");
    assert.equal(total!.type, "Decimal");

    const orders = system.resources.find((r) => r.ref.id === "Orders");
    assert.equal(orders!.ref.kind, "database");

    // Checkout --> Orders : writes
    const writes = system.relations.find((r) => r.from.id === "Checkout" && r.to.id === "Orders");
    assert.ok(writes);
    assert.equal(writes!.kind, "depends_on");
    assert.equal(writes!.label, "writes");

    // Checkout ..> Notifications (dashed dependency, no label)
    assert.ok(
      system.relations.some((r) => r.kind === "depends_on" && r.from.id === "Checkout" && r.to.id === "Notifications"),
    );

    // Orders <|-- Checkout : Checkout is the child, so generalizes points Checkout → Orders.
    const generalizes = system.relations.find((r) => r.kind === "generalizes");
    assert.ok(generalizes);
    assert.equal(generalizes!.from.id, "Checkout");
    assert.equal(generalizes!.to.id, "Orders");

    assert.ok(system.diagnostics.some((d) => d.code === "parsedUml"));
    // The method `charge(amount) bool` cannot be represented — it must be REPORTED, not dropped
    // silently, per this package's total-and-honest import rule.
    const methodDiag = system.diagnostics.find((d) => d.code === "methodsNotRepresented");
    assert.ok(methodDiag, "an unrepresentable method must be reported");
    assert.equal(methodDiag!.args?.resource, "Checkout");
    assert.equal(methodDiag!.args?.count, 1);
  });

  it("fails loudly and reports, rather than guessing, an unsupported diagram type", () => {
    const system = parseMermaidClassDiagram("sequenceDiagram\n  Alice->>Bob: Hello\n");
    assert.equal(system.resources.length, 0);
    assert.equal(system.relations.length, 0);
    const fatal = fatalDiagnostics(system);
    assert.equal(fatal.length, 1);
    assert.equal(fatal[0]!.code, "unsupportedDiagramType");
  });

  it("reports every other unrepresentable construct instead of silently dropping it", () => {
    const system = parseMermaidClassDiagram(
      [
        "classDiagram",
        "  direction LR",
        "  class Widget",
        "  click Widget href \"https://example.com\"",
        "  style Widget fill:#f9f",
        "  Widget --> Widget",
        "  this is not a valid line at all",
      ].join("\n"),
    );
    assert.equal(fatalDiagnostics(system).length, 0);
    const codes = system.diagnostics.map((d) => d.code);
    assert.ok(codes.includes("layoutDirectiveIgnored"));
    assert.ok(codes.includes("linkIgnored"));
    assert.ok(codes.includes("styleIgnored"));
    assert.ok(codes.includes("unparsedLine"));
  });
});
