// Both compute passes use f32. rgba16float storage writes are a core feature,
// independent of shader-f16 (which would reduce arithmetic precision).
export const precisionShader = /* wgsl */ `
struct Frame {
  size: vec4u,    // oriented tile width/height, output width/height
  options: vec4u, // quarter turns, mirror, highlight shoulder, sRGB input
  gains: vec4f,   // RGB and soft exposure
  grade: vec4f,   // saturation, vibrance, vignette, tone
  bounds: vec4u,  // oriented tile origin and uncropped dimensions
  curves: vec4u,  // offsets for master, red, green and blue
  low: vec4f,     // Cube domain min and strength
  high: vec4f,    // Cube domain max and size
  localGain: vec4f, // RGB exposure/WB and saturation
  mask: vec4f,    // signed kind (negative inverts), feather, low and high
  luma: u32,      // linear target Y indexed by sRGB-encoded Y
}
@group(0) @binding(0) var<uniform> p: Frame;
@group(0) @binding(1) var<storage, read> source: array<u32>;
@group(0) @binding(2) var highOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<storage, read_write> fraction: array<u32>;
@group(0) @binding(4) var highIn: texture_2d<f32>;
@group(0) @binding(5) var<storage, read> axes: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> packedOut: array<u32>;
@group(0) @binding(7) var<storage, read> tables: array<f32>;

fn encode(x: vec3f) -> vec3f {
  return select(1.055 * pow(x, vec3f(1.0/2.4)) - 0.055, x * 12.92, x <= vec3f(0.0031308));
}
fn decode(x: vec3f) -> vec3f {
  return select(pow((x + 0.055) / 1.055, vec3f(2.4)), x / 12.92, x <= vec3f(0.04045));
}
fn shoulder(x: vec3f) -> vec3f {
  return select(1.0 - 0.52 * exp((0.48 - x) / 0.52), x, x <= vec3f(0.48));
}
fn component(i: u32) -> f32 {
  return f32((source[i/2] >> ((i & 1) * 16)) & 65535) / 65535.0;
}

fn lookup(offset: u32, n: f32) -> f32 {
  let i = offset + u32(floor(n));
  return mix(tables[i], tables[i+1], fract(n));
}
fn curve(v: f32, offset: u32) -> f32 {
  if (offset == 0) { return v; }
  if (v >= 1.0) { return tables[offset + 65535] / 255.0; }
  return lookup(offset, v * 65535.0) / 255.0;
}
// Match the CPU's linear sRGB hue line. In shadows limit chroma gain
// when raising black. At the gamut boundary shrink all chroma together.
fn adjustLuma(color: vec3f) -> vec3f {
  let rgb = decode(color);
  let y = saturate(dot(rgb, vec3f(0.2126, 0.7152, 0.0722)));
  let code = encode(vec3f(y)).x;
  var t = tables[p.luma + 65535u];
  if (code < 1.0) { t = lookup(p.luma, code * 65535.0); }
  var gain = 1.0;
  if (t > y) {
    gain = min(4.0, 1.0 + (t-y)/max(y, 0.0031308));
    let peak = max(rgb.r, max(rgb.g, rgb.b));
    if (peak > y) { gain = min(gain, (1.0-t)/(peak-y)); }
  } else if (y > 0.0) {
    gain = t/y;
  }
  return encode(saturate(t + gain*(rgb-y)));
}
// Red varies fastest. Interpolate before clamping out-of-gamut nodes.
fn node(i: u32) -> vec3f {
  let j = 4096u + i*3;
  return vec3f(tables[j], tables[j+1], tables[j+2]);
}
fn plane(i: u32, n: u32, f: vec2f) -> vec3f {
  let a = mix(node(i), node(i+1), f.x);
  let b = mix(node(i+n), node(i+n+1), f.x);
  return mix(a, b, f.y);
}
fn cube(rgb: vec3f) -> vec3f {
  let n = u32(p.high.w);
  let coord = saturate((rgb-p.low.xyz)/(p.high.xyz-p.low.xyz)) * f32(n-1);
  let cell = min(vec3u(coord), vec3u(n-2));
  let f = coord-vec3f(cell);
  let i = cell.x + n*(cell.y + n*cell.z);
  let value = mix(plane(i,n,f.xy), plane(i+n*n,n,f.xy), f.z);
  return mix(rgb, saturate(value/255.0), p.low.w);
}
// Run after the master, channel curves and Cube, before area sampling.
// The mask geometry follows the resize spans in the shared axes buffer.
fn adjustLocal(color: vec3f, pos: vec2u) -> vec3f {
  let kind = abs(p.mask.x);
  var t = 0.0;
  if (kind == 3.0) {
    let level = dot(color, vec3f(0.299,0.587,0.114));
    let outside = max(p.mask.z-level, level-p.mask.w);
    t = 1.0 - (2.0 * outside) / p.mask.y;
  } else {
    let start = p.size.z + p.size.w;
    let a = axes[start + pos.x];
    let b = axes[start + p.size.x + pos.y];
    let uv = (a.xy+b.xy) + (a.zw+b.zw);
    if (kind == 1.0) { t = (1.0 - length(uv)) / p.mask.y; }
    else { t = 0.5 + uv.x / p.mask.y; }
  }
  let weight = smoothstep(0.0, 1.0, t);
  let alpha = select(weight, 1.0-weight, p.mask.x < 0.0);
  if (alpha <= 0.0) { return color; }
  let rgb = encode(saturate(decode(color) * p.localGain.rgb));
  let y = dot(rgb, vec3f(0.299,0.587,0.114));
  return mix(color, saturate(y + p.localGain.w * (rgb-y)), alpha);
}
fn grade(rgb: vec3f, pos: vec2u) -> vec3f {
  var color = rgb;
  if (any(p.grade != vec4f(1,0,0,0))) {
    let y = dot(rgb, vec3f(0.299,0.587,0.114));
    var tone = y;
    if (p.grade.w != 0.0) { tone += lookup(0, y*4080.0)/255.0; }
    let chroma = max(rgb.r, max(rgb.g, rgb.b)) - min(rgb.r, min(rgb.g, rgb.b));
    let sat = p.grade.x * (1.0 + p.grade.y * (1.0-chroma) * (1.0-chroma));
    let uv = (vec2f(pos+p.bounds.xy)*2.0 + 1.0) / vec2f(p.bounds.zw) - 1.0;
    let d2 = dot(uv,uv);
    let shade = 1.0 - p.grade.z * d2 * (0.24 + d2*0.13);
    color = saturate((tone + (rgb-y)*sat)*shade);
  }
  if (any(p.curves != vec4u(0))) {
    for (var c=0u; c<3; c++) {
      color[c] = curve(curve(color[c], p.curves.x), p.curves[c+1]);
    }
  }
  if (p.luma != 0u) { color = adjustLuma(color); }
  if (p.low.w > 0.0) { color = cube(color); }
  if (p.mask.x != 0.0) { color = adjustLocal(color, pos); }
  return color;
}

@compute @workgroup_size(64)
fn develop(@builtin(global_invocation_id) id: vec3u) {
  let w = p.size.x;
  let h = p.size.y;
  if (id.x >= w*h) { return; }
  let x = id.x % w;
  let y = id.x / w;
  let u = select(x, w-1-x, p.options.y != 0);
  var pixel = y*w + u;
  switch (p.options.x) {
    case 1u: { pixel = (w-1-u)*h + y; }
    case 2u: { pixel = (h-1-y)*w + w-1-u; }
    case 3u: { pixel = u*h + h-1-y; }
    default: {}
  }
  let i = pixel * 3;
  var rgb = vec3f(component(i), component(i+1), component(i+2));
  if (p.options.w == 0 || any(p.gains.rgb != vec3f(1.0))) {
    if (p.options.w != 0) { rgb = decode(rgb); }
    rgb *= p.gains.rgb;
    if (p.options.z == 1) {
      let peak = max(rgb.r, max(rgb.g, rgb.b));
      if (peak > 0.48) {
        let scale = shoulder(vec3f(peak)).x / peak;
        rgb = 0.75*encode(rgb * scale) + 0.25*encode(shoulder(rgb));
      } else { rgb = encode(rgb); }
    } else { rgb = encode(min(rgb, vec3f(1.0))); }
  }
  if (p.gains.w != 1.0) {
    rgb *= sqrt(p.gains.w / (1.0 + (p.gains.w - 1.0) * rgb * rgb));
  }
  rgb = grade(saturate(rgb), vec2u(x,y));
  // A lone half float would collapse neighbouring bright codes. Every
  // multiple of 1/2048 in [0,1] is exact in f16. Keep the remaining
  // fraction on-device to within 1/(2*2048*255), < 0.063 of one RGB16 code.
  let parts = saturate(rgb) * 2048.0;
  textureStore(highOut, vec2u(x,y), vec4f(floor(parts) / 2048.0, 1.0));
  fraction[id.x] = pack4x8unorm(vec4f(fract(parts), 0.0));
}

fn readColor(x: u32, y: u32) -> vec3f {
  let low = unpack4x8unorm(fraction[y*p.size.x+x]).rgb;
  return textureLoad(highIn, vec2u(x,y), 0).rgb + low / 2048.0;
}
fn weight(span: vec4f, at: u32) -> f32 {
  if (at == u32(span.x)) { return span.z; }
  if (at == u32(span.y)) { return span.w; }
  return 1.0;
}
fn samplePixel(index: u32) -> vec3u {
  let a = axes[index % p.size.z];
  let b = axes[p.size.z + index / p.size.z];
  var rgb = vec3f(0.0);
  if (a.x == a.y && b.x == b.y) {
    rgb = readColor(u32(a.x), u32(b.x));
  } else {
    var total = 0.0;
    for (var y=u32(b.x); y <= u32(b.y); y++) {
      for (var x=u32(a.x); x <= u32(a.y); x++) {
        let k = weight(a,x) * weight(b,y);
        rgb += k * decode(readColor(x,y));
        total += k;
      }
    }
    rgb = encode(rgb/total);
  }
  return vec3u(floor(saturate(rgb)*65535.0 + 0.5));
}

// Write pairs directly in packed RGB16LE order, no CPU per-pixel shuffle.
@compute @workgroup_size(64)
fn resize(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x*2;
  let n = p.size.z*p.size.w;
  if (i >= n) { return; }
  let a = samplePixel(i);
  let j = id.x*3;
  packedOut[j] = a.r | (a.g << 16);
  if (i+1 < n) {
    let b = samplePixel(i+1);
    packedOut[j+1] = a.b | (b.r << 16);
    packedOut[j+2] = b.g | (b.b << 16);
  } else { packedOut[j+1] = a.b; }
}
`

// samplePixel returns the same rounded RGB16 code as resize(). The existing
// opaque sRGB canvas rounds code / 257. No exact half is possible for 257.
export const displayShader = /* wgsl */ `
@compute @workgroup_size(64)
fn display(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= p.size.z*p.size.w) { return; }
  let pitch = ((p.size.z + 63u) / 64u) * 64u;
  let c = (samplePixel(i) + vec3u(128u)) / vec3u(257u);
  packedOut[(i/p.size.z)*pitch + i%p.size.z] = c.r | (c.g << 8u) | (c.b << 16u) | 0xff000000u;
}
`
