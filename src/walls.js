// Finds shear walls in a converted drawing: each "SW10" label, the outline it names, the dimensions
// measured on that outline, and the bar text in the schedule table under the label.
// Bar text is passed on exactly as drawn. Nothing is calculated from it.
const NAME = /^SW[\s-]?\d+[A-Z]?$/i
const BAR = /\b\d+\s*nos\b|(?:^|[^A-Z])(?:T|Y|H|Ø|TOR)\s?-?\d{1,2}(?!\d)|\d\s?(?:Ø|TOR)\b/i
const GRADE = /\bM\s?-?\d{2}\b/i

const area = P => Math.abs(P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1] }, 0)) / 2
export function inside(P, x, y) {
  let r = false
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [a, b] = P[i], [c, d] = P[j]
    if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) r = !r
  }
  return r
}
export function toEdge(P, x, y) {
  let best = Infinity
  P.forEach(([a, b], i) => {
    const [c, d] = P[(i + 1) % P.length], dx = c - a, dy = d - b, L = dx * dx + dy * dy
    const t = L ? Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / L)) : 0
    best = Math.min(best, Math.hypot(a + dx * t - x, b + dy * t - y))
  })
  return best
}

// Closed polylines of model space, by layer.
function outlines({ head, pos, owner }) {
  const chains = new Map()
  for (const g of head.spaces[0].groups) if (g.kind === 'line') for (let i = 0; i < g.count / 2; i++) {
    const e = owner[g.own + i]
    if (!/POLYLINE/.test(head.ents[e].t)) continue
    if (!chains.has(e)) chains.set(e, [])
    chains.get(e).push(g.first + 2 * i)
  }
  const layers = new Map(), open = [], at = v => [pos[2 * v], pos[2 * v + 1]]
  const near = (a, b, tol) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol
  const add = (l, pts, ents) => {
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1])
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], tol = (box[2] - box[0] + box[3] - box[1]) * 0.002
    if (!layers.has(l)) layers.set(l, [])
    // The same outline is often drawn twice, one on top of the other.
    if (!layers.get(l).some(o => o.box.every((v, i) => Math.abs(v - box[i]) < tol))) layers.get(l).push({ ents, pts, box })
  }
  for (const [ent, vs] of chains) {
    if (vs.length < 3 || vs.some((v, i) => i && !near(at(vs[i - 1] + 1), at(v), 0))) continue // dashed or broken
    const pts = vs.map(at), end = at(vs.at(-1) + 1), l = head.ents[ent].l, tol = (head.ents[ent].len || 0) * 1e-3
    if (near(pts[0], end, tol)) { if (pts.length > 3) add(l, pts, [ent]) } else open.push({ l, ent, pts: [...pts, end], tol })
  }
  // Two open polylines that meet at both ends make one outline.
  open.forEach((a, i) => {
    for (const b of open.slice(i + 1)) {
      if (a.l !== b.l) continue
      const [p, q, r, s] = [a.pts[0], a.pts.at(-1), b.pts[0], b.pts.at(-1)]
      if (near(q, r, a.tol) && near(s, p, a.tol)) add(a.l, [...a.pts, ...b.pts.slice(1, -1)], [a.ent, b.ent])
      else if (near(q, s, a.tol) && near(r, p, a.tol)) add(a.l, [...a.pts, ...b.pts.slice(1, -1).reverse()], [a.ent, b.ent])
    }
  })
  return layers
}

// One outline per label: closest pairs first, then trade outlines while that shortens the total distance.
function pair(labels, loops) {
  const all = []
  for (const t of labels) for (const o of loops) all.push([inside(o.pts, t.x, t.y) ? 0 : toEdge(o.pts, t.x, t.y), t, o])
  all.sort((a, b) => a[0] - b[0])
  const out = new Map(), used = new Set()
  for (const [d, t, o] of all) if (!out.has(t) && !used.has(o)) { out.set(t, { o, d }); used.add(o) }
  const far = new Map(all.map(([d, t, o]) => [t, new Map()])); for (const [d, t, o] of all) far.get(t).set(o, d)
  for (let again = true, n = 0; again && n < 50; n++) {
    again = false
    for (const [t, a] of out) {
      for (const o of loops) if (!used.has(o) && far.get(t).get(o) < a.d) { used.delete(a.o); used.add(o); a.o = o; a.d = far.get(t).get(o); again = true }
      for (const [u, b] of out) {
        const d = far.get(t).get(b.o), e = far.get(u).get(a.o)
        if (d + e < a.d + b.d - 1e-6) { [a.o, b.o] = [b.o, a.o]; a.d = d; b.d = e; again = true }
      }
    }
  }
  return out
}

// Left and right end of the ruled line under each label: the width of its schedule table.
function tables({ head, pos }, labels) {
  const out = new Map()
  for (const g of head.spaces[0].groups) if (g.kind === 'line') for (let v = g.first; v < g.first + g.count; v += 2) {
    const x0 = Math.min(pos[2 * v], pos[2 * v + 2]), x1 = Math.max(pos[2 * v], pos[2 * v + 2]), y = pos[2 * v + 1]
    for (const t of labels) {
      const dy = t.y - y
      if (x1 - x0 < 20 * t.h || Math.abs(pos[2 * v + 3] - y) > t.h * 0.05 || x0 > t.x || x1 < t.x || dy < 0 || dy > 20 * t.h) continue
      if (!(out.get(t)?.dy <= dy)) out.set(t, { x0, x1, dy })
    }
  }
  return out
}

export function findWalls(scene) {
  const { head } = scene, texts = head.spaces[0].texts
  const labels = texts.filter(t => NAME.test(t.s.trim()))
  if (!labels.length) return []

  // The wall layer is the one whose outlines pair up best with the labels. Names differ in every office.
  let best = null
  for (const loops of outlines(scene).values()) {
    const real = loops.filter(o => labels.filter(t => inside(o.pts, t.x, t.y)).length < 2) // not a sheet frame
    if (real.length < labels.length * 0.6) continue
    const pairs = pair(labels, real), d = [...pairs.values()].map(p => p.d).sort((a, b) => a - b)
    const score = d[d.length >> 1] * (labels.length / pairs.size) ** 2
    if (!best || score < best.score) best = { score, pairs, far: Math.max(d[d.length >> 1] * 5, labels[0].h * 20) }
  }

  const byEnt = new Map()
  for (const t of texts) { if (!byEnt.has(t.e)) byEnt.set(t.e, []); byEnt.get(t.e).push(t.s) }
  const dims = head.ents.flatMap((e, i) => e.p ? [{ ent: i, value: e.dim, text: (byEnt.get(i) ?? []).join(' ').trim(), p: e.p, raw: e.raw }] : [])

  const walls = labels.map(t => {
    const hit = best?.pairs.get(t), o = hit && hit.d <= best.far ? hit.o : null
    const w = { name: t.s.trim().toUpperCase().replace(/[\s-]/g, ''), label: t, ents: new Set([t.e]), dims: [], bars: [], grade: '' }
    if (!o) return w
    for (const e of o.ents) w.ents.add(e)
    w.pts = o.pts; w.box = o.box
    // Some dimensions are snapped to the cover line, just inside the outline.
    const tol = Math.max(o.box[2] - o.box[0], o.box[3] - o.box[1]) * 0.02
    w.dims = dims.filter(({ p }) => toEdge(o.pts, p[0], p[1]) <= tol && toEdge(o.pts, p[2], p[3]) <= tol)
    for (const d of w.dims) w.ents.add(d.ent)
    // Schedules are often drawn enlarged, with dimensions that give the true size.
    const k = w.dims.filter(d => d.raw > 0 && d.value > 0).map(d => d.value / d.raw).sort((a, b) => a - b)
    w.scale = k[k.length >> 1]
    return w
  })
  // A wall without usable dimensions takes the scale of the others; if there are none either, 1 with a warning.
  const scales = walls.map(w => w.scale).filter(Boolean).sort((a, b) => a - b), usual = scales[scales.length >> 1]
  for (const w of walls) if (w.pts) {
    const o = w.pts, b = w.box
    w.sure = !!w.scale; w.scale ??= usual ?? 1
    w.size = [(b[2] - b[0]) * w.scale, (b[3] - b[1]) * w.scale]
    w.perimeter = w.scale * o.reduce((s, p, i) => { const q = o[(i + 1) % o.length]; return s + Math.hypot(p[0] - q[0], p[1] - q[1]) }, 0)
    w.area = area(o) * w.scale ** 2
  }

  // A schedule table hangs below its label. Its ruled width keeps out the rows of the table next to it.
  const table = tables(scene, labels)
  for (const t of texts) {
    const s = t.s.trim(), bar = BAR.test(s)
    if (!bar && !(GRADE.test(s) && /conc|grade/i.test(s))) continue
    let own = null
    for (const w of walls) {
      const { x, y, h } = w.label, dy = y - t.y, box = table.get(w.label)
      if (box && t.x >= box.x0 && t.x <= box.x1 && dy > 0 && dy < 20 * h && (!own || y < own.label.y)) own = w
    }
    if (!own) continue
    own.ents.add(t.e)
    if (bar) own.bars.push(s); else own.grade = s.replace(/^\(|\)$/g, '')
  }
  for (const w of walls) w.bars = [...new Set(w.bars)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  return walls
}

// The wall whose label was clicked (a table line may run right beside it), then the wall the object
// belongs to, then the smallest wall around the point (a click on its hatch).
export const wallAt = (walls, ent, x, y) => walls.find(({ label: t }) => {
  const w = t.s.length * t.h * 0.85, dx = x - t.x + w * t.a / 2, dy = y - t.y + [0, 0, 0.5, 1][t.v] * t.h
  return !t.r && dx > 0 && dx < w && dy > 0 && dy < t.h
}) ?? walls.find(w => w.ents.has(ent)) ??
  walls.filter(w => w.pts && inside(w.pts, x, y)).sort((a, b) => a.area - b.area)[0] ?? null
