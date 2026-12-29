#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D plate;
uniform int mode;
uniform vec2 size;
uniform float span;
uniform float epsilon;
flat in vec2 start;
flat in vec4 topRow;
flat in vec4 bottomRow;
out vec4 result;

vec4 tap(ivec2 p) {
  return texelFetch(plate, clamp(p, ivec2(0), ivec2(size) - 1), 0);
}
void main() {
  if (mode == 2) {
    result = topRow;
    return;
  }
  ivec2 p = ivec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  if (mode == 0) {
    result = texelFetch(plate, p, 0);
    return;
  }
  vec2 d = vec2(p) - start;
  vec4 row = topRow + (bottomRow - topRow) * (d.y / span);
  vec2 delta = -(row.xy + (row.zw - row.xy) * (d.x / span));
  delta = clamp(delta, -vec2(p), size - 1.0 - vec2(p));
  if (abs(delta.x) + abs(delta.y) < epsilon) discard;
  // Split the offset before adding large image coordinates. Filtering in
  // highp avoids implementation-dependent precision of hardware LINEAR.
  ivec2 q = p + ivec2(floor(delta));
  vec2 t = fract(delta);
  result = mix(mix(tap(q), tap(q + ivec2(1, 0)), t.x),
               mix(tap(q + ivec2(0, 1)), tap(q + ivec2(1, 1)), t.x), t.y);
}
