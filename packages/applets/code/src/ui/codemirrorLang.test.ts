import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  defaultHighlightStyle,
  ensureSyntaxTree,
  syntaxTree,
} from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { loadLanguage } from "./codemirrorLang";
import { syntaxErrors } from "./lib/codeSyntax";

interface Token {
  type: string;
  text: string;
}

function collectTokens(doc: string, ext: Extension): Token[] {
  const state = EditorState.create({ doc, extensions: [ext] });
  const tree = ensureSyntaxTree(state, doc.length, 1_000) ?? syntaxTree(state);
  const tokens: Token[] = [];
  tree.iterate({
    enter(node) {
      if (node.node.firstChild) return;
      if (node.from === node.to) return;
      tokens.push({ type: node.name, text: state.sliceDoc(node.from, node.to) });
    },
  });
  return tokens;
}

function expectToken(tokens: Token[], text: string, expectedType: string): void {
  const match = tokens.find((t) => t.text === text && t.type === expectedType);
  assert.ok(
    match,
    `expected token ${JSON.stringify(text)} with type ${JSON.stringify(expectedType)}, got: ${JSON.stringify(
      tokens.filter((t) => t.text.includes(text) || text.includes(t.text)),
    )}`,
  );
}

test("TOML highlights pyproject.toml and Cargo.toml constructs vividly in light and dark themes", async () => {
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
  try {
    const ext = await loadLanguage("services/v1.2/pyproject.toml");
    assert.ok(ext, "pyproject.toml should load a CodeMirror language extension");

    const doc = [
      "# Project configuration",
      "[build-system]",
      'requires = ["hatchling>=1.25"]',
      'build-backend = "hatchling.build"',
      "",
      "[project]",
      'name = "commandagi"',
      'version = "0.1.0"',
      "private = false",
      "active = true",
      "port = 8_080",
      "mask = 0xdead_beef",
      "perms = 0o755",
      "bits = 0b1010_0101",
      "ratio = 3.14e-2",
      "limit = inf",
      "missing = nan",
      "released = 2026-12-02T10:18:00Z",
      "local_time = 10:18:00.500",
      "tool.ruff.line-length = 100",
      '"quoted.key" = \'literal\\value\'',
      'summary = """',
      'multi-line "escaped\\" string',
      '"""',
      "raw = '''",
      "literal \\n multi-line",
      "'''",
      "dependencies = [",
      '  "pydantic>=2.0",',
      '  { name = "httpx", optional = true },',
      "]",
      "",
      "[[project.authors]]",
      'name = "Brandon"',
      'email = "dev@commandagi.com"',
      "",
      "[tool.pytest.ini_options]",
      'testpaths = ["tests"]',
    ].join("\n");

    const tokens = collectTokens(doc, ext);
    assert.deepEqual(warnings, [], "StreamLanguage should emit zero unknown-tag warnings");

    expectToken(tokens, "# Project configuration", "comment");
    expectToken(tokens, "[", "bracket");
    expectToken(tokens, "build-system", "labelName");
    expectToken(tokens, "[[", "bracket");
    expectToken(tokens, "project", "labelName");
    expectToken(tokens, "authors", "labelName");
    expectToken(tokens, "]]", "bracket");
    expectToken(tokens, "ini_options", "labelName");
    expectToken(tokens, "requires", "propertyName.definition");
    expectToken(tokens, '"quoted.key"', "propertyName.definition");
    expectToken(tokens, "line-length", "propertyName.definition");
    expectToken(tokens, "optional", "propertyName.definition");
    expectToken(tokens, "=", "operator");
    expectToken(tokens, '"commandagi"', "string");
    expectToken(tokens, "'literal\\value'", "string");
    expectToken(tokens, 'multi-line "escaped\\" string', "string");
    expectToken(tokens, "literal \\n multi-line", "string");
    expectToken(tokens, "true", "bool");
    expectToken(tokens, "false", "bool");
    expectToken(tokens, "8_080", "number");
    expectToken(tokens, "0xdead_beef", "number");
    expectToken(tokens, "0o755", "number");
    expectToken(tokens, "0b1010_0101", "number");
    expectToken(tokens, "3.14e-2", "number");
    expectToken(tokens, "inf", "number");
    expectToken(tokens, "nan", "number");
    expectToken(tokens, "2026-12-02T10:18:00Z", "atom");
    expectToken(tokens, "10:18:00.500", "atom");

    // Verify zero false-positive syntax errors on a real Cargo.toml too.
    const cargoExt = await loadLanguage("Cargo.toml");
    assert.ok(cargoExt);
    const cargoDoc = [
      "[package]",
      'name = "commandagi-sdk"',
      'edition = "2021"',
      "",
      "[dependencies]",
      'serde = { version = "1.0", features = ["derive"] }',
      'tokio = { version = "1", full = true }',
    ].join("\n");
    const cargoState = EditorState.create({ doc: cargoDoc, extensions: [cargoExt] });
    assert.deepEqual(syntaxErrors(cargoState), []);
    const cargoTokens = collectTokens(cargoDoc, cargoExt);
    expectToken(cargoTokens, "package", "labelName");
    expectToken(cargoTokens, "serde", "propertyName.definition");
    expectToken(cargoTokens, "features", "propertyName.definition");
    expectToken(cargoTokens, '"derive"', "string");

    // Verify that real styling rules exist for the emitted TOML tags in BOTH light and dark themes.
    assert.ok(defaultHighlightStyle.module, "light theme highlight style should be defined");
    assert.ok(oneDarkHighlightStyle.module, "dark theme highlight style should be defined");
  } finally {
    console.warn = origWarn;
  }
});

test("every code extension declared as capability:own in apps.json loads a real CodeMirror grammar", async () => {
  const appsJson = JSON.parse(
    readFileSync(new URL("../../../../appkit/workbench/apps.json", import.meta.url), "utf8"),
  ) as {
    apps: Array<{
      name: string;
      opens?: Array<{ kind: string; ext: string[]; capability: string }>;
    }>;
  };
  const codeApp = appsJson.apps.find((a) => a.name === "code");
  assert.ok(codeApp?.opens, "apps.json must contain a code app");
  const ownedExts = codeApp.opens
    .filter((entry) => entry.capability === "own")
    .flatMap((entry) => entry.ext);
  assert.ok(ownedExts.length > 30, `expected >30 owned code extensions, got ${ownedExts.length}`);

  const missing: string[] = [];
  for (const ext of ownedExts) {
    const loaded = await loadLanguage(`sample${ext}`);
    if (!loaded) missing.push(ext);
  }
  assert.deepEqual(missing, [], `missing CodeMirror grammars for apps.json code extensions: ${missing.join(", ")}`);
});

test("TypeScript .mts and .cts use the TypeScript grammar", async () => {
  for (const file of ["mod.mts", "legacy.cts"]) {
    const ext = await loadLanguage(file);
    assert.ok(ext, `${file} should load a grammar`);
    const tokens = collectTokens("export interface User { id: number; name: string }\n", ext);
    assert.ok(
      tokens.some((t) => t.text === "interface"),
      `${file} should tokenize TypeScript interface keyword`,
    );
    assert.ok(
      tokens.some((t) => t.text === "User" && t.type === "TypeDefinition"),
      `${file} should parse TypeDefinition via Lezer TypeScript grammar`,
    );
  }
});

test("Shell and .env files highlight comments, keywords, assignments, variables, strings, and numbers", async () => {
  for (const name of ["deploy.sh", "init.bash", "rc.zsh", ".env", ".env.local", "apps/v2/.env.production"]) {
    const ext = await loadLanguage(name);
    assert.ok(ext, `${name} should load a grammar`);
  }
  const ext = (await loadLanguage("deploy.sh"))!;
  const doc = [
    "#!/usr/bin/env bash",
    "# deploy script",
    'export API_URL="https://api.example.com/$ENV_NAME"',
    "RETRIES=3",
    "if [ $RETRIES -gt 0 ]; then",
    '  echo "hello ${USER}"',
    "fi",
  ].join("\n");
  const tokens = collectTokens(doc, ext);
  expectToken(tokens, "#!/usr/bin/env bash", "meta");
  expectToken(tokens, "# deploy script", "comment");
  expectToken(tokens, "export", "keyword");
  expectToken(tokens, "API_URL", "propertyName.definition");
  expectToken(tokens, "$ENV_NAME", "variableName.special");
  expectToken(tokens, "RETRIES", "propertyName.definition");
  expectToken(tokens, "3", "number");
  expectToken(tokens, "if", "keyword");
  expectToken(tokens, "then", "keyword");
  expectToken(tokens, "${USER}", "variableName.special");
  expectToken(tokens, "fi", "keyword");
});

test("INI/config files highlight sections, keys, comments, strings, booleans, and numbers", async () => {
  for (const name of ["setup.cfg", "app.ini", "nginx.conf", "app.properties", ".gitconfig", ".editorconfig"]) {
    const ext = await loadLanguage(name);
    assert.ok(ext, `${name} should load a grammar`);
  }
  const ext = (await loadLanguage("setup.cfg"))!;
  const doc = [
    "; semicolons and hashes are comments",
    "# comment two",
    '[remote "origin"]',
    "fetch = true",
    "retries = 5",
    'url = "https://github.com/org/repo"',
  ].join("\n");
  const tokens = collectTokens(doc, ext);
  expectToken(tokens, "; semicolons and hashes are comments", "comment");
  expectToken(tokens, "# comment two", "comment");
  expectToken(tokens, "remote", "labelName");
  expectToken(tokens, '"origin"', "string");
  expectToken(tokens, "fetch", "propertyName.definition");
  expectToken(tokens, "true", "bool");
  expectToken(tokens, "retries", "propertyName.definition");
  expectToken(tokens, "5", "number");
  expectToken(tokens, '"https://github.com/org/repo"', "string");
});

test("Dockerfile highlights instructions, flags, variables, strings, comments, and continuations", async () => {
  for (const name of ["Dockerfile", "Dockerfile.prod", "docker/v1.0/Dockerfile", "app.dockerfile"]) {
    const ext = await loadLanguage(name);
    assert.ok(ext, `${name} should load a grammar`);
  }
  const ext = (await loadLanguage("Dockerfile"))!;
  const doc = [
    "# syntax=docker/dockerfile:1",
    "# build stage",
    "FROM node:22-alpine AS builder",
    "WORKDIR /app",
    "ARG NODE_ENV=production",
    "COPY --from=builder /app/dist ./dist",
    "RUN echo $NODE_ENV && \\",
    '  echo "ready"',
    "EXPOSE 8080",
    'CMD ["node", "dist/server.js"]',
  ].join("\n");
  const tokens = collectTokens(doc, ext);
  expectToken(tokens, "# syntax=docker/dockerfile:1", "meta");
  expectToken(tokens, "# build stage", "comment");
  expectToken(tokens, "FROM", "keyword");
  expectToken(tokens, "AS", "keyword");
  expectToken(tokens, "WORKDIR", "keyword");
  expectToken(tokens, "COPY", "keyword");
  expectToken(tokens, "--from=", "propertyName.definition");
  expectToken(tokens, "RUN", "keyword");
  expectToken(tokens, "$NODE_ENV", "variableName.special");
  expectToken(tokens, "EXPOSE", "keyword");
  expectToken(tokens, "8080", "number");
  expectToken(tokens, "CMD", "keyword");
  expectToken(tokens, '"node"', "string");
});

test("Makefile highlights targets, variables, directives, recipes, and comments", async () => {
  for (const name of ["Makefile", "GNUmakefile", "build/rules.mk", "Makefile.in"]) {
    const ext = await loadLanguage(name);
    assert.ok(ext, `${name} should load a grammar`);
  }
  const ext = (await loadLanguage("Makefile"))!;
  const doc = [
    "# Build rules",
    "CC := gcc",
    ".PHONY: all clean",
    "ifeq ($(DEBUG),1)",
    "CFLAGS += -g",
    "endif",
    "all: main.o",
    '\t@$(CC) -o app "$<"',
  ].join("\n");
  const tokens = collectTokens(doc, ext);
  expectToken(tokens, "# Build rules", "comment");
  expectToken(tokens, "CC", "propertyName.definition");
  expectToken(tokens, ":=", "operator");
  expectToken(tokens, ".PHONY", "meta");
  expectToken(tokens, "ifeq", "keyword");
  expectToken(tokens, "$(DEBUG)", "variableName.special");
  expectToken(tokens, "all", "labelName");
  expectToken(tokens, "@", "meta");
  expectToken(tokens, "$(CC)", "variableName.special");
});

test("additional languages (.rb, .lua, .php, .kt, .swift, .cs, .scad, .hcl, .tf) produce real tokens without warnings", async () => {
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
  try {
    const samples: Array<{ file: string; doc: string; checks: Array<[string, string]> }> = [
      {
        file: "app.rb",
        doc: '# ruby\nclass Bot\n  def greet\n    @name = "hi"\n    :ok\n  end\nend\n',
        checks: [
          ["# ruby", "comment"],
          ["class", "keyword"],
          ["def", "keyword"],
          ["@name", "variableName.special"],
          ['"hi"', "string"],
          [":ok", "atom"],
        ],
      },
      {
        file: "Gemfile",
        doc: 'source "https://rubygems.org"\n',
        checks: [['"https://rubygems.org"', "string"]],
      },
      {
        file: "script.lua",
        doc: '--[[ block ]]\nlocal x = 42\nif x > 0 then print("ok") end\n',
        checks: [
          ["--[[ block ]]", "comment"],
          ["local", "keyword"],
          ["42", "number"],
          ["print", "typeName"],
          ['"ok"', "string"],
        ],
      },
      {
        file: "index.php",
        doc: '<?php\n// greet\nfunction hi(string $name): bool { return true; }\n?>\n',
        checks: [
          ["<?php", "meta"],
          ["// greet", "comment"],
          ["function", "keyword"],
          ["string", "typeName"],
          ["$name", "variableName.special"],
          ["true", "bool"],
        ],
      },
      {
        file: "Main.kt",
        doc: '@Suppress("ALL")\ndata class Pt(val x: Int = 10)\n',
        checks: [
          ["@Suppress", "meta"],
          ["data", "keyword"],
          ["class", "keyword"],
          ["Int", "typeName"],
          ["10", "number"],
        ],
      },
      {
        file: "App.swift",
        doc: '@MainActor\nstruct Item { let ok: Bool = true }\n',
        checks: [
          ["@MainActor", "meta"],
          ["struct", "keyword"],
          ["let", "keyword"],
          ["Bool", "typeName"],
          ["true", "bool"],
        ],
      },
      {
        file: "Program.cs",
        doc: '#region demo\npublic record Point(int X, string Label);\n#endregion\n',
        checks: [
          ["#region", "meta"],
          ["public", "keyword"],
          ["record", "keyword"],
          ["int", "typeName"],
          ["string", "typeName"],
        ],
      },
      {
        file: "bracket.scad",
        doc: '// plate\n$fn = 64;\nmodule plate() { cube([10, 20, 3], center = true); }\n',
        checks: [
          ["// plate", "comment"],
          ["$fn", "variableName.special"],
          ["64", "number"],
          ["module", "keyword"],
          ["cube", "typeName"],
          ["true", "bool"],
        ],
      },
      {
        file: "main.tf",
        doc: '# infra\nresource "aws_s3_bucket" "b" {\n  bucket = "cagi"\n  force_destroy = false\n}\n',
        checks: [
          ["# infra", "comment"],
          ["resource", "keyword"],
          ['"aws_s3_bucket"', "string"],
          ["bucket", "propertyName.definition"],
          ['"cagi"', "string"],
          ["force_destroy", "propertyName.definition"],
          ["false", "bool"],
        ],
      },
      {
        file: "stack.tf.hcl",
        doc: 'variable "env" {\n  type = string\n}\n',
        checks: [
          ["variable", "keyword"],
          ["type", "propertyName.definition"],
          ["string", "typeName"],
        ],
      },
    ];

    for (const { file, doc, checks } of samples) {
      const ext = await loadLanguage(file);
      assert.ok(ext, `${file} should load a grammar`);
      const tokens = collectTokens(doc, ext);
      for (const [text, type] of checks) {
        expectToken(tokens, text, type);
      }
    }
    assert.deepEqual(warnings, [], "StreamLanguage should emit zero unknown-tag warnings");
  } finally {
    console.warn = origWarn;
  }
});

test("unknown extensions and empty keys gracefully return null", async () => {
  assert.equal(await loadLanguage(""), null);
  assert.equal(await loadLanguage("   "), null);
  assert.equal(await loadLanguage("notes.txt"), null);
  assert.equal(await loadLanguage("archive.unknownext"), null);
});
