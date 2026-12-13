// Granular-particle viz (sand) — renders each particle body's live positions (frame.points[featureId] for
// every featureId in ctx.particleIds) as LIT, SIZE-ATTENUATED SPHERE IMPOSTERS.
//
// APPROACH: a GPU point-sprite sphere imposter (a THREE.ShaderMaterial on THREE.Points), not real geometry.
// The vertex shader sets a perspective-correct gl_PointSize (grains shrink with distance; constant screen
// size under an orthographic camera). The fragment shader draws a lit sphere INSIDE each sprite: it
// reconstructs the sphere normal from gl_PointCoord, discards fragments outside the disc, shades with a
// simple diffuse + ambient + a hint of specular from a scene light, and writes gl_FragDepth so nearer
// grains correctly occlude farther ones between sprites. Sand color ~#b08050. This scales to the 20k
// particle cap far more cheaply than an InstancedMesh of icospheres (one vertex + one sprite per grain), so
// the imposter is the chosen path.
//
// Per-body lifecycle (unchanged from the flat-dot stub): build/refresh/remove keyed by featureId, rebuild on
// a count change, dispose GPU resources. Only the RENDER swapped to shaded spheres. The ShaderMaterial +
// its uniforms are shared across all bodies (uniforms are per-frame globals: projection, point scale, light
// direction), compiled once, disposed once.

import * as THREE from "three";
import { registerSimViz, type SimViz, type SimVizContext } from "./types";

/** World-space visual radius of a rendered grain (mm). Fixed — the viz doesn't carry the solver radius; a
 *  few mm reads as sand grains at scene scale. */
const GRAIN_RADIUS_MM = 3.0;

/** Sand albedo (~#b08050). */
const SAND = new THREE.Color(0.69, 0.502, 0.314);

/** A scene-fixed light direction (world space, toward the light) — transformed into eye space per frame so
 *  the pile stays lit consistently as the camera orbits. */
const WORLD_LIGHT = new THREE.Vector3(0.4, 0.5, 0.9).normalize();

const GRAIN_VERT = /* glsl */ `
  uniform float uPointScale; // 0.5 * drawingBufferHeight * projMatrix[1][1]
  uniform float uRadius;     // world-space grain radius (mm)
  uniform float uOrtho;      // >0.5 → orthographic camera (constant screen-space size, no 1/z)
  varying vec3 vEyePos;      // sphere-center position in eye space
  void main() {
    vec4 eye = modelViewMatrix * vec4(position, 1.0);
    vEyePos = eye.xyz;
    gl_Position = projectionMatrix * eye;
    // uPointScale = 0.5 * drawingBufferHeight * projMatrix[1][1] is the pixels-per-world-unit projection
    // scale for BOTH camera types; under perspective a sphere of radius R at eye depth -z spans
    // uPointScale*R/(-z) px, under ortho it is uPointScale*R (constant — no foreshortening).
    gl_PointSize = uOrtho > 0.5 ? uPointScale * uRadius : uPointScale * uRadius / max(-eye.z, 1e-3);
  }
`;

const GRAIN_FRAG = /* glsl */ `
  precision highp float;
  uniform float uRadius;
  uniform mat4 uProj;
  uniform vec3 uSand;
  uniform vec3 uLightDir; // eye-space, normalized, toward the light
  varying vec3 vEyePos;
  void main() {
    // Reconstruct the sphere: gl_PointCoord ∈ [0,1]², center it, discard outside the unit disc.
    vec2 pc = gl_PointCoord * 2.0 - 1.0;
    pc.y = -pc.y;
    float r2 = dot(pc, pc);
    if (r2 > 1.0) discard;
    float z = sqrt(1.0 - r2);
    // Eye-space sphere normal (+z points toward the camera).
    vec3 normal = vec3(pc.x, pc.y, z);
    // Front-facing surface point in eye space → write true perspective depth so nearer grains occlude.
    vec3 eyePos = vEyePos + normal * uRadius;
    vec4 clip = uProj * vec4(eyePos, 1.0);
    gl_FragDepth = (clip.z / clip.w) * 0.5 + 0.5;
    // Lit sand: ambient + Lambert diffuse + a soft specular sheen (Blinn-Phong, camera at eye +z).
    float diff = max(dot(normal, uLightDir), 0.0);
    vec3 halfDir = normalize(uLightDir + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(dot(normal, halfDir), 0.0), 24.0) * 0.12;
    vec3 color = uSand * (0.35 + 0.75 * diff) + spec;
    gl_FragColor = vec4(color, 1.0);
  }
`;

class ParticlesViz implements SimViz {
  private clouds = new Map<string, THREE.Points>();
  private material: THREE.ShaderMaterial | null = null;
  private uniforms = {
    uPointScale: { value: 1 },
    uRadius: { value: GRAIN_RADIUS_MM },
    uOrtho: { value: 0 },
    uProj: { value: new THREE.Matrix4() },
    uSand: { value: SAND.clone() },
    uLightDir: { value: new THREE.Vector3(0, 0, 1) },
  };
  private tmpVec = new THREE.Vector2();

  private mat(): THREE.ShaderMaterial {
    if (!this.material) {
      this.material = new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: GRAIN_VERT,
        fragmentShader: GRAIN_FRAG,
        depthTest: true,
        depthWrite: true,
        transparent: false,
      });
    }
    return this.material;
  }

  update(ctx: SimVizContext): void {
    const points = ctx.frame.points ?? {};

    // Per-frame global uniforms: projection scale (pixels-per-world-unit), ortho flag, projection matrix,
    // and the scene light transformed into eye space.
    const cam = ctx.camera as THREE.Camera & {
      isOrthographicCamera?: boolean;
      projectionMatrix: THREE.Matrix4;
      matrixWorldInverse: THREE.Matrix4;
    };
    const isOrtho = cam.isOrthographicCamera === true;
    const proj = cam.projectionMatrix;
    const size = ctx.renderer.getDrawingBufferSize(this.tmpVec);
    this.uniforms.uPointScale.value = 0.5 * size.y * (proj.elements[5] ?? 1);
    this.uniforms.uOrtho.value = isOrtho ? 1 : 0;
    this.uniforms.uProj.value.copy(proj);
    // World light → eye space (direction only): keeps the pile lit from a fixed scene direction as the
    // camera orbits. transformDirection uses the upper 3×3 (rotation) of the view matrix.
    this.uniforms.uLightDir.value
      .copy(WORLD_LIGHT)
      .transformDirection(cam.matrixWorldInverse)
      .normalize();

    // Build/refresh a cloud for every live particle body.
    for (const id of ctx.particleIds) {
      const pts = points[id];
      if (!pts || !pts.length) {
        this.remove(ctx.group, id);
        continue;
      }
      let cloud = this.clouds.get(id);
      const cur = cloud?.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
      if (!cloud || !cur || cur.array.length !== pts.length) {
        this.remove(ctx.group, id);
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(pts.slice(), 3));
        cloud = new THREE.Points(g, this.mat());
        cloud.frustumCulled = false;
        this.clouds.set(id, cloud);
        ctx.group.add(cloud);
      } else {
        // Fast path: rewrite positions in place, no rebuild.
        (cur.array as Float32Array).set(pts);
        cur.needsUpdate = true;
      }
    }
    // Drop clouds whose particle body is gone this frame.
    for (const id of [...this.clouds.keys()])
      if (!ctx.particleIds.has(id)) this.remove(ctx.group, id);
  }

  private remove(group: THREE.Group, id: string): void {
    const cloud = this.clouds.get(id);
    if (!cloud) return;
    group.remove(cloud);
    cloud.geometry.dispose(); // the shared material is disposed once in dispose()
    this.clouds.delete(id);
  }

  dispose(): void {
    for (const cloud of this.clouds.values()) {
      cloud.parent?.remove(cloud);
      cloud.geometry.dispose();
    }
    this.clouds.clear();
    this.material?.dispose();
    this.material = null;
  }
}

registerSimViz(() => new ParticlesViz());
