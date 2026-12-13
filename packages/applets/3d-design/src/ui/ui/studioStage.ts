/**
 * The studio's stage under a design: what makes a model stand on a floor instead of floating in the view.
 *
 * - **Contact shadow**: the model drawn from below into a small map, each texel as dark as the nearest surface over it
 *   is close (within `reach`), blurred twice, and laid on a plane at the model's lowest point: the soft dark where a
 *   machine's feet, a cabinet's plinth or a conveyor's legs meet the floor (three.js's contact-shadow technique).
 * - **The key light's shadow** on the same plane (a shadow catcher), sharp: the overhead light's cast shadow.
 * - **A factory hall's light** (`HallEnvironment`): the room a machine is photographed in, rows of high-bay luminaires
 *   in a dark roof and two roof-light strips over grey walls and a concrete floor, prefiltered as the environment. A
 *   machined or brushed metal, a chrome rod and a painted panel's clear coat then reflect what they would in a hall.
 *
 * Z is up, millimetres, as everywhere in the view.
 */
import * as THREE from "three";
import { HorizontalBlurShader } from "three/examples/jsm/shaders/HorizontalBlurShader.js";
import { VerticalBlurShader } from "three/examples/jsm/shaders/VerticalBlurShader.js";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";

const MAP = 512;

export class StudioStage {
  readonly group = new THREE.Group();
  private readonly target = new THREE.WebGLRenderTarget(MAP, MAP);
  private readonly blurTarget = new THREE.WebGLRenderTarget(MAP, MAP);
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly depth: THREE.MeshDepthMaterial;
  private readonly contact: THREE.Mesh;
  private readonly catcher: THREE.Mesh;
  private readonly hBlur = new FullScreenQuad(new THREE.ShaderMaterial(HorizontalBlurShader));
  private readonly vBlur = new FullScreenQuad(new THREE.ShaderMaterial(VerticalBlurShader));
  /** The bodies' box the stage was last drawn for. */
  private box = new THREE.Box3();
  /**
   * A hall's floor: sealed concrete, grey, receiving the key's shadow, running out into the hall's dim distance (the
   * view's fog). Shown in the factory's light, where a photograph's floor would be at another scale than the model.
   */
  readonly floor: THREE.Mesh;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.group.name = "studioStage";
    // A texel is as dark as the closest surface over it is near the floor.
    this.depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    this.depth.onBeforeCompile = (shader) => {
      shader.uniforms.darkness = { value: 1.25 };
      shader.fragmentShader = `uniform float darkness;\n${shader.fragmentShader.replace(
        "gl_FragColor = packDepthToRGBA( fragCoordZ );",
        "gl_FragColor = vec4( vec3( 0.0 ), pow( 1.0 - fragCoordZ, 2.0 ) * darkness );",
      )}`;
    };
    this.depth.depthTest = false;
    this.depth.depthWrite = false;
    this.depth.side = THREE.DoubleSide;
    const tex = this.target.texture;
    // Seen from below, the map is mirrored in x.
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.x = -1;
    this.contact = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }));
    this.contact.renderOrder = -1;
    this.catcher = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.32, depthWrite: false }));
    this.catcher.receiveShadow = true;
    this.catcher.renderOrder = -1;
    this.floor = new THREE.Mesh(new THREE.CircleGeometry(0.5, 96), new THREE.MeshStandardMaterial({ color: 0x8f8d88, roughness: 0.55, metalness: 0 }));
    this.floor.receiveShadow = true;
    this.floor.renderOrder = -2;
    this.floor.visible = false;
    this.group.add(this.floor, this.contact, this.catcher);
    this.group.visible = false;
  }

  /** Lay the hall's floor (true) or leave the stage a shadow on the view's own background (false). */
  setFloor(on: boolean): void {
    this.floor.visible = on;
    this.catcher.visible = !on;
  }

  /**
   * Lay the stage under the bodies (their box, mm) and draw the contact shadow from `casters`. Called when the bodies
   * change; nothing is drawn per frame.
   */
  update(scene: THREE.Scene, casters: THREE.Object3D[], box: THREE.Box3): void {
    if (box.isEmpty()) {
      this.group.visible = false;
      return;
    }
    this.box.copy(box);
    const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
    const w = Math.max(size.x, size.y, 200) * 1.6, z = box.min.z;
    // How far up a surface still darkens the floor: a tenth of the model's height, 60 to 600 mm.
    const reach = Math.min(600, Math.max(60, size.z * 0.12));
    for (const m of [this.contact, this.catcher]) {
      m.position.set(c.x, c.y, z + 0.5);
      m.scale.set(w, w, 1);
      m.updateMatrixWorld();
    }
    this.catcher.scale.set(w * 1.6, w * 1.6, 1);
    this.floor.position.set(c.x, c.y, z);
    this.floor.scale.set(w * 40, w * 40, 1);
    this.floor.updateMatrixWorld();
    const cam = this.camera;
    cam.left = -w / 2;
    cam.right = w / 2;
    cam.top = w / 2;
    cam.bottom = -w / 2;
    cam.near = 0;
    cam.far = reach;
    cam.position.set(c.x, c.y, z);
    cam.up.set(0, 1, 0);
    cam.lookAt(c.x, c.y, z + 1);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    // Only the bodies: hide the rest of the scene while the map is drawn.
    const keep = new Set(casters), hidden: THREE.Object3D[] = [];
    for (const o of scene.children) if (o.visible && !keep.has(o)) {
      o.visible = false;
      hidden.push(o);
    }
    const r = this.renderer, prevTarget = r.getRenderTarget(), prevOverride = scene.overrideMaterial, prevBg = scene.background;
    const prevClear = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha();
    scene.overrideMaterial = this.depth;
    scene.background = null;
    r.setRenderTarget(this.target);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.render(scene, cam);
    scene.overrideMaterial = prevOverride;
    scene.background = prevBg;
    for (const o of hidden) o.visible = true;
    // Blur twice: a soft edge that widens away from the feet.
    for (const k of [1, 2]) {
      (this.hBlur as unknown as { material: THREE.ShaderMaterial }).material.uniforms.tDiffuse!.value = this.target.texture;
      (this.hBlur as unknown as { material: THREE.ShaderMaterial }).material.uniforms.h!.value = (1.2 * k) / MAP;
      r.setRenderTarget(this.blurTarget);
      this.hBlur.render(r);
      (this.vBlur as unknown as { material: THREE.ShaderMaterial }).material.uniforms.tDiffuse!.value = this.blurTarget.texture;
      (this.vBlur as unknown as { material: THREE.ShaderMaterial }).material.uniforms.v!.value = (1.2 * k) / MAP;
      r.setRenderTarget(this.target);
      this.vBlur.render(r);
    }
    r.setRenderTarget(prevTarget);
    r.setClearColor(prevClear, prevAlpha);
    this.group.visible = true;
  }

  /** The stage's floor height (mm), or null when it is not laid. */
  get floorZ(): number | null {
    return this.group.visible ? this.box.min.z : null;
  }

  dispose(): void {
    this.target.dispose();
    this.blurTarget.dispose();
    (this.contact.material as THREE.Material).dispose();
    (this.catcher.material as THREE.Material).dispose();
    this.contact.geometry.dispose();
    this.catcher.geometry.dispose();
    this.depth.dispose();
  }
}

/**
 * A factory hall as an environment (Z up, metres): a long room of grey walls and a concrete floor under a dark roof, a
 * grid of round high-bay luminaires and two roof-light strips in it, and a window band along one wall. Lit by its own
 * emitters (unlit materials of their luminance), so prefiltered it is the light a machine stands in.
 */
export class HallEnvironment extends THREE.Scene {
  constructor() {
    super();
    const flat = (v: number, tint: [number, number, number] = [1, 1, 1]) => new THREE.MeshBasicMaterial({ color: new THREE.Color(v * tint[0], v * tint[1], v * tint[2]), side: THREE.BackSide, toneMapped: false });
    const room = new THREE.Mesh(new THREE.BoxGeometry(80, 50, 14), [flat(0.32), flat(0.32), flat(0.34), flat(0.34), flat(0.07, [0.95, 0.97, 1]), flat(0.2, [1, 0.98, 0.95])]);
    room.position.set(0, 0, 5);
    this.add(room);
    const lamp = new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 14, 13.5), toneMapped: false });
    const disc = new THREE.CylinderGeometry(0.35, 0.35, 0.05, 24);
    disc.rotateX(Math.PI / 2);
    for (let i = -5; i <= 5; i++)
      for (let j = -3; j <= 3; j++) {
        const m = new THREE.Mesh(disc, lamp);
        m.position.set(i * 7, j * 6, 10.5);
        this.add(m);
      }
    const sky = new THREE.MeshBasicMaterial({ color: new THREE.Color(4.5, 4.7, 5.2), toneMapped: false });
    for (const y of [-12, 12]) {
      const s = new THREE.Mesh(new THREE.BoxGeometry(60, 2.2, 0.05), sky);
      s.position.set(0, y, 11.9);
      this.add(s);
    }
    const band = new THREE.Mesh(new THREE.BoxGeometry(70, 0.05, 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 3.4, 3.8), toneMapped: false }));
    band.position.set(0, 24.9, 7);
    this.add(band);
    // Machines and racks along the walls: dark masses the metals reflect as a hall's clutter.
    const mass = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.06, 0.065, 0.07), toneMapped: false });
    for (const [x, y, w, d, h] of [[-25, -20, 8, 4, 3], [-8, 21, 12, 3, 5], [18, -21, 10, 3, 4], [30, 18, 6, 6, 2.5], [-32, 15, 5, 8, 3.5]] as const) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, d, h), mass);
      b.position.set(x, y, h / 2 - 2);
      this.add(b);
    }
    // The camera stands 2 m over the floor: the floor below at z = −2.
    room.position.z = 5;
    this.position.z = 0;
  }
}
