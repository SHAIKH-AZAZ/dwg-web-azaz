import { expect, test } from "./expect.js"
import { adjacentMembers, adjacentPolygonMembers, polygonError } from "../../src/cadcraft/adjacent.js"

const slab = [0, 0, 3000, 4000]

function line(handle: string, x1: number, y1: number, x2: number, y2: number, layer = "BEAM_LN") {
  return { handle, layer, geometry: { type: "line", a: { x: x1, y: y1 }, b: { x: x2, y: y2 } } }
}

function vertices(left: number, bottom: number, right: number, top: number) {
  return [{ x: left, y: bottom }, { x: right, y: bottom }, { x: right, y: top }, { x: left, y: top }]
    .map((p) => ({ p }))
}

function column(handle: string, left: number, bottom: number, right: number, top: number) {
  return {
    handle, layer: "COLM_LN",
    geometry: { type: "lwPolyline", closed: true, vertices: vertices(left, bottom, right, top) },
  }
}

function splitBeam(name: string, left: number, right: number, offset = 0) {
  return [
    line(name + "1", left + offset, offset, left + offset, offset + 1000),
    line(name + "2", left + offset, offset + 1120, left + offset, offset + 2200),
    line(name + "3", left + offset, offset + 2200, left + offset, offset + 4000),
    line(name + "4", right + offset, offset + 4000, right + offset, offset + 1600),
    line(name + "5", right + offset, offset + 1500, right + offset, offset),
  ]
}

test("merges split edges and finds a beam on each side", () => {
  const members = adjacentMembers(slab, [
    ...splitBeam("left", -250, 0),
    ...splitBeam("right", 3000, 3350),
  ].reverse())
  expect(members).toEqual([
    {
      side: "LHS", kind: "beam", bounds: [-250, 0, 0, 4000],
      xLength: 250, yLength: 4000, alongSlab: 4000,
      handles: ["left1", "left2", "left3", "left5", "left4"],
    },
    {
      side: "RHS", kind: "beam", bounds: [3000, 0, 3350, 4000],
      xLength: 350, yLength: 4000, alongSlab: 4000,
      handles: ["right1", "right2", "right3", "right5", "right4"],
    },
  ])
})

test("finds a closed column and a beam from open polylines", () => {
  const edges = [3000, 3300].map((x, i) => ({
    handle: "beam" + i, layer: "BEAM_LN",
    geometry: {
      type: "lwPolyline", closed: false,
      vertices: [0, 2000, 4000].map((y) => ({ p: { x, y } })),
    },
  }))
  expect(adjacentMembers(slab, [column("col", -500, 1000, 0, 1600), ...edges]))
    .toMatchObject([
      { side: "LHS", kind: "column", xLength: 500, yLength: 600, alongSlab: 600, handles: ["col"] },
      { side: "RHS", kind: "beam", xLength: 300, yLength: 4000, handles: ["beam0", "beam1"] },
    ])
})

test("an empty side has no result and the nearest valid edge is paired", () => {
  const members = adjacentMembers(slab, [
    line("far", -700, -500, -700, 4500),
    line("near", -300, -500, -300, 4500),
    line("inner", 0, -500, 0, 4500),
  ])
  expect(members).toHaveLength(1)
  expect(members[0]).toMatchObject({ side: "LHS", xLength: 300, yLength: 5000, alongSlab: 4000 })
  expect(members.filter(({ side }) => side === "RHS")).toEqual([])
})

test("ignores unrelated layers and rotated edges", () => {
  expect(adjacentMembers(slab, [
    line("hidden", 0, 0, 0, 4000, "HIDDEN_LN_BACK"),
    line("section", -250, 0, -250, 4000, "BEAM_SECT_LN"),
    { ...column("other", 3000, 500, 3500, 1500), layer: "HATCH_SR" },
    line("diagonal1", 0, 0, -200, 4000),
    line("diagonal2", -250, 0, -450, 4000),
  ])).toEqual([])
})

test("large offsets and small edge mismatches preserve lengths", () => {
  const offset = 1e7
  const shifted = slab.map((coordinate) => coordinate + offset)
  const members = adjacentMembers(shifted, [
    ...splitBeam("left", -250, 0.005, offset),
    ...splitBeam("right", 3000.005, 3350.005, offset),
  ], { tolerance: 0 })
  expect(members.map(({ side, yLength, alongSlab }) => [side, yLength, alongSlab])).toEqual([
    ["LHS", 4000, 4000], ["RHS", 4000, 4000],
  ])
  expect(members[0]?.xLength).toBeCloseTo(250.005, 5)
  expect(members[1]?.xLength).toBeCloseTo(350, 5)
})

test("sorts every member on a side by overlap and detects top and bottom", () => {
  expect(adjacentMembers(slab, [
    column("short", -100, 0, 0, 300),
    column("long", -200, 1000, 0, 2300),
    line("top1", 0, 4000, 3000, 4000),
    line("top2", 0, 4300, 3000, 4300),
    line("bottom1", 0, 0, 3000, 0),
    line("bottom2", 0, -250, 3000, -250),
  ])).toMatchObject([
    { side: "LHS", alongSlab: 1300 },
    { side: "LHS", alongSlab: 300 },
    { side: "Top", xLength: 3000, yLength: 300, alongSlab: 3000 },
    { side: "Bottom", xLength: 3000, yLength: 250, alongSlab: 3000 },
  ])
})

test("uses the solid outlines in the framing plan once per member", () => {
  const members = adjacentMembers(slab, [
    line("outline1", -300, 0, -300, 4000, "S-FRMG"),
    line("outline2", 0, 0, 0, 4000, "S-FRMG"),
    {
      handle: "beam", layer: "S-FRMG",
      geometry: {
        type: "hatch", solid: true,
        loops: [
          { vertices: vertices(-300, 0, 0, 2000) },
          { vertices: vertices(-300, 2100, 0, 4000) },
        ],
      },
    },
    {
      handle: "col", layer: "S-COLS2",
      geometry: { type: "hatch", solid: true, loops: [{ vertices: vertices(3000, 0, 4200, 300) }] },
    },
  ])
  expect(members).toMatchObject([
    { side: "LHS", kind: "beam", xLength: 300, yLength: 4000, handles: ["beam"] },
    { side: "RHS", kind: "column", xLength: 1200, yLength: 300, handles: ["col"] },
  ])
})

test("matches the facing edges of stepped columns behind an approximate slab box", () => {
  const stepped = (handle: string, outline: number[][], closed: boolean) => ({
    handle, layer: "columns",
    geometry: {
      type: "lwPolyline", closed,
      vertices: outline.map(([x, y]) => ({ p: { x, y } })),
    },
  })
  const members = adjacentMembers([16, 60, 3020, 1980], [
    stepped("left", [[-400, -1000], [150, -1000], [150, 0], [0, 0], [0, 2200],
      [-400, 2200], [-400, -1000]], false),
    stepped("right", [[3000, 0], [3000, 2200], [3400, 2200], [3400, 1950],
      [3250, 1950], [3250, 0]], true),
    line("corner-inner", 3000, -500, 3000, 100, "BEAM LINE"),
    line("corner-outer", 3220, -500, 3220, 100, "BEAM LINE"),
  ], { edgeTolerance: 50 })
  expect(members).toEqual([
    {
      side: "LHS", kind: "column", bounds: [-400, -1000, 150, 2200],
      xLength: 550, yLength: 3200, alongSlab: 1920, handles: ["left"],
    },
    {
      side: "RHS", kind: "column", bounds: [3000, 0, 3400, 2200],
      xLength: 400, yLength: 2200, alongSlab: 1920, handles: ["right"],
    },
  ])
})

test("finds members on a concave boundary in either click order", () => {
  const points = [[0, 0], [4000, 0], [4000, 2000], [2000, 2000], [2000, 4000], [0, 4000]]
  const entities = [
    column("notch", 2000, 2900, 2450, 3600),
    column("inside", 1550, 2900, 2000, 3600),
    column("beyond", 4000, 2900, 4450, 3600),
  ]
  for (const outline of [points, [...points].reverse()]) {
    expect(polygonError(outline)).toBeUndefined()
    const members = adjacentPolygonMembers(outline, entities)
    expect(members).toHaveLength(1)
    expect(members[0]).toMatchObject({ side: "RHS", handles: ["notch"], alongSlab: 700 })
  }
})

test("matches rotated beams and columns to a diagonal edge at large coordinates", () => {
  const offset = 1e7
  const points = [[0, 0], [4000, 0], [0, 4000]].map(([x, y]) => [x! + offset, y! + offset])
  const inner = line("inner", offset + 3000, offset + 1000, offset + 1000, offset + 3000)
  const outer = line("outer", offset + 3200, offset + 1200, offset + 1200, offset + 3200)
  const rotatedColumn = column("column", 0, 0, 1, 1)
  rotatedColumn.geometry.vertices = [[600, 3400], [300, 3700], [400, 3800], [700, 3500]]
    .map(([x, y]) => ({ p: { x: x! + offset, y: y! + offset } }))
  const members = adjacentPolygonMembers(points, [inner, outer, rotatedColumn])
  expect(members).toHaveLength(2)
  expect(members[0]).toMatchObject({ side: "Edge 2", kind: "beam", handles: ["outer", "inner"] })
  expect(members[0]?.alongSlab).toBeCloseTo(Math.hypot(2000, 2000))
  expect(members[0]?.xLength).toBeCloseTo(2200)
  expect(members[0]?.outlines?.[0]).toHaveLength(4)
  expect(members[0]?.area).toBeCloseTo(800000)
  expect(members[1]).toMatchObject({ side: "Edge 2", kind: "column", xLength: 400, yLength: 400 })
  expect(members[1]?.alongSlab).toBeCloseTo(Math.hypot(300, 300))

  const shorter = [[1000, 1000], [2500, 1500], [1500, 2500]].map(([x, y]) => [x! + offset, y! + offset])
  const [strip] = adjacentPolygonMembers(shorter, [inner, outer])
  expect(strip?.alongSlab).toBeCloseTo(Math.hypot(1000, 1000))
  expect(strip?.xLength).toBeCloseTo(1200)
  expect(strip?.yLength).toBeCloseTo(1200)
  expect(strip?.area).toBeCloseTo(400000)
})

test("limits beam dimensions and area to the selected edge span", () => {
  const points = [[0, 0], [2000, 0], [2000, 1350], [0, 1350]]
  const entities = [
    line("left-inner", 0, -500, 0, 3000),
    line("left-outer", -300, -500, -300, 3000),
    line("top-inner", -500, 1350, 4000, 1350),
    line("top-outer", -500, 1590, 4000, 1590),
  ]
  expect(adjacentPolygonMembers(points, entities)).toMatchObject([
    { side: "Top", bounds: [0, 1350, 2000, 1590], xLength: 2000, yLength: 240, area: 480000 },
    { side: "LHS", bounds: [-300, 0, 0, 1350], xLength: 300, yLength: 1350, area: 405000 },
  ])
})

test("measures the local stepped column face and drops a detached cap", () => {
  const outline = [[-300, 1350], [100, 1350], [100, 1590], [0, 1590],
    [0, 3590], [100, 3590], [100, 3830], [-300, 3830]]
  const stepped = {
    handle: "column-with-cap", layer: "columns",
    geometry: { type: "lwPolyline", closed: true, vertices: outline.map(([x, y]) => ({ p: { x, y } })) },
  }
  const result = adjacentPolygonMembers([[-0.5, 0], [2000, 0], [2000, 1350], [-0.5, 1350]], [
    stepped, { ...stepped, handle: "duplicate" },
  ])
  expect(result).toMatchObject([
    {
      side: "Top", bounds: [0, 1350, 100, 1590], xLength: 100, yLength: 240,
      area: 24000, alongSlab: 100, handles: ["column-with-cap", "duplicate"],
    },
  ])
})

test("uses the actual thickness at each step in a column", () => {
  const stepped = {
    handle: "stepped", layer: "columns",
    geometry: {
      type: "lwPolyline", closed: true,
      vertices: [[0, -500], [0, 2500], [-500, 2500], [-500, 1000], [-300, 1000], [-300, -500]]
        .map(([x, y]) => ({ p: { x, y } })),
    },
  }
  expect(adjacentPolygonMembers([[0, 0], [2000, 0], [2000, 2000], [0, 2000]], [stepped])).toMatchObject([
    { side: "LHS", xLength: 500, yLength: 2000, area: 800000 },
  ])
})

test("rejects incomplete, collinear and self-crossing outlines", () => {
  expect(polygonError([[0, 0], [10, 0]])).toBeDefined()
  expect(polygonError([[0, 0], [10, 0], [20, 0]])).toBeDefined()
  expect(polygonError([[0, 0], [10, 10], [0, 10], [10, 0]])).toContain("crosses")
})
