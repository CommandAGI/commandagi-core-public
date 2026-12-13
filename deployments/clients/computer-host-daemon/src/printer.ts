/**
 * The host's fabricator (docs/architecture/economy/ORG_ACTUATORS.md §5, docs/devices.md § from old commandagi): the
 * declaration a host owner writes (host.json `printer`, COMMANDAGI_PRINTER, the desktop app's settings card) and the
 * one place it becomes a {@link PrinterControl}.
 *
 * Every real machine is driven through the one driver catalog (packages/domain/world/drivers.js) by
 * {@link WorldMachine}: the same Marlin, GRBL / FluidNC / grblHAL, Smoothieware, OctoPrint, Moonraker, PrusaLink,
 * Repetier-Server, RepRapFirmware and LinuxCNC implementations the workbench uses, which were ported from this
 * daemon's own drivers and hardened. This file keeps only the declaration, the in-memory {@link MockPrinter} loopback,
 * and {@link buildPrinter}.
 *
 * A printer is NOT settlement: the per-print PRICE unit and the job-lifecycle→contract binding are the reconciler's
 * job (printjob.ts), not this layer's.
 */
import type {
  FabCapability,
  PrinterControl,
  PrinterStatus,
  PrintJob,
  PrinterResult,
} from "@commandagi/host-core";
import { WorldMachine, type WorldMachineOptions } from "./world-machine.js";

export { WorldMachine, type WorldMachineOptions } from "./world-machine.js";

/** What a GRBL or Smoothieware controller is driving; the firmware cannot tell, so the owner declares it. */
export type GrblTool = "laser" | "spindle";
export type SmoothieTool = "laser" | "spindle" | "fdm";
/** Which PrusaLink server is at the other end: Buddy firmware (MK4 / MK3.9 / XL / MINI) or the MK3 + Pi Python line. */
export type PrusaLinkLine = "buddy" | "prusalink-python";

// ─── MockPrinter — pure in-memory loopback (no transport) ───────────────────────

export interface MockPrinterOptions {
  /** How many status ticks a job takes to finish once started. Default 5. */
  ticksToComplete?: number;
  /** ms between simulated progress ticks. Default 50 (fast, for tests). */
  tickMs?: number;
  /** Idle/target temps to report. */
  idleNozzleC?: number;
  idleBedC?: number;
}

/**
 * A transport-free {@link PrinterControl} that simulates a print: `start` drives progress 0→100 over a
 * few ticks (idle→printing→done), honoring pause/resume/cancel. Used as the lifecycle loopback in tests
 * and available for a demo host with no hardware. Deterministic and dependency-free.
 */
export class MockPrinter implements PrinterControl {
  readonly printerType = "mock";
  readonly capabilities = ["temp"] as const satisfies readonly FabCapability[];
  private readonly opts: MockPrinterOptions;
  private timer: ReturnType<typeof setInterval> | null = null;
  private tick = 0;
  private paused = false;
  private st: PrinterStatus;

  constructor(opts: MockPrinterOptions = {}) {
    this.opts = opts;
    this.st = {
      phase: "idle",
      nozzleTempC: opts.idleNozzleC ?? 22,
      bedTempC: opts.idleBedC ?? 22,
      progressPct: 0,
    };
  }

  available(): boolean {
    return true;
  }

  async start(job: PrintJob): Promise<PrinterResult> {
    if (this.st.phase === "printing" || this.st.phase === "paused")
      return { ok: false, error: "already_printing" };
    this.tick = 0;
    this.paused = false;
    this.st = {
      phase: "printing",
      nozzleTempC: 200,
      bedTempC: 60,
      nozzleTargetC: 200,
      bedTargetC: 60,
      progressPct: 0,
      jobId: job.id,
    };
    this.startTimer();
    return { ok: true };
  }

  async pause(): Promise<PrinterResult> {
    if (this.st.phase !== "printing") return { ok: false, error: "not_printing" };
    this.paused = true;
    this.st = { ...this.st, phase: "paused" };
    return { ok: true };
  }

  async resume(): Promise<PrinterResult> {
    if (this.st.phase !== "paused") return { ok: false, error: "not_paused" };
    this.paused = false;
    this.st = { ...this.st, phase: "printing" };
    return { ok: true };
  }

  async cancel(): Promise<PrinterResult> {
    if (this.st.phase !== "printing" && this.st.phase !== "paused")
      return { ok: false, error: "no_active_job" };
    this.stopTimer();
    this.st = {
      phase: "idle",
      nozzleTempC: this.opts.idleNozzleC ?? 22,
      bedTempC: this.opts.idleBedC ?? 22,
      progressPct: 0,
      nozzleTargetC: 0,
      bedTargetC: 0,
    };
    return { ok: true };
  }

  async home(): Promise<PrinterResult> {
    return { ok: true };
  }

  async setTemp(t: { nozzle?: number; bed?: number }): Promise<PrinterResult> {
    if (typeof t.nozzle === "number") this.st = { ...this.st, nozzleTargetC: t.nozzle };
    if (typeof t.bed === "number") this.st = { ...this.st, bedTargetC: t.bed };
    return { ok: true };
  }

  status(): PrinterStatus {
    return this.st;
  }

  dispose(): void {
    this.stopTimer();
  }

  /** Advance one progress tick synchronously (used by tests that don't want to wait on the interval). */
  advance(): void {
    this.step();
  }

  private startTimer(): void {
    this.stopTimer();
    const ms = this.opts.tickMs ?? 50;
    this.timer = setInterval(() => this.step(), ms);
    if (this.timer && typeof (this.timer as { unref?: () => void }).unref === "function") {
      (this.timer as { unref: () => void }).unref();
    }
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private step(): void {
    if (this.paused || this.st.phase !== "printing") return;
    const total = this.opts.ticksToComplete ?? 5;
    this.tick++;
    if (this.tick >= total) {
      this.stopTimer();
      this.st = {
        ...this.st,
        phase: "idle",
        progressPct: 100,
        jobId: undefined,
        nozzleTargetC: 0,
        bedTargetC: 0,
      };
    } else {
      this.st = { ...this.st, progressPct: Math.round((this.tick / total) * 100) };
    }
  }
}

// ─── config-driven construction (mirrors LocalPortBroker from cfg.ports) ─────────

/** Declaration of a fabricator a host opts into controlling (see {@link buildPrinter}). */
export interface HostPrinterDecl {
  /**
   * Which firmware is on the other end.
   *   • `fdm-serial` — Marlin over serial (a 3D printer)
   *   • `octoprint`  — **OctoPrint** HTTP (a print farm). NOT Klipper — see `moonraker` below.
   *   • `moonraker`  — Moonraker/Klipper HTTP, i.e. anything behind Mainsail or Fluidd (see {@link url})
   *   • `prusalink`  — Prusa MK4 / MK3.9 / XL / MINI, or an MK3 + Raspberry Pi (see {@link line})
   *   • `grbl`       — GRBL over serial (a laser cutter or a mill; see {@link tool})
   *   • `grbl-network` — the SAME GRBL protocol over TCP: FluidNC or grblHAL (see {@link host})
   *   • `repetier`   — Repetier-Server HTTP (a print server; see {@link slug})
   *   • `smoothie`   — Smoothieware over serial (laser / mill / FDM; see {@link tool})
   *   • `rrf`        — Duet / RepRapFirmware over HTTP, standalone mode (see {@link url})
   *   • `linuxcnc`   — LinuxCNC over `linuxcncrsh` TCP (see {@link programDir})
   *   • `mock`       — in-memory loopback
   *
   * **`octoprint` and `moonraker` are not interchangeable, and picking the wrong one FAILS LATE.**
   * Moonraker's `octoprint_compat` shim answers `GET /api/version` and accepts the slicer upload, so a
   * Klipper machine declared as `octoprint` connects, looks healthy and prints — and then answers
   * pause, resume and cancel with 405 and home and set-temp with 404, because the shim registers
   * neither. Klipper is driven through Moonraker's own API (packages/runtime/local-host/drivers/moonraker-http.mjs).
   *
   * The names match the CAM post-processor ids in `deployments/platform/cloudflare/api-worker/src/cam-params.ts` (`grbl`, `linuxcnc`,
   * `smoothie`, `rrf`, `marlin`), so the post that GENERATED a program and the driver that RUNS it are
   * spelled the same way.
   */
  driver?:
    | "fdm-serial"
    | "octoprint"
    | "moonraker"
    | "prusalink"
    | "grbl"
    | "grbl-network"
    | "repetier"
    | "smoothie"
    | "rrf"
    | "linuxcnc"
    | "mock";
  /** Serial embodiment path for the serial drivers, e.g. "/dev/ttyUSB0". */
  path?: string;
  /** Baud rate for the serial drivers (default 115200). */
  baud?: number;
  /**
   * Base URL for an HTTP driver.
   *
   * **A URL alone does not identify the machine.** An OctoPrint server and a Duet board are both "an
   * HTTP endpoint on the LAN" and share no endpoint, no auth and no status shape, so `driver` must say
   * which. Guessing would send `rr_connect` at a print farm, or a multipart upload at a motion
   * controller.
   */
  url?: string;
  /**
   * API key sent as `X-Api-Key`.
   *   • `octoprint` — the OctoPrint application key.
   *   • `moonraker` — the Moonraker API key. Optional: an instance whose `trusted_clients` covers this
   *     host authorises by IP and wants none. It rides in the HEADER only; Moonraker's `?token=` query
   *     parameter is a single-use five-second token, a different credential entirely.
   *   • `prusalink` — the printer's API key. On MK4/XL/MINI this is the SAME secret as
   *     {@link password} (the firmware compares it against `get_password()`), so giving it here is a
   *     choice to skip the Digest handshake rather than a second credential.
   */
  apiKey?: string;
  /**
   * Machine password.
   *   • `rrf` — the `M551` password. RepRapFirmware's factory default is "reprap".
   *   • `prusalink` — the PrusaLink password, used for HTTP **Digest** auth (Settings → Network →
   *     PrusaLink on an MK4/XL).
   */
  password?: string;
  /**
   * `prusalink` only: which of the two PrusaLink servers is at the other end — `"buddy"` (default;
   * MK4 / MK3.9 / XL / MINI, in-printer C++) or `"prusalink-python"` (an MK3/MK3S+ with a Raspberry Pi).
   *
   * They differ in storage name (`usb` versus `local`/`sdcard`), in digest realm, and in the Digest
   * variant itself — Buddy issues an RFC 2069 challenge with no `qop`, the Python line issues
   * `qop="auth"` with `MD5-sess`. Declared rather than probed for the same reason `tool` is, and
   * cross-checked against the realm the printer actually names.
   */
  line?: PrusaLinkLine;
  /**
   * `prusalink` username. Defaults to `"maker"` on the Buddy line, where it is a compile-time constant.
   * The Python line's username is chosen in its setup wizard and has no default.
   */
  username?: string;
  /**
   * Storage/root a job is uploaded into.
   *   • `moonraker` — Moonraker's virtual-SD root, `"gcodes"` by default.
   *   • `prusalink` — `"usb"` on the Buddy line (its only storage; anything else is a 403) and
   *     `"local"` on the Python line.
   */
  storage?: string;
  /**
   * What the controller is driving. GRBL takes `laser` (default) or `spindle`; Smoothieware also takes
   * `fdm`, because a Smoothieboard is a common 3D-printer controller and that build has heaters.
   *
   * Asked rather than guessed, on both firmwares, for the same reason: the firmware is identical
   * whichever tool is bolted to it, and a wrong answer means a cutter that accepts rpm — worse than a
   * refusal. The `rrf` driver does NOT take this field: RepRapFirmware reports `state.machineMode`
   * itself, so its driver learns the answer instead of being told one that could disagree with the
   * board's own config.
   */
  tool?: GrblTool | SmoothieTool;
  /** GRBL's `$30` max spindle speed, for scaling power/rpm. GRBL ships 1000. */
  maxSpindleSpeed?: number;
  /**
   * The `S` word that means FULL laser power, for the firmwares whose scale is a configuration:
   * Smoothieware's `laser_module_maximum_s_value` (default **1.0** — a fraction) and
   * RepRapFirmware's `M452 R` (default **255**). The two defaults differ by 255×, which is exactly why
   * this is one declared number per machine rather than a constant anywhere.
   */
  laserMaxS?: number;
  /**
   * Host + port for the two RAW-TCP drivers — the ones whose endpoint is a socket rather than a URL,
   * so there is no scheme to put in {@link url}.
   *   • `linuxcnc` — `linuxcncrsh`. Port defaults to 5007.
   *   • `grbl-network` — a FluidNC or grblHAL telnet listener. Port defaults to 23 on both.
   */
  host?: string;
  port?: number;
  /**
   * `repetier` only: the server's internal name for the printer (its data directory), from
   * `GET /printer/info`. REQUIRED, because one Repetier-Server routinely drives a whole farm and the
   * slug is the only thing in the request that says which machine a command is for.
   */
  slug?: string;
  /** `linuxcnc` enable password (`set enable`). LinuxCNC's published default is "EMCTOO"; the connect
   *  password goes in {@link password} and defaults to "EMC". */
  enablePassword?: string;
  /**
   * Directory shared by this daemon and the LinuxCNC process, where a job's G-code is written before
   * `set open`. REQUIRED by the linuxcnc driver to start a job and deliberately defaulted to nothing:
   * `linuxcncrsh` has no file-upload verb at all, so the only way a program reaches the controller is a
   * shared filesystem, and a guessed path would write to the wrong machine's disk.
   */
  programDir?: string;
  /**
   * WHICH FLEET this machine belongs to — a printer, a laser cutter or a mill.
   *
   * Almost never written, and that is the design: `resolveMachineKind` (@commandagi/core) derives it
   * from `driver` + {@link tool} for ten of the eleven controllers, so declaring it would be spelling a
   * fact twice. The exception is `rrf`: RepRapFirmware's mode is `M451`/`M452`/`M453` at runtime, the
   * driver deliberately does not take a {@link tool}, and registration happens before the board has
   * been asked — so a Duet is the one machine whose config file has to say what it is.
   *
   * A value that contradicts the controller (a `linuxcnc` declared `printer`) is refused rather than
   * preferred: the declaration would put a mill on the Printers page and answer every capability
   * question about it with a printer's answers.
   */
  machineKind?: "printer" | "laser" | "cnc";
}

/**
 * Build a {@link PrinterControl} from a host config declaration, or undefined when none is declared. Every real
 * driver is a {@link WorldMachine} over the one driver catalog; `mock` is the in-memory loopback. A bare serial path
 * stays Marlin, as before: Marlin, GRBL and Smoothieware are indistinguishable from outside the port, so a laser,
 * a mill or a Smoothieboard must say `driver`. A bare URL infers nothing: four HTTP servers share that field and
 * none of their endpoints. Wire the result ONLY into a direct (own-account) client, never a rental standby, so a
 * marketplace renter can never drive your hardware.
 */
export function buildPrinter(
  decl: HostPrinterDecl | undefined,
  opts: WorldMachineOptions = {},
): PrinterControl | undefined {
  if (!decl) return undefined;
  switch (decl.driver) {
    case "mock":
      return new MockPrinter();
    case "fdm-serial":
    case "grbl":
    case "grbl-network":
    case "smoothie":
    case "octoprint":
    case "moonraker":
    case "prusalink":
    case "repetier":
    case "rrf":
    case "linuxcnc":
      return new WorldMachine({ ...decl }, opts);
    default:
      if (decl.path) return new WorldMachine({ ...decl, driver: "fdm-serial" }, opts);
      return undefined;
  }
}
