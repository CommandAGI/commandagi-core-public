/**
 * Dynamic flexible strands for articulated device units (3D printer filament unwinding tangentially from a wound spool,
 * translucent PTFE reverse-Bowden tubes, braided hotend wire looms).
 *
 * Each strand reads the live world-space 4×4 matrices of its start/guide/end link nodes on every frame and updates a
 * smooth Bishop-frame (parallel-transport) circular tube geometry in place — zero per-frame allocations, zero Frenet
 * twist flips, physically continuous elastic bowing as the printhead translates across X and Z.
 */
import * as THREE from "three";
import type { Mat4 } from "./designUnits";

export type Vec3 = [number, number, number];

export interface FlexAnchor {
  node: string;
  at_mm: Vec3;
  tangent?: Vec3;
  stiffness_mm?: number;
}

export interface FlexSpoolStart {
  node: string;
  center_mm: Vec3;
  axis: Vec3;
  radius_mm: number;
  axial_mm?: number;
  axial_wander_mm?: number;
  side?: 1 | -1;
  stiffness_mm?: number;
  /** Optional number of continuous helical wrap-on turns rendered around the outer coil layer ending tangentially at P_tan. */
  wrap_turns?: number;
  /** Helical axial pitch per turn for the wrap-on coils (mm/rev, default 1.76 mm for 1.75 mm filament). */
  wrap_pitch_mm?: number;
  /** Clear half-width between left & right spool flange inner faces (mm), used to keep wrap coils strictly inside flanges. */
  flange_half_width_mm?: number;
  /** Maximum outer surface radius of the underlying wound filament pack (mm) for strict non-penetration clearance checks. */
  pack_outer_radius_mm?: number;
}

export interface FlexGuide {
  node: string;
  at_mm: Vec3;
  slide_axis?: Vec3;
  slide_range_mm?: [number, number];
  follow?: number;
  tangent?: Vec3;
  stiffness_mm?: number;
}

export interface FlexCableDef {
  id: string;
  diameter_mm: number;
  start?: FlexAnchor;
  spool?: FlexSpoolStart;
  guide?: FlexGuide;
  end: FlexAnchor;
  sag_mm?: Vec3;
  rest_length_mm?: number;
  /** Optional parametric sub-range [t0, t1] in [0, 1] (e.g. a translucent PTFE sleeve sheathing part of the filament). */
  span?: [number, number];
  segments?: number;
  radial?: number;
  material?: {
    color?: string;
    roughness?: number;
    metalness?: number;
    clearcoat?: number;
    clearcoatRoughness?: number;
    opacity?: number;
    transmission?: number;
  };
}

export interface SpoolSpinDef {
  node: string;
  /** Material names of GLB primitives that belong to the rotating spool + wound filament. */
  materials: string[];
  center_mm: Vec3;
  axis: Vec3;
  radius_mm: number;
  /** Optional multiplier (+1 or -1) for unwinding rotation direction (default +1). */
  sign?: 1 | -1;
}

const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _t0 = new THREE.Vector3();
const _t1 = new THREE.Vector3();
const _g = new THREE.Vector3();
const _tg = new THREE.Vector3();
const _c = new THREE.Vector3();
const _ax = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
const _u = new THREE.Vector3();
const _v = new THREE.Vector3();
const _v0 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _vg = new THREE.Vector3();
const _m0 = new THREE.Vector3();
const _m1 = new THREE.Vector3();
const _m2 = new THREE.Vector3();
const _m3 = new THREE.Vector3();
const _sag = new THREE.Vector3();
const _prevT = new THREE.Vector3();
const _curT = new THREE.Vector3();
const _norm = new THREE.Vector3();
const _binorm = new THREE.Vector3();
const _rotAxis = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _mat = new THREE.Matrix4();
const _r0 = new THREE.Vector3();
const _tDep = new THREE.Vector3();
const _cBase = new THREE.Vector3();

function transformPoint(m: Mat4, p: Vec3, out: THREE.Vector3): THREE.Vector3 {
  return out.set(
    m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!,
    m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!,
    m[2]! * p[0] + m[6]! * p[1] + m[10]! * p[2] + m[14]!,
  );
}

function transformDir(m: Mat4, d: Vec3, out: THREE.Vector3): THREE.Vector3 {
  out.set(
    m[0]! * d[0] + m[4]! * d[1] + m[8]! * d[2],
    m[1]! * d[0] + m[5]! * d[1] + m[9]! * d[2],
    m[2]! * d[0] + m[6]! * d[1] + m[10]! * d[2],
  );
  return out.lengthSq() > 1e-12 ? out.normalize() : out.set(0, 0, 1);
}

/** Cubic Hermite interpolation between p0 (tangent t0) and p1 (tangent t1) at u ∈ [0, 1]. */
function evalHermite(
  p0: THREE.Vector3,
  t0: THREE.Vector3,
  p1: THREE.Vector3,
  t1: THREE.Vector3,
  u: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const u2 = u * u, u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;
  return out.set(
    h00 * p0.x + h10 * t0.x + h01 * p1.x + h11 * t1.x,
    h00 * p0.y + h10 * t0.y + h01 * p1.y + h11 * t1.y,
    h00 * p0.z + h10 * t0.z + h01 * p1.z + h11 * t1.z,
  );
}

function buildMaterial(m?: FlexCableDef["material"]): THREE.MeshPhysicalMaterial {
  const opacity = m?.opacity ?? 1;
  const translucent = opacity < 0.99 || (m?.transmission ?? 0) > 0.01;
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(m?.color ?? "#e2551f"),
    metalness: m?.metalness ?? 0,
    roughness: m?.roughness ?? 0.3,
    clearcoat: m?.clearcoat ?? 0.35,
    clearcoatRoughness: m?.clearcoatRoughness ?? 0.24,
    transparent: translucent,
    opacity: translucent ? Math.max(0.14, opacity) : 1,
    depthWrite: !translucent || opacity >= 0.75,
    side: THREE.FrontSide,
  });
}

class FlexStrand {
  readonly mesh: THREE.Mesh;
  readonly wrapSegs: number;
  readonly freeSegs: number;
  private readonly totalSegs: number;
  private readonly rad: number;
  readonly samples: THREE.Vector3[];
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshPhysicalMaterial;

  constructor(readonly def: FlexCableDef) {
    const wantsWrap = !!(def.spool?.wrap_turns && def.spool.wrap_turns > 0 && (!def.span || def.span[0] <= 1e-4));
    this.wrapSegs = wantsWrap ? Math.max(64, Math.ceil(def.spool!.wrap_turns! * 76)) : 0;
    this.freeSegs = Math.max(8, def.segments ?? 52);
    this.totalSegs = this.wrapSegs + this.freeSegs;
    this.rad = Math.max(6, def.radial ?? 12);
    this.samples = Array.from({ length: this.totalSegs + 1 }, () => new THREE.Vector3());
    const ringVerts = this.rad + 1;
    const vertCount = (this.totalSegs + 1) * ringVerts;
    this.positions = new Float32Array(vertCount * 3);
    this.normals = new Float32Array(vertCount * 3);
    const indices = vertCount > 65535
      ? new Uint32Array(this.totalSegs * this.rad * 6)
      : new Uint16Array(this.totalSegs * this.rad * 6);
    let idx = 0;
    for (let i = 0; i < this.totalSegs; i++) {
      const a0 = i * ringVerts, b0 = (i + 1) * ringVerts;
      for (let j = 0; j < this.rad; j++) {
        const a = a0 + j, b = b0 + j, c = b0 + j + 1, d = a0 + j + 1;
        indices[idx++] = a;
        indices[idx++] = b;
        indices[idx++] = d;
        indices[idx++] = d;
        indices[idx++] = b;
        indices[idx++] = c;
      }
    }
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute("normal", new THREE.BufferAttribute(this.normals, 3));
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.material = buildMaterial(def.material);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = `flex:${def.id}`;
    this.mesh.castShadow = !this.material.transparent || this.material.opacity > 0.6;
    this.mesh.receiveShadow = true;
    this.mesh.raycast = () => {};
    if (this.material.transparent) this.mesh.renderOrder = 1;
  }

  /** Recompute spline centerline & circular cross-section vertices in place from live link matrices and extruded length. */
  update(matrices: ReadonlyMap<string, Mat4>, base: Mat4, fedMm: number): void {
    const def = this.def;
    const mEnd = matrices.get(def.end.node) ?? base;
    transformPoint(mEnd, def.end.at_mm, _p1);
    if (def.end.tangent) transformDir(mEnd, def.end.tangent, _t1);
    else _t1.set(0, 0, -1);

    // Optional intermediate sliding guide point (e.g. slotted top-bar filament guide)
    let hasGuide = false;
    if (def.guide) {
      hasGuide = true;
      const mG = matrices.get(def.guide.node) ?? base;
      transformPoint(mG, def.guide.at_mm, _g);
      if (def.guide.slide_axis && def.guide.slide_range_mm) {
        transformDir(mG, def.guide.slide_axis, _u);
        const follow = def.guide.follow ?? 0.55;
        const proj = _tmp.subVectors(_p1, _g).dot(_u) * follow;
        const [lo, hi] = def.guide.slide_range_mm;
        _g.addScaledVector(_u, Math.max(lo, Math.min(hi, proj)));
      }
    }

    // Start point: either exact live tangent point off a wound spool, or fixed link anchor
    let spoolActive = false;
    let spoolR = 0;
    let spoolAxial = 0;
    if (def.spool) {
      const sp = def.spool;
      spoolActive = true;
      spoolR = sp.radius_mm;
      const mS = matrices.get(sp.node) ?? base;
      transformPoint(mS, sp.center_mm, _cBase);
      transformDir(mS, sp.axis, _ax);
      // Natural slow axial traverse across spool width as filament unwinds (1.76 mm per revolution)
      const turns = fedMm / Math.max(1, 2 * Math.PI * sp.radius_mm);
      const wander = sp.axial_wander_mm ?? 0;
      const halfW = sp.flange_half_width_mm ? sp.flange_half_width_mm - def.diameter_mm * 0.5 - 1.0 : Infinity;
      spoolAxial = Math.max(-halfW, Math.min(halfW, (sp.axial_mm ?? 0) + (wander ? Math.sin(turns * 1.4) * wander : 0)));
      _c.copy(_cBase).addScaledVector(_ax, spoolAxial);
      // Aim tangent computation toward guide (or toward a slightly elevated point above end)
      const aim = hasGuide ? _g : _p1;
      _tmp.subVectors(aim, _c);
      const axComp = _tmp.dot(_ax);
      _u.copy(_tmp).addScaledVector(_ax, -axComp);
      const dist = _u.length();
      const R = sp.radius_mm;
      if (dist > R + 0.5) {
        _u.divideScalar(dist);
        _v.crossVectors(_ax, _u).normalize();
        const cosA = R / dist;
        const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
        const side = sp.side ?? 1;
        // Unit radial vector at exact tangent point and unit circumferential departure tangent
        _r0.copy(_u).multiplyScalar(cosA).addScaledVector(_v, side * sinA);
        _tDep.copy(_u).multiplyScalar(sinA).addScaledVector(_v, -side * cosA).normalize();
        // Exact tangent point on outer coil circle
        _p0.copy(_c).addScaledVector(_r0, R);
        // Exact departure tangent vector from spool surface toward aim point
        _t0.subVectors(aim, _p0).normalize();
      } else {
        _r0.set(0, -1, 0);
        _tDep.set(0, 0, -1);
        _p0.copy(_c).addScaledVector(_r0, R);
        _t0.set(0, 0, -1);
      }

      // If wrap_turns > 0, prepend a true 3D helical wrap-on lead-in riding flush on the outermost coil layer,
      // arriving at _p0 (index = wrapSegs) with exact C1 tangent continuity (zero blunt end or wall protrusion!).
      if (this.wrapSegs > 0) {
        const pitch = sp.wrap_pitch_mm ?? 1.76;
        const maxPhi = sp.wrap_turns! * 2 * Math.PI;
        const t0Ax = _t0.dot(_ax);
        const t0Circ = Math.max(1e-4, Math.sqrt(Math.max(0, 1 - t0Ax * t0Ax)));
        // Exact axial slope per radian at phi = 0 so wrap-on tangent matches _t0 to 0.000 deg!
        const dAxDPhi0 = -(R * t0Ax) / t0Circ;
        // Nominal helical wind direction away from departure point (stays cleanly inside flanges!)
        const pitchDir = spoolAxial > 0 ? -1 : 1;
        const dAxDPhiNom = (pitchDir * pitch) / (2 * Math.PI);
        const axMin = -halfW;
        const axMax = halfW;
        for (let i = 0; i < this.wrapSegs; i++) {
          const frac = i / this.wrapSegs; // 0 = far back tail, 1 = tangent point _p0
          const phi = (1 - frac) * maxPhi;
          // Smoothly blend axial slope from exact departure tangent at phi=0 to nominal helical pitch for phi > 0.6 rad
          const blend = 1 - Math.exp(-phi * 2.2);
          const axDelta = phi * (dAxDPhi0 * (1 - blend) + dAxDPhiNom * blend);
          const axClamped = Math.max(axMin, Math.min(axMax, spoolAxial + axDelta));
          // Gently tuck ONLY the very far back tail (final 12% of wrap, hidden behind spool) flush into the coil groove
          const tailTuck = frac < 0.08 ? (1 - frac / 0.08) * (1 - frac / 0.08) * 0.55 : 0;
          const rHere = R - tailTuck;
          const cp = Math.cos(phi), sphi = Math.sin(phi);
          const out = this.samples[i]!;
          out.copy(_cBase)
            .addScaledVector(_ax, axClamped)
            .addScaledVector(_r0, rHere * cp)
            .addScaledVector(_tDep, -rHere * sphi);
        }
      }
    } else if (def.start) {
      const mS = matrices.get(def.start.node) ?? base;
      transformPoint(mS, def.start.at_mm, _p0);
      if (def.start.tangent) transformDir(mS, def.start.tangent, _t0);
      else _t0.subVectors(_p1, _p0).normalize();
    } else {
      return;
    }

    // Compute natural elastic bowing when endpoints are closer than rest_length_mm
    const spanT0 = def.span ? Math.max(0, Math.min(1, def.span[0])) : 0;
    const spanT1 = def.span ? Math.max(spanT0 + 1e-4, Math.min(1, def.span[1])) : 1;
    const n = this.freeSegs;
    const baseIdx = this.wrapSegs;

    if (hasGuide) {
      // Exact C2-continuous minimum-bending-energy clamped cubic spline through [p0, g, p1]
      // parameterized by chord arc length (h0 = |g - p0|, h1 = |p1 - g|).
      // Zero derivative or curvature discontinuity at _g, exact spool departure tangent _t0,
      // and exact extruder entry tangent _t1!
      const h0 = Math.max(1e-3, _p0.distanceTo(_g));
      const h1 = Math.max(1e-3, _g.distanceTo(_p1));
      const chord = h0 + h1;
      const split = h0 / chord;

      const totalRest = def.rest_length_mm ?? 0;
      const slack = Math.max(0, totalRest - chord);
      const slackRatio = slack / Math.max(200, chord);
      // Gentle arc-length velocity scale on lower span for natural reverse-Bowden arch when slack > 0
      const k0 = 1.0;
      const k2 = 1.0 + Math.min(0.28, slackRatio * 0.75);
      _v0.copy(_t0).multiplyScalar(k0);
      _v2.copy(_t1).multiplyScalar(k2);

      if (def.guide!.tangent) {
        // Explicit guide axis: match arc-length velocity on both sides for exact C1 continuity (zero kink)
        transformDir(matrices.get(def.guide!.node) ?? base, def.guide!.tangent, _tg);
        _vg.copy(_tg);
      } else {
        // Closed-form Holladay C2 clamped cubic spline velocity at the intermediate guide _g:
        //   2 * (1/h0 + 1/h1) * vg = 3*(g - p0)/h0^2 + 3*(p1 - g)/h1^2 - v0/h0 - v2/h1
        const inv0 = 1 / h0;
        const inv1 = 1 / h1;
        const denom = 2 * (inv0 + inv1);
        _tmp.subVectors(_g, _p0).multiplyScalar(3 * inv0 * inv0);
        _tmp2.subVectors(_p1, _g).multiplyScalar(3 * inv1 * inv1);
        _vg
          .copy(_tmp)
          .add(_tmp2)
          .addScaledVector(_v0, -inv0)
          .addScaledVector(_v2, -inv1)
          .divideScalar(denom);
      }

      // Scale arc-length velocities to unit-parameter Hermite tangents for each segment.
      // Guarantee strict non-penetration of the spool cylinder (d^2(r^2)/du^2 >= 0 at u=0+):
      // on a taut filament leaving a spool tangentially, if the lower-span pull makes _r0·_vg > 0.42*h0/R,
      // gently clamp upper-segment inward bow scale while preserving exact tangent direction at _g!
      let m1Scale = h0;
      if (spoolActive && spoolR > 0) {
        const radPull = _r0.dot(_vg);
        const maxPull = (0.42 * h0) / spoolR;
        if (radPull > maxPull) m1Scale = h0 * (maxPull / radPull);
      }
      _m0.copy(_v0).multiplyScalar(h0);
      _m1.copy(_vg).multiplyScalar(m1Scale);
      _m2.copy(_vg).multiplyScalar(h1);
      _m3.copy(_v2).multiplyScalar(h1);

      // Optional gentle elastic arch/sag on lower guide->end span using C2-clamped sextic bell:
      //   w(u) = 64 * u^3 * (1 - u)^3  =>  w(0)=w'(0)=w''(0)=0 and w(1)=w'(1)=w''(1)=0!
      // Preserves exact C2 continuity at _g AND exact vertical entry tangent at _p1.
      const mRef = matrices.get(def.guide!.node) ?? base;
      const baseSagMag = def.sag_mm ? Math.hypot(...def.sag_mm) : 0;
      if (baseSagMag > 1e-6) transformDir(mRef, def.sag_mm!, _sag);
      else _sag.set(0, -1, 0.35).normalize();
      const bow = slack > 0 ? Math.sqrt(slack * Math.max(20, h1)) * 0.25 : 0;
      const sagAmp = baseSagMag > 1e-6 || bow > 1e-6 ? Math.min(h1 * 0.055, baseSagMag * 0.45 + bow * 0.22) : 0;

      for (let i = 0; i <= n; i++) {
        const uGlobal = spanT0 + (spanT1 - spanT0) * (i / n);
        const out = this.samples[baseIdx + i]!;
        if (uGlobal <= split) {
          const u = split > 1e-4 ? uGlobal / split : 0;
          evalHermite(_p0, _m0, _g, _m1, u, out);
        } else {
          const u = 1 - split > 1e-4 ? (uGlobal - split) / (1 - split) : 1;
          evalHermite(_g, _m2, _p1, _m3, u, out);
          if (sagAmp > 0) {
            const u1 = 1 - u;
            const w = 64 * u * u * u * u1 * u1 * u1;
            out.addScaledVector(_sag, w * sagAmp);
          }
        }
      }
    } else {
      // Single continuous elastic Hermite span with C1-clamped quartic slack bowing
      // (bell = 16 * u^2 * (1 - u)^2 has bell'(0) = bell'(1) = 0, preserving exact endpoint tangents)
      const dist = _p0.distanceTo(_p1);
      const slack = Math.max(0, (def.rest_length_mm ?? 0) - dist);
      const bow = slack > 0 ? Math.sqrt(slack * Math.max(20, dist)) * 0.58 : 0;
      const s0 = (def.spool?.stiffness_mm ?? def.start?.stiffness_mm ?? dist * 0.55) + bow * 0.5;
      const s1 = (def.end.stiffness_mm ?? dist * 0.6) + bow * 0.5;
      const mRef = matrices.get(def.spool?.node ?? def.start?.node ?? "") ?? base;
      if (def.sag_mm) transformDir(mRef, def.sag_mm, _sag);
      else _sag.set(0, -1, 0.3).normalize();
      const baseSagMag = def.sag_mm ? Math.hypot(...def.sag_mm) : 0;
      const sagAmp = baseSagMag + bow * 0.65;

      _m0.copy(_t0).multiplyScalar(s0);
      _m1.copy(_t1).multiplyScalar(s1);
      for (let i = 0; i <= n; i++) {
        const u = spanT0 + (spanT1 - spanT0) * (i / n);
        const out = this.samples[baseIdx + i]!;
        evalHermite(_p0, _m0, _p1, _m1, u, out);
        const u1 = 1 - u;
        const bell = 16 * u * u * u1 * u1;
        out.addScaledVector(_sag, bell * sagAmp);
      }
    }

    // Hard physical safety invariant: NO point on the free feed strand may EVER penetrate inside the spool's outer coil radius!
    if (spoolActive && spoolR > 0) {
      for (let i = baseIdx; i <= this.totalSegs; i++) {
        const pt = this.samples[i]!;
        _tmp.subVectors(pt, _cBase);
        const axP = _tmp.dot(_ax);
        _tmp2.copy(_tmp).addScaledVector(_ax, -axP);
        const r = _tmp2.length();
        if (r < spoolR && r > 1e-6) {
          pt.addScaledVector(_tmp2, (spoolR - r) / r);
        }
      }
    }

    // Sweep circular cross-section using parallel-transport (Bishop) frames: smooth normals, zero twist flips!
    const radius = def.diameter_mm * 0.5;
    const ringVerts = this.rad + 1;
    const total = this.totalSegs;

    _prevT.subVectors(this.samples[1]!, this.samples[0]!).normalize();
    if (_prevT.lengthSq() < 1e-8) _prevT.set(0, 0, 1);
    const ref = Math.abs(_prevT.x) < 0.85 ? _tmp.set(1, 0, 0) : _tmp.set(0, 1, 0);
    _norm.crossVectors(_prevT, ref).normalize();
    _binorm.crossVectors(_prevT, _norm).normalize();

    for (let i = 0; i <= total; i++) {
      const p = this.samples[i]!;
      if (i === 0) {
        _curT.copy(_prevT);
      } else if (i === total) {
        _curT.subVectors(this.samples[total]!, this.samples[total - 1]!).normalize();
      } else {
        _curT.subVectors(this.samples[i + 1]!, this.samples[i - 1]!).normalize();
      }
      if (_curT.lengthSq() < 1e-8) _curT.copy(_prevT);

      if (i > 0) {
        const dot = Math.max(-1, Math.min(1, _prevT.dot(_curT)));
        if (dot < 0.999999) {
          _rotAxis.crossVectors(_prevT, _curT);
          if (_rotAxis.lengthSq() > 1e-12) {
            _rotAxis.normalize();
            _quat.setFromAxisAngle(_rotAxis, Math.acos(dot));
            _norm.applyQuaternion(_quat).normalize();
          }
        }
        _binorm.crossVectors(_curT, _norm).normalize();
        _norm.crossVectors(_binorm, _curT).normalize();
        _prevT.copy(_curT);
      }

      const row = i * ringVerts;
      for (let j = 0; j <= this.rad; j++) {
        const ang = (j / this.rad) * Math.PI * 2;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const nx = _norm.x * ca + _binorm.x * sa;
        const ny = _norm.y * ca + _binorm.y * sa;
        const nz = _norm.z * ca + _binorm.z * sa;
        const k = (row + j) * 3;
        this.normals[k] = nx;
        this.normals[k + 1] = ny;
        this.normals[k + 2] = nz;
        this.positions[k] = p.x + nx * radius;
        this.positions[k + 1] = p.y + ny * radius;
        this.positions[k + 2] = p.z + nz * radius;
      }
    }

    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.normal as THREE.BufferAttribute).needsUpdate = true;
    this.geometry.computeBoundingSphere();
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

export interface SpoolClearanceReport {
  ok: boolean;
  wrapSegs: number;
  freeSegs: number;
  minFreeRadiusMm: number;
  minPackSurfaceClearanceMm: number;
  minFlangeClearanceMm: number;
  maxTurnDeg: number;
  tangentDot: number;
  violations: string[];
}

export class FlexGroup {
  readonly group = new THREE.Group();
  private readonly strands: FlexStrand[];

  constructor(defs: readonly FlexCableDef[]) {
    this.group.name = "flex cables";
    this.strands = defs.map((d) => new FlexStrand(d));
    for (const s of this.strands) this.group.add(s.mesh);
  }

  update(matrices: ReadonlyMap<string, Mat4>, base: Mat4, fedMm = 0): void {
    for (const s of this.strands) s.update(matrices, base, fedMm);
  }

  /**
   * Automated geometric intersection & clearance check for a spool-fed strand:
   * verifies every sample on the free feed strand satisfies r >= R_outer - 0.0001, never penetrates the inner
   * wound pack (r - r_fil >= pack_outer_radius_mm - 0.0001), never clips either spool flange wall, and maintains
   * C1/C2 smoothness across the tangent departure and guide roller.
   */
  verifySpoolClearance(
    id: string,
    opts: { flangeRadiusMm?: number; flangeInnerHalfWidthMm?: number; packOuterRadiusMm?: number } = {},
  ): SpoolClearanceReport {
    const strand = this.strands.find((s) => s.def.id === id);
    if (!strand || !strand.def.spool) {
      return {
        ok: false,
        wrapSegs: 0,
        freeSegs: 0,
        minFreeRadiusMm: 0,
        minPackSurfaceClearanceMm: -Infinity,
        minFlangeClearanceMm: -Infinity,
        maxTurnDeg: 180,
        tangentDot: 1,
        violations: [`strand ${id} not found or has no spool`],
      };
    }
    const sp = strand.def.spool;
    const c = new THREE.Vector3(...sp.center_mm);
    const ax = new THREE.Vector3(...sp.axis).normalize();
    const rOuter = sp.radius_mm;
    const rFil = strand.def.diameter_mm * 0.5;
    const packOuter = opts.packOuterRadiusMm ?? sp.pack_outer_radius_mm ?? (rOuter - rFil);
    const flangeR = opts.flangeRadiusMm ?? 98.0;
    const flangeHalfW = opts.flangeInnerHalfWidthMm ?? sp.flange_half_width_mm ?? 27.4;

    const pts = strand.samples;
    const violations: string[] = [];
    let minFreeRadiusMm = Infinity;
    let minPackSurfaceClearanceMm = Infinity;
    let minFlangeClearanceMm = Infinity;
    let maxTurnDeg = 0;

    // Check free feed strand (i >= wrapSegs): MUST satisfy r >= rOuter - 0.0001 and zero coil-pack penetration!
    const tmp = new THREE.Vector3();
    for (let i = strand.wrapSegs; i < pts.length; i++) {
      tmp.subVectors(pts[i]!, c);
      const axCoord = tmp.dot(ax);
      tmp.addScaledVector(ax, -axCoord);
      const r = tmp.length();
      minFreeRadiusMm = Math.min(minFreeRadiusMm, r);
      const packClr = r - rFil - packOuter;
      minPackSurfaceClearanceMm = Math.min(minPackSurfaceClearanceMm, packClr);
      if (r < rOuter - 0.0001) {
        violations.push(`free sample ${i - strand.wrapSegs} penetrated spool radius: r=${r.toFixed(4)} < ${rOuter}`);
      }
      if (packClr < -0.0001) {
        violations.push(`free sample ${i - strand.wrapSegs} intersected wound pack: clearance=${packClr.toFixed(4)} mm`);
      }
      if (r <= flangeR + rFil) {
        const flClr = flangeHalfW - (Math.abs(axCoord) + rFil);
        minFlangeClearanceMm = Math.min(minFlangeClearanceMm, flClr);
        if (flClr < -0.0001) {
          violations.push(`free sample ${i - strand.wrapSegs} clipped spool flange: clearance=${flClr.toFixed(4)} mm`);
        }
      }
    }

    // Check wrap-on turns stay strictly inside both spool flanges
    for (let i = 0; i < strand.wrapSegs; i++) {
      tmp.subVectors(pts[i]!, c);
      const axCoord = tmp.dot(ax);
      const flClr = flangeHalfW - (Math.abs(axCoord) + rFil);
      minFlangeClearanceMm = Math.min(minFlangeClearanceMm, flClr);
      if (flClr < -0.0001) {
        violations.push(`wrap sample ${i} clipped spool flange: clearance=${flClr.toFixed(4)} mm`);
      }
    }

    // Check C1/C2 smoothness across entire strand (wrap + tangent departure + guide + extruder)
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (let i = 1; i < pts.length - 1; i++) {
      a.subVectors(pts[i]!, pts[i - 1]!).normalize();
      b.subVectors(pts[i + 1]!, pts[i]!).normalize();
      const deg = (Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * 180) / Math.PI;
      maxTurnDeg = Math.max(maxTurnDeg, deg);
    }

    // Tangential departure check at i = wrapSegs
    const pTan = pts[strand.wrapSegs]!;
    const pNext = pts[strand.wrapSegs + 1]!;
    a.subVectors(pNext, pTan).normalize();
    tmp.subVectors(pTan, c);
    tmp.addScaledVector(ax, -tmp.dot(ax)).normalize();
    const tangentDot = Math.abs(a.dot(tmp));
    if (tangentDot > 0.03) {
      violations.push(`non-tangential spool departure: |dot|=${tangentDot.toFixed(4)}`);
    }

    return {
      ok: violations.length === 0,
      wrapSegs: strand.wrapSegs,
      freeSegs: strand.freeSegs,
      minFreeRadiusMm,
      minPackSurfaceClearanceMm,
      minFlangeClearanceMm,
      maxTurnDeg,
      tangentDot,
      violations,
    };
  }

  dispose(): void {
    for (const s of this.strands) s.dispose();
    this.group.clear();
  }
}

/**
 * Compute a local spin matrix around (center_mm, axis) by `angleRad` in a node's frame, composed with the node's
 * world matrix `nodeMat`, writing into `out`. Used to rotate a printer's wound filament spool in lockstep with extrusion.
 */
export function spoolSpinMatrix(nodeMat: Mat4, spin: SpoolSpinDef, fedMm: number, out: THREE.Matrix4): THREE.Matrix4 {
  _mat.fromArray(nodeMat);
  if (!fedMm || !(spin.radius_mm > 0)) return out.copy(_mat);
  const angle = (spin.sign ?? 1) * (fedMm / spin.radius_mm);
  _ax.set(spin.axis[0], spin.axis[1], spin.axis[2]).normalize();
  const [cx, cy, cz] = spin.center_mm;
  const t1 = new THREE.Matrix4().makeTranslation(cx, cy, cz);
  const r = new THREE.Matrix4().makeRotationAxis(_ax, angle);
  const t0 = new THREE.Matrix4().makeTranslation(-cx, -cy, -cz);
  return out.copy(_mat).multiply(t1).multiply(r).multiply(t0);
}
