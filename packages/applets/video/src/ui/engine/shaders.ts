// GLSL ES 3.0 shaders for the video compositor.

export const VERTEX_SHADER = /* glsl */ `#version 300 es
in vec2 a_pos;            // unit quad, (0,0)=top-left .. (1,1)=bottom-right
uniform mat3 u_model;     // maps unit quad into project pixel space
uniform vec2 u_resolution;
out vec2 v_uv;
void main() {
  v_uv = a_pos;
  vec3 p = u_model * vec3(a_pos, 1.0);
  // Project pixel space (y-down) -> clip space (y-up).
  vec2 clip = vec2(
    (p.x / u_resolution.x) * 2.0 - 1.0,
    1.0 - (p.y / u_resolution.y) * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
}`;

export const FRAGMENT_SHADER = /* glsl */ `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_opacity;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_saturation;
uniform float u_brightness;
uniform float u_temperature;
uniform float u_hue;       // degrees
uniform float u_wipe;      // 0 = no wipe, else reveal fraction
uniform int   u_wipeDir;   // 1 = left->right, -1 = right->left
uniform vec4  u_crop;      // (left, top, right, bottom) edge crop fractions
out vec4 outColor;

// Rotate RGB around the luma axis to shift hue.
vec3 hueShift(vec3 color, float deg) {
  if (abs(deg) < 0.001) return color;
  float rad = radians(deg);
  float c = cos(rad), s = sin(rad);
  // YIQ-based hue rotation matrix.
  mat3 toYIQ = mat3(
    0.299, 0.587, 0.114,
    0.596, -0.274, -0.322,
    0.211, -0.523, 0.312
  );
  mat3 toRGB = mat3(
    1.0, 0.956, 0.621,
    1.0, -0.272, -0.647,
    1.0, -1.106, 1.703
  );
  vec3 yiq = toYIQ * color;
  float i = yiq.y * c - yiq.z * s;
  float q = yiq.y * s + yiq.z * c;
  return toRGB * vec3(yiq.x, i, q);
}

void main() {
  // Edge crop: hide pixels outside the inset rectangle (transparent edges).
  if (v_uv.x < u_crop.x || v_uv.y < u_crop.y || v_uv.x > 1.0 - u_crop.z || v_uv.y > 1.0 - u_crop.w) {
    outColor = vec4(0.0);
    return;
  }
  // Wipe transition: discard pixels not yet revealed.
  if (u_wipe > 0.0) {
    float edge = (u_wipeDir > 0) ? u_wipe : (1.0 - u_wipe);
    if (u_wipeDir > 0 && v_uv.x > edge) discard;
    if (u_wipeDir < 0 && v_uv.x < edge) discard;
  }

  vec4 c = texture(u_tex, v_uv);
  vec3 rgb = c.rgb;

  rgb *= pow(2.0, u_exposure);
  rgb += u_brightness;
  rgb.r += u_temperature * 0.12;
  rgb.b -= u_temperature * 0.12;
  rgb = (rgb - 0.5) * (1.0 + u_contrast) + 0.5;
  float l = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3(l), rgb, 1.0 + u_saturation);
  rgb = hueShift(rgb, u_hue);
  rgb = clamp(rgb, 0.0, 1.0);

  float a = c.a * u_opacity;
  // Premultiplied alpha output (paired with ONE, ONE_MINUS_SRC_ALPHA blend).
  outColor = vec4(rgb * a, a);
}`;
