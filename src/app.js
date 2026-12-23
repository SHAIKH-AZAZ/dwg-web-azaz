import { Viewer } from './viewer.js'
import { decode } from './format.js'
import { findWalls, wallAt } from './walls.js'
import { HINTS, areaOf } from './measure.js'
import { squareSpread, lineSpread } from './cadcraft/spread.js'
import { polygonError } from './cadcraft/adjacent.js'
import { findMembers, kindOf } from './members.js'
import { pdf } from './pdf.js'
import { MODES, DEFAULTS } from './snap.js'
// Set by build.mjs. Online: the server converts, and this page contains no DWG parser.
const ONLINE = __ONLINE__
const $ = s => document.querySelector(s)
// Many metric drawings carry the wrong unit in their header, so dimensions too large for that unit mean millimetres.
function guessUnit({ units, ents }) {
  const d = ents.filter(e => e.dim > 0).map(e => e.dim).sort((a, b) => a - b), usual = d[d.length >> 1] ?? 0
  return usual > { in: 400, ft: 100, m: 100, cm: 5000 }[UNITS[units]] ? 'mm' : UNITS[units] ?? ''
}
const UNITS = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' }
let kinds = new Map(), walls = [], schedules = [], shown = null, docId = null, v, worker, wasmBytes, noWorker = false, bytesOut = null, fileName = '', busy = false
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
  $('#start').hidden = true; $('#share').hidden = true; document.title = name; sheets(s.head.spaces); document.body.classList.add('open'); v.resize(); docId = id; walls = findWalls(s); schedules = []; shown = null; v.tools.unit = $('#units').value = savedUnit() ?? guessUnit(s.head); v.tools.reset(savedScale()); tool(null); kinds = new Map(s.head.layers.map((l, i) => [i, kindOf(l.name)]).filter(([, k]) => k)); v.load(s); links(); $('#text').value = ''; search(); v.select(-1); $('#xy').textContent = ''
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
    b.onclick = () => goTo(i)
    return b
  }))
}
function goTo(i) { [...$('#sheets').children].forEach((o, k) => o.setAttribute('aria-pressed', k === i)); v.show(i); v.select(-1); if (v.tools.sel) v.tools.pick(null) }
// Finds text in the model and every sheet, or an object by its exact handle.
function search() {
  const q = $('#text').value.trim().toLowerCase(), S = v.scene.head, found = []
  if (q) S.ents.forEach((e, i) => { if (e.h?.toString(16).toLowerCase() === q || String(e.h).toLowerCase() === q) found.push({ label: e.t, e: i }) })
  if (q.length > 1) S.spaces.forEach((s, space) => { for (const t of s.texts) if (t.s.toLowerCase().includes(q)) found.push({ label: t.s.replace(/\s+/g, ' '), space, t, e: t.e }) })
  $('#count').textContent = q.length > 1 ? `${num(found.length)} found` + (found.length > 200 ? ', first 200 shown' : '') : ''
  $('#hits').replaceChildren(...found.slice(0, 200).map(f => {
    const b = document.createElement('button'), at = document.createElement('small')
    b.textContent = b.title = f.label; at.textContent = f.space ? '  ' + S.spaces[f.space].name : ''; b.append(at)
    b.onclick = () => {
      let { space, t } = f, x, y, size
      if (t) [x, y, size] = [t.x, t.y, t.h]
      else for (space = 0; space < S.spaces.length && x === undefined; space++) { // an object: centre what it draws
        const { lines, fills } = v.find(f.e, S.spaces[space].groups), P = [...lines.flatMap(i => [i, i + 2]), ...fills.flatMap(i => [i, i + 2, i + 4])].map(i => [v.scene.pos[i], v.scene.pos[i + 1]])
        if (!P.length) continue
        const [a, c, d, g] = P.reduce((o, p) => [Math.min(o[0], p[0]), Math.min(o[1], p[1]), Math.max(o[2], p[0]), Math.max(o[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity])
        x = (a + d) / 2; y = (c + g) / 2; size = Math.max(d - a, g - c, 1e-6) / 12; break
      }
      if (x === undefined) return say('This object draws nothing.')
      const l = S.layers[S.ents[f.e].l]
      if (S.spaces[space] !== v.space) goTo(space)
      v.select(f.e); v.focus(x, y, size); say(l.on ? '' : `Its layer, ${l.name}, is switched off.`)
    }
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
  const unit = v.tools.unit, u = unit ? ' ' + unit : '', r = n => num(unit === 'mm' ? Math.round(n) : n), m2 = { mm: 1e6, cm: 1e4, m: 1 }[unit]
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
    const h = v.scene.head, e = h.ents[id], u = v.tools.unit ? ' ' + v.tools.unit : ''
    const rows = [['Type', e.t], ['Layer', h.layers[e.l].name], ['Block', e.b], ['Text', e.text], ['Measurement', e.dim != null && e.t === 'DIMENSION' ? num(e.dim) + u : null], ['Length', e.len ? num(e.len) + u : null], ['Radius', e.r ? num(e.r) + u : null], ['Handle', e.h]]
    fill(d, rows)
  }
  v.onmove = ([x, y]) => { $('#xy').textContent = `X ${num(x)}   Y ${num(y)}` }
}
// Measuring. Calibration is remembered per drawing in this browser.
const unitKey = () => 'unit:' + (docId ?? fileName), savedUnit = () => { try { return localStorage[unitKey()] } catch {} }
const scaleKey = () => 'scale:' + (docId ?? fileName)
const savedScale = () => { try { return JSON.parse(localStorage[scaleKey()] ?? '{}') } catch { return {} } }
function setScale(key, k) {
  if (k) v.tools.factors[key] = k; else v.tools.factors = {}
  try { localStorage[scaleKey()] = JSON.stringify(v.tools.factors) } catch {}
  tool(k ? 'distance' : v.tools.tool); recalc()
}
function tool(name) {
  v.tools.start(name); $('#tools').hidden = !name; $('#cal').hidden = true; $('#pdfset').hidden = name !== 'pdf'; $('#hint').textContent = HINTS[name] ?? ''
  $('#measure').setAttribute('aria-pressed', !!name); $('#tx').style.cursor = name ? 'crosshair' : ''
  document.querySelectorAll('#tools [data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === name))
  const k = Object.values(v.tools.factors); $('#uncal').hidden = !k.length; $('#uncal').textContent = `Remove calibration (× ${k.map(n => +n.toPrecision(5)).join(', ')})`
}
if (v) v.tools.oncalibrate = (drawn, key) => {
  $('#cal').hidden = false; $('#hint').textContent = `Drawn length: ${num(drawn)}`; $('#real').value = ''; $('#real').focus()
  $('#cal').onsubmit = e => { e.preventDefault(); const n = +$('#real').value; if (n > 0) setScale(key, n / drawn) }
}
// Bar spread, repeated bars and members beside a slab: their settings and results. All lengths are shown in mm.
const MM = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 }, TITLES = { spread: 'Bar spread', bars: 'Repeated bar', adjacent: 'Beside the slab' }
const mmPer = m => (MM[v.tools.unit] ?? 1) * v.tools.factor(m), mm1 = n => n.toLocaleString('en-IN', { maximumFractionDigits: 1 })
let last = { x: '150', y: '150', dir: 'both', ax: '', ay: '', dia: '' }
function recalc() {
  const m = v.tools.sel, box = $('#calc')
  box.hidden = !(m && TITLES[m.tool])
  if (box.hidden) return
  const k = mmPer(m), o = m.opts, rows = [], n = q => q === '' ? undefined : +q
  $('#calcmsg').textContent = ''; $('#calc table').hidden = $('#kinds').hidden = m.tool !== 'adjacent'
  try {
    if (m.tool === 'adjacent') { members(m, k); fill($('#calc dl'), []); return v.draw() }
    m.sets = undefined
    if (m.tool === 'spread') {
      m.sets = squareSpread(m.pts, +o.x, +o.y, { direction: o.dir, angleX: n(o.ax), angleY: n(o.ay), mmPerUnit: k })
      rows.push(['Area', num(areaOf(m.pts) * k * k / 1e6) + ' m²'])
    } else {
      const s = lineSpread(...m.pts, +o.x / k)
      m.sets = [{ name: 'X', segments: s.segments, totalLength: s.totalLength * k, lengths: [{ length: s.length * k, quantity: s.segments.length }] }]
    }
    const total = m.sets.reduce((s, q) => s + q.totalLength, 0) / 1000
    rows.push(['Bars', num(m.sets.reduce((s, q) => s + q.segments.length, 0))], ['Total length', num(total) + ' m'], ['Weight', +o.dia > 0 ? `${num(total * o.dia ** 2 / 162)} kg (Ø²/162)` : ''])
    for (const q of m.sets) rows.push([m.tool === 'spread' ? q.name + ' bars' : 'Cut', q.lengths.map(l => `${num(l.quantity)} × ${mm1(l.length)} mm`).join('\n')])
  } catch (e) { m.sets = undefined; $('#calcmsg').textContent = e.message }
  fill($('#calc dl'), rows); v.draw()
}
function members(m, k) {
  const bad = polygonError(m.pts), V = v.views()[m.view], L = v.scene.head.layers
  m.members = bad ? [] : findMembers(v.scene, V.space, m.pts, kinds, k, 8 / m.scale)
  $('#calcmsg').textContent = bad ?? (m.members.length ? '' : kinds.size ? 'No beams or columns touch this outline. Check the corners and the layers below.' : 'No layer here is named like a beam or column. Choose them below.')
  $('#calc table').hidden = !m.members.length
  $('#calc tbody').replaceChildren(...m.members.map((q, i) => {
    const tr = document.createElement('tr')
    for (const t of [i + 1, q.side, q.kind === 'beam' ? 'Beam' : 'Column', num(Math.round(q.xLength * k)), num(Math.round(q.yLength * k)), num(q.area * k * k / 1e6)]) tr.insertCell().textContent = t
    return tr
  }))
  // Layers already chosen or named like one come first; the rest are behind "Add a layer".
  const used = new Set(V.space.groups.map(g => g.layer)), row = i => {
    const r = document.createElement('label'), t = document.createElement('span'), s = document.createElement('select')
    t.textContent = t.title = L[i].name; s.append(new Option('No', ''), new Option('Beam', 'beam'), new Option('Column', 'column')); s.value = kinds.get(i) ?? ''
    s.onchange = () => { if (s.value) kinds.set(i, s.value); else kinds.delete(i); recalc() }
    r.append(t, s); return r
  }
  const all = [...used].sort((a, b) => L[a].name.localeCompare(L[b].name, undefined, { numeric: true })), near = all.filter(i => kinds.has(i) || /beam|bm|frmg|col/i.test(L[i].name))
  const more = document.createElement('select')
  more.setAttribute('aria-label', 'Add a layer'); more.append(new Option('Add a layer…', ''), ...all.filter(i => !near.includes(i)).map(i => new Option(L[i].name, i)))
  more.onchange = () => { more.replaceWith(row(+more.value)) }
  $('#kinds div').replaceChildren(...near.map(row), more); if (!m.members.length && !bad) $('#kinds').open = true
}
if (v) v.tools.onselect = m => {
  if (m && TITLES[m.tool]) {
    m.opts ??= { ...last }; m.scale ??= v.views()[m.view].scale
    $('#calc h2').textContent = TITLES[m.tool]; $('#sx').textContent = m.tool === 'bars' ? 'Spacing (mm)' : 'Spacing X (mm)'
    document.querySelectorAll('#calc [data-for]').forEach(l => { l.hidden = !l.dataset.for.split(' ').includes(m.tool) })
    for (const [k, q] of Object.entries(m.opts)) $('#calc form').elements[k].value = q
    if (!document.body.classList.contains('side')) $('#panel').click()
    $('aside').scrollTop = 0
  }
  recalc()
}
$('#calc form').onsubmit = e => e.preventDefault()
$('#calc form').oninput = e => { const m = v.tools.sel; if (m) { m.opts[e.target.name] = e.target.value; last = { ...m.opts }; recalc() } }
$('#units').onchange = e => {
  v.tools.unit = e.target.value; try { localStorage[unitKey()] = e.target.value } catch {}
  recalc(); if (shown) showWall(shown); v.draw()
}
$('#text').oninput = search
// Object snap settings, remembered in this browser.
function snaps(modes, off) {
  v.snaps = new Set(modes); v.snapOff = off; v.track = null; v.draw()
  try { localStorage.snaps = JSON.stringify({ modes: [...modes], off }) } catch {}
  $('#snapon').checked = !off; $('#osnap').setAttribute('aria-pressed', !off)
  for (const c of document.querySelectorAll('#snaps div input')) { c.checked = v.snaps.has(c.name); c.disabled = off }
}
if (v) {
  $('#snaps div').append(...Object.entries(MODES).map(([k, name]) => { const l = document.createElement('label'), c = document.createElement('input'); c.type = 'checkbox'; c.name = k; l.append(c, name); return l }))
  $('#snaps form').onchange = () => snaps([...document.querySelectorAll('#snaps div input:checked')].map(c => c.name), !$('#snapon').checked)
  $('#snapdef').onclick = () => snaps(DEFAULTS, false)
  $('#osnap').onclick = () => $('#snaps').showModal()
  let saved
  try { saved = JSON.parse(localStorage.snaps) } catch {}
  snaps((saved?.modes ?? DEFAULTS).filter(k => MODES[k]), !!saved?.off)
}
if (v) v.tools.onpdf = async ([[a, b], [c, d]]) => {
  if (a === c || b === d) return
  say('Making the PDF…')
  try {
    const paper = $('#paper').value, { bytes, scale, lost } = await pdf(v, [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)], { paper, black: $('#black').checked })
    const l = document.createElement('a'), k = v.space === v.scene.head.spaces[0] && MM[v.tools.unit] ? scale * mmPer({ view: 0, space: 0 }) : 0
    l.href = URL.createObjectURL(bytes); l.download = fileName.replace(/\.\w+$/, '') + '-area.pdf'; l.click(); setTimeout(() => URL.revokeObjectURL(l.href), 60000)
    say(`Saved on ${paper}` + (k ? ` at 1:${num(k)}` : '') + (lost ? `. ${num(lost)} characters could not be written and show as "?"` : '') + '.')
  } catch (e) { say(e.message, true) }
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
addEventListener('keydown', e => { if (e.target.matches('input:not([type=checkbox]), select') || !v?.scene || document.querySelector('dialog[open]')) return; if (e.key === 'F3') { e.preventDefault(); snaps([...v.snaps], !v.snapOff); say(`Object snap ${v.snapOff ? 'off' : 'on'}`); setTimeout(() => { if (/^Object snap/.test($('#msg').textContent)) say('') }, 1200) } else if (e.key === 'Escape') { if (v.tools.cancel()) return; if (v.tools.tool) return tool(null); v.select(-1) } else if (e.key === 'Enter' && v.tools.live) v.tools.finish(); else if ((e.key === 'Delete' || e.key === 'Backspace') && v.tools.tool) v.tools.remove(); else if (e.key === 'f') v.fit(); else if (e.key === 'm') $('#measure').click() })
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
