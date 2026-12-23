// Two pages from one source: dist/dwg-viewer.html (offline, parser inside) and dist/online.html (the server converts).
import fs from 'node:fs'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
const js = async (f, format, online) => (await build({ entryPoints: [f], bundle: true, minify: true, write: false, format, target: 'es2022', external: ['module', 'node:*', 'fs', 'path', 'url', 'crypto'], define: { 'import.meta.url': '"http://localhost/"', __ONLINE__: String(online) }, logLevel: 'error' })).outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
const wasm = gzipSync(fs.readFileSync('node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm'), { level: 9 }).toString('base64')
const pages = {
  'dwg-viewer.html': { WASM: wasm, WORKER: await js('src/worker.js', 'iife', false), APP: await js('src/app.js', 'esm', false) },
  'online.html': { WASM: '', WORKER: '', APP: await js('src/app.js', 'esm', true) }
}
fs.mkdirSync('dist', { recursive: true })
for (const [name, parts] of Object.entries(pages)) {
  let h = fs.readFileSync('src/index.html', 'utf8')
  for (const k in parts) h = h.replace(`/*${k}*/`, () => parts[k])
  fs.writeFileSync('dist/' + name, h)
  console.log('dist/' + name, (h.length / 1e3).toFixed(0), 'KB')
}
