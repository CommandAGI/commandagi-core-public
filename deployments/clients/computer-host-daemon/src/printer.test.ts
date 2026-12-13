/**
 * The host's fabricator seam: the MockPrinter loopback, buildPrinter's refusal to guess, and WorldMachine — the
 * translation from host-core's PrinterControl (printer_* controls, printer-status-v1) onto the one driver catalog.
 * The protocols themselves are tested once, in the workbench suite (tests/workbench/protocols-*.test.mjs,
 * print-servers.test.mjs); here a fake Marlin board runs the REAL Marlin driver through openMachine, and a fake
 * print-server session checks the verb and state mapping. Nothing here touches hardware.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { MockPrinter, WorldMachine, buildPrinter } from "./printer.js";
import {
  openMachine,
  type LineTransport,
  type MachineSession,
  type StreamRecord,
} from "../../../../packages/runtime/local-host/machine.mjs";

async function waitFor(cond: () => boolean, timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor: condition not met after ${timeoutMs} ms: ${cond}`);
    await new Promise((r) => setTimeout(r, 4));
  }
}

// ── MockPrinter lifecycle ────────────────────────────────────────────────────────

test("MockPrinter: idle → printing → progress → done", async () => {
  const p = new MockPrinter({ ticksToComplete: 4, tickMs: 10_000_000 });
  assert.equal(p.status().phase, "idle");
  assert.equal((await p.start({ id: "job-1", gcode: "G28" })).ok, true);
  assert.equal(p.status().phase, "printing");
  assert.equal((await p.start({ id: "job-2" })).ok, false);
  for (let i = 0; i < 4; i++) p.advance();
  assert.equal(p.status().phase, "idle");
  assert.equal(p.status().progressPct, 100);
  p.dispose();
});

test("MockPrinter: pause / resume / cancel", async () => {
  const p = new MockPrinter({ ticksToComplete: 5, tickMs: 10_000_000 });
  await p.start({ id: "j" });
  p.advance();
  assert.equal((await p.pause()).ok, true);
  p.advance();
  assert.equal(p.status().progressPct, 20);
  assert.equal((await p.resume()).ok, true);
  assert.equal((await p.cancel()).ok, true);
  assert.equal(p.status().phase, "idle");
  assert.equal((await p.cancel()).ok, false);
  p.dispose();
});

// ── buildPrinter — every real machine goes through the one catalog, and nothing is guessed ─────

test("buildPrinter: each old driver name builds a WorldMachine on its catalog driver", () => {
  const type = (d: Parameters<typeof buildPrinter>[0]) => buildPrinter(d)?.printerType;
  assert.equal(type({ driver: "mock" }), "mock");
  assert.equal(type({ driver: "fdm-serial", path: "/dev/ttyUSB0" }), "marlin-serial");
  assert.equal(type({ driver: "grbl", path: "/dev/ttyUSB0" }), "grbl-serial");
  assert.equal(type({ driver: "grbl-network", host: "fluidnc.local" }), "grbl-tcp");
  assert.equal(type({ driver: "smoothie", path: "/dev/ttyACM0", tool: "fdm" }), "smoothie-serial");
  assert.equal(type({ driver: "octoprint", url: "http://o" }), "octoprint-http");
  assert.equal(type({ driver: "moonraker", url: "http://k" }), "moonraker-http");
  assert.equal(type({ driver: "prusalink", url: "http://p" }), "prusalink-http");
  assert.equal(type({ driver: "repetier", url: "http://r", slug: "a" }), "repetier-http");
  assert.equal(type({ driver: "rrf", url: "http://duet.local" }), "duet-http");
  assert.equal(type({ driver: "linuxcnc", host: "127.0.0.1" }), "linuxcnc-rsh");
  assert.ok(buildPrinter({ driver: "octoprint", url: "http://o" }) instanceof WorldMachine);
});

test("buildPrinter: a bare URL infers nothing; a bare serial path stays Marlin; nothing builds nothing", () => {
  assert.equal(buildPrinter({ url: "http://something.local" }), undefined);
  assert.equal(buildPrinter({ path: "/dev/ttyUSB0" })?.printerType, "marlin-serial");
  assert.equal(buildPrinter(undefined), undefined);
  assert.equal(buildPrinter({}), undefined);
});

test("buildPrinter: setpoints come from the channel's format and the declared tool, never from a guess", () => {
  const caps = (d: Parameters<typeof buildPrinter>[0]) => [...buildPrinter(d)!.capabilities];
  assert.deepEqual(caps({ driver: "grbl", path: "/d", tool: "fdm" }), ["laser", "feed_override"], "GRBL has no heaters");
  assert.deepEqual(caps({ driver: "grbl", path: "/d", tool: "spindle" }), ["spindle", "feed_override"]);
  assert.deepEqual(caps({ driver: "smoothie", path: "/d", tool: "fdm" }), ["temp", "feed_override"]);
  assert.deepEqual(caps({ driver: "linuxcnc", host: "h" }), ["feed_override"]);
  assert.deepEqual(caps({ driver: "rrf", url: "http://d" }), ["feed_override"], "a Duet's mode is the board's to report");
  const laser = buildPrinter({ driver: "grbl", path: "/d" })!;
  assert.equal(typeof laser.setTemp, "undefined");
  assert.equal(typeof laser.setLaserPower, "function");
});

// ── WorldMachine over the real Marlin driver and a fake board ─────────────────────────

function fakeMarlin(opts: { hang?: string } = {}) {
  const lines = new Set<(l: string) => void>();
  const closers = new Set<(r: string) => void>();
  const got: string[] = [];
  const say = (...ls: string[]) => ls.forEach((l) => [...lines].forEach((f) => f(l)));
  const wire: LineTransport = {
    write(t: string) {
      const line = t.trim();
      got.push(line);
      queueMicrotask(() => {
        if (line === "M115") return say("FIRMWARE_NAME:Marlin 2.1.2.1 (Github) MACHINE_TYPE:Ender-3 V3 SE EXTRUDER_COUNT:1", "ok");
        if (line === "M105") return say("ok T:205.3 /210.0 B:59.4 /60.0 @:64 B@:32");
        if (line === opts.hang) return;
        setTimeout(() => say("ok"), 2);
      });
    },
    onLine: (f) => (lines.add(f), () => lines.delete(f)),
    onClose: (f) => (closers.add(f), () => closers.delete(f)),
    close() {},
  };
  return { wire, got };
}

function marlinMachine(board: ReturnType<typeof fakeMarlin>, records: StreamRecord[] = []) {
  return new WorldMachine(
    { driver: "fdm-serial", path: "/dev/fake" },
    {
      unit: "ender-1",
      onRecord: (r) => records.push(r),
      open: (args) => openMachine({ ...args, config: { ...args.config, bootMs: 0 }, serial: async () => board.wire }),
    },
  );
}

test("WorldMachine: a job streams through the real Marlin driver, every line recorded, and completes", async () => {
  const board = fakeMarlin(), records: StreamRecord[] = [];
  const m = marlinMachine(board, records);
  assert.equal(m.status().phase, "error", "before connecting nothing is known");
  assert.equal(await m.available(), true);
  const r = await m.start({ id: "job-1", gcode: "G28\nG1 X10 Y10 F3000\nG1 X20 Y20\n" });
  assert.deepEqual(r, { ok: true });
  await waitFor(() => m.status().progressPct === 100);
  const st = m.status();
  assert.equal(st.phase, "idle");
  assert.equal(st.jobId, undefined);
  for (const l of ["G28", "G1 X10 Y10 F3000", "G1 X20 Y20"]) assert.ok(board.got.includes(l), l);
  assert.ok(records.some((x) => x.kind === "command" && x.line === "G1 X20 Y20"), "commands are records");
  assert.equal((await m.setTemp!({ nozzle: 200 })).ok, true);
  assert.ok(board.got.includes("M104 S200"));
  await m.dispose();
});

test("WorldMachine: cancel on a line controller is the safing stop, and the state is then unknown — never idle", async () => {
  const board = fakeMarlin({ hang: "G1 X99" });
  const m = marlinMachine(board);
  assert.equal((await m.start({ id: "j", gcode: "G1 X1\nG1 X99\nG1 X2\n" })).ok, true);
  await waitFor(() => board.got.includes("G1 X99"));
  assert.equal(m.status().phase, "printing");
  assert.equal((await m.cancel()).ok, true);
  const st = m.status();
  assert.equal(st.phase, "error");
  assert.match(st.error ?? "", /unknown/);
  assert.ok(!board.got.includes("G1 X2"), "nothing after the cancel");
  await m.dispose();
});

test("WorldMachine: a refused start comes back refused, with nothing streamed", async () => {
  const board = fakeMarlin();
  const m = marlinMachine(board);
  const r = await m.start({ id: "j", gcode: "   \n; only a comment\n" });
  assert.equal(r.ok, false);
  assert.ok(!board.got.some((l) => l.startsWith("G")));
  await m.dispose();
});

// ── WorldMachine over a print server: verbs, arming, unknown ─────────────────────────

function fakePrintServer() {
  const sent: Record<string, unknown>[] = [];
  let armed = false;
  let emit: (r: StreamRecord) => void = () => {};
  const session: MachineSession = {
    status: "fake",
    busy: false,
    get armed() {
      return armed;
    },
    async run() {
      emit({ src: "device", kind: "state", status: "printing", progress: 0.2, values: { nozzle: 210 } });
      return { status: "started" };
    },
    async send(r) {
      if (r.verb === "arm") return (armed = true);
      if (["home", "set", "resume"].includes(String(r.verb)) && !armed) throw new Error("disarmed");
      sent.push(r);
      return { text: "ok" };
    },
    async stop() {
      return { stopped: true };
    },
    async close() {},
  };
  return {
    sent,
    state: (r: Omit<StreamRecord, "src" | "kind">) => emit({ src: "device", kind: "state", ...r }),
    open: (async (args: Parameters<typeof openMachine>[0]) => {
      emit = args.onRecord;
      return session;
    }) as typeof openMachine,
  };
}

test("WorldMachine: print-server verbs map to print-job commands, motion verbs arm first, and the server's state decides the end", async () => {
  const srv = fakePrintServer();
  const m = new WorldMachine({ driver: "octoprint", url: "http://octopi.local", apiKey: "k" }, { open: srv.open });
  assert.equal((await m.start({ id: "j1", gcode: "G28\n" })).ok, true);
  assert.equal(m.status().phase, "printing");
  assert.equal(m.status().nozzleTempC, 210);
  assert.equal((await m.pause()).ok, true);
  assert.equal((await m.resume()).ok, true, "resume arms the session for this unit first");
  assert.equal((await m.setTemp!({ nozzle: 215, bed: 60 })).ok, true);
  assert.deepEqual(srv.sent, [
    { verb: "pause" },
    { verb: "resume" },
    { verb: "set", target: "nozzle", value: 215 },
    { verb: "set", target: "bed", value: 60 },
  ]);
  srv.state({ status: "printing", progress: 1 });
  srv.state({ status: "idle", values: {} });
  assert.deepEqual([m.status().phase, m.status().progressPct], ["idle", 100]);
  srv.state({ status: "unknown" });
  assert.deepEqual([m.status().phase, m.status().error], ["error", "state unknown"], "a lost server is never idle");
});

test("WorldMachine: a job the printer abandons half way is a failure, not a completion", async () => {
  const srv = fakePrintServer();
  const m = new WorldMachine({ driver: "moonraker", url: "http://k" }, { open: srv.open });
  await m.start({ id: "j2", gcode: "G28\n" });
  srv.state({ status: "printing", progress: 0.4 });
  srv.state({ status: "idle", values: {} });
  const st = m.status();
  assert.equal(st.phase, "error");
  assert.match(st.error ?? "", /40%/);
});
