import { test } from "node:test";
import assert from "node:assert/strict";
import { newDocument } from "./document";
import { deserializeDocument, serializeDocument } from "./io";
import { mergeStandardPartIdentities } from "./standard-parts";
import { remapSubdocumentFeatureReferences } from "./subdocument";
import type { ThreeDDocument } from "./types";

test("standard-part identity follows a remapped root and namespaced parameter", () => {
  const subdoc: ThreeDDocument = {
    ...newDocument("ISO 4762 M6"),
    standardParts: {
      root: {
        schema: "commandagi.mechanical-standard-part/v1",
        id: "iso-4762-m6",
        catalogId: "commandagi-public-standard-parts",
        catalogVersion: "2026.1",
        owner: "org-commandagi",
        visibility: "public",
        group: "mechanical-fasteners/screws/socket-head-cap",
        family: "socket-head-cap-screw",
        name: "Socket head cap screw · M6",
        designation: "ISO 4762 M6×25",
        designationTemplate: "ISO 4762 M6×{lengthMm}",
        standards: [{ organization: "ISO", number: "4762" }],
        representation: "simplified",
        conformance: "reference-only",
        unit: "mm",
        parameters: { lengthMm: 25 },
        documentParameters: { lengthMm: "length" },
        interfaces: [],
        sourcePath: "library/mechanical-fasteners/screws/socket-head-cap/iso-4762-m6.3d.tsx",
        provenance: {
          publisher: "CommandAGI",
          generatedBy: "test",
          license: "CC0-1.0",
          notice: "reference only",
        },
        approvedManufacturerPartIds: [],
        attributes: {},
      },
    },
  };
  const merged = mergeStandardPartIdentities(
    newDocument("Assembly"),
    subdoc,
    { root: "feat-42" },
    { length: "Socket head cap screw · M6 length" },
  );
  assert.deepEqual(Object.keys(merged.standardParts ?? {}), ["feat-42"]);
  assert.equal(
    merged.standardParts?.["feat-42"]?.documentParameters.lengthMm,
    "Socket head cap screw · M6 length",
  );

  const roundTripped = deserializeDocument(serializeDocument(merged));
  assert.deepEqual(roundTripped.standardParts, merged.standardParts);
});

test("subdocument feature references are remapped at every nesting depth", () => {
  const feature = {
    id: "source-extrude",
    type: "extrude",
    profile: { sketch: "sketch" },
    inputs: ["sketch", { target: "boolean" }],
    operation: "new",
  };
  assert.deepEqual(
    remapSubdocumentFeatureReferences(feature, {
      "source-extrude": "feat-3",
      sketch: "feat-2",
      boolean: "feat-1",
    }),
    {
      id: "feat-3",
      type: "extrude",
      profile: { sketch: "feat-2" },
      inputs: ["feat-2", { target: "feat-1" }],
      operation: "new",
    },
  );
});
