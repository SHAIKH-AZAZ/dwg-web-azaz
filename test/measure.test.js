import test from 'node:test'
import assert from 'node:assert/strict'
import { areaOf, angleOf, Measure } from '../src/measure.js'

test('area and angle', () => {
  assert.equal(areaOf([[0, 0], [4, 0], [4, 2], [2, 2], [2, 3], [0, 3]]), 10)
  assert.equal(angleOf([[1, 0], [0, 0], [0, 5]]), 90)
  assert.ok(Math.abs(angleOf([[-1, 0.1], [0, 0], [-1, -0.1]]) - 11.421) < 0.001) // across the ±180° seam
})
test('calibration applies per space, and squared for areas', () => {
  const m = new Measure({}); m.unit = 'mm'; m.reset({ 0: 2 })
  const pts = [[0, 0], [1000, 0], [1000, 1000], [0, 1000]]
  assert.match(m.labels({ tool: 'area', view: 0, space: 0, pts })[0][0], /^4 m² {3}perimeter 8,000 mm$/)
  assert.equal(m.labels({ tool: 'distance', view: 0, space: 1, pts: pts.slice(0, 2) })[0][0], '1,000 mm')
  assert.equal(m.labels({ tool: 'distance', view: 2, space: 1, pts: pts.slice(0, 2) })[0][0], '2,000 mm')
})
