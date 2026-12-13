// The mode mechanism carries three modes now, and each declares a toolbar over the ONE canvas.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { DrawModeId } from "../types.js";
import { SCHEMATIC_GESTURE_OF } from "../schematic/host.js";
import { ALL_TOOLS, DEFAULT_TOOL, SKETCH_SUB_TOOLS, TOOLS_BY_MODE, type ToolId } from "./modes.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, "..", "..");

const MODES: DrawModeId[] = ["vector", "diagram", "schematic"];

test("every declared mode has a toolbar and a default tool that is IN that toolbar", () => {
  for (const mode of MODES) {
    const tools = TOOLS_BY_MODE[mode];
    assert.ok(tools && tools.length > 0, `${mode} declares no tools`);
    const def = DEFAULT_TOOL[mode];
    assert.ok(
      tools.some((t) => t.id === def),
      `${mode}'s default tool "${def}" is not in its own toolbar`,
    );
  }
});

test("the schematic toolbar is the BINDING vocabulary, and offers no free-form shape tool", () => {
  const ids = TOOLS_BY_MODE.schematic.map((t) => t.id);
  for (const wanted of ["wire", "symbol", "junction", "netlabel"] as ToolId[]) {
    assert.ok(ids.includes(wanted), `schematic mode must offer "${wanted}"`);
  }
  // `connector` is the near miss and its absence is the assertion: it is a diagram edge whose
  // endpoint falls back to a raw coordinate when its binding does not resolve, which is precisely
  // the "looks connected and is not" state this mode exists to make unrepresentable.
  for (const banned of ["connector", "pen", "rect", "ellipse", "polygon"] as ToolId[]) {
    assert.ok(!ids.includes(banned), `schematic mode must not offer "${banned}"`);
  }
});

test("no two tools in one mode share a keyboard shortcut", () => {
  for (const mode of MODES) {
    const seen = new Map<string, ToolId>();
    for (const t of TOOLS_BY_MODE[mode]) {
      if (!t.shortcut) continue;
      const prior = seen.get(t.shortcut);
      assert.equal(prior, undefined, `${mode}: "${t.shortcut}" is on both ${prior} and ${t.id}`);
      seen.set(t.shortcut, t.id);
    }
  }
});

test("every tool's catalog key EXISTS in the catalog, so no toolbar button renders a raw id", () => {
  // THIS TEST HAD THIS TITLE AND DID NOT CHECK IT. It asserted only `toolKey.length > 0`, which four
  // schematic tools satisfied while `editors.draw.modes.tools.{wire,symbol,junction,netLabel}` was
  // absent from EVERY locale — so `tTools(`tools.${td.toolKey}`)` returned the raw dotted path and
  // rendered it as the button's title AND aria-label, in en, es, zh-Hans and en-XA alike.
  // `check-catalog-freshness.mjs` cannot see it either: it verifies that every catalog key is
  // REFERENCED, and the call site is a `tools.*` wildcard, so an unreferenced-key check is green
  // over a referenced key that does not exist. Two guards, both meaning "not examined".
  //
  // The catalog is read HERE, from the committed JSON, because the claim is about the file and not
  // about anything this module exports.
  const LOCALES = ["en", "es", "zh-Hans", "en-XA"];
  for (const locale of LOCALES) {
    const catalog = JSON.parse(
      readFileSync(join(PKG, "messages", locale, "editors.draw.json"), "utf8"),
    ) as { modes?: { tools?: Record<string, string> } };
    const tools = catalog.modes?.tools ?? {};
    for (const mode of MODES) {
      for (const t of TOOLS_BY_MODE[mode]) {
        assert.ok(t.toolKey && t.toolKey.length > 0, `${mode}/${t.id} has no toolKey`);
        const label = tools[t.toolKey];
        assert.ok(
          typeof label === "string" && label.length > 0,
          `${locale}: editors.draw.modes.tools.${t.toolKey} is missing, so the "${t.id}" button in ` +
            `${mode} mode renders the raw key path`,
        );
      }
    }
  }
});

test("every tool declares a BEHAVIOUR, so a toolbar button cannot be inert", () => {
  for (const mode of MODES) {
    for (const t of TOOLS_BY_MODE[mode]) {
      assert.ok(t.behaviour, `${mode}/${t.id} declares no behaviour`);
    }
  }
});

test("every BINDING tool names a gesture the schematic host contract actually has", () => {
  // The four schematic tools are the ones Draw itself cannot perform — terminals, units and parts are
  // `@commandagi/app-eda`'s vocabulary. So each one must name a method of `SchematicHost`; a binding
  // tool with no gesture is a button whose only possible outcome is nothing happening.
  for (const t of ALL_TOOLS.filter((x) => x.behaviour === "binding")) {
    assert.ok(
      t.id in SCHEMATIC_GESTURE_OF,
      `"${t.id}" is a binding tool but names no gesture in SCHEMATIC_GESTURE_OF`,
    );
  }
  for (const id of Object.keys(SCHEMATIC_GESTURE_OF)) {
    const t = ALL_TOOLS.find((x) => x.id === (id as ToolId));
    assert.ok(t, `SCHEMATIC_GESTURE_OF names "${id}", which is not a tool`);
    assert.equal(t!.behaviour, "binding", `"${id}" names a gesture but is not a binding tool`);
  }
});

test("the EDITOR has a branch for every tool it offers — read off DrawEditor's own source", () => {
  // The defect this catches, measured: four tools were declared in TOOLS_BY_MODE.schematic while
  // `onPointerDown` branched on pan/eyedropper/select/connector/text/sticky and nothing else, so all
  // four fell through to `drag.current = { kind: "create", tool }` and `finishCreate` ended at
  // `if (!created) return;`. Dragging the Wire tool between two pins did nothing, with no message.
  //
  // Reading the source is the only way to see it from a unit test: DrawEditor is a React component
  // whose dispatch is a chain of `if`s, and there is no exported table to assert against. This is the
  // same shape `tileIcons.test.ts` uses for the raw-hex rule, for the same reason.
  const src = readFileSync(join(PKG, "src", "ui", "DrawEditor.tsx"), "utf8");
  // SCOPED TO THE FUNCTION THAT HAS TO HAVE THE BRANCH, not to the file. Searching the whole file
  // was the first version and it was blind exactly where it mattered: `drawCreatePreview` ALSO
  // branches on `d.tool === "line"`, so removing the branch in `finishCreate` — the one that
  // actually builds the shape — left the file-wide match satisfied. Measured: that mutation
  // SURVIVED, 27 executed, 0 failed.
  const body = (declaration: string): string => {
    const start = src.indexOf(declaration);
    assert.notEqual(start, -1, `DrawEditor.tsx no longer declares ${declaration.trim()}`);
    const end = src.indexOf("\n  };", start);
    assert.notEqual(end, -1, `could not find the end of ${declaration.trim()}`);
    return src.slice(start, end);
  };
  const finishCreate = body("const finishCreate = (d: DragState) => {");
  const onSchematicDown = body("const onSchematicDown = (which: ToolId, dp: Pt) => {");

  for (const t of ALL_TOOLS) {
    switch (t.behaviour) {
      case "create":
        // finishCreate must actually build this shape.
        assert.match(
          finishCreate,
          new RegExp(`d\\.tool === "${t.id}"`),
          `"${t.id}" is a create tool but finishCreate has no \`d.tool === "${t.id}"\` branch, so ` +
            `dragging it produces nothing`,
        );
        break;
      case "sketch":
        // A sketch tool must reach the sketch dispatch, never the shape-drag fallthrough.
        assert.match(
          src,
          /TOOL_BEHAVIOUR_OF\(tool\) === "sketch"/,
          `"${t.id}" is a sketch tool but onPointerDown does not route the sketch behaviour`,
        );
        break;
      case "binding":
        assert.match(
          onSchematicDown,
          new RegExp(`case "${t.id}":`),
          `"${t.id}" is a binding tool but onSchematicDown has no \`case "${t.id}"\` branch`,
        );
        break;
      default:
        assert.match(
          src,
          new RegExp(`tool === "${t.id}"`),
          `"${t.id}" has behaviour "${t.behaviour}" but onPointerDown never tests for it`,
        );
    }
  }
  // AND the binding tools must never reach the shape path. `onPointerDown` dispatches on the declared
  // behaviour before the create fallthrough; if that line goes, every schematic tool is a shape drag
  // again and this file's other assertions would still pass.
  assert.match(
    src,
    /TOOL_BEHAVIOUR_OF\(tool\) === "binding"/,
    "onPointerDown must route binding tools away from the create fallthrough",
  );

  // AND DELETE IS THE HOST'S TOO, on a sheet. `deleteSelected` calls `removeSubtree` on DRAW's own
  // op-graph, and a schematic's nodes are not in it — they are in the document the host writes. So
  // before `SchematicHost.remove` existed, pressing Delete over a selected wire did nothing and said
  // nothing: the same "looked armed and produced silence" defect as the four tools, arriving through
  // the keyboard. Scoped to the function, for the reason the comment above gives.
  //
  // AND THE ASSERTION IS ON THE ORDER, not merely on the presence of the call. The first version of
  // this test asserted only that `host.remove(` appeared somewhere in the function — and the
  // mutation `if (mode === "schematic")` -> `if (false)` SURVIVED it, 28 executed, 0 failed: the
  // call was still in the source, unreachable. A scan that proves a line EXISTS proves nothing about
  // whether it RUNS, which is the same "green tick meaning not examined" this whole file guards.
  const deleteSelected = body("const deleteSelected = useCallback(() => {");
  const gate = deleteSelected.indexOf('mode === "schematic"');
  const removeCall = deleteSelected.indexOf("host.remove(");
  const subtree = deleteSelected.indexOf("removeSubtree(");
  assert.notEqual(gate, -1, "deleteSelected must branch on the schematic MODE — a call it never reaches is not a route");
  assert.notEqual(removeCall, -1, "deleteSelected must route through SchematicHost.remove on a sheet");
  assert.notEqual(subtree, -1, "…and must still delete from Draw's own graph in every other mode");
  assert.ok(
    gate < removeCall && removeCall < subtree,
    "the schematic branch must come BEFORE removeSubtree and contain the host call — Draw's " +
      "removeSubtree cannot see the host's nodes, so a sheet reaching it means Delete is a silent no-op",
  );
  assert.match(
    deleteSelected,
    /NO_SCHEMATIC_HOST\(/,
    "…and with no host attached it must refuse BY NAME rather than fall through to removeSubtree",
  );
});

test("every method SchematicHost declares is one the editor actually calls", () => {
  // A contract method nothing dispatches on is the same thing as a tool with no branch: it looks
  // like a capability and is not one. `remove` was added to this interface precisely because the
  // reverse had happened — `removeSheetNode` existed in app-eda with no path to it at all, so the
  // four declared gestures could create three states and take none of them back.
  const src = readFileSync(join(PKG, "src", "ui", "DrawEditor.tsx"), "utf8");
  const contract = readFileSync(join(PKG, "src", "schematic", "host.ts"), "utf8");
  const iface = contract.slice(contract.indexOf("export interface SchematicHost {"));
  const methods = [...iface.matchAll(/^ {2}(\w+)\(/gm)].map((m) => m[1]!);
  assert.ok(methods.length >= 5, `read ${methods.length} methods off SchematicHost — the scan is broken`);
  for (const m of methods) {
    assert.match(
      src,
      new RegExp(`host\\.${m}\\(`),
      `SchematicHost declares "${m}" and DrawEditor never calls it, so it is a capability on paper`,
    );
  }
});

test("every sketch SUB-TOOL is a case of the gesture machine, and has a label in every locale", () => {
  // The ribbon offers SKETCH_SUB_TOOLS; `sketchClick` performs them. A sub-tool with no case would be
  // a ribbon button that does nothing — the defect the tests above exist for, one level down.
  const tools = readFileSync(join(PKG, "src", "ui", "sketchTools.ts"), "utf8");
  const click = tools.slice(tools.indexOf("export function sketchClick("), tools.indexOf("export function sketchFinish("));
  for (const sub of SKETCH_SUB_TOOLS) {
    assert.match(click, new RegExp(`case "${sub.id}":`), `sketchClick has no case for "${sub.id}"`);
  }
  for (const locale of ["en", "es", "zh-Hans", "en-XA"]) {
    const catalog = JSON.parse(readFileSync(join(PKG, "messages", locale, "editors.draw.json"), "utf8")) as {
      modes?: { tools?: Record<string, string> };
    };
    for (const sub of SKETCH_SUB_TOOLS) {
      assert.ok(catalog.modes?.tools?.[sub.toolKey], `${locale}: editors.draw.modes.tools.${sub.toolKey} is missing`);
    }
  }
});
