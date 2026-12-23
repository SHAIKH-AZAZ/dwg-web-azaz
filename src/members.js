// Beams and columns beside a slab. The search itself is cadcraft/adjacent.js; this file finds the beam
// and column layers of a drawing and hands their geometry over in the form that search expects.
import { adjacentPolygonMembers } from './cadcraft/adjacent.js'

const SKIP = /dim|\bnos?\b|num|text|size|cover|hatch|htc|fill|[_ ]ha?$|ctc|link|cross|steel|reduc|iden|hdl|reinf|sched|mark|cut|bar\b|stub|width|shed|club|terminate|gen/i
// A first guess from the layer name. The user can change it.
export function kindOf(name) {
  if (SKIP.test(name)) return ''
  return /beam|(^|[^a-z])bm|frmg/i.test(name) ? 'beam' : /(^|[^a-z])col(?!ou?r)/i.test(name) ? 'column' : ''
}

// Level with the slab or straight above or below it, at any distance: a beam that meets the slab end-on can be long.
const hits = (b, w) => (b[0] <= w[2] && b[2] >= w[0]) || (b[1] <= w[3] && b[3] >= w[1])
const boxOf = P => P.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity])

// The outline of a set of triangles: the edges used only once, joined end to end.
function loopsOf(tris) {
  const edges = new Map(), key = p => p[0] + ',' + p[1], loops = []
  for (const t of tris) t.forEach((p, i) => {
    const q = t[(i + 1) % 3], k = key(p) < key(q) ? key(p) + ';' + key(q) : key(q) + ';' + key(p)
    if (edges.has(k)) edges.set(k, null); else edges.set(k, [p, q])
  })
  const from = new Map(), left = new Set([...edges.values()].filter(Boolean))
  for (const e of left) for (const p of e) { if (!from.has(key(p))) from.set(key(p), []); from.get(key(p)).push(e) }
  for (const e of left) {
    left.delete(e)
    const loop = [e[0]]
    for (let p = e[1]; key(p) !== key(e[0]);) {
      loop.push(p)
      const n = from.get(key(p)).find(o => left.has(o))
      if (!n) break
      left.delete(n); p = key(n[0]) === key(p) ? n[1] : n[0]
    }
    if (loop.length > 3) loops.push(loop)
  }
  return loops
}

// kinds: layer index -> 'beam' or 'column'. mm: millimetres per drawing unit. near: how far (in drawing
// units) a clicked edge may be from the face of a member.
export function findMembers({ head, pos, owner }, space, pts, kinds, mm, near) {
  const opts = { minBeamWidth: 100 / mm, maxBeamWidth: 1000 / mm, tolerance: 5 / mm, edgeTolerance: Math.min(50 / mm, near) }
  const s = boxOf(pts), pad = opts.maxBeamWidth + 50 / mm, win = [s[0] - pad, s[1] - pad, s[2] + pad, s[3] + pad]
  const at = v => [pos[2 * v], pos[2 * v + 1]], point = ([x, y]) => ({ x, y }), out = [], filled = new Set()
  const outline = (P, h) => { if (P.length > 2 && hits(boxOf(P), win)) out.push({ handle: h, layer: 'columns', geometry: { type: 'lwPolyline', closed: true, vertices: P.map(p => ({ p: point(p) })) } }) }
  // Solid fills first: where a beam layer is filled, its lines are only the broken edges of the same beams.
  for (const g of space.groups) if (g.kind === 'fill' && kinds.has(g.layer)) {
    const by = new Map()
    for (let i = 0; i < g.count / 3; i++) { const e = owner[g.own + i]; if (!by.has(e)) by.set(e, []); by.get(e).push([0, 1, 2].map(k => at(g.first + 3 * i + k))) }
    for (const [e, tris] of by) {
      if (!hits(boxOf(tris.flat()), win)) continue
      // Thick bar lines and bar dots are fills too, but far too thin to be a member.
      const loops = loopsOf(tris).filter(l => { const b = boxOf(l); return Math.min(b[2] - b[0], b[3] - b[1]) >= opts.minBeamWidth - opts.tolerance })
      if (!loops.length) continue
      const beam = kinds.get(g.layer) === 'beam'
      if (beam) filled.add(g.layer)
      out.push({ handle: head.ents[e].h, layer: beam ? 'S-FRMG' : 'S-COLS2', geometry: { type: 'hatch', solid: true, loops: loops.map(l => ({ vertices: l.map(p => ({ p: point(p) })) })) } })
    }
  }
  // Lines that follow each other form a column's outline once they return to where they started.
  const walk = (kind, list) => {
    let P = []
    for (const [a, b, e] of list) {
      if (kind === 'beam') { if (hits(boxOf([a, b]), win)) out.push({ handle: head.ents[e].h, layer: 'BEAM_LN', geometry: { type: 'line', a: point(a), b: point(b) } }); continue }
      const last = P.at(-1)
      if (!last || Math.hypot(last[0] - a[0], last[1] - a[1]) > opts.tolerance * 0.1) P = [a]
      P.push(b)
      if (P.length > 3 && Math.hypot(P[0][0] - b[0], P[0][1] - b[1]) <= opts.tolerance) { outline(P.slice(0, -1), head.ents[e].h); P = [] }
    }
  }
  for (const g of space.groups) {
    const kind = kinds.get(g.layer)
    if (g.kind !== 'line' || !kind || filled.has(g.layer) || (kind === 'beam' && g.raw)) continue
    walk(kind, (function* () { for (let i = 0; i < g.count / 2; i++) yield [at(g.first + 2 * i), at(g.first + 2 * i + 1), owner[g.own + i]] })())
  }
  for (const [l, kind] of kinds) if (!filled.has(l)) walk(kind, (space.spans ?? []).filter(q => q[5] === l).map(q => [[q[0], q[1]], [q[2], q[3]], q[4]]))
  // An outline and its fill are one member.
  const found = []
  for (const m of adjacentPolygonMembers(pts, out, opts))
    if (!found.some(o => o.kind === m.kind && o.side === m.side && o.bounds.every((v, i) => Math.abs(v - m.bounds[i]) <= opts.tolerance))) found.push(m)
  return found
}
