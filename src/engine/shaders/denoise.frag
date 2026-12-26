#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D pixels;
uniform ivec2 extent;
uniform ivec2 inset;
uniform vec4 gains; // luma amount, chroma amount, inverse luma/chroma variances
uniform vec3 tuning; // structure recovery, outer ring distance and weight
out vec4 color;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy)+inset;
  vec4 src=texelFetch(pixels,p,0);
  if(src.a==0.){color=src;return;}
  vec3 rgb=round(src.rgb*255.);
  float wY=1.,wC=1.,dy=0.,variance=0.;
  vec2 dc=vec2(0.);
  for(int ring=0;ring<3;ring++){
    if(ring==2&&gains.y==0.)break;
    int stride=ring==0?1:(ring==1?2:int(tuning.y));
    for(int u=-1;u<=1;u++)for(int v=-1;v<=1;v++){
      if(u==0&&v==0)continue;
      ivec2 q=p+ivec2(u,v)*stride;
      if(any(lessThan(q,ivec2(0)))||any(greaterThanEqual(q,extent)))continue;
      vec4 tap=texelFetch(pixels,q,0);
      // Compute differences before converting to fractional YUV. Subtracting
      // two bright, almost equal luma values loses the lowest mantissa bits.
      ivec3 diff=ivec3(round(tap.rgb*255.)-rgb);
      int code=299*diff.r+587*diff.g+114*diff.b;
      float delta=float(code)/1000.;
      vec2 shift=vec2(1000*diff.rb-ivec2(code))/1000.;
      float tone=delta*delta,hue=dot(shift,shift);
      float falloff=(u!=0&&v!=0?.65:1.)*tap.a;
      if(ring<2&&gains.x>0.){
        float f=1.+tone*gains.z+hue*.000064;
        float weight=falloff*(ring==0?1.:.48)/(f*f);
        wY+=weight;dy+=weight*delta;variance+=weight*tone;
      }
      if(gains.y>0.){
        float f=1.+tone*.00028+hue*gains.w;
        float weight=falloff*(ring==2?tuning.z:(ring==0?1.:.7))/(f*f);
        wC+=weight;dc+=weight*shift;
      }
    }
  }
  float energy=variance/wY;
  float lum=dy/wY*gains.x*(1.-tuning.x*energy/(energy+45.));
  vec2 rb=dc/wC*gains.y;
  // Round the small correction before adding the integer sample. Otherwise
  // e.g. 147 + 1.5000025 can round to 148.5 in float, then to 148 in RGBA8.
  // Only an exact half uses the parity of the final byte (Uint8ClampedArray).
  vec3 correction=vec3(lum)+vec3(rb.x,-dot(vec2(299.,114.),rb)/587.,rb.y);
  vec3 whole=floor(correction);
  vec3 fraction=correction-whole;
  vec3 lower=rgb+whole;
  vec3 increment=mix(step(0.5,fraction),mod(lower,2.),equal(fraction,vec3(0.5)));
  color=vec4(clamp(lower+increment,0.,255.)/255.,src.a);
}
