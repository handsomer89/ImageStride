#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D pixels;
uniform ivec2 extent;
uniform int firstRow;
uniform int reach;
layout(location=0) out ivec4 sums;
layout(location=1) out ivec4 products;

// Integer moments of one horizontal window. All 25 weighted samples fit
// signed 32 bits, including U² + V². Preserve intermediate alpha exactly.
ivec4 readPixel(ivec2 p) {
  ivec4 c = ivec4(round(texelFetch(pixels, p, 0) * 255.0));
  return ivec4((299*c.r + 587*c.g + 114*c.b + 500)/1000, c.r-c.g, c.b-c.g, c.a);
}
int separation(ivec4 a, ivec4 b) {
  ivec2 delta = a.yz-b.yz;
  return delta.x*delta.x + delta.y*delta.y;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) + ivec2(0, firstRow);
  ivec4 left = ivec4(0), diagonal = ivec4(0);
  ivec4 totals = ivec4(0), moments = ivec4(0);
  int jumps = 0;
  for (int k=-reach; k<=reach; ++k) {
    ivec2 q = p + ivec2(k,0);
    if (q.x<0 || q.x>=extent.x) continue;
    ivec4 c = readPixel(q);
    totals += c.w * ivec4(1,c.xyz);
    moments += c.w * ivec4(c.x*c.x,c.y*c.y + c.z*c.z,c.x*c.y,c.x*c.z);
    if (q.y>0) {
      ivec4 above = readPixel(q-ivec2(0,1));
      // Each 2x2 jump belongs to the lower-right sample, excluding the
      // leftmost column of the 25-wide window. The first pair is invalid.
      int alpha = min(min(c.w,above.w),min(left.w,diagonal.w));
      if (alpha>0) {
        int a = separation(c,diagonal), b = separation(left,above);
        int peak = max(a,b);
        int energy = clamp(max(0,24*min(a,b)-16*peak) + peak - 1792, 0, 1280);
        jumps += (alpha*energy + 640)/1280;
      }
      diagonal = above;
      left = c;
    }
  }
  // Weight <= 6375 and jumps <= 6120. Pack both into the first integer
  // instead of allocating another full-width render attachment.
  totals.x |= jumps << 13;
  sums = totals;
  products = moments;
}
