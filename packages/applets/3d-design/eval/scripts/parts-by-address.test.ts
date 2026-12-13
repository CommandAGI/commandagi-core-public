// A placed file sent by its address (src/parts-by-address.ts; docs/formats.md § a 3D document as it is built). The
// LabRat bench places 38 MB of STEP files, and a cloud place takes a request of about 6 MB, so the hosted site could not
// build it. This starts the real service (its entrypoint, src/main.ts) and a stand-in of the api worker's read of a
// granted file (GET /kernels/3d/v1/parts), and builds an assembly that places one STEP file many times.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { linkedFileKey } from "@commandagi/3d-core/linked-assets";
import { exportDocument } from "../src/kernel-ops.js";

const here = dirname(fileURLToPath(import.meta.url));
const serviceDir = join(here, "..");
/** A block of stock as a STEP file, made by this kernel (the image that runs this has no seed to read one from). */
async function stock(size: [number, number, number]): Promise<Buffer> {
  const doc = addFeature(newDocument("Stock"), { id: "block", name: "Block", type: "box", center: [0, 0, size[2] / 2], size, operation: "new" } as never);
  return Buffer.from((await exportDocument({ docText: serializeDocument(doc), format: "step" })).content, "utf8");
}
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

const PLACEMENTS = 40;
const STOCK = "cloud://home/u1/cad/deck/stock.step";
const SECRET = "cloud://home/u2/cad/secret.step";

/** A rack: one STEP file placed {@link PLACEMENTS} times, 200 mm apart. */
function rack(fileName: string) {
  let doc = newDocument("Rack");
  let key = "";
  for (let i = 0; i < PLACEMENTS; i++) {
    const ref = { id: `stock${i}`, name: `Stock ${i}`, type: "externalPart" as const, fileName, importer: "step" as const, operation: "new" as const, placement: { position: [i * 200, 0, 0] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number], scale: 1 } };
    key = linkedFileKey(ref);
    doc = addFeature(doc, ref as never);
  }
  return { docText: serializeDocument(doc), key };
}

test("an assembly that places one STEP file 40 times by its address builds, reads the file once, and rebuilds when it changes", { timeout: 300_000 }, async () => {
  const BLUE = await stock([100, 60, 20]);
  const RED = await stock([100, 60, 30]);
  // The api worker's read of a granted file: the files by address, and every read counted.
  const files = new Map<string, Buffer>([[STOCK, BLUE]]);
  const reads: string[] = [];
  const grant = "grant-" + randomBytes(8).toString("hex");
  const reader: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const address = url.searchParams.get("address") ?? "";
    reads.push(address);
    if (req.headers.authorization !== `Bearer ${grant}`) return res.writeHead(401).end();
    if (address === SECRET) return res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "forbidden", detail: `${SECRET} is not readable by you` }));
    const bytes = files.get(address);
    if (!bytes) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/octet-stream" }).end(bytes);
  });
  const readerPort = await freePort();
  await new Promise<void>((r) => reader.listen(readerPort, "127.0.0.1", r));
  const partsFrom = { url: `http://127.0.0.1:${readerPort}/kernels/3d/v1/parts`, grant };

  const port = await freePort();
  const token = randomBytes(16).toString("hex");
  const proc = spawn(process.execPath, [join(serviceDir, "node_modules", "tsx", "dist", "cli.mjs"), "src/main.ts"], {
    cwd: serviceDir,
    env: { ...process.env, THREED_EVAL_TOKEN: token, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let words = "";
  proc.stdout.on("data", (c) => (words = (words + c).slice(-2000)));
  proc.stderr.on("data", (c) => (words = (words + c).slice(-2000)));
  const url = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 150_000;
    while ((await fetch(`${url}/healthz`).then((x) => x.text(), () => "")) !== "ok") {
      assert.equal(proc.exitCode, null, `the service exited while starting: ${words}`);
      assert.ok(Date.now() < deadline, `the service did not become ready: ${words}`);
      await new Promise((r) => setTimeout(r, 250));
    }
    const sent: number[] = [];
    const post = async (docText: string, params: Record<string, unknown>) => {
      const bytes = Buffer.from(docText, "utf8");
      const body = JSON.stringify({ inputs: { doc: { id: sha(bytes), bytes: bytes.toString("base64") } }, params });
      sent.push(Buffer.byteLength(body));
      const r = await fetch(`${url}/v1/eval`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body });
      return { status: r.status, body: (await r.json()) as any };
    };
    const { docText, key } = rack("stock.step");

    // The rack by address: the file is read once for 40 placements, and the answer names its version.
    const blue = await post(docText, { parts: { [key]: { format: "step", address: STOCK, sha256: sha(BLUE) } }, partsFrom });
    assert.equal(blue.status, 200, JSON.stringify(blue.body).slice(0, 400));
    assert.deepEqual(blue.body.result.errors, {});
    assert.equal(blue.body.result.bodies, PLACEMENTS);
    assert.deepEqual(blue.body.versions, { [STOCK]: sha(BLUE) });
    assert.deepEqual(reads, [STOCK]);
    const blueVolume = blue.body.result.measure.volume as number;
    assert.ok(Math.abs(blueVolume - PLACEMENTS * 100 * 60 * 20) < 1, `40 blocks: ${blueVolume}`);

    // The same file whole, beside its address (a local host's request): the same build, and nothing is read.
    const whole = await post(docText, { parts: { [key]: { format: "step", data: BLUE.toString("utf8"), address: STOCK, sha256: sha(BLUE) } } });
    assert.equal(whole.status, 200);
    assert.equal(whole.body.result.measure.volume, blueVolume);
    assert.deepEqual(whole.body.versions, { [STOCK]: sha(BLUE) });

    // The request stays small however large and many the placed files are: the address and sha256, never the text.
    assert.ok(sent[0]! < 64 * 1024, `the request by address is ${sent[0]} bytes`);
    assert.ok(sent[0]! + BLUE.length - 1024 < sent[1]!, `the request by address (${sent[0]} bytes) carries none of the file the other (${sent[1]} bytes) sends`);

    // Asked again: the file is found by its sha256, and nothing is read.
    const again = await post(docText, { parts: { [key]: { format: "step", address: STOCK, sha256: sha(BLUE) } }, partsFrom });
    assert.equal(again.status, 200);
    assert.equal(again.body.result.measure.volume, blueVolume);
    assert.equal(reads.length, 1);

    // The file changed between two requests: another sha256, a miss, read and built again.
    files.set(STOCK, RED);
    const red = await post(docText, { parts: { [key]: { format: "step", address: STOCK, sha256: sha(RED) } }, partsFrom });
    assert.equal(red.status, 200, JSON.stringify(red.body).slice(0, 400));
    assert.deepEqual(red.body.versions, { [STOCK]: sha(RED) });
    assert.ok(Math.abs(red.body.result.measure.volume - blueVolume * 1.5) < 1, "the rack of the changed file is built from it");
    assert.deepEqual(reads, [STOCK, STOCK]);

    // The file changed after the caller named its bytes: refused by its address, never built from other bytes.
    const named = sha("a version nobody holds now");
    const changed = await post(docText, { parts: { [key]: { format: "step", address: STOCK, sha256: named } }, partsFrom });
    assert.equal(changed.status, 422);
    assert.equal(changed.body.error, "part_unreadable");
    assert.equal(changed.body.address, STOCK);
    assert.match(changed.body.reason, /changed since the request named it/);

    // A file the caller cannot read: refused by its address, with the reader's words.
    const secret = await post(docText, { parts: { [key]: { format: "step", address: SECRET, sha256: named } }, partsFrom });
    assert.equal(secret.status, 422);
    assert.equal(secret.body.address, SECRET);
    assert.match(secret.body.reason, /403: cloud:\/\/home\/u2\/cad\/secret\.step is not readable by you/);

    // A file by address that this instance has not kept, and no reader named: refused by its address.
    const noReader = await post(docText, { parts: { [key]: { format: "step", address: SECRET, sha256: named } } });
    assert.equal(noReader.status, 422);
    assert.match(noReader.body.reason, /names no reader for it/);
  } finally {
    proc.kill();
    reader.close();
  }
});
