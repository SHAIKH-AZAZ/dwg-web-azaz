import { expect, test } from "./expect.js"
import { findSnap } from "../../src/cadcraft/snapping.js"

const line = (a: number[], b: number[]) => ({ geometry: { type: "line", a: { x: a[0], y: a[1], z: a[2] }, b: { x: b[0], y: b[1], z: b[2] } } })

test("edge snap selects the closest of dense parallel bars and preserves exact elevation", () => {
  const entities = Array.from({ length: 25 }, (_, i) => line([0, i * 2, 10], [100, i * 2, 20]))
  const result = findSnap([22, 19.6], entities, 6, "edge")
  expect(result?.point).toEqual([22, 20, 12.2])
  expect(result?.edges[0]?.a).toEqual([0, 20, 10])
})

test("snap modes select only their requested geometry", () => {
  const entities = [line([0, 0], [100, 0]), line([30, -50], [30, 50])]
  expect(findSnap([49, 2], entities, 6, "midpoint")?.point).toEqual([50, 0, 0])
  expect(findSnap([2, 2], entities, 6, "endpoint")?.point).toEqual([0, 0, 0])
  expect(findSnap([31, 2], entities, 6, "intersection")?.point).toEqual([30, 0, 0])
  expect(findSnap([10, 0], entities, 6, "endpoint")).toBeNull()
  expect(findSnap([10, 0], entities, 6, "off")).toBeNull()
  expect(findSnap([10, 0], entities, 6)?.point).toEqual([10, 0, 0])
})

test("auto does not choose endpoints of neighbouring lines farther from the cursor", () => {
  const entities = [line([0, 0], [100, 0]), line([20, 5], [100, 5])]
  expect(findSnap([20, 0.2], entities, 6)?.point).toEqual([20, 0, 0])
})

test("snaps closed hatch boundaries and curved polyline segments", () => {
  const vertices = [{ p: { x: 0, y: 0 } }, { p: { x: 10, y: 0 } }, { p: { x: 10, y: 10 } }, { p: { x: 0, y: 10 } }]
  const hatch = { geometry: { type: "hatch", loops: [{ vertices }], elevation: 4 } }
  expect(findSnap([1, 5], [hatch], 2, "edge")?.point).toEqual([0, 5, 4])
  const curve = { geometry: { type: "lwPolyline", vertices: [{ p: { x: 0, y: 0 }, bulge: 1 }, { p: { x: 10, y: 0 } }] } }
  const result = findSnap([5, -4], [curve], 2, "edge")
  expect(result?.point[0]).toBeCloseTo(5)
  expect(result?.point[1]).toBeCloseTo(-5)
})

test("snaps exact circle centre and analytic line-circle intersection", () => {
  const circle = { geometry: { type: "circle", center: { x: 0, y: 0, z: 0 }, radius: 5 } }
  expect(findSnap([0.5, 0.5], [circle], 2, "center")?.point).toEqual([0, 0, 0])
  const result = findSnap([4.1, 3.2], [circle, line([-10, 3], [10, 3])], 1, "intersection")
  expect(result?.point[0]).toBeCloseTo(4)
  expect(result?.point[1]).toBeCloseTo(3)
})
