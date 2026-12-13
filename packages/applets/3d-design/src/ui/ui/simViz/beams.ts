// BEAM VIZ — the rung-1 optics tracer's polylines as additive lines in the live viewport.
//
// The optics solver publishes each traced lineage under `frame.points["beam/<n>"]` (see
// sim/optics-ray.ts `pointSets`), which is the SAME channel a cloth or a fluid publishes its vertices
// on. So the key prefix is the contract, and it is checked rather than assumed: drawing every point
// set as light would turn a cloth simulation into a glowing mess.
//
// ADDITIVE, DEPTH-TESTED, DEPTH-WRITE OFF. A beam is not a surface — it has no normal, no thickness we
// model, and it is visible precisely because it is brighter than what is behind it. Additive blending
// is what makes two beams crossing look like two beams crossing. Depth TEST stays on so the mount
// occludes the beam that passes behind it; depth WRITE goes off so beams never occlude each other,
// which they physically do not.
//
// This mirrors sim/render.ts's offscreen emissive pass — same channel, same occlusion rule, one for the
// CPU renderer an agent looks through and one for the browser viewport a person looks through. They are
// deliberately separate implementations of one contract rather than a shared one: the offscreen path is
// bound to determinism for evals and the viewport path is bound to three.js, and collapsing them would
// couple an eval's pixels to a GPU driver.

import * as THREE from "three";
import { registerSimViz, type SimViz, type SimVizContext } from "./types";

const BEAM_PREFIX = "beam/";

class BeamViz implements SimViz {
  private lines = new Map<string, THREE.Line>();
  private material: THREE.LineBasicMaterial | null = null;
  private group: THREE.Group | null = null;

  private materialFor(): THREE.LineBasicMaterial {
    this.material ??= new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
    });
    return this.material;
  }

  update(ctx: SimVizContext): void {
    this.group = ctx.group;
    const points = ctx.frame.points ?? {};
    const live = new Set<string>();

    for (const [key, data] of Object.entries(points)) {
      if (!key.startsWith(BEAM_PREFIX)) continue;
      // A polyline needs at least two vertices; a single point is not a beam and drawing it as a
      // degenerate line puts a stray dot in the scene that looks like a defect somewhere else.
      if (!data || data.length < 6) continue;
      live.add(key);

      let line = this.lines.get(key);
      if (!line) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute("position", new THREE.BufferAttribute(new Float32Array(data), 3));
        line = new THREE.Line(geom, this.materialFor());
        line.frustumCulled = false; // a beam's bounding box changes every frame; culling it flickers
        ctx.group.add(line);
        this.lines.set(key, line);
        continue;
      }

      const attr = line.geometry.getAttribute("position") as THREE.BufferAttribute;
      if (attr.array.length === data.length) {
        (attr.array as Float32Array).set(data);
        attr.needsUpdate = true;
      } else {
        // The vertex COUNT changed — a lineage grew or lost a bounce. Reallocating is correct here and
        // cheap (this happens when the scene changes, not every frame); resizing in place is not
        // possible for a BufferAttribute.
        line.geometry.setAttribute(
          "position",
          new THREE.BufferAttribute(new Float32Array(data), 3),
        );
      }
      line.geometry.computeBoundingSphere();
    }

    // Retire lineages that no longer exist. Without this a beam that was blocked this frame keeps
    // drawing where it used to be, which reads as the simulation being wrong rather than the viz.
    for (const [key, line] of this.lines) {
      if (live.has(key)) continue;
      ctx.group.remove(line);
      line.geometry.dispose();
      this.lines.delete(key);
    }
  }

  dispose(): void {
    for (const [, line] of this.lines) {
      this.group?.remove(line);
      line.geometry.dispose();
    }
    this.lines.clear();
    this.material?.dispose();
    this.material = null;
    this.group = null;
  }
}

registerSimViz(() => new BeamViz());
