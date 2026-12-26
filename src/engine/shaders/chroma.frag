#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D pixels;
uniform highp isampler2D sums;
uniform highp isampler2D products;
uniform ivec2 extent;
uniform ivec2 inset;
uniform int firstRow;
uniform int reach;
uniform float gain;
out vec4 color;

int yCode(ivec3 c) { return 299*c.r + 587*c.g + 114*c.b + 500; }
ivec3 channels(ivec3 c) { return ivec3(yCode(c)/1000,c.r-c.g,c.b-c.g); }
float fade(float t) { return 1.0-smoothstep(0.0,1.0,t); }

// Match chroma.ts, including Math.round for negative values and the
// final 1-code adjustment at a quantized luminance boundary.
ivec3 shift(ivec3 c, vec2 uv) {
  float green = -0.299*uv.x - 0.114*uv.y;
  vec3 delta = vec3(uv.x+green,green,uv.y+green);
  float scale = 1.0;
  for (int k=0; k<3; ++k) {
    float value = float(c[k]);
    if (delta[k] < -value) scale = min(scale,-value/delta[k]);
    if (delta[k] > 255.0-value) scale = min(scale,(255.0-value)/delta[k]);
  }
  ivec2 rb = ivec2(floor(delta.rb*scale + 0.5));
  if (rb.x==0 && rb.y==0) return c;
  int partialY = 299*rb.x + 114*rb.y;
  int dg = int(floor(-float(partialY)/587.0 + 0.5));
  if (c.g+dg<0 || c.g+dg>255) return c;
  int error = partialY + 587*dg;
  int residual = (yCode(c)%1000) + error;
  if (residual<0 || residual>=1000) {
    int inc = residual<0 ? 1 : -1;
    if (abs(error)<=114 && c.b+rb.y+inc>=0 && c.b+rb.y+inc<=255) rb.y+=inc;
    else if (c.r+rb.x+inc>=0 && c.r+rb.x+inc<=255) rb.x+=inc;
    else return c;
  }
  return c+ivec3(rb.x,dg,rb.y);
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy)+inset;
  vec4 src = texelFetch(pixels,p,0);
  color = src;
  if (src.a==0.0) return;
  ivec3 rgb = ivec3(round(src.rgb*255.0));
  ivec3 center = channels(rgb);
  int weight=0, jumps=0;
  ivec3 total=ivec3(0);
  vec4 moments=vec4(0.0);
  for (int k=-reach; k<=reach; ++k) {
    int y = p.y+k;
    if (y<0 || y>=extent.y) continue;
    ivec2 q=ivec2(p.x,y-firstRow);
    ivec4 a = texelFetch(sums,q,0);
    if (k>-reach) jumps += a.x >> 13;
    if (jumps>=12*255) return;
    int n = a.x & 8191;
    ivec4 b = texelFetch(products,q,0);
    // Center each row in integer space before fitting in highp float.
    // A saturated constant colour then has exactly zero variance. Only
    // centered U²+V² needs the unsigned range (at most 3,316,275,000).
    ivec3 d = a.yzw - n*center;
    ivec3 twice = a.yzw + d;
    int ll = b.x-center.x*twice.x;
    uint cc = uint(b.y) - uint(center.y*twice.y) - uint(center.z*twice.z);
    ivec2 lc = b.zw-center.x*a.zw-center.yz*d.x;
    weight += n;
    total += d;
    moments += vec4(float(ll),float(cc),vec2(lc));
  }
  if (weight<=0) return;
  float inv = 1.0/float(weight);
  vec3 mean = vec3(total)*inv;
  vec3 value = vec3(center)+mean;
  float varY = moments.x*inv-mean.x*mean.x;
  vec2 cov = moments.zw*inv-mean.x*mean.yz;
  float ridge=1.0/(varY+36.0);
  float chromaNorm=dot(value.yz,value.yz)+620.0;
  float along=dot(cov,value.yz)/chromaNorm;
  vec2 slope=cov*ridge + value.yz*((1.0/(varY+0.75)-ridge)*along);
  float energy=moments.y*inv-dot(mean.yz,mean.yz);
  float explained=dot(cov,slope);
  float variance=energy-explained;
  float shade=clamp((155.0-value.x)/125.0,0.0,1.0);
  float tolerance=0.88+4.3*shade*shade;
  float confidence=fade((variance/tolerance-46.0)/142.0)*fade((varY-170.0)/600.0)*
    fade((float(jumps)/255.0-4.0)/8.0);
  if (confidence<=0.0) return;
  // The small window costs nine reads, avoiding an extra statistics texture.
  ivec4 nearSum=ivec4(0);
  for (int y=-1;y<=1;y++) for (int x=-1;x<=1;x++) {
    ivec2 q=p+ivec2(x,y);
    if (any(lessThan(q,ivec2(0))) || any(greaterThanEqual(q,extent))) continue;
    ivec4 tap=ivec4(round(texelFetch(pixels,q,0)*255.0));
    nearSum += tap.a*ivec4(1,channels(tap.rgb)-center);
  }
  vec3 nearby=vec3(nearSum.yzw)/float(nearSum.x);
  vec2 delta=mean.yz-nearby.yz + slope*(nearby.x-mean.x);
  float coherence=1.0-fade((explained/(energy+12.0)-0.25)/0.65);
  delta-=value.yz*(coherence*dot(delta,value.yz)/chromaNorm);
  float residual=dot(delta,delta);
  if (residual<0.15) return;
  float detail=dot(nearby.yz,nearby.yz);
  float strength=gain*(0.76+0.24*shade)*confidence*
    fade((residual/tolerance-58.0)/220.0)*fade((detail/tolerance-9.0)/84.0);
  if (strength>0.0) color=vec4(vec3(shift(rgb,delta*strength))/255.0,src.a);
}
