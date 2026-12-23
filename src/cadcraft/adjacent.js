// From cadcraft-tool by Saumil Jain (github.com/jsaumil/cadcraft-tool), unchanged apart from this line.
import { snapPoints } from "./measurement.js"

export const adjacentDefaults = {
  beamLayers: ["BEAM_LN", "S-FRMG", "BEAM LINE"],
  columnLayers: ["COLM_LN", "S-COLS2", "columns"],
  minBeamWidth: 100,
  maxBeamWidth: 1000,
  tolerance: 5,
}

const maxSlope = Math.tan(Math.PI / 360)
const overlap = (a, b, c, d) => Math.min(b, d) - Math.max(a, c)
const identity = (point) => point
export const maxPolygonPoints = 100

export function adjacentTolerance(bounds, tolerance = adjacentDefaults.tolerance) {
  return Math.max(tolerance, Math.max(...bounds.map(Math.abs)) * 1e-9)
}

function beamSegments(geometry, handle, segments, project) {
  const points = snapPoints(geometry).map(project)
  for (const [index, a] of points.slice(0, -1).entries()) {
    if (geometry.vertices?.[index].bulge) continue
    const b = points[index + 1]
    const dx = Math.abs(a[0] - b[0])
    const dy = Math.abs(a[1] - b[1])
    if (dx === 0 && dy === 0) continue

    const axis = dx <= dy ? 0 : 1
    if (Math.min(dx, dy) > Math.max(dx, dy) * maxSlope) continue
    const along = 1 - axis
    segments[axis].push({
      coord: (a[axis] + b[axis]) / 2,
      start: Math.min(a[along], b[along]),
      end: Math.max(a[along], b[along]),
      handles: [handle],
    })
  }
}

function mergeEdges(segments, tolerance, maxGap) {
  segments.sort((a, b) => a.coord - b.coord)
  const edges = []
  for (let i = 0; i < segments.length;) {
    const coord = segments[i].coord
    let end = i + 1
    while (end < segments.length && segments[end].coord - coord <= tolerance) end++
    const pieces = segments.slice(i, end).sort((a, b) => a.start - b.start)
    let edge = null
    for (const piece of pieces) {
      if (edge && piece.start - edge.end <= maxGap) {
        edge.end = Math.max(edge.end, piece.end)
        edge.handles.push(...piece.handles)
      } else {
        edge = { ...piece, coord }
        edges.push(edge)
      }
    }
    i = end
  }
  return edges
}

function pairEdges(edges, axis, minWidth, maxWidth, precision) {
  const pairs = []
  for (const [i, a] of edges.entries()) {
    for (let j = i + 1; j < edges.length; j++) {
      const b = edges[j]
      const width = b.coord - a.coord
      if (width > maxWidth + precision) break
      if (width < minWidth - precision) continue
      const shared = overlap(a.start, a.end, b.start, b.end)
      if (shared > precision) pairs.push({ a, b, width, shared })
    }
  }

  pairs.sort((a, b) => a.width - b.width || b.shared - a.shared)
  const used = new Set()
  const beams = []
  for (const { a, b } of pairs) {
    if (used.has(a) || used.has(b)) continue
    used.add(a)
    used.add(b)
    const start = Math.min(a.start, b.start)
    const end = Math.max(a.end, b.end)
    const bounds = axis === 0 ? [a.coord, start, b.coord, end] : [start, a.coord, end, b.coord]
    beams.push({ kind: "beam", bounds, handles: [...new Set([...a.handles, ...b.handles])] })
  }
  return beams
}

export function pointBounds(points) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of points) {
    bounds[0] = Math.min(bounds[0], x)
    bounds[1] = Math.min(bounds[1], y)
    bounds[2] = Math.max(bounds[2], x)
    bounds[3] = Math.max(bounds[3], y)
  }
  return bounds
}

const polygonEdges = (points) => points.map((a, index) => [a, points[(index + 1) % points.length]])
const cross = ([ox, oy], [ax, ay], [bx, by]) => (ax - ox) * (by - oy) - (ay - oy) * (bx - ox)

function signedArea(points, edges) {
  return edges.reduce((area, [a, b]) => area + cross(points[0], a, b), 0)
}

function edgesIntersect([a, b], [c, d]) {
  for (const axis of [0, 1]) {
    if (overlap(Math.min(a[axis], b[axis]), Math.max(a[axis], b[axis]),
      Math.min(c[axis], d[axis]), Math.max(c[axis], d[axis])) < 0) return false
  }
  return Math.sign(cross(a, b, c)) * Math.sign(cross(a, b, d)) <= 0
    && Math.sign(cross(c, d, a)) * Math.sign(cross(c, d, b)) <= 0
}

export function polygonError(points) {
  if (points.length < 3 || points.length > maxPolygonPoints) return "Choose 3 to 100 points."
  const edges = polygonEdges(points)
  if (edges.some(([a, b]) => a[0] === b[0] && a[1] === b[1])) return "Each edge needs two different points."
  for (const [i, edge] of edges.entries()) {
    for (let j = i + 2; j < edges.length; j++) {
      if (i === 0 && j === edges.length - 1) continue
      if (edgesIntersect(edge, edges[j])) return "The outline crosses itself. Choose points in boundary order."
    }
  }
  if (!signedArea(points, edges)) return "Choose points that enclose an area."
}

function columnFaces(points) {
  const edges = polygonEdges(points)
  const winding = Math.sign(signedArea(points, edges))
  if (!winding) return []

  const faces = []
  for (const [index, [a, b]] of edges.entries()) {
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    if (dx === 0 && dy === 0) continue
    if (Math.min(Math.abs(dx), Math.abs(dy)) > Math.max(Math.abs(dx), Math.abs(dy)) * maxSlope) continue
    const axis = Math.abs(dx) < Math.abs(dy) ? 0 : 1
    const along = 1 - axis
    const edge = axis === 0 ? (dy * winding > 0 ? 2 : 0) : (dx * winding > 0 ? 1 : 3)
    faces.push({
      index, edge, position: (a[axis] + b[axis]) / 2,
      start: Math.min(a[along], b[along]), end: Math.max(a[along], b[along]),
    })
  }
  return faces
}

function rectangularLoop(vertices, tolerance, project) {
  if (!vertices || vertices.length < 4) return
  const points = vertices.map(({ p }) => project([p.x, p.y]))
  const bounds = pointBounds(points)
  const [left, bottom, right, top] = bounds
  const onEdge = (a, b, edge) => Math.abs(a - edge) <= tolerance && Math.abs(b - edge) <= tolerance
  const rectangular = points.every(([x, y], index) => {
    const [nextX, nextY] = points[(index + 1) % points.length]
    return !vertices[index].bulge && (
      onEdge(x, nextX, left) || onEdge(x, nextX, right)
      || onEdge(y, nextY, bottom) || onEdge(y, nextY, top)
    )
  })
  if (rectangular && right - left > tolerance && top - bottom > tolerance) return bounds
}

function hatchRectangles(geometry, kind, tolerance, maxGap, project) {
  if (!geometry.solid) return []
  const bounds = geometry.loops
    .filter((loop) => loop.outer !== false)
    .map((loop) => rectangularLoop(loop.vertices, tolerance, project))
    .filter(Boolean)
  if (kind === "column") return bounds

  bounds.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged = []
  for (const box of bounds) {
    const axis = box[2] - box[0] <= box[3] - box[1] ? 0 : 1
    const along = 1 - axis
    // A single framing hatch can have a separate loop on each side of a break mark.
    const previous = merged.find((other) =>
      Math.abs(other[axis] - box[axis]) <= tolerance
      && Math.abs(other[axis + 2] - box[axis + 2]) <= tolerance
      && overlap(other[along], other[along + 2], box[along], box[along + 2]) >= -maxGap)
    if (previous) {
      previous[along] = Math.min(previous[along], box[along])
      previous[along + 2] = Math.max(previous[along + 2], box[along + 2])
    } else merged.push(box)
  }
  return merged
}

function memberRectangles(entities, settings, project = identity, clipColumns = false) {
  const { beamLayers, columnLayers, minBeamWidth, maxBeamWidth, match, precision } = settings
  const segments = [[], []]
  const rectangles = []
  for (const { layer, geometry, handle } of entities) {
    const beamLayer = beamLayers.includes(layer)
    const columnLayer = columnLayers.includes(layer)
    if (!geometry || (!beamLayer && !columnLayer)) continue

    const polyline = geometry.type === "lwPolyline"
    const framingBeam = layer === "S-FRMG"
    if (geometry.type === "hatch" && (framingBeam || layer === "S-COLS2")) {
      const kind = columnLayer ? "column" : "beam"
      for (const bounds of hatchRectangles(geometry, kind, match, maxBeamWidth, project)) {
        rectangles.push({ kind, bounds, handles: [handle] })
      }
    } else if (polyline && columnLayer) {
      const points = snapPoints(geometry).map(project)
      const stepped = layer === "columns"
      if (points.length < 3) continue
      const first = points[0]
      const last = points.at(-1)
      if (!geometry.closed && !(stepped && Math.hypot(last[0] - first[0], last[1] - first[1]) <= match)) continue
      const bounds = pointBounds(points)
      if (bounds[2] > bounds[0] && bounds[3] > bounds[1]) {
        rectangles.push({
          kind: "column", bounds, handles: [handle],
          faces: stepped || clipColumns ? columnFaces(points) : undefined,
          outline: points,
        })
      }
    } else if (beamLayer && !framingBeam
      && (geometry.type === "line" || (polyline && !geometry.closed))) {
      // S-FRMG uses hatches to preserve spans where outline lines are split.
      beamSegments(geometry, handle, segments, project)
    }
  }
  for (const [axis, pieces] of segments.entries()) {
    const edges = mergeEdges(pieces, match, maxBeamWidth)
    for (const beam of pairEdges(edges, axis, minBeamWidth, maxBeamWidth, precision)) {
      rectangles.push(beam)
    }
  }

  return rectangles
}

function adjacentSettings(bounds, options) {
  const settings = { ...adjacentDefaults, edgeTolerance: 0, ...options }
  const match = adjacentTolerance(bounds, settings.tolerance)
  const precision = Math.max(1, ...bounds.map(Math.abs)) * Number.EPSILON * 8
  return {
    ...settings, match, precision,
    edgeMatch: Math.max(match, settings.edgeTolerance),
    minOverlap: Math.max(precision, settings.edgeTolerance),
  }
}

function rectangleOutline([left, bottom, right, top]) {
  return [[left, bottom], [right, bottom], [right, top], [left, top]]
}

function columnSections(outline, faces, edge, start, end, tolerance) {
  const axis = edge % 2
  const along = 1 - axis
  const edges = polygonEdges(outline)
  const matching = new Set(faces.map(({ index }) => index))
  const stops = [...new Set([start, end, ...outline.map((point) => point[along])
    .filter((value) => start < value && value < end)])].sort((a, b) => a - b)
  const sections = []
  for (const [i, low] of stops.slice(0, -1).entries()) {
    const high = stops[i + 1]
    // Ignore thin slivers where a picked end falls almost exactly on a column step.
    if (stops.length > 2 && high - low <= tolerance && (low === start || high === end)) continue
    const middle = low + (high - low) / 2
    const cuts = []
    for (const [index, [a, b]] of edges.entries()) {
      if (middle <= Math.min(a[along], b[along]) || middle >= Math.max(a[along], b[along])) continue
      const normalAt = (value) => a[axis] + (value - a[along]) / (b[along] - a[along]) * (b[axis] - a[axis])
      cuts.push({ index, middle: normalAt(middle), low: normalAt(low), high: normalAt(high) })
    }
    cuts.sort((a, b) => a.middle - b.middle)
    // Each pair is a solid band. Keep only bands whose slab-facing boundary matched.
    for (let j = 0; j + 1 < cuts.length; j += 2) {
      const [a, b] = [cuts[j], cuts[j + 1]]
      if (!matching.has((edge >= 2 ? b : a).index)) continue
      sections.push(axis === 0
        ? [[a.low, low], [b.low, low], [b.high, high], [a.high, high]]
        : [[low, a.low], [high, a.high], [high, b.high], [low, b.low]])
    }
  }
  return sections
}

function clippedFootprint(rectangle, faces, edge, start, end, tolerance, unproject) {
  const along = 1 - edge % 2
  const clipped = [...rectangle.bounds]
  clipped[along] = Math.max(clipped[along], start)
  clipped[along + 2] = Math.min(clipped[along + 2], end)
  const sections = rectangle.outline
    ? columnSections(rectangle.outline, faces, edge, clipped[along], clipped[along + 2], tolerance)
    : [rectangleOutline(clipped)]
  const area = sections.reduce((sum, section) => sum + Math.abs(signedArea(section, polygonEdges(section))) / 2, 0)
  if (!area) return
  let alongSlab = 0
  let coveredTo = -Infinity
  for (const section of sections) {
    const low = section[0][along]
    const high = section[2][along]
    alongSlab += Math.max(0, high - Math.max(low, coveredTo))
    coveredTo = Math.max(high, coveredTo)
  }
  const outlines = sections.map((section) => section.map(unproject))
  return { outlines, area, alongSlab, bounds: pointBounds(outlines.flat()) }
}

function sameFootprint(a, b, precision) {
  return a.kind === b.kind && a.outlines.length === b.outlines.length
    && a.outlines.every((section, i) => section.every((point, j) =>
      point.every((value, axis) => Math.abs(value - b.outlines[i][j][axis]) <= precision)))
}

function membersAlong(rectangles, side, edge, position, start, end, settings, unproject) {
  const along = 1 - edge % 2
  const members = []
  for (const rectangle of rectangles) {
    const { bounds, kind, handles, faces } = rectangle
    const shared = (a, b) => overlap(start, end, a, b)
    const matching = faces?.filter((face) => face.edge === edge && Math.abs(face.position - position) <= settings.edgeMatch)
    const alongSlab = faces?.length || (unproject && faces)
      ? matching.reduce((sum, face) => sum + Math.max(0, shared(face.start, face.end)), 0)
      : Math.abs(bounds[edge] - position) <= settings.edgeMatch ? shared(bounds[along], bounds[along + 2]) : 0
    if (alongSlab <= settings.minOverlap) continue
    const footprint = unproject && clippedFootprint(rectangle, matching, edge, start, end, settings.match, unproject)
    if (unproject && (!footprint || footprint.alongSlab <= settings.minOverlap)) continue
    const world = footprint?.bounds ?? bounds
    const member = {
      side, kind, bounds: world, handles, xLength: world[2] - world[0], yLength: world[3] - world[1],
      alongSlab, ...footprint,
    }
    const duplicate = footprint && members.find((other) => sameFootprint(member, other, settings.precision))
    if (duplicate) duplicate.handles = [...new Set([...duplicate.handles, ...handles])]
    else members.push(member)
  }
  return members.sort((a, b) => b.alongSlab - a.alongSlab)
}

const sideNames = ["RHS", "Top", "LHS", "Bottom"]

export function adjacentMembers(slab, entities, options = {}) {
  const settings = adjacentSettings(slab, options)
  const rectangles = memberRectangles(entities, settings)
  return [2, 0, 1, 3].flatMap((edge) => {
    const along = 1 - edge % 2
    return membersAlong(rectangles, sideNames[edge], edge, slab[(edge + 2) % 4],
      slab[along], slab[along + 2], settings)
  })
}

export function adjacentPolygonMembers(points, entities, options = {}) {
  const edges = polygonEdges(points)
  const winding = Math.sign(signedArea(points, edges))
  const settings = adjacentSettings(pointBounds(points), options)
  let axisRectangles
  return edges.flatMap(([a, b], index) => {
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const length = Math.hypot(dx, dy)
    const ux = dx / length
    const uy = dy / length
    const nx = -uy * winding
    const ny = ux * winding
    if (Math.min(Math.abs(dx), Math.abs(dy)) <= Math.min(length * maxSlope, 2 * settings.edgeMatch)) {
      axisRectangles ??= memberRectangles(entities, settings, identity, true)
      const edge = Math.abs(dx) < Math.abs(dy) ? (nx > 0 ? 2 : 0) : (ny > 0 ? 3 : 1)
      const axis = edge % 2
      const along = 1 - axis
      return membersAlong(axisRectangles, sideNames[edge], edge, (a[axis] + b[axis]) / 2,
        Math.min(a[along], b[along]), Math.max(a[along], b[along]), settings, identity)
    }
    // Align the local Y axis with the slab interior so only members outside the edge qualify.
    const project = ([x, y]) => [(x - a[0]) * ux + (y - a[1]) * uy, (x - a[0]) * nx + (y - a[1]) * ny]
    const unproject = ([x, y]) => [a[0] + x * ux + y * nx, a[1] + x * uy + y * ny]
    return membersAlong(memberRectangles(entities, settings, project, true), `Edge ${index + 1}`,
      3, 0, 0, length, settings, unproject)
  })
}
