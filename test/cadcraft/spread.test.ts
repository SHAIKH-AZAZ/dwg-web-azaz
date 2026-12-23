import { expect, test } from "./expect.js"
import { lineSpread, nearestStraightSegment, squareSpread } from "../../src/cadcraft/spread.js"

test("spreads both ways along a rotated slab, including the boundary rows", () => {
  // A 3000 × 2000 rectangle in an orthonormal frame, offset from the CAD origin.
  const point = (x: number, y: number) => [1e8 + 0.6 * x - 0.8 * y, 1e8 + 0.8 * x + 0.6 * y]
  const sets = squareSpread([point(0, 0), point(3000, 0), point(3000, 2000), point(0, 2000)], 500)
  expect(sets.map(({ segments }) => segments.length)).toEqual([5, 7])
  expect(sets[0]?.totalLength).toBeCloseTo(15_000)
  expect(sets[1]?.totalLength).toBeCloseTo(14_000)
})

test("uses independent X and Y bar spacings on a rectangular slab", () => {
  const outline = [[0, 0], [3000, 0], [3000, 2000], [0, 2000]]
  const [x, y] = squareSpread(outline, 400, 750)
  expect(x?.segments.map(([[, row]]) => row)).toEqual([0, 400, 800, 1200, 1600, 2000])
  expect(y?.segments.map(([[column]]) => column)).toEqual([0, 750, 1500, 2250, 3000])
  expect(x?.lengths).toEqual([{ length: 3000, quantity: 6 }])
  expect(y?.lengths).toEqual([{ length: 2000, quantity: 5 }])
  expect(x?.totalLength).toBe(18_000)
  expect(y?.totalLength).toBe(10_000)
  expect(() => squareSpread(outline, 400, 0)).toThrow("spacing greater than zero")
  expect(() => squareSpread(outline, NaN, 750)).toThrow("spacing greater than zero")
})

test("keeps separate runs at a concave notch on the same scan line", () => {
  const outline = [[0, 0], [6, 0], [6, 6], [4, 6], [4, 2], [2, 2], [2, 6], [0, 6]]
  const [along] = squareSpread(outline, 2)
  expect(along?.segments.filter(([[, y]]) => y === 4)).toEqual([[[0, 4], [2, 4]], [[4, 4], [6, 4]]])
  expect(along?.segments.filter(([[, y]]) => y === 2)).toEqual([[[0, 2], [6, 2]]])
  expect(along?.lengths).toEqual([{ length: 2, quantity: 4 }, { length: 6, quantity: 2 }])
})

test("groups eleven identical 1000-unit bars per direction into one result", () => {
  const sets = squareSpread([[0, 0], [1000, 0], [1000, 1000], [0, 1000]], 100)
  for (const { lengths, totalLength } of sets) {
    expect(lengths).toEqual([{ length: 1000, quantity: 11 }])
    expect(totalLength).toBe(11_000)
  }
})

test("line spread copies the selected bar along a reversed guide", () => {
  const { segments, length, totalLength } = lineSpread([[0, 0], [1000, 0]], [[0, 1000], [0, 0]], 100)
  expect(segments).toHaveLength(11)
  expect(segments[0]).toEqual([[0, 0], [1000, 0]])
  expect(segments.at(-1)).toEqual([[0, 1000], [1000, 1000]])
  expect(length).toBe(1000)
  expect(totalLength).toBe(11_000)
})

test("an angled guide keeps the selected bar's length and perpendicular spacing", () => {
  const { segments } = lineSpread([[0, 0], [8, 0]], [[3, 0], [9, 4]], 2)
  expect(segments).toEqual([[[0, 0], [8, 0]], [[3, 2], [11, 2]], [[6, 4], [14, 4]]])
})

test("line picking uses the nearest straight edge and skips bulged segments", () => {
  const geometry = {
    type: "lwPolyline", closed: true, vertices: [
      { p: { x: 0, y: 0 }, bulge: 0 }, { p: { x: 6, y: 0 }, bulge: 1 }, { p: { x: 0, y: 6 } },
    ],
  }
  expect(nearestStraightSegment([0.1, 3], [{ geometry }], 1)).toEqual({
    segment: [[0, 6], [0, 0]], distance: 0.1,
  })
  expect(nearestStraightSegment([3, 3], [{ geometry }], 1).segment).toBeNull()
})

test("rejects invalid selection geometry and spacing", () => {
  expect(() => lineSpread([[0, 0], [1, 0]], [[0, 0], [0, 1]], 0)).toThrow("spacing greater than zero")
  expect(() => lineSpread([[0, 0], [1, 0]], [[0, 0], [0, 1]], 0.00001)).toThrow("Increase the spacing")
  expect(() => lineSpread([[0, 0], [1, 0]], [[0, 2], [1, 2]], 1)).toThrow("guide that runs across")
  expect(() => squareSpread([[0, 0], [10, 10], [0, 10], [10, 0]], 2)).toThrow("crosses itself")
})

test("supports custom independent directions, single sets and calibrated spacing", () => {
  const points = [[0, 0], [100, 0], [100, 100], [0, 100]]
  const [set] = squareSpread(points, NaN, 100, { direction: "Y", angleY: 0, mmPerUnit: 2 })
  expect(set.name).toBe("Y")
  expect(set.lengths).toEqual([{ length: 200, quantity: 3 }])
  expect(set.totalLength).toBe(600)
  const [diagonal] = squareSpread(points, 100, 100, { direction: "X", angleX: 45 })
  expect(diagonal.segments.length).toBeGreaterThan(0)
  for (const [a, b] of diagonal.segments) expect(b[1] - a[1]).toBeCloseTo(b[0] - a[0])
})
