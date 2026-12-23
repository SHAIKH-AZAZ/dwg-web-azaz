import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateSync } from 'node:zlib'
import { convert } from '../src/convert.js'
import { encode, decode } from '../src/format.js'
import { Viewer } from '../src/viewer.js'
import { findMembers, kindOf } from '../src/members.js'
import { snap } from '../src/snap.js'
import { pdf } from '../src/pdf.js'

const pt = (x, y) => ({ x, y, z: 0 }), base = (type, layer, o) => ({ type, layer, colorIndex: 256, ...o })
const line = (a, b, c, d, layer = '0', o) => base('LINE', layer, { startPoint: pt(a, b), endPoint: pt(c, d), ...o })
const poly = (layer, v, flag = 1) => base('LWPOLYLINE', layer, { flag, vertices: v.map(([x, y, bulge = 0]) => ({ x, y, bulge })) })
const rect = (a, b, c, d) => [[a, b], [c, b], [c, d], [a, d]]
function scene(entities, blocks = []) {
  const names = ['0', 'BEAM_A', 'COLUMN', 'S-FRMG']
  return decode(encode(convert({
    header: { INSUNITS: 4 }, objects: {},
    tables: {
      LAYER: { entries: names.map((name, i) => ({ name, handle: 'L' + i, colorIndex: 7 })) },
      LTYPE: { entries: [{ name: 'DASHED', pattern: [{ elementLength: 50 }, { elementLength: -30 }] }] },
      BLOCK_RECORD: { entries: [{ name: '*Model_Space', handle: 'M', entities: entities.map((e, i) => ({ handle: 'H' + i, ...e })) }, ...blocks] }
    }
  })))
}
// A viewer without a screen: 1 px = 1 unit, with drawing coordinate (0, 0) at pixel (0, 0).
function viewer(s) {
  const M = s.head.spaces[0], v = Object.create(Viewer.prototype), [ox, oy] = M.origin
  const V = { space: M, cx: -ox, cy: -oy, scale: 1, mx: 0, my: 0 }
  Object.assign(v, { scene: s, space: M, windows: [], views: () => [V], viewAt: () => 0 })
  return { v, snap: (x, y, from, now) => { const r = snap(v, x, -y, 0, from?.map((n, i) => n - M.origin[i]), now); return { kind: r.kind, p: r.p.map((n, i) => +(n + M.origin[i]).toFixed(3) + 0) } } }
}

test('snap: exact arcs, centres, nested mirrored blocks and dashed lines', () => {
  const { snap } = viewer(scene([
    base('CIRCLE', '0', { center: pt(1000, 0), radius: 100 }), line(1000, 300, 1400, 300, '0', { lineType: 'DASHED' }),
    line(850, 60, 1150, 60), poly('0', [[2000, 0, 1], [2200, 0], [2200, 400]], 0),
    base('INSERT', '0', { name: 'B', insertionPoint: pt(3000, 0), xScale: -2, yScale: 2 })
  ], [{ name: 'B', handle: 'BB', entities: [base('ARC', '0', { center: pt(0, 0), radius: 50, startAngle: 0, endAngle: Math.PI / 2 })] }]))
  assert.deepEqual(snap(1004, 3), { kind: 'centre', p: [1000, 0] })
  const a = Math.PI / 128, e = snap(1000 + 103 * Math.cos(a), 103 * Math.sin(a)) // between two drawn corners
  assert.equal(e.kind, 'edge'); assert.ok(Math.abs(Math.hypot(e.p[0] - 1000, e.p[1]) - 100) < 0.001)
  assert.deepEqual(snap(1083, 63), { kind: 'cross', p: [1080, 60] })
  assert.deepEqual(snap(1055, 303), { kind: 'edge', p: [1055, 300] }) // the end of a dash is not an end
  assert.deepEqual(snap(1203, 302), { kind: 'middle', p: [1200, 300] })
  assert.deepEqual(snap(2103, 2), { kind: 'centre', p: [2100, 0] })
  assert.deepEqual(snap(2203, 398), { kind: 'end', p: [2200, 400] })
  assert.deepEqual(snap(2902, 3), { kind: 'end', p: [2900, 0] })
  assert.deepEqual(snap(3003, 98), { kind: 'end', p: [3000, 100] })
})

test('members: dashed and filled beams, columns in blocks, metres, thin fills ignored', () => {
  const hatch = P => base('HATCH', 'S-FRMG', { solidFill: 1, boundaryPaths: [{ vertices: P.map(([x, y]) => ({ x, y, bulge: 0 })) }] })
  const make = k => {
    const q = P => P.map(p => p.map(n => n / k))
    return scene([
      line(...q([[-250, 0, -250, 4000]])[0], 'BEAM_A', { lineType: 'DASHED' }), line(...q([[0, 0, 0, 4000]])[0], 'BEAM_A', { lineType: 'DASHED' }),
      hatch(q(rect(3000, 0, 3300, 4000))), hatch(q(rect(500, 4000, 2500, 4020))),
      base('INSERT', '0', { name: 'C', insertionPoint: pt(1000 / k, 0) })
    ], [{ name: 'C', handle: 'CC', entities: [poly('COLUMN', q(rect(0, -400, 600, 0)))] }])
  }
  for (const k of [1, 1000]) {
    const s = make(k), M = s.head.spaces[0], kinds = new Map(s.head.layers.map((l, i) => [i, kindOf(l.name)]).filter(q => q[1]))
    const pts = rect(0, 0, 3000, 4000).map(([x, y]) => [x / k - M.origin[0], y / k - M.origin[1]])
    const got = findMembers(s, M, pts, kinds, k, 0).map(m => [m.side, m.kind, Math.round(m.xLength * k), Math.round(m.yLength * k)])
    assert.deepEqual(got.sort(), [['Bottom', 'column', 600, 400], ['LHS', 'beam', 250, 4000], ['RHS', 'beam', 300, 4000]])
  }
})

test('layer names', () => {
  for (const n of ['GABCPL_BEAM', 'BEAM LN 350X750', 'S-FRMG', 'L.S.BEAM']) assert.equal(kindOf(n), 'beam', n)
  for (const n of ['COLM_LN', 'S-COLS2', 'columns', 'PD COLUMN', 'FINAL COLOUMN']) assert.equal(kindOf(n), 'column', n)
  for (const n of ['COL DIM', 'S-COLS-NUM', 'Colour', 'NT BEAM NO.', 'BEAM REINF..', 'PROTOCOL', 'COLUMN HATCH']) assert.equal(kindOf(n), '', n)
})

test('pdf: a valid file whose contents are cut to the area', async () => {
  const s = scene([line(0, 0, 1000, 0), line(5000, 5000, 6000, 5000), base('TEXT', '0', { text: 'Ø12 (T) \u0928', startPoint: pt(100, 100), textHeight: 50 })]), { v } = viewer(s), [ox, oy] = s.head.spaces[0].origin
  v.ctx = { save() {}, restore() {}, measureText: t => ({ width: t.length * 80 }) }
  const { bytes, scale, lost } = await pdf(v, [-ox, -oy - 100, 2000 - ox, 1000 - oy], { paper: 'A4' })
  const buf = Buffer.from(await bytes.arrayBuffer()), text = buf.toString('latin1')
  assert.equal(+scale.toFixed(3), +(2000 / 277).toFixed(3)); assert.equal(lost, 1)
  const start = +/startxref\n(\d+)/.exec(text)[1]
  assert.ok(text.startsWith('xref', start))
  text.slice(start).match(/\d{10} 00000 n/g).forEach((o, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, +o.slice(0, 10))))
  const from = text.indexOf('stream\n') + 7, body = inflateSync(buf.subarray(from, text.indexOf('\nendstream'))).toString()
  assert.equal(body.match(/ m$/gm).length, 1)
  assert.match(body, /\(\\33012 \\050T\\051 \?\) Tj/)
})

test('snap: every other mode, only when switched on', () => {
  const { v, snap } = viewer(scene([
    base('CIRCLE', '0', { center: pt(0, 0), radius: 100 }), line(500, 0, 800, 0), line(500, 300, 500, 600), poly('0', [[1000, 0], [1200, 0], [1200, 100], [1100, 100], [1100, 200], [1000, 200]]),
    base('POINT', '0', { position: pt(1500, 0) }), base('INSERT', '0', { name: 'B', insertionPoint: pt(1500, 300) }), base('TEXT', '0', { text: 'SW1', startPoint: pt(1500, 600), textHeight: 50 })
  ], [{ name: 'B', handle: 'BB', entities: [line(100, 0, 200, 0)] }]))
  const only = (...m) => { v.snaps = new Set(m); v.track = null }
  const cases = [
    ['quadrant', [3, 104], [0, 100]], ['node', [1503, 3], [1500, 0]], ['insertion', [1504, 303], [1500, 300]], ['insertion', [1503, 597], [1500, 600]],
    ['geometric', [1083, 85], [1083.333, 83.333]], ['perpendicular', [603, 4], [600, 0], [600, 450]], ['perpendicular', [103, 4], [100, 0], [300, 0]],
    ['tangent', [52, 84], [50, 86.603], [200, 0]]
  ]
  for (const [kind, click, p, from] of cases) {
    only(kind); assert.deepEqual(snap(...click, from), { kind, p })
    only(); assert.equal(snap(...click, from).kind, null)
  }
  only('end', 'extension')
  snap(502, 2, null, 0); snap(503, 2, null, 300) // rest on one end
  assert.deepEqual(snap(420, 4, null, 400), { kind: 'extension', p: [420, 0] })
  assert.equal(snap(650, 60, null, 500).kind, null)
  snap(502, 298, null, 600); snap(480, 200, null, 900) // and on another: the two extensions meet
  assert.deepEqual(snap(497, 4, null, 1000).p, [500, 0])
  only('end', 'extension'); snap(502, 2, null, 0); assert.equal(snap(420, 4, null, 50).kind, null) // passing over is not resting
  only('parallel')
  snap(600, 1, [0, 700], 0); snap(610, 1, [0, 700], 300)
  assert.deepEqual(snap(300, 703, [0, 700], 400), { kind: 'parallel', p: [300, 700] })
  only('apparent'); assert.equal(snap(1002, 2).kind, 'apparent')
  v.snapOff = true; assert.equal(snap(1002, 2).kind, null)
})
