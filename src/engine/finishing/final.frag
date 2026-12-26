#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D pixels, tables;
uniform mat3 primaryMatrix;
uniform vec3 ink[9];
uniform bool usePrimary, useSelective, useGrade, useGain, useTone, relativeMode;
uniform vec3 tuning;
out vec4 result;

vec3 bounded(vec3 c) { return clamp(c,0.0,255.0); }
float luma(vec3 c){return dot(c,vec3(.299,.587,.114));}
vec4 correction(int i){
  return texelFetch(tables,ivec2(i & 255, 2+(i >> 8)),0);
}
vec3 evaluate(vec3 rgb, int row){
  return vec3(texelFetch(tables,ivec2(int(rgb.r),row),0).r,
              texelFetch(tables,ivec2(int(rgb.g),row),0).g,
              texelFetch(tables,ivec2(int(rgb.b),row),0).b);
}
vec3 separate(vec3 c){
  float hi=max(c.r,max(c.g,c.b)),lo=min(c.r,min(c.g,c.b));
  float mid=max(min(c.r,c.g),min(max(c.r,c.g),c.b));
  int dominant=hi==c.r ? 0 : (hi==c.g ? 2 : 4);
  int complement=lo==c.b ? 1 : (lo==c.r ? 3 : 5);
  float weight=max(0.0,max(2.0*lo-255.0,255.0-2.0*hi));
  float neutral=255.0-(hi-lo)-weight;
  vec3 move=(hi-mid)*ink[dominant]+(mid-lo)*ink[complement]+weight*ink[lo>127.5 ? 6 : 8]+neutral*ink[7];
  vec3 room=relativeMode ? mix(255.0-c,c,greaterThan(move,vec3(0.0))) : vec3(255.0);
  return bounded(c-move*room);
}
void main(){
  vec4 raw=round(texelFetch(pixels,ivec2(gl_FragCoord.xy),0)*255.0);
  if(raw.a==0.0){result=raw/255.0;return;}
  vec3 c=evaluate(raw.rgb,0);
  if(usePrimary)c=bounded(c+primaryMatrix*(c-min(c.r,min(c.g,c.b))));
  if(useSelective)c=separate(c);
  if(useGrade){
    float y=16.0*luma(c);
    int i=int(y);
    vec3 a=correction(i).rgb;
    c=bounded(c+a+fract(y)*(correction(i+1).rgb-a));
  }
  if(useGain){
    vec3 first=evaluate(c,1);
    vec3 second=evaluate(min(floor(c)+1.0,vec3(255.0)),1);
    c=first+fract(c)*(second-first);
  }
  if(useTone){
    float y=luma(c);
    float muted=1.0-(max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b)))/255.0;
    float sat=tuning.y*(1.0+tuning.z*muted*muted);
    c=bounded(y+correction(int(16.0*y+.5)).a+(c-y)*sat);
  }
  result=vec4(roundEven(raw.rgb+tuning.x*(c-raw.rgb)),raw.a)/255.0;
}
