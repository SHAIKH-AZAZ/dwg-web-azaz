// From cadcraft-tool by Saumil Jain (github.com/jsaumil/cadcraft-tool), unchanged apart from this line.
function xyz(point) {
  return [point.x, point.y, point.z ?? 0]
}

export function contains([left, bottom, right, top], [x, y]) {
  return x >= left && x <= right && y >= bottom && y <= top
}

function dimensionReference(geometry) {
  const { kind, p13, p14, defpt } = geometry
  const rotation = kind?.linear?.rotation
  if (!p13 || !p14 || !defpt || (!Number.isFinite(rotation) && kind !== "aligned")) return null

  const dx = p14.x - p13.x
  const dy = p14.y - p13.y
  const angle = rotation ?? Math.atan2(dy, dx)
  const ux = Math.cos(angle)
  const uy = Math.sin(angle)
  const raw = Math.abs(dx * ux + dy * uy)
  if (raw <= 1e-9) return null

  const project = (point) => {
    const distance = (point.x - defpt.x) * ux + (point.y - defpt.y) * uy
    return [defpt.x + distance * ux, defpt.y + distance * uy]
  }
  return [project(p13), project(p14)]
}

export function snapPoints(geometry) {
  switch (geometry.type) {
    case "line": return [xyz(geometry.a), xyz(geometry.b)]
    case "polyline3d": return geometry.points.map(xyz)
    case "lwPolyline": return geometry.vertices.map(({ p }) => [p.x, p.y, geometry.elevation ?? 0])
    case "arc": {
      const { center, radius, start, end } = geometry
      return [start, end].map((angle) => [
        center.x + radius * Math.cos(angle), center.y + radius * Math.sin(angle), center.z ?? 0,
      ])
    }
    case "dimension": {
      const ticks = dimensionReference(geometry)
      return ticks ? [
        xyz(geometry.p13), xyz(geometry.p14),
        ...ticks.map((point) => [...point, geometry.defpt.z ?? 0]),
      ] : []
    }
    default: return []
  }
}
