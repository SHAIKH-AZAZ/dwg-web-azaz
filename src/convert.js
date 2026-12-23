// DwgDatabase (from the parser) -> flat 2D scene: line segments, filled triangles, texts.
// Pure JavaScript: runs the same in Node and in a browser worker.
import earcut from 'earcut'
import { NOTE, VERSION } from './format.js'

const TAU = Math.PI * 2
const I = [1, 0, 0, 1, 0, 0]
const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]
const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
// Entities drawn "from behind" (extrusion 0,0,-1) store mirrored X values.
const ocs = (m, e) => (e.extrusionDirection?.z < 0 ? mul(m, [-1, 0, 0, 1, 0, 0]) : m)

export const FG = -1 // colour 7: white on dark, black on light. Resolved by the viewer.
export function aci(i) {
  if (i === 7 || i <= 0 || i > 255) return FG
  if (i < 7) return [0, 0xff0000, 0xffff00, 0x00ff00, 0x00ffff, 0x0000ff, 0xff00ff][i]
  if (i < 10) return i === 8 ? 0x808080 : 0xc0c0c0
  if (i >= 250) return [0x333333, 0x505050, 0x696969, 0x828282, 0xbebebe, 0xffffff][i - 250]
  const h = (Math.floor(i / 10) - 1) * 15 / 60, d = i % 10
  const v = [255, 165, 127, 76, 38][d >> 1], lo = d & 1 ? 0.5 : 0
  const f = n => { const k = (n + h) % 6; return Math.max(0, Math.min(1, Math.min(k, 4 - k))) }
  const c = n => Math.round(v * (lo + (1 - lo) * (1 - f(n))))
  return (c(5) << 16) | (c(3) << 8) | c(1)
}

export function plainText(s) {
  return String(s ?? '')
    .replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±')
    .replace(/%%[uUoOkK]/g, '').replace(/%%%/g, '%')
    .replace(/%%(\d{3})/g, (_, n) => String.fromCharCode(+n))
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/[\u2205\u0444\u03c6]/g, 'Ø')
}
export function mtextPlain(s) {
  return plainText(s)
    .replace(/\\\\/g, '\u0001').replace(/\\\{/g, '\u0002').replace(/\\\}/g, '\u0003')
    .replace(/\\S([^;]*);/g, (_, t) => t.replace(/[\^#]/, '/').replace(/\s+/g, ''))
    .replace(/\\[PNX]/g, '\n').replace(/\\~/g, ' ')
    .replace(/\\[ACcFfHQTWp][^;\\{}]*;/g, '').replace(/\\[LlOoKk]/g, '')
    .replace(/[{}]/g, '')
    .replace(/\u0001/g, '\\').replace(/\u0002/g, '{').replace(/\u0003/g, '}')
}

function arcPts(cx, cy, r, a0, sweep) {
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / TAU * 72)), out = []
  for (let i = 0; i <= n; i++) { const a = a0 + sweep * i / n; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]) }
  return out
}
const ccw = (a, b) => { let s = (b - a) % TAU; if (s <= 1e-9) s += TAU; return s }
function ellPts(c, maj, ratio, a0, sweep) {
  const n = Math.max(4, Math.ceil(Math.abs(sweep) / TAU * 96)), out = []
  for (let i = 0; i <= n; i++) {
    const a = a0 + sweep * i / n, u = Math.cos(a), v = Math.sin(a) * ratio
    out.push([c.x + maj.x * u - maj.y * v, c.y + maj.y * u + maj.x * v])
  }
  return out
}
// The arc of one polyline span: [cx, cy, radius, start, sweep], or null if it is straight. bulge = tan(sweep / 4).
function bulgeArc(p, q, b) {
  const dx = q[0] - p[0], dy = q[1] - p[1]
  if (!b || Math.abs(b) < 1e-9 || Math.hypot(dx, dy) < 1e-12) return null
  const k = (1 - b * b) / (4 * b), cx = (p[0] + q[0]) / 2 - dy * k, cy = (p[1] + q[1]) / 2 + dx * k
  return [cx, cy, Math.hypot(p[0] - cx, p[1] - cy), Math.atan2(p[1] - cy, p[0] - cx), 4 * Math.atan(b)]
}
function bulgePts(p, q, b) {
  const arc = bulgeArc(p, q, b)
  if (!arc) return [p, q]
  const pts = arcPts(...arc)
  pts[0] = p; pts[pts.length - 1] = q
  return pts
}
function splinePts(e) {
  const cp = e.controlPoints ?? [], deg = e.degree || 3, U = e.knots ?? []
  if (cp.length > deg && U.length >= cp.length + deg + 1) {
    const W = e.weights?.length === cp.length ? e.weights : cp.map(p => p.weight || 1)
    const t0 = U[deg], t1 = U[cp.length], N = Math.min(800, Math.max(24, (cp.length - deg) * 12)), out = []
    for (let i = 0; i <= N; i++) {
      const t = t0 + (t1 - t0) * i / N
      let k = deg; while (k < cp.length - 1 && t >= U[k + 1]) k++
      const d = []
      for (let j = 0; j <= deg; j++) { const q = k - deg + j; d.push([cp[q].x * W[q], cp[q].y * W[q], W[q]]) }
      for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
        const a0 = U[j + k - deg], den = U[j + 1 + k - r] - a0, a = den ? (t - a0) / den : 0
        for (let z = 0; z < 3; z++) d[j][z] = (1 - a) * d[j - 1][z] + a * d[j][z]
      }
      out.push([d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]])
    }
    return out
  }
  const f = (e.fitPoints?.length ? e.fitPoints : e.fitDatum?.length ? e.fitDatum : cp).map(p => [p.x, p.y])
  if (f.length < 3) return f
  const out = [f[0]] // Catmull-Rom through the fit points: close to, not identical to, AutoCAD's curve
  for (let i = 0; i < f.length - 1; i++) {
    const a = f[i - 1] ?? f[i], b = f[i], c = f[i + 1], d = f[i + 2] ?? c
    for (let s = 1; s <= 12; s++) {
      const t = s / 12, t2 = t * t, t3 = t2 * t
      out.push([0, 1].map(z => 0.5 * (2 * b[z] + (c[z] - a[z]) * t + (2 * a[z] - 5 * b[z] + 4 * c[z] - d[z]) * t2 + (3 * b[z] - a[z] - 3 * c[z] + d[z]) * t3)))
    }
  }
  return out
}
function hatchLoop(p) {
  if (p.vertices) {
    const v = p.vertices, out = []
    v.forEach((a, i) => { const b = v[(i + 1) % v.length]; out.push(...bulgePts([a.x, a.y], [b.x, b.y], a.bulge).slice(0, -1)) })
    return out
  }
  const parts = (p.edges ?? []).map(e => {
    if (e.type === 1) return [[e.start.x, e.start.y], [e.end.x, e.end.y]]
    if (e.type === 4) return splinePts(e)
    const cw = e.isCCW === false || e.isCCW === 0, s = ccw(e.startAngle, e.endAngle)
    const a0 = cw ? -e.startAngle : e.startAngle, sw = cw ? -s : s
    return e.type === 2 ? arcPts(e.center.x, e.center.y, e.radius, a0, sw) : ellPts(e.center, e.end, e.lengthOfMinorAxis, a0, sw)
  }).filter(q => q.length > 1)
  const D = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), out = []
  parts.forEach((q, i) => {
    if (i === 0) {
      const n = parts[1]
      if (n && Math.min(D(q[0], n[0]), D(q[0], n.at(-1))) < Math.min(D(q.at(-1), n[0]), D(q.at(-1), n.at(-1)))) q.reverse()
    } else if (D(out.at(-1), q.at(-1)) < D(out.at(-1), q[0])) q.reverse()
    out.push(...(i ? q.slice(1) : q))
  })
  return out
}
const area = p => { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j][0] * p[i][1] - p[i][0] * p[j][1]; return s / 2 }
const inside = (pt, p) => {
  let c = false
  for (let i = 0, j = p.length - 1; i < p.length; j = i++)
    if ((p[i][1] > pt[1]) !== (p[j][1] > pt[1]) && pt[0] < (p[j][0] - p[i][0]) * (pt[1] - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c
  return c
}

export function convert(db) {
  const T = db.tables, hdr = db.header ?? {}
  const rows = t => T[t]?.entries ?? []
  // The parser returns an empty drawing, not an error, for a file it cannot read.
  if (!rows('BLOCK_RECORD').length && !db.entities?.length) throw new Error('This drawing could not be read. It may be damaged.')
  const blocks = new Map(rows('BLOCK_RECORD').map(b => [b.name.toUpperCase(), b]))
  const byHandle = new Map(rows('BLOCK_RECORD').map(b => [b.handle, b]))
  const ltypes = new Map(rows('LTYPE').map(l => [l.name.toUpperCase(), (l.pattern ?? []).map(p => p.elementLength)]))
  const dimstyles = new Map(rows('DIMSTYLE').map(d => [d.name, d]))
  const layers = [], layerIx = new Map()
  const rowColor = l => (l.colorIndex >= 1 && l.colorIndex <= 255 ? aci(l.colorIndex) : l.color ?? FG)
  const layer = (name, row) => {
    const k = String(name).toUpperCase()
    if (!layerIx.has(k)) {
      layerIx.set(k, layers.length)
      layers.push({ name, color: row ? rowColor(row) : FG, lt: row?.lineType ?? '', on: !(row?.off || row?.frozen || row?.colorIndex < 0), frozen: !!row?.frozen })
    }
    return layerIx.get(k)
  }
  rows('LAYER').forEach(l => layer(l.name, l))

  // Reset for every space (model, then each sheet); ents, layers and skipped are shared by all of them.
  let groups, texts, rays
  // For snapping: dashes and the short chords of an arc are drawn in groups marked raw, and what they stand for is kept here.
  let inserts // [x, y, layer] of each block
  let spans, arcs // [x1, y1, x2, y2, entity, layer] and [cx, cy, radius, start, sweep, entity, layer]
  let boxes, hidden // [x0, y0, x1, y1, points] of each entity, blocks taken apart: on visible layers, on switched-off layers
  const ents = [], skipped = {}
  const skip = t => { skipped[t] = (skipped[t] || 0) + 1 }
  const grp = (kind, c) => {
    const z = kind === 'line' ? 2 : c.back ? 0 : 1 // hatches behind thick lines and solids, thin lines on top
    const k = z + '|' + c.layer + '|' + c.color + (c.raw ? '|raw' : '')
    let g = groups.get(k)
    if (!g) groups.set(k, g = { kind, z, layer: c.layer, color: c.color, raw: c.raw, v: [], e: [] })
    return g
  }
  let cur = 0
  const note = (c, x, y) => {
    if (!Number.isFinite(x + y)) return
    const b = (layers[c.layer].on ? boxes : hidden)[cur] ??= [x, y, x, y, 0]
    b[4]++
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y
  }
  const seg = (c, a, b) => {
    if (!Number.isFinite(a[0] + a[1] + b[0] + b[1])) return
    note(c, ...a); note(c, ...b); const g = grp('line', c); g.v.push(a[0], a[1], b[0], b[1]); g.e.push(c.ent)
  }
  const tri = (c, p, q, r) => {
    if (!Number.isFinite(p[0] + p[1] + q[0] + q[1] + r[0] + r[1])) return
    note(c, ...p); note(c, ...q); note(c, ...r); const g = grp('fill', c); g.v.push(...p, ...q, ...r); g.e.push(c.ent)
  }
  // Draw a point list, applying the dash pattern continuously along it.
  function path(c, pts, m = I, closed = false) {
    const P = pts.map(p => ap(m, p[0], p[1]))
    if (closed && P.length > 2) P.push(P[0])
    let len = 0
    for (let i = 1; i < P.length; i++) len += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1])
    if (!c.nested) ents[c.ent].len = (ents[c.ent].len || 0) + len
    const pat = c.dash, tot = pat?.reduce((s, d) => s + Math.abs(d), 0) * c.dashScale
    if (!pat?.length || !(tot > 0) || len / tot > 3000 || len < tot * 0.5) { for (let i = 1; i < P.length; i++) seg(c, P[i - 1], P[i]); return }
    c = { ...c, raw: true }
    if (!c.curve) for (let i = 1; i < P.length; i++) spans.push([...P[i - 1], ...P[i], c.ent, c.layer])
    let k = 0, left = Math.abs(pat[0]) * c.dashScale || tot * 0.01
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i], L = Math.hypot(b[0] - a[0], b[1] - a[1])
      let t = 0
      while (L - t > 1e-9 * L) {
        const s = Math.min(left, L - t)
        if (pat[k] >= 0) seg(c, [a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L], [a[0] + (b[0] - a[0]) * (t + s) / L, a[1] + (b[1] - a[1]) * (t + s) / L])
        t += s; left -= s
        if (left <= tot * 1e-9) { k = (k + 1) % pat.length; left = Math.abs(pat[k]) * c.dashScale || tot * 0.01 }
      }
    }
  }
  // Records exact arcs and returns the context to draw their chords with. A stretched circle is not an arc.
  function curves(c, list, m) {
    const s = Math.hypot(m[0], m[1])
    if (!(s > 0) || Math.abs(Math.hypot(m[2], m[3]) - s) > 1e-6 * s || Math.abs(m[0] * m[2] + m[1] * m[3]) > 1e-6 * s * s) return c
    for (const [x, y, r, a, sweep] of list) {
      const o = ap(m, x, y), p = ap(m, x + r * Math.cos(a), y + r * Math.sin(a))
      arcs.push([...o, r * s, Math.atan2(p[1] - o[1], p[0] - o[0]), m[0] * m[3] < m[1] * m[2] ? -sweep : sweep, c.ent, c.layer])
    }
    return { ...c, raw: true, curve: true }
  }
  function round(c, x, y, r, a, sweep, m) { path(curves(c, [[x, y, r, a, sweep]], m), arcPts(x, y, r, a, sweep), m) }
  // Polyline with width (thick rebar lines, donuts used as bar dots).
  function ribbon(c, pts, w, m, closed) {
    const n = pts.length, L = [], R = []
    for (let i = 0; i < n; i++) {
      let a = i ? pts[i - 1] : closed ? pts[n - 1] : null, b = i < n - 1 ? pts[i + 1] : closed ? pts[0] : null
      const u = (p, q) => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [(q[0] - p[0]) / l, (q[1] - p[1]) / l] }
      const d0 = a ? u(a, pts[i]) : u(pts[i], b), d1 = b ? u(pts[i], b) : d0
      let nx = -(d0[1] + d1[1]), ny = d0[0] + d1[0]
      const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl
      const k = w[i] / 2 / Math.max(0.35, nx * -d0[1] + ny * d0[0])
      L.push(ap(m, pts[i][0] + nx * k, pts[i][1] + ny * k)); R.push(ap(m, pts[i][0] - nx * k, pts[i][1] - ny * k))
    }
    for (let i = 0; i < (closed ? n : n - 1); i++) { const j = (i + 1) % n; tri(c, L[i], R[i], L[j]); tri(c, R[i], R[j], L[j]) }
  }
  function poly(c, verts, closed, m, constW) {
    const pts = [], w = []
    const n = verts.length, round = [], straight = []
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const a = verts[i], b = verts[(i + 1) % n], arc = bulgeArc([a.x, a.y], [b.x, b.y], a.bulge), q = bulgePts([a.x, a.y], [b.x, b.y], a.bulge)
      if (arc) round.push(arc); else straight.push([a, b])
      const w0 = a.startWidth || constW || 0, w1 = a.endWidth || constW || 0
      q.forEach((p, j) => { if (j < q.length - 1) { pts.push(p); w.push(w0 + (w1 - w0) * j / (q.length - 1)) } })
      if (!closed && i === n - 2) { pts.push([b.x, b.y]); w.push(w1) }
    }
    const clean = pts.map((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-9)
    const P = pts.filter((_, i) => clean[i]), W = w.filter((_, i) => clean[i])
    if (P.length < 2) return
    if (closed && P.length > 2 && Math.hypot(P[0][0] - P.at(-1)[0], P[0][1] - P.at(-1)[1]) < 1e-9) { P.pop(); W.pop() }
    if (W.some(v => v > 0)) ribbon(c, P, W, m, closed)
    const k = round.length ? curves(c, round, m) : c
    if (k !== c) for (const [a, b] of straight) spans.push([...ap(m, a.x, a.y), ...ap(m, b.x, b.y), c.ent, c.layer])
    path(k, P, m, closed)
  }
  function hatch(c, e, m) {
    let loops = (e.boundaryPaths ?? []).map(hatchLoop).filter(l => l.length > 2)
    if (!loops.length) return
    loops.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)))
    let depth = loops.map((l, i) => { let d = 0; for (let j = 0; j < i; j++) if (inside(l[0], loops[j])) d++; return d })
    const keep = e.hatchStyle === 2 ? 0 : e.hatchStyle === 1 ? 1 : 99
    loops = loops.filter((_, i) => depth[i] <= keep); depth = depth.filter(d => d <= keep)
    if (e.solidFill || e.gradientFlag) {
      loops.forEach((o, i) => {
        if (depth[i] % 2) return
        const flat = o.flat(), holes = []
        loops.forEach((h, j) => { if (j > i && depth[j] === depth[i] + 1 && inside(h[0], o)) { holes.push(flat.length / 2); for (const p of h) flat.push(p[0], p[1]) } })
        const t = earcut(flat, holes), P = k => ap(m, flat[2 * k], flat[2 * k + 1])
        for (let k = 0; k < t.length; k += 3) tri(c, P(t[k]), P(t[k + 1]), P(t[k + 2]))
      })
      return
    }
    let budget = 200000
    for (const d of e.definitionLines ?? []) {
      const ux = Math.cos(d.angle), uy = Math.sin(d.angle), sp = -d.offset.x * uy + d.offset.y * ux
      if (Math.abs(sp) < 1e-9) continue
      const N = p => (-(p[0] - d.base.x) * uy + (p[1] - d.base.y) * ux) / sp
      let k0 = Infinity, k1 = -Infinity
      for (const l of loops) for (const p of l) { const k = N(p); if (k < k0) k0 = k; if (k > k1) k1 = k }
      if (!(k1 - k0 < 20000)) { skip('HATCH pattern too dense'); continue }
      const dash = d.dashLengths ?? [], tot = dash.reduce((s, v) => s + Math.abs(v), 0)
      for (let k = Math.ceil(k0); k <= k1 && budget > 0; k++) {
        const ox = d.base.x + k * d.offset.x, oy = d.base.y + k * d.offset.y, ts = []
        for (const l of loops) for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
          const a = N(l[j]) - k, b = N(l[i]) - k
          if ((a > 0) === (b > 0)) continue
          const s = a / (a - b), x = l[j][0] + (l[i][0] - l[j][0]) * s, y = l[j][1] + (l[i][1] - l[j][1]) * s
          ts.push((x - ox) * ux + (y - oy) * uy)
        }
        ts.sort((a, b) => a - b)
        const put = (a, b) => { budget--; seg(c, ap(m, ox + ux * a, oy + uy * a), ap(m, ox + ux * b, oy + uy * b)) }
        for (let i = 0; i + 1 < ts.length; i += 2) {
          if (!(tot > 0) || (ts[i + 1] - ts[i]) / tot > 5000) { put(ts[i], ts[i + 1]); continue }
          let t = Math.floor(ts[i] / tot) * tot, q = 0
          while (t < ts[i + 1] && budget > 0) {
            const L = Math.abs(dash[q]) || tot * 0.02
            if (dash[q] >= 0) { const a = Math.max(t, ts[i]), b = Math.min(t + L, ts[i + 1]); if (b > a) put(a, b) }
            t += Math.abs(dash[q]) || 0; q = (q + 1) % dash.length
          }
        }
      }
    }
    if (budget <= 0) skip('HATCH pattern truncated')
  }
  function text(c, s, x, y, h, rot, m, o = {}) {
    if (!s?.trim() || !(h > 0)) return
    const p = ap(m, x, y), dx = m[0] * Math.cos(rot) + m[2] * Math.sin(rot), dy = m[1] * Math.cos(rot) + m[3] * Math.sin(rot)
    const sx = Math.hypot(dx, dy), sy = Math.abs(m[0] * m[3] - m[1] * m[2]) / (sx || 1)
    if (!Number.isFinite(p[0] + p[1] + sx + sy)) return
    note(c, ...p)
    texts.push({ s, x: p[0], y: p[1], h: h * sy, r: Math.atan2(dy, dx), w: (o.w || 1) * sx / (sy || 1), a: o.a || 0, v: o.v || 0,
      wrap: (o.wrap || 0) * sx, ls: o.ls || 1, m: o.m ? 1 : 0, fit: (o.fit || 0) * sx, l: c.layer, c: c.color, e: c.ent })
    if (!c.nested) ents[c.ent].text = s
  }
  const dbText = (c, t, m) => {
    m = ocs(m, t)
    let h = t.halign || 0, v = t.valign || 0, p = h || v ? t.endPoint : t.startPoint, fit = 0
    if (h === 3 || h === 5) { p = t.startPoint; fit = Math.hypot(t.endPoint.x - p.x, t.endPoint.y - p.y); h = 0 } else if (h === 4) { h = 1; v = 2 }
    text(c, plainText(t.text), p.x, p.y, t.textHeight, t.rotation || 0, m, { a: h, v, w: t.xScale || 1, fit })
  }
  const mText = (c, e, m) => {
    const at = (e.attachmentPoint || 1) - 1, d = e.direction
    const lead = /^[{\s]*(?:\\[ACfFpWQTL][^;\\]*;)*\\H([\d.]+)(x?);/.exec(e.text)
    const h = lead ? (lead[2] ? e.textHeight * +lead[1] : +lead[1]) : e.textHeight
    const rot = d && (d.x || d.y) ? Math.atan2(d.y, d.x) : e.rotation || 0
    text(c, mtextPlain(e.text), e.insertionPoint.x, e.insertionPoint.y, h, rot, m, { a: at % 3, v: 3 - Math.floor(at / 3), wrap: e.rectWidth, ls: e.lineSpacing || 1, m: 1 })
  }

  function insert(c, b, m, depth) {
    if (!b || depth > 24) return
    const bp = b.basePoint ?? { x: 0, y: 0 }
    walk(b.entities ?? [], mul(m, [1, 0, 0, 1, -bp.x, -bp.y]), { ...c, nested: true }, depth + 1)
  }
  function walk(list, m0, parent, depth) {
    for (const e of list) {
      if (e.isVisible === false || e.type === 'ATTRIB' || e.type === 'VIEWPORT') continue
      // A frozen layer hides everything in a block placed on it; one that is only off does not.
      const inherit = parent && (!e.layer || e.layer === '0' || layers[parent.layer].frozen)
      const li = inherit ? parent.layer : layer(e.layer ?? '0'), L = layers[li]
      let color = L.color
      if (e.colorIndex === 0) color = parent ? parent.color : FG
      else if (e.colorIndex > 0 && e.colorIndex < 256) color = aci(e.colorIndex)
      else if (Number.isInteger(e.color) && e.colorIndex !== 256) color = e.color
      let lt = (e.lineType || 'BYLAYER').toUpperCase()
      lt = lt === 'BYLAYER' ? L.lt.toUpperCase() : lt
      const dash = lt === 'BYBLOCK' ? parent?.dash : ltypes.get(lt)
      let ent = parent?.ent
      if (!parent) { ent = ents.length; ents.push({ h: e.handle, t: e.type, l: li, ...(e.type === 'INSERT' ? { b: e.name } : {}) }) }
      const c = { layer: li, color, dash, ent, nested: !!parent, dashScale: (hdr.LTSCALE || 1) * (e.lineTypeScale || 1) }
      cur++
      try { draw(e, c, m0, depth) } catch (err) { skip(e.type + ' (error: ' + err.message + ')') }
    }
  }
  function draw(e, c, m0, depth) {
    const m = ocs(m0, e), P = p => [p.x, p.y]
    switch (e.type) {
      case 'LINE': return path(c, [P(e.startPoint), P(e.endPoint)], m0)
      case 'CIRCLE': if (!c.nested) ents[c.ent].r = e.radius; return round(c, e.center.x, e.center.y, e.radius, 0, TAU, m)
      case 'ARC': if (!c.nested) ents[c.ent].r = e.radius; return round(c, e.center.x, e.center.y, e.radius, e.startAngle, ccw(e.startAngle, e.endAngle), m)
      case 'ELLIPSE': return path(c, ellPts(e.center, e.majorAxisEndPoint, e.axisRatio * (e.extrusionDirection?.z < 0 ? -1 : 1), e.startAngle, ccw(e.startAngle, e.endAngle)), m0)
      case 'SPLINE': return path(c, splinePts(e), m0)
      case 'LWPOLYLINE': return poly(c, e.vertices, !!(e.flag & 1) || !!(e.flag & 512), m, e.constantWidth)
      case 'POLYLINE3D': return path(c, e.vertices.map(P), m0, !!(e.flag & 1))
      case 'POLYLINE2D': {
        if (e.flag & 64) {
          const v = e.vertices.filter(q => q.flag & 64)
          for (const f of e.vertices) if (!(f.flag & 64)) {
            const q = [f.polyfaceIndex0, f.polyfaceIndex1, f.polyfaceIndex2, f.polyfaceIndex3].filter(Boolean).map(i => v[Math.abs(i) - 1]).filter(Boolean)
            if (q.length > 1) path(c, q.map(P), m, true)
          }
          return
        }
        return poly(c, e.vertices.filter(v => !(v.flag & 16)).map(v => ({ ...v, startWidth: v.startWidth || e.startWidth, endWidth: v.endWidth || e.endWidth })), !!(e.flag & 1), m)
      }
      case 'SOLID': case 'TRACE': {
        const [p, q, r, s] = [e.corner1, e.corner2, e.corner3, e.corner4 ?? e.corner3].map(k => ap(m, k.x, k.y))
        tri(c, p, q, r); return tri(c, q, s, r)
      }
      case '3DFACE': return path(c, [e.corner1, e.corner2, e.corner3, e.corner4 ?? e.corner3].map(P), m0, true)
      case 'HATCH': return hatch({ ...c, back: true }, e, m)
      case 'TEXT': return dbText(c, e, m0)
      case 'ATTDEF': return !c.nested ? dbText(c, { ...e.text, text: e.tag }, m0) : e.flags & 2 && !(e.flags & 1) ? dbText(c, e.text, m0) : undefined
      case 'MTEXT': return mText(c, e, m0)
      case 'INSERT': {
        const b = blocks.get(String(e.name).toUpperCase())
        if (!b) return skip('INSERT with missing block')
        if (b.flags & 4 && !b.entities?.length) skip('XREF not loaded')
        if (!NOTE.test(ents[c.ent].t)) inserts.push([...ap(m, e.insertionPoint.x, e.insertionPoint.y), c.layer])
        const cs = Math.cos(e.rotation || 0), sn = Math.sin(e.rotation || 0), sx = e.xScale || 1, sy = e.yScale || 1
        for (let i = 0; i < Math.max(1, e.columnCount || 1); i++) for (let j = 0; j < Math.max(1, e.rowCount || 1); j++) {
          const x = i * (e.columnSpacing || 0), y = j * (e.rowSpacing || 0)
          insert(c, b, mul(m, [cs * sx, sn * sx, -sn * sy, cs * sy, e.insertionPoint.x + cs * x - sn * y, e.insertionPoint.y + sn * x + cs * y]), depth)
        }
        for (const a of e.attribs ?? []) if (!(a.flags & 1) && a.isVisible !== false) {
          const l = a.layer && a.layer !== '0' ? layer(a.layer) : c.layer
          const col = a.colorIndex > 0 && a.colorIndex < 256 ? aci(a.colorIndex) : a.colorIndex === 0 ? c.color : layers[l].color
          dbText({ ...c, layer: l, color: col, nested: true }, a.text, m0)
        }
        return
      }
      case 'DIMENSION': {
        const b = blocks.get(String(e.name).toUpperCase())
        if (!b?.entities?.length) return skip('DIMENSION without saved graphics')
        ents[c.ent].dim ??= e.measurement
        // The two measured points, and their distance as drawn (the value shown can be scaled).
        const p1 = e.subDefinitionPoint1, p2 = e.subDefinitionPoint2
        if (!c.nested && /Aligned|Rotated/.test(e.subclassMarker) && p1 && p2) {
          const dx = p2.x - p1.x, dy = p2.y - p1.y, r = e.rotationAngle || 0
          ents[c.ent].p = [p1.x, p1.y, p2.x, p2.y]
          ents[c.ent].raw = /Rotated/.test(e.subclassMarker) ? Math.abs(dx * Math.cos(r) + dy * Math.sin(r)) : Math.hypot(dx, dy)
        }
        return walk(b.entities, m0, { ...c, nested: true }, depth + 1)
      }
      case 'ACAD_TABLE': {
        const b = byHandle.get(e.blockRecordHandle)
        if (!b?.entities?.length) return skip('ACAD_TABLE without saved graphics')
        const a = Math.atan2(e.directionVector?.y || 0, e.directionVector?.x || 1), p = e.startPoint
        return insert(c, b, mul(m0, [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), p.x, p.y]), depth)
      }
      case 'LEADER': {
        const v = e.vertices.map(P), ds = dimstyles.get(e.styleName)
        path(c, e.isSpline ? splinePts({ fitPoints: e.vertices }) : v, m0)
        if (e.isArrowheadEnabled && v.length > 1) arrow(c, v[0], v[1], (ds?.DIMASZ || 0.18) * (ds?.DIMSCALE || 1), m0)
        return
      }
      case 'MULTILEADER': {
        for (const s of e.leaderSections ?? []) for (const l of s.leaderLines ?? []) {
          const v = l.vertices.map(P)
          if (s.lastLeaderLinePoint) {
            v.push(P(s.lastLeaderLinePoint))
            if (e.doglegEnabled && s.doglegVector) v.push([s.lastLeaderLinePoint.x + s.doglegVector.x * s.doglegLength, s.lastLeaderLinePoint.y + s.doglegVector.y * s.doglegLength])
          }
          if (e.leaderLineType !== 0) path(c, v, m0)
          if (v.length > 1) arrow(c, v[0], v[1], e.arrowheadSize * (e.contentScale || 1), m0)
        }
        if (e.textContent && e.textAnchor) mText(c, { text: e.textContent, insertionPoint: e.textAnchor, textHeight: e.textHeight, direction: e.textDirection, rotation: e.textRotation, rectWidth: 0, attachmentPoint: Math.min(3, e.textAttachmentPoint || 1), lineSpacing: e.textLineSpacingFactor }, m0)
        if (e.hasBlock) skip('MULTILEADER block content')
        return
      }
      case 'MLINE': {
        const V = e.vertices, n = V[0]?.numberOfLines || 0
        for (let i = 0; i < n; i++) path(c, V.map(v => { const o = v.lines[i]?.segmentParams?.[0] || 0; return [v.vertex.x + v.miterDirection.x * o, v.vertex.y + v.miterDirection.y * o] }), m0, !!(e.flags & 2))
        return
      }
      case 'POINT': { const p = ap(m0, e.position.x, e.position.y); return seg(c, p, p) }
      case 'XLINE': case 'RAY': return rays.push([c, ap(m0, e.firstPoint.x, e.firstPoint.y), e.unitDirection, e.type === 'XLINE'])
      default: return skip(e.type)
    }
  }
  function arrow(c, tip, to, size, m) {
    const L = Math.hypot(to[0] - tip[0], to[1] - tip[1])
    if (!(L > 0) || !(size > 0) || size > L) return
    const ux = (to[0] - tip[0]) / L * size, uy = (to[1] - tip[1]) / L * size
    tri(c, ap(m, ...tip), ap(m, tip[0] + ux - uy / 6, tip[1] + uy + ux / 6), ap(m, tip[0] + ux + uy / 6, tip[1] + uy - ux / 6))
  }

  const spaces = [], packed = []
  let nv = 0, ne = 0
  // Converts one list of entities into a space. Coordinates are stored relative to the space's own
  // origin, so 32-bit floats stay accurate at survey coordinates.
  function space(name, entities, frames = []) {
    groups = new Map(); texts = []; rays = []; spans = []; arcs = []; inserts = []; boxes = []; hidden = []; cur = 0
    const from = ents.length
    walk(entities, I, null, 0)
    const seen = boxes.filter(Boolean)
    const b = viewBounds([...(seen.length ? seen : hidden.filter(Boolean)), ...frames])
    const D = 4 * Math.max(b[2] - b[0], b[3] - b[1]), ox = (b[0] + b[2]) / 2, oy = (b[1] + b[3]) / 2
    for (const [c, p, u, both] of rays) { seg(c, both ? [p[0] - u.x * D, p[1] - u.y * D] : p, [p[0] + u.x * D, p[1] + u.y * D]) }
    const list = [...groups.values()].sort((a, b) => a.z - b.z), meta = []
    for (const g of list) {
      meta.push({ kind: g.kind, layer: g.layer, color: g.color, raw: g.raw, first: nv / 2, count: g.v.length / 2, own: ne })
      nv += g.v.length; ne += g.e.length
    }
    for (const t of texts) { t.x -= ox; t.y -= oy }
    for (let i = from; i < ents.length; i++) if (ents[i].p) ents[i].p = ents[i].p.map((v, k) => v - (k % 2 ? oy : ox))
    packed.push({ list, ox, oy })
    const keep = (l, xs, e) => l.filter(q => q.every(Number.isFinite) && !NOTE.test(ents[q[e]].t)).map(q => q.map((v, i) => i >= e ? v : +(i < xs ? v - (i % 2 ? oy : ox) : v).toPrecision(10)))
    const s = { name, origin: [ox, oy], bounds: [b[0] - ox, b[1] - oy, b[2] - ox, b[3] - oy], groups: meta, texts, spans: keep(spans, 4, 4), arcs: keep(arcs, 2, 5), inserts: inserts.filter(q => q.every(Number.isFinite)).map(([x, y, l]) => [+(x - ox).toPrecision(10), +(y - oy).toPrecision(10), l]), viewports: [] }
    spaces.push(s)
    return s
  }

  const ms = rows('BLOCK_RECORD').find(b => /^\*model_space$/i.test(b.name))
  const model = space('Model', ms?.entities?.length ? ms.entities : db.entities)

  const layerByHandle = new Map(rows('LAYER').map(l => [l.handle, layer(l.name, l)]))
  for (const lay of [...(db.objects?.LAYOUT ?? [])].sort((a, b) => a.tabOrder - b.tabOrder)) {
    const list = byHandle.get(lay.paperSpaceTableId)?.entities
    if (!list?.length || lay.paperSpaceTableId === ms?.handle) continue
    // Every sheet owns one viewport that stands for the sheet itself. It shows no model geometry.
    const all = list.filter(e => e.type === 'VIEWPORT'), own = all.find(v => v.handle === lay.viewportId) ?? all.find(v => v.viewportId === 1)
    const vps = all.filter(v => {
      if (v === own || v.statusBitFlags & 0x20000 || !(v.width > 0 && v.height > 0 && v.viewHeight > 0)) return false
      const d = v.viewDirection, n = Math.hypot(d.x, d.y, d.z)
      // Within 1/64 of vertical AutoCAD keeps the world X axis horizontal, so it is still a plan view.
      if (!(d.z > 0) || Math.abs(d.x) / n > 1 / 64 || Math.abs(d.y) / n > 1 / 64) { skip('3D VIEWPORT'); return false }
      if (Math.abs(Math.sin(v.viewTwistAngle || 0)) > 1e-6 || Math.cos(v.viewTwistAngle || 0) < 0) { skip('rotated VIEWPORT'); return false }
      if (v.clippingBoundaryId && v.clippingBoundaryId !== '0') skip('VIEWPORT clip shape (drawn as a rectangle)')
      return true
    })
    if (!vps.length && !list.some(e => e.type !== 'VIEWPORT')) continue
    const s = space(lay.layoutName, list, vps.map(({ viewportCenter: c, width: w, height: h }) => [c.x - w / 2, c.y - h / 2, c.x + w / 2, c.y + h / 2, Infinity]))
    s.viewports = vps.map(v => ({
      x: v.viewportCenter.x - s.origin[0], y: v.viewportCenter.y - s.origin[1], w: v.width, h: v.height,
      cx: v.targetPoint.x + v.displayCenter.x - model.origin[0], cy: v.targetPoint.y + v.displayCenter.y - model.origin[1],
      scale: v.height / v.viewHeight, frozen: (v.frozenLayerIds ?? []).map(h => layerByHandle.get(h)).filter(i => i !== undefined)
    }))
  }

  const pos = new Float32Array(nv), owner = new Uint32Array(ne)
  let i = 0, k = 0
  for (const { list, ox, oy } of packed) for (const g of list) {
    for (let j = 0; j < g.v.length; j += 2) { pos[i++] = g.v[j] - ox; pos[i++] = g.v[j + 1] - oy }
    for (const v of g.e) owner[k++] = v
  }
  return { head: { version: VERSION, units: hdr.INSUNITS ?? 0, layers: layers.map(({ name, color, on }) => ({ name, color, on })), spaces, ents, skipped }, pos, owner }
}

// The rectangle "Fit" shows. Ignores stray objects that would shrink the real drawing to a speck.
export function viewBounds(all) {
  if (!all.length) return [0, 0, 1, 1]
  const union = l => l.reduce((r, b) => [Math.min(r[0], b[0]), Math.min(r[1], b[1]), Math.max(r[2], b[2]), Math.max(r[3], b[3])], [Infinity, Infinity, -Infinity, -Infinity])
  // 1. Objects many times further out than the middle 80% of the drawing.
  const fence = k => {
    const s = all.map(b => (b[k] + b[k + 2]) / 2).sort((a, b) => a - b), q = f => s[Math.round(f * (s.length - 1))]
    const w = q(0.9) - q(0.1)
    return w > 0 ? [q(0.1) - 20 * w, q(0.9) + 20 * w] : [-Infinity, Infinity]
  }
  const fx = fence(0), fy = fence(1), mid = (b, k) => (b[k] + b[k + 2]) / 2
  let keep = all.filter(b => b[4] === Infinity || (mid(b, 0) >= fx[0] && mid(b, 0) <= fx[1] && mid(b, 1) >= fy[0] && mid(b, 1) <= fy[1]))
  if (!keep.length) keep = all
  // 2. A few objects on the outside, cut off from the rest by a wide gap. The limit of 20 keeps small real details.
  const weight = l => l.reduce((s, b) => s + b[4], 0), n0 = keep.length, w0 = weight(keep)
  for (let again = true; again;) {
    again = false
    const box = union(keep), size = [box[2] - box[0], box[3] - box[1]]
    const stray = l => {
      if (l.length > Math.min(20, n0 * 0.01) || weight(l) > w0 * 0.01) return false
      const u = union(l)
      return u[2] - u[0] < size[0] * 0.1 && u[3] - u[1] < size[1] * 0.1
    }
    for (const k of [0, 1]) {
      const s = [...keep].sort((a, b) => a[k] - b[k])
      let end = s[0][k + 2]
      for (let i = 1; i < s.length && !again; end = Math.max(end, s[i++][k + 2])) {
        if (s[i][k] - end <= size[k] * 0.1) continue
        const a = s.slice(0, i), b = s.slice(i)
        if (stray(a)) { keep = b; again = true } else if (stray(b)) { keep = a; again = true }
      }
      if (again) break
    }
  }
  return union(keep)
}
