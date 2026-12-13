// THE ROUND TRIP: server observes with the real kernel → a client with NO kernel rebuilds the same
// document → do they agree?
//
// This is the end-to-end version of the parity proof. Parity showed that a payload-backed OccApi
// answers like the kernel; this shows that `rebuildFromObservation` produces the same DOCUMENT — the
// same bodies, the same triangles, the same face spans — as `rebuild()` did with 63 MB of WASM.
//
// The client here holds no OCCT at all: its `occ` is the payload, and its `gcs` is a stub standing in
// for PlaneGCS (which is 497 KB and stays in the browser, but is not what this is testing).
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { serializeDocument, deserializeDocument } from "@commandagi/3d-core/io";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import {
  rebuildFromObservation,
  needsServerRebuild,
} from "@commandagi/app-3d-design/ui/model/rebuild-thin";
import { observeThreeD } from "../src/observe.js";
import { getKernel } from "../src/kernel.js";

/**
 * Run the round trip. Exported so `selfcheck` gates the IMAGE on it: this is the end-to-end version of
 * the claim the thin client rests on, so it must fail a release rather than only a dev machine.
 */
export async function runThinRoundtrip(verbose = true): Promise<{ ok: boolean; summary: string }> {
  let failed = false;
  const say = (m: string) => {
    if (verbose) console.log(m);
  };
  const check = (name: string, ok: boolean, detail = "") => {
    if (!ok) {
      failed = true;
      console.error(`  [FAIL] ${name} ${detail}`);
    }
  };
  const near = (a: number, b: number, e = 1e-6) =>
    Math.abs(a - b) <= e * Math.max(1, Math.abs(a), Math.abs(b));

  function part(): string {
    let doc = newDocument("Thin");
    doc = addFeature(doc, {
      id: "b1",
      name: "Base",
      type: "box",
      center: [0, 0, 0],
      size: [40, 40, 6],
      operation: "new",
    } as any);
    doc = addFeature(doc, {
      id: "c1",
      name: "Boss",
      type: "cylinder",
      center: [0, 0, 6],
      axis: [0, 0, 1],
      radius: 8,
      height: 14,
      operation: "add",
    } as any);
    // A kernel-FREE feature alongside the b-reps, so the merge is exercised rather than assumed: this one
    // must be built by the CLIENT while the solids come from the server.
    doc = addFeature(doc, {
      id: "m1",
      name: "Imported",
      type: "meshBody",
      positions: [0, 0, 20, 10, 0, 20, 0, 10, 20],
      indices: [0, 1, 2],
    } as any);
    return serializeDocument(doc);
  }

  const text = part();
  const doc = deserializeDocument(text);

  // ── The reference: what a browser with the kernel produces today ────────────────────────────────
  const kernel = await getKernel();
  const thick = rebuild(deserializeDocument(text), kernel as any);

  // ── The thin path: server observes, client rebuilds with NO kernel ──────────────────────────────
  const served = await observeThreeD(text, "sha-roundtrip");
  // A stub GCS: this document has no sketches, and PlaneGCS is not what is under test.
  const gcs = new Proxy(
    {},
    {
      get() {
        throw new Error("gcs not needed for this document");
      },
    },
  ) as any;
  const thin = rebuildFromObservation(doc, served.observation, served.meshes, gcs);

  say("--- shape of the result ---");
  say(`bodies  thick=${thick.bodies.length} thin=${thin.bodies.length}`);
  say(`meshes  thick=${thick.meshes.length} thin=${thin.meshes.length}`);
  say(`meshBodies (client-built) thick=${thick.meshBodies.length} thin=${thin.meshBodies.length}`);
  say(
    `deferredToServer=${JSON.stringify(thin.diagnostics.deferredToServer)} missingMeshes=${JSON.stringify(thin.diagnostics.missingMeshes)}`,
  );
  say(`errors thick=${JSON.stringify(thick.errors)} thin=${JSON.stringify(thin.errors)}`);

  check(
    "same body count",
    thick.bodies.length === thin.bodies.length,
    `${thick.bodies.length} vs ${thin.bodies.length}`,
  );
  check("same mesh count", thick.meshes.length === thin.meshes.length);
  check(
    "the kernel-free feature was built LOCALLY",
    thin.meshBodies.length === thick.meshBodies.length && thin.meshBodies.length === 1,
  );
  check("b-rep features were deferred, not failed", thin.diagnostics.deferredToServer.length > 0);
  check("nothing went missing", thin.diagnostics.missingMeshes.length === 0);
  check(
    "no user-visible errors",
    Object.keys(thin.errors).length === 0,
    JSON.stringify(thin.errors),
  );

  say("--- triangles are byte-identical ---");
  for (let i = 0; i < thick.meshes.length; i++) {
    const a = thick.meshes[i]!.mesh,
      b = thin.meshes[i]!.mesh;
    check(
      `mesh[${i}] positions length`,
      a.positions.length === b.positions.length,
      `${a.positions.length} vs ${b.positions.length}`,
    );
    check(`mesh[${i}] indices length`, a.indices.length === b.indices.length);
    let maxDelta = 0;
    for (let k = 0; k < a.positions.length; k++)
      maxDelta = Math.max(maxDelta, Math.abs(a.positions[k]! - b.positions[k]!));
    check(`mesh[${i}] positions identical`, maxDelta === 0, `max delta ${maxDelta}`);
    let idxSame = true;
    for (let k = 0; k < a.indices.length; k++)
      if (a.indices[k] !== b.indices[k]) {
        idxSame = false;
        break;
      }
    check(`mesh[${i}] indices identical`, idxSame);
    // faceGroups is what makes picking a face possible without the kernel — a GLB would have lost it.
    check(
      `mesh[${i}] faceGroups survived`,
      (b.faceGroups?.length ?? 0) === (a.faceGroups?.length ?? 0),
      `${a.faceGroups?.length} vs ${b.faceGroups?.length}`,
    );
    say(
      `  mesh[${i}]: ${a.indices.length / 3} tris, faceGroups ${a.faceGroups?.length} → ${b.faceGroups?.length}`,
    );
  }

  say("--- the thin result answers queries like the thick one ---");
  const ts = thick.meshes[0]!.shape,
    ns = thin.meshes[0]!.shape;
  check("same face count", thick.occ.getFaces(ts).length === thin.occ.getFaces(ns).length);
  check("same volume", near(thick.occ.getVolume(ts), thin.occ.getVolume(ns)));
  check(
    "same bbox",
    JSON.stringify(thick.occ.getBoundingBox(ts)) === JSON.stringify(thin.occ.getBoundingBox(ns)),
  );
  say(
    `  faces ${thick.occ.getFaces(ts).length}/${thin.occ.getFaces(ns).length}  vol ${thin.occ.getVolume(ns).toFixed(3)}`,
  );

  say("--- needsServerRebuild: a local-only document must not round-trip at all ---");
  let local = newDocument("LocalOnly");
  local = addFeature(local, {
    id: "m1",
    name: "Mesh",
    type: "meshBody",
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2],
  } as any);
  check("a mesh-only document needs no server", needsServerRebuild(local) === false);
  check("a document with a solid does", needsServerRebuild(doc) === true);

  const payloadBytes = JSON.stringify({
    observation: served.observation,
    meshes: served.meshes,
  }).length;
  say(`\npayload (observation + meshes) = ${payloadBytes} bytes, against a 63 MB kernel download`);
  return {
    ok: !failed,
    summary:
      `bodies=${thin.bodies.length} tris=${(thin.meshes[0]?.mesh.indices.length ?? 0) / 3} ` +
      `faceGroups=${thin.meshes[0]?.mesh.faceGroups?.length} payload=${payloadBytes}B`,
  };
}

// Direct run: `npx tsx scripts/thin-roundtrip.ts`
if (import.meta.url === `file://${process.argv[1]}`) {
  const out = await runThinRoundtrip(true);
  console.log(
    out.ok
      ? "\nPASS — a client with NO kernel rebuilds the same document, byte for byte."
      : "\nFAILED",
  );
  process.exit(out.ok ? 0 : 1);
}
