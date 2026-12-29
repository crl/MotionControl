import test from 'node:test';
import {strict as assert} from 'node:assert';
import vm from 'node:vm';
import {bundle,standalone,stereoPCM,read,text,imageFiles} from './bundle.mjs';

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
  'if (archive) { register(archive.motion); Object.assign(api,{sample,ratio,atPosition,unpack}); }'),context);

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
  assert.equal(info.light.length,150);
  assert.equal(new Set(info.frameList).size,info.frameList.length);
  for(const f of info.frameList){
    const row=table.subarray(f*1125,(f+1)*1125);
    assert(row.some(i=>i>0));
    assert(row.every(i=>i<tiles));
    assert(info.light[f]>=0&&info.light[f]<=1);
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
  assert.equal(a.light,0);
  assert.equal(c.light,1);
  assert(stereoPCM().byteLength/(44100*4)>4.712);
});
