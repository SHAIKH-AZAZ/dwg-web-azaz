// WebGL2 for geometry, a 2D canvas on top for text and measurements.
import { Measure } from './measure.js'
import { NOTE } from './format.js'
import { intersections, projectToEdge } from './cadcraft/snapping.js'
const VS = `#version 300 es
in vec2 p; uniform vec2 c, s, o; void main(){ gl_Position = vec4((p - c) * s + o, 0., 1.); gl_PointSize = 3.; }`
const FS = `#version 300 es
precision mediump float; uniform vec4 k; out vec4 o; void main(){ o = k; }`

export class Viewer {
  constructor(gc, tc) {
    this.gc = gc; this.tc = tc; this.dark = true; this.cx = 0; this.cy = 0; this.scale = 1
    this.sel = -1; this.scene = null; this.wall = null; this.tools = new Measure(this)
    const gl = this.gl = gc.getContext('webgl2', { antialias: true })
    if (!gl) throw new Error('This browser has WebGL2 turned off, which the viewer needs.')
    this.ctx = tc.getContext('2d')
    this.init()
    gc.addEventListener('webglcontextlost', e => e.preventDefault())
    gc.addEventListener('webglcontextrestored', () => { this.init(); if (this.scene) { this.upload(); this.cull() } this.draw() })
    new ResizeObserver(() => this.resize()).observe(tc)
    this.resize(); this.input()
  }
  init() {
    const gl = this.gl, pr = gl.createProgram()
    for (const [t, s] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); gl.attachShader(pr, h) }
    gl.linkProgram(pr); gl.useProgram(pr)
    this.u = Object.fromEntries(['c', 's', 'o', 'k'].map(n => [n, gl.getUniformLocation(pr, n)])); this.loc = gl.getAttribLocation(pr, 'p')
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
  }
  upload() {
    const gl = this.gl
    if (this.vbo) gl.deleteBuffer(this.vbo)
    this.vbo = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo)
    gl.bufferData(gl.ARRAY_BUFFER, this.scene.pos, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(this.loc); gl.vertexAttribPointer(this.loc, 2, gl.FLOAT, false, 0, 0)
  }
  load(scene) {
    this.scene = scene; this.upload(); this.show(0)
  }
  // Switch between model space (0) and the sheets.
  show(i) {
    this.space = this.scene.head.spaces[i]; this.sel = -1; this.selPos = null; this.tools.cancel()
    this.cull(); this.fit()
  }
  // For each viewport of the sheet, index only the model geometry inside its window: a sheet can hold
  // dozens of viewports, and drawing the whole model for each would be far too slow.
  cull() {
    const gl = this.gl, { pos, head } = this.scene
    for (const w of this.windows ?? []) gl.deleteBuffer(w.buf)
    this.windows = this.space.viewports.map(vp => {
      const hw = vp.w / vp.scale / 2, hh = vp.h / vp.scale / 2, x0 = vp.cx - hw, x1 = vp.cx + hw, y0 = vp.cy - hh, y1 = vp.cy + hh
      const frozen = new Set(vp.frozen), runs = []
      let ix = new Uint32Array(4096), n = 0
      for (const g of head.spaces[0].groups) {
        if (frozen.has(g.layer)) continue
        const st = g.kind === 'fill' ? 3 : 2, from = n
        for (let v = g.first, end = g.first + g.count; v < end; v += st) {
          const a = v * 2, z = st === 3 ? a + 4 : a
          if (Math.min(pos[a], pos[a + 2], pos[z]) > x1 || Math.max(pos[a], pos[a + 2], pos[z]) < x0 || Math.min(pos[a + 1], pos[a + 3], pos[z + 1]) > y1 || Math.max(pos[a + 1], pos[a + 3], pos[z + 1]) < y0) continue
          if (n + 3 > ix.length) { const big = new Uint32Array(ix.length * 2); big.set(ix); ix = big }
          for (let q = 0; q < st; q++) ix[n++] = v + q
        }
        if (n > from) runs.push({ kind: g.kind, layer: g.layer, color: g.color, first: from, count: n - from })
      }
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ix.subarray(0, n), gl.STATIC_DRAW)
      return { vp, frozen, runs, buf }
    })
  }
  // What is on screen: the current space, then the model seen through each viewport of a sheet.
  // (mx, my) is the screen point where the world point (cx, cy) lands; clip is a screen rectangle.
  views() {
    const main = { space: this.space, cx: this.cx, cy: this.cy, scale: this.scale, mx: this.W / 2, my: this.H / 2 }
    return [main, ...this.windows.map(w => {
      const { vp } = w, [mx, my] = this.screen(vp.x, vp.y, main), W = vp.w * this.scale, H = vp.h * this.scale
      return { ...w, space: this.scene.head.spaces[0], cx: vp.cx, cy: vp.cy, scale: this.scale * vp.scale, mx, my, clip: [mx - W / 2, my - H / 2, W, H] }
    })]
  }
  // The viewport under a screen point, or the sheet itself.
  viewAt(sx, sy) {
    const V = this.views()
    for (let i = V.length - 1; i > 0; i--) { const [x, y, w, h] = V[i].clip; if (sx >= x && sx <= x + w && sy >= y && sy <= y + h) return i }
    return 0
  }
  shown(V, layer) { return this.scene.head.layers[layer].on && !V.frozen?.has(layer) }
  clip2d(x, V) { if (V.clip) { x.beginPath(); x.rect(...V.clip); x.clip() } }
  resize() {
    const r = devicePixelRatio || 1; this.dpr = r; this.W = this.tc.clientWidth; this.H = this.tc.clientHeight
    for (const c of [this.gc, this.tc]) { c.width = Math.max(1, this.W * r); c.height = Math.max(1, this.H * r) }
    this.draw()
  }
  fit() {
    const [a, b, c, d] = this.space.bounds
    this.cx = (a + c) / 2; this.cy = (b + d) / 2
    this.scale = 0.92 * Math.min(this.W / Math.max(c - a, 1e-9), this.H / Math.max(d - b, 1e-9)); this.draw()
  }
  // Centre a point, with size (in drawing units) about 24 px tall.
  focus(x, y, size) { this.cx = x; this.cy = y; this.scale = Math.min(1e7, Math.max(1e-9, 24 / size)); this.draw() }
  world(x, y, V) { V ??= this.views()[0]; return [(x - V.mx) / V.scale + V.cx, (V.my - y) / V.scale + V.cy] }
  screen(x, y, V) { return [(x - V.cx) * V.scale + V.mx, V.my - (y - V.cy) * V.scale] }
  zoom(f, x = this.W / 2, y = this.H / 2) {
    const w = this.world(x, y); this.scale = Math.min(1e7, Math.max(1e-9, this.scale * f))
    this.cx = w[0] - (x - this.W / 2) / this.scale; this.cy = w[1] + (y - this.H / 2) / this.scale; this.draw()
  }
  color(c) {
    if (c === -1 || (c === 0xffffff && !this.dark) || (c === 0 && this.dark)) return this.dark ? [0.93, 0.94, 0.95] : [0.08, 0.09, 0.11]
    return [(c >> 16 & 255) / 255, (c >> 8 & 255) / 255, (c & 255) / 255]
  }
  draw() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint() }) }
  paint() {
    const gl = this.gl, S = this.scene
    gl.viewport(0, 0, this.gc.width, this.gc.height)
    gl.clearColor(...(this.dark ? [0.106, 0.122, 0.141] : [1, 1, 1]), 1); gl.clear(gl.COLOR_BUFFER_BIT)
    const x = this.ctx; x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); x.clearRect(0, 0, this.W, this.H)
    if (!S) return
    const V = this.views()
    for (const w of V) {
      if (w.clip) {
        const [a, b, c, d] = w.clip.map(n => n * this.dpr)
        if (a > this.gc.width || b > this.gc.height || a + c < 0 || b + d < 0) continue
        gl.enable(gl.SCISSOR_TEST); gl.scissor(Math.round(a), Math.round(this.gc.height - b - d), Math.round(c), Math.round(d))
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, w.buf)
      }
      gl.uniform2f(this.u.c, w.cx, w.cy); gl.uniform2f(this.u.s, 2 * w.scale / this.W, 2 * w.scale / this.H)
      gl.uniform2f(this.u.o, 2 * w.mx / this.W - 1, 1 - 2 * w.my / this.H)
      for (const g of w.runs ?? w.space.groups) {
        if (!this.shown(w, g.layer)) continue
        const kind = g.kind === 'fill' ? gl.TRIANGLES : gl.LINES
        gl.uniform4f(this.u.k, ...this.color(g.color), 1)
        if (w.runs) gl.drawElements(kind, g.count, gl.UNSIGNED_INT, g.first * 4); else gl.drawArrays(kind, g.first, g.count)
      }
      gl.disable(gl.SCISSOR_TEST)
      x.save(); this.clip2d(x, w); this.texts(x, w); if (this.sel >= 0) this.highlight(x, w); if (this.wall && w.space === S.head.spaces[0]) this.shade(x, w); x.restore()
    }
    this.tools.paint(x)
  }
  texts(x, V) {
    const R = Math.hypot(this.W, this.H)
    x.textBaseline = 'alphabetic'
    for (const t of V.space.texts) {
      const px = t.h * V.scale
      if (px < 2.2 || !this.shown(V, t.l)) continue
      const [sx, sy] = this.screen(t.x, t.y, V), reach = px * t.s.length * 1.2 + t.wrap * V.scale
      if (sx < -reach || sy < -reach || sx > this.W + reach || sy > this.H + reach || px > R * 4) continue
      // Lay out at a fixed 100 px cap height, then scale: line breaks do not change with zoom.
      x.font = '139.7px Arial, "Liberation Sans", sans-serif'
      const k = px / 100, c = t.e === this.sel ? [1, 0.6, 0.1] : this.color(t.c)
      x.save(); x.translate(sx, sy); x.rotate(-t.r)
      let w = t.w
      if (t.fit) w = t.fit * V.scale / k / (x.measureText(t.s).width || 1)
      x.scale(k * w, k)
      x.fillStyle = `rgb(${c.map(v => Math.round(v * 255))})`
      const lines = t.lines ??= this.wrap(x, t), gap = 166.7 * t.ls, n = lines.length - 1
      let y = t.v === 3 ? 100 : t.v === 2 ? 50 - n * gap / 2 : t.v === 1 && !t.m ? -30 : -n * gap
      x.textAlign = ['left', 'center', 'right'][t.a]
      for (const l of lines) { x.fillText(l, 0, y); y += gap }
      x.restore()
    }
  }
  wrap(x, t) {
    const lim = t.wrap ? t.wrap / t.h * 100 / t.w * 1.02 : 0, out = []
    for (const para of t.s.split('\n')) {
      if (!lim || !t.m) { out.push(para); continue }
      let cur = ''
      for (const w of para.split(' ')) {
        const n = cur ? cur + ' ' + w : w
        if (cur && x.measureText(n).width > lim) { out.push(cur); cur = w } else cur = n
      }
      out.push(cur)
    }
    return out
  }
  highlight(x, V) {
    const { pos } = this.scene, at = i => this.screen(pos[i], pos[i + 1], V)
    this.selPos ??= new Map()
    if (!this.selPos.has(V.space)) this.selPos.set(V.space, this.find(this.sel, V.space.groups))
    const hit = this.selPos.get(V.space)
    x.strokeStyle = x.fillStyle = '#ff9a1f'; x.lineWidth = 2.5; x.lineCap = 'round'; x.beginPath()
    for (const i of hit.lines) { x.moveTo(...at(i)); x.lineTo(...at(i + 2)) }
    x.stroke(); x.globalAlpha = 0.45; x.beginPath()
    for (const i of hit.fills) { x.moveTo(...at(i)); x.lineTo(...at(i + 2)); x.lineTo(...at(i + 4)) }
    x.fill(); x.globalAlpha = 1
  }
  shade(x, V) {
    x.beginPath(); this.wall.forEach((p, i) => { x[i ? 'lineTo' : 'moveTo'](...this.screen(...p, V)) }); x.closePath()
    x.fillStyle = '#ff9a1f59'; x.fill(); x.strokeStyle = '#ff9a1f'; x.lineWidth = 2.5; x.stroke()
  }
  find(id, groups) {
    const { owner } = this.scene, r = { lines: [], fills: [] }
    for (const g of groups) {
      const st = g.kind === 'fill' ? 3 : 2, n = g.count / st
      for (let i = 0; i < n; i++) if (owner[g.own + i] === id) r[g.kind === 'fill' ? 'fills' : 'lines'].push((g.first + i * st) * 2)
    }
    return r
  }
  // Nearest visible entity to a screen point; lines win over fills.
  pick(sx, sy) {
    const V = this.views(), i = this.viewAt(sx, sy), id = this.pickIn(V[0], sx, sy)
    return id < 0 && i ? this.pickIn(V[i], sx, sy) : id
  }
  pickIn(V, sx, sy) {
    const { pos, owner } = this.scene, [x, y] = this.world(sx, sy, V), tol = 7 / V.scale
    let best = tol, id = -1, fill = -1
    for (const g of V.space.groups) {
      if (!this.shown(V, g.layer)) continue
      const st = g.kind === 'fill' ? 3 : 2
      for (let n = 0, i = g.first * 2; n < g.count / st; n++, i += st * 2) {
        const ax = pos[i], ay = pos[i + 1], bx = pos[i + 2], by = pos[i + 3]
        if (st === 2) {
          if (Math.min(ax, bx) > x + tol || Math.max(ax, bx) < x - tol || Math.min(ay, by) > y + tol || Math.max(ay, by) < y - tol) continue
          const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0
          const d = Math.hypot(ax + dx * t - x, ay + dy * t - y)
          if (d < best) { best = d; id = owner[g.own + n] }
        } else {
          const cx = pos[i + 4], cy = pos[i + 5], s = (p, q, r, t) => (r - p) * (y - q) - (t - q) * (x - p)
          const a = s(ax, ay, bx, by), b = s(bx, by, cx, cy), c = s(cx, cy, ax, ay)
          if ((a >= 0 && b >= 0 && c >= 0) || (a <= 0 && b <= 0 && c <= 0)) fill = owner[g.own + n]
        }
      }
    }
    if (id >= 0) return id
    for (const t of V.space.texts) {
      if (!this.shown(V, t.l)) continue
      const lines = t.lines ?? [t.s], w = Math.max(...lines.map(l => l.length)) * t.h * t.w * 0.85, hh = t.h * (1 + (lines.length - 1) * 1.67 * t.ls)
      const dx = x - t.x, dy = y - t.y, u = dx * Math.cos(t.r) + dy * Math.sin(t.r) + w * t.a / 2, v = -dx * Math.sin(t.r) + dy * Math.cos(t.r) + [0, 0, hh / 2, hh][t.v]
      if (u > -t.h * 0.2 && u < w && v > -t.h * 0.3 && v < hh * 1.1) return t.e
    }
    return fill
  }
  // Straight lines people measure to, as [x1, y1, x2, y2, type]: not hatch patterns, nor dimensions and leaders,
  // whose ends sit just off the real corner. A dashed line comes as one line. chords adds the pieces of arcs.
  *lines(V, chords) {
    const { owner, head, pos } = this.scene
    for (const g of V.space.groups) if (g.kind === 'line' && (chords || !g.raw) && this.shown(V, g.layer))
      for (let n = 0, i = g.first * 2; n < g.count / 2; n++, i += 4) {
        const t = head.ents[owner[g.own + n]].t
        if (!NOTE.test(t)) yield [pos[i], pos[i + 1], pos[i + 2], pos[i + 3], t]
      }
    for (const [a, b, c, d, e, l] of V.space.spans ?? []) if (this.shown(V, l)) yield [a, b, c, d, head.ents[e].t]
  }
  // The point to use for a click: a circle's centre when the click is inside it, a line's end, a crossing or a
  // middle within 10 px, else the nearest point on a line or arc within 6 px, else the click itself.
  snap(sx, sy, view = this.viewAt(sx, sy)) {
    const V = this.views()[view], w = this.world(sx, sy, V), [x, y] = w, r = 10 / V.scale, near = []
    let best = null, edge = null, de = 6 / V.scale
    const rank = { centre: 0, end: 1, cross: 2, middle: 3 }
    const tryAt = (kind, p) => {
      const d = Math.hypot(p[0] - x, p[1] - y)
      if (d <= r && (!best || rank[kind] < rank[best.kind] || (kind === best.kind && d < best.d))) best = { kind, p, d }
    }
    const touch = (p, item) => {
      const off = Math.hypot(p[0] - x, p[1] - y)
      if (off > r) return false
      if (off < de) { de = off; edge = p }
      if (near.length < 60) near.push(item)
      return true
    }
    for (const [a, b, c, d, t] of this.lines(V)) {
      if (Math.min(a, c) > x + r || Math.max(a, c) < x - r || Math.min(b, d) > y + r || Math.max(b, d) < y - r) continue
      const item = { a: [a, b], b: [c, d] }
      if (!touch(projectToEdge(w, item).slice(0, 2), item) || t === 'ELLIPSE' || t === 'SPLINE') continue
      tryAt('end', item.a); tryAt('end', item.b)
      if (/LINE/.test(t)) tryAt('middle', [(a + c) / 2, (b + d) / 2])
    }
    for (const [cx, cy, radius, start, sweep, , l] of V.space.arcs ?? []) {
      const d = Math.hypot(x - cx, y - cy)
      if (d > radius + r || !this.shown(V, l)) continue
      if (d <= radius) tryAt('centre', [cx, cy])
      if (d < radius - r) continue
      const on = a => [cx + radius * Math.cos(a), cy + radius * Math.sin(a)], item = { center: [cx, cy], radius, start, sweep, a: on(start), b: on(start + sweep) }
      if (touch(projectToEdge(w, item).slice(0, 2), item) && Math.abs(sweep) < 6.283) { tryAt('end', item.a); tryAt('end', item.b) }
    }
    near.forEach((a, i) => { for (const b of near.slice(i + 1)) for (const p of intersections(a, b)) tryAt('cross', p.slice(0, 2)) })
    return best ? { p: best.p, kind: best.kind, view } : { p: edge ?? w, kind: edge && 'edge', view }
  }
  // The straight line under a screen point, or null.
  line(sx, sy, view) {
    const V = this.views()[view], w = this.world(sx, sy, V)
    let best = 8 / V.scale, hit = null
    for (const [a, b, c, d, t] of this.lines(V)) {
      if (t === 'ELLIPSE' || t === 'SPLINE' || (a === c && b === d)) continue
      const p = projectToEdge(w, { a: [a, b], b: [c, d] }), off = Math.hypot(p[0] - w[0], p[1] - w[1])
      if (off < best) { best = off; hit = [[a, b], [c, d]] }
    }
    return hit
  }
  // From a point, the clear width and height up to the nearest line on each side.
  rays(sx, sy, view) {
    const V = this.views()[view], [x, y] = this.world(sx, sy, V), n = [-Infinity, Infinity, -Infinity, Infinity]
    for (const [a, b, c, d] of this.lines(V, true)) {
      if ((b > y) !== (d > y)) { const q = a + (c - a) * (y - b) / (d - b); if (q <= x) n[0] = Math.max(n[0], q); else n[1] = Math.min(n[1], q) }
      if ((a > x) !== (c > x)) { const q = b + (d - b) * (x - a) / (c - a); if (q <= y) n[2] = Math.max(n[2], q); else n[3] = Math.min(n[3], q) }
    }
    return [[[n[0], y], [n[1], y]], [[x, n[2]], [x, n[3]]]].filter(r => r.flat().every(Number.isFinite))
  }
  input() {
    const el = this.tc, pts = new Map(); let moved = 0, gap = 0
    const at = e => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
    el.addEventListener('wheel', e => { e.preventDefault(); if (this.scene) this.zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0016)), ...at(e)) }, { passive: false })
    el.addEventListener('pointerdown', e => { el.setPointerCapture(e.pointerId); pts.set(e.pointerId, at(e)); if (pts.size === 1) moved = 0; gap = 0; e.preventDefault(); el.focus() })
    el.addEventListener('pointermove', e => {
      if (!this.scene) return
      const p = at(e), q = pts.get(e.pointerId)
      if (this.onmove) { const V = this.views()[this.viewAt(...p)], w = this.world(...p, V), o = V.space.origin; this.onmove([w[0] + o[0], w[1] + o[1]]) }
      if (q) {
        const dx = p[0] - q[0], dy = p[1] - q[1]; moved += Math.abs(dx) + Math.abs(dy)
        pts.set(e.pointerId, p)
        if (moved > 4) { this.cx -= dx / this.scale / pts.size; this.cy += dy / this.scale / pts.size; this.draw() }
        if (pts.size === 2) { const [a, b] = [...pts.values()], g = Math.hypot(a[0] - b[0], a[1] - b[1]); if (gap) this.zoom(g / gap, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); gap = g }
      } else if (this.tools.tool) this.tools.move(p)
    })
    const up = e => {
      if (!pts.delete(e.pointerId) || !this.scene || e.type === 'pointercancel' || moved > 4) return
      const p = at(e)
      if (this.tools.tool) this.tools.click(p); else { const V = this.views()[this.viewAt(...p)]; this.select(this.pick(...p), V.space === this.scene.head.spaces[0] ? this.world(...p, V) : null) }
      this.draw()
    }
    el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  // at: the clicked point in model space, if it was a click on model geometry.
  select(id, at) { this.sel = id; this.selPos = null; this.wall = null; this.onselect?.(id, at); this.draw() }
}
