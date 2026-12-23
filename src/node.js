// Backend use:  import { dwgToCadb } from './src/node.js'
// Command line: node src/node.js drawing.dwg [drawing.cadb]
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LibreDwg } from '@mlightcad/libredwg-web'
import { convert } from './convert.js'
import { encode, checkDwg } from './format.js'

let lib
export async function dwgToScene(bytes, isDxf = false) {
  if (!isDxf) checkDwg(bytes)
  lib ??= await LibreDwg.create(fileURLToPath(new URL('../node_modules/@mlightcad/libredwg-web/wasm/', import.meta.url)))
  const d = lib.dwg_read_data(new Uint8Array(bytes).buffer, isDxf ? 1 : 0)
  if (!d) throw new Error('The parser could not read this file')
  try { return convert(lib.convert(d)) } finally { lib.dwg_free(d) }
}
export const dwgToCadb = async (bytes, isDxf) => Buffer.from(encode(await dwgToScene(bytes, isDxf)))

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , inp, out = inp?.replace(/\.\w+$/, '') + '.cadb'] = process.argv
  if (!inp) { console.error('Usage: node src/node.js drawing.dwg [out.cadb]'); process.exit(1) }
  const t = Date.now()
  const s = await dwgToScene(fs.readFileSync(inp), /\.dxf$/i.test(inp)).catch(e => { console.error('Error: ' + e.message); process.exit(1) })
  const b = Buffer.from(encode(s))
  fs.writeFileSync(out, b)
  console.log(`${out}: ${s.head.ents.length} entities, ${s.pos.length / 2} vertices, ${s.head.spaces.length - 1} sheets, ${(b.length / 1024).toFixed(0)} KB, ${Date.now() - t} ms`)
  if (Object.keys(s.head.skipped).length) console.log('Not drawn:', s.head.skipped)
}
