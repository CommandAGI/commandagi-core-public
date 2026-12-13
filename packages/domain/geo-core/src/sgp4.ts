// SGP4: a satellite's position from its two-line element set (TLE), the propagator the elements were fitted for.
//
// A TLE is a MEAN element set: it is only meaningful through SGP4, with the WGS-72 constants it was fitted under. This is
// Vallado's revision of Spacetrack Report #3 (Vallado, Crawford, Hujsak, Kelso, "Revisiting Spacetrack Report #3", AIAA
// 2006-6753), the version CelesTrak and satellite.js follow, in both branches: SGP4 for a period under 225 minutes, and
// SDP4 from there up (the lunar and solar secular and periodic terms, and the 12 h and 24 h resonances with their
// numerical integrator). The equations are those of the paper's reference code (sgp4unit.cpp: initl, sgp4init, dscom,
// dpper, dsinit, dspace, sgp4), ported function for function. Operation mode is the paper's "improved" one (as CelesTrak
// and satellite.js run it): GMST at the epoch from the IAU-82 series, and the Lyddane choice without the AFSPC rewrap of the
// node, which differs from AFSPC mode by up to 1 km at low inclination (sgp4-deep.test.ts holds the case).
// The tests hold the paper's verification set (near-earth and deep-space, to the printed digits) and a GPS satellite against
// an IGS precise orbit (sgp4-deep.test.ts, sgp4-gps-sp3.test.ts).
//
// Output is TEME (true equator, mean equinox) in km and km/s; `temeToEcef` turns it by Greenwich mean sidereal time
// (polar motion is ignored: under 20 m) so `ecefToGeodetic` can place it.

import type { Ecef } from "./geodesy.js";

/** WGS-72, the constants TLEs are fitted under (not WGS-84: using WGS-84 here moves a satellite by kilometres). */
const RE_KM = 6378.135;
const MU = 398600.8;
const XKE = 60 / Math.sqrt((RE_KM * RE_KM * RE_KM) / MU);
const J2 = 0.001082616;
const J3 = -0.00000253881;
const J4 = -0.00000165597;
const J3OJ2 = J3 / J2;
const TWO_PI = 2 * Math.PI;
const DEG = Math.PI / 180;
const X2O3 = 2 / 3;
const VKMPERSEC = (RE_KM * XKE) / 60;

/** One element set, parsed. Angles in radians, mean motion in radians per minute, epoch in unix ms. */
export interface Tle {
  readonly name?: string;
  readonly catalogNumber: string;
  readonly epochMs: number;
  /** Julian date of the epoch, kept exact: GMST at the epoch is computed from it. */
  readonly epochJd: number;
  readonly bstar: number;
  readonly inclination: number;
  readonly raan: number;
  readonly eccentricity: number;
  readonly argPerigee: number;
  readonly meanAnomaly: number;
  /** Kozai mean motion, radians per minute, as the TLE gives it. */
  readonly meanMotion: number;
}

/** A field of a TLE line with an assumed leading decimal point and a signed exponent: " 28098-4" → 0.28098e-4. */
function assumedDecimal(field: string): number {
  const s = field.trim();
  if (!s) return 0;
  const m = /^([+-]?)(\d+)([+-]\d)$/.exec(s);
  if (!m) throw new Error(`TLE: ${JSON.stringify(field)} is not an assumed-decimal field`);
  return Number(`${m[1]}0.${m[2]}e${m[3]}`);
}

function checksumOk(line: string): boolean {
  let sum = 0;
  for (const ch of line.slice(0, 68)) {
    if (ch >= "0" && ch <= "9") sum += Number(ch);
    else if (ch === "-") sum += 1;
  }
  return sum % 10 === Number(line[68]);
}

/** The Julian date of a calendar instant (UTC), Vallado's `jday`. */
export function julianDate(year: number, mon: number, day: number, hr = 0, min = 0, sec = 0): number {
  return (
    367 * year -
    Math.floor((7 * (year + Math.floor((mon + 9) / 12))) * 0.25) +
    Math.floor((275 * mon) / 9) +
    day +
    1721013.5 +
    ((sec / 60 + min) / 60 + hr) / 24
  );
}

const JD_UNIX_EPOCH = 2440587.5;
export const jdToUnixMs = (jd: number): number => (jd - JD_UNIX_EPOCH) * 86_400_000;
export const unixMsToJd = (ms: number): number => ms / 86_400_000 + JD_UNIX_EPOCH;

/**
 * Parse a two-line element set. A line whose checksum is wrong is refused: a corrupted digit in an element set is a
 * satellite drawn in the wrong place with nothing to say so.
 */
export function parseTle(line1: string, line2: string, name?: string): Tle {
  const l1 = line1.trimEnd(), l2 = line2.trimEnd();
  if (l1.length < 69 || l2.length < 69 || l1[0] !== "1" || l2[0] !== "2")
    throw new Error("TLE: two lines of 69 characters, starting 1 and 2, are needed");
  if (!checksumOk(l1) || !checksumOk(l2)) throw new Error("TLE: a line's checksum does not match");
  const yy = Number(l1.slice(18, 20));
  const days = Number(l1.slice(20, 32));
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const epochJd = julianDate(year, 1, 1) + days - 1;
  return {
    ...(name ? { name: name.trim() } : {}),
    catalogNumber: l1.slice(2, 7).trim(),
    epochJd,
    epochMs: jdToUnixMs(epochJd),
    bstar: assumedDecimal(l1.slice(53, 61)),
    inclination: Number(l2.slice(8, 16)) * DEG,
    raan: Number(l2.slice(17, 25)) * DEG,
    eccentricity: Number(`0.${l2.slice(26, 33).trim()}`),
    argPerigee: Number(l2.slice(34, 42)) * DEG,
    meanAnomaly: Number(l2.slice(43, 51)) * DEG,
    meanMotion: (Number(l2.slice(52, 63)) * TWO_PI) / 1440,
  };
}

/** Greenwich mean sidereal time (radians) at a UT1 Julian date, IAU-82 (Vallado's `gstime`). */
export function gmst(jdUt1: number): number {
  const t = (jdUt1 - 2451545.0) / 36525.0;
  let temp =
    -6.2e-6 * t * t * t + 0.093104 * t * t + (876600.0 * 3600 + 8640184.812866) * t + 67310.54841;
  temp = ((temp * DEG) / 240.0) % TWO_PI;
  return temp < 0 ? temp + TWO_PI : temp;
}

// ---- Deep space (SDP4): the lunar-solar and resonance terms of Vallado's sgp4unit.cpp (dscom, dpper, dsinit, dspace). ----

const ZNS = 1.19459e-5; // the sun's mean motion, rad/min
const ZES = 0.01675; // the sun's eccentricity
const ZNL = 1.5835218e-4; // the moon's mean motion, rad/min
const ZEL = 0.0549; // the moon's eccentricity
const RPTIM = 4.37526908801129966e-3; // the earth's rotation, rad/min (7.29211514668855e-5 rad/s)

/** The coefficients of the lunar-solar periodic terms (dscom's output that dpper reads). */
interface Periodics {
  e3: number; ee2: number; se2: number; se3: number; sgh2: number; sgh3: number; sgh4: number; sh2: number; sh3: number;
  si2: number; si3: number; sl2: number; sl3: number; sl4: number; xgh2: number; xgh3: number; xgh4: number; xh2: number;
  xh3: number; xi2: number; xi3: number; xl2: number; xl3: number; xl4: number; zmol: number; zmos: number;
}

/** dscom: the lunar and solar geometry at the epoch, and the coefficients of the terms it drives. `epoch` is days since 1949-12-31 00:00 UT. */
function dscom(epoch: number, ecco: number, argpo: number, inclo: number, nodeo: number, no: number) {
  const c1ss = 2.9864797e-6, c1l = 4.7968065e-7;
  const zsinis = 0.39785416, zcosis = 0.91744867, zcosgs = 0.1945905, zsings = -0.98088458;
  const snodm = Math.sin(nodeo), cnodm = Math.cos(nodeo);
  const sinomm = Math.sin(argpo), cosomm = Math.cos(argpo);
  const sinim = Math.sin(inclo), cosim = Math.cos(inclo);
  const emsq = ecco * ecco;
  const betasq = 1 - emsq;
  const rtemsq = Math.sqrt(betasq);
  const day = epoch + 18261.5;
  const xnodce = (4.523602 - 9.2422029e-4 * day) % TWO_PI;
  const stem = Math.sin(xnodce), ctem = Math.cos(xnodce);
  const zcosil = 0.91375164 - 0.03568096 * ctem;
  const zsinil = Math.sqrt(1 - zcosil * zcosil);
  const zsinhl = (0.089683511 * stem) / zsinil;
  const zcoshl = Math.sqrt(1 - zsinhl * zsinhl);
  const gam = 5.8351514 + 0.001944368 * day;
  const zx0 = (0.39785416 * stem) / zsinil;
  const zy = zcoshl * ctem + 0.91744867 * zsinhl * stem;
  const zx = gam + Math.atan2(zx0, zy) - xnodce;
  const zcosgl = Math.cos(zx), zsingl = Math.sin(zx);
  const xnoi = 1 / no;

  // One pass per body: the sun first (its own node, inclination and argument), then the moon.
  function pass(zcosg: number, zsing: number, zcosi: number, zsini: number, zcosh: number, zsinh: number, cc: number) {
    const a1 = zcosg * zcosh + zsing * zcosi * zsinh;
    const a3 = -zsing * zcosh + zcosg * zcosi * zsinh;
    const a7 = -zcosg * zsinh + zsing * zcosi * zcosh;
    const a8 = zsing * zsini;
    const a9 = zsing * zsinh + zcosg * zcosi * zcosh;
    const a10 = zcosg * zsini;
    const a2 = cosim * a7 + sinim * a8;
    const a4 = cosim * a9 + sinim * a10;
    const a5 = -sinim * a7 + cosim * a8;
    const a6 = -sinim * a9 + cosim * a10;
    const x1 = a1 * cosomm + a2 * sinomm;
    const x2 = a3 * cosomm + a4 * sinomm;
    const x3 = -a1 * sinomm + a2 * cosomm;
    const x4 = -a3 * sinomm + a4 * cosomm;
    const x5 = a5 * sinomm, x6 = a6 * sinomm, x7 = a5 * cosomm, x8 = a6 * cosomm;
    const z31 = 12 * x1 * x1 - 3 * x3 * x3;
    const z32 = 24 * x1 * x2 - 6 * x3 * x4;
    const z33 = 12 * x2 * x2 - 3 * x4 * x4;
    let z1 = 3 * (a1 * a1 + a2 * a2) + z31 * emsq;
    let z2 = 6 * (a1 * a3 + a2 * a4) + z32 * emsq;
    let z3 = 3 * (a3 * a3 + a4 * a4) + z33 * emsq;
    const z11 = -6 * a1 * a5 + emsq * (-24 * x1 * x7 - 6 * x3 * x5);
    const z12 = -6 * (a1 * a6 + a3 * a5) + emsq * (-24 * (x2 * x7 + x1 * x8) - 6 * (x3 * x6 + x4 * x5));
    const z13 = -6 * a3 * a6 + emsq * (-24 * x2 * x8 - 6 * x4 * x6);
    const z21 = 6 * a2 * a5 + emsq * (24 * x1 * x5 - 6 * x3 * x7);
    const z22 = 6 * (a4 * a5 + a2 * a6) + emsq * (24 * (x2 * x5 + x1 * x6) - 6 * (x4 * x7 + x3 * x8));
    const z23 = 6 * a4 * a6 + emsq * (24 * x2 * x6 - 6 * x4 * x8);
    z1 = z1 + z1 + betasq * z31;
    z2 = z2 + z2 + betasq * z32;
    z3 = z3 + z3 + betasq * z33;
    const s3 = cc * xnoi;
    const s2 = (-0.5 * s3) / rtemsq;
    const s4 = s3 * rtemsq;
    const s1 = -15 * ecco * s4;
    const s5 = x1 * x3 + x2 * x4;
    const s6 = x2 * x3 + x1 * x4;
    const s7 = x2 * x4 - x1 * x3;
    return { z1, z2, z3, z11, z12, z13, z21, z22, z23, z31, z32, z33, s1, s2, s3, s4, s5, s6, s7 };
  }
  const sun = pass(zcosgs, zsings, zcosis, zsinis, cnodm, snodm, c1ss);
  const moon = pass(zcosgl, zsingl, zcosil, zsinil, zcoshl * cnodm + zsinhl * snodm, snodm * zcoshl - cnodm * zsinhl, c1l);
  const periodics: Periodics = {
    zmol: (4.7199672 + 0.2299715 * day - gam) % TWO_PI,
    zmos: (6.2565837 + 0.017201977 * day) % TWO_PI,
    se2: 2 * sun.s1 * sun.s6,
    se3: 2 * sun.s1 * sun.s7,
    si2: 2 * sun.s2 * sun.z12,
    si3: 2 * sun.s2 * (sun.z13 - sun.z11),
    sl2: -2 * sun.s3 * sun.z2,
    sl3: -2 * sun.s3 * (sun.z3 - sun.z1),
    sl4: -2 * sun.s3 * (-21 - 9 * emsq) * ZES,
    sgh2: 2 * sun.s4 * sun.z32,
    sgh3: 2 * sun.s4 * (sun.z33 - sun.z31),
    sgh4: -18 * sun.s4 * ZES,
    sh2: -2 * sun.s2 * sun.z22,
    sh3: -2 * sun.s2 * (sun.z23 - sun.z21),
    ee2: 2 * moon.s1 * moon.s6,
    e3: 2 * moon.s1 * moon.s7,
    xi2: 2 * moon.s2 * moon.z12,
    xi3: 2 * moon.s2 * (moon.z13 - moon.z11),
    xl2: -2 * moon.s3 * moon.z2,
    xl3: -2 * moon.s3 * (moon.z3 - moon.z1),
    xl4: -2 * moon.s3 * (-21 - 9 * emsq) * ZEL,
    xgh2: 2 * moon.s4 * moon.z32,
    xgh3: 2 * moon.s4 * (moon.z33 - moon.z31),
    xgh4: -18 * moon.s4 * ZEL,
    xh2: -2 * moon.s2 * moon.z22,
    xh3: -2 * moon.s2 * (moon.z23 - moon.z21),
  };
  return { periodics, sun, moon, sinim, cosim, emsq };
}

/**
 * dpper: the lunar-solar periodic terms added to the mean elements at `t` minutes. The Lyddane choice at 0.2 rad is made
 * on the perturbed inclination (the GSFC way). The epoch values of the terms (`peo` …) are zero in Vallado's code, so
 * they are not carried.
 */
function dpper(p: Periodics, t: number, ep0: number, inclp0: number, nodep0: number, argpp0: number, mp0: number) {
  let zm = p.zmos + ZNS * t;
  let zf = zm + 2 * ZES * Math.sin(zm);
  let sinzf = Math.sin(zf);
  let f2 = 0.5 * sinzf * sinzf - 0.25;
  let f3 = -0.5 * sinzf * Math.cos(zf);
  const ses = p.se2 * f2 + p.se3 * f3;
  const sis = p.si2 * f2 + p.si3 * f3;
  const sls = p.sl2 * f2 + p.sl3 * f3 + p.sl4 * sinzf;
  const sghs = p.sgh2 * f2 + p.sgh3 * f3 + p.sgh4 * sinzf;
  const shs = p.sh2 * f2 + p.sh3 * f3;
  zm = p.zmol + ZNL * t;
  zf = zm + 2 * ZEL * Math.sin(zm);
  sinzf = Math.sin(zf);
  f2 = 0.5 * sinzf * sinzf - 0.25;
  f3 = -0.5 * sinzf * Math.cos(zf);
  const sel = p.ee2 * f2 + p.e3 * f3;
  const sil = p.xi2 * f2 + p.xi3 * f3;
  const sll = p.xl2 * f2 + p.xl3 * f3 + p.xl4 * sinzf;
  const sghl = p.xgh2 * f2 + p.xgh3 * f3 + p.xgh4 * sinzf;
  const shll = p.xh2 * f2 + p.xh3 * f3;
  const pe = ses + sel, pinc = sis + sil, pl = sls + sll;
  let pgh = sghs + sghl, ph = shs + shll;
  const inclp = inclp0 + pinc;
  const ep = ep0 + pe;
  const sinip = Math.sin(inclp), cosip = Math.cos(inclp);
  let nodep = nodep0, argpp = argpp0, mp = mp0;
  if (inclp >= 0.2) {
    ph = ph / sinip;
    pgh = pgh - cosip * ph;
    argpp = argpp + pgh;
    nodep = nodep + ph;
    mp = mp + pl;
  } else {
    // Low inclination: the node is carried through its direction (alfdp, betdp), where it is not singular.
    const sinop = Math.sin(nodep), cosop = Math.cos(nodep);
    const alfdp = sinip * sinop + (ph * cosop + pinc * cosip * sinop);
    const betdp = sinip * cosop + (-ph * sinop + pinc * cosip * cosop);
    nodep = nodep % TWO_PI;
    const xls = mp + argpp + cosip * nodep + (pl + pgh - pinc * nodep * sinip);
    const xnoh = nodep;
    nodep = Math.atan2(alfdp, betdp);
    if (Math.abs(xnoh - nodep) > Math.PI) nodep = nodep < xnoh ? nodep + TWO_PI : nodep - TWO_PI;
    mp = mp + pl;
    argpp = xls - mp - cosip * nodep;
  }
  return { ep, inclp, nodep, argpp, mp };
}

/** dsinit: the secular rates of the lunar-solar terms and, for a 12 h or 24 h resonant orbit, the resonance's constants. */
function dsinit(a: {
  cosim: number; sinim: number; emsq: number; argpo: number; ecco: number; inclo: number;
  sun: ReturnType<typeof dscom>["sun"]; moon: ReturnType<typeof dscom>["moon"];
  gsto: number; mo: number; mdot: number; no: number; nodeo: number; nodedot: number; xpidot: number;
}) {
  const { cosim, sinim, emsq, ecco, sun: ss, moon: m } = a;
  const q22 = 1.7891679e-6, q31 = 2.1460748e-6, q33 = 2.2123015e-7;
  const root22 = 1.7891679e-6, root44 = 7.3636953e-9, root54 = 2.1765803e-9, root32 = 3.7393792e-7, root52 = 1.1428639e-7;
  const nm = a.no;
  const em = ecco; // dsinit runs at t = 0, where the secular change is nil
  let irez = 0;
  if (nm < 0.0052359877 && nm > 0.0034906585) irez = 1;
  if (nm >= 8.26e-3 && nm <= 9.24e-3 && em >= 0.5) irez = 2;
  const ses = ss.s1 * ZNS * ss.s5;
  const sis = ss.s2 * ZNS * (ss.z11 + ss.z13);
  const sls = -ZNS * ss.s3 * (ss.z1 + ss.z3 - 14 - 6 * emsq);
  const sghs = ss.s4 * ZNS * (ss.z31 + ss.z33 - 6);
  let shs = -ZNS * ss.s2 * (ss.z21 + ss.z23);
  const nearPole = a.inclo < 5.2359877e-2 || a.inclo > Math.PI - 5.2359877e-2;
  if (nearPole) shs = 0;
  if (sinim !== 0) shs = shs / sinim;
  const sgs = sghs - cosim * shs;
  const dedt = ses + m.s1 * ZNL * m.s5;
  const didt = sis + m.s2 * ZNL * (m.z11 + m.z13);
  const dmdt = sls - ZNL * m.s3 * (m.z1 + m.z3 - 14 - 6 * emsq);
  const sghl = m.s4 * ZNL * (m.z31 + m.z33 - 6);
  let shll = -ZNL * m.s2 * (m.z21 + m.z23);
  if (nearPole) shll = 0;
  let domdt = sgs + sghl;
  let dnodt = shs;
  if (sinim !== 0) {
    domdt = domdt - (cosim / sinim) * shll;
    dnodt = dnodt + shll / sinim;
  }
  const theta = a.gsto % TWO_PI;
  const out = {
    irez, dedt, didt, dmdt, dnodt, domdt,
    d2201: 0, d2211: 0, d3210: 0, d3222: 0, d4410: 0, d4422: 0, d5220: 0, d5232: 0, d5421: 0, d5433: 0,
    del1: 0, del2: 0, del3: 0, xfact: 0, xlamo: 0,
  };
  if (irez === 0) return out;
  const aonv = Math.pow(nm / XKE, X2O3);
  if (irez === 2) {
    const cosisq = cosim * cosim;
    const eoc = em * emsq;
    const g201 = -0.306 - (em - 0.64) * 0.44;
    let g211, g310, g322, g410, g422, g520, g533, g521, g532;
    if (em <= 0.65) {
      g211 = 3.616 - 13.247 * em + 16.29 * emsq;
      g310 = -19.302 + 117.39 * em - 228.419 * emsq + 156.591 * eoc;
      g322 = -18.9068 + 109.7927 * em - 214.6334 * emsq + 146.5816 * eoc;
      g410 = -41.122 + 242.694 * em - 471.094 * emsq + 313.953 * eoc;
      g422 = -146.407 + 841.88 * em - 1629.014 * emsq + 1083.435 * eoc;
      g520 = -532.114 + 3017.977 * em - 5740.032 * emsq + 3708.276 * eoc;
    } else {
      g211 = -72.099 + 331.819 * em - 508.738 * emsq + 266.724 * eoc;
      g310 = -346.844 + 1582.851 * em - 2415.925 * emsq + 1246.113 * eoc;
      g322 = -342.585 + 1554.908 * em - 2366.899 * emsq + 1215.972 * eoc;
      g410 = -1052.797 + 4758.686 * em - 7193.992 * emsq + 3651.957 * eoc;
      g422 = -3581.69 + 16178.11 * em - 24462.77 * emsq + 12422.52 * eoc;
      g520 = em > 0.715 ? -5149.66 + 29936.92 * em - 54087.36 * emsq + 31324.56 * eoc : 1464.74 - 4664.75 * em + 3763.64 * emsq;
    }
    if (em < 0.7) {
      g533 = -919.2277 + 4988.61 * em - 9064.77 * emsq + 5542.21 * eoc;
      g521 = -822.71072 + 4568.6173 * em - 8491.4146 * emsq + 5337.524 * eoc;
      g532 = -853.666 + 4690.25 * em - 8624.77 * emsq + 5341.4 * eoc;
    } else {
      g533 = -37995.78 + 161616.52 * em - 229838.2 * emsq + 109377.94 * eoc;
      g521 = -51752.104 + 218913.95 * em - 309468.16 * emsq + 146349.42 * eoc;
      g532 = -40023.88 + 170470.89 * em - 242699.48 * emsq + 115605.82 * eoc;
    }
    const sini2 = sinim * sinim;
    const f220 = 0.75 * (1 + 2 * cosim + cosisq);
    const f221 = 1.5 * sini2;
    const f321 = 1.875 * sinim * (1 - 2 * cosim - 3 * cosisq);
    const f322 = -1.875 * sinim * (1 + 2 * cosim - 3 * cosisq);
    const f441 = 35 * sini2 * f220;
    const f442 = 39.375 * sini2 * sini2;
    const f522 = 9.84375 * sinim * (sini2 * (1 - 2 * cosim - 5 * cosisq) + 0.33333333 * (-2 + 4 * cosim + 6 * cosisq));
    const f523 = sinim * (4.92187512 * sini2 * (-2 - 4 * cosim + 10 * cosisq) + 6.56250012 * (1 + 2 * cosim - 3 * cosisq));
    const f542 = 29.53125 * sinim * (2 - 8 * cosim + cosisq * (-12 + 8 * cosim + 10 * cosisq));
    const f543 = 29.53125 * sinim * (-2 - 8 * cosim + cosisq * (12 + 8 * cosim - 10 * cosisq));
    const xno2 = nm * nm;
    const ainv2 = aonv * aonv;
    let temp1 = 3 * xno2 * ainv2;
    let temp = temp1 * root22;
    out.d2201 = temp * f220 * g201;
    out.d2211 = temp * f221 * g211;
    temp1 = temp1 * aonv;
    temp = temp1 * root32;
    out.d3210 = temp * f321 * g310;
    out.d3222 = temp * f322 * g322;
    temp1 = temp1 * aonv;
    temp = 2 * temp1 * root44;
    out.d4410 = temp * f441 * g410;
    out.d4422 = temp * f442 * g422;
    temp1 = temp1 * aonv;
    temp = temp1 * root52;
    out.d5220 = temp * f522 * g520;
    out.d5232 = temp * f523 * g532;
    temp = 2 * temp1 * root54;
    out.d5421 = temp * f542 * g521;
    out.d5433 = temp * f543 * g533;
    out.xlamo = (a.mo + a.nodeo + a.nodeo - theta - theta) % TWO_PI;
    out.xfact = a.mdot + dmdt + 2 * (a.nodedot + dnodt - RPTIM) - a.no;
  } else {
    const g200 = 1 + emsq * (-2.5 + 0.8125 * emsq);
    const g310 = 1 + 2 * emsq;
    const g300 = 1 + emsq * (-6 + 6.60937 * emsq);
    const f220 = 0.75 * (1 + cosim) * (1 + cosim);
    const f311 = 0.9375 * sinim * sinim * (1 + 3 * cosim) - 0.75 * (1 + cosim);
    let f330 = 1 + cosim;
    f330 = 1.875 * f330 * f330 * f330;
    out.del1 = 3 * nm * nm * aonv * aonv;
    out.del2 = 2 * out.del1 * f220 * g200 * q22;
    out.del3 = 3 * out.del1 * f330 * g300 * q33 * aonv;
    out.del1 = out.del1 * f311 * g310 * q31 * aonv;
    out.xlamo = (a.mo + a.nodeo + a.argpo - theta) % TWO_PI;
    out.xfact = a.mdot + a.xpidot - RPTIM + dmdt + domdt + dnodt - a.no;
  }
  return out;
}

type Resonance = ReturnType<typeof dsinit>;

/**
 * dspace: the secular lunar-solar change at `t` minutes and the resonance's integral (Vallado's numerical integrator: a
 * second-order step of 720 min from the epoch). It restarts from the epoch at each call, so a call does not depend on
 * the one before it.
 */
function dspace(
  r: Resonance, t: number, no: number, argpo: number, argpdot: number, gsto: number,
  e0: number, inc0: number, om0: number, node0: number, m0: number,
) {
  const fasx2 = 0.13130908, fasx4 = 2.8843198, fasx6 = 0.37448087;
  const g22 = 5.7686396, g32 = 0.95240898, g44 = 1.8014998, g52 = 1.050833, g54 = 4.4108898;
  const stepp = 720, stepn = -720, step2 = 259200;
  const theta = (gsto + t * RPTIM) % TWO_PI;
  const em = e0 + r.dedt * t;
  const inclm = inc0 + r.didt * t;
  const argpm = om0 + r.domdt * t;
  const nodem = node0 + r.dnodt * t;
  let mm = m0 + r.dmdt * t;
  let nm = no;
  if (r.irez !== 0) {
    let xni = no, xli = r.xlamo, atime = 0;
    const delt = t > 0 ? stepp : stepn;
    let xndt = 0, xnddt = 0, xldot = 0, ft = 0;
    for (;;) {
      if (r.irez !== 2) {
        xndt = r.del1 * Math.sin(xli - fasx2) + r.del2 * Math.sin(2 * (xli - fasx4)) + r.del3 * Math.sin(3 * (xli - fasx6));
        xldot = xni + r.xfact;
        xnddt =
          r.del1 * Math.cos(xli - fasx2) + 2 * r.del2 * Math.cos(2 * (xli - fasx4)) + 3 * r.del3 * Math.cos(3 * (xli - fasx6));
        xnddt = xnddt * xldot;
      } else {
        const xomi = argpo + argpdot * atime;
        const x2omi = xomi + xomi;
        const x2li = xli + xli;
        xndt =
          r.d2201 * Math.sin(x2omi + xli - g22) + r.d2211 * Math.sin(xli - g22) +
          r.d3210 * Math.sin(xomi + xli - g32) + r.d3222 * Math.sin(-xomi + xli - g32) +
          r.d4410 * Math.sin(x2omi + x2li - g44) + r.d4422 * Math.sin(x2li - g44) +
          r.d5220 * Math.sin(xomi + xli - g52) + r.d5232 * Math.sin(-xomi + xli - g52) +
          r.d5421 * Math.sin(xomi + x2li - g54) + r.d5433 * Math.sin(-xomi + x2li - g54);
        xldot = xni + r.xfact;
        xnddt =
          r.d2201 * Math.cos(x2omi + xli - g22) + r.d2211 * Math.cos(xli - g22) +
          r.d3210 * Math.cos(xomi + xli - g32) + r.d3222 * Math.cos(-xomi + xli - g32) +
          r.d5220 * Math.cos(xomi + xli - g52) + r.d5232 * Math.cos(-xomi + xli - g52) +
          2 * (r.d4410 * Math.cos(x2omi + x2li - g44) + r.d4422 * Math.cos(x2li - g44) +
            r.d5421 * Math.cos(xomi + x2li - g54) + r.d5433 * Math.cos(-xomi + x2li - g54));
        xnddt = xnddt * xldot;
      }
      if (Math.abs(t - atime) < stepp) {
        ft = t - atime;
        break;
      }
      xli = xli + xldot * delt + xndt * step2;
      xni = xni + xndt * delt + xnddt * step2;
      atime = atime + delt;
    }
    nm = xni + xndt * ft + xnddt * ft * ft * 0.5;
    const xl = xli + xldot * ft + xndt * ft * ft * 0.5;
    mm = r.irez !== 1 ? xl - 2 * nodem + 2 * theta : xl - nodem - argpm + theta;
  }
  return { em, inclm, argpm, nodem, mm, nm };
}

/** The initialized propagator of one element set: every constant SGP4 computes once. */
export interface Sgp4 {
  readonly tle: Tle;
  propagate(minutesSinceEpoch: number): { position: [number, number, number]; velocity: [number, number, number] };
}

/** Test-only switches of `sgp4`. They are not for product code. */
export interface Sgp4Options {
  /**
   * False leaves out the lunar-solar secular and periodic terms of a deep-space set that is not resonant: a control for
   * the tests, which shows that a precise-orbit comparison can tell SDP4 from the J2 orbit alone. Default true.
   */
  readonly lunarSolar?: boolean;
}

/**
 * Initialize the propagator for an element set (Vallado's `initl` and `sgp4init`): SGP4 for a period under 225 minutes,
 * SDP4 (lunar-solar terms, 12 h and 24 h resonance) from there up. Improved operation mode, as CelesTrak and satellite.js
 * run it. Throws, as the reference does, when the orbit diverges or decays.
 */
export function sgp4(tle: Tle, options: Sgp4Options = {}): Sgp4 {
  const { eccentricity: ecco, inclination: inclo, argPerigee: argpo, meanAnomaly: mo, raan: nodeo, bstar } = tle;
  // initl: recover the Brouwer mean motion from the Kozai one.
  const eccsq = ecco * ecco;
  const omeosq = 1 - eccsq;
  const rteosq = Math.sqrt(omeosq);
  const cosio = Math.cos(inclo);
  const cosio2 = cosio * cosio;
  const ak = Math.pow(XKE / tle.meanMotion, X2O3);
  const d1 = (0.75 * J2 * (3 * cosio2 - 1)) / (rteosq * omeosq);
  let del = d1 / (ak * ak);
  const adel = ak * (1 - del * del - del * (1 / 3 + (134 * del * del) / 81));
  del = d1 / (adel * adel);
  const no = tle.meanMotion / (1 + del);
  const deep = TWO_PI / no >= 225;
  const ao = Math.pow(XKE / no, X2O3);
  const sinio = Math.sin(inclo);
  const po = ao * omeosq;
  const con42 = 1 - 5 * cosio2;
  const con41 = -con42 - cosio2 - cosio2;
  const posq = po * po;
  const rp = ao * (1 - ecco);

  // sgp4init
  const ss = 78 / RE_KM + 1;
  const qzms2t = Math.pow((120 - 78) / RE_KM, 4);
  const isimp = deep || rp < 220 / RE_KM + 1;
  let sfour = ss;
  let qzms24 = qzms2t;
  const perige = (rp - 1) * RE_KM;
  if (perige < 156) {
    sfour = perige < 98 ? 20 : perige - 78;
    qzms24 = Math.pow((120 - sfour) / RE_KM, 4);
    sfour = sfour / RE_KM + 1;
  }
  const pinvsq = 1 / posq;
  const tsi = 1 / (ao - sfour);
  const eta = ao * ecco * tsi;
  const etasq = eta * eta;
  const eeta = ecco * eta;
  const psisq = Math.abs(1 - etasq);
  const coef = qzms24 * Math.pow(tsi, 4);
  const coef1 = coef / Math.pow(psisq, 3.5);
  const cc2 =
    coef1 * no * (ao * (1 + 1.5 * etasq + eeta * (4 + etasq)) + ((0.375 * J2 * tsi) / psisq) * con41 * (8 + 3 * etasq * (8 + etasq)));
  const cc1 = bstar * cc2;
  const cc3 = ecco > 1e-4 ? (-2 * coef * tsi * J3OJ2 * no * sinio) / ecco : 0;
  const x1mth2 = 1 - cosio2;
  const cc4 =
    2 * no * coef1 * ao * omeosq *
    (eta * (2 + 0.5 * etasq) + ecco * (0.5 + 2 * etasq) -
      ((J2 * tsi) / (ao * psisq)) *
        (-3 * con41 * (1 - 2 * eeta + etasq * (1.5 - 0.5 * eeta)) + 0.75 * x1mth2 * (2 * etasq - eeta * (1 + etasq)) * Math.cos(2 * argpo)));
  const cc5 = 2 * coef1 * ao * omeosq * (1 + 2.75 * (etasq + eeta) + eeta * etasq);
  const cosio4 = cosio2 * cosio2;
  const temp1 = 1.5 * J2 * pinvsq * no;
  const temp2 = 0.5 * temp1 * J2 * pinvsq;
  const temp3 = -0.46875 * J4 * pinvsq * pinvsq * no;
  const mdot = no + 0.5 * temp1 * rteosq * con41 + 0.0625 * temp2 * rteosq * (13 - 78 * cosio2 + 137 * cosio4);
  const argpdot = -0.5 * temp1 * con42 + 0.0625 * temp2 * (7 - 114 * cosio2 + 395 * cosio4) + temp3 * (3 - 36 * cosio2 + 49 * cosio4);
  const xhdot1 = -temp1 * cosio;
  const nodedot = xhdot1 + (0.5 * temp2 * (4 - 19 * cosio2) + 2 * temp3 * (3 - 7 * cosio2)) * cosio;
  const omgcof = bstar * cc3 * Math.cos(argpo);
  const xmcof = ecco > 1e-4 ? (-X2O3 * coef * bstar) / eeta : 0;
  const nodecf = 3.5 * omeosq * xhdot1 * cc1;
  const t2cof = 1.5 * cc1;
  const xlcof = (-0.25 * J3OJ2 * sinio * (3 + 5 * cosio)) / (Math.abs(cosio + 1) > 1.5e-12 ? 1 + cosio : 1.5e-12);
  const aycof = -0.5 * J3OJ2 * sinio;
  const delmo = Math.pow(1 + eta * Math.cos(mo), 3);
  const sinmao = Math.sin(mo);
  const x7thm1 = 7 * cosio2 - 1;
  const xpidot = argpdot + nodedot;
  // Deep space: the sun's and moon's geometry at the epoch, their secular rates, the resonance.
  let periodics: Periodics | undefined;
  let resonance: Resonance | undefined;
  const gsto = gmst(tle.epochJd);
  if (deep) {
    const epochDays = tle.epochJd - 2433281.5;
    const c = dscom(epochDays, ecco, argpo, inclo, nodeo, no);
    periodics = c.periodics;
    resonance = dsinit({
      cosim: c.cosim, sinim: c.sinim, emsq: c.emsq, argpo, ecco, inclo, sun: c.sun, moon: c.moon,
      gsto, mo, mdot, no, nodeo, nodedot, xpidot,
    });
    if (options.lunarSolar === false)
      resonance = { ...resonance, dedt: 0, didt: 0, dmdt: 0, dnodt: 0, domdt: 0 };
  }
  let d2 = 0, d3 = 0, d4 = 0, t3cof = 0, t4cof = 0, t5cof = 0;
  if (!isimp) {
    const cc1sq = cc1 * cc1;
    d2 = 4 * ao * tsi * cc1sq;
    const temp = (d2 * tsi * cc1) / 3;
    d3 = (17 * ao + sfour) * temp;
    d4 = 0.5 * temp * ao * tsi * (221 * ao + 31 * sfour) * cc1;
    t3cof = d2 + 2 * cc1sq;
    t4cof = 0.25 * (3 * d3 + cc1 * (12 * d2 + 10 * cc1sq));
    t5cof = 0.2 * (3 * d4 + 12 * cc1 * d3 + 6 * d2 * d2 + 15 * cc1sq * (2 * d2 + cc1sq));
  }

  function propagate(t: number) {
    const xmdf = mo + mdot * t;
    const argpdf = argpo + argpdot * t;
    const nodedf = nodeo + nodedot * t;
    let argpm = argpdf;
    let mm = xmdf;
    const t2 = t * t;
    let nodem = nodedf + nodecf * t2;
    let inclm = inclo;
    let tempa = 1 - cc1 * t;
    let tempe = bstar * cc4 * t;
    let templ = t2cof * t2;
    if (!isimp) {
      const delomg = omgcof * t;
      const delm = xmcof * (Math.pow(1 + eta * Math.cos(xmdf), 3) - delmo);
      const temp = delomg + delm;
      mm = xmdf + temp;
      argpm = argpdf - temp;
      const t3 = t2 * t, t4 = t3 * t;
      tempa = tempa - d2 * t2 - d3 * t3 - d4 * t4;
      tempe = tempe + bstar * cc5 * (Math.sin(mm) - sinmao);
      templ = templ + t3cof * t3 + t4 * (t4cof + t * t5cof);
    }
    let nm0 = no;
    let em0 = ecco;
    if (resonance) {
      const ds = dspace(resonance, t, no, argpo, argpdot, gsto, ecco, inclo, argpm, nodem, mm);
      em0 = ds.em; inclm = ds.inclm; argpm = ds.argpm; nodem = ds.nodem; mm = ds.mm; nm0 = ds.nm;
      if (nm0 <= 0) throw new Error(`SGP4: element set ${tle.catalogNumber} has a non-positive mean motion at ${t} min`);
    }
    const am = Math.pow(XKE / nm0, X2O3) * tempa * tempa;
    const nm = XKE / Math.pow(am, 1.5);
    let em = em0 - tempe;
    if (em >= 1 || em < -0.001 || (!deep && am < 0.95))
      throw new Error(`SGP4: element set ${tle.catalogNumber} diverged at ${t} min (e=${em}, a=${am})`);
    if (em < 1e-6) em = 1e-6;
    mm = mm + no * templ;
    let xlm = mm + argpm + nodem;
    nodem = nodem % TWO_PI;
    argpm = argpm % TWO_PI;
    xlm = xlm % TWO_PI;
    mm = (xlm - argpm - nodem) % TWO_PI;
    let ep = em, xincp = inclm, argpp = argpm, nodep = nodem, mp = mm;
    let sinip = Math.sin(inclm), cosip = Math.cos(inclm);
    let aycofT = aycof, xlcofT = xlcof, con41T = con41, x1mth2T = x1mth2, x7thm1T = x7thm1;
    if (periodics && options.lunarSolar !== false) {
      ({ ep, inclp: xincp, nodep, argpp, mp } = dpper(periodics, t, ep, xincp, nodep, argpp, mp));
      if (xincp < 0) {
        xincp = -xincp;
        nodep += Math.PI;
        argpp -= Math.PI;
      }
      if (ep < 0 || ep > 1) throw new Error(`SGP4: element set ${tle.catalogNumber} has eccentricity ${ep} at ${t} min`);
    }
    if (deep) {
      sinip = Math.sin(xincp);
      cosip = Math.cos(xincp);
      aycofT = -0.5 * J3OJ2 * sinip;
      xlcofT = (-0.25 * J3OJ2 * sinip * (3 + 5 * cosip)) / (Math.abs(cosip + 1) > 1.5e-12 ? 1 + cosip : 1.5e-12);
      const cosisq = cosip * cosip;
      con41T = 3 * cosisq - 1;
      x1mth2T = 1 - cosisq;
      x7thm1T = 7 * cosisq - 1;
    }

    // Long-period periodics.
    const axnl = ep * Math.cos(argpp);
    let temp = 1 / (am * (1 - ep * ep));
    const aynl = ep * Math.sin(argpp) + temp * aycofT;
    const xl = mp + argpp + nodep + temp * xlcofT * axnl;

    // Kepler's equation, in the equinoctial form.
    const u = (xl - nodep) % TWO_PI;
    let eo1 = u, tem5 = 9999.9, sineo1 = 0, coseo1 = 0;
    for (let ktr = 1; Math.abs(tem5) >= 1e-12 && ktr <= 10; ktr++) {
      sineo1 = Math.sin(eo1);
      coseo1 = Math.cos(eo1);
      tem5 = 1 - coseo1 * axnl - sineo1 * aynl;
      tem5 = (u - aynl * coseo1 + axnl * sineo1 - eo1) / tem5;
      if (Math.abs(tem5) >= 0.95) tem5 = tem5 > 0 ? 0.95 : -0.95;
      eo1 += tem5;
    }

    // Short-period periodics.
    const ecose = axnl * coseo1 + aynl * sineo1;
    const esine = axnl * sineo1 - aynl * coseo1;
    const el2 = axnl * axnl + aynl * aynl;
    const pl = am * (1 - el2);
    if (pl < 0) throw new Error(`SGP4: element set ${tle.catalogNumber} has a negative semi-latus rectum at ${t} min`);
    const rl = am * (1 - ecose);
    const rdotl = (Math.sqrt(am) * esine) / rl;
    const rvdotl = Math.sqrt(pl) / rl;
    const betal = Math.sqrt(1 - el2);
    temp = esine / (1 + betal);
    const sinu = (am / rl) * (sineo1 - aynl - axnl * temp);
    const cosu = (am / rl) * (coseo1 - axnl + aynl * temp);
    let su = Math.atan2(sinu, cosu);
    const sin2u = (cosu + cosu) * sinu;
    const cos2u = 1 - 2 * sinu * sinu;
    temp = 1 / pl;
    const tmp1 = 0.5 * J2 * temp;
    const tmp2 = tmp1 * temp;
    const mrt = rl * (1 - 1.5 * tmp2 * betal * con41T) + 0.5 * tmp1 * x1mth2T * cos2u;
    su = su - 0.25 * tmp2 * x7thm1T * sin2u;
    const xnode = nodep + 1.5 * tmp2 * cosip * sin2u;
    const xinc = xincp + 1.5 * tmp2 * cosip * sinip * cos2u;
    const mvt = rdotl - (nm * tmp1 * x1mth2T * sin2u) / XKE;
    const rvdot = rvdotl + (nm * tmp1 * (x1mth2T * cos2u + 1.5 * con41T)) / XKE;
    if (mrt < 1) throw new Error(`SGP4: element set ${tle.catalogNumber} has decayed by ${t} min`);

    const sinsu = Math.sin(su), cossu = Math.cos(su);
    const snod = Math.sin(xnode), cnod = Math.cos(xnode);
    const sini = Math.sin(xinc), cosi = Math.cos(xinc);
    const xmx = -snod * cosi, xmy = cnod * cosi;
    const ux = xmx * sinsu + cnod * cossu, uy = xmy * sinsu + snod * cossu, uz = sini * sinsu;
    const vx = xmx * cossu - cnod * sinsu, vy = xmy * cossu - snod * sinsu, vz = sini * cossu;
    return {
      position: [mrt * ux * RE_KM, mrt * uy * RE_KM, mrt * uz * RE_KM] as [number, number, number],
      velocity: [
        (mvt * ux + rvdot * vx) * VKMPERSEC,
        (mvt * uy + rvdot * vy) * VKMPERSEC,
        (mvt * uz + rvdot * vz) * VKMPERSEC,
      ] as [number, number, number],
    };
  }
  return { tle, propagate };
}

/** A TEME position (km) at a UT1 Julian date, as ECEF (metres): a turn by GMST about the pole. */
export function temeToEcef(teme: readonly [number, number, number], jdUt1: number): Ecef {
  const g = gmst(jdUt1);
  const c = Math.cos(g), s = Math.sin(g);
  return [(c * teme[0] + s * teme[1]) * 1000, (-s * teme[0] + c * teme[1]) * 1000, teme[2] * 1000];
}

/** Where an element set puts its satellite at a unix instant, ECEF metres. UTC is taken as UT1 (under a second). */
export function satelliteEcefAt(prop: Sgp4, ms: number): Ecef {
  const { position } = prop.propagate((ms - prop.tle.epochMs) / 60_000);
  return temeToEcef(position, unixMsToJd(ms));
}
