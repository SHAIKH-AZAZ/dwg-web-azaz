// From cadcraft-tool by Saumil Jain (github.com/jsaumil/cadcraft-tool), unchanged apart from this line.
import { polygonError } from "./adjacent.js"
import { snapPoints } from "./measurement.js"

const limit = 20_000
const limitMessage = "This selection exceeds 20,000 bars. Increase the spacing."
const dot = ([x, y], [a, b]) => x * a + y * b
const delta = ([x, y], [a, b]) => [x - a, y - b]
const clamp = (value, max) => Math.max(0, Math.min(value, max))

function offsets(span, spacing) {
  if (!Number.isFinite(spacing) || spacing <= 0) throw new Error("Enter a spacing greater than zero.")
  const tolerance = span * Number.EPSILON * 16
  const count = Math.floor((span + tolerance) / spacing) + 1
  if (count > limit) throw new Error(limitMessage)
  return Array.from({ length: count }, (_, index) => Math.min(index * spacing, span))
}

export function nearestStraightSegment(point, entities, tolerance) {
  let nearest = null
  let distance = tolerance
  for (const { geometry } of entities) {
    if (!["line", "lwPolyline", "polyline3d"].includes(geometry?.type)) continue
    const vertices = snapPoints(geometry).map(([x, y]) => [x, y])
    const edgeCount = geometry.closed ? vertices.length : vertices.length - 1
    for (let index = 0; index < edgeCount; index++) {
      if (geometry.vertices?.[index]?.bulge) continue
      const a = vertices[index]
      const b = vertices[(index + 1) % vertices.length]
      const edge = delta(b, a)
      const squaredLength = dot(edge, edge)
      if (!squaredLength) continue
      const [x, y] = delta(point, a)
      const t = clamp(dot([x, y], edge) / squaredLength, 1)
      const offset = Math.hypot(x - t * edge[0], y - t * edge[1])
      if (offset >= distance) continue
      nearest = [a, b]
      distance = offset
    }
  }
  return { segment: nearest, distance }
}

export function lineSpread([start, end], [guideA, guideB], spacing) {
  const [dx, dy] = delta(end, start)
  const length = Math.hypot(dx, dy)
  if (!length) throw new Error("Choose a bar with a nonzero length.")
  const direction = [dx / length, dy / length]
  const normal = [-direction[1], direction[0]]
  const sideA = dot(delta(guideA, start), normal)
  const sideB = dot(delta(guideB, start), normal)
  const reverse = Math.abs(sideB) < Math.abs(sideA)
  const [first, last] = reverse ? [guideB, guideA] : [guideA, guideB]
  const [gx, gy] = delta(last, first)
  const width = dot([gx, gy], normal)
  const span = Math.abs(width)
  if (span <= Math.hypot(gx, gy) * 1e-9) throw new Error("Choose a guide that runs across the bar direction.")

  // Keep the bar's intersection with the guide attached to it. If the
  // extending lines meet beyond the bar, attach its nearest end instead.
  const [x, y] = delta(first, start)
  const intersection = -(reverse ? sideB : sideA) / width
  const anchor = clamp(dot([x + gx * intersection, y + gy * intersection], direction), length)
  const segments = offsets(span, spacing).map((offset) => {
    const fraction = offset / span
    const a = [first[0] + gx * fraction - direction[0] * anchor, first[1] + gy * fraction - direction[1] * anchor]
    return [a, [a[0] + dx, a[1] + dy]]
  })
  return { segments, length, totalLength: segments.length * length }
}

function scanIntervals(vertices, row, tolerance) {
  const crossings = []
  const intervals = []
  for (const [index, [a, aRow]] of vertices.entries()) {
    const [b, bRow] = vertices[(index + 1) % vertices.length]
    const da = Math.abs(aRow - row) <= tolerance ? 0 : aRow - row
    const db = Math.abs(bRow - row) <= tolerance ? 0 : bRow - row
    // Count a shared vertex through its incident edges using half-open crossings.
    if ((da > 0) !== (db > 0)) crossings.push(a + (b - a) * (da / (da - db)))
    if (da === 0 && db === 0) intervals.push([Math.min(a, b), Math.max(a, b)])
  }
  crossings.sort((a, b) => a - b)
  for (let index = 0; index < crossings.length; index += 2) {
    intervals.push([crossings[index], crossings[index + 1]])
  }

  // Include boundary edges and merge them with any overlapping interior runs.
  intervals.sort(([a], [b]) => a - b)
  const merged = []
  for (const [start, end] of intervals) {
    if (end - start <= tolerance) continue
    const last = merged.at(-1)
    if (last && start <= last[1] + tolerance) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

export function squareSpread(points, spacingX, spacingY = spacingX, options = {}) {
  const error = polygonError(points)
  if (error) throw new Error(error)
  const [x, y] = points[0]
  const dx = points[1][0] - x
  const dy = points[1][1] - y
  const length = Math.hypot(dx, dy)
  const direction = [dx / length, dy / length]
  const perpendicular = [-direction[1], direction[0]]
  const scale = options.mmPerUnit ?? 1
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("Invalid drawing scale.")
  const directionAt = (angle, fallback) => {
    if (angle === undefined) return fallback
    if (!Number.isFinite(angle)) throw new Error("Enter a valid bar angle.")
    const radians = (angle % 360) * Math.PI / 180
    return [Math.cos(radians), Math.sin(radians)]
  }
  const axes = [
    { name: "X", along: directionAt(options.angleX, direction), spacing: spacingX },
    { name: "Y", along: directionAt(options.angleY, perpendicular), spacing: spacingY },
  ].filter(({ name }) => !options.direction || options.direction === "both" || options.direction === name)
  const local = points.map(([px, py]) => [px - x, py - y])
  const tolerance = Math.max(...local.map(([px, py]) => Math.hypot(px, py))) * Number.EPSILON * 16
  let count = 0

  return axes.map(({ name, along, spacing }) => {
    const across = name === "X" ? [-along[1], along[0]] : [along[1], -along[0]]
    const vertices = local.map((point) => [dot(point, along), dot(point, across)])
    const rows = vertices.map((point) => point[1])
    const min = Math.min(...rows)
    const span = Math.max(...rows) - min
    const segments = []
    const quantities = new Map()
    let totalLength = 0
    for (const offset of offsets(span, spacing / scale)) {
      const row = min + offset
      for (const [start, end] of scanIntervals(vertices, row, tolerance)) {
        if (++count > limit) throw new Error(limitMessage)
        const unproject = (position) => [
          x + along[0] * position + across[0] * row,
          y + along[1] * position + across[1] * row,
        ]
        segments.push([unproject(start), unproject(end)])
        const length = (end - start) * scale
        const roundedLength = Math.round(length * 100) / 100
        quantities.set(roundedLength, (quantities.get(roundedLength) ?? 0) + 1)
        totalLength += length
      }
    }
    const lengths = [...quantities].sort(([a], [b]) => a - b).map(([length, quantity]) => ({ length, quantity }))
    return { name, segments, lengths, totalLength }
  })
}
