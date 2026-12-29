/*!
 * Dew Switch · 水滴开关
 * 浏览器原生组件。两个方向各有独立的水滴轨迹、植物变化和声音。
 * 支持按需加载网页资源或构建成无外部依赖的组件。
 */
(() => {
  'use strict';
  if (customElements.get('dew-switch')) return;
  const archive = /* offline-resources */ null;
  const scriptURL = document.currentScript?.src || location.href;
  const asset = name => new URL('../assets/'+name,scriptURL).href;
  if (!archive && location.protocol === 'file:') {
    const script = document.createElement('script');
    script.src = new URL('../dist/dew-switch.js',scriptURL).href;
    script.onerror = () => {
      failed('请先运行 npm run build 或 npm run dev');
    };
    document.head.appendChild(script);
    return;
  }
  const W = 1080, H = 600, CUT = 266, RATE = 30;
  const TILE = 24, PITCH = 28, COLS = 45, ROWS = 25, CELLS = COLS * ROWS;
  const clamp = (a, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, a));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = t => t * t * (3 - 2 * t);
  const prefersLess = matchMedia('(prefers-reduced-motion: reduce)');

  // 素材只解码一次。任意一帧都可直接寻址，拖动和回拉不依赖播放顺序。
  function bytes(base64) {
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64);
    const s = atob(base64), data = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) data[i] = s.charCodeAt(i);
    return data;
  }
  function unpack(info) {
    const src = bytes(info.lookup), table = new Uint16Array(150 * CELLS);
    let cursor = 0, previous = 0;
    for (const frame of info.frameList) {
      let row = frame * CELLS;
      for (let i = 0; i < CELLS;) {
        const op = src[cursor++], count = op & 63, kind = op >>> 6;
        if (!count || i + count > CELLS) throw Error('Damaged dew texture table');
        if (kind === 3) {
          const first = src[cursor++] + (src[cursor++] << 8);
          for (let j = 0; j < count; j++) table[row + i + j] = first + j;
        } else {
          const at = [previous, 6 * CELLS, 81 * CELLS][kind] + i;
          table.copyWithin(row + i, at, at + count);
        }
        i += count;
      }
      previous = row;
    }
    return table;
  }

  // 统计流中已读取的真实字节数。离线时按已解码素材的体积推进进度。
  const transferred = new Map();
  let totalBytes=0, lastPercent=-1;
  function updateProgress(file, loaded) {
    transferred.set(file,loaded);
    let current=0;
    for (const size of transferred.values()) current+=size;
    const percent=Math.min(100,Math.floor(current*100/Math.max(1,totalBytes)));
    if (percent<=lastPercent) return;
    lastPercent=percent;
    document.dispatchEvent(new CustomEvent('dewprogress',{detail:{current,total:totalBytes,percent}}));
  }
  function failed(detail) {
    document.dispatchEvent(new CustomEvent('dewerror',{detail}));
  }
  async function download(file) {
    const res=await fetch(asset(file));
    if (!res.ok) throw Error(file+' returned '+res.status);
    const size=INFO.sizes[file];
    if (!res.body?.getReader) {
      const data=new Uint8Array(await res.arrayBuffer());
      updateProgress(file,size);
      return data;
    }
    const reader=res.body.getReader(), chunks=[];
    let count=0;
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      chunks.push(value); count+=value.byteLength;
      updateProgress(file,Math.min(size,count));
    }
    const joined=new Uint8Array(count);
    let offset=0;
    for(const chunk of chunks) { joined.set(chunk,offset); offset+=chunk.byteLength; }
    updateProgress(file,size);
    return joined;
  }
  async function loadSheet(file, i) {
    const img = new Image();
    img.decoding='async';
    const url=archive ? null : URL.createObjectURL(new Blob([await download(file)],{type:'image/webp'}));
    try {
      img.src = url ?? 'data:image/webp;base64,'+archive.images[i];
      await img.decode();
      if (archive) updateProgress(file,INFO.sizes[file]);
      return img;
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }
  let resources;
  function library() {
    if (resources) return resources;
    const files = ['idle.webp','growth.webp','decay.webp','garden.webp'];
    totalBytes=Object.values(INFO.sizes).reduce((a,b)=>a+b,0);
    const map = unpack(INFO);
    const sheets = files.map(loadSheet);
    const sound=archive ? Promise.resolve() : loadSound().catch(()=>{});
    const audioReady=sound.then(()=>updateProgress('water.wav',INFO.sizes['water.wav']));
    const ready=Promise.all([...sheets,audioReady]);
    ready.catch(()=>failed('素材加载失败，请重试'));
    return resources = { map, first:sheets[0], ready };
  }
  function ellipse(n) {
    const [x, y, a, b, s] = INFO.ellipses[n];
    return [x, y - CUT, a, b, s];
  }
  function between(n, m, t) {
    if (t < 0.001) m = n, t = 0;
    if (t > 0.999) n = m, t = 0;
    return { n, m, t, a: ellipse(n), b: ellipse(m) };
  }
  function sample(f) {
    // 静止阶段用更稀的采样保留花枝摇动，拖动阶段保留所有原始采样。
    let l = 0, r = samples.length - 1;
    while (r - l > 1) {
      const i = (l + r) >> 1;
      if (samples[i] <= f) l = i;
      else r = i;
    }
    const x = samples[l], y = samples[r];
    return between(x % 150, y % 150, clamp((f - x) / (y - x)));
  }

  // 椭圆坐标系跟随水滴的中心、长短轴和剪切量。先对齐折射层，再混合。
  // 被水滴遮挡的草地仅从可见的一侧采样，避免快速移动时出现双轮廓。
  const vertex = `#version 300 es
    out vec2 spot;
    void main(){
      vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
      spot = p * vec2(1080.0, 600.0);
      gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
    }`;
  // 苔藓层与独立的花冠先画进同一块离屏纹理。水滴折射的是此刻的花园。
  const bedFragment = `#version 300 es
    precision highp float;
    in vec2 spot;
    uniform sampler2D layers;
    uniform float front;
    out vec4 result;
    void main(){
      vec2 size = vec2(1080.,2160.);
      vec4 dry = texture(layers,spot/size);
      vec4 green = texture(layers,(spot+vec2(0.,600.))/size);
      float strand = dot(dry.rgb-green.rgb,vec3(.45,.8,.53));
      float border = front-spot.x+31.*strand+14.*sin(spot.y*.036)
                   + 11.*sin(spot.y*.103+spot.x*.026)+4.*sin(spot.y*.237);
      float t = smoothstep(-30.,38.,border);
      // 伸出草沿的蕨叶从根部向上长，避免露出悬在空中的叶尖。
      float tip=1.-smoothstep(87.,130.,spot.y);
      float sprout=smoothstep(-10.,57.,front-spot.x-.83*(111.-spot.y));
      t=mix(t,sprout,tip);
      float growth = smoothstep(-78.,52.,border);
      dry.rgb *= mix(vec3(1.),vec3(.72,1.25,.80),growth);
      result = mix(dry,green,t);
    }`;
  const flowerVertex = `#version 300 es
    uniform vec4 seed[32], bloom[32], bend[32];
    uniform int count;
    out vec2 uv, offset;
    out float fade;
    flat out int shadow;
    void main(){
      const vec2 q[6]=vec2[6](vec2(-1,-1),vec2(1,-1),vec2(-1,1),
                              vec2(-1,1),vec2(1,-1),vec2(1,1));
      int i=gl_InstanceID % count;
      shadow=int(gl_InstanceID<count);
      offset=q[gl_VertexID];
      vec4 crop=seed[i], pose=bloom[i], wind=bend[i];
      fade=wind.z;
      uv=(crop.xy+vec2(0.,1200.)+offset*crop.z)/vec2(1080.,2160.);
      vec2 p=pose.xy+mat2(wind.x,wind.y,-wind.y,wind.x)*(offset*pose.zw);
      p+=vec2(2.8,3.8)*float(shadow);
      gl_Position=vec4(2.*p/vec2(1080.,600.)-1.,0.,1.);
    }`;
  const flowerFragment = `#version 300 es
    precision highp float;
    in vec2 uv, offset;
    in float fade;
    flat in int shadow;
    uniform sampler2D layers;
    out vec4 result;
    void main(){
      vec4 petal=texture(layers,uv)*fade*(1.-smoothstep(.953,1.,length(offset)));
      if(shadow==1) result=vec4(.023,.020,.005,.164)*petal.a;
      else result=petal;
    }`;

  const fragment = `#version 300 es
    precision highp float;
    precision highp int;
    precision highp usampler2D;
    in vec2 spot;
    uniform usampler2D cells;
    uniform sampler2D sheet0, sheet1, sheet2;
    uniform ivec2 index;
    uniform vec4 startE, endE;
    uniform vec2 tilt;
    uniform float part;
    out vec4 result;
    vec4 readAt(vec2 p,int frame){
      vec2 safe = clamp(p, vec2(0.5), vec2(1079.5,599.5));
      ivec2 tile = ivec2(safe / 24.0);
      int id = int(texelFetch(cells, tile + ivec2(0,25*frame),0).r);
      if(id == 0) return vec4(0.0);
      vec2 at = vec2(id%146,id/146)*28.0 + 2.0 + safe - vec2(tile)*24.0;
      if (at.y < 308.0) return textureLod(sheet0, at / vec2(textureSize(sheet0,0)), 0.0);
      if (at.y < 4396.0) return textureLod(sheet1, (at - vec2(0,308)) / vec2(textureSize(sheet1,0)), 0.0);
      return textureLod(sheet2, (at - vec2(0,4396)) / vec2(textureSize(sheet2,0)), 0.0);
    }
    vec2 unitAt(vec2 p,vec4 e,float s) {
      float y = (p.y - e.y) / e.w;
      return vec2((p.x - e.x - s*y) / e.z, y);
    }
    vec2 toPixel(vec2 u,vec4 e,float s){
      return e.xy + e.zw*u + vec2(s*u.y,0);
    }
    float edge(vec2 p, vec4 e, float s) {
      return (length(unitAt(p,e,s))-1.0) * min(e.z,e.w);
    }
    vec4 film(vec2 p,vec4 now,float slope){
      if((index.x==index.y || part<=0.) && now==startE && slope==tilt.x)
        return readAt(p,index.x);
      vec2 u=unitAt(p,now,slope);
      float d = (length(u)-1.0)*min(now.z,now.w);
      vec4 drop = vec4(0.0);
      if(d < 9.0) {
        drop = mix(readAt(toPixel(u,startE,tilt.x),index.x),
                   readAt(toPixel(u,endE,tilt.y),index.y),part);
        if (d < 1.0) return drop;
      }
      float alpha = part;
      if(d < 60.0) {
        float a = smoothstep(-2.0,6.0,edge(p,startE,tilt.x));
        float b = smoothstep(-2.0,6.0,edge(p,endE,tilt.y));
        alpha = part*b / max(0.0001, (1.0-part)*a + part*b);
      }
      vec4 garden = mix(readAt(p,index.x), readAt(p,index.y), alpha);
      return d < 9.0 ? mix(drop,garden,smoothstep(1.0,9.0,d)) : garden;
    }
    uniform sampler2D landscape, layers;
    uniform vec4 liveE;
    // 占比、侧倾、带方向的速度、弹性形变量
    uniform vec4 motion;
    uniform float ripple, splash, moisture;
    const vec2 size=vec2(1080.,600.);
    float bell(float x) { return exp(-x*x); }
    float glow(vec2 x) { return exp(-dot(x,x)); }
    vec4 bed(vec2 p){ return textureLod(landscape,p/size,0.); }
    // 单层折射模型。入射方向垂直画面，水的折射率取 1.333。
    vec4 water(vec2 p, vec2 u, vec4 e, float slope){
      vec4 ground=bed(p);
      vec2 shade=unitAt(p-vec2(18.,24.),e,slope);
      ground.rgb*=1.-.39*(1.-smoothstep(.87,1.17,length(shade)));
      float r=length(u);
      if(r>1.52) return ground;
      vec2 a=u/max(.0001,r);
      float incoming=dot(a,vec2(-.7071,-.7071));
      float outgoing=-incoming;
      float pool=glow((u-vec2(.45,1.)) / vec2(.40,.198));
      float focus=sin(spot.x*.063+spot.y*.182)+sin(spot.x*.144-spot.y*.081+.6*sin(spot.x*.225));
      float refractedLight=pool*(.70+.37*bell(focus*2.1))+
            .67*bell((r-1.07)/.062)*smoothstep(.74,1.,outgoing);
      ground.rgb+=refractedLight*ground.rgb*vec3(.90,.75,.11);
      if(r>1.01) return ground;

      float z=sqrt(max(.0001,1.-r*r));
      vec3 N=normalize(vec3(u,z));
      vec3 T=refract(vec3(0.,0.,-1.),N,1./1.333);
      vec2 through=u+T.xy*(1.11*z+.32+.29*pow(1.-z,2.))/max(.1,-T.z);
      through.x+=motion.z*.028*(1.-r*r);
      through.y+=ripple*.014*(u.x*u.x-u.y*u.y);
      vec2 target=toPixel(through,e,slope);
      vec2 prism=a*(.22+.70*r*r);
      vec3 c=bed(target).rgb;
      vec3 left=bed(target-prism).rgb, right=bed(target+prism).rgb;
      c=vec3(mix(c.r,left.r,.58),c.g,mix(c.b,right.b,.58));
      c=mix(c,(left+right+bed(target+prism.yx).rgb+bed(target-prism.yx).rgb)*.25,.35);
      // 将小尺度纹理还给被放大的苔藓，保持中心通透。
      vec3 diffuse=(bed(target+vec2(2.7,2.)).rgb+bed(target-vec2(2.7,2.)).rgb+
                   bed(target+vec2(2.,-2.7)).rgb+bed(target-vec2(2.,-2.7)).rgb)*.25;
      c+=clamp(c-diffuse,vec3(-.14),vec3(.14))*.39;
      c=c*vec3(.975,.98,.938)+vec3(.003,.004,.019);
      float rim=smoothstep(.70,1.,r);
      float sky=pow(1.-z,2.3);
      float lightSide=smoothstep(.16,1.,incoming);
      float exitSide=smoothstep(.04,1.,outgoing);
      vec3 key=mix(vec3(.935,.853,.65),vec3(.749,.939,.687),moisture);
      vec3 haze=mix(vec3(.79,.832,.89),key,lightSide);
      float fresnel=.01+sky*.54+rim*(.06+.104*lightSide+.044*exitSide);
      c=mix(c,haze,clamp(fresnel,0.,.91));
      // 原素材中分离出的窗户反射，按曲面与观察角度连续重投影。
      float phase=clamp((e.x-317.)/445.,0.,1.);
      vec2 shift=vec2((phase-.5)*.126+motion.z*.04,.02*ripple-.028*motion.w);
      vec2 mirror=u+shift*(1.-r*r)+.115*vec2(u.y,-u.x)*(phase-.5+motion.z*.43);
      vec2 map=vec2(540.,1980.)+clamp(mirror,vec2(-1.),vec2(1.))*178.;
      vec4 windowLight=textureLod(layers,map/vec2(1080.,2160.),0.);
      c=c*(1.-windowLight.a)+windowLight.rgb;
      float ring=bell((r-.987)/.007)*(.21+.58*lightSide+.44*exitSide)+
                 bell((r-.95)/.021)*(.12+.17*lightSide);
      c=mix(c,haze,min(.92,ring));
      float foot=bell((r-.922)/.050)*smoothstep(.452,1.,a.y);
      c=mix(c,vec3(.805,.853,.882),foot*(.25+.44*motion.w));
      float gleam=bell((r-.93)/.007)*pow(max(0.,outgoing),11.);
      c=mix(c,vec3(.96,.92,.78),gleam*.65);
      c+=glow((u-vec2(.39,.72))/vec2(.32,.25))*vec3(.15,.14,.023);
      // 松手回弹后接回静止水面的细节。手指未松开时始终只显示一次实时折射。
      if(splash>0.){
        bool rightEnd=phase>.5;
        vec4 home=rightEnd?vec4(762.,282.,165.,157.):vec4(317.,279.,173.,162.);
        vec2 base=u+vec2((e.x-home.x)*.0021,(e.y-home.y)*.001)*(1.-r*r);
        vec3 endpoint=readAt(toPixel(base,home,0.),rightEnd?81:6).rgb;
        c=mix(c,endpoint,splash*(.97-.16*motion.w));
      }
      return mix(vec4(c,1.),ground,smoothstep(.993,1.004,r));
    }
    // 左上方的斜射光在弯曲的表面形成窄弧，亮芯只落在弧线的一小段上。
    vec4 sunlight(vec4 color,vec2 u){
      float r=length(u);
      float angle=dot(u/max(.001,r),vec2(-.707107,-.707107));
      float slant=smoothstep(.2,1.,angle)*smoothstep(.49,.97,r)*(1.-smoothstep(.977,1.023,r));
      float streak=bell((r-.833-.024*u.x)/.013)*pow(max(0.,angle),24.);
      float pin=glow((u-vec2(-.549,-.621))/vec2(.043,.033));
      float flare=glow((u-vec2(-.54,-.63))/vec2(.204,.188));
      color.rgb=mix(color.rgb,mix(vec3(.997,.844,.425),vec3(.638,.949,.489),moisture)*color.a,.125*slant+.075*flare);
      color.rgb=mix(color.rgb,mix(vec3(1.,.916,.645),vec3(.816,.996,.729),moisture)*color.a,min(.81,.39*streak+.63*pin));
      float falloff=1.-smoothstep(195.,930.,spot.x*.764+spot.y*.646);
      vec3 beam=mix(vec3(1.,.824,.371),vec3(.675,1.,.522),moisture);
      color.rgb+=falloff*.078*beam*max(vec3(0.),vec3(color.a)-color.rgb);
      return color;
    }
    void main(){
      vec2 p=spot;
      vec4 now=mix(startE,endE,part);
      float slope=mix(tilt.x,tilt.y,part);
      float amount=motion.x;
      if(amount>0.) { now=liveE; slope=motion.y; }
      vec2 u=unitAt(p,now,slope);
      vec4 c=vec4(0.);
      if(amount<1.) c=film(p,now,slope);
      if(amount>0.){
        vec2 shape=u;
        shape.x+=.022*motion.z*(1.-u.y*u.y);
        shape.y+=.013*ripple*(u.x*u.x-.25);
        vec4 simulated=water(p,shape,now,slope);
        // 仅松手后让原片的飞溅小水珠越过草沿，拖动期间不会倒放飞溅。
        if(splash>0. && abs(u.x)>1.01){
          vec2 d=vec2(max(0.,abs(p.x-540.)-251.),p.y-306.);
          float border=smoothstep(204.,231.,length(d));
          if(border>0.) simulated=mix(simulated,film(p,now,slope),border*splash);
        }
        c=mix(c,simulated,amount);
        u=mix(u,shape,amount);
      }
      result=sunlight(c,u);
    }`;


  function gpu(canvas, gl, table) {
    function compile(vs,fs) {
      const program=gl.createProgram();
      for (const [type,text] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]) {
        const shader=gl.createShader(type);
        gl.shaderSource(shader,text);
        gl.compileShader(shader);
        gl.attachShader(program,shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program,gl.LINK_STATUS)) {
        const log=gl.getAttachedShaders(program).map(s=>gl.getShaderInfoLog(s)).join(' ');
        throw Error(log+gl.getProgramInfoLog(program));
      }
      return program;
    }
    const textures=[];
    const program=compile(vertex,fragment);
    // 不翻转离屏图，便于用同一套从左上到右下的素材坐标采样。
    const bed=compile(vertex.replace('1.0 - p.y * 2.0','p.y * 2.0 - 1.0'),bedFragment);
    const flowers=compile(flowerVertex,flowerFragment);
    const u = name => gl.getUniformLocation(program,name);
    const index=u('index'), a=u('startE'), b=u('endE'), tilt=u('tilt'), t=u('part');
    const liveE=u('liveE'), motion=u('motion'), ripple=u('ripple'), splash=u('splash'), moisture=u('moisture');
    const front=gl.getUniformLocation(bed,'front');
    const bloom=gl.getUniformLocation(flowers,'bloom[0]'), bend=gl.getUniformLocation(flowers,'bend[0]');
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(program);
    const slots=['cells','sheet0','sheet1','sheet2','layers','landscape'];
    for (let i = 0; i < slots.length; i++) {
      const obj = gl.createTexture();
      textures.push(obj);
      gl.activeTexture(gl.TEXTURE0+i);
      gl.bindTexture(gl.TEXTURE_2D,obj);
      for (const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D,p,gl.CLAMP_TO_EDGE);
      for (const p of [gl.TEXTURE_MAG_FILTER,gl.TEXTURE_MIN_FILTER]) gl.texParameteri(gl.TEXTURE_2D,p,i?gl.LINEAR:gl.NEAREST);
      gl.uniform1i(u(slots[i]),i);
      if (!i) {
        gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.R16UI,COLS,150*ROWS,0,gl.RED_INTEGER,gl.UNSIGNED_SHORT,table);
      } else {
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,i===5?W:1,i===5?H:1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
      }
    }
    const fbo=gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,textures[5],0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)
      throw Error('Cannot allocate garden buffer');
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);
    for(const shader of [bed,flowers]) {
      gl.useProgram(shader);
      gl.uniform1i(gl.getUniformLocation(shader,'layers'),4);
    }
    gl.uniform1i(gl.getUniformLocation(flowers,'count'),INFO.flowers.length);
    gl.uniform4fv(gl.getUniformLocation(flowers,'seed[0]'),new Float32Array(INFO.flowers.flat()));
    function paintGarden(water){
      gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
      gl.viewport(0,0,W,H);
      gl.useProgram(bed);
      gl.uniform1f(front,water.front);
      gl.drawArrays(gl.TRIANGLES,0,3);
      gl.enable(gl.BLEND);
      gl.useProgram(flowers);
      gl.uniform4fv(bloom,water.bloom);
      gl.uniform4fv(bend,water.bend);
      gl.drawArraysInstanced(gl.TRIANGLES,0,6,INFO.flowers.length*2);
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    }
    return {
      load(i,img) {
        gl.activeTexture(gl.TEXTURE1+i);
        gl.bindTexture(gl.TEXTURE_2D,textures[i+1]);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,img);
        if (gl.getError() !== gl.NO_ERROR) throw Error('Texture allocation failed');
      },
      draw(p) {
        const water=p.fluid;
        if(water?.amount) paintGarden(water);
        gl.useProgram(program);
        gl.viewport(0,0,canvas.width,canvas.height);
        gl.uniform2i(index,p.n,p.m);
        gl.uniform4f(a,p.a[0],p.a[1],p.a[2],p.a[3]);
        gl.uniform4f(b,p.b[0],p.b[1],p.b[2],p.b[3]);
        gl.uniform2f(tilt,p.a[4],p.b[4]);
        gl.uniform1f(t,p.t);
        gl.uniform1f(moisture,p.light);
        if(water) {
          const e=water.e;
          gl.uniform4f(liveE,e[0],e[1],e[2],e[3]);
          gl.uniform4f(motion,water.amount,e[4],water.speed,water.stretch);
          gl.uniform1f(ripple,water.ripple);
          gl.uniform1f(splash,water.splash);
        } else gl.uniform4f(motion,0,0,0,0);
        gl.drawArrays(gl.TRIANGLES,0,3);
      },
      destroy() {
        gl.deleteFramebuffer(fbo);
        textures.forEach(x=>gl.deleteTexture(x));
        for (const p of [program,bed,flowers]) gl.deleteProgram(p);
      }
    };
  }

  // Canvas 2D 兼容路径。只缓存最近的两帧，连续绘制时只替换有变化的区块。
  function raster(canvas, table) {
    const ctx = canvas.getContext('2d', {alpha:true}), imgs = [], cache = [];
    for (let j = 0; j < 2; j++) {
      const tile = document.createElement('canvas');
      tile.width = W; tile.height = H;
      const g = tile.getContext('2d');
      g.imageSmoothingEnabled = false;
      cache.push({ tile, g, frame: -1 });
    }
    function assemble(n, avoid) {
      const hit = cache.find(x => x.frame === n);
      if (hit) return hit.tile;
      const dest = cache.find(x => x.tile !== avoid);
      const { g, frame } = dest;
      for (let k = 0; k < CELLS; k++) {
        const id = table[n*CELLS+k];
        if (frame !== -1 && table[frame*CELLS+k] === id) continue;
        const dx = k%COLS*TILE, dy = Math.floor(k/COLS)*TILE;
        g.clearRect(dx,dy,TILE,TILE);
        if (!id) continue;
        const sx = id%146*PITCH+2, sy = Math.floor(id/146)*PITCH+2;
        const i = sy < INFO.pages[1] ? 0 : sy < INFO.pages[2] ? 1 : 2;
        g.drawImage(imgs[i],sx,sy-INFO.pages[i],TILE,TILE,dx,dy,TILE,TILE);
      }
      dest.frame = n;
      return dest.tile;
    }
    function recorded(p) {
      const img = assemble(p.n);
      ctx.setTransform(canvas.width/W,0,0,canvas.height/H,0,0);
      ctx.clearRect(0,0,W,H);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      if (p.n === p.m || p.t === 0) {
        ctx.drawImage(img,0,0);
        return;
      }
      const next = assemble(p.m,img);
      const e = p.a.map((x,i) => lerp(x,p.b[i],p.t));
      // 由两侧可见的植被补全水滴外缘。
      ctx.globalAlpha = 1-p.t;
      ctx.drawImage(img,0,0);
      ctx.globalAlpha = p.t;
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(next,0,0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      if (Math.abs(p.a[0] - p.b[0]) < .05 && Math.abs(p.a[2] - p.b[2]) < .05) return;
      const matrix = q => new DOMMatrix([q[2],0,q[4],q[3],q[0],q[1]]);
      const transform = matrix(e);
      const ring = (q, scale) => {
        const poly = new Path2D(), circ = new Path2D();
        circ.arc(0,0,scale,0,2*Math.PI);
        poly.addPath(circ, matrix(q));
        return poly;
      };
      const images = [img,next];
      for (const i of [0,1]) {
        ctx.save();
        ctx.clip(ring(i===0 ? p.a : p.b,1.035));
        ctx.drawImage(images[1-i],0,0);
        ctx.restore();
      }
      ctx.save();
      ctx.clip(ring(e,1.02));
      for (const i of [0,1]) {
        ctx.save();
        const m = transform.multiply(matrix(i===0 ? p.a : p.b).inverse());
        ctx.transform(m.a,m.b,m.c,m.d,m.e,m.f);
        ctx.globalAlpha = i ? p.t : 1;
        ctx.drawImage(images[i],0,0);
        ctx.restore();
      }
      ctx.restore();
    }
    // 没有 WebGL 时共享同一套弹簧、湿度和花朵姿态，用裁切放大近似折射。
    function layer() {
      const surface=document.createElement('canvas');
      surface.width=W; surface.height=H;
      return surface.getContext('2d');
    }
    const soil=layer(), grass=layer(), frame=layer();
    function landscape(f){
      const map=imgs[3];
      soil.clearRect(0,0,W,H);
      grass.clearRect(0,0,W,H);
      soil.drawImage(map,0,0,W,H,0,0,W,H);
      grass.drawImage(map,0,H,W,H,0,0,W,H);
      const mask=grass.createLinearGradient(f.front-55,0,f.front+45,0);
      mask.addColorStop(0,'white');
      mask.addColorStop(1,'transparent');
      soil.save(); grass.save();
      grass.globalCompositeOperation='destination-in';
      soil.globalCompositeOperation='destination-out';
      soil.fillStyle=grass.fillStyle=mask;
      for(const layer of [soil,grass]) layer.fillRect(0,0,W,H);
      soil.globalCompositeOperation='lighter';
      soil.drawImage(grass.canvas,0,0);
      soil.restore(); grass.restore();
      for(let i=0;i<INFO.flowers.length;i++){
        const j=4*i, a=f.bend[j+2];
        if(a<.001) continue;
        const [x,y,r]=INFO.flowers[i], c=f.bend[j], s=f.bend[j+1];
        soil.save();
        soil.setTransform(c,s,-s,c,f.bloom[j],f.bloom[j+1]);
        soil.scale(f.bloom[j+2],f.bloom[j+3]);
        soil.globalAlpha=a;
        soil.beginPath(); soil.arc(0,0,1,0,Math.PI*2); soil.clip();
        soil.drawImage(map,x-r,H*2+y-r,2*r,2*r,-1,-1,2,2);
        soil.restore();
      }
    }
    function lens(f){
      const [x,y,a,b,slope]=f.e;
      frame.clearRect(0,0,W,H);
      frame.drawImage(soil.canvas,0,0);
      frame.save();
      frame.transform(a,0,slope,b,x,y);
      const shade=frame.createRadialGradient(.12,.15,.58,.12,.15,1.15);
      shade.addColorStop(0,'#130f0080');
      shade.addColorStop(.71,'#130f005e');
      shade.addColorStop(1,'#130f0000');
      frame.fillStyle=shade;
      frame.fillRect(-1.3,-1.3,2.6,2.6);
      frame.beginPath(); frame.arc(0,0,1,0,Math.PI*2); frame.clip();
      frame.drawImage(soil.canvas,x-a*.661+f.speed*4,y-b*.661,1.322*a,1.322*b,-1,-1,2,2);
      const rim=frame.createRadialGradient(0,0,0,0,0,1);
      for(const [at,color] of [[0,'#0a17140a'],[.69,'#0c101322'],[.89,'#c0d5ec3f'],
                                [.953,'#dbe7f080'],[.98,'#ecdbaa78'],[.994,'#ecf4ecd2'],[1,'#40352785']])
        rim.addColorStop(at,color);
      frame.fillStyle=rim;
      frame.fillRect(-1,-1,2,2);
      const offset=(x-540)/3700+f.speed*.038;
      frame.drawImage(imgs[3],360,1800,360,360,-1.012-offset,-1.012,2.024,2.024);
      const glint=frame.createRadialGradient(-.56,-.62,0,-.56,-.62,.31);
      const tint=Math.round(255-f.wet*88)+','+Math.round(211+f.wet*38)+',127';
      glint.addColorStop(0,'rgba('+tint+',.64)');
      glint.addColorStop(.19,'rgba('+tint+',.19)');
      glint.addColorStop(1,'rgba('+tint+',0)');
      frame.fillStyle=glint;
      frame.fillRect(-1,-1,2,2);
      frame.restore();
    }
    function draw(p){
      const f=p.fluid;
      if(!f?.amount) return recorded(p);
      landscape(f); lens(f);
      if(f.amount<1 || f.splash) recorded(p);
      else ctx.clearRect(0,0,W,H);
      ctx.save();
      if(!f.splash && f.amount<1){
        ctx.globalCompositeOperation='destination-out';
        ctx.globalAlpha=f.amount;
        ctx.fillRect(0,0,W,H);
        ctx.globalCompositeOperation='lighter';
      }
      ctx.globalAlpha=f.amount;
      ctx.drawImage(frame.canvas,0,0);
      ctx.restore();
    }
    return {
      load(i,img) { imgs[i] = img; }, draw,
      destroy() {
        for(const c of [...cache.map(x=>x.tile),soil.canvas,grass.canvas,frame.canvas])
          c.width=c.height=1;
      }
    };
  }

  // 原片的按压、滑行、落水与鸟鸣分别触发，长按或拖动中止时不会预播后段。
  let context, recording, soundBytes;
  function prepareSound() {
    if (!context || recording || (!archive && !soundBytes)) return;
    const data = archive ? bytes(archive.sound) : soundBytes;
    const samples = new Int16Array(data.buffer,data.byteOffset,data.byteLength/2);
    recording = context.createBuffer(2, samples.length/2, 44100);
    for (let j=0; j<2; j++) {
      const track = recording.getChannelData(j);
      for (let i=0; i<track.length; i++) track[i] = samples[2*i+j] / 32768;
    }
  }
  async function loadSound() {
    const data = await download('water.wav');
    const view = new DataView(data.buffer);
    for (let pos=12; pos+8<=data.length;) {
      const len=view.getUint32(pos+4,true);
      if (view.getUint32(pos)===0x64617461) {
        soundBytes=data.subarray(pos+8,pos+8+len);
        prepareSound();
        return;
      }
      pos+=8+len+(len&1);
    }
  }
  function unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      if (!context || context.state === 'closed') {
        context = new AC({latencyHint:'interactive'});
        recording = null;
      }
      prepareSound();
      if (context.state !== 'running') context.resume().catch(()=>{});
    } catch { /* 静音或系统限制不影响开关本身 */ }
  }
  class Foley {
    constructor(host) { this.host=host; this.voices=new Map(); }
    play(key, start, end, gain=1, loop=false) {
      if (this.host.muted || !context || !recording || document.hidden) return;
      this.stop(key);
      const voice = context.createBufferSource(), level = context.createGain();
      voice.buffer = recording;
      voice.connect(level).connect(context.destination);
      const at = context.currentTime, duration = end - start;
      level.gain.setValueAtTime(0,at);
      level.gain.linearRampToValueAtTime(gain,at+.006);
      if (loop) {
        voice.loop=true; voice.loopStart=start; voice.loopEnd=end;
        voice.start(at,start);
      } else {
        level.gain.setValueAtTime(gain,at+duration-.019);
        level.gain.linearRampToValueAtTime(0,at+duration);
        voice.start(at,start,duration);
      }
      const token = { voice, level };
      this.voices.set(key,token);
      voice.onended = () => {
        if (this.voices.get(key) === token) this.voices.delete(key);
        voice.disconnect(); level.disconnect();
      };
    }
    stop(key, fade=.025) {
      const item = this.voices.get(key);
      if (!item) return;
      const at=context.currentTime, {voice,level}=item;
      level.gain.cancelScheduledValues(at);
      level.gain.setValueAtTime(level.gain.value,at);
      level.gain.linearRampToValueAtTime(0,at+fade);
      voice.stop(at+fade+.005);
      this.voices.delete(key);
    }
    quiet() { for (const key of this.voices.keys()) this.stop(key); }
    press(side) {
      if (this.host.muted) return;
      unlock();
      this.quiet();
      const offset=side?2.5:0;
      this.play('press',offset+.251,offset+.422,.95);
    }
    slide(side,travel=0) {
      const offset=side?2.5:0;
      this.play('water',offset+.405+clamp(travel)*.50,offset+1.062,.91);
    }
    land(side, short=false) {
      const offset=side?2.5:0;
      this.stop('water'); this.stop('scrub');
      this.play('land',offset+1.069,offset+(short?1.306:2.212),short?.53:.96);
    }
    scrub(side, speed) {
      if (speed < .075) return;
      const ofs=side?2.5:0;
      if (!this.voices.has('scrub')) this.play('scrub',ofs+.51,ofs+.997,.66,true);
      const item = this.voices.get('scrub');
      if (item) {
        item.voice.playbackRate.setTargetAtTime(clamp(.85 + speed*.1,.85,1.17),context.currentTime,.03);
        item.level.gain.setTargetAtTime(clamp(.32+speed*.24,.35,.86),context.currentTime,.028);
      }
    }
  }

  const HOLD = 6.15, IMPACT = 26.12, END = 75;
  function illumination(side,time,fluid) {
    const natural=side?1-smooth(clamp((time-10)/16)):smooth(clamp((time-15)/20));
    return fluid?.amount ? lerp(natural,fluid.wet,fluid.amount) : natural;
  }
  function ratio(side, time) {
    const p = sample((side ? 81 : 6) + clamp(time,0,END));
    return clamp((lerp(p.a[0],p.b[0],p.t) - 317) / 445);
  }
  // 手势坐标与水滴中心的实测位移之间的反函数。屏幕拖动一厘米，水滴也走一厘米。
  function atPosition(side, position) {
    const progress = side ? 1 - position : position;
    if (progress < .001) return HOLD;
    const base = side ? 81 : 6;
    const x0=INFO.ellipses[base+10][0];
    let last = side ? (762-x0)/445 : (x0-317)/445, time = 10;
    for (let i=11; i<=28; i++) {
      const x = INFO.ellipses[base + i][0];
      const n = side ? (762-x)/445 : (x-317)/445;
      if (n <= last) continue;
      if (n >= progress) return lerp(time,i,(progress-last)/(n-last));
      last=n; time=i;
    }
    return 28;
  }

  // 水滴上按下时保留抓取偏移，草地上按下时直接定位到指针。
  // 滑出端点后把多余行程丢掉，回拖 1px 即可离开端点。
  function follow(g,x,now) {
    const dx=(x-g.x)/g.travel;
    const previous=g.target;
    const contact=clamp((x-g.left)/g.travel);
    const next=g.overDrop?clamp(previous+dx):contact;
    const dt=clamp(now-g.at,5,90);
    g.x=x;
    g.target=next;
    g.speed=lerp(g.speed,clamp(dx*1000/dt,-7,7),1-Math.exp(-dt/22));
    g.at=now;
    const path=g.path;
    if(!g.overDrop && path.length===1) path[0].p=clamp((g.startX-g.left)/g.travel);
    path.push({p:next,t:now});
    while(path.length>2 && path[1].t<now-88) path.shift();

    // 手指可能抓在内缘，已经跨过中线时水滴中心还在起始侧。
    // 记住有效的顺向拖动，只有明确拉回起点附近才解除吸附。
    // 回弹途中再次抓住水滴，以屏幕上的实际位置为准。
    const dir=g.origin>=.5?-1:1;
    const travel=(x-g.startX)*dir;
    const progress=dir>0?next:1-next;
    const finger=dir>0?contact:1-contact;
    const threshold=clamp(.18*g.travel,16,48);
    g.maxPull=Math.max(g.maxPull,travel);
    g.excursion=Math.max(g.excursion,Math.abs(x-g.startX));
    if(g.overDrop){
      if(dx*dir>0 && (travel>=threshold-.5 || (travel>=9 && finger>=.5))) g.armed=true;
      if(g.armed && ((travel<=threshold*.34 && progress<.14) ||
          (progress<.22 && g.maxPull-travel>g.travel*.32 && finger<.48))){
        g.armed=false;
        g.maxPull=Math.max(0,travel);
      }
    }
  }

  // 水滴是可短拨的开关。草地则按指针落点选边，轻微手抖仍按点击处理。
  function releaseTarget(g,now) {
    if(g.excursion<=6 && now-g.downAt<360) return !g.startValue;
    if(g.armed) return g.origin<.5;
    const p=g.target, recent=g.path[0], elapsed=now-g.at;
    const distance=p-recent.p;
    const speed=distance*1000/clamp(now-recent.t,22,145);
    const flick=g.overDrop && elapsed<70 && Math.abs(distance)*g.travel>=12 &&
                Math.abs(speed)>.74 && (p-g.origin)*distance>0;
    if(flick) return distance>0;
    if(Math.abs(p-.5)<.006) return g.origin<.5;
    return p>.5;
  }

  function glide(from,to,speed) {
    const d=to-from;
    const v=clamp(Math.sign(d)*speed,0,6);
    const duration=Math.abs(d)<.002?0:clamp(.085+.22*Math.sqrt(Math.abs(d))-.017*v,.082,.30);
    const tangent=clamp(v*duration/Math.max(.001,Math.abs(d)),0,2.6);
    return {
      duration,elapsed:0,to,
      at(t){
        // 保留松手时的顺向速度，收尾速度为零。位置始终在起点与目标之间。
        const q=duration?clamp(t/duration):1;
        return lerp(from,to,smooth(q)+tangent*q*(1-q)*(1-q));
      }
    };
  }

  // 指针只指定水滴的水平位置。长短轴、侧倾和草地的湿润速度各自独立。
  // 固定最大积分步长，避免低帧率下弹簧过冲或反向拖动时突然跳变。
  const axes = p => p.a.map((v,i)=>lerp(v,p.b[i],p.t));
  class Water {
    constructor(start, position) {
      this.start=start;
      this.e=axes(start);
      this.initialX=this.e[0];
      this.wet=position;
      this.age=this.amount=this.speed=this.stretch=this.splash=this.ripple=0;
      this.v=new Float32Array(5);
      this.bloom=new Float32Array(INFO.flowers.length*4);
      this.bend=new Float32Array(INFO.flowers.length*4);
    }
    move(target) { return 317+445*clamp(target); }
    step(x,dt,mode,time,pose) {
      dt=Math.max(1/240,dt);
      this.age+=dt;
      const fwd=mode==='forward', back=mode==='back', rest=mode==='recover';
      this.recovery=rest?(this.recovery||0)+dt:0;
      const recorded=axes(pose);
      const join=rest?smooth(clamp(this.recovery/.175)):fwd?smooth(clamp((time-25)/5)):back?smooth(clamp((11-time)/8)):0;
      if(back) x=lerp(clamp(x,317,762),x,join);
      const distance=x-this.e[0], t=clamp((x-317)/445);
      const velocity=clamp(distance/(dt*890),-1,1);
      const speedBefore=this.speed;
      this.speed=lerp(this.speed,velocity,1-Math.exp(-dt*20));
      this.stretch=lerp(this.stretch,Math.abs(this.speed),1-Math.exp(-dt*15));
      this.wet=lerp(this.wet,t,1-Math.exp(-dt*12.6));
      this.front=-78+1236*this.wet+56*Math.sin(this.wet*2*Math.PI);
      const impulse=this.speed-speedBefore;
      this.ripple=clamp(this.ripple*Math.exp(-dt*9)+impulse*1.75,-1,1);
      const e=this.e, v=this.v, pull=this.stretch;
      e[0]=x;
      const ideal=[x,288+2*t+6*pull,185-6*t+22*pull,165-4*t-21*pull,14*this.speed+7*this.ripple];
      const n=Math.ceil(dt*180), h=dt/n;
      for(let step=0;step<n;step++){
        for(let i=1;i<=4;i++){
          v[i]+=((ideal[i]-e[i])*640-28*v[i])*h;
          e[i]+=v[i]*h;
        }
      }
      for(let i=1;i<=4;i++) e[i]=lerp(e[i],recorded[i],join);
      this.splash=fwd?smooth(clamp((time-28)/4)):0;
      const enter=smooth(clamp(Math.max(this.age/.14,Math.abs(x-this.initialX)/56)));
      const leave=rest?smooth(clamp(this.recovery/.21)):back?smooth(clamp((10-time)/8)):fwd?smooth(clamp((time-38)/13)):0;
      this.amount=enter*(1-leave);
      this.plants();
    }
    plants() {
      for(let i=0;i<INFO.flowers.length;i++) {
        const [x,y,r,kind]=INFO.flowers[i];
        const delay=17*Math.sin(x*.073+y*.124)+kind*6;
        const opening=clamp((this.front-x+10-delay)/(100+r));
        const full=smooth(opening), unfolding=1-full;
        const wind=Math.sin(this.age*3.04+x*.013+y*.009)*.029+
                   Math.sin(this.age*5.71+i)*.010;
        const lean=wind+unfolding*Math.sin(i*3.59)*.27-this.speed*.064;
        const angle=lean+unfolding*(.23+.24*Math.cos(i*2.7));
        const k=i*4, scale=r*(.24+full*.76);
        this.bloom[k]=x+lean*r*1.4;
        this.bloom[k+1]=y+r*(.93*unfolding+wind*.24);
        this.bloom[k+2]=scale*(.67+full*.33);
        this.bloom[k+3]=scale;
        this.bend[k]=Math.cos(angle);
        this.bend[k+1]=Math.sin(angle);
        this.bend[k+2]=smooth(clamp(opening*3.4));
      }
    }
  }

  const template = document.createElement('template');
  template.innerHTML = `<style>
    :host {
      position:relative; display:inline-block; width: min(100%, 360px);
      max-width:100%; aspect-ratio:9/5; vertical-align:middle; box-sizing:border-box;
      outline:none; user-select:none; -webkit-user-select:none;
      -webkit-tap-highlight-color:transparent; -webkit-touch-callout:none;
      isolation:isolate;
    }
    :host([hidden]){display:none}
    canvas { position:absolute; display:block; width:100%; height:100%; inset:0;
             pointer-events:none; touch-action:none }
    #surface {
      position:absolute; inset:14.1% 6.25% 12%;
      border-radius:23.8% / 50%; touch-action:none; cursor:pointer;
    }
    #drop { position:absolute; width:38%; height:82%; top:3.6%; left:7.35%;
      border-radius:50%; cursor:grab; touch-action:none }
    :host([data-pressed]) #surface, :host([data-pressed]) #drop { cursor:grabbing }
    :host(:focus-visible:not([data-pointer])) #surface {
      outline: max(2px, .1em) solid var(--dew-focus, #255d39);
      outline-offset:5px;
    }
    :host([aria-disabled=true]) #surface, :host([aria-disabled=true]) #drop {
      cursor:not-allowed; touch-action:auto
    }
    :host([aria-disabled=true]) canvas {opacity:.56; filter:saturate(.5)}
    @media (forced-colors:active) {
      #surface {outline:2px solid ButtonText}
      :host(:focus-visible:not([data-pointer])) #surface {outline:3px solid Highlight}
    }
  </style><canvas width="1080" height="600" aria-hidden="true"></canvas>
  <div id="surface" part="track" aria-hidden="true"><div id="drop"></div></div>`;

  class DewSwitch extends HTMLElement {
    static formAssociated = true;
    static get observedAttributes() { return ['checked','disabled','muted','value']; }
    constructor() {
      super();
      this._internals = this.attachInternals?.();
      const root = this.attachShadow({mode:'open'});
      root.append(template.content.cloneNode(true));
      this._canvas = root.querySelector('canvas');
      this._surface = root.getElementById('surface');
      this._drop = root.getElementById('drop');
      this._audio = new Foley(this);
      this._tick = this._tick.bind(this);
      this._frame = 0;
      this._side = false;
      this._time = 0;
      this._mode = 'rest';
      this._fieldDisabled = false;
      this._input = null;
      this._breeze = 0;
      this._ready = false;
      this._initialized = false;
      this._mix = null;
      this._lastLight = -1;
    }
    get checked() { return this.hasAttribute('checked'); }
    set checked(v) { this.toggleAttribute('checked',!!v); }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(v) { this.toggleAttribute('disabled',!!v); }
    get muted() { return this.hasAttribute('muted'); }
    set muted(v) { this.toggleAttribute('muted',!!v); }
    get value() { return this.getAttribute('value') ?? 'on'; }
    set value(v) { this.setAttribute('value',String(v)); }
    get _locked() { return this.disabled || this._fieldDisabled; }
    get position() {
      if(this._input?.drag) return this._input.target;
      if(this._fluid?.amount) return clamp((this._fluid.e[0]-317)/445);
      return ratio(this._side,this._time);
    }
    get animating() { return this._mode !== 'rest'; }
    toggle(force = !this.checked) { this.checked = Boolean(force); return this.checked; }

    connectedCallback() {
      this._abort = new AbortController();
      const signal = this._abort.signal;
      this.setAttribute('role','switch');
      if (!this.hasAttribute('aria-label') && !this.hasAttribute('aria-labelledby'))
        this.setAttribute('aria-label','水滴开关');
      if (!this._initialized) {
        this._default = this.checked;
        this._tab = this.getAttribute('tabindex') ?? '0';
        this._initialized = true;
      }
      this._sync();
      this._settle();
      const on = (el,event,fn) => el.addEventListener(event,fn.bind(this),{signal});
      on(this._surface,'pointerdown',this._down);
      on(this._surface,'pointermove',this._move);
      on(this._surface,'pointerup',this._up);
      on(this._surface,'pointercancel',this._cancel);
      on(this._surface,'lostpointercapture',this._lost);
      on(this._surface,'contextmenu',e=>e.preventDefault());
      on(this,'keydown',this._key);
      on(this,'blur',()=>this.removeAttribute('data-pointer'));
      on(this,'click',e=>{
        if (e.detail===0 && !this._locked && !this._input && !e.defaultPrevented)
          this._activate(!this.checked);
      });
      on(window,'blur',()=>this._cancel());
      on(document,'visibilitychange',()=>{
        if (document.hidden) { this._audio.quiet(); this._settle(); }
        else this._windStart();
      });
      on(prefersLess,'change',()=>{
        // 系统偏好可能在按下和抬起之间送达。保留正在进行的指针操作。
        if(this._input) { this._request(); return; }
        if(prefersLess.matches) this._settle();
        else this._windStart();
      });
      this._observer = new IntersectionObserver(entries=>{
        this._visible=entries[0].isIntersecting;
        if(this._visible) this._windStart(); else this._windStop();
      });
      this._observer.observe(this);
      this.ready = this._init(signal);
      this.ready.catch(()=>failed('画面加载失败，请重试'));
    }
    disconnectedCallback() {
      this._abort?.abort();
      this._observer?.disconnect();
      this._windStop();
      this._audio.quiet();
      cancelAnimationFrame(this._frame);
      this._frame=0;
      this._painter?.destroy();
      this._painter=null;
      this.removeAttribute('data-picture');
      this._ready=false;
    }
    attributeChangedCallback(name, old, value) {
      if (value===old || !this._initialized || !this.isConnected) return;
      this._sync();
      if (name === 'checked' && !this._internal) {
        this._audio.quiet();
        this._releasePointer();
        this._prepare();
        this._aim(this.checked, false);
      }
      if (name==='disabled') {
        if(this._locked){ this._audio.quiet(); this._settle(); }
        else this._windStart();
      }
      if (name==='muted' && this.muted) this._audio.quiet();
    }
    formResetCallback() { this.checked = this._default; }
    formDisabledCallback(disabled) {
      this._fieldDisabled = disabled;
      if (this._initialized) this._sync();
      if (disabled) { this._audio.quiet(); this._settle(); }
      else this._windStart();
    }
    _sync() {
      this.setAttribute('aria-checked',String(this.checked));
      this.setAttribute('aria-disabled',String(this._locked));
      this.setAttribute('tabindex',this._locked?'-1':this._tab);
      this._internals?.setFormValue?.(this.checked ? this.value : null);
    }
    async _init(signal) {
      const lib=library();
      let fallback=false;
      const install = async (plain) => {
        if (signal.aborted) return;
        if (plain) {
          fallback=true;
          this._painter?.destroy();
          const replacement = this._canvas.cloneNode(false);
          this._canvas.replaceWith(replacement);
          this._canvas = replacement;
        }
        const gl = !plain && this._canvas.getContext('webgl2',{
          alpha:true, antialias:false, premultipliedAlpha:true, depth:false,
          stencil:false, powerPreference:'low-power', preserveDrawingBuffer:true
        });
        if (gl && gl.getParameter(gl.MAX_TEXTURE_SIZE)>=INFO.width) {
          this._painter=gpu(this._canvas,gl,lib.map);
          this._canvas.addEventListener('webglcontextlost',event=>{
            event.preventDefault();
            if (!fallback && !signal.aborted) install(true);
          },{once:true,signal});
        } else if (gl) return install(true);
        else this._painter=raster(this._canvas,lib.map);
        const painter = this._painter;
        this._ready=false;
        const still=await lib.first;
        if (signal.aborted || painter!==this._painter) return;
        painter.load(0,still);
        const initial = this._side?81:6;
        this._draw(between(initial,initial,0));
        this.setAttribute('data-picture','');
        const imgs = await lib.ready;
        if (signal.aborted || painter!==this._painter) return;
        painter.load(1,imgs[1]);
        if (!document.hidden) await new Promise(resolve=>requestAnimationFrame(resolve));
        if (signal.aborted || painter!==this._painter) return;
        painter.load(2,imgs[2]);
        painter.load(3,imgs[3]);
        this._ready=true;
        this._draw();
        this._request();
        this._windStart();
      };
      try { await install(false); }
      catch (err) {
        if (signal.aborted) return;
        if (fallback) throw err;
        await install(true);
      }
      if (!signal.aborted) this.dispatchEvent(new Event('ready'));
      return this;
    }
    _pose() {
      return sample((this._side?81:6) + this._time);
    }
    _draw(force) {
      if (!this._painter || (!this._ready && !force)) return;
      let p = force || this._pose();
      if (!force && this._mix) {
        const f=clamp((performance.now()-this._mix.start)/140);
        if (f<1) p=between(this._mix.old,p.t<.5?p.n:p.m,smooth(f));
        else this._mix=null;
      }
      // 环境光连续计算，拖动时跟随苔藓湿度，点击时使用连续的生长时间。
      const fluid=!force && this._fluid;
      if(fluid?.amount) {
        if(this._mode==='drag' && fluid.amount<1) p={...fluid.start};
        p.fluid=fluid;
      }
      p.light=illumination(this._side,this._time,fluid);
      this._painter.draw(p);
      this._shape=fluid?.amount ? [...fluid.e] : axes(p);
      const x=this._shape[0];
      const left=((x-67.5)/945*100 - 19).toFixed(3)+'%';
      if(this._drop.style.left!==left) this._drop.style.left=left;
      if (this._lastLight !== p.light) {
        this._lastLight = p.light;
        this.dispatchEvent(new CustomEvent('dewlight',{detail:p.light}));
      }
    }
    _releasePointer() {
      const id=this._input?.id;
      this._input=null;
      this.removeAttribute('data-pressed');
      if (id!==undefined && this._surface.hasPointerCapture(id))
        this._surface.releasePointerCapture(id);
    }
    _settle() {
      this._releasePointer();
      this._side=this.checked;
      this._time=0;
      this._mode='rest';
      this._fluid=null;
      this._mix=null;
      this._glide=null;
      this._audible=false;
      cancelAnimationFrame(this._frame);
      this._frame=0;
      this._windStop();
      this._draw();
      this._windStart();
    }
    // 仅在可见且静止时，取素材末端的轻风动作，花枝随风来回摆动。
    _windStop() {
      if (this._breeze) cancelAnimationFrame(this._breeze);
      this._breeze=0;
      this._lastWind=null;
    }
    _windStart() {
      if (this._breeze || !this._visible || !this._ready || this._mode!=='rest' ||
          prefersLess.matches || document.hidden || this._locked || !this.isConnected) return;
      const start=performance.now()+320;
      let previous=0, last=0;
      const step=now=>{
        if (now>start && now-previous>=42) {
          previous=now;
          const t=(now-start)*.001;
          const travel=(this._side?12:14)*(.5-.5*Math.cos(1.74*t+.14*Math.sin(2.03*t)));
          if (Math.abs(last-travel)>.1) {
            this._lastWind=sample((this._side?81:156)-travel);
            this._draw(this._lastWind);
            last=travel;
          }
        }
        this._breeze=requestAnimationFrame(step);
      };
      this._breeze=requestAnimationFrame(step);
    }
    _request() {
      if (this._frame || !this._ready || !this.isConnected || (this._mode==='rest' && !this._mix)) return;
      this._previous=performance.now();
      this._frame=requestAnimationFrame(this._tick);
    }
    _prepare() {
      if (this._lastWind) {
        const p=this._lastWind;
        const old=p.t<.5?p.n:p.m;
        if (old!==(this._side?81:6)) this._mix={old,start:performance.now()};
      }
      this._windStop();
      // 落地前再次操作可以就地反向，落地后从新的一侧按下。
      if (this._time>=IMPACT && this._mode==='forward') {
        const last = this._pose();
        if (this._time < 65 && !prefersLess.matches)
          this._mix={old:last.t<.5?last.n:last.m,start:performance.now()};
        this._side=!this._side;
        this._time=0;
        this._fluid=null;
      }
      this._glide=null;
      this._hold=Math.max(this._time,HOLD);
      this._played=this._time>HOLD;
      this._landed=false;
      this._mode='hold';
    }
    _aim(target, audible=true, speed=0) {
      if (!this._ready && this.hasAttribute('data-picture')) {
        const n = target ? 81 : 6;
        this._draw(between(n,n,0));
        this._mode='rest';
        this._side=target;
        this._time=0;
        this._mix=null;
        return;
      }
      if (prefersLess.matches || document.hidden) {
        if (audible) this._audio.land(!target,true);
        this._settle(); return;
      }
      this._audible=audible && !this.muted;
      if(this._fluid && this._mode==='drag'){
        const from=this.position;
        this._glide=glide(from,Number(target),speed);
        this._mode='glide';
        this._played=true;
        this._landed=false;
        this._audio.stop('scrub');
        if(this._audible && Math.abs(from-Number(target))>.055)
          this._audio.slide(!target,clamp(target?from:1-from));
        this._previous=performance.now();
        this._request();
        return;
      }
      this._mode = target !== this._side ? 'forward':'back';
      if (audible && this._mode==='forward' && this._time>=HOLD && this._time<IMPACT-2) {
        this._played=true;
        this._audio.slide(this._side,clamp((this._time-HOLD)/(IMPACT-HOLD)));
      }
      if (this._mode==='back') {
        this._audio.stop('water');
        this._audio.stop('scrub');
      }
      this._request();
    }
    _commit(value) {
      if (this.checked===value) return;
      this._internal=true;
      try { this.checked=value; } finally { this._internal=false; }
      this.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
      this.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
    }
    _activate(value) {
      if (this._locked || value===this.checked) return;
      this._prepare();
      this._audio.press(this._side);
      this._aim(value);
      this._commit(value);
      if (prefersLess.matches || document.hidden) this._settle();
    }
    _down(e) {
      if (this._locked || this._input || e.button!==0 || !e.isPrimary) return;
      e.preventDefault();
      this.setAttribute('data-pointer','');
      this.focus({preventScroll:true});
      const rect=this._canvas.getBoundingClientRect();
      const [x,y,rx,ry,skew]=this._shape||axes(this._pose());
      const scale=rect.width/W;
      const padding=(e.pointerType==='touch'?10:2)/scale;
      const dy=((e.clientY-rect.top)/scale-y)/(ry+padding);
      const dx=((e.clientX-rect.left)/scale-x-dy*skew)/(rx+padding);
      const overDrop=dx*dx+dy*dy<=1;
      const origin=clamp((x-317)/445);
      this._prepare();
      const at=performance.now();
      this._input={
        id:e.pointerId, startX:e.clientX, startY:e.clientY, startValue:this.checked,
        rect, travel:scale*445, left:rect.left+scale*317, origin, overDrop,
        slop:e.pointerType==='touch'?3:1.5, downAt:at, maxPull:0, excursion:0, armed:false,
        x:e.clientX, at, speed:0, target:origin, path:[{p:origin,t:at}], drag:false
      };
      this._surface.setPointerCapture(e.pointerId);
      this.toggleAttribute('data-pressed',true);
      this._audible=true;
      this._audio.press(this._side);
      this._request();
    }
    _move(e) {
      const g=this._input;
      if (!g || e.pointerId!==g.id || this._locked || e.clientX===g.x) return;
      if (!g.drag) {
        const dx=Math.abs(e.clientX-g.startX), dy=Math.abs(e.clientY-g.startY);
        if (dx<g.slop || (dy>15 && dy>dx*2.5)) return;
        g.drag=true;
        if(!this._fluid) this._fluid=new Water(this._pose(),g.origin);
        this._mode='drag';
        this._mix=null;
        this._audio.stop('water');
      }
      follow(g,e.clientX,performance.now());
      if (!prefersLess.matches) this._audio.scrub(this._side,Math.abs(g.speed));
      this._request();
    }
    _up(e) {
      const g=this._input;
      if (!g || e.pointerId!==g.id) return;
      if (e.clientX!==g.x) this._move(e);
      if (!this.muted && context?.state!=='running') unlock();
      this._audio.stop('scrub');
      let value=!g.startValue, speed=0;
      if (g.drag) {
        const now=performance.now();
        value=releaseTarget(g,now);
        speed=g.speed*clamp(1-(now-g.at)/90);
        // 松手与最后一次移动可能在同一刷新周期。先同步位置，再开始吸附。
        const x=317+445*g.target;
        this._time=atPosition(this._side,g.target);
        if(Math.abs(this._fluid.e[0]-x)>.01 || !this._fluid.amount){
          this._fluid.step(x,clamp((now-this._previous)/1000,1/120,.04),'drag',this._time,this._pose());
          this._draw();
        }
      } else if (Math.abs(e.clientY-g.startY)>Math.max(15,g.rect.height*.27) ||
                 Math.abs(e.clientX-g.startX)>g.rect.width*.06) {
        return this._cancel();
      }
      this._releasePointer();
      this._aim(value,true,speed);
      this._commit(value);
      if (prefersLess.matches || document.hidden) this._settle();
    }
    _cancel(e) {
      if (!this._input || (e?.pointerId!=null && e.pointerId!==this._input.id)) return;
      this._audio.quiet();
      this._releasePointer();
      this._aim(this.checked,false);
    }
    _lost(e) {
      const g=this._input;
      if(!g || g.id!==e.pointerId || this._surface.hasPointerCapture(e.pointerId)) return;
      // 某些内嵌浏览器在窗口外松手只报告丢失捕获，坐标还会变成 (0,0)。
      // pointercancel、Esc、切换窗口已单独处理，正常丢失捕获按最后的有效落点完成。
      if(!g.drag) return this._cancel(e);
      this._up({pointerId:g.id,clientX:g.x,clientY:g.startY});
    }
    _key(e) {
      this.removeAttribute('data-pointer');
      if (this._locked || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key==='Escape' && this._input) { e.preventDefault(); return this._cancel(); }
      if (this._input) return;
      let value;
      if (e.key===' ' || e.key==='Enter') value=!this.checked;
      else if (e.key==='ArrowRight' || e.key==='End' || e.key==='ArrowUp') value=true;
      else if (e.key==='ArrowLeft' || e.key==='Home' || e.key==='ArrowDown') value=false;
      else return;
      e.preventDefault();
      if (!e.repeat) this._activate(value);
    }
    _tick(now) {
      this._frame=0;
      if (!this._ready || !this.isConnected) return;
      const dt=clamp((now-this._previous)/1000,0,.09);
      this._previous=now;
      const mode=this._mode;
      let more=true, dragX;
      if (mode==='hold') {
        if (!prefersLess.matches) this._time=Math.min(this._hold,this._time+RATE*dt);
        more=this._time<this._hold && !prefersLess.matches;
      } else if (mode==='drag' && this._input) {
        const g=this._input;
        dragX=this._fluid.move(g.target);
        this._time=atPosition(this._side,g.target);
        if (now-g.at>64) this._audio.stop('scrub',.043);
        more=!prefersLess.matches || now-g.at<350;
      } else if(mode==='glide') {
        const snap=this._glide;
        snap.elapsed+=Math.min(dt,.032);
        const position=snap.at(snap.elapsed);
        dragX=this._fluid.move(position);
        this._time=atPosition(this._side,position);
        if(snap.elapsed>=snap.duration) {
          this._glide=null;
          if(Boolean(snap.to)!==this._side) {
            this._mode='forward';
            this._landed=true;
            if(this._audible) this._audio.land(this._side);
          } else {
            this._mode='recover';
            this._time=0;
            this._audio.stop('water');
            if(this._audible && snap.duration>.09) this._audio.land(!this._side,true);
          }
        }
      } else if(mode==='recover') {
        if(this._fluid.recovery>=.21) return this._settle();
      } else if (mode==='forward') {
        this._time=Math.min(END,this._time+RATE*dt);
        if (!this._played && this._time>=HOLD) {
          this._played=true;
          if (this._audible && this._time<IMPACT-2) this._audio.slide(this._side);
        }
        if (!this._landed && this._time>=IMPACT) {
          this._landed=true;
          if (this._audible) this._audio.land(this._side);
        }
        if (this._time>=END) return this._settle();
      } else if (mode==='back') {
        this._time=Math.max(0,this._time-dt*43);
        if (this._time<=0) {
          if (this._audible && this._played) this._audio.land(!this._side,true);
          return this._settle();
        }
      } else more=false;
      if(this._fluid) {
        const pose=this._pose();
        const x=mode==='hold'?this._fluid.e[0]:dragX??lerp(pose.a[0],pose.b[0],pose.t);
        this._fluid.step(x,dt,mode,this._time,pose);
        if(prefersLess.matches && mode==='drag') this._fluid.amount=1;
        if(mode==='forward' && this._time>=51) this._fluid=null;
      }
      this._draw();
      if (more || this._mix) this._frame=requestAnimationFrame(this._tick);
    }
  }

  let INFO, samples;
  function register(info) {
    INFO = info;
    samples = [...info.frameList, 156].sort((a,b)=>a-b);
    if (!customElements.get('dew-switch')) customElements.define('dew-switch',DewSwitch);
  }
  if (archive) register(archive.motion);
  else {
    fetch(asset('motion.json'),{priority:'high'})
      .then(r=>{ if (!r.ok) throw Error('Motion unavailable'); return r.json(); })
      .then(register)
      .catch(()=>failed('素材加载失败，请重试'));
  }
})();
