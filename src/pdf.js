// Writes the chosen part of the current space as a one-page vector PDF.
const MM = 72 / 25.4, EXTRA = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'
export const PAPER = { A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189] }

// Returns { bytes, scale, lost }: scale is drawing units per paper millimetre, lost counts characters Helvetica lacks.
export async function pdf(v, [x0, y0, x1, y1], { paper = 'A3', black = false } = {}) {
  const { pos, head } = v.scene, w = x1 - x0, h = y1 - y0
  const [short, long] = PAPER[paper].map(n => n * MM), W = w > h ? long : short, H = w > h ? short : long, edge = 10 * MM
  const S = Math.min((W - 2 * edge) / w, (H - 2 * edge) / h), out = [], n = a => a.toFixed(2)
  const main = { space: v.space, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, scale: S, mx: W / 2, my: H / 2, clip: [W / 2 - w * S / 2, H / 2 - h * S / 2, w * S, h * S] }
  const views = [main, ...v.windows.map(({ vp, frozen }) => {
    const mx = (vp.x - main.cx) * S + main.mx, my = (vp.y - main.cy) * S + main.my, a = vp.w * S, b = vp.h * S
    return { space: head.spaces[0], frozen, cx: vp.cx, cy: vp.cy, scale: S * vp.scale, mx, my, clip: [mx - a / 2, my - b / 2, a, b] }
  })]
  const ink = (c, fill) => {
    let rgb = c === -1 || c === 0xffffff ? [0, 0, 0] : [c >> 16 & 255, c >> 8 & 255, c & 255].map(q => q / 255)
    if (black) rgb = fill ? Array(3).fill(0.6 + 0.3 * (rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11)) : [0, 0, 0]
    return rgb.map(q => q.toFixed(3)).join(' ')
  }
  let lost = 0
  const latin = s => [...s].map(ch => {
    let c = ch.codePointAt(0)
    if (c > 255 || (c > 127 && c < 160)) { const i = EXTRA.indexOf(ch); if (i < 0) { lost++; c = 63 } else c = 128 + i }
    return c < 32 ? ' ' : c === 40 || c === 41 || c === 92 || c > 126 ? '\\' + c.toString(8).padStart(3, '0') : String.fromCharCode(c)
  }).join('')
  out.push(`q ${main.clip.map(n).join(' ')} re W n 0.3 w 1 J 1 j`)
  for (const V of views) {
    const [a, b, c, d] = V.clip, X = x => (x - V.cx) * V.scale + V.mx, Y = y => (y - V.cy) * V.scale + V.my
    const L = Math.max(a, main.clip[0]), B = Math.max(b, main.clip[1]), R = Math.min(a + c, main.clip[0] + main.clip[2]), T = Math.min(b + d, main.clip[1] + main.clip[3])
    if (L >= R || B >= T) continue
    out.push(`q ${V.clip.map(n).join(' ')} re W n`)
    for (const g of V.space.groups) {
      if (!v.shown(V, g.layer)) continue
      const fill = g.kind === 'fill', st = fill ? 6 : 4
      out.push(fill ? ink(g.color, true) + ' rg' : ink(g.color) + ' RG')
      let last = '', open = 0
      for (let i = g.first * 2, end = i + g.count * 2; i < end; i += st) {
        const p = []
        for (let k = 0; k < st; k += 2) p.push(X(pos[i + k]), Y(pos[i + k + 1]))
        const xs = p.filter((_, k) => !(k % 2)), ys = p.filter((_, k) => k % 2)
        if (Math.min(...xs) > R || Math.max(...xs) < L || Math.min(...ys) > T || Math.max(...ys) < B) continue
        const q = p.map(n), from = q[0] + ' ' + q[1], to = q[2] + ' ' + q[3]
        if (fill) out.push(`${from} m ${to} l ${q[4]} ${q[5]} l h`)
        else { if (from !== last) out.push(from + ' m'); out.push(to + ' l'); last = to }
        if (++open > 2000) { out.push(fill ? 'f' : 'S'); open = 0; last = '' } // keeps each path small for the reader
      }
      if (open) out.push(fill ? 'f' : 'S')
    }
    const x = v.ctx
    x.save(); x.font = '139.7px Arial, "Liberation Sans", sans-serif' // the layout the viewer uses: 100 px capitals
    for (const t of V.space.texts) {
      if (!v.shown(V, t.l)) continue
      const k = t.h * V.scale / 100, px = X(t.x), py = Y(t.y), lines = t.lines ??= v.wrap(x, t), gap = 166.7 * t.ls, m = lines.length - 1
      const reach = 100 * k * t.s.length * 1.2 * Math.max(1, t.w) + (t.wrap || 0) * V.scale + 100 * k * lines.length * 2
      if (px + reach < L || px - reach > R || py + reach < B || py - reach > T) continue
      const wide = t.fit ? t.fit * V.scale / k / (x.measureText(t.s).width || 1) : t.w, cos = Math.cos(t.r), sin = Math.sin(t.r)
      let y = t.v === 3 ? 100 : t.v === 2 ? 50 - m * gap / 2 : t.v === 1 && !t.m ? -30 : -m * gap
      out.push(ink(t.c) + ' rg BT /F ' + (139.7 * k).toFixed(3) + ' Tf')
      for (const s of lines) {
        const back = -x.measureText(s).width * wide * k * t.a / 2, down = y * k
        out.push(`${[cos * wide, sin * wide, -sin, cos].map(q => q.toFixed(5)).join(' ')} ${n(px + cos * back + sin * down)} ${n(py + sin * back - cos * down)} Tm (${latin(s)}) Tj`)
        y += gap
      }
      out.push('ET')
    }
    x.restore(); out.push('Q')
  }
  out.push('Q')
  const zip = new Uint8Array(await new Response(new Blob([out.join('\n')]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer())
  const objects = [
    ['<</Type/Catalog/Pages 2 0 R>>'], ['<</Type/Pages/Kids[3 0 R]/Count 1>>'],
    [`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${n(W)} ${n(H)}]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>`],
    [`<</Length ${zip.length}/Filter/FlateDecode>>stream\n`, zip, '\nendstream'],
    ['<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>']]
  const enc = new TextEncoder(), parts = [], table = []
  let size = 0
  const put = p => { const u = typeof p === 'string' ? enc.encode(p) : p; parts.push(u); size += u.length }
  put('%PDF-1.4\n')
  objects.forEach((o, i) => { table.push(size); put(`${i + 1} 0 obj\n`); o.forEach(put); put('\nendobj\n') })
  const start = size
  put(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`)
  return { bytes: new Blob(parts, { type: 'application/pdf' }), scale: MM / S, lost }
}
