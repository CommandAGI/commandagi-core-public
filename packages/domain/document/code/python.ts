// WHAT A PYTHON CODE FILE RUNS WITH, wherever Pyodide runs it (the browser's `./python-worker.ts`, the local host's
// `packages/runtime/local-host/code-child.mjs`): the Python SDK's design package as text, the CadQuery-style
// importer under `import cadquery`, and the few lines that run the file and hand back its declaration as JSON.

import pythonSdk from "virtual:commandagi-python-sdk";

/** The Python SDK's files, by path under the SDK's root (`commandagi/design/ir.py`, …, `cadquery/__init__.py`). */
export const PYTHON_SDK: Record<string, string> = pythonSdk;

/** Run `__source` (at `__path`, with the JSON `__inputs`) and leave its declaration, as JSON, in `__out`. */
export const PYTHON_RUN = `
import json
from commandagi.design import run_module
__out = json.dumps(run_module(__source, __path, json.loads(__inputs)))
`;

/** Where the SDK is put in Pyodide's file system (it goes first on `sys.path`). */
export const PYTHON_SDK_ROOT = "/sdk";

/**
 * What went wrong, from a Python traceback: its last exception, with the lines it spans. Pyodide's refusal of a
 * package it ships but has not loaded (`yaml` …) suggests an install the sandbox cannot do (no network), so it is said
 * as what the sandbox has instead.
 */
export function pythonError(message: string, sources: Record<string, string> = {}): string {
  const lines = message.trim().split("\n").filter((l) => l.trim());
  const start = lines.map((l, i) => (/^[A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt|Warning)\b/.test(l) ? i : -1)).filter((i) => i >= 0).pop();
  if (start === undefined) return lines.pop() ?? message;
  const said = lines.slice(start).map((l) => l.trim()).join(" ");
  const shipped = /^ModuleNotFoundError: No module named '([^']+)'.* is included in the Pyodide distribution/.exec(said);
  if (shipped)
    return `ModuleNotFoundError: no module ${shipped[1]} here: a code file runs offline with Python's standard library and the SDK, and installs nothing (keep its data in JSON or TOML: json, tomllib)`;
  // Where the last frame of the traceback stands: the file and the line the author wrote.
  const frame = lines.slice(0, start).map((l, i) => ({ i, m: /File "([^"]+)", line (\d+)/.exec(l) })).filter((f) => f.m).pop();
  if (!frame) return said;
  const [, file, line] = frame.m!;
  // A syntax error prints the line with its indent taken off and a caret under the bad token: with the author's text,
  // that is the column, and the error is said as the TypeScript runner says one (`file:line:column: …`).
  const caret = /^SyntaxError\b/.test(said) && start === frame.i + 3 ? lines[start - 1]!.indexOf("^") : -1;
  const known = Object.keys(sources).find((k) => file === k || file!.endsWith(`/${k}`));
  const text = known === undefined ? undefined : sources[known]!.split("\n")[Number(line) - 1];
  const shown = (lines[frame.i + 1] ?? "").replace(/^ {4}/, "").trimEnd();
  const indent = text === undefined || !shown ? -1 : text.indexOf(shown);
  if (caret >= 4 && indent >= 0) {
    const col = indent + caret - 4;
    const token = /^(?:[A-Za-z_]\w*|\d[\w.]*|\*\*|\/\/|[=!<>]=|->|\S)?/.exec(text!.slice(col))![0];
    return `${known}:${line}:${col + 1}: ${said} ${token ? `at ${JSON.stringify(token)}` : "at the end of the line"}`;
  }
  return `${said} (${file!.split("/").pop()}:${line})`;
}
