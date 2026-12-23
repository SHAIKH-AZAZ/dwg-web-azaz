// Upload a DWG, convert it in the background, view it at /d/<id>.   npm start
// There is no login: whoever has a link can open that drawing.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { checkDwg, VERSION } from './src/format.js'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PORT = +(process.env.PORT ?? 3000), HOST = process.env.HOST ?? '127.0.0.1'
const DATA = path.resolve(process.env.DATA_DIR ?? path.join(ROOT, 'data'))
const MAX = +(process.env.MAX_MB ?? 200) * 1048576, TIMEOUT = +(process.env.TIMEOUT_S ?? 300) * 1000

// data/<id>/ holds meta.json, source.dwg or source.dxf, and drawing.cadb.gz
const file = (id, name) => path.join(DATA, id, name)
const readMeta = id => { try { return JSON.parse(fs.readFileSync(file(id, 'meta.json'), 'utf8')) } catch { return null } }
const writeMeta = (id, m) => { fs.writeFileSync(file(id, 'meta.tmp'), JSON.stringify(m)); fs.renameSync(file(id, 'meta.tmp'), file(id, 'meta.json')) }
class Refused extends Error { constructor(status, message) { super(message); this.status = status } }

// One conversion at a time: a large drawing can need over 3 GB of memory.
// It runs in its own process, so a damaged DWG cannot crash the server.
const queue = []
let running = null
async function next() {
  if (running || !queue.length) return
  const id = running = queue.shift(), meta = readMeta(id), out = file(id, 'drawing.cadb')
  try {
    writeMeta(id, { ...meta, status: 'converting' })
    await new Promise((ok, no) => execFile(process.execPath, [path.join(ROOT, 'src/node.js'), file(id, 'source.' + meta.type), out], { timeout: TIMEOUT, killSignal: 'SIGKILL', maxBuffer: 1e7 }, (e, _, err) => {
      if (!e) return ok()
      console.error(id, e.message)
      no(new Error(e.killed ? 'This drawing took too long to convert.' : /^Error: (.+)$/m.exec(err)?.[1] ?? 'This drawing could not be converted. It may be damaged.'))
    }))
    await pipeline(fs.createReadStream(out), createGzip(), fs.createWriteStream(out + '.gz'))
    writeMeta(id, { ...readMeta(id), status: 'ready', version: VERSION })
  } catch (e) {
    try { writeMeta(id, { ...readMeta(id), status: 'failed', error: e.message }) } catch (e2) { console.error(id, e2) }
  } finally { fs.rmSync(out, { force: true }); running = null; next() }
}

// A drawing converted by an older version is converted again when it is opened.
function fresh(id) {
  const meta = readMeta(id)
  if (meta?.status !== 'ready' || meta.version === VERSION || !fs.existsSync(file(id, 'source.' + meta.type))) return meta
  const again = { ...meta, status: 'queued' }
  writeMeta(id, again); queue.push(id); next()
  return readMeta(id)
}

async function upload(req) {
  // Browsers cannot send this header from another site without permission, which blocks cross-site uploads.
  if (!req.headers['x-file-name']) throw new Refused(400, 'The X-File-Name header is missing.')
  let name
  try { name = path.basename(decodeURIComponent(req.headers['x-file-name'])).slice(0, 200) } catch { throw new Refused(400, 'The file name is not valid.') }
  const type = /\.(dwg|dxf)$/i.exec(name)?.[1].toLowerCase()
  if (!type) throw new Refused(415, 'Only .dwg and .dxf files can be uploaded.')
  const big = () => new Refused(413, `The file is larger than ${MAX / 1048576} MB.`)
  if (+req.headers['content-length'] > MAX) throw big()
  const id = randomBytes(16).toString('base64url'), src = file(id, 'source.' + type)
  fs.mkdirSync(path.dirname(src), { recursive: true })
  try {
    let size = 0
    await pipeline(req, async function * (chunks) { for await (const c of chunks) { if ((size += c.length) > MAX) throw big(); yield c } }, fs.createWriteStream(src))
    if (type === 'dwg') {
      const fd = fs.openSync(src), head = Buffer.alloc(6)
      fs.readSync(fd, head, 0, 6, 0); fs.closeSync(fd)
      try { checkDwg(head) } catch (e) { throw new Refused(415, e.message) }
    }
    writeMeta(id, { name, type, status: 'queued', created: new Date().toISOString() })
  } catch (e) { fs.rmSync(path.dirname(src), { recursive: true, force: true }); throw e }
  queue.push(id); next()
  return id
}

// The schedule drawings linked to a plan. Saved here, so a shared link shows them too.
async function setSchedules(req, id) {
  // Browsers ask before sending JSON to another site, which blocks cross-site requests.
  if (!/^application\/json/.test(req.headers['content-type'])) throw new Refused(415, 'Send JSON.')
  let text = ''
  for await (const c of req) if ((text += c).length > 2000) throw new Refused(413, 'Too many schedules.')
  let ids
  try { ids = JSON.parse(text) } catch { throw new Refused(400, 'The list of schedules is not valid.') }
  if (!Array.isArray(ids) || ids.length > 20 || !ids.every(s => /^[\w-]{22}$/.test(s) && s !== id && readMeta(s))) throw new Refused(400, 'The list of schedules is not valid.')
  writeMeta(id, { ...readMeta(id), schedules: [...new Set(ids)] })
}

const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' }
const send = (res, status, body, more) => { res.writeHead(status, { ...HEAD, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...more }); res.end(JSON.stringify(body)) }
export const server = http.createServer(async (req, res) => {
  try {
    const url = req.url.split('?')[0], get = req.method === 'GET'
    if (get && /^\/(d\/[\w-]{22})?$/.test(url)) {
      res.writeHead(200, { ...HEAD, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
      return res.end(fs.readFileSync(path.join(ROOT, 'dist/online.html')))
    }
    if (req.method === 'POST' && url === '/api/drawings') return send(res, 201, { id: await upload(req) })
    const link = req.method === 'PUT' && /^\/api\/drawings\/([\w-]{22})\/schedules$/.exec(url)
    if (link && readMeta(link[1])) { await setSchedules(req, link[1]); return send(res, 200, {}) }
    const m = get && /^\/api\/drawings\/([\w-]{22})(\/cadb)?$/.exec(url), meta = m && fresh(m[1])
    if (!meta) throw new Refused(404, 'There is no drawing at this link.')
    if (!m[2]) return send(res, 200, { name: meta.name, status: meta.status, error: meta.error, version: meta.version, schedules: (meta.schedules ?? []).map(s => ({ id: s, name: readMeta(s)?.name })).filter(s => s.name), ahead: queue.includes(m[1]) ? queue.indexOf(m[1]) + 1 : 0 })
    if (meta.status !== 'ready') throw new Refused(409, 'This drawing is not ready yet.')
    res.writeHead(200, { ...HEAD, 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'gzip', 'Cache-Control': 'private, max-age=86400' })
    await pipeline(fs.createReadStream(file(m[1], 'drawing.cadb.gz')), res)
  } catch (e) {
    if (!(e instanceof Refused) && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(e)
    if (res.headersSent || res.destroyed) return res.destroy()
    // The rest of a refused upload is not read, so the connection cannot be reused.
    send(res, e.status ?? 500, { error: e instanceof Refused ? e.message : 'Something went wrong on the server.' }, { Connection: 'close' })
  }
})
server.requestTimeout = 30 * 60000 // slow uploads of large drawings

fs.mkdirSync(DATA, { recursive: true })
// Pick up whatever a restart interrupted.
for (const id of fs.readdirSync(DATA)) if (['queued', 'converting'].includes(readMeta(id)?.status)) queue.push(id)
server.listen(PORT, HOST, () => { console.log(`DWG viewer: http://${HOST}:${server.address().port}`); next() })
