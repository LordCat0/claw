export const maxColors = 4;

export const vertexShader = `#version 300 es
void main() {
  vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

// the dithering is borrowed from Magic UI (MIT), thanks friends!
// https://magicui.design/docs/components/dither
export const fragmentShader = `#version 300 es
precision highp float;

uniform float uHeight;
uniform float uDotPixels;
uniform float uPixelRatio;
uniform float uTime;
uniform float uIntensity;
uniform vec3 uColors[${maxColors}];
uniform int uColorCount;
out vec4 outColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float bottom = mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x);
  float top = mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x);
  return mix(bottom, top, f.y);
}

float layeredNoise(vec2 p) {
  float sum = 0.0;
  float strength = 0.5;
  mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 5; i++) {
    sum += strength * noise(p);
    p = turn * p * 2.0 + 11.7;
    strength *= 0.5;
  }
  return sum;
}

// decides how bright a dot's spot must be before it lights up (8x8 Bayer grid)
float threshold(vec2 cell) {
  float sum = 0.0;
  float weight = 16.0;
  for (int i = 0; i < 3; i++) {
    vec2 bit = mod(cell, 2.0);
    sum += weight * mod(2.0 * bit.x + 3.0 * bit.y, 4.0);
    cell = floor(cell * 0.5);
    weight *= 0.25;
  }
  return (sum + 0.5) / 64.0;
}

float light(vec2 p) {
  float height = p.y / uHeight;
  float fade = pow(1.0 - height, 2.0);
  float shimmer = layeredNoise(vec2(p.x / 320.0, height * 2.0 - uTime * 0.12)) - 0.5;
  return fade * (1.0 + 0.35 * shimmer);
}

void main() {
  vec2 cell = floor(gl_FragCoord.xy / uDotPixels);
  vec2 center = (cell + 0.5) * uDotPixels / uPixelRatio;
  float value = clamp(light(center) * uIntensity, 0.0, 1.0);

  float position = value * float(uColorCount - 1);
  int index = int(min(floor(position), float(max(uColorCount - 2, 0))));
  int next = min(index + 1, uColorCount - 1);
  vec3 color = mix(uColors[index], uColors[next], position - float(index));
  float visible = step(threshold(cell), value);
  outColor = vec4(color, 1.0) * visible;
}`;
