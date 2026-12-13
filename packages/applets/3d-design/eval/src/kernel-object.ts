// The 3D kernel in a Durable Object (docs/local-platform.md § the Durable Object's share): one object per document text,
// named by the text's content id, answering the kernel contract's `observe` and `check` (`ENGINE_OPS`) with the engine the page runs
// (./engine.ts) and the same occt-wasm binary as the service. The Worker entry (./kernel-object-worker.ts) gives it
// the binaries; a Node test gives it the same ones from node_modules.
//
// - The kernel is loaded in the first request, never at the module's top level: a Worker's top level must finish in 1 s.
// - The object keeps the answer for its one text, so a repeated call of that op on that text (the same `params`, which
//   carry the device definitions a `check` names) costs no rebuild. A request whose document is not the object's text is refused (400): the caller names the object by it.
// - A trap or an out-of-memory in the kernel answers 503 `kernel_unavailable`, which falls to the next cloud place
//   (packages/domain/world/kernels.js), and the object records `over`: every later request to it falls at once,
//   without loading the kernel. `POST /over` records the same for a caller whose request found the object reset (an
//   isolate over Cloudflare's 128 MB is replaced, and the caller sees an error, not an answer).
// - Every other op is 404, which also falls.
import type { OcctKernel } from "occt-wasm";
import type { GcsApi } from "@commandagi/gcs-core";
import { createEngine, ENGINE_OPS, type Engine } from "./engine.js";

/** What the object needs from its place: a kernel of its own (the two binaries, loaded) and the build id. */
export interface KernelObjectPlace {
  load(): Promise<{ occt: OcctKernel; gcs: GcsApi; gcsMemoryBytes(): number }>;
  build: string;
  /** The kernel's WebAssembly memory may not grow past this (its declared maximum). */
  maxMemoryBytes: number;
  /** A fault of the place itself (not of a document) seen during the last call, or null. */
  fault?(): string | null;
}

/**
 * A rebuild that reached the kernel's maximum memory may have had an allocation refused inside a feature, which the
 * rebuild reports as that feature's failure: the answer would blame the document. Within this much of the maximum,
 * or with a failure that names memory, the object answers 503 and the next place rebuilds it.
 */
const NEAR_MAXIMUM = 2 * 2 ** 20;
const MEMORY_WORDS = /bad_alloc|out of memory|outofmemory|memory access out of bounds|cannot enlarge memory/i;

/** The part of a Durable Object's storage the object uses. */
export interface KernelObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** An answer of lines of JSON, given at once (a kept streamed answer). */
const ndjson = (lines: readonly string[]) => new Response(lines.map((l) => `${l}\n`).join(""), { status: 200, headers: { "content-type": "application/x-ndjson" } });

export class KernelObject {
  private engine: Promise<{ engine: Engine; gcsMemoryBytes(): number }> | null = null;
  private docId: string | null = null;
  /** The answer for this object's text, by the request's `params` (digest and materials are the caller's). */
  private kept: { key: string; status: number; body: Record<string, unknown>; lines?: string[] } | null = null;
  /** Rebuilds run, answers given from `kept` and kernels loaded, for the probe and the tests. */
  private counts = { built: 0, kept: 0, loads: 0 };

  constructor(
    private readonly storage: KernelObjectStorage,
    private readonly place: KernelObjectPlace,
  ) {}

  private loaded() {
    if (!this.engine) this.counts.loads++;
    return (this.engine ??= this.place.load().then(({ occt, gcs, gcsMemoryBytes }) => ({ engine: createEngine({ occt, gcs, build: this.place.build, place: "cloud", yielding: { everyMs: 50 } }), gcsMemoryBytes })));
  }

  private async over(reason: string) {
    await this.storage.put("over", reason);
    // The heap may be damaged: this object's kernel answers no more, and its memory goes when the object does.
    this.engine = null;
    this.kept = null;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/over") {
      const reason = (await request.text()).slice(0, 300) || "the object was reset";
      await this.over(reason);
      return json(200, { over: reason });
    }
    // Not a contract route: the probe's view of the kernel (`?load` loads it first). The api worker never forwards it.
    if (request.method === "GET" && url.pathname === "/stats") {
      if (url.searchParams.has("load")) await this.loaded();
      const at = this.engine ? await this.engine : null;
      return json(200, { loaded: !!at, ...(at ? { ...at.engine.stats(), gcsMemoryBytes: at.gcsMemoryBytes() } : {}), ...this.counts, over: (await this.storage.get<string>("over")) ?? null });
    }
    if (request.method === "GET" && url.pathname === "/v1/health") return json(200, { kernel: "3d", build: this.place.build });
    const over = await this.storage.get<string>("over");
    if (over) return json(503, { error: "kernel_unavailable", reason: `this document is too large for a Durable Object here: ${over}` });
    const op = /^\/v1\/([a-z][a-z0-9-]{0,31})$/.exec(url.pathname)?.[1];
    if (request.method !== "POST" || !op) return json(404, { error: "no_such_op", reason: `no route ${request.method} ${url.pathname}` });
    if (!(ENGINE_OPS as readonly string[]).includes(op)) return json(404, { error: "no_such_op", reason: `the Durable Object's 3D kernel answers only ${ENGINE_OPS.join(" and ")}, not "${op}"` });
    let body: { inputs?: { doc?: { id?: unknown } }; params?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json(400, { error: "the request is not JSON" });
    }
    const id = body?.inputs?.doc?.id;
    if (typeof id === "string") {
      if (this.docId && this.docId !== id) return json(400, { error: `this object is the kernel of document ${this.docId}, not ${id}` });
    }
    const key = `${op} ${JSON.stringify(body?.params ?? {})}`;
    if (this.kept && this.kept.key === key) {
      this.counts.kept++;
      return this.kept.lines ? ndjson(this.kept.lines) : json(this.kept.status, this.kept.body);
    }
    let at: { engine: Engine };
    try {
      at = await this.loaded();
    } catch (e) {
      this.engine = null;
      return json(503, { error: "kernel_unavailable", reason: `the Durable Object could not load the 3D kernel: ${String((e as Error)?.message || e)}` });
    }
    const params = body?.params && typeof body.params === "object" && !Array.isArray(body.params) ? (body.params as Record<string, unknown>) : {};
    if (op === "observe" && params.delivery === "chunks") return this.lines(at, body, params, key, id);
    const answer = await at.engine.handle(`/v1/${op}`, body);
    const stopped = this.stoppedBy(answer, at);
    if (stopped) {
      await this.over(stopped);
      return json(503, { error: "kernel_unavailable", reason: stopped });
    }
    if (answer.status === 200 || answer.status === 422) {
      this.counts.built++;
      this.docId = typeof id === "string" ? id : null;
      this.kept = { key, status: answer.status, body: answer.body };
    }
    return json(answer.status, answer.body);
  }

  /**
   * BODY BY BODY (docs/local-platform.md § body by body): an observe asked `delivery: "chunks"` is answered as the
   * service answers it, a line of JSON for each body as the rebuild makes it final (the engine's `stream`), then the
   * `end` line with `ran`. The answer starts at the first line; one that fails or stops before it is answered whole
   * (503 when the kernel stopped, which falls to the next place), and after it with a `failed` line.
   */
  private async lines(at: { engine: Engine }, body: Record<string, unknown>, params: Record<string, unknown>, key: string, id: unknown): Promise<Response> {
    const { delivery: _d, ...rest } = params;
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter(), encode = new TextEncoder();
    const sent: string[] = [];
    const write = (line: string) => {
      sent.push(line);
      void writer.write(encode.encode(`${line}\n`)).catch(() => undefined);
    };
    let first!: () => void;
    const started = new Promise<"lines">((resolve) => (first = () => resolve("lines")));
    let streaming = false;
    const work = at.engine.handle("/v1/observe", { ...body, params: { ...rest, stream: true } }, undefined, (chunk) => {
      if (!streaming) (streaming = true), first();
      write(JSON.stringify(chunk));
    });
    const finish = async (): Promise<Response | null> => {
      const answer = await work;
      const stopped = this.stoppedBy(answer, at);
      if (stopped) await this.over(stopped);
      if (!streaming && (stopped || answer.status !== 200)) {
        void writer.close().catch(() => undefined);
        return stopped ? json(503, { error: "kernel_unavailable", reason: stopped }) : json(answer.status, answer.body);
      }
      if (stopped) write(JSON.stringify({ kind: "failed", error: "kernel_unavailable", reason: stopped }));
      else if (answer.status !== 200) write(JSON.stringify({ kind: "failed", error: String(answer.body.error ?? "the build failed"), ...(answer.body.reason ? { reason: answer.body.reason } : {}) }));
      else {
        write(JSON.stringify({ ...(answer.body.result as Record<string, unknown>), ran: answer.body.ran }));
        this.counts.built++;
        this.docId = typeof id === "string" ? id : null;
        this.kept = { key, status: 200, body: answer.body, lines: [...sent] };
      }
      void writer.close().catch(() => undefined);
      return null;
    };
    const done = finish();
    if ((await Promise.race([started, done])) === "lines" || streaming) {
      void done.catch(() => writer.close().catch(() => undefined));
      return new Response(readable, { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }
    return (await done) ?? new Response(readable, { status: 200, headers: { "content-type": "application/x-ndjson" } });
  }

  /** Why the kernel stopped in this call (a trap, its memory), or null: the object answers 503 and falls. */
  private stoppedBy(answer: { body: Record<string, unknown> }, at: { engine: Engine }): string | null {
    const fault = this.place.fault?.() ?? null;
    const memory = at.engine.stats().memoryBytes;
    const failures = JSON.stringify((answer.body.result as { observation?: { failures?: unknown } } | undefined)?.observation?.failures ?? "");
    return answer.body.restart
      ? String(answer.body.reason ?? "the kernel stopped")
      : fault ??
        (memory >= this.place.maxMemoryBytes - NEAR_MAXIMUM || MEMORY_WORDS.test(failures) || MEMORY_WORDS.test(String(answer.body.error ?? ""))
          ? `the kernel reached its memory here (${Math.round(memory / 2 ** 20)} MiB of ${Math.round(this.place.maxMemoryBytes / 2 ** 20)} MiB)`
          : null);
  }
}
