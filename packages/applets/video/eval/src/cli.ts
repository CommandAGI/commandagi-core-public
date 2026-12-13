// Render a video's code to a file on this machine: the same renderer as the HTTP service (main.ts), with the
// graph the code declares and the media read beside it. A `.vid.py` runs through the Python SDK; a `.vid.tsx`, `.vid.jsx`
// or `.vid.rs` through the local host's headless evaluation (`commandagi code eval`, docs/code-sandbox.md), which needs
// the workbench's code bundle (`pnpm workbench:bundle`).
//
//   npx tsx src/cli.ts Reel.vid.tsx [--out Reel.mp4] [--format mp4|webm|gif] [--quality high|medium|low]
//                                  [--width W --height H] [--start S --end S] [--artboard NAME]
//
// The code runs through `commandagi.design.run_module` (sdk/python of this checkout, or the `commandagi`
// package when PYTHONPATH already holds one). FFMPEG_PATH picks the ffmpeg (render.ts: it needs lavfi).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderGraph } from "./render.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const SDK = join(REPO, "sdk/python");
const VIDEO = /\.vid\.(py|tsx|jsx|rs)$/;
const USAGE = "usage: cli.ts <video.vid.{py,tsx,jsx,rs}> [--out FILE] [--format mp4|webm|gif] [--quality high|medium|low] [--width W] [--height H] [--start S] [--end S] [--artboard NAME]";

function parse(argv: string[]) {
  const [file, ...rest] = argv;
  if (!file || file.startsWith("--")) throw new Error(USAGE);
  if (!VIDEO.test(file)) throw new Error(`${file}: a video's code is a .vid.py, .vid.tsx, .vid.jsx or .vid.rs`);
  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i], value = rest[i + 1];
    if (!key?.startsWith("--") || value === undefined) throw new Error(USAGE);
    flags[key.slice(2)] = value;
  }
  const known = ["out", "format", "quality", "width", "height", "start", "end", "artboard"];
  for (const k of Object.keys(flags)) if (!known.includes(k)) throw new Error(`--${k} is not an option. ${USAGE}`);
  const format = (flags.format ?? "mp4") as "mp4" | "webm" | "gif";
  if (!["mp4", "webm", "gif"].includes(format)) throw new Error(`--format is mp4, webm or gif, not ${format}`);
  const quality = (flags.quality ?? "high") as "high" | "medium" | "low";
  if (!["high", "medium", "low"].includes(quality)) throw new Error(`--quality is high, medium or low, not ${quality}`);
  const num = (k: string) => (flags[k] === undefined ? undefined : Number(flags[k]));
  const path = resolve(file);
  return {
    path,
    // One of the video's own artboards joins the file's name, as the editor's Export names it.
    out: resolve(flags.out ?? join(dirname(path), `${basename(path).replace(VIDEO, "")}${flags.artboard ? `-${flags.artboard.replace(/[\\/:*?"<>|]+/g, "_")}` : ""}.${format}`)),
    artboard: flags.artboard,
    format,
    quality,
    width: num("width"),
    height: num("height"),
    start: num("start"),
    end: num("end"),
  };
}

/** The op graph the file declares: from the Python SDK for Python, else from the local host's headless evaluation. */
function graphOf(path: string) {
  if (!path.endsWith(".py")) {
    const dir = mkdtempSync(join(tmpdir(), "vid-graph-")), out = join(dir, "graph.json");
    try {
      execFileSync(process.execPath, [join(REPO, "packages/runtime/local-host/cli.mjs"), "code", "eval", path, "--out", out], { stdio: ["ignore", "ignore", "inherit"] });
      const run = JSON.parse(readFileSync(out, "utf8")).runs?.[0];
      if (!run?.graph) throw new Error(`${path}: ${run?.error ?? "the code declared no graph"}`);
      return run.graph;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const program = [
    "import json, sys",
    "from commandagi.design import run_module",
    "path = sys.argv[1]",
    "print(json.dumps(run_module(open(path).read(), path)['graph']))",
  ].join("\n");
  const env = { ...process.env, PYTHONPATH: [process.env.PYTHONPATH, SDK].filter(Boolean).join(":") };
  const out = execFileSync(process.env.PYTHON || "python3", ["-c", program, path], { env, maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(out.toString("utf8"));
}

async function main() {
  const o = parse(process.argv.slice(2));
  const graph = graphOf(o.path);
  // Each source names its file by path from the code.
  const files: Record<string, Uint8Array> = {};
  for (const node of Object.values<any>(graph.nodes)) {
    const p = node.inputs?.__asset?.kind === "file" ? node.inputs.__asset.$file : undefined;
    if (p && !files[p]) files[p] = readFileSync(join(dirname(o.path), p));
  }
  const r = await renderGraph(graph, {
    files,
    format: o.format,
    quality: o.quality,
    ...(o.width ? { width: o.width } : {}),
    ...(o.height ? { height: o.height } : {}),
    ...(o.start !== undefined ? { start: o.start } : {}),
    ...(o.end !== undefined ? { end: o.end } : {}),
    ...(o.artboard !== undefined ? { artboard: o.artboard } : {}),
  });
  writeFileSync(o.out, r.bytes);
  console.log(`${o.out}: ${r.notes}`);
  for (const u of r.unsupported) console.log(`  not rendered: ${u}`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
