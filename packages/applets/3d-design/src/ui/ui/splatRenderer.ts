// @ts-nocheck — three.js-heavy tight loops over typed arrays; predates our stricter tsconfig
// (noUncheckedIndexedAccess). Same treatment as primitives.ts / Viewport.tsx / rebuild.ts.
//
// PROPER anisotropic 3D Gaussian Splatting renderer for three.js.
// ---------------------------------------------------------------------------------------------------
// This supersedes the isotropic point-splat approximation in `primitives.ts::buildSplat` (a
// THREE.Points sprite whose size is a single scalar and whose falloff is a round radial gaussian).
// A real 3D gaussian splat is an ANISOTROPIC ellipsoid: each splat has a full 3×3 covariance Σ that,
// when projected to screen, becomes a 2D ellipse with its own orientation and aspect ratio. Rendering
// that correctly is the EWA (Elliptical Weighted Average) splatting formulation used by the reference
// WebGL implementations (Kerbl et al. 2023 → antimatter15/splat → mkkellogg/GaussianSplats3D).
//
// The pipeline, per splat:
//   1. CPU: build the world-space 3D covariance  Σ = R · diag(sx², sy², sz²) · Rᵀ  (R from the quat),
//      pack its 6 unique entries into two vec3 instance attributes (covA, covB).
//   2. GPU vertex shader: transform Σ into view space (Σv = W Σ Wᵀ, W = view rotation), project it to
//      a 2D screen covariance via the perspective Jacobian J (cov2d = J Σv Jᵀ), eigen-decompose that
//      2×2 to get the ellipse's principal axes, and expand a unit quad along those axes.
//   3. GPU fragment shader: evaluate the 2D gaussian in the quad's local coordinate and alpha-blend.
//   4. CPU: keep the instances depth-sorted back-to-front so alpha compositing is correct.
//
// COORDINATE / PROJECTION NOTE (important, and different from pixel-based reference code):
//   The classic Jacobian works in *pixels* and needs the viewport size + focal length in px. Our
//   per-frame hook signature is `update(camera)` — we are NOT handed the renderer's drawing-buffer
//   size, so we cannot form a pixel focal length reliably. Instead we do the whole projection in
//   CLIP/NDC space: the perspective NDC scale factors are exactly the projection-matrix diagonal
//   entries  P00 = projectionMatrix.elements[0]  and  P11 = projectionMatrix.elements[5]  (for a
//   symmetric frustum  ndc.x = P00·x/(−z),  ndc.y = P11·y/(−z)). Using focal = (P00, P11) makes the
//   Jacobian, the 2D covariance, the eigen-axes and the quad offsets all live in NDC — so the final
//   offset is added directly to gl_Position.xy (× clip.w) with no pixel↔NDC conversion at all. This
//   removes the viewport-size dependency entirely. Global sizing is tuned with the `uScale` uniform.

import * as THREE from "three";
import type { ExtraPrimitive } from "../model/rebuild";

/** One built primitive, ready to add to a scene group. (Matches primitives.ts::BuiltPrimitive.) */
export interface BuiltPrimitive {
  /** Add this to the scene group. */
  object: THREE.Object3D;
  /** Called each frame with the active camera (splats need focal uniforms + depth sorting). */
  update?: (camera: THREE.Camera) => void;
  /** Free GPU resources (geometry + material). */
  dispose: () => void;
}

// ===================================================================================================
// CPU side — 3D covariance construction & attribute packing.
// ===================================================================================================

/**
 * Compute the symmetric world-space 3D covariance of one splat and write its 6 unique entries.
 *
 *   Σ = R · S · Sᵀ · Rᵀ = R · diag(sx², sy², sz²) · Rᵀ
 *
 * where R is the rotation matrix of the (normalized) quaternion (qx,qy,qz,qw) and (sx,sy,sz) are the
 * world-space axis standard deviations. Σ is symmetric so only 6 of its 9 entries are independent:
 *   covA = (Σ00, Σ01, Σ02),  covB = (Σ11, Σ12, Σ22).
 *
 * Σ_ij = Σ_k R_ik · R_jk · d_k    with d = (sx², sy², sz²)   — i.e. a weighted sum of outer products
 * of the rotation matrix columns, each column weighted by its squared scale.
 */
function packCovariance(
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  sx: number,
  sy: number,
  sz: number,
  covA: Float32Array,
  covB: Float32Array,
  i: number,
): void {
  // Normalize the quaternion defensively (rebuild.ts already normalizes, but a zero quat would blow up).
  const n = Math.hypot(qx, qy, qz, qw) || 1;
  const x = qx / n;
  const y = qy / n;
  const z = qz / n;
  const w = qw / n;

  // Rotation matrix R from the quaternion (row-major names r{row}{col}).
  const r00 = 1 - 2 * (y * y + z * z);
  const r01 = 2 * (x * y - w * z);
  const r02 = 2 * (x * z + w * y);
  const r10 = 2 * (x * y + w * z);
  const r11 = 1 - 2 * (x * x + z * z);
  const r12 = 2 * (y * z - w * x);
  const r20 = 2 * (x * z - w * y);
  const r21 = 2 * (y * z + w * x);
  const r22 = 1 - 2 * (x * x + y * y);

  // Squared scales (variances along the splat's local principal axes).
  const dx = sx * sx;
  const dy = sy * sy;
  const dz = sz * sz;

  // Σ_ij = R_i0·R_j0·dx + R_i1·R_j1·dy + R_i2·R_j2·dz  (columns of R weighted by the variances).
  const c00 = r00 * r00 * dx + r01 * r01 * dy + r02 * r02 * dz;
  const c01 = r00 * r10 * dx + r01 * r11 * dy + r02 * r12 * dz;
  const c02 = r00 * r20 * dx + r01 * r21 * dy + r02 * r22 * dz;
  const c11 = r10 * r10 * dx + r11 * r11 * dy + r12 * r12 * dz;
  const c12 = r10 * r20 * dx + r11 * r21 * dy + r12 * r22 * dz;
  const c22 = r20 * r20 * dx + r21 * r21 * dy + r22 * r22 * dz;

  covA[i * 3] = c00;
  covA[i * 3 + 1] = c01;
  covA[i * 3 + 2] = c02;
  covB[i * 3] = c11;
  covB[i * 3 + 1] = c12;
  covB[i * 3 + 2] = c22;
}

// ===================================================================================================
// GLSL — EWA covariance-projection rasterizer.
// ===================================================================================================

// Vertex shader.
//   Per instance we carry the splat `center`, its packed covariance (`covA`,`covB`) and `splatRgba`.
//   The non-instanced `corner` attribute is the base-quad coordinate in [-2,2]²; it doubles as the
//   local gaussian coordinate handed to the fragment shader.
//
//   Projection math (all in NDC — see the coordinate note at the top of the file):
//     camSpace = modelViewMatrix · (center,1)               // view-space center (looks down −Z)
//     Σ (mat3) reassembled from covA/covB
//     J   = perspective Jacobian at camSpace (view → NDC), 2×3 packed into a mat3 (3rd row = 0)
//     W   = mat3(modelViewMatrix)                            // world→view rotation (upper-left 3×3)
//     cov2d = J · W · Σ · Wᵀ · Jᵀ                            // read the top-left 2×2
//     low-pass: dilate the 2×2 diagonal (EWA anti-alias / minimum-size floor)
//     eigen-decompose the 2×2 → principal axes (e1,e2) and eigenvalues (λ1,λ2)
//     basis_k = e_k · sqrt(2·λ_k) · uScale                   // 1σ·√2 so exp(−|corner|²) is the true gaussian
//     offsetNDC = corner.x·basis1 + corner.y·basis2
//     gl_Position = clipCenter; gl_Position.xy += offsetNDC · clipCenter.w
const SPLAT_VERTEX_SHADER = /* glsl */ `
  precision highp float;

  uniform vec2  uFocal;    // (P00, P11) — perspective NDC scale factors = projectionMatrix diag entries
  uniform float uScale;    // global splat-size multiplier (tuning knob; ~1.0)
  uniform float uLowpass;  // NDC-space diagonal dilation (EWA anti-alias / min-size floor)
  uniform vec3  uCamPos;   // camera position in the cloud's own (model) frame, for view-dependent SH color

  attribute vec2 corner;      // base-quad corner in [-2,2]^2 (also the local gaussian coordinate)
  attribute vec3 center;      // per-instance splat center (model space)
  attribute vec3 covA;        // (Σ00, Σ01, Σ02)
  attribute vec3 covB;        // (Σ11, Σ12, Σ22)
  attribute vec4 splatRgba;   // per-instance color (rgb, DC term) + opacity (a)
  attribute vec3 sh1a;        // band-1 SH coefficient (m=-1), rgb
  attribute vec3 sh1b;        // band-1 SH coefficient (m= 0), rgb
  attribute vec3 sh1c;        // band-1 SH coefficient (m=+1), rgb

  varying vec4 vColor;
  varying vec2 vCorner;

  // Real spherical-harmonic band-1 constant (|Y_1^m| = C1·{x,y,z}).
  const float SH_C1 = 0.4886025119029199;

  void main() {
    // --- View-dependent color: DC (baked into splatRgba.rgb) + band-1 SH evaluated along the view ray.
    //   color = DC + C1·(−y·sh[-1] + z·sh[0] − x·sh[+1]),  dir = normalize(center − camera), both in model space:
    //   the coefficients were fitted in the cloud's own axes, so a cloud turned in the scene (a capture's heading)
    //   is looked at along the view ray turned back into them.
    //   Matches the graphdeco/gsplat SH→RGB convention (DC already includes the +0.5 offset via the
    //   importer's 0.5 + C0·f_dc). Higher bands (2-3) are preserved by the importer for a future tier.
    vec3 dir = normalize(center - uCamPos);
    vec3 shColor = SH_C1 * (-dir.y * sh1a + dir.z * sh1b - dir.x * sh1c);
    vColor = vec4(max(splatRgba.rgb + shColor, 0.0), splatRgba.a);
    vCorner = corner;

    // View-space center. three's modelViewMatrix = viewMatrix * modelMatrix.
    vec4 camSpace = modelViewMatrix * vec4(center, 1.0);
    float z = camSpace.z;   // negative in front of the camera (three looks down -Z)

    // Cull splats at / behind the camera plane — the perspective projection diverges as z → 0.
    // Emit a degenerate clip position outside the [-w,w] range so the quad is discarded.
    if (z > -1e-4) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    // --- Reassemble the symmetric 3D covariance from its 6 packed entries. ---
    // GLSL mat3(...) takes COLUMNS; Σ is symmetric so column/row order is immaterial here.
    mat3 Sigma = mat3(
      covA.x, covA.y, covA.z,   // col 0: (Σ00, Σ01, Σ02)
      covA.y, covB.x, covB.y,   // col 1: (Σ01, Σ11, Σ12)
      covA.z, covB.y, covB.z    // col 2: (Σ02, Σ12, Σ22)
    );

    // --- Perspective Jacobian J (view → NDC) at the splat center. ---
    // ndc.x = uFocal.x · x / (−z),  ndc.y = uFocal.y · y / (−z).
    //   ∂ndc.x/∂x = uFocal.x/z,  ∂ndc.x/∂z = −uFocal.x·x/z²   (row 0)
    //   ∂ndc.y/∂y = uFocal.y/z,  ∂ndc.y/∂z = −uFocal.y·y/z²   (row 1)
    // The overall sign of a row is irrelevant (Σ is squared through J); the RELATIVE sign between the
    // 1/z and x/z² terms sets the ellipse orientation and is preserved. Packed as a mat3 (columns):
    float x = camSpace.x;
    float y = camSpace.y;
    float z2 = z * z;
    mat3 J = mat3(
      uFocal.x / z,          0.0,                   0.0,   // col 0
      0.0,                   uFocal.y / z,          0.0,   // col 1
      -uFocal.x * x / z2,   -uFocal.y * y / z2,     0.0    // col 2
    );

    // --- View rotation (world → view), upper-left 3×3 of the modelView matrix. ---
    mat3 W = mat3(modelViewMatrix);

    // --- 2D screen covariance: cov2d = J · W · Σ · Wᵀ · Jᵀ. We only need the top-left 2×2. ---
    mat3 T = J * W;                                  // combined view→NDC linear map (2×3 in rows 0,1)
    mat3 cov2dFull = T * Sigma * transpose(T);

    // Low-pass dilation of the diagonal (EWA): keeps sub-pixel splats from vanishing and anti-aliases.
    // NOTE: reference code uses ~0.3 because it works in PIXELS; we are in NDC (spans -1..1) so the
    // equivalent floor is tiny — a few (2/viewportPx)². uLowpass carries that small NDC value.
    float a = cov2dFull[0][0] + uLowpass;
    float b = cov2dFull[0][1];
    float c = cov2dFull[1][1] + uLowpass;

    // --- Eigen-decomposition of the symmetric 2×2 [[a,b],[b,c]]. ---
    // λ = (a+c)/2 ± sqrt( ((a-c)/2)² + b² ). Major = +, minor = −.
    float mid  = 0.5 * (a + c);
    float halfDiff = 0.5 * (a - c);
    float disc = sqrt(max(halfDiff * halfDiff + b * b, 1e-12));
    float lambda1 = max(mid + disc, 1e-12);   // major eigenvalue (variance along major axis)
    float lambda2 = max(mid - disc, 1e-12);   // minor eigenvalue

    // Major-axis eigenvector: for [[a,b],[b,c]], (b, λ1 − a) is an eigenvector for λ1.
    // Fall back to the x-axis when the ellipse is (near-)circular (b ≈ 0 and a ≈ λ1).
    vec2 e1 = normalize(vec2(b, lambda1 - a) + vec2(1e-8, 0.0));
    // Minor axis ⟂ major axis, rotated +90° so (e1, e2) is RIGHT-HANDED. The other perpendicular
    // (e1.y, −e1.x) makes the corner→screen map orientation-REVERSING, which flips every quad's winding
    // and hands it to the rasteriser as a back face. See the DoubleSide note on the material below — that
    // is the belt to this brace, since the sign of e1 is not fixed by the eigen-decomposition either.
    vec2 e2 = vec2(-e1.y, e1.x);

    // Scale each axis to sqrt(2·λ): with corner ∈ [-2,2] and the fragment falloff exp(−|corner|²)
    // this reproduces the true gaussian weight exp(−½·mahalanobis²). (Matches mkkellogg / antimatter15.)
    vec2 basis1 = e1 * sqrt(2.0 * lambda1) * uScale;
    vec2 basis2 = e2 * sqrt(2.0 * lambda2) * uScale;

    // Offset the projected center along the ellipse axes (already in NDC).
    vec2 offsetNDC = corner.x * basis1 + corner.y * basis2;

    vec4 clipCenter = projectionMatrix * camSpace;
    gl_Position = clipCenter;
    // NDC → clip is a multiply by w; add the offset in clip space so the perspective divide lands it
    // at the intended NDC location.
    gl_Position.xy += offsetNDC * clipCenter.w;
  }
`;

// Fragment shader.
//   vCorner is the splat-local coordinate (the base-quad corner interpolated across the ellipse). With
//   the sqrt(2·λ) basis above, |vCorner| is the Mahalanobis distance / √2, so exp(−dot(vCorner,vCorner))
//   is exactly the 2D gaussian weight exp(−½·mahalanobis²). corner spans [-2,2] ⇒ exp(−8) ≈ 3e-4 at the
//   quad corners, i.e. fully faded at the edge.
//   LIT (a captured place over the photoreal ground): the colour is a photo's sRGB, taken to linear light and
//   multiplied by uLight (the capture's albedo gain × the light on level ground ÷ π, geo-core `captureLight`), then
//   tone-mapped and encoded as the ground is, so the capture is exposed as the ground around it.
const SPLAT_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  varying vec4 vColor;
  varying vec2 vCorner;
  #ifdef LIT
  uniform vec3 uLight;
  vec3 srgbToLinear3(vec3 c) {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
  }
  #endif

  void main() {
    float weight = exp(-dot(vCorner, vCorner));   // 2D gaussian falloff in local ellipse coordinates
    float alpha = weight * vColor.a;
    if (alpha < 1.0 / 255.0) discard;             // skip the transparent fringe (cheap + avoids blend fuzz)
    #ifdef LIT
    gl_FragColor = vec4(srgbToLinear3(clamp(vColor.rgb, 0.0, 1.0)) * uLight, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #else
    gl_FragColor = vec4(vColor.rgb, alpha);
    #endif
  }
`;

// ===================================================================================================
// Public builder.
// ===================================================================================================

/**
 * Build a proper anisotropic 3D-gaussian-splat renderable for a single `splat` ExtraPrimitive.
 *
 * Layout: a THREE.InstancedBufferGeometry over a 2-triangle base quad (corner ∈ [-2,2]²). Each splat
 * is one instance carrying `center` (vec3), `covA`/`covB` (the packed 3D covariance) and `splatRgba`
 * (vec4). The ShaderMaterial does EWA covariance projection (see the GLSL above). `opts.light`, a uniform the caller
 * keeps current, draws the colours lit and tone-mapped (LIT above); without it they are drawn as they are.
 */
export function buildSplatObject(e: Extract<ExtraPrimitive, { kind: "splat" }>, opts: { light?: { value: THREE.Vector3 } } = {}): BuiltPrimitive {
  const count = e.count;

  // --- Per-instance attribute buffers (kept in JS so the depth sort can rewrite them in place). ---
  const centers = new Float32Array(count * 3);
  const covA = new Float32Array(count * 3);
  const covB = new Float32Array(count * 3);
  const rgba = new Float32Array(count * 4);
  // View-dependent color: the 3 band-1 SH coefficients (each an RGB), added in the shader per view
  // direction. Zero when the asset has no SH (shDegree 0) → the renderer falls back to the DC color.
  // (Bands 2-3 need a data-texture path — the next renderer tier; the importer already preserves them.)
  const sh1a = new Float32Array(count * 3);
  const sh1b = new Float32Array(count * 3);
  const sh1c = new Float32Array(count * 3);
  const hasSh = !!e.sh && (e.shDegree ?? 0) >= 1;
  const restCount = hasSh ? (e.shDegree + 1) * (e.shDegree + 1) - 1 : 0;

  for (let i = 0; i < count; i++) {
    // Center (world/model mm).
    centers[i * 3] = e.positions[i * 3];
    centers[i * 3 + 1] = e.positions[i * 3 + 1];
    centers[i * 3 + 2] = e.positions[i * 3 + 2];

    // Color + opacity (already 0..1 rgba — DC term + sigmoid opacity).
    rgba[i * 4] = e.colors[i * 4];
    rgba[i * 4 + 1] = e.colors[i * 4 + 1];
    rgba[i * 4 + 2] = e.colors[i * 4 + 2];
    rgba[i * 4 + 3] = e.colors[i * 4 + 3];

    // Band-1 SH (coeffs 0,1,2 of the interleaved per-coeff-RGB `sh` array), when present.
    if (hasSh) {
      const b = i * restCount * 3;
      sh1a[i * 3] = e.sh[b];
      sh1a[i * 3 + 1] = e.sh[b + 1];
      sh1a[i * 3 + 2] = e.sh[b + 2];
      sh1b[i * 3] = e.sh[b + 3];
      sh1b[i * 3 + 1] = e.sh[b + 4];
      sh1b[i * 3 + 2] = e.sh[b + 5];
      sh1c[i * 3] = e.sh[b + 6];
      sh1c[i * 3 + 1] = e.sh[b + 7];
      sh1c[i * 3 + 2] = e.sh[b + 8];
    }

    // 3D covariance from world-space scales + normalized quaternion (rotations are [x,y,z,w]).
    packCovariance(
      e.rotations[i * 4],
      e.rotations[i * 4 + 1],
      e.rotations[i * 4 + 2],
      e.rotations[i * 4 + 3],
      e.scales[i * 3],
      e.scales[i * 3 + 1],
      e.scales[i * 3 + 2],
      covA,
      covB,
      i,
    );
  }

  // --- Base quad: 4 corners in [-2,2]², two triangles. The corner is the local gaussian coordinate. ---
  const geo = new THREE.InstancedBufferGeometry();
  const corners = new Float32Array([
    -2,
    -2, // 0 bottom-left
    2,
    -2, //  1 bottom-right
    2,
    2, //   2 top-right
    -2,
    2, //  3 top-left
  ]);
  geo.setAttribute("corner", new THREE.BufferAttribute(corners, 2));
  geo.setIndex([0, 1, 2, 0, 2, 3]);

  // Instanced attributes (dynamic — the depth sort rewrites them each camera move).
  const centerAttr = new THREE.InstancedBufferAttribute(centers, 3);
  const covAAttr = new THREE.InstancedBufferAttribute(covA, 3);
  const covBAttr = new THREE.InstancedBufferAttribute(covB, 3);
  const rgbaAttr = new THREE.InstancedBufferAttribute(rgba, 4);
  const sh1aAttr = new THREE.InstancedBufferAttribute(sh1a, 3);
  const sh1bAttr = new THREE.InstancedBufferAttribute(sh1b, 3);
  const sh1cAttr = new THREE.InstancedBufferAttribute(sh1c, 3);
  for (const a of [centerAttr, covAAttr, covBAttr, rgbaAttr, sh1aAttr, sh1bAttr, sh1cAttr])
    a.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("center", centerAttr);
  geo.setAttribute("covA", covAAttr);
  geo.setAttribute("covB", covBAttr);
  geo.setAttribute("splatRgba", rgbaAttr);
  geo.setAttribute("sh1a", sh1aAttr);
  geo.setAttribute("sh1b", sh1bAttr);
  geo.setAttribute("sh1c", sh1cAttr);
  geo.instanceCount = count;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uFocal: { value: new THREE.Vector2(1, 1) },
      uScale: { value: 1.0 }, // global size tuning knob
      // ~ (2 / 1080px)² — a sub-pixel NDC floor so tiny splats stay ≥ ~1px and anti-alias.
      uLowpass: { value: 3.4e-6 },
      uCamPos: { value: new THREE.Vector3() },
      ...(opts.light ? { uLight: opts.light } : {}),
    },
    defines: opts.light ? { LIT: "" } : {},
    toneMapped: !!opts.light,
    vertexShader: SPLAT_VERTEX_SHADER,
    fragmentShader: SPLAT_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
    // THE reason this renderer drew nothing for its entire life. A material defaults to `FrontSide`,
    // which makes three enable GL_CULL_FACE with cullFace=BACK. Every splat is a screen-space quad whose
    // vertices are placed by the vertex shader from the projected ellipse axes, so its winding is decided
    // by the SIGN of an eigenvector — not by the base quad's index order — and the rasteriser was
    // discarding all 2171 instances of it as back-facing. (Verified live: the draw call issued with
    // `cull: true, cullFace: 1029` and produced zero pixels.) A splat has no front or back; saying so is
    // both the fix and the truth.
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  // Order-dependent alpha blending: never frustum-cull (would desync the sort), tag for the viewport.
  mesh.frustumCulled = false;
  mesh.userData.featureId = e.featureId;
  mesh.userData.primitiveKind = e.kind;

  // A splat cloud has NO `position` attribute — the vertex shader places each quad from `center` and the
  // projected covariance — so three cannot derive bounds for it, and anything that measures the scene
  // (`Box3.setFromObject`, a camera fit) silently gets an empty or NaN box and frames the wrong thing.
  // State the bounds explicitly: the centres, grown by ~3σ so the visible falloff is inside them.
  {
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const grow = 3 * Math.max(e.scales[i * 3], e.scales[i * 3 + 1], e.scales[i * 3 + 2]);
      p.set(e.positions[i * 3], e.positions[i * 3 + 1], e.positions[i * 3 + 2]);
      box.expandByPoint(p.clone().subScalar(grow));
      box.expandByPoint(p.clone().addScalar(grow));
    }
    if (count > 0) {
      geo.boundingBox = box;
      geo.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
      // three recomputes whenever these are null; keep it from clearing what only we can know.
      geo.computeBoundingBox = () => {};
      geo.computeBoundingSphere = () => {};
    }
  }

  // ===============================================================================================
  // Per-frame update: (1) refresh the projection focal uniforms, (2) depth-sort back-to-front.
  // ===============================================================================================

  // --- Depth-sort state (mirrors primitives.ts::buildSplat, generalized to the instanced layout). ---
  const distances = new Float32Array(count); // camera distance per splat (reused each sort)
  const order = new Uint32Array(count); // index permutation (reused; sorted each move)
  for (let i = 0; i < count; i++) order[i] = i;
  const BINS = 65536;
  const binCounts = new Uint32Array(BINS);

  // Scratch buffers so the reorder is alloc-free per frame.
  const scratchCenter = new Float32Array(count * 3);
  const scratchCovA = new Float32Array(count * 3);
  const scratchCovB = new Float32Array(count * 3);
  const scratchRgba = new Float32Array(count * 4);
  const scratchSh1a = hasSh ? new Float32Array(count * 3) : null;
  const scratchSh1b = hasSh ? new Float32Array(count * 3) : null;
  const scratchSh1c = hasSh ? new Float32Array(count * 3) : null;

  const lastCamPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  const camPos = new THREE.Vector3();
  // The sort runs over `centers`, which are MODEL-space, so the camera has to be brought into model space
  // to be compared with them. That is the identity only while the cloud sits at the scene root — and the
  // electron-density cloud does not: it carries the rigid motion of the molecule it belongs to on its own
  // transform. Sorting a rotated cloud against the raw world camera position orders it back-to-front for a
  // pose it no longer has, and the blend comes out wrong in exactly the way the sort exists to prevent.
  // Doing it in model space also means the sort refreshes when the MODEL turns under a still camera.
  const localCamPos = new THREE.Vector3();
  const invModel = new THREE.Matrix4();
  // Re-sort once the camera has moved ~1% of the cloud's own extent. A fixed millimetre threshold was
  // wrong by orders of magnitude for the two scales this renderer actually serves — a captured splat scene
  // is metres/millimetres across, an electron-density cloud is a few ÅNGSTRÖM — and on the small one it
  // meant the back-to-front order effectively froze while you orbited, so the blend visibly wrong-ordered.
  let spanX = 0,
    spanY = 0,
    spanZ = 0;
  if (count > 0) {
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < count; i++) {
      const x = centers[i * 3],
        y = centers[i * 3 + 1],
        z = centers[i * 3 + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    spanX = maxX - minX;
    spanY = maxY - minY;
    spanZ = maxZ - minZ;
  }
  const extent = Math.max(spanX, spanY, spanZ, 1e-3);
  const MOVE_EPS2 = Math.max(1e-8, (extent * 0.01) ** 2);
  const LARGE = 300000; // above this, throttle sorting to ~5Hz instead of per-move
  let lastSortMs = 0;

  const doSort = () => {
    const cx = localCamPos.x;
    const cy = localCamPos.y;
    const cz = localCamPos.z;
    for (let i = 0; i < count; i++) {
      const px = centers[i * 3] - cx;
      const py = centers[i * 3 + 1] - cy;
      const pz = centers[i * 3 + 2] - cz;
      distances[i] = px * px + py * py + pz * pz;
    }
    // Sort the permutation farthest-first so alpha compositing is correct front-over-back: a counting sort over
    // 65 536 bins of distance (linear in the splats, as splat viewers sort; a comparator sort of a million splats
    // took about a second). Splats in one bin are a 1/65 536 of the cloud's depth apart: their order does not show.
    let dMin = Infinity,
      dMax = -Infinity;
    for (let i = 0; i < count; i++) {
      const d = Math.sqrt(distances[i]);
      distances[i] = d;
      if (d < dMin) dMin = d;
      if (d > dMax) dMax = d;
    }
    const k = (BINS - 1) / Math.max(dMax - dMin, 1e-12);
    binCounts.fill(0);
    for (let i = 0; i < count; i++) binCounts[BINS - 1 - (((distances[i] - dMin) * k) | 0)]++;
    for (let b = 1; b < BINS; b++) binCounts[b] += binCounts[b - 1];
    for (let i = count - 1; i >= 0; i--) order[--binCounts[BINS - 1 - (((distances[i] - dMin) * k) | 0)]] = i;

    // Gather every instance attribute through the permutation into scratch, then copy back in one pass.
    for (let i = 0; i < count; i++) {
      const s = order[i];
      scratchCenter[i * 3] = centers[s * 3];
      scratchCenter[i * 3 + 1] = centers[s * 3 + 1];
      scratchCenter[i * 3 + 2] = centers[s * 3 + 2];
      scratchCovA[i * 3] = covA[s * 3];
      scratchCovA[i * 3 + 1] = covA[s * 3 + 1];
      scratchCovA[i * 3 + 2] = covA[s * 3 + 2];
      scratchCovB[i * 3] = covB[s * 3];
      scratchCovB[i * 3 + 1] = covB[s * 3 + 1];
      scratchCovB[i * 3 + 2] = covB[s * 3 + 2];
      scratchRgba[i * 4] = rgba[s * 4];
      scratchRgba[i * 4 + 1] = rgba[s * 4 + 1];
      scratchRgba[i * 4 + 2] = rgba[s * 4 + 2];
      scratchRgba[i * 4 + 3] = rgba[s * 4 + 3];
      if (hasSh) {
        scratchSh1a[i * 3] = sh1a[s * 3];
        scratchSh1a[i * 3 + 1] = sh1a[s * 3 + 1];
        scratchSh1a[i * 3 + 2] = sh1a[s * 3 + 2];
        scratchSh1b[i * 3] = sh1b[s * 3];
        scratchSh1b[i * 3 + 1] = sh1b[s * 3 + 1];
        scratchSh1b[i * 3 + 2] = sh1b[s * 3 + 2];
        scratchSh1c[i * 3] = sh1c[s * 3];
        scratchSh1c[i * 3 + 1] = sh1c[s * 3 + 1];
        scratchSh1c[i * 3 + 2] = sh1c[s * 3 + 2];
      }
    }
    centers.set(scratchCenter);
    covA.set(scratchCovA);
    covB.set(scratchCovB);
    rgba.set(scratchRgba);

    centerAttr.needsUpdate = true;
    covAAttr.needsUpdate = true;
    covBAttr.needsUpdate = true;
    rgbaAttr.needsUpdate = true;
    if (hasSh) {
      sh1a.set(scratchSh1a);
      sh1b.set(scratchSh1b);
      sh1c.set(scratchSh1c);
      sh1aAttr.needsUpdate = true;
      sh1bAttr.needsUpdate = true;
      sh1cAttr.needsUpdate = true;
    }
  };

  const update = (camera: THREE.Camera) => {
    if (count === 0) return;

    // (1) Projection focal factors = projectionMatrix diagonal (P00, P11). The viewport already calls
    //     camera.updateProjectionMatrix() before drawing, so these are current. Works for any camera
    //     with a valid projection matrix; PerspectiveCamera is the expected case.
    const pm = (camera as THREE.PerspectiveCamera).projectionMatrix;
    if (pm) {
      mat.uniforms.uFocal.value.set(pm.elements[0], pm.elements[5]);
    }

    // (2) Depth sort — gated on RELATIVE camera motion (and throttled for very large clouds). The gate is
    //     measured in the cloud's own frame, so a molecule turning under a still camera re-sorts too.
    camera.getWorldPosition(camPos);
    mesh.updateWorldMatrix(true, false);
    localCamPos.copy(camPos).applyMatrix4(invModel.copy(mesh.matrixWorld).invert());
    // The camera in model space drives view-dependent SH color; refresh every frame (cheap).
    mat.uniforms.uCamPos.value.copy(localCamPos);
    if (count > LARGE) {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (now - lastSortMs < 200) return;
      lastSortMs = now;
      doSort();
      lastCamPos.copy(localCamPos);
      return;
    }
    if (localCamPos.distanceToSquared(lastCamPos) < MOVE_EPS2) return;
    doSort();
    lastCamPos.copy(localCamPos);
  };

  return {
    object: mesh,
    update,
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}
