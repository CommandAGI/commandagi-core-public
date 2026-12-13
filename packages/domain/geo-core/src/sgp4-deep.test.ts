// SDP4 (the deep-space branch of sgp4) against the verification set of Vallado et al. 2006 ("Revisiting Spacetrack Report
// #3", AIAA 2006-6753): its element sets (SGP4-VER.TLE) and the positions and velocities its reference code prints for them
// (java_sgp4_ver.out, the Java run in the paper's zip, celestrak.org/publications/AIAA/2006-6753/AIAA-2006-6753.zip; the
// zip has no C++ run, tcppver.out). The numbers come from the paper's code, not from ours.
// The Java run is in IMPROVED operation mode, as ours is. The MATLAB and Fortran runs in the same zip are AFSPC mode: for
// 23599 they differ from the improved mode by 0.9 km at 420 min (the Lyddane choice at low inclination, where AFSPC keeps
// the node positive), so the file is chosen for its mode.
// Measured: 508 rows; the worst difference is 5e-9 km in position and 5e-10 km/s in velocity, the last printed digit.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseTle, sgp4 } from "./sgp4.js";

const here = new URL("./fixtures/", import.meta.url);
const TLE_FILE = readFileSync(new URL("sgp4-ver-aiaa-2006-6753-retrieved-2026-11-06.tle", here), "utf8");
const OUT_FILE = readFileSync(new URL("java-sgp4-ver-aiaa-2006-6753-retrieved-2026-11-06.out", here), "utf8");

interface Case {
  readonly line1: string;
  readonly line2: string;
  readonly satnum: number;
  readonly start: number;
  readonly stop: number;
  readonly step: number;
}

/** The element sets of SGP4-VER.TLE; the tail of each second line is the run's start, stop and step in minutes. */
function cases(): Case[] {
  const lines = TLE_FILE.split("\n").filter((l) => l && !l.startsWith("#"));
  const out: Case[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const l1 = lines[i]!, l2 = lines[i + 1]!;
    const [start, stop, step] = l2.slice(69).trim().split(/\s+/).map(Number);
    out.push({ line1: l1, line2: l2.slice(0, 69), satnum: Number(l1.slice(2, 7)), start: start!, stop: stop!, step: step! });
  }
  return out;
}

/** A line with its checksum digit recomputed: the file's last three cases (error-code probes) carry wrong ones, which the reference code does not read. */
function withChecksum(line: string): string {
  let sum = 0;
  for (const ch of line.slice(0, 68)) sum += ch === "-" ? 1 : ch >= "0" && ch <= "9" ? Number(ch) : 0;
  return line.slice(0, 68) + String(sum % 10);
}

type Row = { t: number; r: number[]; v: number[] };

/** The printed rows of each satellite of the reference output, by catalogue number (a number can repeat: 20413 does). */
function published(): Map<number, Row[][]> {
  const bySat = new Map<number, Row[][]>();
  let rows: Row[] | undefined;
  for (const line of OUT_FILE.split("\n")) {
    const head = /^\s*(\d+)\s+xx/.exec(line);
    if (head) {
      rows = [];
      const n = Number(head[1]);
      bySat.set(n, [...(bySat.get(n) ?? []), rows]);
      continue;
    }
    const f = line.trim().split(/\s+/).slice(0, 7).map(Number);
    if (rows && f.length >= 7 && f.every((x) => Number.isFinite(x))) rows.push({ t: f[0]!, r: f.slice(1, 4), v: f.slice(4, 7) });
  }
  return bySat;
}

const REV_PER_DAY_DEEP = 1440 / 225; // a period of 225 minutes or more

// What was measured (this file prints it when run with VERBOSE=1): see the verification entry of 2026-11-06.
const POSITION_TOL_KM = 1e-7;
const VELOCITY_TOL_KMS = 1e-8;

test("SDP4 reproduces the verification set's deep-space satellites to the printed digits, and fails where the reference fails", () => {
  const pub = published();
  let checked = 0, worstR = 0, worstV = 0;
  const seen: number[] = [];
  for (const c of cases()) {
    const tle = parseTle(withChecksum(c.line1), withChecksum(c.line2));
    const revPerDay = (tle.meanMotion * 1440) / (2 * Math.PI);
    if (revPerDay >= REV_PER_DAY_DEEP) continue;
    seen.push(c.satnum);
    const prop = sgp4(tle);
    // 33334 is the reference's error probe (a mean motion of 1e-5 rev/day): its one printed row is the previous
    // satellite's last row, left in the output because the call failed. A failure is the published answer.
    if (c.satnum === 33334) {
      assert.throws(() => prop.propagate(0), /SGP4/);
      continue;
    }
    // 20413 is run twice in the output; the second block is the same set with other times, so take the block that has the rows.
    const blocks = pub.get(c.satnum) ?? [];
    assert.ok(blocks.length > 0, `no published rows for ${c.satnum}`);
    const rows = blocks.find((b) => b.length > 1 && Math.abs(b[1]!.t - c.start) < 1e-6) ?? blocks[0]!;
    for (const row of rows) {
      const got = prop.propagate(row.t);
      for (let k = 0; k < 3; k++) {
        const dr = Math.abs(got.position[k]! - row.r[k]!), dv = Math.abs(got.velocity[k]! - row.v[k]!);
        worstR = Math.max(worstR, dr);
        worstV = Math.max(worstV, dv);
        assert.ok(dr < POSITION_TOL_KM, `${c.satnum} t=${row.t} r[${k}] ${got.position[k]} vs ${row.r[k]}`);
        assert.ok(dv < VELOCITY_TOL_KMS, `${c.satnum} t=${row.t} v[${k}] ${got.velocity[k]} vs ${row.v[k]}`);
      }
      checked++;
    }
    // Where the reference stops short of the run's end, it stopped on an error: so must we, at the next step.
    const last = rows[rows.length - 1]!.t;
    if (last < c.stop - 1e-6 && c.step > 0) {
      const next = Math.min(last + c.step, c.stop);
      assert.throws(() => prop.propagate(next), /SGP4/, `${c.satnum} should fail at ${next} min`);
    }
  }
  if (process.env.VERBOSE) console.log(`SDP4 verification: ${checked} rows, worst position error ${worstR} km, worst velocity error ${worstV} km/s`);
  assert.ok(seen.length >= 14, `the deep-space satellites of the set: ${seen.join(", ")}`);
  for (const n of [4632, 8195, 9880, 11801, 14128, 16925, 20413, 21897, 22674, 23177, 23333, 23599, 24208, 25954, 26900, 26975])
    assert.ok(seen.includes(n), `${n} is in the set and deep-space`);
  assert.ok(checked > 500, `${checked} rows checked`);
});

test("a decayed near-earth set fails where the reference fails (22312 decays; it is no deep-space case)", () => {
  const c = cases().find((x) => x.satnum === 22312)!;
  const prop = sgp4(parseTle(c.line1, c.line2));
  const rows = published().get(22312)![0]!;
  const last = rows[rows.length - 1]!.t;
  assert.ok(last < c.stop);
  assert.throws(() => prop.propagate(last + c.step), /SGP4/);
});
