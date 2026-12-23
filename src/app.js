import { Viewer } from './viewer.js'
import { decode } from './format.js'
import { findWalls, wallAt } from './walls.js'
import { HINTS } from './measure.js'
// Set by build.mjs. Online: the server converts, and this page contains no DWG parser.
const ONLINE = __ONLINE__
const $ = s => document.querySelector(s)
const UNITS = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' }
let walls = [], schedules = [], shown = null, docId = null, v, worker, wasmBytes, noWorker = false, bytesOut = null, fileName = '', busy = false
try { v = new Viewer($('#gl'), $('#tx')) } catch (e) { say(e.message, true) }

function say(t, bad) { const s = $('#msg'); s.textContent = t; s.className = bad ? 'bad' : ''; s.hidden = !t }
const num = n => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
async function wasm() {
  if (wasmBytes) return wasmBytes
  const b = Uint8Array.from(atob($('#wasm').textContent.trim()), c => c.charCodeAt(0))
  return wasmBytes = await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}
// Resolves to a running worker, or null where the page is not allowed to start one (embedded previews).
function startWorker() {
  return new Promise(ok => {
    let w
    const no = () => { w?.terminate(); noWorker = true; ok(null) }
    try {
      w = new Worker(URL.createObjectURL(new Blob([$('#worker').textContent], { type: 'text/javascript' })))
      const t = setTimeout(no, 5000)
      w.onmessage = () => { clearTimeout(t); ok(w) }
      w.onerror = e => { e.preventDefault(); clearTimeout(t); no() }
    } catch { no() }
  })
}
async function convert(bytes, dxf) {
  const code = await wasm()
  if (!worker && !noWorker) worker = await startWorker()
  if (!worker) {
    await new Promise(r => setTimeout(r, 50)) // let the "Converting" message appear first
    try { if (!__ONLINE__) return await (await import('./job.js')).run(bytes, dxf, code) } catch (e) {
      if (/Content Security Policy|unsafe-eval|WebAssembly/i.test(e?.message)) throw new Error('This preview does not allow the DWG parser to run. Download the file and open it in Chrome.')
      throw e
    }
  }
  return new Promise((ok, no) => {
    const fail = m => { worker?.terminate(); worker = null; no(new Error(m)) }
    worker.onmessage = ({ data }) => data.error ? fail(data.error) : ok(data.out)
    worker.onerror = e => fail('Conversion stopped: ' + (e.message || 'unknown error'))
    worker.postMessage({ bytes, dxf, wasm: code })
  })
}
const api = async path => {
  const r = await fetch('/api/drawings/' + path)
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'The server did not answer.')
  return r
}
const recent = () => { try { return JSON.parse(localStorage.recent ?? '[]') } catch { return [] } }
// Sends a file to the server; resolves to its id.
const send = file => new Promise((ok, no) => {
      const x = new XMLHttpRequest(); x.open('POST', '/api/drawings'); x.setRequestHeader('X-File-Name', encodeURIComponent(file.name)); x.responseType = 'json'
      x.upload.onprogress = e => say(`Uploading ${file.name}: ${Math.round(100 * e.loaded / e.total)}%`)
      x.onload = () => x.status === 201 ? ok(x.response.id) : no(new Error(x.response?.error ?? 'Upload failed.'))
      x.onerror = () => no(new Error('Upload failed. Check that the server is running.')); x.send(file)
    })
async function upload(file) {
  busy = true
  try {
    const id = await send(file)
    history.pushState(null, '', '/d/' + id)
    await openId(id)
  } catch (e) { say(e.message, true) } finally { busy = false }
}
// Waits until the server has converted a drawing; resolves to its details and data.
async function ready(id) {
  for (;;) {
    const d = await (await api(id)).json()
    if (d.status === 'failed') throw new Error(d.error)
    if (d.status === 'ready') {
      say(`Loading ${d.name}…`)
      const buf = await (await api(id + '/cadb?v=' + d.version)).arrayBuffer()
      try { localStorage.recent = JSON.stringify([{ id, name: d.name }, ...recent().filter(r => r.id !== id)].slice(0, 8)) } catch {}
      return { ...d, id, buf }
    }
    say(d.ahead ? `${d.name} is waiting: ${d.ahead} ahead of it` : `Converting ${d.name}… large drawings can take a minute`)
    await new Promise(r => setTimeout(r, 1000))
  }
}
async function openId(id) {
  const t = performance.now(), d = await ready(id)
  show(d.buf, d.name, performance.now() - t, id)
  $('#share').hidden = false
  const plan = walls, bad = []
  for (const s of d.schedules ?? []) try {
    const got = await ready(s.id)
    if (plan !== walls) return // another drawing was opened meanwhile
    addSchedule(got)
  } catch (e) { bad.push(`${s.name}: ${e.message}`) }
  say(bad.join('\n'), bad.length)
}
// Schedules linked to this plan. Their walls are matched by exact name, so SW5 never gets the bars of SW5A.
function addSchedule({ id, name, buf }) {
  const found = new Map(findWalls(decode(buf)).filter(w => w.bars.length).map(w => [w.name, w]))
  if (!found.size) throw new Error('No wall schedule was found in it.')
  schedules = [...schedules.filter(s => s.name !== name || s.id !== id), { id, name, walls: found }]
  links()
}
const saveLinks = async () => {
  if (!docId) return
  const r = await fetch(`/api/drawings/${docId}/schedules`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(schedules.map(s => s.id).filter(Boolean)) })
  if (!r.ok) throw new Error('The link could not be saved on the server.')
}
async function linkSchedule(get) {
  if (busy) return
  busy = true
  const plan = walls
  try {
    const d = await get()
    if (plan !== walls) return
    addSchedule(d); await saveLinks(); say('')
  } catch (e) { say(e.message, true) } finally { busy = false }
}
function links() {
  $('#link').hidden = !walls.length
  $('#link ul').replaceChildren(...schedules.map(s => {
    const li = document.createElement('li'), n = document.createElement('span'), b = document.createElement('button')
    n.textContent = n.title = s.name; b.textContent = '×'; b.setAttribute('aria-label', 'Unlink ' + s.name)
    b.onclick = () => { schedules = schedules.filter(o => o !== s); links(); saveLinks().catch(e => say(e.message, true)) }
    li.append(n, b); return li
  }))
  const pick = $('#link select'), known = ONLINE ? recent().filter(r => r.id !== docId && !schedules.some(s => s.id === r.id)) : []
  pick.replaceChildren(new Option('Link a schedule…', ''), ...known.map(r => new Option(r.name, r.id)), new Option('Choose a file…', 'file'))
  pick.onchange = () => {
    const id = pick.value; pick.value = ''
    if (id === 'file') $('#schedule').click(); else if (id) linkSchedule(() => ready(id))
  }
  if (shown) showWall(shown)
}
async function open(file) {
  if (!file || !v || busy) return
  if (ONLINE && /\.(dwg|dxf)$/i.test(file.name)) return upload(file)
  busy = true; say(`Converting ${file.name}…`)
  const t = performance.now()
  try {
    const bytes = await file.arrayBuffer()
    const buf = /\.cadb$/i.test(file.name) ? bytes : /\.(dwg|dxf)$/i.test(file.name) ? await convert(bytes, /\.dxf$/i.test(file.name)) : null
    if (!buf) throw new Error('Open a .dwg, .dxf or .cadb file.')
    show(buf, file.name, performance.now() - t)
  } catch (e) { say(e.message, true) } finally { busy = false }
}
function show(buf, name, ms, id = null) {
  const s = decode(buf); bytesOut = buf; fileName = name
  $('#start').hidden = true; $('#share').hidden = true; document.title = name; sheets(s.head.spaces); document.body.classList.add('open'); v.resize(); docId = id; walls = findWalls(s); schedules = []; shown = null; v.tools.unit = UNITS[s.head.units] ?? ''; v.tools.reset(savedScale()); tool(null); v.load(s); links(); v.select(-1); $('#xy').textContent = ''
  $('#name').textContent = name; layers(); const h = s.head
  $('#stat').textContent = `${num(h.ents.length)} objects, ${num(s.pos.length / 2)} points, ${ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s'}`
  const sk = Object.entries(h.skipped); $('#skip').hidden = !sk.length
  $('#skip').textContent = 'Not drawn: ' + sk.map(([k, n]) => `${k} (${n})`).join(', ')
  say(h.ents.length ? '' : 'This drawing is empty.', true)
  document.querySelectorAll('.need').forEach(b => { b.disabled = false })
}
function sheets(list) {
  const nav = $('#sheets'), many = list.length > 1
  nav.hidden = !many; $('main').classList.toggle('tabs', many)
  nav.replaceChildren(...list.map((s, i) => {
    const b = document.createElement('button'); b.textContent = s.name; b.setAttribute('aria-pressed', i === 0)
    b.onclick = () => { for (const o of nav.children) o.setAttribute('aria-pressed', o === b); v.show(i); v.select(-1) }
    return b
  }))
}
function layers() {
  const L = v.scene.head.layers, box = $('#layers'), q = $('#find').value.toLowerCase(); box.replaceChildren()
  L.map((l, i) => [l, i]).sort((a, b) => a[0].name.localeCompare(b[0].name, undefined, { numeric: true })).forEach(([l]) => {
    if (!l.name.toLowerCase().includes(q)) return
    const r = document.createElement('label'), c = document.createElement('input'), s = document.createElement('i'), n = document.createElement('span')
    c.type = 'checkbox'; c.checked = l.on; c.onchange = () => { l.on = c.checked; v.draw() }
    s.style.background = `rgb(${v.color(l.color).map(x => Math.round(x * 255))})`; n.textContent = l.name; n.title = l.name; r.append(c, s, n); box.append(r)
  })
}
const fill = (dl, rows) => dl.replaceChildren(...rows.filter(([, t]) => t != null && t !== '').flatMap(([k, t]) => { const a = document.createElement('dt'), b = document.createElement('dd'); a.textContent = k; b.append(t); return [a, b] }))
function showWall(w) {
  shown = w; $('#wall').hidden = !w
  if (!w) return
  v.wall = w.pts
  const unit = UNITS[v.scene.head.units], u = unit ? ' ' + unit : '', r = n => num(unit === 'mm' ? Math.round(n) : n), m2 = { mm: 1e6, cm: 1e4, m: 1 }[unit]
  $('#wall h2').textContent = w.name
  fill($('#wall dl'), [
    ['Size', w.pts ? [...w.size].sort((a, b) => b - a).map(r).join(' × ') + u : 'Outline not found'],
    ['Area', w.pts && (m2 ? num(w.area / m2) + ' m²' : r(w.area) + (u && u + '²'))],
    ['Perimeter', w.pts && r(w.perimeter) + u],
    ['', w.pts && !w.sure ? 'This wall has no dimensions of its own, so check the drawing scale.' : ''],
    ['Dimensions', w.dims.map(d => d.text).filter(Boolean).join(', ')],
    ['Bars', w.bars.join('\n') || (schedules.length ? '' : 'None in this drawing. Link its schedule below.')],
    ['Concrete', w.grade],
    ...schedules.flatMap(s => {
      const q = s.walls.get(w.name), from = document.createElement(s.id ? 'a' : 'span'), warn = document.createElement('span')
      from.textContent = s.name; if (s.id) from.href = '/d/' + s.id
      if (!q) return [['Schedule', from], ['Bars', `${w.name} has no bars in this schedule.`]]
      const big = o => [...o.size].sort((a, b) => b - a), differs = w.pts && q.pts && big(w).some((n, i) => Math.abs(n - big(q)[i]) > Math.max(n, 1) * 0.01)
      warn.className = 'warn'; warn.textContent = differs ? `Size differs: ${big(q).map(r).join(' × ')}${u} in the schedule` : ''
      return [['Schedule', from], ['Check', differs ? warn : ''], ['Bars', q.bars.join('\n')], ['Concrete', q.grade]]
    })
  ])
}
if (v) {
  v.onselect = (id, at) => {
    showWall(id < 0 && !at ? null : wallAt(walls, id, ...(at ?? [NaN, NaN])))
    const d = $('#props'); d.replaceChildren(); $('#pick').hidden = id >= 0
    if (id < 0) return
    const h = v.scene.head, e = h.ents[id], u = UNITS[h.units] ? ' ' + UNITS[h.units] : ''
    const rows = [['Type', e.t], ['Layer', h.layers[e.l].name], ['Block', e.b], ['Text', e.text], ['Measurement', e.dim != null && e.t === 'DIMENSION' ? num(e.dim) + u : null], ['Length', e.len ? num(e.len) + u : null], ['Radius', e.r ? num(e.r) + u : null], ['Handle', e.h]]
    fill(d, rows)
  }
  v.onmove = ([x, y]) => { $('#xy').textContent = `X ${num(x)}   Y ${num(y)}` }
}
// Measuring. Calibration is remembered per drawing in this browser.
const scaleKey = () => 'scale:' + (docId ?? fileName)
const savedScale = () => { try { return JSON.parse(localStorage[scaleKey()] ?? '{}') } catch { return {} } }
function setScale(key, k) {
  if (k) v.tools.factors[key] = k; else v.tools.factors = {}
  try { localStorage[scaleKey()] = JSON.stringify(v.tools.factors) } catch {}
  tool(k ? 'distance' : v.tools.tool)
}
function tool(name) {
  v.tools.start(name); $('#tools').hidden = !name; $('#cal').hidden = true; $('#hint').textContent = HINTS[name] ?? ''
  $('#measure').setAttribute('aria-pressed', !!name); $('#tx').style.cursor = name ? 'crosshair' : ''
  document.querySelectorAll('#tools [data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === name))
  const k = Object.values(v.tools.factors); $('#uncal').hidden = !k.length; $('#uncal').textContent = `Remove calibration (× ${k.map(n => +n.toPrecision(5)).join(', ')})`
}
if (v) v.tools.oncalibrate = (drawn, key) => {
  $('#cal').hidden = false; $('#hint').textContent = `Drawn length: ${num(drawn)}`; $('#real').value = ''; $('#real').focus()
  $('#cal').onsubmit = e => { e.preventDefault(); const n = +$('#real').value; if (n > 0) setScale(key, n / drawn) }
}
document.querySelectorAll('#tools [data-tool]').forEach(b => { b.onclick = () => tool(b.dataset.tool) })
$('#undo').onclick = () => v.tools.remove(); $('#clear').onclick = () => v.tools.clear(); $('#uncal').onclick = () => setScale()
$('#digits').onchange = e => { v.tools.digits = +e.target.value; v.draw() }
$('#schedule').onchange = e => {
  const f = e.target.files[0]; e.target.value = ''
  if (f) linkSchedule(async () => {
    if (/\.cadb$/i.test(f.name)) return { name: f.name, buf: await f.arrayBuffer() }
    if (!/\.(dwg|dxf)$/i.test(f.name)) throw new Error('Choose a .dwg, .dxf or .cadb file.')
    say(`Converting ${f.name}…`)
    return ONLINE ? ready(await send(f)) : { name: f.name, buf: await convert(await f.arrayBuffer(), /\.dxf$/i.test(f.name)) }
  })
}
$('#file').onchange = e => { open(e.target.files[0]); e.target.value = '' }
document.querySelectorAll('.pickfile').forEach(b => { b.onclick = () => $('#file').click() })
$('#fit').onclick = () => v.fit(); $('#in').onclick = () => v.zoom(1.5); $('#out').onclick = () => v.zoom(1 / 1.5)
$('#measure').onclick = () => tool(v.tools.tool ? null : 'distance')
$('#bg').onclick = () => { v.dark = !v.dark; layers(); v.draw() }
$('#panel').onclick = () => document.body.classList.toggle('side')
$('#find').oninput = layers
const all = on => { v.scene.head.layers.forEach(l => { l.on = on }); layers(); v.draw() }
$('#all').onclick = () => all(true); $('#none').onclick = () => all(false)
$('#save').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytesOut])); a.download = fileName.replace(/\.\w+$/, '') + '.cadb'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1e4) }
addEventListener('keydown', e => { if (e.target.matches('input:not([type=checkbox]), select') || !v?.scene) return; if (e.key === 'Escape') { if (v.tools.cancel()) return; if (v.tools.tool) return tool(null); v.select(-1) } else if (e.key === 'Enter' && v.tools.live) v.tools.finish(); else if ((e.key === 'Delete' || e.key === 'Backspace') && v.tools.tool) v.tools.remove(); else if (e.key === 'f') v.fit(); else if (e.key === 'm') $('#measure').click() })
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drag') })
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag') })
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drag'); open(e.dataTransfer.files[0]) })
window.dwgViewer = v
if (ONLINE && v) {
  $('#intro').textContent = 'Drop a .dwg or .dxf file here. It is uploaded to this server and converted, and you get a link to share.'
  $('#share').onclick = () => navigator.clipboard?.writeText(location.href).then(() => { say('Link copied'); setTimeout(() => say(''), 1500) }, () => say(location.href)) ?? say(location.href)
  const list = recent(); $('#recent').hidden = !list.length
  $('#recent').replaceChildren(...list.map(r => { const a = document.createElement('a'); a.href = '/d/' + r.id; a.textContent = r.name; return a }))
  addEventListener('popstate', () => location.reload())
  const id = /^\/d\/([\w-]+)$/.exec(location.pathname)?.[1]
  if (id) { busy = true; $('#start').hidden = true; openId(id).catch(e => { $('#start').hidden = false; say(e.message, true) }).finally(() => { busy = false }) }
}
