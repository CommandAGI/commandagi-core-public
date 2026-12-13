// Scalar-field viz (heat / reactant / chemistry) — renders `frame.fields[kind].data` as a smooth
// RAYMARCHED VOLUME.
//
// W3: this replaces the original translucent voxel POINT CLOUD with a Data3DTexture raymarch. Each scalar
// grid is uploaded as a 3-D texture (RedFormat, LinearFilter) and a box mesh is rendered with a custom
// GLSL3 ShaderMaterial that marches the view ray through the box in texture space, samples the volume, maps
// value→(color,opacity) through a temperature transfer function, and accumulates with front-to-back
// over-compositing + early-ray-termination. LinearFilter on the 3-D texture makes the gradient continuous —
// NO visible voxelization. Correct under both perspective and orthographic cameras (per-pixel ray with a
// camera-correct origin/direction). Per-kind lifecycle + dispose are preserved from the cloud version, and
// it still SKIPS any kind carrying a `vec` array (those belong to the EM field-line viz).

import * as THREE from "three";
import { registerSimViz, type SimViz, type SimVizContext } from "./types";

type ScalarField = {
  dims: [number, number, number];
  origin: [number, number, number];
  spacing: [number, number, number];
  data: number[];
};

interface VolumeInstance {
  mesh: THREE.Mesh;
  geometry: THREE.BoxGeometry;
  material: THREE.ShaderMaterial;
  texture: THREE.Data3DTexture;
  buffer: Uint8Array;
  dims: [number, number, number];
}

const VERT = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Front-to-back raymarch. `uOrtho` switches the per-pixel ray between a shared eye point (perspective) and a
// constant view direction (orthographic). The ray-box slab test clamps the near hit to 0 so it stays correct
// when the camera sits inside the volume. Absorption uses exp() so opacity is resolution-independent.
const FRAG = /* glsl */ `
  precision highp float;
  precision highp sampler3D;

  uniform sampler3D uVolume;
  uniform vec3 uBoxMin;
  uniform vec3 uBoxMax;
  uniform vec3 uCameraDir;
  uniform float uOrtho;
  uniform float uSteps;
  uniform float uAbsorb;

  varying vec3 vWorldPos;

  vec3 hue2rgb(float p, float q, float t) {
    if (t < 0.0) t += 1.0;
    if (t > 1.0) t -= 1.0;
    if (t < 1.0 / 6.0) return vec3(p + (q - p) * 6.0 * t);
    if (t < 1.0 / 2.0) return vec3(q);
    if (t < 2.0 / 3.0) return vec3(p + (q - p) * (2.0 / 3.0 - t) * 6.0);
    return vec3(p);
  }

  // Reproduces shading.temperatureColor: hue 270°(violet, cold) → 0°(red, hot), s=0.85, l=0.5.
  vec3 temperatureColor(float v) {
    float h = (1.0 - clamp(v, 0.0, 1.0)) * 270.0 / 360.0;
    float s = 0.85, l = 0.5;
    float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
    float p = 2.0 * l - q;
    return vec3(hue2rgb(p, q, h + 1.0 / 3.0).r, hue2rgb(p, q, h).r, hue2rgb(p, q, h - 1.0 / 3.0).r);
  }

  void main() {
    vec3 rd = uOrtho > 0.5 ? normalize(uCameraDir) : normalize(vWorldPos - cameraPosition);
    // A point on THIS pixel's ray: the eye for perspective; the fragment (back face) walked back for ortho.
    vec3 ro = uOrtho > 0.5 ? (vWorldPos - rd * 1.0e6) : cameraPosition;

    vec3 t0 = (uBoxMin - ro) / rd;
    vec3 t1 = (uBoxMax - ro) / rd;
    vec3 tmin = min(t0, t1);
    vec3 tmax = max(t0, t1);
    float tN = max(max(tmin.x, tmin.y), tmin.z);
    float tF = min(min(tmax.x, tmax.y), tmax.z);
    if (tF <= max(tN, 0.0)) discard;
    tN = max(tN, 0.0);

    vec3 boxSize = uBoxMax - uBoxMin;
    float dt = (tF - tN) / uSteps;
    vec4 acc = vec4(0.0);
    float t = tN + dt * 0.5;
    for (int i = 0; i < 512; i++) {
      if (float(i) >= uSteps) break;
      vec3 p = ro + rd * t;
      vec3 uvw = (p - uBoxMin) / boxSize;
      float v = texture(uVolume, uvw).r;
      // Transfer: cold → transparent, hot → opaque + bright. Smoothstep gates out the near-cold medium so
      // the whole bounding box isn't a haze (mirrors the old cloud's cold-cell threshold).
      float density = smoothstep(0.06, 0.55, v);
      if (density > 0.0) {
        vec3 col = temperatureColor(v) * (0.45 + 0.55 * v);
        float a = 1.0 - exp(-density * uAbsorb * dt);
        acc.rgb += (1.0 - acc.a) * a * col;
        acc.a += (1.0 - acc.a) * a;
        if (acc.a > 0.985) break;
      }
      t += dt;
    }
    if (acc.a < 0.004) discard;
    gl_FragColor = vec4(acc.rgb, acc.a);
  }
`;

class VolumeFieldViz implements SimViz {
  private volumes = new Map<string, VolumeInstance>();
  private dirVec = new THREE.Vector3();

  update(ctx: SimVizContext): void {
    const fields = ctx.frame.fields;
    if (!fields) {
      this.disposeAll();
      return;
    }
    for (const kind of Object.keys(fields)) {
      const vol = fields[kind];
      if (!vol) continue;
      if (vol.vec) {
        // A vector field — owned by the field-line viz; drop any volume we may have built for it.
        this.remove(kind);
        continue;
      }
      this.updateVolume(ctx, kind, vol);
    }
    // Drop volumes whose field kind vanished (or became a vector field) this frame.
    for (const kind of [...this.volumes.keys()])
      if (!fields[kind] || fields[kind]?.vec) this.remove(kind);
  }

  private updateVolume(ctx: SimVizContext, kind: string, vol: ScalarField): void {
    const [nx, ny, nz] = vol.dims;
    const [ox, oy, oz] = vol.origin;
    const [hx, hy, hz] = vol.spacing;
    const data = vol.data;
    const n = nx * ny * nz;

    // Live min/max normalization (as the voxel version did).
    let mn = Infinity;
    let mx = -Infinity;
    for (let i = 0; i < n; i++) {
      const v = data[i] ?? 0;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    const span = mx - mn > 1e-9 ? mx - mn : 1;

    // (Re)build the instance if the grid changed shape.
    let inst = this.volumes.get(kind);
    if (inst && (inst.dims[0] !== nx || inst.dims[1] !== ny || inst.dims[2] !== nz)) {
      this.remove(kind);
      inst = undefined;
    }
    if (!inst) inst = this.create(ctx.group, kind, nx, ny, nz);

    // Pack normalized values into the 3-D texture (Uint8 → LinearFilter works on every WebGL2 device).
    const buf = inst.buffer;
    for (let i = 0; i < n; i++) {
      const t = ((data[i] ?? 0) - mn) / span;
      buf[i] = t <= 0 ? 0 : t >= 1 ? 255 : (t * 255) | 0;
    }
    inst.texture.needsUpdate = true;

    // Box spans the grid with a half-cell pad so world (origin + i·h) lands on texel-center i (smooth align).
    const minX = ox - 0.5 * hx;
    const minY = oy - 0.5 * hy;
    const minZ = oz - 0.5 * hz;
    const extX = nx * hx;
    const extY = ny * hy;
    const extZ = nz * hz;
    inst.mesh.position.set(minX + extX / 2, minY + extY / 2, minZ + extZ / 2);
    inst.mesh.scale.set(extX, extY, extZ);

    const u = inst.material.uniforms;
    (u.uBoxMin!.value as THREE.Vector3).set(minX, minY, minZ);
    (u.uBoxMax!.value as THREE.Vector3).set(minX + extX, minY + extY, minZ + extZ);

    // Camera-correct ray. cameraPosition is a ShaderMaterial built-in (world eye); dir/ortho we feed here.
    const cam = ctx.camera;
    const isOrtho = (cam as THREE.OrthographicCamera).isOrthographicCamera === true;
    cam.getWorldDirection(this.dirVec);
    u.uOrtho!.value = isOrtho ? 1 : 0;
    (u.uCameraDir!.value as THREE.Vector3).copy(this.dirVec);

    // Optical density scaled to the box so a full traversal of hot medium reads near-opaque, at any grid res.
    const maxExt = Math.max(extX, extY, extZ, 1e-3);
    u.uAbsorb!.value = 4.0 / maxExt;
  }

  private create(
    group: THREE.Group,
    kind: string,
    nx: number,
    ny: number,
    nz: number,
  ): VolumeInstance {
    const buffer = new Uint8Array(nx * ny * nz);
    const texture = new THREE.Data3DTexture(buffer, nx, ny, nz);
    texture.format = THREE.RedFormat;
    texture.type = THREE.UnsignedByteType;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.wrapR = THREE.ClampToEdgeWrapping;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;

    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide, // far faces stay visible even when the eye is inside the box
      uniforms: {
        uVolume: { value: texture },
        uBoxMin: { value: new THREE.Vector3() },
        uBoxMax: { value: new THREE.Vector3() },
        uCameraDir: { value: new THREE.Vector3(0, 0, -1) },
        uOrtho: { value: 0 },
        uSteps: { value: 192 },
        uAbsorb: { value: 0.05 },
      },
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    const inst: VolumeInstance = { mesh, geometry, material, texture, buffer, dims: [nx, ny, nz] };
    this.volumes.set(kind, inst);
    group.add(mesh);
    return inst;
  }

  private remove(kind: string): void {
    const inst = this.volumes.get(kind);
    if (!inst) return;
    inst.mesh.parent?.remove(inst.mesh);
    inst.geometry.dispose();
    inst.material.dispose();
    inst.texture.dispose();
    this.volumes.delete(kind);
  }

  private disposeAll(): void {
    for (const kind of [...this.volumes.keys()]) this.remove(kind);
  }

  dispose(): void {
    this.disposeAll();
  }
}

registerSimViz(() => new VolumeFieldViz());
