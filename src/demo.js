const dew = document.querySelector('dew-switch');
const daylight = document.getElementById('daylight');
dew.addEventListener('dewlight', e => daylight.style.opacity = e.detail);
document.addEventListener('keydown', e => {
  if (e.key.toLowerCase()==='m' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey)
    dew.muted = !dew.muted;
});
