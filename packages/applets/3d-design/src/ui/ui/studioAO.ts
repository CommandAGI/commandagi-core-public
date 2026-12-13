/**
 * The studio view's ambient occlusion and real-time optical post-processing graph: the light a crevice, a corner and
 * the gap under a part do not get from the room, followed by HDR specular micro-bloom and AgX optical film finishing
 * (`./opticalGraph`). The scene is drawn once into a multisampled target that keeps its depth; ground-truth ambient
 * occlusion (Jimenez et al. 2016, three.js's GTAOPass) is found at half the view's resolution from that depth alone
 * (its normals from the depth's slopes), so it costs no second drawing of the scene: a design of 1,700 bodies is
 * thousands of draw calls, and a normal pass would double them. The occlusion darkens the drawn light, then the
 * composable `OpticalPostGraph` applies specular micro-bloom, AgX filmic roll-off, subtle photon micro-grain, and sRGB
 * output to the screen.
 *
 * It holds the view to a budget: while the frames come slower than `slowMs` apart (a laptop's GPU on a large scene),
 * it stands down, and the view is drawn as it was without it.
 */
import * as THREE from "three";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OPTICAL_PROFILES, OpticalFilmPass, createStudioOpticalGraph, type OpticalPostGraph, type OpticalProfile } from "./opticalGraph";
import { STUDIO_RIG } from "./backdropScene";

export class StudioAO {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly mixed: THREE.WebGLRenderTarget;
  private readonly gtao: GTAOPass;
  readonly opticalGraph: OpticalPostGraph;
  private camera: THREE.PerspectiveCamera;
  /** The frames' mean interval (ms), and whether it stood down for it. */
  private interval = 16;
  private last = 0;
  private readonly size = new THREE.Vector2();
  off = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    /** The occlusion's reach (the scene's units: mm): a crevice deeper than it is lit as open. */
    radius = 120,
    private readonly slowMs = 40,
    /** The scene target's samples: the device's budget (./gpuBudget). */
    private readonly samples = 4,
    profile: OpticalProfile = "studio",
  ) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2()), w = Math.max(1, size.x), h = Math.max(1, size.y);
    const depth = new THREE.DepthTexture(w, h);
    depth.format = THREE.DepthStencilFormat;
    depth.type = THREE.UnsignedInt248Type;
    this.target = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples, depthTexture: depth, stencilBuffer: true });
    this.mixed = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType });
    this.camera = camera;
    // Made with its own G-buffer, then given the scene's depth: three.js 0.184's setGBuffer reads that buffer's depth
    // for its debug view, and a pass made with a depth alone has none.
    this.gtao = new GTAOPass(scene, camera, Math.ceil(w / 2), Math.ceil(h / 2));
    this.gtao.setGBuffer(depth);
    this.gtao.updateGtaoMaterial({ radius, distanceExponent: 1.8, thickness: radius * 0.45, scale: 1, samples: 16 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 10, rings: 3, samples: 16 });
    this.gtao.blendIntensity = OPTICAL_PROFILES[profile].aoIntensity;
    this.gtao.output = GTAOPass.OUTPUT.Default;
    this.opticalGraph = createStudioOpticalGraph(w, h, profile);
  }

  /** Switch the studio's optical finishing preset ("cad", "studio", "cinematic") live. */
  setProfile(profile: OpticalProfile): void {
    const cfg = this.opticalGraph.setProfile(profile);
    this.gtao.blendIntensity = cfg.aoIntensity;
  }

  /**
   * What its targets hold on the GPU (bytes, estimated): the scene's half-float colour and its depth, each multisampled
   * and resolved, the occlusion's mix at full size, the pass's half-size targets, and the optical node graph's targets.
   */
  bytes(): number {
    const px = this.target.width * this.target.height, s = Math.max(1, this.samples);
    return px * ((8 + 4) * (s > 1 ? s + 1 : 1) + 8) + (px / 4) * 4 * 8 + this.opticalGraph.bytes();
  }

  setSize(): void {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2()), w = Math.max(1, size.x), h = Math.max(1, size.y);
    this.target.setSize(w, h);
    this.mixed.setSize(w, h);
    this.gtao.setSize(Math.ceil(w / 2), Math.ceil(h / 2));
    this.opticalGraph.setSize(w, h);
  }

  /** Draw the scene with its occlusion and optical finishing to the screen; false when it stood down. */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, now = performance.now()): boolean {
    if (this.last) this.interval += (Math.min(now - this.last, 500) - this.interval) * 0.05;
    this.last = now;
    // Back on only when the frames have come well inside the budget again.
    this.off = this.off ? this.interval > this.slowMs * 0.6 : this.interval > this.slowMs;
    if (this.off) return false;
    if (camera !== this.camera) {
      this.camera = camera;
      this.gtao.camera = camera;
    }
    const r = this.renderer, size = r.getDrawingBufferSize(this.size);
    // The canvas may change size without a window's resize (a panel opens): the targets follow it.
    if (size.x !== this.target.width || size.y !== this.target.height) this.setSize();
    r.setRenderTarget(this.target);
    r.clear();
    r.render(scene, camera);
    this.gtao.renderToScreen = false;
    this.gtao.render(r, this.mixed, this.target, 0, false);
    const film = this.opticalGraph.getNode<OpticalFilmPass>("optical-film");
    if (film) {
      const baseExposure = OPTICAL_PROFILES[this.opticalGraph.profile].exposure;
      film.configure({ exposure: baseExposure * (r.toneMappingExposure / STUDIO_RIG.exposure) });
    }
    this.opticalGraph.render(r, this.mixed, null, undefined, now * 0.001);
    r.setRenderTarget(null);
    return true;
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.mixed.dispose();
    this.gtao.dispose();
    this.opticalGraph.dispose();
  }
}
