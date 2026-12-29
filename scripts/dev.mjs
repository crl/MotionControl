import http from 'node:http';
import path from 'node:path';
import {read,imageFiles} from './bundle.mjs';

const portArg = process.argv.indexOf('--port');
const port = Number(portArg >= 0 ? process.argv[portArg+1] : process.env.PORT || 4173);
if (!Number.isInteger(port) || port<1 || port>65535) throw Error('请指定有效的端口号');
const files = new Set(['index.html','src/demo.js','src/demo.css','src/dew-switch.js',
  'assets/motion.json','assets/preview.webp','assets/water.wav',...imageFiles]);
const type = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.json':'application/json','.webp':'image/webp','.wav':'audio/wav'};

const server = http.createServer((req,res)=>{
  const requestPath = req.url?.split('?')[0];
  const file = requestPath==='/' ? 'index.html' : requestPath?.slice(1);
  if (!files.has(file) || !['HEAD','GET'].includes(req.method)) {
    res.writeHead(404); res.end('Not found'); return;
  }
  try {
    const data=read(file);
    res.writeHead(200,{
      'Content-Type':type[path.extname(file)], 'Content-Length':data.length,
      'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'
    });
    res.end(req.method==='HEAD'?undefined:data);
  } catch (error) {
    console.error(error.message);
    res.writeHead(500); res.end('Resource unavailable');
  }
});
server.on('error',error=>{
  console.error(error.code==='EADDRINUSE'?'端口已被占用。可使用 npm run dev -- --port 4174':error.message);
  process.exitCode=1;
});
server.listen(port,'127.0.0.1',()=>console.log('MotionControl  http://127.0.0.1:'+port+'/'));
