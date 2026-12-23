// The measuring tools. Every measurement keeps its points in the units of the view it was made in,
// so one made through a sheet's viewport reads in real size.
const POINTS = { distance: 2, calibrate: 2, angle: 3, area: Infinity, coordinates: 1, laser: 1 }
export const HINTS = {
  distance: 'Click two points', angle: 'Click a point, the corner, then a second point', area: 'Click the corners, then the first one again to finish',
  coordinates: 'Click a point', laser: 'Click between lines to get the clear width and height', calibrate: 'Click two points a known distance apart'
}
const HOT = '#ff9a1f', INK = '#1b1f24', SELECTED = '#5cc8ff'
const length = P => P.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - P[i][0], p[1] - P[i][1]), 0)

export function areaOf(P) { return Math.abs(P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0)) / 2 }
export function angleOf([a, b, c]) {
  const d = Math.abs(Math.atan2(a[1] - b[1], a[0] - b[0]) - Math.atan2(c[1] - b[1], c[0] - b[0])) * 180 / Math.PI
  return d > 180 ? 360 - d : d
}

export class Measure {
  constructor(v) { this.v = v; this.tool = null; this.digits = 0; this.unit = ''; this.reset() }
  reset(factors = {}) { this.list = []; this.live = this.hover = this.sel = null; this.boxes = []; this.factors = factors }
  start(tool) { this.tool = tool; this.live = this.hover = null; this.v.draw() }
  cancel() { const had = !!this.live; this.live = null; this.v.draw(); return had }
  remove() {
    const m = this.sel ?? this.list.at(-1)
    this.list = this.list.filter(o => o !== m); this.sel = null; this.v.draw()
  }
  clear() { this.list = []; this.sel = this.live = null; this.v.draw() }
  at() { return this.v.scene.head.spaces.indexOf(this.v.space) }
  // Calibration belongs to the space that was measured: 0 is the model, also when seen through a sheet.
  key(m) { return m.view ? 0 : m.space }
  factor(m) { return this.factors[this.key(m)] ?? 1 }

  move(p) {
    if (this.tool === 'laser') { this.hover = null; return }
    this.hover = this.v.snap(...p, this.live?.view); this.v.draw()
  }
  click(p) {
    const hit = !this.live && this.boxes.find(({ x, y, w, h }) => p[0] >= x && p[0] <= x + w && p[1] >= y && p[1] <= y + h)
    if (hit) { this.sel = hit.m; return this.v.draw() }
    this.sel = null
    if (this.tool === 'laser') {
      const view = this.v.viewAt(...p), rays = this.v.rays(...p, view)
      if (rays.length) this.list.push({ tool: 'laser', view, space: this.at(), rays })
      return this.v.draw()
    }
    const s = this.v.snap(...p, this.live?.view)
    const m = this.live ??= { tool: this.tool, view: s.view, space: this.at(), pts: [] }
    const V = this.v.views()[m.view], q = this.v.screen(...s.p, V), close = o => { const [x, y] = this.v.screen(...o, V); return Math.hypot(x - q[0], y - q[1]) < 8 }
    if (m.tool === 'area' && m.pts.length > 2 && (close(m.pts[0]) || close(m.pts.at(-1)))) return this.finish()
    if (m.pts.length && close(m.pts.at(-1))) return
    m.pts.push(s.p)
    if (m.pts.length === POINTS[m.tool]) this.finish(); else this.v.draw()
  }
  finish() {
    const m = this.live
    if (!m || m.pts.length < (m.tool === 'area' ? 3 : POINTS[m.tool])) return
    this.live = null
    if (m.tool === 'calibrate') this.oncalibrate?.(length(m.pts), this.key(m)); else this.list.push(m)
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
    if (m.tool === 'area') {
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
    if (this.live) this.one(x, { ...this.live, pts: this.hover ? [...this.live.pts, this.hover.p] : this.live.pts, open: true }, V[this.live.view])
    if (this.tool && this.hover?.kind) this.marker(x, this.hover, V[this.hover.view])
  }
  one(x, m, V) {
    const at = p => this.v.screen(...p, V), color = m === this.sel ? SELECTED : HOT
    x.strokeStyle = x.fillStyle = color; x.lineWidth = 1.5
    for (const P of m.rays ?? [m.pts]) {
      x.beginPath(); P.forEach((p, i) => { x[i ? 'lineTo' : 'moveTo'](...at(p)) })
      if (m.tool === 'area' && P.length > 2) { x.closePath(); x.globalAlpha = 0.18; x.fill(); x.globalAlpha = 1 }
      x.stroke()
      for (const p of P) { x.beginPath(); x.arc(...at(p), 2.5, 0, 7); x.fill() }
    }
    if (m.tool === 'angle' && m.pts.length > 2) {
      const [a, b, c] = m.pts.map(at), s = Math.atan2(a[1] - b[1], a[0] - b[0]), e = Math.atan2(c[1] - b[1], c[0] - b[0])
      x.beginPath(); x.arc(...b, 26, s, e, ((e - s) % 6.283185307 + 6.283185307) % 6.283185307 > Math.PI); x.stroke()
    }
    x.font = '600 13px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'
    for (const [s, p] of this.labels(m)) {
      const [px, py] = at(p), w = x.measureText(s).width + 14, dy = m.tool === 'angle' || m.tool === 'coordinates' ? -24 : 0
      const b = { m, x: px - w / 2, y: py + dy - 11, w, h: 22 }
      x.fillStyle = color; x.fillRect(b.x, b.y, w, 22); x.fillStyle = INK; x.fillText(s, px, py + dy + 1)
      if (!m.open) this.boxes.push(b)
    }
  }
  marker(x, { p, kind }, V) {
    const [a, b] = this.v.screen(...p, V); x.strokeStyle = HOT; x.lineWidth = 2; x.beginPath()
    if (kind === 'end') x.rect(a - 5, b - 5, 10, 10)
    else if (kind === 'middle') { x.moveTo(a, b - 6); x.lineTo(a + 6, b + 5); x.lineTo(a - 6, b + 5); x.closePath() }
    else if (kind === 'cross') { x.moveTo(a - 5, b - 5); x.lineTo(a + 5, b + 5); x.moveTo(a + 5, b - 5); x.lineTo(a - 5, b + 5) }
    else x.arc(a, b, 4, 0, 7)
    x.stroke()
  }
}
