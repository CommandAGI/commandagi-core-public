import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  OPTICAL_PROFILES,
  OpticalFilmPass,
  OpticalPostGraph,
  SpecularBloomNode,
  createStudioOpticalGraph,
  type OpticalFrameContext,
  type OpticalNode,
} from "./opticalGraph";

function makeMockRenderer() {
  const calls: Array<{ target: THREE.WebGLRenderTarget | null; draws: number }> = [];
  let currentTarget: THREE.WebGLRenderTarget | null = null;
  const renderer = {
    setRenderTarget(t: THREE.WebGLRenderTarget | null) {
      currentTarget = t;
    },
    render() {
      calls.push({ target: currentTarget, draws: 1 });
    },
  } as unknown as THREE.WebGLRenderer;
  return { renderer, calls };
}

test("OPTICAL_PROFILES defines cad, studio, and cinematic presets with monotonic tactile finishing", () => {
  assert.equal(OPTICAL_PROFILES.cad.grainAmplitude, 0, "cad keeps zero film grain");
  assert.equal(OPTICAL_PROFILES.cad.vignetteStrength, 0, "cad keeps zero vignette");
  assert.equal(OPTICAL_PROFILES.cad.chromaticAberration, 0, "cad keeps zero lens dispersion");
  assert.ok(OPTICAL_PROFILES.studio.grainAmplitude >= 0.012 && OPTICAL_PROFILES.studio.grainAmplitude <= 0.024);
  assert.ok(OPTICAL_PROFILES.cinematic.grainAmplitude > OPTICAL_PROFILES.studio.grainAmplitude);
  assert.ok(OPTICAL_PROFILES.cinematic.bloomIntensity > OPTICAL_PROFILES.studio.bloomIntensity);
  assert.ok(OPTICAL_PROFILES.studio.bloomThreshold >= 1.0 && OPTICAL_PROFILES.studio.bloomThreshold <= 1.2);
});

test("createStudioOpticalGraph composes SpecularBloomNode -> OpticalFilmPass and switches profiles cleanly", () => {
  const graph = createStudioOpticalGraph(1920, 1080, "studio");
  try {
    assert.equal(graph.profile, "studio");
    assert.deepEqual(graph.nodeList.map((n) => n.name), ["specular-bloom", "optical-film"]);

    const bloom = graph.getNode<SpecularBloomNode>("specular-bloom")!;
    const film = graph.getNode<OpticalFilmPass>("optical-film")!;
    assert.ok(bloom && film);
    assert.equal(bloom.extractMat.uniforms.uThreshold!.value, OPTICAL_PROFILES.studio.bloomThreshold);
    assert.equal(bloom.compositeMat.uniforms.uIntensity!.value, OPTICAL_PROFILES.studio.bloomIntensity);
    assert.equal(film.material.uniforms.uGrainAmplitude!.value, OPTICAL_PROFILES.studio.grainAmplitude);
    assert.equal(film.material.uniforms.uVignetteStrength!.value, OPTICAL_PROFILES.studio.vignetteStrength);

    // Shader contains AgX inset/outset, luminance-weighted photon grain, and sRGB OETF.
    assert.ok(film.material.fragmentShader.includes("toneMapAgX"), "AgX highlight roll-off present");
    assert.ok(film.material.fragmentShader.includes("photonGrain"), "luminance-weighted photon micro-grain present");
    assert.ok(film.material.fragmentShader.includes("linearToSrgb"), "sRGB OETF present");
    assert.ok(bloom.extractMat.fragmentShader.includes("uThreshold"), "HDR threshold extract present");

    // Switch to cinematic and cad profiles.
    graph.setProfile("cinematic");
    assert.equal(graph.profile, "cinematic");
    assert.equal(film.material.uniforms.uGrainAmplitude!.value, OPTICAL_PROFILES.cinematic.grainAmplitude);
    assert.equal(bloom.compositeMat.uniforms.uIntensity!.value, OPTICAL_PROFILES.cinematic.bloomIntensity);

    graph.setProfile("cad");
    assert.equal(graph.profile, "cad");
    assert.equal(film.material.uniforms.uGrainAmplitude!.value, 0);
    assert.equal(film.material.uniforms.uChromaticAberration!.value, 0);

    // Resize updates node targets and film resolution uniform.
    const bytesBefore = graph.bytes();
    graph.setSize(640, 360);
    const res = film.material.uniforms.uResolution!.value as THREE.Vector2;
    assert.equal(res.x, 640);
    assert.equal(res.y, 360);
    assert.ok(graph.bytes() < bytesBefore, "smaller viewport uses fewer GPU bytes");
  } finally {
    graph.dispose();
  }
});

test("OpticalPostGraph routes ping-pong targets, honors node enabled flags, and renders to screen output", () => {
  const graph = createStudioOpticalGraph(800, 600, "studio");
  const input = new THREE.WebGLRenderTarget(800, 600, { type: THREE.HalfFloatType });
  const { renderer, calls } = makeMockRenderer();
  try {
    // Both bloom (4 internal draw passes) and film (1 pass) run -> final render targets null (screen).
    const ran = graph.render(renderer, input, null, 7, 1.25);
    assert.equal(ran, 2);
    assert.equal(calls.length, 5, "4 bloom passes + 1 film pass");
    assert.equal(calls.at(-1)!.target, null, "final pass writes to screen");
    const film = graph.getNode<OpticalFilmPass>("optical-film")!;
    assert.equal(film.material.uniforms.uFrame!.value, 7, "frame counter forwarded for temporal grain");

    // Disable bloom -> single pass directly from input to output.
    const bloom = graph.getNode<SpecularBloomNode>("specular-bloom")!;
    bloom.enabled = false;
    calls.length = 0;
    const ranSingle = graph.render(renderer, input, null, 8, 1.5);
    assert.equal(ranSingle, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.target, null);
    assert.equal(film.material.uniforms.tInput!.value, input.texture, "single active node reads input directly");
  } finally {
    input.dispose();
    graph.dispose();
  }
});

test("OpticalPostGraph supports custom composable OpticalNode chains and disposes cleanly", () => {
  const log: string[] = [];
  const makeNode = (name: string): OpticalNode => ({
    name,
    enabled: true,
    setSize(w, h) {
      log.push(`size:${name}:${w}x${h}`);
    },
    render(_ctx: OpticalFrameContext, _in, out) {
      log.push(`render:${name}:${out ? "rt" : "screen"}`);
    },
    bytes() {
      return 1024;
    },
    dispose() {
      log.push(`dispose:${name}`);
    },
  });

  const graph = new OpticalPostGraph(320, 180, "studio");
  graph.addNode(makeNode("a")).addNode(makeNode("b")).addNode(makeNode("c"));
  const input = new THREE.WebGLRenderTarget(320, 180, { type: THREE.HalfFloatType });
  const { renderer } = makeMockRenderer();

  assert.equal(graph.render(renderer, input, null), 3);
  assert.ok(log.includes("render:a:rt"));
  assert.ok(log.includes("render:b:rt"));
  assert.ok(log.includes("render:c:screen"));
  assert.ok(graph.bytes() >= 3 * 1024, "reports node + ping-pong memory");

  graph.dispose();
  input.dispose();
  assert.ok(log.includes("dispose:a") && log.includes("dispose:b") && log.includes("dispose:c"));
});

test("optical post-processing materials disable Three.js toneMapped and avoid ShaderChunk symbol collisions", () => {
  const graph = createStudioOpticalGraph(640, 360, "studio");
  try {
    const bloom = graph.getNode<SpecularBloomNode>("specular-bloom")!;
    const film = graph.getNode<OpticalFilmPass>("optical-film")!;
    const mats = [bloom.extractMat, bloom.blurMat, bloom.compositeMat, film.material];
    const chunkFns = [...THREE.ShaderChunk.tonemapping_pars_fragment.matchAll(/\b(?:vec[234]|float)\s+([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1]!);
    assert.ok(chunkFns.includes("agxDefaultContrastApprox"), "Three.js tonemapping_pars_fragment defines agxDefaultContrastApprox");
    for (const mat of mats) {
      assert.equal(mat.toneMapped, false, "post-processing ShaderMaterial must set toneMapped: false");
      for (const fn of chunkFns) {
        const re = new RegExp(`\\b(?:vec[234]|float)\\s+${fn}\\s*\\(`);
        assert.equal(re.test(mat.fragmentShader), false, `fragmentShader must not redefine Three.js ShaderChunk function ${fn}`);
      }
    }
    assert.ok(film.material.fragmentShader.includes("vec4(srgb * alpha, alpha)"), "OpticalFilmPass preserves transparent canvas alpha");
  } finally {
    graph.dispose();
  }
});
