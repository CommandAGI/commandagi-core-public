// A process tree's memory, read from Linux's /proc: the resident set of a process and every process under it, and its
// peak (VmHWM), which writing "5" to /proc/<pid>/clear_refs sets back to the resident set now. The span recorder's
// memory samples (`@commandagi/world/spans.js`) and the eval scripts read these. Elsewhere (no /proc) the tree is this
// process alone (`process.memoryUsage().rss`) and the peak is not known (null).
import { readFileSync, writeFileSync } from "node:fs";

const kib = (status: string, field: string): number | null => {
  const m = new RegExp(`^${field}:\\s+(\\d+) kB`, "m").exec(status);
  return m ? Number(m[1]) * 1024 : null;
};
const statusOf = (pid: number): string | null => {
  try {
    return readFileSync(`/proc/${pid}/status`, "utf8");
  } catch {
    return null;
  }
};

/** The pids under `pid`, its own first. */
export function processTree(pid: number): number[] {
  const out: number[] = [];
  const walk = (p: number) => {
    out.push(p);
    let tasks: string[] = [];
    try {
      tasks = readFileSync(`/proc/${p}/task/${p}/children`, "utf8").trim().split(/\s+/).filter(Boolean);
    } catch {
      return;
    }
    for (const c of tasks) walk(Number(c));
  };
  walk(pid);
  return out;
}

/** The resident bytes of `pid` and every process under it. */
export function processTreeRss(pid: number = process.pid): number {
  if (!statusOf(pid)) return pid === process.pid ? process.memoryUsage().rss : 0;
  return processTree(pid).reduce((sum, p) => sum + (kib(statusOf(p) ?? "", "VmRSS") ?? 0), 0);
}

/** The peak resident bytes of each process of the tree since its start or its last {@link resetPeakRss}, summed. */
export function processTreePeakRss(pid: number = process.pid): number | null {
  if (!statusOf(pid)) return null;
  return processTree(pid).reduce((sum, p) => sum + (kib(statusOf(p) ?? "", "VmHWM") ?? 0), 0);
}

/** Set each process's peak back to its resident set now; false where the kernel refuses it. */
export function resetPeakRss(pid: number = process.pid): boolean {
  let ok = true;
  for (const p of processTree(pid)) {
    try {
      writeFileSync(`/proc/${p}/clear_refs`, "5");
    } catch {
      ok = false;
    }
  }
  return ok;
}
