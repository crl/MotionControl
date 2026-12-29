import fs from 'node:fs';
import path from 'node:path';
import {bundle,standalone,root} from './bundle.mjs';

const source = bundle();
fs.mkdirSync(path.join(root,'dist'),{recursive:true});
fs.writeFileSync(path.join(root,'dist/dew-switch.js'),source);
console.log('已生成组件 dist/dew-switch.js');
if (process.argv.includes('--html')) {
  fs.writeFileSync(path.join(root,'dist/index.html'),standalone(source));
  console.log('已生成独立页面 dist/index.html');
}
