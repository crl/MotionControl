import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const read = name => fs.readFileSync(path.join(root,name));
export const text = name => read(name).toString('utf8');
export const imageFiles = ['assets/idle.webp','assets/growth.webp','assets/decay.webp'];
export const sheets = [...imageFiles, 'assets/garden.webp'];

export function stereoPCM() {
  const wav = read('assets/water.wav');
  if (wav.toString('ascii',0,4)!=='RIFF' || wav.toString('ascii',8,12)!=='WAVE')
    throw Error('预期 WAV 文件');
  let valid = false;
  for (let i=12; i+8<=wav.length;) {
    const name = wav.toString('ascii',i,i+4), n = wav.readUInt32LE(i+4);
    const start = i+8;
    if (name==='fmt ') valid = wav.readUInt16LE(start)===1 &&
      wav.readUInt16LE(start+2)===2 && wav.readUInt32LE(start+4)===44100 &&
      wav.readUInt16LE(start+14)===16;
    if (name==='data' && valid) return wav.subarray(start,start+n);
    i=start+n+(n%2);
  }
  throw Error('water.wav 须为 44.1 kHz、16 位、双声道 PCM');
}

export function bundle() {
  const archive = {
    motion:JSON.parse(text('assets/motion.json')),
    sound:stereoPCM().toString('base64'),
    images:sheets.map(file=>read(file).toString('base64'))
  };
  const source = text('src/dew-switch.js');
  const slot = '/* offline-resources */ null';
  if (!source.includes(slot)) throw Error('未找到离线资源的插入位置');
  return source.replace(slot,()=>JSON.stringify(archive));
}

export function standalone(component) {
  const css = text('src/demo.css').split('/* Fallback */')[0];
  return text('index.html')
    .replace(/ *<link rel="preload".*\n/,'')
    .replace('<link rel="stylesheet" href="./src/demo.css">',()=>'<style>\n'+css+'</style>')
    .replace('<script src="./src/demo.js"></script>',()=>'<script>\n'+text('src/demo.js')+'</script>')
    .replace('<script src="./src/dew-switch.js"></script>',()=>'<script>\n'+component+'</script>');
}
