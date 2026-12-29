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
dew.addEventListener('dewlight', e => daylight.style.opacity = e.detail);
document.addEventListener('keydown', e => {
  if (e.key.toLowerCase()==='m' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey)
    dew.muted = !dew.muted;
});
