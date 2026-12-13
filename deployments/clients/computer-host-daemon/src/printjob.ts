/**
 * Print-job → bounty binding (docs/architecture/economy/ORG_ACTUATORS.md §4/§5). A print is a bounty deliverable: the
 * requester posts a print bounty (with the gcode + the object to make), a host claims + prints it, and
 * on completion the host **camera-verifies the build plate and submits the backing bounty** on the
 * unified `/bounties/:id/submit` rail (camera-verify → submit → adjudicate → settle). This module owns
 * the host/runtime side of that lifecycle: it drives a {@link PrinterControl} to completion and then
 * calls the bounty API. It does NOT touch the adjudicator (`deployments/platform/cloudflare/api-worker` bounty.ts) — it is a pure client.
 *
 * The canonical print-job payload is host-core's {@link PrintJob} (`{ id, gcode | gcodeUrl, filename?,
 * bountyId? }`) — resolving the OSS example repo's TODO(commandagi) #2. The delivery object POSTed to
 * the rail is {@link PrintDelivery}.
 */
import type { PrinterControl, PrintJob, PrinterStatus } from "@commandagi/host-core";

/**
 * The delivery object submitted against a print bounty — the camera-verified evidence a print
 * completed. Sent as the `/bounties/:id/submit` body under `{ delivery }`. Kept small + structural so
 * the adjudicator can band-grade it (finished phase, 100% progress, a plate frame for perception).
 */
export interface PrintDelivery {
  /** Echoes {@link PrintJob.id}. */
  jobId: string;
  /** Display filename of the printed program, when known. */
  filename?: string;
  /** The driver/transport that ran it, e.g. "fdm-marlin-serial" | "octoprint-http". */
  printerType: string;
  /** Terminal lifecycle phase — "completed" on success, "failed" / "cancelled" otherwise. */
  phase: "completed" | "failed" | "cancelled";
  /** Final progress (100 on a clean finish). */
  progressPct: number;
  startedAt: number;
  completedAt: number;
  /** Camera-verify evidence: a build-plate frame (data URL / artifact ref) + the channel it came from. */
  verification?: { frameUrl?: string; channelId?: string };
  /** Last-known machine snapshot at completion (temps/phase) — useful context for adjudication. */
  status?: PrinterStatus;
}

export interface SubmitPrintBountyOptions {
  /** API origin, e.g. "https://api.commandagi.com" (the `/v1` prefix is added here). */
  baseUrl: string;
  /** Bearer token — a embodiment/service token or a user `cagi_…` key with bounty scope. */
  token: string;
  /** The bounty this print fulfills. */
  bountyId: string;
  delivery: PrintDelivery;
  fetchImpl?: typeof fetch;
}

/** POST a {@link PrintDelivery} to the unified bounty rail (`/bounties/:id/submit`). Returns the
 *  adjudication result verbatim (`{ submitted, ok, band, paid, verdict, … }`) or `{ ok:false, error }`. */
export async function submitPrintBounty(
  opts: SubmitPrintBountyOptions,
): Promise<{ ok: boolean; status?: number; error?: string; result?: unknown }> {
  const f = opts.fetchImpl ?? (globalThis.fetch as typeof fetch | undefined);
  if (!f) return { ok: false, error: "no_fetch" };
  const url = `${opts.baseUrl.replace(/\/$/, "")}/v1/bounties/${encodeURIComponent(opts.bountyId)}/submit`;
  try {
    const res = await f(url, {
      method: "POST",
      headers: { authorization: `Bearer ${opts.token}`, "content-type": "application/json" },
      body: JSON.stringify({ delivery: opts.delivery }),
    });
    const result = await res.json().catch(() => ({}));
    return {
      ok: res.ok,
      status: res.status,
      result,
      error: res.ok ? undefined : `submit_${res.status}`,
    };
  } catch (err) {
    return { ok: false, error: `submit_failed:${String(err)}` };
  }
}

export interface RunPrintJobOptions {
  baseUrl: string;
  token: string;
  /** Optional camera-verify hook — a build-plate frame (data URL / artifact ref) captured at
   *  completion, attached to the delivery as perception evidence. */
  captureFrame?: () => Promise<{ frameUrl?: string; channelId?: string } | undefined>;
  /** Terminal-state poll interval, ms. Default 2000. */
  pollMs?: number;
  /** Give up (and submit a `failed` delivery) after this long, ms. Default 6h. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Sleep used between polls (injectable for the loopback test). Defaults to setTimeout. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True once a driver's status has reached a terminal state for the job (finished or faulted). */
function isDone(st: PrinterStatus): boolean {
  return st.phase === "error" || (st.phase === "idle" && st.progressPct >= 100);
}

/**
 * Drive a {@link PrinterControl} through a whole print for a bounty: start the job, poll to a terminal
 * state, camera-verify the plate, and **submit the backing bounty** on the rail. Returns the
 * adjudication result. When the job carries no {@link PrintJob.bountyId} it prints but does NOT submit
 * (a bare/test job). A start failure short-circuits without a submit.
 *
 * This is the single completion→settle path a host/runtime uses; the OSS example bridge should adopt it
 * verbatim rather than hand-rolling the submit call.
 */
export async function runPrintJobForBounty(
  printer: PrinterControl,
  job: PrintJob,
  opts: RunPrintJobOptions,
): Promise<{
  ok: boolean;
  error?: string;
  delivery?: PrintDelivery;
  submit?: Awaited<ReturnType<typeof submitPrintBounty>>;
}> {
  const sleep = opts.sleep ?? defaultSleep;
  const startedAt = Date.now();
  const started = await printer.start(job);
  if (!started.ok) return { ok: false, error: started.error ?? "start_failed" };

  const deadline = startedAt + (opts.timeoutMs ?? 6 * 3600_000);
  const pollMs = opts.pollMs ?? 2000;
  let st = printer.status();
  while (!isDone(st) && Date.now() < deadline) {
    await sleep(pollMs);
    st = printer.status();
  }
  const timedOut = !isDone(st);
  const phase: PrintDelivery["phase"] = timedOut || st.phase === "error" ? "failed" : "completed";

  const verification = opts.captureFrame
    ? await opts.captureFrame().catch(() => undefined)
    : undefined;
  const delivery: PrintDelivery = {
    jobId: job.id,
    filename: job.filename,
    printerType: printer.printerType,
    phase,
    progressPct: st.progressPct,
    startedAt,
    completedAt: Date.now(),
    verification: verification ?? undefined,
    status: st,
  };

  if (!job.bountyId) return { ok: phase === "completed", delivery };

  const submit = await submitPrintBounty({
    baseUrl: opts.baseUrl,
    token: opts.token,
    bountyId: job.bountyId,
    delivery,
    fetchImpl: opts.fetchImpl,
  });
  return { ok: phase === "completed" && submit.ok, delivery, submit, error: submit.error };
}
