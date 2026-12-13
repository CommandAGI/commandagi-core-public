// A PARAMETER AND A DOCUMENT FIELD ARE ONE NAME SPACE, AND THE CLASH IS REFUSED AT THE EDIT.
//
// A parameter is a node whose id is its name, and so is a document field (`environment`, `dynamics`, a sheet list).
// A document holding both `parameters.environment` and `environment` cannot be written as a graph, so the save used
// to be the first thing to say so — after the editor had already written the field into the file. The store now
// refuses the edit that makes the clash and names the parameter to rename.

import assert from "node:assert/strict";
import test from "node:test";

import { newDocument } from "@commandagi/3d-core/document";
import { normalizeEnvironment } from "@commandagi/3d-core/environment";
import { parameterFieldClash } from "@commandagi/3d-core/graph-body";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { createDocumentStore } from "./document";

/** A document with a parameter called `environment` and no environment field yet. */
function clashingDocument(): ThreeDDocument {
  const { environment: _environment, ...bare } = newDocument("Clash");
  return { ...bare, parameters: { environment: { name: "environment", value: 5 } } };
}

test("a document field named like a parameter is refused at the edit, and the document keeps its name space", () => {
  const doc = clashingDocument();
  assert.equal(parameterFieldClash(doc), null, "with no field of that name, the parameter is legal");

  const store = createDocumentStore();
  store.getState().commitDoc(doc);
  const said = store.getState().doc;

  // The edit that would give the document its environment: refused, with the parameter to rename.
  store.getState().commitDoc({ ...said, environment: normalizeEnvironment({ gravityMps2: [0, -9.81, 0] }) }, "environment");
  assert.equal(store.getState().doc, said, "the document is not committed");
  assert.equal(store.getState().doc.environment, undefined, "no environment field was added");
  assert.match(store.getState().codeBlocked?.reason ?? "", /"environment"/, "the reason names the parameter");
  assert.match(store.getState().codeBlocked?.reason ?? "", /rename the parameter/, "the reason says what to do");

  // A field with a name of its own is an ordinary edit: the refusal is not "no fields at all".
  store.getState().commitDoc({ ...said, decals: [] }, "decals");
  assert.deepEqual(store.getState().doc.decals, [], "a field that clashes with nothing is written");
});
