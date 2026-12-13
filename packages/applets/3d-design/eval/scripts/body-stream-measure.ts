// BODY BY BODY, MEASURED (docs/research/3d-performance.md § body by body): the 3D service (src/main.ts, real kernel)
// answers one observe two ways, and the client reads it as the editor would:
//
//   whole    one JSON answer, written once every body is observed and meshed
//   stream   `delivery: "chunks"`: each body a line as soon as the rebuild has made it final, then the end
//            (src/observe-core.ts `ObserveChunk`), assembled into the whole answer
//   focused  (edits) the same with the edit's focus (its feature): only the bodies it names stream, the others are
//            their box in the end
//
// over two links: loopback, and a throttled loopback (a TCP proxy written here, with a bandwidth and a round trip of its
// own, so the bytes take the time a slow link takes). For each document (./bench-docs.ts) an OPEN (a fresh service:
// nothing built) and EDITS (the service warm, an edit never built before). First visible: the first body's triangles
// decoded; complete: every body read and decoded (the stream assembled).
//
//   npx tsx scripts/body-stream-measure.ts [--runs 5] [--opens 3] [--mbit 20] [--rtt 40] [--only name] [--office path] [--out file.json]
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { loadavg } from "node:os";
import { percentiles } from "@commandagi/world/spans.js";
import { serializeDocument } from "@commandagi/3d-core/io";
import { decodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { assembleObserveChunks } from "@commandagi/world/observe-chunks.js";
import type { ObserveChunk } from "../src/observe-core.js";
import { benchDocuments, type BenchDoc } from "./bench-docs.js";
import { startService } from "./service-child.js";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const runs = Number(arg("--runs") ?? 5);
const opens = Number(arg("--opens") ?? 3);
const mbit = Number(arg("--mbit") ?? 20);
const rttMs = Number(arg("--rtt") ?? 40);
const only = arg("--only");
const r1 = (x: number) => Math.round(x * 10) / 10;
const TOKEN = randomBytes(16).toString("hex");
const load = [loadavg()[0]!];

/**
 * A loopback TCP proxy to `port` with a link's limits: each direction carries `mbit` megabits a second, and each
 * byte arrives half a round trip after it was sent (and after the bytes before it).
 */
function throttle(port: number, { mbit, rttMs }: { mbit: number; rttMs: number }): Promise<{ port: number; close: () => Promise<void> }> {
  const bytesPerMs = (mbit * 1e6) / 8 / 1000;
  // One queue a direction, drained in order: two timers of different delays may fire out of their order.
  const pipe = (from: Socket, to: Socket) => {
    let free = 0, timer: ReturnType<typeof setTimeout> | null = null, ended = false;
    const queue: { at: number; data: Buffer }[] = [];
    const drain = () => {
      timer = null;
      const now = performance.now();
      while (queue.length && queue[0]!.at <= now) to.writable && to.write(queue.shift()!.data);
      if (queue.length) timer = setTimeout(drain, queue[0]!.at - now);
      else if (ended) to.end();
    };
    from.on("data", (data: Buffer) => {
      const start = Math.max(performance.now(), free);
      free = start + data.length / bytesPerMs;
      queue.push({ at: free + rttMs / 2, data });
      timer ??= setTimeout(drain, queue[0]!.at - performance.now());
    });
    from.on("end", () => {
      ended = true;
      timer ??= setTimeout(drain, 0);
    });
    from.on("error", () => to.destroy());
  };
  const sockets = new Set<Socket>();
  const server: Server = createServer((client) => {
    const upstream = createConnection({ port, host: "127.0.0.1" });
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    }
    pipe(client, upstream);
    pipe(upstream, client);
  });
  return new Promise((ok) =>
    server.listen(0, "127.0.0.1", () =>
      ok({
        port: (server.address() as { port: number }).port,
        close: () => new Promise<void>((done) => {
          for (const s of sockets) s.destroy();
          server.close(() => done());
        }),
      }),
    ),
  );
}

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });

interface Sample {
  firstVisible: number;
  complete: number;
  bytes: number;
  bodies: number;
  /** Bodies drawn before the answer's end arrived. */
  early: number;
}

/** One observe of `text` at `url`, read as the editor reads it. */
async function observeOnce(url: string, text: string, stream: boolean, focus?: string[]): Promise<Sample> {
  let firstVisible = 0, bytes = 0, early = 0;
  const t0 = performance.now();
  const draw = (m: BodyMeshTransfer) => {
    decodeMesh(m);
    if (!firstVisible) firstVisible = performance.now() - t0;
  };
  const res = await fetch(`${url}/v1/observe`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ inputs: { doc: docFile(text) }, params: { digest: "d", ...(stream ? { delivery: "chunks" } : {}), ...(focus ? { focus } : {}) } }) });
  if (res.status !== 200) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  let bodies: number;
  if (!stream) {
    const body = await res.text();
    bytes = Buffer.byteLength(body);
    const answer = JSON.parse(body) as { result: { observation: { bodies: unknown[] }; meshes: BodyMeshTransfer[] } };
    for (const m of answer.result.meshes) draw(m);
    bodies = answer.result.observation.bodies.length;
  } else {
    const chunks: ObserveChunk[] = [];
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let rest = "";
    const line = (l: string) => {
      if (!l) return;
      const c = JSON.parse(l) as ObserveChunk | { kind: "failed"; error: string };
      if (c.kind === "failed") throw new Error(`the stream failed: ${c.error}`);
      chunks.push(c);
      if (c.kind === "body" && c.mesh) (draw(c.mesh), early++);
      if (c.kind === "end") for (const m of c.meshes) draw(m);
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      rest += decoder.decode(value, { stream: true });
      let at: number;
      while ((at = rest.indexOf("\n")) >= 0) {
        line(rest.slice(0, at));
        rest = rest.slice(at + 1);
      }
    }
    line(rest);
    bodies = assembleObserveChunks(chunks).observation.bodies.length;
  }
  const complete = performance.now() - t0;
  return { firstVisible: r1(firstVisible || complete), complete: r1(complete), bytes, bodies, early };
}

const summary = (xs: Sample[]) => {
  const p = (k: keyof Sample) => percentiles(xs.map((x) => x[k])).p50;
  return { n: xs.length, firstVisible: p("firstVisible"), complete: p("complete"), kB: r1(p("bytes")! / 1024), bodies: p("bodies"), early: p("early") };
};

const LINKS = [{ name: "loopback" }, { name: `${mbit} Mbit/s, ${rttMs} ms`, mbit, rttMs }] as const;

/** The service at `url` through `link`. */
async function through(url: string, link: (typeof LINKS)[number]) {
  if (!("mbit" in link)) return { url, close: async () => {} };
  const p = await throttle(Number(new URL(url).port), link);
  return { url: `http://127.0.0.1:${p.port}`, close: p.close };
}

async function measure(b: BenchDoc) {
  const text = (doc: ThreeDDocument) => serializeDocument(doc);
  const edited = (i: number) => text({ ...b.doc, features: { ...b.doc.features, [b.feature]: { ...b.doc.features[b.feature]!, ...b.patch(i) } as never } });
  const out: Record<string, { open: Record<string, ReturnType<typeof summary>>; edit: Record<string, ReturnType<typeof summary>> }> = {};
  let i = 0;
  for (const link of LINKS) {
    const open: Record<string, Sample[]> = { whole: [], stream: [] }, edit: Record<string, Sample[]> = { whole: [], stream: [] };
    for (let r = 0; r < opens; r++)
      for (const stream of r % 2 ? [true, false] : [false, true]) {
        const service = await startService(TOKEN);
        const via = await through(service.url, link);
        try {
          open[stream ? "stream" : "whole"]!.push(await observeOnce(via.url, text(b.doc), stream));
        } finally {
          await via.close();
          await service.stop();
        }
      }
    const service = await startService(TOKEN);
    const via = await through(service.url, link);
    try {
      await observeOnce(via.url, text(b.doc), false);
      for (let r = 0; r < runs; r++)
        for (const mode of r % 2 ? ["focused", "stream", "whole"] : ["whole", "stream", "focused"]) (edit[mode] ??= []).push(await observeOnce(via.url, edited(i++), mode !== "whole", mode === "focused" ? [b.feature] : undefined));
    } finally {
      await via.close();
      await service.stop();
    }
    out[link.name] = { open: { whole: summary(open.whole!), stream: summary(open.stream!) }, edit: { whole: summary(edit.whole!), stream: summary(edit.stream!), focused: summary(edit.focused!) } };
    console.error(`${b.name} / ${link.name}: ${JSON.stringify(out[link.name])}`);
  }
  return { doc: b.name, features: Object.keys(b.doc.features).length, edit: b.edit, links: out };
}

const docs = (await benchDocuments({ office: arg("--office"), router: arg("--router") })).filter((d) => (only ? d.name.includes(only) : d.size !== "small" && d.name !== "bracket40"));
const rows = [];
for (const b of docs) rows.push(await measure(b));
load.push(loadavg()[0]!);
const result = { measured: new Date().toISOString(), node: process.version, load: load.map(r1), runs, opens, link: { mbit, rttMs }, rows };
const file = arg("--out");
if (file) writeFileSync(file, `${JSON.stringify(result, null, 1)}\n`);
console.log(JSON.stringify(result, null, 1));
