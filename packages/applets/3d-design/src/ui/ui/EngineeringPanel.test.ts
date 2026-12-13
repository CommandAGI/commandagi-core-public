/**
 * The Engineering data panel's form, rendered as the panel draws it with every field of `PartEngineering` set: each
 * field, each field of a group, each group's heading and each choice is named in words in every shipping language,
 * never by a key path. The form comes from the schema, so a field added to the type with no catalog entry fails here.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveSchemaForm, type JsonSchema } from "@commandagi/appkit-ui/operations";
import { setEditorHost as setHost } from "@commandagi/appkit-ui/host";
import "../../messages";
import { ENGINEERING_PREFIX as PREFIX, ROOT, engineeringSchema } from "../../panel-forms";

// tsx compiles the kit's .tsx files (outside this package's tsconfig) with the classic JSX runtime.
(globalThis as { React?: typeof React }).React = React;

/** A value for every field a schema names, nested groups and lists included, so the form draws them all. */
function filled(raw: JsonSchema, defs: Record<string, JsonSchema>): unknown {
  const s = raw.$ref ? defs[raw.$ref.replace("#/$defs/", "")]! : raw;
  if (s.enum) return s.enum[0];
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === "object") return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, filled(v, defs)]));
  if (type === "array") return Array.from({ length: Math.max(1, s.minItems ?? 1) }, () => filled(s.items ?? {}, defs));
  if (type === "boolean") return true;
  if (type === "number" || type === "integer") return 1;
  return "x";
}

test("the Engineering data panel names every field, group and choice in words, in each shipping language", () => {
  const schema = engineeringSchema();
  const defs = schema.$defs as Record<string, JsonSchema>;
  const value = filled(schema, defs) as Record<string, unknown>;
  try {
    for (const locale of ["en", "es", "zh-Hans", "ja", "pt-BR", "fr", "de", "ar", "id"]) {
      setHost({ formatContext: () => ({ locale, timeZone: "UTC" }) });
      const html = renderToStaticMarkup(createElement(LiveSchemaForm, { schema, value, onCommit: () => {}, labels: { root: ROOT, prefix: PREFIX, fields: "params" } }));
      const keys = [...new Set(html.match(/editors\.3d-design\.[\w.-]+/g) ?? [])];
      assert.deepEqual(keys, [], `the panel in ${locale} shows key paths`);
    }
  } finally {
    setHost({ formatContext: () => null });
  }
});
