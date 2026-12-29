#version 300 es
precision highp float;
layout(location=0) in vec2 origin;
layout(location=1) in vec4 a;
layout(location=2) in vec4 b;
uniform int mode;
uniform vec2 size;
uniform float span;
flat out vec2 start;
flat out vec4 topRow;
flat out vec4 bottomRow;
void main() {
  start = origin;
  topRow = a;
  bottomRow = b;
  gl_PointSize = 1.0;
  if (mode == 0) {
    vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(2.0 * p - 1.0, 0.0, 1.0);
  } else {
    // CPU cells cover [ceil(origin), ceil(origin + span)). Keep fractional
    // origins for interpolation. The default framebuffer is bottom-up.
    vec2 corner = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
    vec2 p = mode == 1 ? ceil(origin) + corner * span : origin + 0.5;
    gl_Position = vec4((2.0 * p / size - 1.0) * vec2(1.0, -1.0), 0.0, 1.0);
  }
}
