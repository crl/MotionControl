import test from 'node:test';
import {strict as assert} from 'node:assert';
import vm from 'node:vm';
import {bundle,standalone,stereoPCM,read,text,imageFiles,sheets} from './bundle.mjs';

const info=JSON.parse(text('assets/motion.json'));
const script=text('src/dew-switch.js');
const compiled=bundle();
const api = {};
// 在隔离的测试上下文中直接使用组件内的轨迹和区块解码函数。
const context = {
  HTMLElement:class {}, URL, atob, Uint8Array, Uint16Array,
  matchMedia:()=>({matches:false}),
  customElements:{get:()=>false,define:(tag,cls)=>{api.tag=tag;api.cls=cls;}},
  document:{currentScript:{src:'https://example.invalid/dist/dew-switch.js'},createElement:()=>({})},
  api
};
vm.runInNewContext(compiled.replace('if (archive) register(archive.motion);',
  'if (archive) { register(archive.motion); Object.assign(api,{sample,ratio,atPosition,unpack,Water,illumination}); }'),context);

test('注册水滴开关，离线页面不请求外部脚本和样式',()=>{
  assert.equal(api.tag,'dew-switch');
  const page=standalone(compiled);
  assert(!page.includes('script src='));
  assert(!page.includes('<link rel="preload"'));
  assert(!page.includes('rel="stylesheet"'));
  assert(!page.includes('/* offline-resources */ null'));
  assert(!page.includes('/Users/'));
  assert.doesNotThrow(()=>new vm.Script(script));
});

test('WebP 图集尺寸、索引和帧元数据一致',()=>{
  const table=api.unpack(info);
  const tiles=info.pages.at(-1)/28*(info.width/28);
  assert.equal(info.ellipses.length,150);
  assert.equal(new Set(info.frameList).size,info.frameList.length);
  for(const f of info.frameList){
    const row=table.subarray(f*1125,(f+1)*1125);
    assert(row.some(i=>i>0));
    assert(row.every(i=>i<tiles));
  }
  for(let i=0;i<imageFiles.length;i++){
    const data=read(imageFiles[i]);
    assert.equal(data.toString('ascii',8,16),'WEBPVP8X');
    assert.equal(data.readUIntLE(24,3)+1,info.width);
    assert.equal(data.readUIntLE(27,3)+1,info.pages[i+1]-info.pages[i]);
  }
});

test('两个方向的拖动位置都可逆，误差不超过一个原始像素',()=>{
  for(const side of [false,true]){
    for(let p=0;p<=1000;p++){
      const pos=p/1000, at=api.atPosition(side,pos);
      assert(Math.abs(api.ratio(side,at)-pos)*445<1.01,'pos='+pos+' phase='+at);
    }
    assert.equal(api.ratio(side,0),Number(side));
    assert.equal(api.ratio(side,75),1-Number(side));
  }
});

test('两个端点可无缝衔接，声音长度覆盖全部提示音',()=>{
  const a=api.sample(6), b=api.sample(156), c=api.sample(81);
  assert.equal(a.n,b.n);
  assert.equal(c.n,81);
  assert.equal(api.illumination(false,0),0);
  assert.equal(api.illumination(true,0),1);
  assert(stereoPCM().byteLength/(44100*4)>4.712);
});

test('加载进度使用所有图集和音效的实际字节数',()=>{
  for(const path of [...sheets,'assets/water.wav'])
    assert.equal(info.sizes[path.split('/').pop()],read(path).length);
  const layers=read('assets/garden.webp');
  assert.equal(layers.readUIntLE(24,3)+1,1080);
  assert.equal(layers.readUIntLE(27,3)+1,2160);
  assert(info.flowers.length>0 && info.flowers.length<=32);
  for(const [x,y,r] of info.flowers)
    assert(x-r>=0 && x+r<1080 && y-r>=0 && y+r<600);
});

test('实时光色跟随湿度，拖到任意位置不依赖灯光序列',()=>{
  assert(!('light' in info));
  for (const wet of [0,.08375,.5,.89034,1]) {
    for(const side of [false,true])
      assert(Math.abs(api.illumination(side,13.783,{amount:1,wet})-wet)<1e-12);
  }
  for(let i=0;i<750;i++){
    assert(api.illumination(false,i/10)<=api.illumination(false,(i+1)/10));
    assert(api.illumination(true,i/10)>=api.illumination(true,(i+1)/10));
  }
});

test('慢拖可逆，停手后水滴回圆，按住时不提前飞溅',()=>{
  for(const hz of [20,60,120]) {
    const dt=1/hz, start=api.sample(6), water=new api.Water(start,0);
    for(const pos of [.5,.83,.22,1,0]){
      for(let i=0;i<hz;i++){
        water.step(water.move(pos,dt),dt,'drag',api.atPosition(false,pos),start);
        assert.equal(water.splash,0);
        assert(water.e.every(Number.isFinite));
        assert(water.e[2]>150 && water.e[2]<225);
        assert(water.e[3]>120 && water.e[3]<190);
      }
      assert(Math.abs(water.e[0]-(317+445*pos))<.05);
      assert(Math.abs(water.wet-pos)<.001);
      assert(Math.abs(water.stretch)<.005);
    }
    assert(water.bend.every((value,i)=>i%4!==2 || value===0));
  }
});
