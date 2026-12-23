// From cadcraft-tool by Saumil Jain (github.com/jsaumil/cadcraft-tool), unchanged except that intersections is exported.
import { snapPoints } from "./measurement.js"

const tau = 2 * Math.PI
const xyz = ({ x, y, z = 0 }) => [x, y, z]
const delta = (a, b) => [a[0] - b[0], a[1] - b[1]]
const cross = (a, b) => a[0] * b[1] - a[1] * b[0]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1]
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const clamp = (t) => Math.max(0, Math.min(1, t))
const positiveAngle = (a) => (a % tau + tau) % tau
const interpolate = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t]

function arcPoint(edge, t) {
  const angle = edge.start + edge.sweep * t
  return [edge.center[0] + edge.radius * Math.cos(angle), edge.center[1] + edge.radius * Math.sin(angle), edge.center[2]]
}

function angleFraction(edge, angle) {
  return positiveAngle((angle - edge.start) * Math.sign(edge.sweep)) / Math.abs(edge.sweep)
}

export function projectToEdge(point, edge) {
  if (edge.center) {
    const angle = Math.atan2(point[1] - edge.center[1], point[0] - edge.center[0])
    const t = angleFraction(edge, angle)
    if (t <= 1) return arcPoint(edge, t)
    const a = arcPoint(edge, 0), b = arcPoint(edge, 1)
    return distance(point, a) < distance(point, b) ? a : b
  }
  const direction = delta(edge.b, edge.a)
  const lengthSquared = dot(direction, direction)
  return interpolate(edge.a, edge.b, lengthSquared ? clamp(dot(delta(point, edge.a), direction) / lengthSquared) : 0)
}

function polylineEdges(points, vertices, closed) {
  const edges = []
  for (let i = 0; i < points.length - (closed ? 0 : 1); i++) {
    const a = points[i], b = points[(i + 1) % points.length]
    const length = distance(a, b)
    if (!length) continue
    const bulge = vertices?.[i]?.bulge || 0
    if (!bulge) {
      edges.push({ a, b })
      continue
    }
    const offset = length * (1 - bulge * bulge) / (4 * bulge)
    const center = [(a[0] + b[0]) / 2 - (b[1] - a[1]) / length * offset,
      (a[1] + b[1]) / 2 + (b[0] - a[0]) / length * offset, a[2]]
    edges.push({ a, b, center, radius: distance(center, a), start: Math.atan2(a[1] - center[1], a[0] - center[0]), sweep: 4 * Math.atan(bulge) })
  }
  return edges
}

function entityEdges(geometry) {
  switch (geometry.type) {
    case "line":
    case "lwPolyline":
    case "polyline3d":
      return polylineEdges(snapPoints(geometry), geometry.vertices, geometry.closed)
    case "hatch":
      return (geometry.loops ?? []).flatMap(({ vertices }) => polylineEdges(
        (vertices ?? []).map(({ p }) => [p.x, p.y, geometry.elevation ?? 0]), vertices, true))
    case "circle":
    case "arc": {
      if (!(geometry.radius > 0)) return []
      const circle = geometry.type === "circle"
      const edge = { center: xyz(geometry.center), radius: geometry.radius, start: circle ? 0 : geometry.start,
        sweep: circle ? tau : positiveAngle(geometry.end - geometry.start) || tau, circle }
      return [{ ...edge, a: arcPoint(edge, 0), b: arcPoint(edge, 1) }]
    }
    default: return []
  }
}

function segmentIntersection(a, b) {
  const u = delta(a.b, a.a), v = delta(b.b, b.a)
  const determinant = cross(u, v)
  if (Math.abs(determinant) <= Math.hypot(...u) * Math.hypot(...v) * 1e-12) return []
  const difference = delta(b.a, a.a)
  const t = cross(difference, v) / determinant, s = cross(difference, u) / determinant
  if (t < 0 || t > 1 || s < 0 || s > 1) return []
  const p = interpolate(a.a, a.b, t), q = interpolate(b.a, b.b, s)
  return sameElevation(p, q) ? [p] : []
}

function sameElevation(a, b) {
  return Math.abs((a[2] ?? 0) - (b[2] ?? 0)) <= 1e-8 * Math.max(1, Math.abs(a[2] ?? 0), Math.abs(b[2] ?? 0))
}

function onArc(point, edge) {
  return angleFraction(edge, Math.atan2(point[1] - edge.center[1], point[0] - edge.center[0])) <= 1 + 1e-12
    && sameElevation(point, edge.center)
}

function lineArcIntersections(line, arc) {
  const direction = delta(line.b, line.a), fromCenter = delta(line.a, arc.center)
  const lengthSquared = dot(direction, direction)
  if (!lengthSquared) return []
  const nearest = -dot(fromCenter, direction) / lengthSquared
  const offsetSquared = arc.radius ** 2 - cross(direction, fromCenter) ** 2 / lengthSquared
  if (offsetSquared < 0) return []
  const offset = Math.sqrt(offsetSquared / lengthSquared)
  return [nearest - offset, nearest + offset].filter(t => t >= 0 && t <= 1)
    .map(t => interpolate(line.a, line.b, t)).filter(p => onArc(p, arc))
}

function arcIntersections(a, b) {
  if (!sameElevation(a.center, b.center)) return []
  const [dx, dy] = delta(b.center, a.center), d = Math.hypot(dx, dy)
  if (!d || d > a.radius + b.radius || d < Math.abs(a.radius - b.radius)) return []
  const along = (a.radius ** 2 - b.radius ** 2 + d ** 2) / (2 * d)
  const height = Math.sqrt(Math.max(0, a.radius ** 2 - along ** 2))
  return [-height, height].map(h => [a.center[0] + (along * dx - h * dy) / d,
    a.center[1] + (along * dy + h * dx) / d, a.center[2]]).filter(p => onArc(p, a) && onArc(p, b))
}

export function intersections(a, b) {
  if (a.center && b.center) return arcIntersections(a, b)
  if (a.center) return lineArcIntersections(b, a)
  if (b.center) return lineArcIntersections(a, b)
  return segmentIntersection(a, b)
}

// All distances are in model units. Auto favours a precise point only when it
// is close to the nearest edge, so a neighbouring line cannot steal a pick.
export function findSnap(point, entities, tolerance, mode = "auto") {
  if (mode === "off") return null
  const auto = mode === "auto"
  const accepts = type => auto || mode === type
  let nearest = null, nearestEdge = null
  const nearby = []
  function consider(type, position, edges = []) {
    if (!accepts(type) || !position.every(Number.isFinite)) return
    const offset = distance(point, position)
    if (offset > tolerance) return
    const hit = { type, point: position, edges, distance: offset }
    if (type === "edge") {
      if (!nearestEdge || offset < nearestEdge.distance) nearestEdge = hit
    } else if (!nearest || offset < nearest.distance || (offset === nearest.distance && type === "intersection")) nearest = hit
  }

  for (const { geometry } of entities) {
    if (!geometry) continue
    const edges = entityEdges(geometry)
    if (!edges.length) {
      for (const position of snapPoints(geometry)) consider("endpoint", position)
    }
    for (const edge of edges) {
      const projection = projectToEdge(point, edge)
      if (distance(point, projection) <= tolerance) {
        nearby.push(edge)
        consider("edge", projection, [edge])
        if (!edge.circle) {
          consider("endpoint", edge.a, [edge])
          consider("endpoint", edge.b, [edge])
          consider("midpoint", edge.center ? arcPoint(edge, 0.5) : interpolate(edge.a, edge.b, 0.5), [edge])
        }
      }
      if (edge.center) consider("center", edge.center, [edge])
    }
  }
  if (accepts("intersection")) {
    for (let i = 0; i < nearby.length; i++) {
      for (let j = i + 1; j < nearby.length; j++) {
        for (const position of intersections(nearby[i], nearby[j])) consider("intersection", position, [nearby[i], nearby[j]])
      }
    }
  }
  if (!nearest) return nearestEdge
  if (!nearestEdge || nearest.distance <= nearestEdge.distance + tolerance / 3) return nearest
  return nearestEdge
}
