// Self-check for the eda-eval service — runs the REAL ngspice binary + the real board 3D generator and
// asserts known-good numeric results. Run inside the built image (`npm run selfcheck`) to prove the
// native tail is wired: ngspice on PATH, deck generation, rawfile parsing, and STEP emission.
//
//   1. SPICE: a 10V source across a 1k/1k divider → node 2 must sit at 5.000V (±10mV). This exercises the
//      whole chain: deck → `ngspice -b` → ASCII rawfile → parsed vectors.
//   2. 3D board: a 50×30mm board → a valid non-empty STEP (ISO-10303-21 header, closed-shell body).
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { simulate } from "../src/simulate.js";
import { boardModel3d } from "../src/model3d.js";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  console.log("eda-eval selfcheck");

  // 1) Resistive divider operating point: V1=10V, R1=R2=1k → V(2) = 5V.
  console.log("[1] SPICE .op — 1k/1k divider from 10V");
  const divider = ["* divider", "V1 1 0 DC 10", "R1 1 2 1k", "R2 2 0 1k", ".op", ".end", ""].join(
    "\n",
  );
  const sim = await simulate({ spiceDeck: divider, analysis: "op" });
  check("simulation ran", sim.ok, sim.error || sim.log.slice(-400));
  if (sim.ok) {
    // Find the node-2 voltage vector (ngspice names it v(2) / V(2) / 2 depending on version).
    const v2 = sim.vectors.find(
      (v) => /(^|\W)2(\W|$)/.test(v.name) || v.name.toLowerCase() === "v(2)",
    );
    const val = v2?.values?.[0];
    check(
      "V(2) vector present",
      v2 !== undefined,
      `vectors: ${sim.vectors.map((v) => v.name).join(", ")}`,
    );
    check("V(2) ≈ 5.0V", val !== undefined && Math.abs(val - 5) < 0.01, `got ${val}`);
  }

  // 2) Board STEP from a 50×30 board with an Edge.Cuts outline and one two-pin through-hole part.
  console.log("[2] board 3D — STEP export");
  const pcb = [
    "(kicad_pcb (version 20221018) (generator eda-eval-selfcheck)",
    '  (gr_rect (start 0 0) (end 50 30) (layer "Edge.Cuts") (width 0.1))',
    '  (footprint "Test:Axial" (layer "F.Cu") (at 25 15)',
    '    (property "Reference" "R1" (at 0 -2 0) (layer "F.SilkS"))',
    '    (pad "1" thru_hole circle (at -3.81 0) (size 1.8 1.8) (drill 1) (layers "*.Cu" "*.Mask"))',
    '    (pad "2" thru_hole circle (at 3.81 0) (size 1.8 1.8) (drill 1) (layers "*.Cu" "*.Mask")))',
    ")",
    "",
  ].join("\n");
  const step = await boardModel3d(pcb, "step");
  check(
    "STEP has ISO-10303-21 header",
    step.content.startsWith("ISO-10303-21"),
    step.content.slice(0, 40),
  );
  const data = step.content.split("\n").filter((line) => line.startsWith("#"));
  check("every STEP data line ends with ;", data.length > 100 && data.every((line) => line.endsWith(";")));
  check(
    "STEP is an assembly: the board and R1's bounding body, each a solid",
    (step.content.match(/MANIFOLD_SOLID_BREP/g) ?? []).length === 2 &&
      (step.content.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE/g) ?? []).length === 2 &&
      step.content.includes("'R1 (bounding body)'"),
  );
  check(
    "the board has R1's two holes, as cylinders",
    step.report?.holes === 2 && (step.content.match(/CYLINDRICAL_SURFACE/g) ?? []).length === 4,
    JSON.stringify(step.report),
  );

  // OBJ export should also produce geometry.
  const obj = await boardModel3d(pcb, "obj");
  check("OBJ has vertices + faces", /\nv /.test(obj.content) && /\nf /.test(obj.content));

  // 3) The service itself: every import the vendored layout resolves must hold when the process starts, and the HTTP
  //    doors must answer. The 2026-10-23 flat layout built an image whose service died on start, and only the requests
  //    (never the selfcheck) noticed. This starts it the way `npm start` does.
  console.log("[3] the service starts and answers /healthz and /model3d");
  const port = 18000 + Math.floor(Math.random() * 2000);
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd,
    env: { ...process.env, PORT: String(port), EDA_EVAL_TOKEN: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (c) => (log += c));
  child.stderr.on("data", (c) => (log += c));
  const answer = async (path: string, init?: RequestInit): Promise<Response | null> => {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) return null;
      try {
        const r = await fetch(`http://127.0.0.1:${port}${path}`, init);
        if (r.ok) return r;
      } catch {
        /* not listening yet */
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  };
  try {
    const health = await answer("/healthz");
    check("the service answers /healthz", health !== null, `the process did not answer; ${log.slice(-400)}`);
    const model = await answer("/model3d?format=json", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pcb }),
    });
    check("/model3d answers the board over HTTP", model !== null, `HTTP answer missing; ${log.slice(-400)}`);
  } finally {
    child.kill("SIGTERM");
  }

  if (failures > 0) {
    console.error(`\neda-eval selfcheck FAILED (${failures} check(s))`);
    process.exit(1);
  }
  console.log("\neda-eval selfcheck OK");
}

main().catch((e) => {
  console.error("selfcheck crashed:", e);
  process.exit(1);
});
