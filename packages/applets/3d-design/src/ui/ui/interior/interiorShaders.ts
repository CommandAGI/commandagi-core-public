/**
 * The GLSL of the lit interior (./interiorStudio.ts): the luminaires' shadow distances, the bake of their light into
 * the floor's map and the room's volume, the patch every physically based material takes while the interior draws,
 * and the screen passes. Units: positions mm, distances in an illuminance m, illuminance lux / 100 in the baked
 * textures (half floats hold the sun's 100 000 lx so).
 */

/** How many lights one bake pass reads: 16 keeps the uniforms under WebGL2's guaranteed 224 vectors. */
export const BAKE_GROUP = 16;
/** Baked illuminance is stored in hectolux. */
export const BAKE_UNIT = 100;

/** The distance from a light to what it sees, in metres (red), for any mesh, batch or instance. */
export const DISTANCE_VERTEX = /* glsl */ `
#include <common>
#include <batching_pars_vertex>
varying vec3 vW;
void main() {
  #include <batching_vertex>
  #include <begin_vertex>
  vec4 w = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
    w = batchingMatrix * w;
  #endif
  #ifdef USE_INSTANCING
    w = instanceMatrix * w;
  #endif
  w = modelMatrix * w;
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
export const DISTANCE_FRAGMENT = /* glsl */ `
uniform vec3 uFrom;
uniform float uOrtho;
uniform vec3 uDir;
varying vec3 vW;
void main() {
  // A point light's distance, or along the sun's direction for the orthographic sun.
  float d = uOrtho > 0.5 ? dot( vW - uFrom, uDir ) : length( vW - uFrom );
  gl_FragColor = vec4( d * 0.001, 0.0, 0.0, 1.0 );
}`;

export const FULLSCREEN_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

/**
 * The shared part of a bake pass: each light of the group's illuminance at a point with a normal, its shadow found by
 * a percentage-closer search whose radius follows the luminaire's size (soft shadows: PCSS, Fernando 2005).
 */
const BAKE_LIGHTS = /* glsl */ `
#define GROUP ${BAKE_GROUP}
uniform int uCount;
uniform vec3 uPos[GROUP];
uniform vec3 uAim[GROUP];
uniform vec3 uColor[GROUP];      // lumens × the colour (luminance 1), so cd = uColor × cd/lm: what it sends down
uniform vec3 uColorUp[GROUP];    // the same for what it sends up (a window's: the ground's light outside, not the sky's)
uniform float uSize[GROUP];      // the luminous opening's half size, m
uniform float uRow[GROUP];       // the distribution's row
uniform float uRange[GROUP];     // beyond it the light adds nothing worth a shadow lookup, m
uniform mat4 uMat[GROUP];        // world (mm) → the light's clip space
uniform float uTanHalf;          // the shadow camera's half angle's tangent
uniform highp sampler2DArray uShadow;
uniform sampler2D uProfiles;
uniform float uProfileRows;

const vec2 POISSON[12] = vec2[](
  vec2(-0.326, -0.406), vec2(-0.840, -0.074), vec2(-0.696, 0.457), vec2(-0.203, 0.621),
  vec2(0.962, -0.195), vec2(0.473, -0.480), vec2(0.519, 0.767), vec2(0.185, -0.893),
  vec2(0.507, 0.064), vec2(0.896, 0.412), vec2(-0.322, -0.933), vec2(-0.792, -0.598));

float hash12( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }

float visibility( int i, vec3 p, float dR ) {
  vec4 c = uMat[i] * vec4( p, 1.0 );
  if ( c.w <= 0.0 ) return 1.0;
  vec3 ndc = c.xyz / c.w;
  if ( abs( ndc.x ) > 1.0 || abs( ndc.y ) > 1.0 ) return 1.0;
  vec2 uv = ndc.xy * 0.5 + 0.5;
  float layer = float( i );
  // The size of one metre at the receiver, in the map's uv.
  float perM = 0.5 / ( uTanHalf * dR );
  float bias = 0.015 + 0.004 * dR;
  // The blockers within the light's size of the line to it.
  float search = uSize[i] * perM;
  float rot = hash12( p.xy * 0.013 + p.z * 0.007 ) * 6.2831853;
  mat2 R = mat2( cos( rot ), sin( rot ), -sin( rot ), cos( rot ) );
  float blockers = 0.0, sum = 0.0;
  for ( int k = 0; k < 6; k++ ) {
    float d = texture( uShadow, vec3( uv + R * POISSON[k] * search, layer ) ).r;
    if ( d > 0.0 && d < dR - bias ) { blockers += 1.0; sum += d; }
  }
  if ( blockers == 0.0 ) return 1.0;
  float dB = sum / blockers;
  float penumbra = uSize[i] * ( dR - dB ) / max( dB, 0.05 );
  float r = max( penumbra * perM, 1.5 / 512.0 );
  float lit = 0.0;
  for ( int k = 0; k < 12; k++ ) {
    float d = texture( uShadow, vec3( uv + R * POISSON[k] * r, layer ) ).r;
    lit += ( d <= 0.0 || d >= dR - bias ) ? 1.0 : 0.0;
  }
  return lit / 12.0;
}

// The illuminance (hectolux) on a surface of normal n, and per light the direction it comes from with its normal-incidence
// illuminance, summed into a 6-axis cube (the volume) by the caller.
vec3 lightAt( int i, vec3 p, out vec3 toLight, out float dR ) {
  vec3 d = uPos[i] - p;
  float r = length( d );
  dR = r * 0.001;
  toLight = d / max( r, 1e-3 );
  if ( dR > uRange[i] ) return vec3( 0.0 );
  float cosA = clamp( dot( -toLight, uAim[i] ), -1.0, 1.0 );
  float theta = acos( cosA ) / 3.14159265;
  float cdPerLm = texture( uProfiles, vec2( theta * ( 90.0 / 91.0 ) + 0.5 / 91.0, ( uRow[i] + 0.5 ) / uProfileRows ) ).r;
  if ( cdPerLm <= 0.0 ) return vec3( 0.0 );
  // The light toward a point above the source travels up: a window passes the ground's light that way.
  vec3 col = mix( uColorUp[i], uColor[i], smoothstep( -0.02, 0.02, toLight.z ) );
  return col * cdPerLm / ( dR * dR ) / ${BAKE_UNIT}.0;
}
`;

/**
 * The floor's map, or the ceiling's: the illuminance on the floor's top (upward normal, `uFace` 1) or on the ceiling's
 * underside (downward, `uFace` −1), each texel at the plane, so a light just under a ceiling (an uplight, a pendant's
 * upward share, a window's head) lights it: the volume's top layer is half a voxel down, under such a light.
 */
export const BAKE_FLOOR_FRAGMENT = /* glsl */ `
${BAKE_LIGHTS}
uniform vec4 uRect;   // the floor's min x, min y, size x, size y (mm)
uniform float uZ;     // the plane's height: the floor's top or the ceiling's underside
uniform float uFace;  // 1: the floor, facing up; −1: the ceiling, facing down
varying vec2 vUv;
void main() {
  vec3 p = vec3( uRect.xy + vUv * uRect.zw, uZ + 25.0 * uFace );
  vec3 sum = vec3( 0.0 );
  for ( int i = 0; i < GROUP; i++ ) {
    if ( i >= uCount ) break;
    vec3 l; float dR;
    vec3 e = lightAt( i, p, l, dR );
    float c = l.z * uFace;
    if ( c <= 0.0 || dot( e, e ) == 0.0 ) continue;
    sum += e * c * visibility( i, p, dR );
  }
  gl_FragColor = vec4( sum, 1.0 );
}`;

/** One layer of one face of the volume: the illuminance on a surface facing that axis, at each voxel's centre. */
export const BAKE_VOLUME_FRAGMENT = /* glsl */ `
${BAKE_LIGHTS}
uniform vec3 uMin;    // the volume's corner (mm)
uniform vec3 uStep;   // a voxel's size (mm)
uniform vec2 uCells;  // voxels along x and y
uniform float uLayer; // the voxel layer along z
uniform vec3 uAxis;   // the face's normal
varying vec2 vUv;
void main() {
  vec3 p = uMin + vec3( ( floor( vUv * uCells ) + 0.5 ) * uStep.xy, ( uLayer + 0.5 ) * uStep.z );
  vec3 sum = vec3( 0.0 );
  for ( int i = 0; i < GROUP; i++ ) {
    if ( i >= uCount ) break;
    vec3 l; float dR;
    vec3 e = lightAt( i, p, l, dR );
    float c = dot( l, uAxis );
    if ( c <= 0.0 || dot( e, e ) == 0.0 ) continue;
    sum += e * c * visibility( i, p, dR );
  }
  gl_FragColor = vec4( sum, 1.0 );
}`;

/** The sun's beam: one orthographic distance map over the room, sharp (the sun is 0.53° wide: a penumbra of ~1 cm/m). */
const BAKE_SUN = /* glsl */ `
uniform vec3 uSunDir;     // toward the sun
uniform vec3 uSunColor;   // its direct normal illuminance × colour, hectolux
uniform mat4 uSunMat;
uniform sampler2D uSunMap;
uniform vec3 uSunFrom;    // the map's origin plane point (mm)
uniform float uSunTexel;  // one texel, m
float sunVisible( vec3 p ) {
  vec4 c = uSunMat * vec4( p, 1.0 );
  vec2 uv = c.xy * 0.5 + 0.5;
  if ( any( lessThan( uv, vec2( 0.0 ) ) ) || any( greaterThan( uv, vec2( 1.0 ) ) ) ) return 1.0;
  // The distance along the beam from the map's plane: toward the sun is negative.
  float dR = dot( p - uSunFrom, -uSunDir ) * 0.001;
  float bias = 0.02;
  float lit = 0.0;
  for ( int k = 0; k < 4; k++ ) {
    vec2 o = vec2( float( k & 1 ) - 0.5, float( k >> 1 ) - 0.5 ) * uSunTexel * 1.5;
    float d = texture2D( uSunMap, uv + o ).r;
    lit += ( d <= 0.0 || d >= dR - bias ) ? 1.0 : 0.0;
  }
  return lit * 0.25;
}
`;
export const BAKE_SUN_FLOOR_FRAGMENT = /* glsl */ `
${BAKE_SUN}
uniform vec4 uRect;
uniform float uZ;
varying vec2 vUv;
void main() {
  vec3 p = vec3( uRect.xy + vUv * uRect.zw, uZ + 25.0 );
  gl_FragColor = vec4( uSunColor * max( uSunDir.z, 0.0 ) * sunVisible( p ), 1.0 );
}`;
export const BAKE_SUN_VOLUME_FRAGMENT = /* glsl */ `
${BAKE_SUN}
uniform vec3 uMin;
uniform vec3 uStep;
uniform vec2 uCells;
uniform float uLayer;
uniform vec3 uAxis;
varying vec2 vUv;
void main() {
  vec3 p = uMin + vec3( ( floor( vUv * uCells ) + 0.5 ) * uStep.xy, ( uLayer + 0.5 ) * uStep.z );
  gl_FragColor = vec4( uSunColor * max( dot( uSunDir, uAxis ), 0.0 ) * sunVisible( p ), 1.0 );
}`;

/** The uniforms every patched material shares (one object, so a change reaches every program). */
export const PATCH_PARS = /* glsl */ `
varying vec3 vIntWorld;
uniform sampler2D intFloorMap;
uniform vec4 intFloorRect;
uniform float intFloorZ;
uniform sampler2D intCeilMap;      // the ceiling's underside, over the floor's rect
uniform float intCeilZ;
uniform float intCeilOn;
uniform highp sampler3D intVolume;
uniform vec3 intVolMin;
uniform vec3 intVolSize;
uniform vec3 intVolStep;
uniform vec4 intProbe[4];          // xyz (mm), w: 1 when the probe is there
uniform vec3 intProbeCube[24];     // each probe's bounce: irradiance on +x, −x, +y, −y, +z, −z (lux)
uniform sampler2D intProbeMap1;
uniform sampler2D intProbeMap2;
uniform sampler2D intProbeMap3;
uniform vec3 intBoxMin;
uniform vec3 intBoxMax;
uniform sampler2D intMirror;
uniform mat4 intMirrorMatrix;
uniform float intMirrorOn;
uniform vec2 intMirrorTexel;
uniform float intEmissive;         // cd/m² per unit of emissive intensity
uniform vec3 intWear;              // dust, grime, stains
uniform vec4 intLanes[8];          // traffic lanes: x0, y0, x1, y1 (mm)
uniform float intLaneWidth[8];
uniform int intLaneCount;

float intHash( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
float intNoise( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( intHash( i ), intHash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( intHash( i + vec2( 0.0, 1.0 ) ), intHash( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
float intFbm( vec2 p ) { return 0.5 * intNoise( p ) + 0.25 * intNoise( p * 2.03 ) + 0.125 * intNoise( p * 4.01 ) + 0.0625 * intNoise( p * 8.07 ); }

// The room's use over a surface: settled dust on what faces up, grime where things meet the floor, and on the floor its
// concrete slab variation, saw-cut expansion joints, trowel/aggregate micro-texture, stains and the lanes the tyres wear.
// Changes the base colour and the roughness only, as a detail map would.
void interiorWear( vec3 p, vec3 n, inout vec3 albedo, inout float rough ) {
  vec2 q = p.xy * 0.001; // metres
  float floorZ = intFloorZ;
  bool onFloor = n.z > 0.95 && abs( p.z - floorZ ) < 4.0;
  if ( onFloor ) {
    float pxM = length( fwidth( q ) );
    // Domain-warped power-trowel clouds & curing patches: a poured industrial concrete slab is never one flat grey tone.
    vec2 warp = vec2( intNoise( q * 0.22 + 3.1 ) - 0.5, intNoise( q * 0.22 + 9.7 ) - 0.5 ) * 1.45;
    float cloud = intFbm( ( q + warp ) * 0.11 + 7.3 ) - 0.5;
    float med = intFbm( ( q + warp * 0.35 ) * 0.68 + 1.7 ) - 0.5;
    float swirl = intFbm( q * 2.4 + vec2( cloud * 3.2, -med * 2.8 ) ) - 0.5;
    float gritFade = 1.0 - smoothstep( 0.015, 0.14, pxM );
    float grit = ( intNoise( q * 16.0 + 5.1 ) - 0.5 ) * gritFade;
    // Per-slab pouring batch tint & brightness variation (3.75 x 5.0 m ACI 302 saw-cut panel grid).
    vec2 slabIdx = floor( vec2( q.x / 3.75, q.y / 5.0 ) );
    float slabShift = ( intHash( slabIdx + vec2( 17.3, 41.9 ) ) - 0.5 ) * 0.07;
    vec3 mineralTint = vec3( 1.0 + 0.045 * cloud + 0.02 * med, 1.0 + 0.025 * cloud, 1.0 - 0.035 * cloud );
    albedo *= mineralTint * ( 1.0 + slabShift + 0.30 * cloud + 0.12 * med + 0.065 * swirl + 0.045 * grit );
    rough = clamp( rough * ( 1.0 + 0.32 * cloud - 0.14 * swirl + 0.08 * grit ), 0.06, 0.98 );
    // Crisp anti-aliased saw-cut expansion joint grid (3.75 m x 5.0 m panels) with subtle chamfered edge wear.
    float jx = abs( fract( q.x / 3.75 + 0.5 ) - 0.5 ) * 3.75;
    float jy = abs( fract( q.y / 5.0 + 0.5 ) - 0.5 ) * 5.0;
    float jd = min( jx, jy );
    float jFade = 1.0 - smoothstep( 0.03, 0.24, pxM );
    float jointGroove = ( 1.0 - smoothstep( 0.004, 0.014 + pxM * 0.4, jd ) ) * jFade;
    float jointEdge = ( 1.0 - smoothstep( 0.012, 0.055 + pxM * 0.5, jd ) ) * ( 0.45 + 0.55 * intNoise( q * 6.0 ) ) * jFade;
    albedo *= 1.0 - 0.28 * jointGroove - 0.05 * jointEdge;
    rough = mix( rough, 0.96, 0.65 * jointGroove );
    // Stains & oil/scuff roughness modulation: large soft traffic wear patches, localized oil/coolant spots, & baseline wear.
    float stainLevel = max( intWear.z, 0.16 );
    float patchy = smoothstep( 0.50, 0.84, intFbm( ( q + warp * 0.5 ) * 0.38 + 3.1 ) );
    float spots = smoothstep( 0.78, 0.94, intFbm( q * 2.5 + 11.0 ) );
    float scuffStreak = smoothstep( 0.64, 0.88, intNoise( vec2( q.x * 0.45, q.y * 4.2 ) + warp * 0.6 ) ) * patchy;
    float stain = stainLevel * ( 0.24 * patchy + 0.38 * spots + 0.14 * scuffStreak );
    albedo *= 1.0 - stain;
    rough = mix( rough, max( 0.18, rough * 0.55 ), spots * stainLevel );
    rough = mix( rough, min( 0.97, rough + 0.12 ), scuffStreak * stainLevel );
    // Tyre lanes: darker, polished where the wheels run, with the two wheel tracks of a truck.
    for ( int k = 0; k < 8; k++ ) {
      if ( k >= intLaneCount ) break;
      vec2 a = intLanes[k].xy * 0.001, b = intLanes[k].zw * 0.001;
      vec2 ab = b - a; float t = clamp( dot( q - a, ab ) / max( dot( ab, ab ), 1e-6 ), 0.0, 1.0 );
      float d = length( q - ( a + ab * t ) ), w = intLaneWidth[k] * 0.0005;
      float lane = 1.0 - smoothstep( w * 0.6, w, d );
      float tracks = exp( -pow( ( d - w * 0.35 ) / ( w * 0.08 ), 2.0 ) ) + exp( -pow( ( d - w * 0.1 ) / ( w * 0.08 ), 2.0 ) ) * 0.4;
      float streak = 0.6 + 0.4 * intNoise( vec2( dot( q, normalize( ab ) ) * 0.8, d * 30.0 ) );
      albedo *= 1.0 - lane * 0.08 - tracks * streak * 0.22;
      rough = mix( rough, rough * 0.62, lane * 0.65 );
    }
    return;
  }
  // Every other surface: a painted wall, a ceiling, a cabinet's side is never one flat tone. Soft clouds of tone and
  // gloss at the room's scale (handling, fading, a patch painted later) and a finer mottle, on the plane the surface
  // most nearly lies in.
  vec3 an = abs( n );
  vec2 wq = ( an.z > 0.6 ? p.xy : an.x > an.y ? p.yz : p.xz ) * 0.001;
  float wpx = length( fwidth( wq ) );
  float broad = intFbm( wq * 0.85 + 2.3 ) - 0.5;
  float fineV = ( intNoise( wq * 9.0 + 5.7 ) - 0.5 ) * ( 1.0 - smoothstep( 0.03, 0.12, wpx ) );
  albedo *= 1.0 + 0.13 * broad + 0.035 * fineV;
  rough = clamp( rough * ( 1.0 + 0.2 * broad - 0.08 * fineV ), 0.04, 1.0 );
  float h = ( p.z - floorZ ) * 0.001;
  // A wall darkens toward the ceiling's corner and the floor's, where the room's own surfaces shade it (the bounce the
  // 0.5 m light volume is too coarse to draw).
  if ( abs( n.z ) < 0.5 ) {
    float toTop = ( intBoxMax.z - p.z ) * 0.001;
    albedo *= 1.0 - 0.16 * ( 1.0 - smoothstep( 0.0, 0.9, toTop ) ) - 0.1 * ( 1.0 - smoothstep( 0.0, 0.5, h ) );
  }
  // Grime: the foot of a wall, a column, a guard: darker up to about 0.4 m, ragged; a room in use always has a little.
  if ( abs( n.z ) < 0.5 && h < 0.6 ) {
    float edge = 0.25 + 0.2 * intFbm( vec2( p.x + p.y, p.z ) * 0.004 );
    float g = max( intWear.y, 0.22 ) * ( 1.0 - smoothstep( 0.0, edge, h ) );
    albedo *= 1.0 - 0.35 * g;
    rough = mix( rough, 1.0, 0.3 * g );
  }
  // Scuffs where feet, chairs and trolleys rub a wall (about 0.1 to 1 m up): dark streaks along it, here and there.
  if ( abs( n.z ) < 0.5 && h > 0.05 && h < 1.1 ) {
    float alongW = an.x > an.y ? p.y : p.x;
    float streak = smoothstep( 0.72, 0.95, intNoise( vec2( alongW * 0.0035, h * 9.0 ) ) ) * smoothstep( 0.55, 0.8, intFbm( vec2( alongW * 0.0007, 1.3 ) ) );
    albedo *= 1.0 - 0.16 * streak;
    rough = mix( rough, rough * 0.8, streak );
  }
  // A ceiling: faint rings where water once came through, and the dust a lamp's draught leaves.
  if ( n.z < -0.6 ) {
    float ring = smoothstep( 0.8, 0.9, intFbm( p.xy * 0.0006 + 9.1 ) );
    albedo *= 1.0 - 0.07 * ring;
  }
  // Dust on what faces up (beams' flanges, ducts' tops, machines' lids): lighter, greyer and rougher.
  if ( n.z > 0.6 && h > 0.5 ) {
    float d = max( intWear.x, 0.12 ) * smoothstep( 0.6, 1.0, n.z ) * ( 0.6 + 0.4 * intFbm( q * 4.0 ) );
    albedo = mix( albedo, vec3( 0.42, 0.40, 0.37 ), 0.55 * d );
    rough = mix( rough, 0.95, d );
  }
}

// The relief of a surface the scene drew flat (mm): a slab's trowelled undulation and its aggregate, a wall's or a
// panel's long waviness and its paint's orange peel. Read as a bump (its screen derivatives tilt the normal), so a
// light's reflection wanders over a large plane as it does over a real one. Each octave fades out below a pixel.
float interiorHeight( vec3 p, vec3 n ) {
  vec3 an = abs( n );
  vec2 wq = ( an.z > 0.6 ? p.xy : an.x > an.y ? p.yz : p.xz ) * 0.001;
  float wpx = length( fwidth( wq ) );
  float onFloor = ( n.z > 0.95 && abs( p.z - intFloorZ ) < 4.0 ) ? 1.0 : 0.0;
  float wave = ( intFbm( wq * 1.3 + 4.1 ) - 0.5 ) * mix( 0.9, 1.6, onFloor );
  float mid = ( intNoise( wq * 14.0 + 1.9 ) - 0.5 ) * 0.12 * ( 1.0 - smoothstep( 0.02, 0.07, wpx ) );
  float peel = ( intNoise( wq * 160.0 ) - 0.5 ) * mix( 0.05, 0.03, onFloor ) * ( 1.0 - smoothstep( 0.0015, 0.006, wpx ) );
  return wave + mid + peel;
}

vec3 intCube( vec3 n, vec3 px, vec3 nx, vec3 py, vec3 ny, vec3 pz, vec3 nz ) {
  vec3 n2 = n * n;
  return n2.x * ( n.x > 0.0 ? px : nx ) + n2.y * ( n.y > 0.0 ? py : ny ) + n2.z * ( n.z > 0.0 ? pz : nz );
}

vec3 intVolumeFace( vec3 c, float face ) {
  float nz = intVolSize.z;
  float z = clamp( c.z, 0.5 / nz, 1.0 - 0.5 / nz );
  return texture( intVolume, vec3( c.xy, ( face + z ) / 6.0 ) ).rgb;
}

// The luminaires' and the daylight's illuminance (lux) on a surface at p facing n: the floor's map on the floor, the
// volume elsewhere, read half a voxel out along the normal so a surface does not read the solid it bounds.
vec3 interiorDirect( vec3 p, vec3 n ) {
  if ( intFloorRect.z > 0.0 && n.z > 0.95 && abs( p.z - intFloorZ ) < 4.0 ) {
    vec2 uv = ( p.xy - intFloorRect.xy ) / intFloorRect.zw;
    if ( all( greaterThanEqual( uv, vec2( 0.0 ) ) ) && all( lessThanEqual( uv, vec2( 1.0 ) ) ) )
      return texture2D( intFloorMap, uv ).rgb * ${BAKE_UNIT}.0;
  }
  if ( intCeilOn > 0.5 && n.z < -0.95 && abs( p.z - intCeilZ ) < 40.0 ) {
    vec2 uv = ( p.xy - intFloorRect.xy ) / intFloorRect.zw;
    if ( all( greaterThanEqual( uv, vec2( 0.0 ) ) ) && all( lessThanEqual( uv, vec2( 1.0 ) ) ) )
      return texture2D( intCeilMap, uv ).rgb * ${BAKE_UNIT}.0;
  }
  if ( intVolSize.x <= 0.0 ) return vec3( 0.0 );
  vec3 q = p + n * 0.5 * intVolStep;
  vec3 c = ( q - intVolMin ) / ( intVolSize * intVolStep );
  if ( any( lessThan( c, vec3( 0.0 ) ) ) || any( greaterThan( c, vec3( 1.0 ) ) ) ) return vec3( 0.0 );
  return intCube( n, intVolumeFace( c, 0.0 ), intVolumeFace( c, 1.0 ), intVolumeFace( c, 2.0 ),
    intVolumeFace( c, 3.0 ), intVolumeFace( c, 4.0 ), intVolumeFace( c, 5.0 ) ) * ${BAKE_UNIT}.0;
}

// The light the room's surfaces send back (its probes' irradiance with the luminaires left out), nearest probes first.
vec3 interiorBounce( vec3 p, vec3 n ) {
  vec3 sum = vec3( 0.0 ); float wsum = 0.0;
  for ( int k = 0; k < 4; k++ ) {
    if ( intProbe[k].w < 0.5 ) continue;
    float d = length( ( p - intProbe[k].xyz ).xy ) * 0.001;
    float w = 1.0 / ( 1.0 + d * d * 0.05 );
    w *= w;
    sum += w * intCube( n, intProbeCube[k * 6], intProbeCube[k * 6 + 1], intProbeCube[k * 6 + 2], intProbeCube[k * 6 + 3], intProbeCube[k * 6 + 4], intProbeCube[k * 6 + 5] );
    wsum += w;
  }
  return wsum > 0.0 ? sum / wsum : vec3( 0.0 );
}

// A direction from p, projected on the room's box as seen from a probe (parallax-corrected reflections).
vec3 intBoxProject( vec3 dir, vec3 p, vec3 probe ) {
  // No axis of the direction is exactly 0: a ray along a wall would divide 0 by 0.
  dir = dir + vec3( dir.x >= 0.0 ? 1e-5 : -1e-5, dir.y >= 0.0 ? 1e-5 : -1e-5, dir.z >= 0.0 ? 1e-5 : -1e-5 );
  vec3 rbmax = ( intBoxMax - p ) / dir;
  vec3 rbmin = ( intBoxMin - p ) / dir;
  vec3 rbminmax = vec3( dir.x > 0.0 ? rbmax.x : rbmin.x, dir.y > 0.0 ? rbmax.y : rbmin.y, dir.z > 0.0 ? rbmax.z : rbmin.z );
  float t = min( min( rbminmax.x, rbminmax.y ), rbminmax.z );
  return normalize( p + dir * max( t, 0.0 ) - probe );
}
`;

/** getIBLRadiance over the room's probes, each projected on the room's box. Replaces three.js's (envmap_physical_pars). */
export const PATCH_RADIANCE = /* glsl */ `
vec3 interiorRadiance( vec3 dir, float roughness ) {
  vec3 sum = vec3( 0.0 ); float wsum = 0.0;
  for ( int k = 0; k < 4; k++ ) {
    if ( intProbe[k].w < 0.5 ) continue;
    float d = length( ( vIntWorld - intProbe[k].xyz ).xy ) * 0.001;
    float w = 1.0 / ( 1.0 + d * d * 0.05 );
    w *= w;
    vec3 r = intBoxProject( dir, vIntWorld, intProbe[k].xyz );
    vec3 c = k == 0 ? textureCubeUV( envMap, r, roughness ).rgb : k == 1 ? textureCubeUV( intProbeMap1, r, roughness ).rgb : k == 2 ? textureCubeUV( intProbeMap2, r, roughness ).rgb : textureCubeUV( intProbeMap3, r, roughness ).rgb;
    sum += w * c; wsum += w;
  }
  return wsum > 0.0 ? sum / wsum : vec3( 0.0 );
}
`;

/** After lights_fragment_maps: the baked light, the bounce, and the floor's mirror. */
/** After normal_fragment_maps: the room's wear over the base colour and the roughness, before the light reads them. */
export const PATCH_WEAR = /* glsl */ `
{
  vec3 intWN = normalize( inverseTransformDirection( normal, viewMatrix ) );
  interiorWear( vIntWorld, intWN, diffuseColor.rgb, roughnessFactor );
  // The relief as a bump: the height's screen derivatives tilt the normal (Mikkelsen's surface gradient).
  float intH = interiorHeight( vIntWorld, intWN );
  vec3 intSx = dFdx( -vViewPosition ), intSy = dFdy( -vViewPosition );
  vec3 intR1 = cross( intSy, normal ), intR2 = cross( normal, intSx );
  float intDet = dot( intSx, intR1 );
  vec3 intGrad = ( intDet < 0.0 ? -1.0 : 1.0 ) * ( dFdx( intH ) * intR1 + dFdy( intH ) * intR2 );
  vec3 intBumped = abs( intDet ) * normal - intGrad;
  if ( dot( intBumped, intBumped ) > 1e-20 ) normal = normalize( intBumped );
}
`;

export const PATCH_LIGHT = /* glsl */ `
{
  vec3 intN = normalize( inverseTransformDirection( geometryNormal, viewMatrix ) );
  irradiance += interiorDirect( vIntWorld, intN );
  #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
    iblIrradiance = interiorBounce( vIntWorld, intN );
  #else
    irradiance += interiorBounce( vIntWorld, intN );
  #endif
  if ( intMirrorOn > 0.5 && intN.z > 0.95 && abs( vIntWorld.z - intFloorZ ) < 4.0 ) {
    vec4 m = intMirrorMatrix * vec4( vIntWorld, 1.0 );
    vec2 uv = m.xy / max( m.w, 1e-6 );
    // The floor's bumps and its gloss smear the image, most along the line of sight (the long streaks of a lamp in a
    // polished slab): a few taps along screen y, wider and blurrier as the floor is rougher.
    // The slab's own gloss, not its roughness map's texel noise: a map's speckle drove the blur texel by texel and
    // drew the mirror blotchy. The normal map bends it a little.
    float rough = clamp( roughness, 0.05, 1.0 );
    // A few taps a level finer than the blur, spread along screen y and a little across: a smooth streak, not the
    // mip's blocks.
    float lod = clamp( rough * 8.0, 0.0, 6.0 );
    vec2 bend = ( geometryNormal.xy ) * 0.006;
    vec3 mir = vec3( 0.0 );
    float wsum = 0.0;
    for ( int k = -4; k <= 4; k++ ) {
      float w = exp( -float( k * k ) / 8.0 );
      vec2 o = vec2( ( float( k & 1 ) - 0.5 ) * rough * 0.006, float( k ) * rough * 0.022 );
      // A lamp's face is past half float's range in the mirror's target and its mips (inf, then NaN where the blur
      // meets it): each tap is held to the lens's own limit, and a NaN tap is nothing (2026-11-21: black and red
      // blocks over the floor, the bloom's spread of those texels).
      vec3 t = textureLod( intMirror, uv + bend + o, lod ).rgb;
      t = any( isnan( t ) ) || any( isinf( t ) ) ? vec3( 0.0 ) : min( t, vec3( 30000.0 ) );
      mir += w * t;
      wsum += w;
    }
    mir /= wsum;
    float inside = step( 0.0, uv.x ) * step( uv.x, 1.0 ) * step( 0.0, uv.y ) * step( uv.y, 1.0 );
    // A worn concrete slab never acts like a bowling-alley mirror: modulate floor reflection by actual micro-roughness
    // so matte concrete stays grounded while smooth oil/coolant puddles or gloss epoxy still catch specular reflections.
    float mirAmt = 0.72 * ( 1.0 - smoothstep( 0.30, 0.84, roughnessFactor ) );
    if ( inside > 0.5 && mirAmt > 0.01 ) radiance = mix( radiance, mir, mirAmt );
  }
}
`;

/** The most exposed light a pixel keeps (1 is the exposure's white): what is brighter is drawn white by the tone map anyway. */
export const HDR_CEILING = 6;

/** Exposure, white balance and the air's haze, on the drawn light (HDR), before the bloom and the tone map. */
export const COMPOSITE_FRAGMENT = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform float uExposure;
uniform vec3 uWhite;
uniform float uHaze;       // extinction per metre
uniform vec3 uHazeColor;   // the air's in-scattered radiance (cd/m²)
uniform float uNear;
uniform float uFar;
uniform mat4 uInvProj;
varying vec2 vUv;
void main() {
  vec3 c = texture2D( tColor, vUv ).rgb;
  float z = texture2D( tDepth, vUv ).r;
  vec4 v = uInvProj * vec4( vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0 );
  float dist = length( v.xyz / v.w ) * 0.001;
  float t = z >= 1.0 ? 0.0 : exp( -uHaze * dist );
  c = c * t + uHazeColor * ( 1.0 - t );
  c = c * uWhite * uExposure;
  // One pixel's NaN or infinity (a degenerate normal, a direction along a wall) would be spread over the whole frame by
  // the bloom's blur: it is drawn black here instead.
  if ( any( isnan( c ) ) || any( isinf( c ) ) ) c = vec3( 0.0 );
  // The exposed light held under 6: the tone map draws anything above it nearly white already, and the bloom spreads what
  // is above its threshold in proportion. Until 2026-11-30 a sky seen through an office's windows (twenty times the
  // room's white once exposed) fed the bloom as a lamp's lens would and laid a white veil over the whole frame.
  gl_FragColor = vec4( min( c, vec3( ${HDR_CEILING.toFixed(1)} ) ), 1.0 );
}`;

/** A lens's depth of field: a disc gathered with a radius that grows with the distance from the focus. */
export const DOF_FRAGMENT = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform mat4 uInvProj;
uniform float uFocus;      // m
uniform float uAperture;   // the circle of confusion's scale (px at an infinite distance)
uniform vec2 uTexel;
varying vec2 vUv;
float distAt( vec2 uv ) {
  float z = texture2D( tDepth, uv ).r;
  vec4 v = uInvProj * vec4( uv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0 );
  return length( v.xyz / v.w ) * 0.001;
}
void main() {
  float d = distAt( vUv );
  float coc = clamp( uAperture * abs( 1.0 - uFocus / max( d, 0.01 ) ), 0.0, 12.0 );
  vec3 sum = texture2D( tColor, vUv ).rgb; float n = 1.0;
  if ( coc > 0.5 ) {
    for ( int k = 0; k < 24; k++ ) {
      float a = float( k ) * 2.39996;
      float r = sqrt( float( k ) + 0.5 ) / sqrt( 24.0 );
      vec2 o = vec2( cos( a ), sin( a ) ) * r * coc * uTexel;
      sum += texture2D( tColor, vUv + o ).rgb; n += 1.0;
    }
  }
  gl_FragColor = vec4( sum / n, 1.0 );
}`;

/** After the tone map: a lens's fall-off to its corners and a sensor's grain. */
export const GRADE_FRAGMENT = /* glsl */ `
uniform sampler2D tColor;
uniform float uVignette;
uniform float uGrain;
uniform float uTime;
uniform vec2 uAspect;
varying vec2 vUv;
float h( vec2 p ) { vec3 p3 = fract( vec3( p.xyx ) * 0.1031 ); p3 += dot( p3, p3.yzx + 33.33 ); return fract( ( p3.x + p3.y ) * p3.z ); }
void main() {
  vec3 c = texture2D( tColor, vUv ).rgb;
  vec2 q = ( vUv - 0.5 ) * uAspect;
  // cos⁴ of the field angle of a lens about 60° wide.
  float r2 = dot( q, q ) * 1.2;
  float fall = 1.0 / ( ( 1.0 + r2 ) * ( 1.0 + r2 ) );
  c *= mix( 1.0, fall, uVignette );
  float g = h( vUv * 1731.0 + uTime ) - 0.5;
  c += g * uGrain * ( 0.3 + 0.7 * sqrt( max( c, 0.0 ) ) );
  gl_FragColor = vec4( c, 1.0 );
}`;

/**
 * The view out of the openings: an equirectangular panorama on a sphere round the camera, z up, its centre at the
 * bearing `uBearing` (clockwise from +y), its image's top row at v = 0 (a decoded bitmap, not flipped).
 */
export const EXTERIOR_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vec4 w = modelMatrix * vec4( position, 1.0 );
  vDir = w.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
export const EXTERIOR_FRAGMENT = /* glsl */ `
uniform sampler2D tPano;
uniform float uGain;
uniform float uBearing;
varying vec3 vDir;
void main() {
  vec3 d = normalize( vDir );
  float b = atan( d.x, d.y ) - uBearing;
  vec2 uv = vec2( fract( 0.5 + b / 6.2831853 ), 0.5 - asin( clamp( d.z, -1.0, 1.0 ) ) / 3.14159265 );
  // One level: the wrap of the bearing would pick the smallest mip along its seam.
  gl_FragColor = vec4( textureLod( tPano, uv, 0.0 ).rgb * uGain, 1.0 );
}`;
