/**
 * ONE DECLARATION, FOUR READERS (docs/operations-and-tools.md § checks and tests): for every 3D feature type, the
 * schema generated from its type (the SDK's THREED_SCHEMA), the SDK's element prop types (`threed-elements.ts`), the
 * agent's tool (`threed_add_<type>`) and the op panel's form agree on its fields; a value one of them takes, the others
 * take; a value one refuses, each refuses with the same sentence. Nothing is mocked: the real declarations, the real
 * form, the real tool handler's reader, the real SDK reader and the real TypeScript compiler.
 */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { SchemaForm, operationMessages } from "@commandagi/appkit-ui/operations";
import { checkParams, describeIssue, operationAppTool, readOperationCall, resolve, type Defs, type Issue, type JsonSchema } from "@commandagi/appkit-ui/operations/define";
import "./messages";
import { THREED_AGENT, THREED_OPERATIONS, type ThreeDOperation } from "./operations";
import { THREED_SCHEMA } from "commandagi/src/design/threed-schema";
import { declarationOf, jsx, THREED_FEATURES } from "commandagi/src/design/index";

(globalThis as { React?: typeof React }).React = React;

const SDK = path.dirname(fileURLToPath(import.meta.resolve("commandagi/src/design/index"))) + path.sep;
/** The fields of a feature that are not its element's props: the tag is its type; the rebuild and the code part set the others. */
const NOT_PROPS = ["type", "error", "declaredBy"];

/** A value that fits a schema: the default, else the least the schema asks for. */
function sample(s: JsonSchema, defs: Defs): unknown {
  const r = resolve(s, defs);
  if (r.default !== undefined) return structuredClone(r.default);
  if (r.const !== undefined) return r.const;
  if (r.enum) return r.enum[0];
  if (r.anyOf ?? r.oneOf) return sample((r.anyOf ?? r.oneOf)![0]!, defs);
  const type = Array.isArray(r.type) ? r.type[0] : r.type;
  switch (type) {
    case "number":
    case "integer":
      return r.exclusiveMinimum !== undefined ? r.exclusiveMinimum + 1 : (r.minimum ?? 1);
    case "boolean":
      return false;
    case "string":
      return "s1";
    case "array":
      return Array.from({ length: r.minItems ?? 0 }, (_, i) => sample(r.prefixItems?.[i] ?? r.items ?? {}, defs));
    case "object":
      return Object.fromEntries((r.required ?? []).map((k) => [k, sample(r.properties![k]!, defs)]));
    default:
      return null;
  }
}

/** The SDK reading `<tag id="f1" …props />` in a part: undefined when it is read, else its error. */
function sdkReads(tag: string, props: Record<string, unknown>): string | undefined {
  const { sketch: _children, ...attrs } = tag === "sketch" ? props : { ...props, sketch: undefined };
  try {
    declarationOf({ default: jsx("part", { name: "P", children: [jsx(tag, { id: "f1", ...(tag === "sketch" ? attrs : props) })] }) });
    return undefined;
  } catch (e) {
    return (e as Error).message;
  }
}

/** What the op panel shows under the field, in English. */
function panelSays(op: ThreeDOperation, value: Record<string, unknown>, issues: readonly Issue[]): string[] {
  const html = renderToStaticMarkup(createElement(SchemaForm, { schema: op.params, value, issues, onChange: () => {}, labels: { ...operationMessages(op), fields: "params" } }));
  return [...html.matchAll(/data-issue="[^"]+">([^<]*)</g)].map((m) => m[1]!.replace(/&quot;/g, '"').replace(/&#x27;/g, "'"));
}

/** The issue as the panel words it: the agent's sentence, without its path and the value it got. */
const panelSentence = (issue: Issue) => {
  const s = describeIssue({ ...issue, path: "", actual: undefined });
  return `${s[0]!.toUpperCase()}${s.slice(1)}`;
};

test("the SDK's element tags are the schema's roots, and each 3D operation is one of them", () => {
  assert.deepEqual([...THREED_FEATURES], Object.keys(THREED_SCHEMA.roots));
  assert.deepEqual(THREED_OPERATIONS.map((op) => op.id), Object.keys(THREED_SCHEMA.roots));
});

// A required field with a default is optional in the props: a file may leave it out and the reader fills it.
test("the SDK's prop types of each element have the schema's fields, required as the schema requires them unless defaulted", () => {
  const file = path.join(SDK, "threed-elements.ts");
  const program = ts.createProgram([file], { strict: true, noEmit: true, skipLibCheck: true });
  const checker = program.getTypeChecker();
  const map = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(file)!)!).find((s) => s.name === "ThreeDFeatureElements")!;
  const elements = checker.getDeclaredTypeOfSymbol(map);
  for (const [tag, def] of Object.entries(THREED_SCHEMA.roots)) {
    const props = checker.getTypeOfSymbol(elements.getProperty(tag)!);
    const typed = Object.fromEntries(checker.getPropertiesOfType(props).map((p) => [p.name, !(p.flags & ts.SymbolFlags.Optional)]));
    const s = THREED_SCHEMA.$defs[def]!;
    const required = new Set(s.required ?? []);
    const want = Object.fromEntries(
      Object.keys(s.properties!)
        .filter((k) => !NOT_PROPS.includes(k) && !(tag === "sketch" && k === "sketch"))
        .map((k) => [k, k !== "name" && required.has(k) && s.properties![k]!.default === undefined]),
    );
    if (tag === "sketch") want.children = false;
    assert.deepEqual(typed, want, `<${tag}>`);
  }
});

test("a .3d.tsx written against the commandagi/threed runtime is type-checked by its element's fields", () => {
  const file = path.join(SDK, "__check.3d.tsx");
  const text = (distance: string) =>
    `/** @jsxImportSource commandagi/threed */\nexport default () => (\n  <part name="P">\n    <extrude id="e1" profile={{ sketch: "s1" }} distance={${distance}} operation="new" />\n  </part>\n);\n`;
  const errors = (source: string) => {
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      paths: { "commandagi/threed/jsx-runtime": [path.join(SDK, "threed-jsx-runtime.ts")], "commandagi/threed/jsx-dev-runtime": [path.join(SDK, "threed-jsx-runtime.ts")] },
    };
    const host = ts.createCompilerHost(options);
    const read = host.readFile.bind(host);
    host.readFile = (f) => (f === file ? source : read(f));
    host.fileExists = ((exists) => (f: string) => f === file || exists(f))(host.fileExists.bind(host));
    const program = ts.createProgram([file], options, host);
    return ts.getPreEmitDiagnostics(program, program.getSourceFile(file)).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  };
  assert.deepEqual(errors(text("10")), []);
  assert.deepEqual(errors(text('"10"')), ["Type 'string' is not assignable to type 'number'."], "a distance written as text is a type error");
});

test("every 3D operation: what the form holds, the agent's tool takes and the SDK reads; a wrong value is refused by each with one sentence", () => {
  let refusedByBound = 0;
  for (const op of THREED_OPERATIONS) {
    const tool = operationAppTool(op, THREED_AGENT);
    const feature = (tool.inputSchema.properties as Record<string, JsonSchema>).feature!;
    // The tool's fields are the form's fields, beside the id and name where it is added.
    assert.deepEqual(Object.keys(feature.properties!).sort(), ["id", "name", ...Object.keys(op.params.properties!)].sort(), op.id);

    const value = Object.fromEntries(Object.entries(op.params.properties!).filter(([k]) => (op.params.required ?? []).includes(k)).map(([k, s]) => [k, sample(s, op.params.$defs ?? {})]));
    assert.deepEqual(checkParams(op, value).issues, [], `${op.id}: the form takes its sample`);
    const call = readOperationCall(op, THREED_AGENT, { fileId: "f", feature: value });
    assert.ok(call.ok, `${op.id}: the tool takes it (${call.ok ? "" : call.message})`);
    assert.equal(sdkReads(op.id, call.params as Record<string, unknown>), undefined, `${op.id}: the SDK reads what the tool applies`);

    // A field the type does not have.
    const extra = { ...value, colour: "red" };
    const unknown = readOperationCall(op, THREED_AGENT, { fileId: "f", feature: extra });
    assert.match(unknown.ok ? "" : unknown.message, /feature\/colour: is not one of its fields/, op.id);
    assert.equal(sdkReads(op.id, extra), `<${op.id} id="f1">: colour: is not one of its fields`);

    // A number below its bound: the panel, the tool and the SDK say the same.
    const bounded = Object.entries(op.params.properties!).find(([k, s]) => {
      const r = resolve(s, op.params.$defs ?? {});
      return (r.minimum !== undefined || r.exclusiveMinimum !== undefined) && !r["x-showIf"] && k in value;
    });
    if (!bounded) continue;
    refusedByBound++;
    const [field, s] = bounded;
    const r = resolve(s, op.params.$defs ?? {});
    const wrong = { ...value, [field]: (r.exclusiveMinimum ?? r.minimum!) - 1 };
    const issues = checkParams(op, wrong).issues;
    assert.equal(issues.length, 1, `${op.id}.${field}`);
    const sentence = describeIssue(issues[0]!);
    assert.deepEqual(panelSays(op, wrong, issues), [`${panelSentence(issues[0]!)}.`], `${op.id}.${field}: the panel`);
    const refused = readOperationCall(op, THREED_AGENT, { fileId: "f", feature: wrong });
    assert.equal(refused.ok ? "" : refused.message, `feature/${sentence}`, `${op.id}.${field}: the tool`);
    assert.equal(sdkReads(op.id, wrong), `<${op.id} id="f1">: ${sentence}`, `${op.id}.${field}: the SDK`);
  }
  assert.ok(refusedByBound >= 15, `a bound is checked through all three in ${refusedByBound} operations`);
});
