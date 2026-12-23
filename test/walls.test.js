import test from 'node:test'
import assert from 'node:assert/strict'
import { convert } from '../src/convert.js'
import { findWalls, wallAt } from '../src/walls.js'

const P = (x, y) => ({ x, y, z: 0 })
const text = (s, x, y) => ({ type: 'TEXT', layer: 'T', colorIndex: 256, text: s, startPoint: P(x, y), textHeight: 100 })
const line = (x0, y0, x1, y1) => ({ type: 'LINE', layer: 'T', colorIndex: 256, startPoint: P(x0, y0), endPoint: P(x1, y1) })
const box = (x, y, w, h) => ({ type: 'LWPOLYLINE', layer: 'WALL', colorIndex: 256, flag: 1, vertices: [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)] })
const dim = (name, a, b, measurement) => ({ type: 'DIMENSION', layer: 'T', colorIndex: 256, name, measurement, subclassMarker: 'AcDbAlignedDimension', subDefinitionPoint1: a, subDefinitionPoint2: b })
// Two walls drawn at 4 times their size, with their schedule tables side by side.
const model = [
  box(0, 1000, 8000, 1200), text('SW1', 300, 500), line(0, 300, 9000, 300), text('b= 8nos.-T12', 100, 100), text('R1= T10-72', 5000, 100),
  dim('*D1', P(0, 1000), P(8000, 1000), 2000),
  box(10000, 1000, 6000, 1200), text('SW2', 10300, 500), line(10000, 300, 18000, 300), text('b= 5nos.-T16', 10100, 100),
  dim('*D2', P(10000, 1000), P(16000, 1000), 1500)
]
const db = { tables: { LAYER: { entries: [] }, BLOCK_RECORD: { entries: [
  { name: '*Model_Space', handle: 'M', entities: model },
  { name: '*D1', handle: 'D1', entities: [text('2000', 4000, 900)] }, { name: '*D2', handle: 'D2', entities: [text('1500', 13000, 900)] }] } } }

test('each wall gets its own outline, true size, dimensions and bars', () => {
  const s = convert(db), walls = findWalls(s), [a, b] = walls
  assert.deepEqual(walls.map(w => [w.name, w.size.map(Math.round), w.dims.map(d => d.text), w.bars]), [
    ['SW1', [2000, 300], ['2000'], ['b= 8nos.-T12', 'R1= T10-72']],
    ['SW2', [1500, 300], ['1500'], ['b= 5nos.-T16']]])
  const o = s.head.spaces[0].origin
  assert.equal(wallAt(walls, -1, 12000 - o[0], 1500 - o[1]), b)
  assert.equal(wallAt(walls, -1, 9000 - o[0], 1500 - o[1]), null)
  assert.equal(a.perimeter, 4600)
})
