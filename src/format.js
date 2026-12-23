// .cadb file: "CADB" | u32 jsonBytes | u32 posFloats | u32 owners | json (padded to 4) | Float32 positions | Uint32 owners
// Raise this when convert.js stores something new: the server then converts its drawings again.
export const VERSION = 4
export function encode({ head, pos, owner }) {
  const j = new TextEncoder().encode(JSON.stringify(head)), pad = (4 - j.length % 4) % 4
  const buf = new ArrayBuffer(16 + j.length + pad + pos.byteLength + owner.byteLength), u8 = new Uint8Array(buf)
  u8.set([67, 65, 68, 66]); new Uint32Array(buf, 4, 3).set([j.length, pos.length, owner.length])
  u8.set(j, 16)
  const o = 16 + j.length + pad
  new Float32Array(buf, o, pos.length).set(pos); new Uint32Array(buf, o + pos.byteLength, owner.length).set(owner)
  return buf
}
export function decode(buf) {
  const u8 = new Uint8Array(buf)
  if (buf.byteLength < 16 || String.fromCharCode(...u8.subarray(0, 4)) !== 'CADB') throw new Error('Not a .cadb file')
  const [nj, np, no] = new Uint32Array(buf, 4, 3), o = 16 + nj + (4 - nj % 4) % 4
  const head = JSON.parse(new TextDecoder().decode(u8.subarray(16, 16 + nj)))
  if (!head.spaces) { // version 1 files hold model space only
    const { groups, texts, origin, bounds } = head
    head.spaces = [{ name: 'Model', groups, texts, origin, bounds, viewports: [] }]
  }
  return { head, pos: new Float32Array(buf, o, np), owner: new Uint32Array(buf, o + np * 4, no) }
}
export function checkDwg(bytes) {
  const v = String.fromCharCode(...new Uint8Array(bytes).subarray(0, 6))
  if (!/^AC\d{4}$/.test(v)) throw new Error('This is not a DWG file (or it is an AutoCAD version older than R13).')
  return v
}
// Annotations: their lines are not something to measure to.
export const NOTE = /^(HATCH|DIMENSION|LEADER|MULTILEADER)$/
