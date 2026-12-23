// Object snap: the exact point meant by a click near it. Works like AutoCAD's, on the flattened 2D drawing.
import { intersections, projectToEdge } from './cadcraft/snapping.js'

export const MODES = {
  end: 'Endpoint', middle: 'Midpoint', cross: 'Intersection', apparent: 'Apparent intersection', extension: 'Extension',
  geometric: 'Geometric centre', centre: 'Centre', tangent: 'Tangent', quadrant: 'Quadrant',
  perpendicular: 'Perpendicular', node: 'Node', edge: 'Nearest', parallel: 'Parallel', insertion: 'Insertion'
}
export const DEFAULTS = ['end', 'middle', 'cross', 'apparent', 'centre', 'edge']
// When several points are in reach the lowest number wins, then the closest.
const RANK = { centre: 0, end: 1, node: 1, cross: 2, quadrant: 3, perpendicular: 3, tangent: 3, middle: 4, insertion: 5, geometric: 5 }
const REACH = 10, NEAR = 6, REST = 200 // px, px, and ms to rest on something before its extension or parallel is offered
const TAU = Math.PI * 2, far = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1])
const on = (arc, angle) => { const k = (((angle - arc.start) * Math.sign(arc.sweep)) % TAU + TAU) % TAU; return k <= Math.abs(arc.sweep) + 1e-9 || k > TAU - 1e-9 }
const at = (arc, angle) => [arc.center[0] + arc.radius * Math.cos(angle), arc.center[1] + arc.radius * Math.sin(angle)]
// Where two endless lines [point, direction] meet.
function meet([p, u], [q, w]) {
  const D = u[0] * w[1] - u[1] * w[0]
  if (Math.abs(D) < 1e-6 * Math.hypot(...u) * Math.hypot(...w)) return null
  const t = ((q[0] - p[0]) * w[1] - (q[1] - p[1]) * w[0]) / D
  return [p[0] + u[0] * t, p[1] + u[1] * t]
}

// Centres of area of the closed polylines in a space: [x, y, layer].
export function centroids({ pos, owner, head }, space) {
  const out = []
  let P = [], ent = -1
  const add = (a, b, e, l) => {
    if (e !== ent || !P.length || a[0] !== P.at(-1)[0] || a[1] !== P.at(-1)[1]) P = [a]
    ent = e; P.push(b)
    if (P.length < 4 || far(P[0], b) > 1e-6 * Math.max(1, Math.abs(b[0]), Math.abs(b[1]))) return
    let A = 0, x = 0, y = 0
    for (let i = 1; i < P.length; i++) {
      const [p, q, r, s] = [P[i - 1][0] - a[0], P[i - 1][1] - a[1], P[i][0] - a[0], P[i][1] - a[1]], k = p * s - r * q
      A += k; x += (p + r) * k; y += (q + s) * k
    }
    if (A) out.push([a[0] + x / 3 / A, a[1] + y / 3 / A, l])
    P = []
  }
  const closed = e => /POLYLINE|INSERT/.test(head.ents[e].t)
  for (const g of space.groups) if (g.kind === 'line') for (let i = 0; i < g.count / 2; i++) {
    const e = owner[g.own + i], k = 2 * g.first + 4 * i
    if (closed(e)) add([pos[k], pos[k + 1]], [pos[k + 2], pos[k + 3]], e, g.layer)
  }
  P = []
  for (const [a, b, c, d, e, l] of space.spans ?? []) if (closed(e)) add([a, b], [c, d], e, l)
  return out
}

// from: the previous point of the measurement, for perpendicular, tangent and parallel.
export function snap(v, sx, sy, view, from = null, now = performance.now()) {
  const V = v.views()[view], w = v.world(sx, sy, V), [x, y] = w, r = REACH / V.scale, modes = v.snaps ?? new Set(DEFAULTS)
  if (v.snapOff) return { p: w, kind: null, view }
  const lines = [], arcs = []
  let best = null, edge = null, over = null, de = NEAR / V.scale
  const tryAt = (kind, p) => {
    if (!modes.has(kind)) return
    const d = far(p, w)
    if (d <= r && (!best || RANK[kind] < RANK[best.kind] || (RANK[kind] === RANK[best.kind] && d < best.d))) best = { kind, p, d }
  }
  const touch = item => {
    const p = projectToEdge(w, item).slice(0, 2), off = far(p, w)
    if (off > r) return false
    if (off < de) { de = off; edge = p; over = item }
    return true
  }
  for (const [a, b, c, d, t] of v.lines(V, false, [x - r, y - r, x + r, y + r])) {
    if (Math.min(a, c) > x + r || Math.max(a, c) < x - r || Math.min(b, d) > y + r || Math.max(b, d) < y - r) continue
    if (t === 'POINT') { tryAt('node', [a, b]); continue }
    const item = { a: [a, b], b: [c, d] }
    if (!touch(item)) continue
    item.curve = t === 'ELLIPSE' || t === 'SPLINE' // drawn as many short lines, whose ends mean nothing
    if (lines.length < 60) lines.push(item)
    if (item.curve) continue
    tryAt('end', item.a); tryAt('end', item.b)
    if (/LINE|INSERT/.test(t)) tryAt('middle', [(a + c) / 2, (b + d) / 2])
    if (from && (a !== c || b !== d)) { const k = ((from[0] - a) * (c - a) + (from[1] - b) * (d - b)) / ((c - a) ** 2 + (d - b) ** 2); tryAt('perpendicular', [a + k * (c - a), b + k * (d - b)]) }
  }
  for (const [cx, cy, radius, start, sweep, , l] of V.space.arcs ?? []) {
    const d = Math.hypot(x - cx, y - cy)
    if (d > radius + r || !v.shown(V, l)) continue
    if (d <= radius) tryAt('centre', [cx, cy])
    if (d < radius - r) continue
    const arc = { center: [cx, cy], radius, start, sweep }
    arc.a = at(arc, start); arc.b = at(arc, start + sweep)
    if (!touch(arc)) continue
    if (arcs.length < 60) arcs.push(arc)
    if (Math.abs(sweep) < TAU - 1e-6) { tryAt('end', arc.a); tryAt('end', arc.b); tryAt('middle', at(arc, start + sweep / 2)) }
    const spots = (kind, angles) => { for (const a of angles) if (on(arc, a)) tryAt(kind, at(arc, a)) }
    spots('quadrant', [0, TAU / 4, TAU / 2, TAU * 3 / 4])
    if (from) {
      const D = far(from, arc.center), a = Math.atan2(from[1] - cy, from[0] - cx)
      if (D > 0) spots('perpendicular', [a, a + Math.PI])
      if (D > radius) spots('tangent', [a + Math.acos(radius / D), a - Math.acos(radius / D)])
    }
  }
  // The drawing is flat here, so lines that only appear to cross and lines that do are the same thing.
  if (modes.has('cross') || modes.has('apparent')) {
    const all = [...lines, ...arcs], kind = modes.has('cross') ? 'cross' : 'apparent'
    all.forEach((a, i) => { for (const b of all.slice(i + 1)) for (const p of intersections(a, b)) {
      const d = far(p, w)
      if (d <= r && (!best || RANK.cross < RANK[best.kind] || (RANK[best.kind] === RANK.cross && d < best.d))) best = { kind, p: p.slice(0, 2), d }
    } })
  }
  if (modes.has('insertion')) {
    for (const t of V.space.texts) if (Math.abs(t.x - x) <= r && Math.abs(t.y - y) <= r && v.shown(V, t.l)) tryAt('insertion', [t.x, t.y])
    for (const [a, b, l] of V.space.inserts ?? []) if (Math.abs(a - x) <= r && Math.abs(b - y) <= r && v.shown(V, l)) tryAt('insertion', [a, b])
  }
  if (modes.has('geometric')) for (const [a, b, l] of V.space.centroids ??= centroids(v.scene, V.space)) if (Math.abs(a - x) <= r && Math.abs(b - y) <= r && v.shown(V, l)) tryAt('geometric', [a, b])

  // Resting on an end or a line remembers it, so that its extension or parallel can be followed later.
  const T = v.track?.view === view && v.track.space === v.space ? v.track : v.track = { view, space: v.space, ends: [], line: null }
  const hover = best?.kind === 'end' ? { end: best.p, items: [...lines, ...arcs].filter(i => !i.curve && (far(i.a, best.p) < r * 1e-3 || far(i.b, best.p) < r * 1e-3)) } : over && !over.curve ? { line: over } : null
  const key = hover && JSON.stringify(hover.end ?? [over.a, over.b])
  if (T.key && now - T.since >= REST) {
    const { end, items, line } = T.hover
    if (end && modes.has('extension') && !T.ends.some(e => far(e.end, end) < r * 1e-3)) T.ends = [...T.ends.slice(-3), { end, items }]
    if (line && !line.center && modes.has('parallel')) T.line = line
  }
  if (T.key !== key) Object.assign(T, { key, hover, since: now })
  if (best) return { p: best.p, kind: best.kind, view }

  const guides = [] // [kind, start, direction]
  let round = null
  if (modes.has('extension')) for (const { end, items } of T.ends) for (const i of items) {
    if (i.center) {
      const p = at(i, Math.atan2(y - i.center[1], x - i.center[0]))
      if (far(p, w) <= NEAR / V.scale && !on(i, Math.atan2(y - i.center[1], x - i.center[0]))) round = { p, kind: 'extension', view, guide: [end, p] }
      continue
    }
    const o = far(i.a, end) < far(i.b, end) ? i.b : i.a, u = [end[0] - o[0], end[1] - o[1]]
    if (u[0] * (x - end[0]) + u[1] * (y - end[1]) > 0) guides.push(['extension', end, u])
  }
  if (from && modes.has('parallel') && T.line) guides.push(['parallel', from, [T.line.b[0] - T.line.a[0], T.line.b[1] - T.line.a[1]]])
  const close = guides.filter(([, p, u]) => Math.abs((x - p[0]) * u[1] - (y - p[1]) * u[0]) / Math.hypot(...u) <= NEAR / V.scale)
  // Where a guide meets another guide or a drawn line.
  for (const [i, g] of close.entries()) {
    const p = [...close.slice(i + 1).map(h => meet(g.slice(1), h.slice(1))), ...lines.map(l => intersections({ a: g[1], b: [g[1][0] + g[2][0] * 1e6 / Math.hypot(...g[2]) / V.scale, g[1][1] + g[2][1] * 1e6 / Math.hypot(...g[2]) / V.scale] }, l)[0])].find(p => p && far(p, w) <= r)
    if (p) return { p: p.slice(0, 2), kind: g[0], view, guide: [g[1], p] }
  }
  if (close.length) {
    const [kind, p, u] = close[0], k = ((x - p[0]) * u[0] + (y - p[1]) * u[1]) / (u[0] ** 2 + u[1] ** 2), q = [p[0] + u[0] * k, p[1] + u[1] * k]
    return { p: q, kind, view, guide: [p, q] }
  }
  if (round) return round
  return edge && modes.has('edge') ? { p: edge, kind: 'edge', view } : { p: w, kind: null, view }
}
