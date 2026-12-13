// A feature's value typed as a parameter, an expression or a new parameter, kept as the document's bindings, and the
// rebuild's document reading it. Run: node --import tsx --test src/ui/model/typed-values.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { applyParameters } from "@commandagi/3d-core/parameters";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { fieldText, readTyped, withTypedFields } from "./typed-values";

const plate = (): ThreeDDocument => {
  const d = addFeature(newDocument("Plate"), { id: "ex1", name: "Extrude", type: "extrude", profile: { sketch: "s1" }, distance: 10, operation: "new" } as unknown as Feature);
  return { ...d, parameters: { width: { name: "width", value: 80, unit: "mm" } } };
};
const distance = (d: ThreeDDocument) => (applyParameters(d).features.ex1 as unknown as { distance: number }).distance;

test("a name binds, an expression makes a model parameter, `name = expr` makes a named one", () => {
  let d = plate();
  assert.deepEqual(readTyped(d, "width / 4"), { value: 20, expression: true });
  assert.deepEqual(readTyped(d, "2 in"), { value: 50.8, expression: false });
  assert.match((readTyped(d, "depth * 2") as { problem: string }).problem, /no parameter depth/);
  assert.match((readTyped(d, "environment = 3") as { problem: string }).problem, /slot/);

  d = withTypedFields(d, "ex1", { distance: "width" });
  assert.equal(fieldText(d, "ex1", "distance"), "width");
  assert.equal(distance(d), 80);

  d = withTypedFields(d, "ex1", { distance: "width / 4" });
  assert.equal(fieldText(d, "ex1", "distance"), "width / 4");
  assert.deepEqual(d.parameters.width?.bindings, [], "the field left width for its own expression");
  assert.equal(d.parameters.d1?.value, 20);
  d = { ...d, parameters: { ...d.parameters, width: { ...d.parameters.width!, value: 100 } } };
  assert.equal(distance(d), 25, "the expression follows width at the rebuild");

  d = withTypedFields(d, "ex1", { distance: "thickness = 6 mm" });
  assert.equal(d.parameters.d1, undefined, "a model parameter goes with the field it drove");
  assert.equal(fieldText(d, "ex1", "distance"), "thickness");
  assert.equal(distance(d), 6);

  d = withTypedFields(d, "ex1", { distance: null });
  assert.equal(fieldText(d, "ex1", "distance"), undefined, "a plain number unbinds the field");
  assert.ok(d.parameters.thickness, "a named parameter stays");
});
