import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BOARD_CODE_FORMATS,
  FORMAT_BY_EXTENSION,
  isBoardCodeFormat,
  isForeignLinkedModel,
  isLinkedModelFileName,
  LINKED_MODEL_EXTENSIONS,
  linkedModelCacheKey,
  linkedModelFormat,
  requireLinkedModelFormat,
} from "./linked-assets";

test("linked model format normalizes STEP and VRML extensions", () => {
  assert.equal(linkedModelFormat({ fileName: "Package.step" }), "step");
  assert.equal(linkedModelFormat({ fileName: "${KICAD9_3DMODEL_DIR}/Package.wrl" }), "wrl");
  assert.equal(linkedModelFormat({ fileName: "sample.VRML?revision=3" }), "wrl");
  assert.equal(linkedModelFormat({ fileName: "scene.glb" }), "glb");
  assert.equal(linkedModelFormat({ fileName: "scan.ply" }), "ply");
  assert.equal(linkedModelFormat({ fileName: "print.3MF" }), "3mf");
  assert.equal(linkedModelFormat({ fileName: "character.fbx" }), "fbx");
  assert.equal(linkedModelFormat({ fileName: "assembly.dae" }), "dae");
  assert.equal(linkedModelFormat({ fileName: "assembly.usdc" }), "usd");
  assert.equal(linkedModelFormat({ fileName: "package.USDZ?revision=3" }), "usd");
  assert.equal(linkedModelFormat({ fileName: "part.3d.tsx" }), "3d");
  assert.equal(linkedModelFormat({ fileName: "part.3d.jsx" }), "3d");
  assert.equal(linkedModelFormat({ fileName: "part.3d.py" }), "3d");
  assert.equal(linkedModelFormat({ fileName: "part.3d.rs" }), "3d");
  assert.equal(linkedModelFormat({ fileName: "generator.py" }), null, "a .py alone is a script, not a 3D document");
  assert.equal(linkedModelFormat({ fileName: "generator.tsx" }), null, "a .tsx alone is any code, not a 3D document");
  assert.equal(isForeignLinkedModel("wrl"), true);
  assert.equal(isForeignLinkedModel("3d"), false);
});

test("a board in code is a linked model in the language it is written in", () => {
  // The engine writes every family in TSX, Python and Rust, so a board link names a `.pcb.py`/`.pcb.rs` as
  // readily as a `.pcb.tsx`; the format carries the language (`pcb.py` runs Python), which the decoder needs.
  assert.equal(linkedModelFormat({ fileName: "Divider.pcb.tsx" }), "pcb.tsx");
  assert.equal(linkedModelFormat({ fileName: "Divider.pcb.jsx" }), "pcb.jsx");
  assert.equal(linkedModelFormat({ fileName: "Divider.pcb.py" }), "pcb.py");
  assert.equal(linkedModelFormat({ fileName: "Divider.pcb.rs" }), "pcb.rs");
  assert.equal(isBoardCodeFormat("pcb.py"), true);
  assert.equal(isBoardCodeFormat("kicad_pcb"), false, "a KiCad board is imported, not run");
  assert.equal(isBoardCodeFormat("3d"), false);
  assert.equal(isBoardCodeFormat(null), false);
  // A board's language is part of its identity: a cache key never shares a slot between two languages.
  assert.notEqual(
    linkedModelCacheKey({ id: "b", fileName: "Divider.pcb.py" }),
    linkedModelCacheKey({ id: "b", fileName: "Divider.pcb.rs" }),
  );
});

test("linked model cache supports id and path/name locators", () => {
  assert.equal(
    linkedModelCacheKey({
      id: "feature-a",
      fileId: "drive-1",
      fileName: "old.wrl",
      importer: "wrl",
    }),
    "wrl:id:drive-1",
  );
  assert.equal(
    linkedModelCacheKey({
      id: "feature-a",
      fileName: "${KIPRJMOD}/models/header.step",
      importer: "step",
    }),
    "step:name:${KIPRJMOD}/models/header.step",
  );
});

// ─── An extension the table does not know ───────────────────────────────────────────────────────────
// The defect these pin: a component naming a file whose extension nothing claims must never be DECLARED a 3D
// document, or its bytes are handed to the 3D document's reader. Every assertion below states the failure instead. `.edax` is the real case (the EDA package format, reachable only through the import
// path); `.sldprt` and an extension-less name are the same question asked two other ways.

test("an unknown extension is not a format, and never silently a 3D document", () => {
  assert.equal(linkedModelFormat({ fileName: "Sensor board.edax" }), null);
  assert.equal(linkedModelFormat({ fileName: "bracket.sldprt" }), null);
  assert.equal(linkedModelFormat({ fileName: "README" }), null);
  assert.equal(linkedModelFormat({ fileName: "" }), null);
  assert.equal(linkedModelFormat({}), null);
  // The one thing a `null` must never be confused with — a file that IS a 3D document.
  assert.equal(linkedModelFormat({ fileName: "part.3d.tsx" }), "3d");
});

test("requireLinkedModelFormat throws naming the file and the extension", () => {
  assert.throws(
    () => requireLinkedModelFormat({ fileName: "Sensor board.edax" }),
    (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.match(e.message, /Sensor board\.edax/);
      assert.match(e.message, /\.edax/);
      assert.match(e.message, /explicit importer/);
      return true;
    },
  );
  assert.throws(() => requireLinkedModelFormat({ fileName: "README" }), /no extension/);
  // It is the *require* half that throws: the plain question stays total for the cache key and pickers.
  assert.equal(requireLinkedModelFormat({ fileName: "Package.step" }), "step");
});

test("an unknown-format component cannot share a cache slot with a native part", () => {
  const unknown = linkedModelCacheKey({ id: "f1", fileId: "drive-9", fileName: "board.edax" });
  const native = linkedModelCacheKey({ id: "f1", fileId: "drive-9", fileName: "board.3d.tsx" });
  assert.notEqual(unknown, native);
  assert.equal(unknown, "?:id:drive-9");
  // `?` is not a member of the importer union, so no explicit importer can ever produce this key.
  assert.ok(!Object.values(FORMAT_BY_EXTENSION).includes("?" as never));
});

// ─── Controls, both directions ──────────────────────────────────────────────────────────────────────

test("every extension the table knows is unchanged — enumerated from the table itself", () => {
  const extensions = Object.keys(FORMAT_BY_EXTENSION);
  assert.ok(extensions.length > 0);
  assert.deepEqual([...LINKED_MODEL_EXTENSIONS].sort(), [...extensions].sort());
  for (const extension of extensions) {
    const expected = FORMAT_BY_EXTENSION[extension];
    // Plain, uppercased, with a query string, and behind a path — every spelling the callers pass.
    assert.equal(linkedModelFormat({ fileName: `part.${extension}` }), expected, extension);
    assert.equal(
      linkedModelFormat({ fileName: `PART.${extension.toUpperCase()}` }),
      expected,
      extension,
    );
    assert.equal(linkedModelFormat({ fileName: `part.${extension}?rev=3` }), expected, extension);
    assert.equal(
      linkedModelFormat({ fileName: `\${KIPRJMOD}/models/part.${extension}` }),
      expected,
      extension,
    );
    assert.equal(requireLinkedModelFormat({ fileName: `part.${extension}` }), expected, extension);
    assert.equal(isLinkedModelFileName(`part.${extension}`), true, extension);
  }
  assert.equal(isLinkedModelFileName("Sensor board.edax"), false);
  assert.equal(isLinkedModelFileName("README"), false);
});

test("an explicit importer outranks the filename, for every format the table knows", () => {
  for (const importer of new Set(Object.values(FORMAT_BY_EXTENSION))) {
    // Against a filename that says something else…
    assert.equal(linkedModelFormat({ fileName: "part.3d.tsx", importer }), importer);
    // …against one that says nothing at all (the documented escape hatch for path-only refs)…
    assert.equal(linkedModelFormat({ fileName: "Sensor board.edax", importer }), importer);
    assert.equal(requireLinkedModelFormat({ fileName: "Sensor board.edax", importer }), importer);
    // …and against no filename at all.
    assert.equal(linkedModelFormat({ importer }), importer);
  }
});

test("native board compound extension stays distinct from arbitrary JSON", () => {
  assert.equal(linkedModelFormat({ fileName: "power.PCB.TSX?download=1" }), "pcb.tsx");
  assert.equal(isLinkedModelFileName("power.pcb.tsx"), true);
  assert.equal(isLinkedModelFileName("settings.json"), false);
});

test("a board link is named by the language it is written in", () => {
  // A board in code is `.pcb.tsx`, `.pcb.jsx`, `.pcb.py` or `.pcb.rs` (`docs/formats.md` § a board in code). A link to
  // any of them is a board — not an unknown extension — so the 3D decoder hands it to the board reader, which runs it
  // in that language. Reading only the last extension would call them "rs"/"py", neither a format the table knows.
  for (const language of ["tsx", "jsx", "py", "rs"] as const) {
    const path = `power.pcb.${language}`;
    const format = linkedModelFormat({ fileName: path });
    assert.equal(format, `pcb.${language}`, path);
    assert.equal(isBoardCodeFormat(format), true, path);
    assert.ok((BOARD_CODE_FORMATS as readonly string[]).includes(format!), path);
    assert.equal(isLinkedModelFileName(path), true, path);
    assert.equal(isForeignLinkedModel(format!), true, "a board is a model part, not a 3D document");
  }
  assert.equal(linkedModelFormat({ fileName: "power.sch.py" }), null, "a schematic is not a board");
  assert.equal(isBoardCodeFormat(linkedModelFormat({ fileName: "power.sch.tsx" })), false);
});
