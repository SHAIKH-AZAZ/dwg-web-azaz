// One conversion: used by the worker, and by the page itself where workers are blocked.
import { createModule, LibreDwg } from '../node_modules/@mlightcad/libredwg-web/dist/libredwg-web.js'
import { convert } from './convert.js'
import { encode, checkDwg } from './format.js'
let lib
export async function run(bytes, dxf, wasm) {
  if (!dxf) checkDwg(bytes)
  lib ??= LibreDwg.createByWasmInstance(await createModule({ wasmBinary: wasm, locateFile: f => f }))
  const d = lib.dwg_read_data(bytes, dxf ? 1 : 0)
  if (!d) throw new Error('The parser could not read this file. Try saving it as AutoCAD 2010 DWG.')
  try { return encode(convert(lib.convert(d))) } finally { lib.dwg_free(d) }
}
