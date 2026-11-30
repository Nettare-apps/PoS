/**
 * Bundles the built app (dist/) into a single self-contained Worker module,
 * dist-worker.mjs, with every asset embedded. Used by scripts/deploy.sh to
 * upload through the plain Workers script API — wrangler's multi-file asset
 * upload needs a one-time JWT that credential-injecting proxies clobber, so
 * cloud sessions deploy this way instead. `npx wrangler deploy` (wrangler.jsonc)
 * still works anywhere with normal Cloudflare auth.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const dist = 'dist';
const types = {
  html: 'text/html;charset=utf-8',
  js: 'text/javascript',
  css: 'text/css',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
  json: 'application/json',
  map: 'application/json',
  txt: 'text/plain;charset=utf-8',
  woff2: 'font/woff2',
};

const files = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else {
      const rel = '/' + relative(dist, p).split('\\').join('/');
      const ext = name.split('.').pop();
      files[rel] = { b64: readFileSync(p).toString('base64'), type: types[ext] ?? 'application/octet-stream' };
    }
  }
})(dist);

const src = `const FILES=${JSON.stringify(files)};
function bytes(b64){const bin=atob(b64);const a=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)a[i]=bin.charCodeAt(i);return a;}
export default{async fetch(req){
  const p=new URL(req.url).pathname;
  const hit=FILES[p];
  const f=hit??FILES['/index.html'];
  return new Response(bytes(f.b64),{headers:{
    'content-type':f.type,
    'cache-control':hit&&p.startsWith('/assets/')?'public,max-age=31536000,immutable':'no-cache',
  }});
}};`;
writeFileSync('dist-worker.mjs', src);
console.log(`dist-worker.mjs ${(src.length / 1024).toFixed(0)} KB · ${Object.keys(files).length} files: ${Object.keys(files).join(', ')}`);
