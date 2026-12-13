import { totalmem, freemem, availableParallelism } from "node:os";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** One active compiler; leave room for Next's coordinator, native allocations and the runner. */
export function desktopBuildBudget(totalBytes, constrainedBytes = 0) {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) throw new Error("Invalid runner memory");
  const memoryBytes =
    Number.isFinite(constrainedBytes) && constrainedBytes > 0
      ? Math.min(totalBytes, constrainedBytes)
      : totalBytes;
  const reserveBytes = Math.max(3 * 1024 ** 3, Math.ceil(memoryBytes * 0.35));
  const heapMiB = Math.min(
    10240,
    Math.floor((memoryBytes - reserveBytes) / (256 * 1024 ** 2)) * 256,
  );
  if (heapMiB < 4096)
    throw new Error(
      `Insufficient runner memory for desktop build: ${memoryBytes} bytes; need a 4 GiB heap plus coordinator/native/OS reserve`,
    );
  return { memoryBytes, reserveBytes, heapMiB, nodeOptions: `--max-old-space-size=${heapMiB}` };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const totalBytes = totalmem();
  const constrainedBytes = process.constrainedMemory?.() ?? 0;
  const budget = desktopBuildBudget(totalBytes, constrainedBytes);
  console.log(
    JSON.stringify({
      totalBytes,
      constrainedBytes,
      freeBytes: freemem(),
      cpus: availableParallelism(),
      compilerWorkers: 1,
      ...budget,
    }),
  );
  if (!process.env.GITHUB_OUTPUT)
    throw new Error("GITHUB_OUTPUT is required for the build memory preflight");
  appendFileSync(process.env.GITHUB_OUTPUT, `node_options=${budget.nodeOptions}\n`);
}
