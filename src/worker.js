// Runs in a browser worker so a large DWG never freezes the page.
import { run } from './job.js'
self.onmessage = async ({ data: { bytes, dxf, wasm } }) => {
  try { const out = await run(bytes, dxf, wasm); self.postMessage({ out }, [out]) }
  catch (e) { self.postMessage({ error: e?.message || String(e) }) }
}
self.postMessage({ ready: true })
