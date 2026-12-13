/**
 * The 3D operations' op panels, rendered from their declarations (golden over the real feature types): what a person
 * sees is what the type declares, in their language, and nothing falls back to raw JSON or a key path.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveSchemaForm, OperationPanelBody, SchemaForm, ToolOptionsBar, liveEdit, operationMessages, toolOptions, type PickContext } from "@commandagi/appkit-ui/operations";
import type { FeatureType } from "@commandagi/3d-core/types";
import { setEditorHost as setHost } from "@commandagi/appkit-ui/host";
import "./messages";
import { INSPECTOR_PREFIX, THREED_OPERATIONS, THREED_TOOLS, featureInspector, meshModifierParams, threeDOperation, type ThreeDOperationContext } from "./operations";
import { THREED_EDITOR_OPERATIONS } from "./editor-operations";

// tsx compiles the kit's .tsx files (outside this package's tsconfig) with the classic JSX runtime.
(globalThis as { React?: typeof React }).React = React;

// The feature context, and what the editor's own panels read to open (Save view's name).
const ctx = { addFeature: () => "f1", hasBodies: () => false, nextViewName: () => "View 1" } as ThreeDOperationContext;
const ALL = [...THREED_OPERATIONS, ...THREED_EDITOR_OPERATIONS] as unknown as (typeof THREED_OPERATIONS)[number][];
const byId = (id: string) => ALL.find((op) => op.id === id)!;
const render = (id: string, pick?: PickContext) => renderToStaticMarkup(createElement(OperationPanelBody<ThreeDOperationContext>, { op: byId(id), ctx, pick }));
const form = (id: string, value: Record<string, unknown>) => {
  const op = threeDOperation(id)!;
  return renderToStaticMarkup(createElement(SchemaForm, { schema: op.params, value, onChange: () => {}, labels: { ...operationMessages(op), fields: "params" } }));
};
// A field of one number or a list of numbers (a spline's tangent scale) is typed as JSON on purpose: `2` or `[1, 0.5]`.
// A rod's strands are many polylines (a head of hair's guide strands), written by code or a generator, and its section
// is one of two shapes (`{ d, wall? }` or `{ w, h }`): JSON on purpose.
const JSON_ON_PURPOSE = new Set(["curve.tangentScale", "rod.strands", "rod.section"]);
const widgets = (html: string) => Object.fromEntries([...html.matchAll(/data-field="([^"]+)" data-widget="([^"]+)"/g)].map((m) => [m[1], m[2]]));

test("every 3D op panel renders each field with a studio control, labelled from the catalog, in each language", () => {
  for (const locale of ["en", "es", "zh-Hans", "ja", "pt-BR", "fr", "de", "ar", "id"]) {
    setHost({ formatContext: () => ({ locale, timeZone: "UTC" }) });
    for (const op of ALL.filter((o) => o.form !== false)) {
      const html = render(op.id);
      assert.doesNotMatch(html, /editors\.3d-design\./, `${op.id} (${locale}) shows a key path`);
      for (const [field, widget] of Object.entries(widgets(html)))
        if (!JSON_ON_PURPOSE.has(`${op.id}.${field}`)) assert.notEqual(widget, "json", `${op.id}.${field} has no control but JSON`);
    }
  }
  setHost({ formatContext: () => null });
});

test("a field shows only while its condition holds (a hole's depth, its head)", () => {
  assert.deepEqual(Object.keys(widgets(form("hole", { through: true, style: "simple" }))), ["face", "positions", "sketch", "diameter", "through", "style", "size", "tolerance", "spare"]);
  assert.deepEqual(Object.keys(widgets(form("hole", { through: false, style: "counterbore" }))), ["face", "positions", "sketch", "diameter", "depth", "through", "style", "headDiameter", "headDepth", "size", "tolerance", "spare"]);
  assert.deepEqual(Object.keys(widgets(form("hole", { through: false, style: "countersink" }))), ["face", "positions", "sketch", "diameter", "depth", "through", "style", "headDiameter", "size", "tolerance", "spare"]);
});

test("a list of points is a row of numbers per point, with Add and Remove (a hole's places)", () => {
  const html = form("hole", { through: true, style: "simple", positions: [[10, 20, 8], [30, 20, 8]] });
  assert.equal(widgets(html).positions, "vectors");
  assert.equal(widgets(html).sketch, "pick");
  assert.match(html, /aria-label="Add to Positions"/);
  assert.equal([...html.matchAll(/role="group" aria-label="Positions \d"/g)].length, 2);
  assert.match(html, /aria-label="Positions 2 X"[^>]*value="30(\.0+)?"[\s\S]*?>mm</);
  assert.match(html, /aria-label="Remove Positions 2"/);
});

test("an angle stored in radians is shown in degrees; a length with its unit", () => {
  const revolve = render("revolve");
  assert.match(revolve, /value="360"/);
  assert.match(revolve, />°</);
  assert.match(render("extrude"), /value="10\.0"[\s\S]*?>mm</);
});

const strip = (id: string, over: Record<string, unknown> = {}) => {
  const tool = THREED_TOOLS.find((x) => x.id === id)!;
  return renderToStaticMarkup(createElement(ToolOptionsBar, { tool, value: { ...toolOptions(tool, () => undefined), ...over }, onChange: () => {} }));
};

test("a tool's options strip is drawn from its declaration: the sculpt brush as the editor shows it", () => {
  const html = strip("sculpt");
  assert.match(html, /role="radiogroup" aria-label="Brush"/);
  assert.match(html, /aria-label="Radius"[^>]*value="12"[\s\S]*?>mm</);
  // Strength is stored as a fraction and shown in percent.
  assert.match(html, /aria-label="Strength"[^>]*value="50"[\s\S]*?>%</);
  assert.match(html, /aria-pressed="false"[^>]*>Invert</);
});

test("a tool option shows only while its condition holds (paint: no colour or width while moving)", () => {
  assert.match(strip("paint"), /aria-label="Color"/);
  assert.doesNotMatch(strip("paint", { tool: "move" }), /aria-label="Color"|aria-label="Width"/);
  assert.match(strip("paint", { tool: "rect" }), />Fill</);
});


test("a field that takes several values from a list is a checkbox each (a loft's sections), in the order they are ticked", () => {
  const sketches = [
    { value: { sketch: "s1" }, label: "Sketch1" },
    { value: { sketch: "s2" }, label: "Sketch2" },
  ];
  const html = render("loft", { profile: { value: () => undefined, options: () => sketches } });
  assert.match(html, /role="group" aria-label="Profiles"/);
  // The kit's Checkbox (@commandagi/ui) puts its class between the type and the label.
  assert.equal([...html.matchAll(/<input type="checkbox"[^>]*aria-label="Sketch\d"/g)].length, 2);
});

test("the editor's own operations take their units from their types: a sketch's circular pattern sweeps 360°", () => {
  assert.match(render("sketchCircularPattern"), /aria-label="Sweep"[^>]*value="360"[\s\S]*?>°</);
  assert.match(render("embossText"), /role="radiogroup" aria-label="Mode"/);
});

// ── the inspector of a selected feature: the same declaration, written field by field ─────────────────────────────

test("every feature's inspector renders from its schema with a studio control per field, in each language", () => {
  for (const locale of ["en", "es", "zh-Hans", "ja", "pt-BR", "fr", "de", "ar", "id"]) {
    setHost({ formatContext: () => ({ locale, timeZone: "UTC" }) });
    for (const op of THREED_OPERATIONS) {
      const inspector = featureInspector(op.id as FeatureType)!;
      const forms = [
        { schema: inspector.base, prefix: INSPECTOR_PREFIX },
        ...(inspector.params ? [{ schema: inspector.params, prefix: inspector.prefix }] : []),
        ...(op.id === "meshModifier" ? ["displace", "smooth", "subdivide", "solidify", "shrinkwrap"].map((kind) => ({ schema: meshModifierParams(kind)!, prefix: inspector.prefix })) : []),
      ];
      for (const { schema, prefix } of forms) {
        // Every optional field set, so each one's control and each choice's words are drawn.
        const value = Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, s]) => [k, s.default ?? (s.type === "boolean" ? true : s.type === "string" ? "x" : 1)]));
        const html = renderToStaticMarkup(createElement(LiveSchemaForm, { schema, value, onCommit: () => {}, labels: { root: "editors.3d-design", prefix, fields: "params" } }));
        assert.doesNotMatch(html, /editors\.3d-design\./, `${op.id} (${locale}) shows a key path`);
        for (const [field, widget] of Object.entries(widgets(html))) if (!JSON_ON_PURPOSE.has(`${op.id}.${field}`)) assert.notEqual(widget, "json", `${op.id}.${field} has no control but JSON`);
      }
      // A feature with an op panel is inspected through that panel's schema, the same object.
      if (op.form !== false) assert.equal(inspector.params, op.params);
    }
  }
  setHost({ formatContext: () => null });
});

test("a world body's inspector offers its name and nothing of its collider, centre, material or provenance", () => {
  // The ingest owns the world fields (api-worker world-document.ts); a meshBody has no op panel, so its inspector is
  // the feature's base fields only, and a rename writes the name alone.
  const inspector = featureInspector("meshBody")!;
  assert.equal(inspector.params, null);
  const fields = Object.keys(inspector.base.properties ?? {});
  assert.deepEqual(fields.filter((f) => f.startsWith("world")), []);
  const body = { name: "terrain", worldCenter: [0, 0, 100], worldCollider: { type: "trimesh" } };
  const shown = Object.fromEntries(Object.entries(body).filter(([k]) => fields.includes(k)));
  const html = renderToStaticMarkup(createElement(LiveSchemaForm, { schema: inspector.base, value: shown, onCommit: () => {}, labels: { root: "editors.3d-design", prefix: INSPECTOR_PREFIX, fields: "params" } }));
  assert.deepEqual(Object.keys(widgets(html)).filter((f) => f.startsWith("world")), []);
  assert.deepEqual(liveEdit(inspector.base, shown, {}, { ...shown, name: "hill" }, { field: "name", pending: false }).patch, { name: "hill" });
});

test("the inspector writes one fitting field, never a value the schema refuses, and removes what a change hides", () => {
  const hole = threeDOperation("hole")!.params;
  const face = { feature: "f1", index: 0 };
  const now = { face, diameter: 6, depth: 10, through: false, style: "counterbore", headDiameter: 12, headDepth: 4 };
  // Refused: nothing to write; the form keeps the value to show it with its sentence.
  const refused = liveEdit(hole, now, {}, { ...now, diameter: -1 }, { field: "diameter", pending: false });
  assert.equal(refused.patch, null);
  assert.equal(refused.drafts.diameter?.value, -1);
  // A scrub in progress writes nothing either.
  assert.equal(liveEdit(hole, now, {}, { ...now, diameter: 7 }, { field: "diameter", pending: true }).patch, null);
  // A fitting field is written alone, while another field is still refused.
  const next = liveEdit(hole, now, refused.drafts, { ...now, diameter: -1, depth: 12 }, { field: "depth", pending: false });
  assert.deepEqual(next.patch, { depth: 12 });
  assert.equal(next.drafts.diameter?.value, -1);
  // An editor that previews takes each fitting value as it moves; the end of the change gives the field once more.
  assert.deepEqual(liveEdit(hole, now, {}, { ...now, diameter: 7 }, { field: "diameter", pending: true }, true).patch, { diameter: 7 });
  assert.deepEqual(liveEdit(hole, { ...now, diameter: 7 }, {}, { ...now, diameter: 7 }, { field: "diameter", pending: false }, true).patch, { diameter: 7 });
  assert.equal(liveEdit(hole, now, {}, { ...now, diameter: -1 }, { field: "diameter", pending: true }, true).patch, null);
  // A simple hole has no head: the head's fields leave the file with the change that hides them.
  assert.deepEqual(liveEdit(hole, now, {}, { ...now, style: "simple" }, { field: "style", pending: false }).patch, { style: "simple", headDiameter: undefined, headDepth: undefined });
});
