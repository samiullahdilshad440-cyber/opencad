import { LINETYPES, PATTERN_SLOTS } from './linetypes';

/**
 * Instanced wide lines. One instance = one segment; the 4-vertex quad is
 * expanded in screen space, so widths are in CSS pixels at any zoom and in
 * perspective. Endpoints behind a perspective eye are clipped to the near
 * plane in the vertex shader.
 */
export const LINE_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec2 uResolution;      // CSS px of the target viewport
uniform float uWidthScale;     // 1 = show lineweights (LWDISPLAY), 0 = all 1 px
uniform float uExtraWidth;     // halo for highlights
uniform float uPointSize;

in vec3 position;              // x: 0|1 along the segment, y: -1|1 across
in vec3 iA;
in vec3 iB;
in float iDist;
in vec4 iColor;                // normalized u8
in vec4 iMeta;                 // width×10, linetype, flags, 0

out vec4 vColor;
out float vDist;
out float vAlongPx;
out float vAcross;
out float vHalf;
flat out int vLt;
flat out int vFlags;

void main() {
  int flags = int(iMeta.z + 0.5);
  vec4 ca = projectionMatrix * modelViewMatrix * vec4(iA, 1.0);
  vec4 cb = projectionMatrix * modelViewMatrix * vec4(iB, 1.0);
  float ta = 0.0, tb = 1.0;
  const float NEAR_W = 1e-5;
  if (ca.w < NEAR_W && cb.w < NEAR_W) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (ca.w < NEAR_W) { float k = (NEAR_W - ca.w) / (cb.w - ca.w); ca = mix(ca, cb, k); ta = k; }
  else if (cb.w < NEAR_W) { float k = (NEAR_W - cb.w) / (ca.w - cb.w); cb = mix(cb, ca, k); tb = 1.0 - k; }

  vec2 half_res = uResolution * 0.5;
  vec2 sa = ca.xy / ca.w * half_res;
  vec2 sb = cb.xy / cb.w * half_res;
  vec2 d = sb - sa;
  float L = length(d);
  vec2 dir = L > 1e-6 ? d / L : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);

  bool isPoint = (flags & 4) != 0;
  float w = isPoint ? uPointSize : max(1.0, iMeta.x * 0.1 * uWidthScale);
  w += uExtraWidth;
  float h = w * 0.5 + 0.75;    // +AA fringe
  float t = position.x;
  vec4 c = mix(ca, cb, t);
  vec2 off = nrm * position.y * h + dir * (t * 2.0 - 1.0) * h;
  c.xy += off / half_res * c.w;
  gl_Position = c;

  vColor = iColor;
  vDist = iDist + mix(ta, tb, t) * length(iB - iA);
  vAlongPx = t * L;
  vAcross = position.y * h;
  vHalf = w * 0.5;
  vLt = int(iMeta.y + 0.5);
  vFlags = flags;
}
`;

const NLT = LINETYPES.length;

export const LINE_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uPattern[${NLT * PATTERN_SLOTS}];
uniform float uPeriod[${NLT}];
uniform float uLtScale;
uniform float uWorldPerPx;
uniform float uUseAlpha;
uniform float uInvert7;        // 1 on light backgrounds: ACI 7 draws black
uniform float uHideSolidEdges;
uniform vec4 uOverride;        // a > 0: replace rgb, multiply alpha
uniform float uAlpha;

in vec4 vColor;
in float vDist;
in float vAlongPx;
in float vAcross;
in float vHalf;
flat in int vLt;
flat in int vFlags;
out vec4 fragColor;

void main() {
  if (uHideSolidEdges > 0.5 && (vFlags & 2) != 0) discard;
  if (vLt == 255) {
    if (mod(vAlongPx, 10.0) > 6.0) discard;          // screen-space dashes
  } else if (vLt > 0 && vLt < ${NLT}) {
    float period = uPeriod[vLt] * uLtScale;
    // Patterns smaller than a few pixels read as continuous (like AutoCAD).
    if (period / uWorldPerPx > 4.0) {
      float x = mod(vDist, period);
      float acc = 0.0;
      bool on = true;
      for (int i = 0; i < ${PATTERN_SLOTS}; i++) {
        float e = uPattern[vLt * ${PATTERN_SLOTS} + i] * uLtScale;
        if (e == 0.0) break;
        float len = abs(e);
        if (x < acc + len) { on = e > 0.0; break; }
        acc += len;
      }
      if (!on) discard;
    }
  }
  float cover = clamp(vHalf + 0.5 - abs(vAcross), 0.0, 1.0);
  if (cover <= 0.0) discard;
  vec3 rgb = vColor.rgb;
  if (uInvert7 > 0.5 && (vFlags & 1) != 0) rgb = vec3(0.0);
  float a = mix(1.0, vColor.a, uUseAlpha);
  if (uOverride.a > 0.0) { rgb = uOverride.rgb; a *= uOverride.a; }
  fragColor = vec4(rgb, a * cover * uAlpha);
}
`;

/** One instance per glyph: a quad in the text's plane, textured from the atlas. */
export const TEXT_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform vec4 uCell;            // glyph quad in em units: x0, y0, x1, y1

in vec3 position;              // quad corner (0|1, 0|1)
in vec3 iOrigin;               // pen position on the baseline (chunk-relative)
in vec4 iAxes;                 // ux, uy, vx, vy: em-scaled baseline / upright directions
in vec4 iUv;                   // u0, v0, u1, v1
in vec4 iColor;
in vec4 iMeta;                 // flags in x

out vec2 vUv;
out vec4 vColor;
flat out int vFlags;

void main() {
  float lx = mix(uCell.x, uCell.z, position.x);
  float ly = mix(uCell.y, uCell.w, position.y);
  vec3 p = iOrigin + vec3(iAxes.xy * lx + iAxes.zw * ly, 0.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  vUv = vec2(mix(iUv.x, iUv.z, position.x), mix(iUv.y, iUv.w, position.y));
  vColor = iColor;
  vFlags = int(iMeta.x + 0.5);
}
`;

export const TEXT_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uAtlas;
uniform float uInvert7;
uniform float uUseAlpha;
in vec2 vUv;
in vec4 vColor;
flat in int vFlags;
out vec4 fragColor;
void main() {
  float a = texture(uAtlas, vUv).a;
  if (a < 0.02) discard;
  vec3 rgb = (uInvert7 > 0.5 && (vFlags & 1) != 0) ? vec3(0.0) : vColor.rgb;
  fragColor = vec4(rgb, a * mix(1.0, vColor.a, uUseAlpha));
}
`;

/** Filled areas (solid/gradient hatches, wide polylines). Colours mix by gradient kind in the fragment shader. */
export const FILL_VERTEX = /* glsl */ `
precision highp float;
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;
in vec4 aGrad;                 // kind, u (0..1 along), p (-1..1 across), 0
in vec4 aColor1;               // normalized u8
in vec4 aColor2;               // rgb + flags (in .a, 0..255)
out vec4 vC1;
out vec3 vC2;
out vec2 vUp;
flat out int vKind;
flat out int vFlags;
void main() {
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  vC1 = aColor1; vC2 = aColor2.rgb;
  vUp = aGrad.yz;
  vKind = int(aGrad.x + 0.5);
  vFlags = int(aColor2.a * 255.0 + 0.5);
}
`;

export const FILL_FRAGMENT = /* glsl */ `
precision highp float;
uniform float uInvert7;
uniform float uUseAlpha;
uniform float uAlpha;
in vec4 vC1;
in vec3 vC2;
in vec2 vUp;
flat in int vKind;
flat in int vFlags;
out vec4 fragColor;
void main() {
  vec3 c1 = (uInvert7 > 0.5 && (vFlags & 1) != 0) ? vec3(0.0) : vC1.rgb;
  vec3 c2 = (uInvert7 > 0.5 && (vFlags & 2) != 0) ? vec3(0.0) : vC2;
  float u = clamp(vUp.x, 0.0, 1.0), p = vUp.y, t = 0.0;
  if (vKind == 1) t = u;
  else if (vKind == 2) t = 1.0 - abs(2.0 * u - 1.0);
  else if (vKind == 3) t = abs(2.0 * u - 1.0);
  else if (vKind == 4) t = 1.0 - clamp(length(vec2(2.0 * u - 1.0, p)), 0.0, 1.0);
  else if (vKind == 5) t = clamp(length(vec2(2.0 * u - 1.0, p)), 0.0, 1.0);
  else if (vKind == 6) t = 1.0 - clamp(length(vec2(u, p)), 0.0, 1.0);
  else if (vKind == 7) t = 1.0 - (1.0 - u) * (1.0 - u);
  fragColor = vec4(mix(c1, c2, t), mix(1.0, vC1.a, uUseAlpha) * uAlpha);
}
`;
