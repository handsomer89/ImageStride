#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D original;
uniform ivec2 extent;
uniform int radius;
layout(location = 0) out vec4 totals;
layout(location = 1) out float weight;

// 横向窗口。竖向求和与调色合并到下一遍，透明像素不影响邻域。
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  totals = vec4(0.0);
  weight = 0.0;
  for (int x = max(0, p.x - radius); x <= min(extent.x - 1, p.x + radius); x++) {
    vec4 rgba = round(texelFetch(original, ivec2(x, p.y), 0) * 255.0);
    float y = dot(rgba.rgb, vec3(0.299, 0.587, 0.114));
    totals += rgba.a * vec4(rgba.rgb, y * y);
    weight += rgba.a;
  }
}
