#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D pixels;
uniform ivec2 extent;
uniform ivec2 inset;
uniform vec4 sharpen;
uniform vec2 radius;
uniform vec3 presence;
uniform bool edges;
out vec4 color;
const vec3 Y=vec3(.299,.587,.114);
float blur(ivec2 p,int stride,float mid){
  float total=0.,norm=0.;
  for(int u=-1;u<=1;u++)for(int v=-1;v<=1;v++){
    ivec2 pos=p+ivec2(u,v)*stride;
    if(any(lessThan(pos,ivec2(0)))||any(greaterThanEqual(pos,extent)))continue;
    vec4 tap=texelFetch(pixels,pos,0);
    float w=(u==0?2.:1.)*(v==0?2.:1.)*round(tap.a*255.);
    total+=dot(round(tap.rgb*255.),Y)*w;
    norm+=w;
  }
  return norm>0.?total/norm:mid;
}
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy)+inset;
  vec4 src=texelFetch(pixels,p,0);
  if(src.a==0.){color=src;return;}
  vec3 rgb=round(src.rgb*255.);
  float y=dot(rgb,Y);
  float a=blur(p,1,y),b=blur(p,2,y),micro=y-a;
  float base=mix(a,b,radius.x);
  if(radius.y>0.)base=mix(base,blur(p,3,y),radius.y);
  float m=sharpen.z;
  float mask=m<=0.?1.:clamp((abs(micro)+abs(b-y)-m*m*22.)/(1.+10.*m),0.,1.);
  if(edges){color=vec4(vec3(roundEven(255.*mask)/255.),src.a);return;}
  float lift=sharpen.x*mask*sharpen.w*((y-base)*.88+micro*sharpen.y*.86);
  float medium=presence.x!=0.||presence.y!=0.?blur(p,4,y):y;
  float broad=presence.y!=0.?(blur(p,8,y)+blur(p,12,y)+blur(p,16,y))/3.:y;
  lift+=presence.y*clamp(medium-broad,-42.,42.)+presence.x*clamp(a-medium,-24.,24.);
  vec3 filtered=rgb+vec3(lift)+presence.z*(rgb-vec3(170.));
  color=vec4(roundEven(clamp(filtered,0.,255.))/255.,src.a);
}
