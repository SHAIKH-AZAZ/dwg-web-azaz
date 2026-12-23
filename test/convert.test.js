import test from 'node:test'
import assert from 'node:assert/strict'
import { convert, viewBounds } from '../src/convert.js'
import { encode, decode } from '../src/format.js'

const line = (x0, y0, x1, y1, layer = '0') => ({ type: 'LINE', layer, colorIndex: 256, startPoint: { x: x0, y: y0 }, endPoint: { x: x1, y: y1 } })
const at = (x, y) => ({ x, y, z: 0 })
const vp = (o) => ({ type: 'VIEWPORT', statusBitFlags: 0, viewDirection: { x: 0, y: 0, z: 1 }, targetPoint: at(0, 0), viewTwistAngle: 0, ...o })
const db = {
  header: { INSUNITS: 4 },
  tables: {
    LAYER: { entries: [{ name: '0', handle: 'A', colorIndex: 7 }, { name: 'HIDE', handle: 'B', colorIndex: 1 }] },
    BLOCK_RECORD: { entries: [
      { name: '*Model_Space', handle: 'M', entities: [line(500000, 900000, 504370, 900000), line(500000, 900000, 500000, 902000, 'HIDE')] },
      { name: '*Paper_Space', handle: 'P', entities: [
        line(0, 0, 420, 0), line(420, 0, 420, 297),
        // Not first in the list, and the target must be added to the centre.
        vp({ handle: 'V2', viewportId: 2, viewportCenter: at(200, 150), width: 100, height: 50, displayCenter: at(2185, 1000), targetPoint: at(500000, 899000), viewHeight: 2500, frozenLayerIds: ['B'] }),
        vp({ handle: 'V1', viewportId: 1, viewportCenter: at(210, 148), width: 500, height: 300, displayCenter: at(210, 148), viewHeight: 300 })
      ] }] }
  },
  objects: { LAYOUT: [{ layoutName: 'S-01', tabOrder: 1, paperSpaceTableId: 'P', viewportId: 'V1' }] }
}

test('a sheet keeps its real viewport, scale, position and frozen layers', () => {
  const { head, pos } = decode(encode(convert(db)))
  assert.deepEqual(head.spaces.map(s => s.name), ['Model', 'S-01'])
  const [model, sheet] = head.spaces
  assert.equal(sheet.viewports.length, 1)
  const [v] = sheet.viewports
  assert.equal(1 / v.scale, 50)
  assert.deepEqual([v.cx + model.origin[0], v.cy + model.origin[1]], [502185, 900000])
  assert.deepEqual(v.frozen.map(i => head.layers[i].name), ['HIDE'])
  const g = model.groups[0]
  assert.equal(Math.abs(pos[g.first * 2] - pos[g.first * 2 + 2]), 4370)
})

test('Fit ignores a few far strays but keeps a small real detail', () => {
  const grid = Array.from({ length: 3000 }, (_, i) => { const x = i % 60, y = Math.floor(i / 60); return [x, y, x + 1, y + 1, 2] })
  const stray = [[300, 20, 301, 21, 2]]
  const detail = Array.from({ length: 25 }, (_, i) => [90 + i / 25, 20, 91, 21, 2])
  assert.deepEqual(viewBounds([...grid, ...stray]), [0, 0, 60, 50])
  assert.deepEqual(viewBounds([...grid, ...stray, ...detail]), [0, 0, 91, 50])
})

test('a file the parser could not read is an error, not an empty drawing', () => {
  assert.throws(() => convert({ tables: {}, entities: [] }), /could not be read/)
})
