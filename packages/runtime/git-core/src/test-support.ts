/**
 * What the wire tests share: the git CLI as the oracle, our smart-HTTP endpoints over node:http, and
 * a remote served by git's own `git http-backend`. Test code only; nothing in the package imports it.
 */
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { infoRefs, receivePack, uploadPack, type ReceiveOptions } from "./protocol";
import type { GitRepo } from "./types";

export const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@commandagi.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@commandagi.com",
  GIT_CONFIG_NOSYSTEM: "1",
  // Prevent git from spawning a detached `git maintenance run --auto` / `git gc --auto`
  // that repacks and unlinks packfiles while a test's own `git fsck` reads them.
  GIT_CONFIG_COUNT: "4",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "gc.autoDetach",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "maintenance.auto",
  GIT_CONFIG_VALUE_2: "false",
  GIT_CONFIG_KEY_3: "maintenance.autoDetach",
  GIT_CONFIG_VALUE_3: "false",
  HOME: os.tmpdir(),
};

export function run(cwd: string, args: string[], input?: Buffer | string): Buffer {
  return execFileSync("git", args, { cwd, input, maxBuffer: 1 << 30, env, stdio: "pipe" });
}

/** For git talking to a server in this process: the event loop must keep running. */
export async function runAsync(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  const out = await promisify(execFile)("git", args, { cwd, env, maxBuffer: 1 << 30 });
  return { stdout: String(out.stdout), stderr: String(out.stderr) };
}

/** A work tree with history whose packs hold delta chains (each revision edits the same files). */
export function workRepo(revisions: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cagi-pack-"));
  run(dir, ["init", "-q", "-b", "main"]);
  let text = "";
  for (let r = 0; r < revisions; r++) {
    for (let f = 0; f < 6; f++) {
      text += `revision ${r} file ${f}: ${"lorem ipsum dolor sit amet ".repeat(8)}\n`;
      fs.mkdirSync(path.join(dir, `d${f % 2}`), { recursive: true });
      fs.writeFileSync(path.join(dir, `d${f % 2}`, `f${f}.txt`), text);
    }
    fs.writeFileSync(path.join(dir, "bin.dat"), Buffer.alloc(3000 + r * 50, r));
    run(dir, ["add", "-A"]);
    run(dir, ["commit", "-q", "-m", `revision ${r}`]);
  }
  return dir;
}

/** The smart-HTTP endpoints over node:http, the body passed as a stream the way the Worker gets it. */
export async function serve(
  repo: GitRepo,
  receive: ReceiveOptions = {},
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      res.writeHead(500);
      res.end(String(e?.stack ?? e));
    });
  });
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const url = new URL(req.url!, "http://x");
    let out: Response;
    if (url.pathname.endsWith("/info/refs"))
      out = await infoRefs(repo, url.searchParams.get("service")!);
    else if (url.pathname.endsWith("/git-receive-pack"))
      out = await receivePack(repo, Readable.toWeb(req) as ReadableStream<Uint8Array>, receive);
    else {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      out = await uploadPack(repo, new Uint8Array(Buffer.concat(chunks)));
    }
    res.writeHead(out.status, Object.fromEntries(out.headers));
    if (!out.body) return void res.end();
    // As the Worker sends it: the body is read as it is made.
    for await (const chunk of out.body as unknown as AsyncIterable<Uint8Array>)
      if (!res.write(chunk)) await new Promise((r) => res.once("drain", r));
    res.end();
  };
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/repo.git`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/**
 * Repos under `root` served by git's own smart-HTTP server (`git http-backend`), the way GitHub
 * serves one. Pushes are accepted (`http.receivepack`) with the server's own git config.
 */
export async function upstream(root: string): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    const cgi = execFile("git", ["-c", "http.receivepack=true", "http-backend"], {
      env: {
        ...env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method!,
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        ...(req.headers["content-encoding"] ? { HTTP_CONTENT_ENCODING: req.headers["content-encoding"] } : {}),
      },
      encoding: "buffer",
      maxBuffer: 1 << 30,
    });
    req.pipe(cgi.stdin!);
    const out: Buffer[] = [];
    cgi.stdout!.on("data", (c: Buffer) => out.push(c));
    cgi.on("close", () => {
      const all = Buffer.concat(out);
      const split = all.indexOf("\r\n\r\n");
      const head = all.subarray(0, split).toString().split("\r\n");
      const status = Number(/^Status: (\d+)/m.exec(head.join("\n"))?.[1] ?? 200);
      const headers: Record<string, string> = {};
      for (const h of head) {
        const i = h.indexOf(":");
        if (i > 0 && !h.startsWith("Status")) headers[h.slice(0, i)] = h.slice(i + 1).trim();
      }
      res.writeHead(status, headers);
      res.end(all.subarray(split + 4));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/**
 * Route the Worker's `https://upstream.test` to a local http server for the duration of `fn`: a
 * Worker reaches a remote over https, the test's remote is plain http on this machine.
 */
export async function withUpstream<T>(base: string, fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (input instanceof Request)
      return realFetch(new Request(input.url.replace("https://upstream.test", base), input), init);
    return realFetch(String(input).replace("https://upstream.test", base), init);
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
}

/** Every object reachable from `ref`, sorted: two repos agree when these agree. */
export const objectsOf = (cwd: string, ref = "main") =>
  run(cwd, ["rev-list", "--objects", ref]).toString().split("\n").sort().join("\n");
