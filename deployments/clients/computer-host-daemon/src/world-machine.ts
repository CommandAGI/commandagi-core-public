/**
 * A fabricator driven through the ONE driver catalog (packages/domain/world/drivers.js), presented as host-core's
 * {@link PrinterControl} so the host wire (`printer_*` controls, the `printer-status-v1` status channel) keeps working
 * for the thread relay, the desktop app and anything else that speaks it.
 *
 * Old commandagi's daemon carried its own copy of every machine driver (Marlin, GRBL, FluidNC/grblHAL, Smoothieware,
 * OctoPrint, Moonraker, PrusaLink, Repetier-Server, RepRapFirmware, LinuxCNC). The workbench's drivers were ported
 * from those and hardened (one line link with a poisoned state, explicit arming, refusal before a non-idle start,
 * quiet polls, records for every command), so there is now one implementation of each protocol and this is only the
 * translation (docs/devices.md § from old commandagi):
 *
 *   declaration  { driver: 'octoprint', url, apiKey }  → machineOfDeclaration → { driver: 'octoprint-http', channel, config }
 *   control      printer_pause / printer_set_temp …    → machineCommands      → command records in the channel's format
 *   status       the driver's state records            → printerStatusOf      → printer-status-v1
 *
 * What it keeps from the driver: every command is recorded (onRecord) before it is sent; nothing is retried; a lost
 * link is `state unknown`, reported as phase `error` with that reason and never as idle; `cancel` on a line controller
 * is the session's safing stop, after which the machine's state is unknown until it is reconciled.
 *
 * Authority: the host was bound to this one machine by the declaration its owner wrote (host.json / COMMANDAGI_PRINTER),
 * and host-core only reaches it from the owner's own session, never a rental standby. That is the standing grant for
 * this unit, so jobs run confirmed for it and motion verbs arm the session for it, recorded like any other command.
 */
import type {
  FabCapability,
  PrinterControl,
  PrinterResult,
  PrinterStatus,
  PrintJob,
} from "@commandagi/host-core";
import {
  machineCommands,
  machineOfDeclaration,
  printerStatusOf,
  setpointsOf,
  type Channel,
} from "../../../../packages/domain/world/embodiments.js";
import {
  openMachine,
  type LineTransport,
  type MachineSession,
  type StreamRecord,
} from "../../../../packages/runtime/local-host/machine.mjs";

export interface WorldMachineOptions {
  /** The unit this host drives (its uid in the world). Default: `machine`. */
  unit?: string;
  /** Every record the driver writes, in order: the machine's stream for the run that holds it. */
  onRecord?: (record: StreamRecord) => void;
  onLog?: (line: string) => void;
  /** Minimum time between two connection attempts, ms. Default 30 s. A connection is never retried in a loop. */
  reconnectMs?: number;
  /** Serial transport factory (tests, or a host with its own port handling). */
  serial?: (args: { path: unknown; baud: unknown }) => Promise<LineTransport>;
  /** How a job's `gcodeUrl` is fetched. Default: global fetch. */
  fetchImpl?: typeof fetch;
  /** How the session is opened (tests). Default: the local host's openMachine. */
  open?: typeof openMachine;
}

const TAIL = 500;
const ok: PrinterResult = { ok: true };
const fail = (error: string): PrinterResult => ({ ok: false, error });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class WorldMachine implements PrinterControl {
  readonly printerType: string;
  readonly capabilities: readonly FabCapability[];
  readonly driver: string;
  readonly channel: Channel;
  /** The last records the driver wrote (bounded); the whole stream goes to `onRecord`. */
  readonly records: StreamRecord[] = [];
  private readonly config: Record<string, unknown>;
  private readonly unit: string;
  private session: MachineSession | null = null;
  private opening: Promise<MachineSession | null> | null = null;
  private lastAttempt = -Infinity;
  private lastError = "not connected";
  private state: { status?: string; progress?: number; values?: Record<string, number> } | null = null;
  private job: { id: string; progress: number; active: boolean; paused: boolean } | null = null;
  private failure: string | null = null;
  private completed = false;

  constructor(
    decl: { driver?: string; [key: string]: unknown },
    private readonly opts: WorldMachineOptions = {},
  ) {
    const m = machineOfDeclaration(decl);
    this.driver = m.driver;
    this.channel = m.channel;
    this.config = m.config;
    this.printerType = m.driver;
    this.capabilities = setpointsOf(m.channel, m.config);
    this.unit = opts.unit ?? "machine";
    if (this.capabilities.includes("temp")) this.setTemp = (t) => this.setpoint("printer_set_temp", t);
    if (this.capabilities.includes("spindle"))
      this.setSpindle = (rpm) => this.setpoint("printer_set_spindle", { rpm });
    if (this.capabilities.includes("laser"))
      this.setLaserPower = (powerPct) => this.setpoint("printer_set_laser", { powerPct });
    if (this.capabilities.includes("feed_override"))
      this.setFeedOverride = (percent) => this.setpoint("printer_set_feed", { percent });
  }

  setTemp?: (t: { nozzle?: number; bed?: number }) => Promise<PrinterResult>;
  setSpindle?: (rpm: number) => Promise<PrinterResult>;
  setLaserPower?: (pct: number) => Promise<PrinterResult>;
  setFeedOverride?: (pct: number) => Promise<PrinterResult>;

  private record(r: StreamRecord): void {
    this.records.push(r);
    if (this.records.length > TAIL) this.records.shift();
    if (r.kind === "state") {
      this.state = r as typeof this.state;
      this.observe();
    }
    try {
      this.opts.onRecord?.(r);
    } catch (e) {
      this.opts.onLog?.(`! not recorded: ${message(e)}`);
    }
  }

  /** A print server's own state decides when its job ended; a line controller's run() does (see start). */
  private observe(): void {
    if (!this.job || this.channel.format !== "print-job") return;
    const s = this.state?.status;
    if (s === "printing" || s === "paused") {
      this.job.active = true;
      if (typeof this.state?.progress === "number") this.job.progress = this.state.progress;
    } else if (this.job.active && (s === "idle" || s === "error")) {
      if (s === "idle" && this.job.progress >= 0.99) this.completed = true;
      else this.failure = `the job ended at ${Math.round(this.job.progress * 100)}% (the printer reports ${s})`;
      this.job = null;
    }
  }

  private open(): Promise<MachineSession | null> {
    if (this.session) return Promise.resolve(this.session);
    if (this.opening) return this.opening;
    if (Date.now() - this.lastAttempt < (this.opts.reconnectMs ?? 30_000)) return Promise.resolve(null);
    this.lastAttempt = Date.now();
    const open = this.opts.open ?? openMachine;
    this.opening = open({
      driver: this.driver,
      channel: this.channel,
      unit: { uid: this.unit, key: this.unit },
      config: this.config,
      onRecord: (r) => this.record(r),
      onLog: (l) => this.opts.onLog?.(l),
      serial: this.opts.serial,
    })
      .then((s) => {
        this.session = s;
        this.failure = null;
        return s;
      })
      .catch((e) => {
        this.lastError = message(e);
        this.opts.onLog?.(`! ${this.driver}: ${this.lastError}`);
        return null;
      })
      .finally(() => {
        this.opening = null;
      });
    return this.opening;
  }

  async available(): Promise<boolean> {
    return (await this.open()) !== null;
  }

  async connect(): Promise<void> {
    if (!(await this.open())) throw new Error(`${this.driver}: ${this.lastError}`);
  }

  private async program(job: PrintJob): Promise<string> {
    if (typeof job.gcode === "string" && job.gcode.trim()) return job.gcode;
    if (!job.gcodeUrl) throw new Error("the job carries no program (gcode or gcodeUrl)");
    const res = await (this.opts.fetchImpl ?? fetch)(job.gcodeUrl);
    if (!res.ok) throw new Error(`fetching the program: HTTP ${res.status}`);
    return res.text();
  }

  async start(job: PrintJob): Promise<PrinterResult> {
    const s = await this.open();
    if (!s?.run) return fail(s ? `${this.driver} runs no programs` : `not_connected: ${this.lastError}`);
    if (this.job || s.busy) return fail("already_printing");
    let text: string;
    try {
      text = await this.program(job);
    } catch (e) {
      return fail(message(e));
    }
    this.failure = null;
    this.completed = false;
    const current = { id: job.id, progress: 0, active: false, paused: false };
    this.job = current;
    const run = s.run(text, {
      confirmed: true,
      unitKey: this.unit,
      confirmedUnitKey: this.unit,
      onProgress: (f) => {
        current.progress = f;
      },
    });
    if (this.channel.format === "print-job") {
      // Upload and start; the server's own state says when it ends.
      try {
        await run;
        return ok;
      } catch (e) {
        if (this.job === current) this.job = null;
        return fail(message(e));
      }
    }
    // A line controller streams until the program completes (every line acknowledged, planner synced, Idle).
    current.active = true;
    const settled = run.then(
      () => {
        if (this.job === current) {
          this.completed = true;
          this.job = null;
        }
        return null;
      },
      (e: unknown) => {
        if (this.job === current) {
          this.failure = message(e);
          this.job = null;
        }
        return message(e);
      },
    );
    // A refusal (not identified, not idle, empty program) comes back at once; nothing was sent.
    const early = await Promise.race([settled, new Promise<undefined>((r) => setTimeout(r, 250))]);
    return typeof early === "string" ? fail(early) : ok;
  }

  private async send(records: Record<string, unknown>[], arm: boolean): Promise<PrinterResult> {
    const s = await this.open();
    if (!s?.send) return fail(s ? `${this.driver} takes no commands` : `not_connected: ${this.lastError}`);
    try {
      if (arm && s.armed === false)
        await s.send({ verb: "arm", confirmed: true, unitKey: this.unit, confirmedUnitKey: this.unit });
      for (const r of records) await s.send(r);
      return ok;
    } catch (e) {
      return fail(message(e));
    }
  }

  private async setpoint(action: string, payload: Record<string, unknown>): Promise<PrinterResult> {
    let records: Record<string, unknown>[];
    try {
      records = machineCommands(this.channel, action, payload);
    } catch (e) {
      return fail(message(e));
    }
    return records.length ? this.send(records, true) : fail("no setpoint given");
  }

  async pause(): Promise<PrinterResult> {
    const r = await this.send(machineCommands(this.channel, "printer_pause"), false);
    if (r.ok && this.job) this.job.paused = true;
    return r;
  }

  async resume(): Promise<PrinterResult> {
    const r = await this.send(machineCommands(this.channel, "printer_resume"), true);
    if (r.ok && this.job) this.job.paused = false;
    return r;
  }

  async home(): Promise<PrinterResult> {
    return this.send(machineCommands(this.channel, "printer_home"), true);
  }

  async cancel(): Promise<PrinterResult> {
    const records = machineCommands(this.channel, "printer_cancel");
    if (records.length) {
      const r = await this.send(records, false);
      if (r.ok) this.job = null;
      return r;
    }
    const s = await this.open();
    if (!s?.stop) return fail(`not_connected: ${this.lastError}`);
    try {
      const r = await s.stop();
      this.failure = `cancelled: ${r.action ?? r.status ?? "stopped"}; the machine's state is unknown until it is reconciled`;
      this.job = null;
      return r.stopped === false ? fail(r.status ?? "stop failed") : ok;
    } catch (e) {
      return fail(message(e));
    }
  }

  status(): PrinterStatus {
    if (!this.session) return printerStatusOf(null, { error: `not connected: ${this.lastError}` });
    const job = this.job;
    const st = printerStatusOf(this.state, {
      busy: !!job && (job.active || this.channel.format !== "print-job"),
      paused: !!job?.paused,
      progress: job ? job.progress : this.completed ? 1 : undefined,
      jobId: job?.id,
      error: this.failure ?? undefined,
    });
    if (this.completed && !job && st.phase !== "error") return { ...st, phase: "idle", progressPct: 100 };
    return st;
  }

  async dispose(): Promise<void> {
    const s = this.session;
    this.session = null;
    await s?.close();
  }
}
