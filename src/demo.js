const dew = document.querySelector('dew-switch');
const daylight = document.getElementById('daylight');
const start = document.querySelector('#start');
const progress = document.getElementById('progress');
const value = document.getElementById('percent');
const message = document.getElementById('activity');
const retry = document.getElementById('retry');
const local = location.protocol === 'file:';
let shown = -1;

function renderProgress(percent) {
  if (percent <= shown) return;
  shown = percent;
  value.textContent = percent + '%';
  progress.setAttribute('aria-valuenow', String(percent));
  progress.style.setProperty('--loaded', percent + '%');
  message.textContent = percent === 100 ? '正在准备画面' : (local ? '正在载入' : '正在加载');
}
renderProgress(0);
document.addEventListener('dewprogress', e => renderProgress(e.detail.percent));
document.addEventListener('dewerror', e => {
  start.classList.add('failed');
  progress.removeAttribute('aria-valuenow');
  message.textContent = e.detail || '素材加载失败，请检查网络';
  retry.hidden = false;
});
retry.addEventListener('click', () => location.reload());
dew.addEventListener('ready', () => {
  renderProgress(100);
  message.textContent = '加载完成';
  requestAnimationFrame(() => {
    document.body.classList.add('ready');
    start.setAttribute('aria-hidden','true');
    dew.removeAttribute('inert');
    dew.removeAttribute('aria-busy');
  });
}, {once:true});
// 斜射光不读取图集。沿 45° 光轴绘制光束横截面，再沿入射方向衰减。
// 颜色由实时湿润程度控制。静止时只有轻微浮动，后台和减少动态效果时停止。
function sunshine(canvas) {
  const ctx=canvas.getContext('2d');
  if (!ctx) return () => {};
  const less=matchMedia('(prefers-reduced-motion: reduce)');
  const beams=[
    // 横向偏移、半宽、强度、初相位
    [-.207,.052,.20,4.24],[-.104,.045,.46,1.18],[-.052,.018,.23,3.41],
    [.024,.091,.69,.14],[.063,.039,.36,4.77],[.149,.046,.47,2.01],
    [.231,.040,.19,3.12]
  ];
  const profile=[[0,0],[.09,.081],[.19,.41],[.31,.81],[.5,1],
                 [.67,.84],[.81,.47],[.92,.085],[1,0]];
  const tint=(from,to,t)=>from.map((n,i)=>Math.round(n+(to[i]-n)*t)).join(',');
  let frame=0, last=-1000, previous=-1, wet=0;
  function resize(){
    const scale=Math.min(.60,880/Math.max(innerWidth,innerHeight));
    canvas.width=Math.max(1,Math.round(innerWidth*scale));
    canvas.height=Math.max(1,Math.round(innerHeight*scale));
    previous=-1;
    request();
  }
  function paint(now) {
    frame=0;
    if(document.hidden) return;
    if(previous===wet && now-last<41) { request(); return; }
    last=now; previous=wet;
    const w=canvas.width, h=canvas.height, span=(w+h)*Math.SQRT1_2;
    const t=less.matches?0:now*.001;
    const soft=tint([255,221,131],[145,225,129],wet);
    const glow=tint([255,233,152],[181,245,149],wet);
    const core=tint([255,244,192],[218,255,191],wet);
    const rgba=(c,a)=>'rgba('+c+','+a+')';
    ctx.clearRect(0,0,w,h);
    const corner=ctx.createRadialGradient(0,0,0,0,0,span*.64);
    corner.addColorStop(0,rgba(soft,.57));
    corner.addColorStop(.50,rgba(soft,.14));
    corner.addColorStop(1,rgba(soft,0));
    ctx.fillStyle=corner;
    ctx.fillRect(0,0,w,h);
    ctx.save();
    ctx.translate(w*.5,h*.5);
    ctx.rotate(Math.PI/4);
    for(let i=0;i<beams.length;i++){
      const [axis,width,level,phase]=beams[i];
      const center=span*(axis+.005*Math.sin(.49*t+phase)+.0028*Math.sin(.27*t-phase));
      const r=span*width*(1+.038*Math.sin(.36*t+phase));
      const intensity=level*(1+.053*Math.sin(.89*t+phase));
      const ray=ctx.createLinearGradient(0,center-r,0,center+r);
      for(const [x,s] of profile) ray.addColorStop(x,rgba(i%3===1?core:glow,s*intensity));
      ctx.fillStyle=ray;
      ctx.fillRect(-span*.5,center-r,span,2*r);
    }
    const decay=ctx.createLinearGradient(-span*.5,0,span*.5,0);
    for(const [at,a] of [[0,1],[.14,1],[.37,.81],[.56,.31],[.76,0],[1,0]])
      decay.addColorStop(at,rgba('0,0,0',a));
    ctx.globalCompositeOperation='destination-in';
    ctx.fillStyle=decay;
    ctx.fillRect(-span*.51,-span*.51,span*1.02,span*1.02);
    ctx.restore();
    if(!less.matches) request();
  }
  function request() {
    if(!frame && !document.hidden) frame=requestAnimationFrame(paint);
  }
  window.addEventListener('resize',resize);
  document.addEventListener('visibilitychange',request);
  less.addEventListener('change',()=>{ previous=-1; request(); });
  resize();
  return amount=>{
    const v=Math.min(1,Math.max(0,amount));
    if(v===wet) return;
    wet=v;
    daylight.style.opacity=String(v);
    request();
  };
}
const setSun=sunshine(document.getElementById('sun'));
dew.addEventListener('dewlight', e => setSun(e.detail));
document.addEventListener('keydown', e => {
  if (e.key.toLowerCase()==='m' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey)
    dew.muted = !dew.muted;
});
