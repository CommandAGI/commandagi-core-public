// The 3D service (src/main.ts) started as a child process on 127.0.0.1 with its real kernel and its spans on, for the
// measurement scripts (./stream-ablation.ts, ./body-stream-measure.ts). It answers once its kernel is loaded.
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";

export async function startService(token: string): Promise<{ child: ChildProcess; url: string; stop: () => Promise<void> }> {
  const eval_ = resolve(import.meta.dirname, "..");
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], { cwd: eval_, env: { ...process.env, THREED_EVAL_TOKEN: token, PORT: "0", HOST: "127.0.0.1", COMMANDAGI_SPANS: "1" }, stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise<number>((ok, fail) => {
    let text = "";
    child.stdout!.on("data", (d) => {
      text += String(d);
      const m = /listening on [^:]*:(\d+)/.exec(text);
      if (m) ok(Number(m[1]));
    });
    child.once("exit", (code) => fail(new Error(`the service exited (${code}) before it listened`)));
  });
  const url = `http://127.0.0.1:${port}`;
  // The kernel loads after the port opens: wait for it.
  for (let i = 0; i < 600; i++) {
    const h = (await (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${token}` } })).json()) as { ready?: boolean };
    if (h.ready) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const stop = () =>
    new Promise<void>((ok) => {
      if (child.exitCode !== null) return ok();
      child.once("exit", () => ok());
      child.kill("SIGTERM");
    });
  return { child, url, stop };
}
