#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp isampler2D;

uniform sampler2D original, curves, lumaGraph, rowTotals, rowWeight;
uniform isampler2D noiseField;
uniform ivec2 fullSize, origin, inset, extent;
uniform bool usePortrait, useMixer, useLuma;
uniform int radius, people;
uniform vec4 faces[32]; // 全图中的中心和椭圆半轴
uniform vec3 overrides[32];
uniform vec3 skin;
uniform float saturation, vibrance, sharpening, vignette, grain;
out vec4 result;

float gray(vec3 rgb) { return dot(rgb, vec3(0.299, 0.587, 0.114)); }
vec4 pixel(ivec2 p) { return round(texelFetch(original, p, 0) * 255.0); }
vec3 quantize(vec3 rgb) { return clamp(roundEven(rgb), 0.0, 255.0); }
float unit(float f) { return clamp(f, 0.0, 1.0); }

vec3 portrait(vec3 rgb, ivec2 p, vec2 position) {
  float y = gray(rgb);
  float red = rgb.r - y, yellow = y - rgb.b;
  if (red <= 3.0 || yellow < -5.0 || red >= 80.0 || yellow > 100.0) return rgb;
  float mask = unit((red - 3.0) / 10.0) * unit((yellow + 5.0) / 15.0)
    * unit((y - 12.0) / 36.0) * unit((250.0 - y) / 32.0)
    * unit((135.0 - red - yellow) / 53.0) * unit((100.0 - abs(red - yellow)) / 75.0);
  if (mask <= 0.0) return rgb;

  float nearest = 1.0;
  vec3 strengths = skin;
  for (int i = 0; i < people; i++) {
    vec2 d = (position - faces[i].xy) / faces[i].zw;
    float dist = dot(d, d);
    if (dist < nearest) {
      nearest = dist;
      strengths = mix(skin, overrides[i], unit((1.0 - dist) * 2.5));
    }
  }
  float mid = y / 127.5 - 1.0;
  float lift = mask * strengths.z * 0.36 * (1.0 - mid * mid);
  if (radius == 0 || (strengths.x == 0.0 && strengths.y == 0.0)) return rgb + lift;

  vec4 sum = vec4(0.0);
  float count = 0.0;
  for (int row = max(0, p.y - radius); row <= min(extent.y - 1, p.y + radius); row++) {
    sum += texelFetch(rowTotals, ivec2(p.x, row), 0);
    count += texelFetch(rowWeight, ivec2(p.x, row), 0).r;
  }
  vec3 meanRGB = sum.rgb / count;
  float mean = gray(meanRGB), delta = mean - y;
  float variance = max(0.0, sum.a / count - mean * mean);
  float weight = mask * 196.0 / (196.0 + variance + delta * delta * 0.25);
  float balance = weight * strengths.y * 0.009;
  return rgb + lift + delta * (weight * strengths.x * 0.0078 - balance) + balance * (meanRGB - rgb);
}

float detailAt(ivec2 p, vec3 rgb) {
  vec4 left = pixel(p - ivec2(1, 0)), right = pixel(p + ivec2(1, 0));
  vec4 up = pixel(p - ivec2(0, 1)), down = pixel(p + ivec2(0, 1));
  if (min(min(left.a, right.a), min(up.a, down.a)) == 0.0) return 0.0;
  float detail = gray(rgb - (left + right + up + down).rgb * 0.25);
  return sharpening * detail / (1.0 + abs(detail) / 24.0);
}

vec3 mixBands(vec3 rgb) {
  float hi = max(rgb.r, max(rgb.g, rgb.b)), lo = min(rgb.r, min(rgb.g, rgb.b));
  float range = hi - lo;
  if (range <= 4.0) return rgb;
  float h = hi == rgb.r ? (rgb.g - rgb.b) / range
    : (hi == rgb.g ? 2.0 + (rgb.b - rgb.r) / range : 4.0 + (rgb.r - rgb.g) / range);
  if (h < 0.0) h += 6.0;
  int bin = int(h * 512.0);
  vec3 change = texelFetch(curves, ivec2(bin & 255, 1 + (bin >> 8)), 0).rgb;
  if (all(equal(change, vec3(0.0)))) return rgb;
  change *= smoothstep(4.0, 32.0, range);
  float sat = range / (255.0 - abs(hi + lo - 255.0));
  float light = 0.5 * (hi + lo);
  light += change.z * 0.6 * (change.z > 0.0 ? 255.0 - light : light);
  float chroma = (255.0 - abs(2.0 * light - 255.0)) * unit(sat * (1.0 + change.y));
  h = mod(h + change.x, 6.0);
  vec3 ramps = vec3(abs(h - 3.0) - 1.0, 2.0 - abs(h - 2.0), 2.0 - abs(h - 4.0));
  return light + chroma * (clamp(ramps, 0.0, 1.0) - 0.5);
}

// Same neutral-axis gamut bound and shadow guard as engine/luma.ts.
vec3 encodeSRGB(vec3 linear) {
  return mix(1.055 * pow(linear, vec3(1.0/2.4)) - 0.055, linear * 12.92,
             lessThanEqual(linear, vec3(0.0031308)));
}
float targetY(int i) {
  return texelFetch(lumaGraph, ivec2(i & 255, i >> 8), 0).r;
}
vec3 graph(vec3 color) {
  vec3 rgb = vec3(texelFetch(curves, ivec2(int(color.r), 13), 0).r,
                  texelFetch(curves, ivec2(int(color.g), 13), 0).g,
                  texelFetch(curves, ivec2(int(color.b), 13), 0).b);
  float y = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float code = unit(encodeSRGB(vec3(y)).x) * 65535.0;
  int i = min(65534, int(code));
  float t = mix(targetY(i), targetY(i + 1), code - float(i));
  float gain = 1.0;
  if (t > y) {
    gain = min(4.0, 1.0 + (t - y) / max(y, 0.0031308));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    if (peak > y) gain = min(gain, (1.0 - t) / (peak - y));
  } else if (y > 0.0) gain = t/y;
  return quantize(255.0 * encodeSRGB(clamp(t + gain * (rgb - y), 0.0, 1.0)));
}

void main() {
  ivec2 local = ivec2(gl_FragCoord.xy);
  ivec2 p = local + inset;
  ivec2 position = local + origin;
  vec4 raw = pixel(p);
  if (raw.a == 0.0) { result = raw / 255.0; return; }

  // 与 CPU 一致，在肤色处理、基础调色和 HSL 之间保留 8 位舍入。
  vec3 base = usePortrait ? quantize(portrait(raw.rgb, p, vec2(position))) : raw.rgb;
  vec3 rgb = vec3(texelFetch(curves, ivec2(int(base.r), 0), 0).r,
                  texelFetch(curves, ivec2(int(base.g), 0), 0).g,
                  texelFetch(curves, ivec2(int(base.b), 0), 0).b);
  float y = gray(rgb);
  int bin = int(y * 16.0 + 0.5);
  float light = y + texelFetch(curves, ivec2(bin & 255, bin >> 8), 0).a;
  float muted = 1.0 - (max(rgb.r, max(rgb.g, rgb.b)) - min(rgb.r, min(rgb.g, rgb.b))) / 255.0;
  float sat = saturation * (1.0 + vibrance * muted * muted);
  if (sharpening != 0.0 && all(greaterThan(position, ivec2(0))) && all(lessThan(position, fullSize - 1))) {
    light += detailAt(p, raw.rgb);
  }
  vec2 v = (vec2(position) * 2.0 + 1.0) / vec2(fullSize) - 1.0;
  float d2 = dot(v, v);
  float shade = 1.0 - vignette * d2 * (0.24 + d2 * 0.13);
  vec3 color = (light + (rgb - y) * sat) * shade;
  if (grain != 0.0) color += grain * float(texelFetch(noiseField, local, 0).r);
  color = quantize(color);
  if (useMixer) color = quantize(mixBands(color));
  if (useLuma) color = graph(color);
  result = vec4(color, raw.a) / 255.0;
}
