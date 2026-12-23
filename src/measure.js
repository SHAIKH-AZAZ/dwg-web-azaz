import { MODES } from './snap.js'
// The measuring tools. Every measurement keeps its points in the units of the view it was made in,
// so one made through a sheet's viewport reads in real size.
const POINTS = { distance: 2, calibrate: 2, angle: 3, area: Infinity, coordinates: 1, laser: 1, spread: Infinity, adjacent: Infinity, bars: 2, pdf: 2 }
const OUTLINE = /^(area|spread|adjacent)$/
export const HINTS = {
  distance: 'Click two points', angle: 'Click a point, the corner, then a second point', area: 'Click the corners, then the first one again to finish',
  coordinates: 'Click a point', laser: 'Click between lines to get the clear width and height', calibrate: 'Click two points a known distance apart',
  spread: 'Click the corners of the slab, then the first one again to fill it with bars', bars: 'Click the bar to repeat, then a line that runs across it',
  adjacent: 'Click the corners of the slab, then the first one again to find the beams and columns beside it', pdf: 'Click two opposite corners of the area to save'
}
export const COLORS = { X: '#ff9a1f', Y: '#4cc9f0', beam: '#5b9dff', column: '#59d185' }
const HOT = '#ff9a1f', FONT = '600 13px system-ui, sans-serif', INK = '#1b1f24', SELECTED = '#5cc8ff'
const length = P => P.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - P[i][0], p[1] - P[i][1]), 0)

export function areaOf(P) { return Math.abs(P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0)) / 2 }
export function angleOf([a, b, c]) {
  const d = Math.abs(Math.atan2(a[1] - b[1], a[0] - b[0]) - Math.atan2(c[1] - b[1], c[0] - b[0])) * 180 / Math.PI
  return d > 180 ? 360 - d : d
}

export class Measure {
  constructor(v) { this.v = v; this.tool = null; this.digits = 0; this.unit = ''; this.reset() }
  reset(factors = {}) { this.list = []; this.live = this.hover = this.sel = null; this.boxes = []; this.factors = factors }
  start(tool) { this.tool = tool; this.live = this.hover = this.v.track = null; this.v.draw() }
  cancel() { const had = !!this.live; this.live = null; this.v.draw(); return had }
  remove() {
    const m = this.sel ?? this.list.at(-1)
    this.list = this.list.filter(o => o !== m); this.pick(null)
  }
  clear() { this.list = []; this.live = null; this.pick(null) }
  pick(m) { this.sel = m; this.onselect?.(m); this.v.draw() }
  at() { return this.v.scene.head.spaces.indexOf(this.v.space) }
  // Calibration belongs to the space that was measured: 0 is the model, also when seen through a sheet.
  key(m) { return m.view ? 0 : m.space }
  factor(m) { return this.factors[this.key(m)] ?? 1 }

  move(p) {
    if (this.tool === 'laser') { this.hover = null; return }
    if (this.tool === 'bars') { const view = this.live?.view ?? this.v.viewAt(...p); this.hover = { view, line: this.v.line(...p, view) } }
    else this.hover = this.v.snap(...p, this.tool === 'pdf' ? 0 : this.live?.view, this.live?.pts.at(-1))
    this.v.draw()
  }
  click(p) {
    const hit = !this.live && this.boxes.find(({ x, y, w, h }) => p[0] >= x && p[0] <= x + w && p[1] >= y && p[1] <= y + h)
    if (hit) return this.pick(hit.m)
    if (this.sel) this.pick(null)
    if (this.tool === 'bars') {
      const view = this.live?.view ?? this.v.viewAt(...p), line = this.v.line(...p, view)
      if (!line) return
      const m = this.live ??= { tool: 'bars', view, space: this.at(), pts: [] }
      m.pts.push(line)
      if (m.pts.length === 2) this.finish(); else this.v.draw()
      return
    }
    if (this.tool === 'laser') {
      const view = this.v.viewAt(...p), rays = this.v.rays(...p, view)
      if (rays.length) this.list.push({ tool: 'laser', view, space: this.at(), rays })
      return this.v.draw()
    }
    const s = this.v.snap(...p, this.tool === 'pdf' ? 0 : this.live?.view, this.live?.pts.at(-1))
    const m = this.live ??= { tool: this.tool, view: s.view, space: this.at(), pts: [] }
    const V = this.v.views()[m.view], q = this.v.screen(...s.p, V), close = o => { const [x, y] = this.v.screen(...o, V); return Math.hypot(x - q[0], y - q[1]) < 8 }
    if (OUTLINE.test(m.tool) && m.pts.length > 2 && (close(m.pts[0]) || close(m.pts.at(-1)))) return this.finish()
    if (m.pts.length && close(m.pts.at(-1))) return
    m.pts.push(s.p)
    if (m.pts.length === POINTS[m.tool]) this.finish(); else this.v.draw()
  }
  finish() {
    const m = this.live
    if (!m || m.pts.length < (OUTLINE.test(m.tool) ? 3 : POINTS[m.tool])) return
    this.live = null
    if (m.tool === 'calibrate') this.oncalibrate?.(length(m.pts), this.key(m)); else if (m.tool === 'pdf') this.onpdf?.(m.pts)
    else { this.list.push(m); if (/^(spread|adjacent|bars)$/.test(m.tool)) this.pick(m) }
    this.v.draw()
  }

  num(n) { return n.toLocaleString('en-IN', { maximumFractionDigits: this.digits, minimumFractionDigits: this.digits }) }
  size(n, m) { return this.num(n * this.factor(m)) + (this.unit && ' ' + this.unit) }
  // The labels of a measurement: [text, point].
  labels(m) {
    const P = m.pts, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    if (m.tool === 'laser') return m.rays.map(([a, b], i) => [this.size(length([a, b]), m), [a[0] + (b[0] - a[0]) * (i ? 0.5 : 0.3), a[1] + (b[1] - a[1]) * (i ? 0.3 : 0.5)]])
    if (m.tool === 'coordinates') { const o = this.v.views()[m.view].space.origin; return [[`X ${this.num(P[0][0] + o[0])}  Y ${this.num(P[0][1] + o[1])}`, P[0]]] }
    if (m.tool === 'angle') return P.length < 3 ? [] : [[angleOf(P).toFixed(Math.max(1, this.digits)) + '°', P[1]]]
    if (m.sets) { const P0 = m.sets.flatMap(s => s.segments), c = P0[P0.length >> 1]; return c ? [[`${P0.length} bars`, mid(...c)]] : [] }
    if (m.members) return m.members.map((q, i) => [String(i + 1), mid(q.bounds.slice(0, 2), q.bounds.slice(2))])
    if (m.tool === 'pdf' || m.tool === 'bars') return []
    if (OUTLINE.test(m.tool)) {
      if (P.length < 3) return []
      const a = areaOf(P) * this.factor(m) ** 2, per = { mm: 1e6, cm: 1e4, m: 1 }[this.unit]
      const text = per ? (a / per).toLocaleString('en-IN', { maximumFractionDigits: 3 }) + ' m²' : this.num(a) + (this.unit && ` ${this.unit}²`)
      return [[`${text}   perimeter ${this.size(length([...P, P[0]]), m)}`, P.reduce((s, p) => [s[0] + p[0] / P.length, s[1] + p[1] / P.length], [0, 0])]]
    }
    return P.length < 2 ? [] : [[this.size(length(P), m), mid(...P)]]
  }
  paint(x) {
    const V = this.v.views(), now = this.at(); this.boxes = []
    for (const m of this.list) if (m.space === now) this.one(x, m, V[m.view])
    if (this.live) this.one(x, { ...this.live, pts: this.hover?.p ? [...this.live.pts, this.hover.p] : this.live.pts, open: true }, V[this.live.view])
    if (this.tool === 'bars' && this.hover?.line) this.one(x, { tool: 'bars', pts: [this.hover.line], open: true }, V[this.hover.view])
    if (this.tool && this.hover?.kind) this.marker(x, this.hover, V[this.hover.view])
  }
  one(x, m, V) {
    const at = p => this.v.screen(...p, V), color = m === this.sel ? SELECTED : HOT
    x.lineWidth = 1.5
    for (const s of m.sets ?? []) { x.strokeStyle = COLORS[s.name]; x.beginPath(); for (const [a, b] of s.segments) { x.moveTo(...at(a)); x.lineTo(...at(b)) } x.stroke() }
    for (const q of m.members ?? []) {
      x.strokeStyle = x.fillStyle = COLORS[q.kind]; x.beginPath()
      for (const P of q.outlines) { P.forEach((p, i) => { x[i ? 'lineTo' : 'moveTo'](...at(p)) }); x.closePath() }
      x.globalAlpha = 0.45; x.fill(); x.globalAlpha = 1; x.stroke()
    }
    x.strokeStyle = x.fillStyle = color
    const pdf = m.tool === 'pdf' && m.pts.length > 1 && m.pts
    for (const P of m.rays ?? (m.tool === 'bars' ? m.pts : pdf ? [[pdf[0], [pdf[1][0], pdf[0][1]], pdf[1], [pdf[0][0], pdf[1][1]]]] : [m.pts])) {
      x.beginPath(); P.forEach((p, i) => { x[i ? 'lineTo' : 'moveTo'](...at(p)) })
      if ((OUTLINE.test(m.tool) || pdf) && P.length > 2) { x.closePath(); x.globalAlpha = m.sets || m.members ? 0.06 : 0.18; x.fill(); x.globalAlpha = 1 }
      x.stroke()
      for (const p of P) { x.beginPath(); x.arc(...at(p), 2.5, 0, 7); x.fill() }
    }
    if (m.tool === 'angle' && m.pts.length > 2) {
      const [a, b, c] = m.pts.map(at), s = Math.atan2(a[1] - b[1], a[0] - b[0]), e = Math.atan2(c[1] - b[1], c[0] - b[0])
      x.beginPath(); x.arc(...b, 26, s, e, ((e - s) % 6.283185307 + 6.283185307) % 6.283185307 > Math.PI); x.stroke()
    }
    x.font = FONT; x.textAlign = 'center'; x.textBaseline = 'middle'
    for (const [s, p] of this.labels(m)) {
      const [px, py] = at(p), w = x.measureText(s).width + 14, dy = m.tool === 'angle' || m.tool === 'coordinates' ? -24 : 0
      const b = { m, x: px - w / 2, y: py + dy - 11, w, h: 22 }
      x.fillStyle = color; x.fillRect(b.x, b.y, w, 22); x.fillStyle = INK; x.fillText(s, px, py + dy + 1)
      if (!m.open) this.boxes.push(b)
    }
  }
  marker(x, { p, kind, guide }, V) {
    const T = this.v.track
    x.strokeStyle = HOT; x.lineWidth = 1
    for (const { end } of T?.ends ?? []) { const [a, b] = this.v.screen(...end, V); x.beginPath(); x.moveTo(a - 4, b); x.lineTo(a + 4, b); x.moveTo(a, b - 4); x.lineTo(a, b + 4); x.stroke() }
    if (guide) { x.setLineDash([5, 5]); x.beginPath(); guide.forEach((q, i) => { x[i ? 'lineTo' : 'moveTo'](...this.v.screen(...q, V)) }); x.stroke(); x.setLineDash([]) }
    if (kind === 'parallel' && T?.line) { x.beginPath(); x.moveTo(...this.v.screen(...T.line.a, V)); x.lineTo(...this.v.screen(...T.line.b, V)); x.stroke() }
    const [a, b] = this.v.screen(...p, V); x.strokeStyle = HOT; x.lineWidth = 2; x.beginPath()
    if (kind === 'end') x.rect(a - 5, b - 5, 10, 10)
    else if (kind === 'middle') { x.moveTo(a, b - 6); x.lineTo(a + 6, b + 5); x.lineTo(a - 6, b + 5); x.closePath() }
    else if (kind === 'cross' || kind === 'apparent') { x.moveTo(a - 5, b - 5); x.lineTo(a + 5, b + 5); x.moveTo(a + 5, b - 5); x.lineTo(a - 5, b + 5) }
    else if (kind === 'centre') { x.arc(a, b, 7, 0, 7); x.moveTo(a - 3, b); x.lineTo(a + 3, b); x.moveTo(a, b - 3); x.lineTo(a, b + 3) }
    else if (kind === 'quadrant') { x.moveTo(a, b - 7); x.lineTo(a + 7, b); x.lineTo(a, b + 7); x.lineTo(a - 7, b); x.closePath() }
    else if (kind === 'perpendicular') { x.moveTo(a - 6, b - 6); x.lineTo(a - 6, b + 6); x.lineTo(a + 6, b + 6); x.moveTo(a - 6, b); x.lineTo(a, b); x.lineTo(a, b + 6) }
    else if (kind === 'tangent') { x.arc(a, b + 1, 5, 0, 7); x.moveTo(a - 7, b - 5); x.lineTo(a + 7, b - 5) }
    else if (kind === 'node') { x.arc(a, b, 6, 0, 7); x.moveTo(a - 4, b - 4); x.lineTo(a + 4, b + 4); x.moveTo(a + 4, b - 4); x.lineTo(a - 4, b + 4) }
    else if (kind === 'insertion') { x.rect(a - 6, b - 6, 7, 7); x.rect(a - 1, b - 1, 7, 7) }
    else if (kind === 'geometric') { for (let i = 0; i < 5; i++) x.lineTo(a + 7 * Math.sin(i * 1.2566), b - 7 * Math.cos(i * 1.2566)); x.closePath() }
    else if (kind === 'parallel') { x.moveTo(a - 6, b + 5); x.lineTo(a + 2, b - 6); x.moveTo(a - 1, b + 5); x.lineTo(a + 7, b - 6) }
    else x.arc(a, b, 4, 0, 7)
    x.stroke()
    x.font = FONT; x.textAlign = 'left'; x.textBaseline = 'middle'
    const name = MODES[kind], w = x.measureText(name).width + 10
    x.fillStyle = INK; x.fillRect(a + 13, b + 11, w, 20); x.fillStyle = HOT; x.fillText(name, a + 18, b + 22)
  }
}
