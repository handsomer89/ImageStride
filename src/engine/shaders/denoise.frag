#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D pixels;
uniform ivec2 extent;
uniform ivec2 inset;
uniform vec4 gains; // luma amount, chroma amount, inverse luma/chroma variances
uniform vec3 tuning; // structure recovery, outer ring distance and weight
out vec4 color;
const vec3 Y=vec3(.299,.587,.114);
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy)+inset;
  vec4 src=texelFetch(pixels,p,0);
  if(src.a==0.){color=src;return;}
  vec3 rgb=round(src.rgb*255.);
  float y0=dot(Y,rgb);
  vec2 chroma=rgb.rb-vec2(y0);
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
      vec3 other=round(tap.rgb*255.);
      float lum=dot(Y,other);
      float delta=lum-y0;
      vec2 shift=other.rb-vec2(lum)-chroma;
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
  // Quantize before RGBA8 storage. A rounded-down intermediate sample
  // could otherwise change the threshold of the following edge mask.
  vec3 filtered=rgb+vec3(lum)+vec3(rb.x,-dot(Y.rb,rb)/Y.g,rb.y);
  color=vec4(roundEven(clamp(filtered,0.,255.))/255.,src.a);
}
