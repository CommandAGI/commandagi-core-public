#!/usr/bin/env node
// Refuses a patch of the SMLib fork whose changed file does not start with a complete provenance header
// (docs/research/cad-kernels.md § design (c): upstream path and commit, licence, what changed and why, the agent
// run, the fixtures that cover it), or that drops the upstream SPDX licence line.
//
//   node packages/kernels/smlib-fork/check-provenance.mjs              every patch in patches/
//   node packages/kernels/smlib-fork/check-provenance.mjs --selftest   prove it refuses a patch without a header
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PATCHES = join(dirname(fileURLToPath(import.meta.url)), "patches");
const FIELDS = ["CommandAGI fork of SMLib — provenance", "upstream:", "licence:", "change:", "why:", "agent run:", "fixtures:"];

/** Problems of one patch's text: missing header fields among its added lines, or a removed SPDX line. */
export function problems(text) {
  const added = text.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  const removed = text.split("\n").filter((l) => l.startsWith("-") && !l.startsWith("---"));
  const out = FIELDS.filter((f) => !added.some((l) => l.includes(f))).map((f) => `no "${f}" in its header`);
  if (removed.some((l) => l.includes("SPDX-"))) out.push("removes an SPDX line");
  if (!added.concat(text.split("\n").filter((l) => l.startsWith(" "))).some((l) => l.includes("SPDX-License-Identifier: Apache-2.0")))
    out.push("the file carries no Apache-2.0 SPDX line");
  return out;
}

if (process.argv.includes("--selftest")) {
  const bare = "--- a/x.cpp\n+++ b/x.cpp\n@@ -1,2 +1,2 @@\n // SPDX-License-Identifier: Apache-2.0\n-int a;\n+int b;\n";
  if (problems(bare).length === 0) {
    console.error("check-provenance selftest: a patch without a header passed");
    process.exit(1);
  }
  console.log("check-provenance selftest: a patch without a header is refused");
} else {
  let failed = 0;
  const files = readdirSync(PATCHES).filter((f) => f.endsWith(".patch"));
  for (const f of files) {
    const p = problems(readFileSync(join(PATCHES, f), "utf8"));
    for (const msg of p) console.error(`patches/${f}: ${msg}`);
    failed += p.length ? 1 : 0;
  }
  if (failed) process.exit(1);
  console.log(`check-provenance: ${files.length} patches, each with a complete header`);
}
