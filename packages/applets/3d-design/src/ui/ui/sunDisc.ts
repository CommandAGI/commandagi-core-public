/**
 * THE SUN'S DISC (docs/worlds-and-runs.md § the sky: the sun's disc). The sky picture is the air's light; the sun
 * itself was not in it, and a sunset had a bright sky with no sun.
 *
 * - **The disc**: 0.2666° in radius at 1 AU (the IAU's nominal solar radius over the astronomical unit), its radiance
 *   the beam's irradiance at the eye (what the scene's directional light carries, after the air) over the disc's
 *   solid angle, darker toward the limb (I(μ) = 1 − u(1 − μ), u = 0.6 in visible light: Allen's Astrophysical
 *   Quantities), normalised so that the disc sends the beam. It is far over the exposure at every hour: it is drawn
 *   white, or the beam's colour at the horizon where the air has dimmed it by a million.
 * - **The aureole**: the glow round the sun. The sky's model scatters by one lobe (Cornette and Shanks, g 0.76), which
 *   is 1.2 times brighter at the sun than 6° from it, and its picture's pixels are 2.8° wide: neither holds the
 *   bright ring a hazy sun has. Large particles scatter far more forward than one g says, so a share of the aerosol
 *   (`AUREOLE_SHARE`) is given a narrow Henyey–Greenstein lobe (`AUREOLE_G`), and what of it is brighter than its
 *   value `AUREOLE_DEG` from the sun is added here: L(γ) = E · (1 − e^−τ) · share · (P(γ) − P(γ₀)), E the beam at
 *   the eye, τ the aerosol's scattering optical depth toward the sun (3d-core atmosphere.ts). SYNTHETIC, set by eye
 *   against the frames (a quarter of the aerosol in a lobe of g 0.93 drew a white ball 13° wide): the share and the
 *   lobe are a rule, not the hour's size distribution.
 *
 * Drawn after the sky, the stars and the moon and before the ground with no depth test, as the moon is: the ground, a
 * tower and a cloud cover it. No refraction: the disc is not flattened at the horizon.
 */
import * as THREE from "three";
import { columnsToTop, type Atmosphere } from "@commandagi/3d-core/atmosphere";

/** The sun's angular radius at 1 AU (rad). */
export const SUN_RADIUS_RAD = 695_700 / 149_597_870.7;
/** Limb darkening in visible light. */
export const LIMB_U = 0.6;
/** The aureole is drawn out to this angle from the sun (degrees). */
export const AUREOLE_DEG = 8;
/** The share of the aerosol's scattering in the narrow forward lobe, and the lobe's asymmetry (synthetic). */
export const AUREOLE_SHARE = 0.03;
export const AUREOLE_G = 0.98;

/** Henyey and Greenstein's phase function (1/sr) at the cosine of the scattering angle. */
export function forwardLobe(cos: number, g = AUREOLE_G): number {
  const g2 = g * g;
  return (1 - g2) / (4 * Math.PI * (1 + g2 - 2 * g * cos) ** 1.5);
}

/** The disc's radiance at its centre over the beam's irradiance (1/sr): limb-darkened, the whole disc sends the beam. */
export function discCentreOverBeam(): number {
  return 1 / (Math.PI * SUN_RADIUS_RAD * SUN_RADIUS_RAD * (1 - LIMB_U / 3));
}

/** The aerosol's scattering optical depth from the eye toward the sun at 550 nm (0 where the ground is in the way). */
export function aerosolTowardSun(atm: Atmosphere, eyeAltM: number, sunUp: number): number {
  const out = new Float64Array(3);
  if (!columnsToTop(atm, eyeAltM, sunUp, out)) return 0;
  let band = 0;
  for (let b = 1; b < atm.bands; b++) if (Math.abs(atm.nm[b]! - 550) < Math.abs(atm.nm[band]! - 550)) band = b;
  return atm.betaMs[band]! * out[1]!;
}

const VERTEX = /* glsl */ `
uniform vec3 sunDir;
uniform vec3 sunE1;
uniform vec3 sunE2;
uniform float sunReach;
uniform float skyRadius;
varying vec2 vAt;
void main() {
  vAt = position.xy * sunReach;
  vec3 at = sunDir + sunE1 * vAt.x + sunE2 * vAt.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + at * skyRadius, 1.0);
  gl_Position.z = 0.0;
}`;
const FRAGMENT = /* glsl */ `
#include <common>
uniform vec3 sunDisc;
uniform vec3 sunAureole;
uniform float sunSize;
varying vec2 vAt;
float lobe(float c) { return ${((1 - AUREOLE_G * AUREOLE_G) / (4 * Math.PI)).toFixed(6)} / pow(max(1e-6, ${(1 + AUREOLE_G * AUREOLE_G).toFixed(4)} - ${(2 * AUREOLE_G).toFixed(4)} * c), 1.5); }
void main() {
  // The angle from the sun's centre: the quad is on the plane square to the sun's direction, one unit away.
  float t = length(vAt), gamma = atan(t);
  vec3 L = sunAureole * max(0.0, lobe(cos(gamma)) - ${forwardLobe(Math.cos((AUREOLE_DEG * Math.PI) / 180)).toFixed(6)});
  // The disc's edge over one pixel.
  float edge = fwidth(t) + 1e-7;
  float q = 1.0 - (t * t) / (sunSize * sunSize);
  if (q > -2.0 * edge / sunSize) L += sunDisc * (1.0 - ${LIMB_U.toFixed(2)} * (1.0 - sqrt(max(q, 0.0)))) * smoothstep(sunSize + edge, sunSize - edge, t);
  gl_FragColor = vec4(L, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class SunDisc {
  readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private statsNow: Record<string, unknown> = { drawn: false };

  constructor(private readonly unit: number) {
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        sunDir: { value: new THREE.Vector3(0, 0, 1) },
        sunE1: { value: new THREE.Vector3(1, 0, 0) },
        sunE2: { value: new THREE.Vector3(0, 1, 0) },
        sunReach: { value: Math.tan((AUREOLE_DEG * Math.PI) / 180) },
        sunSize: { value: Math.tan(SUN_RADIUS_RAD) },
        skyRadius: { value: 1 },
        sunDisc: { value: new THREE.Vector3() },
        sunAureole: { value: new THREE.Vector3() },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      blending: THREE.AdditiveBlending,
      // The quad's own front faces away from the eye (its axes are the sun's direction's): both sides are drawn.
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: false,
      toneMapped: true,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.name = "the sun's disc";
  }

  /** The sun toward `sunEnu`, its beam at the eye (irradiance, linear sRGB, lux) and the air it came through. */
  place(sunEnu: readonly number[], beam: readonly number[], atm: Atmosphere, eyeAltM: number): void {
    const u = this.material.uniforms;
    const d = new THREE.Vector3(sunEnu[0]!, sunEnu[1]!, sunEnu[2]!).normalize();
    const e1 = new THREE.Vector3(-d.y, d.x, 0);
    if (e1.lengthSq() < 1e-12) e1.set(1, 0, 0);
    e1.normalize();
    (u.sunDir!.value as THREE.Vector3).copy(d);
    (u.sunE1!.value as THREE.Vector3).copy(e1);
    (u.sunE2!.value as THREE.Vector3).crossVectors(d, e1);
    // The share of the beam's light that is scattered on the way, 1 − exp(−τ): single scattering's τ is past all the
    // light there is once the sun is low (τ 2.7 at 1°).
    const depth = aerosolTowardSun(atm, eyeAltM, d.z);
    const peak = Math.max(...beam), k = discCentreOverBeam() * this.unit, tau = (1 - Math.exp(-depth)) * AUREOLE_SHARE;
    (u.sunDisc!.value as THREE.Vector3).set(beam[0]! * k, beam[1]! * k, beam[2]! * k);
    (u.sunAureole!.value as THREE.Vector3).set(beam[0]! * tau * this.unit, beam[1]! * tau * this.unit, beam[2]! * tau * this.unit);
    // Under the horizon's dip the ground is in the way (the beam is none): nothing to draw.
    this.mesh.visible = peak > 0;
    this.statsNow = peak > 0
      ? { drawn: true, radiusDeg: Math.round(((SUN_RADIUS_RAD * 180) / Math.PI) * 10_000) / 10_000, centreCdM2: Number((0.2126 * beam[0]! + 0.7152 * beam[1]! + 0.0722 * beam[2]!).toPrecision(3)) * Number(discCentreOverBeam().toPrecision(4)), limbDarkening: LIMB_U, aureole: { toDeg: AUREOLE_DEG, aerosolScatteringDepthTowardSun: Number(depth.toPrecision(3)), rule: `${AUREOLE_SHARE} of the aerosol in a forward lobe of g ${AUREOLE_G}, single scattering (synthetic)` } }
      : { drawn: false, why: "the sun's beam does not reach the eye (it is under the horizon)" };
  }

  /** Once a frame: the sky's radius (the camera's). */
  frame(camera: THREE.PerspectiveCamera): void {
    this.material.uniforms.skyRadius!.value = camera.far * 0.85;
  }

  stats(): Record<string, unknown> {
    return this.statsNow;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
