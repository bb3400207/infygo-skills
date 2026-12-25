/**
 * HTML 整包（html-ppt-deck）解析与打包：零依赖的 zip 读写 + deck.json 规范校验 + 无 deck.json 时的自动推断。
 *
 * 规范（docs/deck-pack-format.md）：
 *   xxx.deck.zip
 *   ├── deck.json              ← 唯一约定文件：格式、标题、画布、页序
 *   ├── pages/ 或根目录 *.html  ← 页面原样，不改写 CSS/JS
 *   └── assets/ …             ← 页面相对引用的资源原样保留
 *
 * 只约束外壳，不改页面内部：zip 内的文件按原路径原样保存，渲染时每个页面独立 iframe 按自己的相对路径加载资源。
 */
const zlib = require('zlib')

const DECK_FORMAT = 'html-ppt-deck/1'
const DECK_FORMAT_PREFIX = 'html-ppt-deck/'
// 整包体积与文件数上限（nginx 侧 client_max_body_size 按 50m 配置，留出余量取 40MB）
const MAX_DECK_BYTES = 40 * 1024 * 1024
const MAX_DECK_FILES = 2000
const MAX_DECK_FILE_BYTES = 24 * 1024 * 1024
const MAX_MANIFEST_BYTES = 512 * 1024

const MIME_BY_EXT = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  wasm: 'application/wasm',
  pdf: 'application/pdf',
}

function mimeOf(path) {
  const ext = String(path || '').split('.').pop().toLowerCase()
  return MIME_BY_EXT[ext] || 'application/octet-stream'
}

function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), 'zh-CN', { numeric: true, sensitivity: 'base' })
}

// ── CRC32 ─────────────────────────────────────────────────────────
let crcTable = null
function makeCrcTable() {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
}
function crc32(buf) {
  if (!crcTable) crcTable = makeCrcTable()
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

// ── zip 读 ────────────────────────────────────────────────────────
function findEocd(buf) {
  const min = 22
  const limit = Math.min(buf.length, min + 0xffff)
  for (let i = buf.length - min; i >= buf.length - limit && i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i
  }
  return -1
}

/** 清理 zip 内路径：反斜杠归一、去掉 . 与 // 段、丢弃目录项与可疑路径（.. 穿越、绝对路径、macOS 元数据） */
function cleanZipPath(raw) {
  let p = String(raw || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
  if (!p || p.endsWith('/')) return ''
  const segs = p.split('/').filter((s) => s && s !== '.')
  if (!segs.length || segs.some((s) => s === '..')) return ''
  if (segs[0] === '__MACOSX') return ''
  const base = segs[segs.length - 1]
  if (base === '.DS_Store' || base === 'Thumbs.db' || base.startsWith('._')) return ''
  return segs.join('/')
}

/**
 * 读取 zip 为 Map<path, Buffer>。
 * 只支持 store(0) / deflate(8)，拒绝加密与 ZIP64（整包大小远小于 4GB）。
 */
function readZip(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (buf.length < 22) throw new Error('压缩包内容无效')
  const eocd = findEocd(buf)
  if (eocd < 0) throw new Error('不是有效的 zip 压缩包')
  const total = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error('不支持 ZIP64 压缩包')
  if (cdOffset + cdSize > buf.length) throw new Error('压缩包目录损坏')
  if (total > MAX_DECK_FILES) throw new Error(`整包文件数超过 ${MAX_DECK_FILES} 个上限`)

  const files = new Map()
  let offset = cdOffset
  let totalBytes = 0
  for (let i = 0; i < total; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error('压缩包目录损坏')
    const flags = buf.readUInt16LE(offset + 8)
    const method = buf.readUInt16LE(offset + 10)
    const crc = buf.readUInt32LE(offset + 16)
    const csize = buf.readUInt32LE(offset + 20)
    const usize = buf.readUInt32LE(offset + 24)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    const localOffset = buf.readUInt32LE(offset + 42)
    if (csize === 0xffffffff || usize === 0xffffffff) throw new Error('不支持 ZIP64 压缩包')
    if (flags & 0x1) throw new Error('不支持加密的压缩包')
    const name = buf.slice(offset + 46, offset + 46 + nameLen).toString('utf8')
    offset += 46 + nameLen + extraLen + commentLen
    const path = cleanZipPath(name)
    if (!path) continue
    if (usize > MAX_DECK_FILE_BYTES) throw new Error(`单文件超过 ${Math.round(MAX_DECK_FILE_BYTES / (1024 * 1024))}MB 上限：${path}`)
    if (localOffset + 30 > buf.length) throw new Error('压缩包条目偏移损坏')
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('压缩包条目损坏')
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lNameLen + lExtraLen
    const raw = buf.slice(dataStart, dataStart + csize)
    if (dataStart + csize > buf.length) throw new Error('压缩包条目被截断')
    let data
    if (method === 0) data = raw
    else if (method === 8) { try { data = zlib.inflateRawSync(raw) } catch { throw new Error(`解压失败：${path}`) } }
    else throw new Error(`不支持的压缩方式（${method}）：${path}`)
    if (crc32(data) !== crc) throw new Error(`文件校验失败：${path}`)
    totalBytes += data.length
    if (totalBytes > MAX_DECK_BYTES) throw new Error(`整包解压后超过 ${Math.round(MAX_DECK_BYTES / (1024 * 1024))}MB 上限`)
    files.set(path, data)
  }
  return files
}

// ── zip 写 ────────────────────────────────────────────────────────
function dosDateTime(date = new Date()) {
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f)
  const day = (((date.getFullYear() - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f)
  return { time, day }
}

/** 打包 zip：默认对可压缩内容用 deflate，压缩后变大的用 store；路径用 UTF-8（flag 0x800） */
function writeZip(entries) {
  const { time, day } = dosDateTime()
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const path = String(entry.path || '').replace(/\\/g, '/')
    if (!path) continue
    const nameBuf = Buffer.from(path, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data == null ? '' : entry.data), 'utf8')
    const crc = crc32(data)
    let method = 0
    let body = data
    if (data.length > 64) {
      const deflated = zlib.deflateRawSync(data, { level: 6 })
      if (deflated.length < data.length) { method = 8; body = deflated }
    }
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(day, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, nameBuf, body)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(day, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += local.length + nameBuf.length + body.length
  }
  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralBuf, eocd])
}

// ── deck.json 规范 ────────────────────────────────────────────────
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 若所有文件都在同一个顶层目录下，剥掉这层根目录（整包目录打包时常见） */
function stripCommonRoot(files) {
  const paths = [...files.keys()]
  if (!paths.length) return files
  if (paths.some((p) => !p.includes('/'))) return files
  const first = paths[0].split('/')[0]
  if (!paths.every((p) => p.startsWith(`${first}/`))) return files
  const next = new Map()
  for (const [p, data] of files) next.set(p.slice(first.length + 1), data)
  return next
}

function titleOfHtml(text, fallback) {
  const src = String(text || '')
  const t = src.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  if (t && t.replace(/<[^>]+>/g, '').trim()) return t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)
  const h1 = src.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]
  if (h1 && h1.replace(/<[^>]+>/g, '').trim()) return h1.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120)
  const stem = String(fallback || '').split('/').pop().replace(/\.html?$/i, '')
  return stem || '未命名页面'
}

function pathDir(p) {
  const i = String(p).indexOf('/')
  return i < 0 ? '' : String(p).slice(0, i)
}

function resolveRef(fromFile, ref) {
  let r = String(ref || '').split(/[?#]/)[0]
  try { r = decodeURIComponent(r) } catch { /* 保留原样 */ }
  r = r.replace(/\\/g, '/').trim()
  if (!r) return ''
  if (r.startsWith('/')) return r.replace(/^\/+/, '').replace(/\/+/g, '/')
  const base = pathDir(fromFile).split('/').filter(Boolean)
  for (const seg of r.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') base.pop()
    else base.push(seg)
  }
  return base.join('/')
}

/**
 * 扫描每个 HTML / CSS 里的相对引用，找出压缩包里不存在的目标。
 * 只是告警（有些引用是运行时拼接的），不拦截导入。
 */
function scanBrokenRefs(files) {
  const refRe = /\b(?:src|href|poster|data-src)\s*=\s*["']([^"']+)["']|url\(\s*["']?([^"')]+)["']?\s*\)/gi
  const broken = []
  const seen = new Set()
  for (const [file, data] of files) {
    if (!/\.(html?|css|mjs?)$/i.test(file)) continue
    if (data.length > 2 * 1024 * 1024) continue
    const text = data.toString('utf8')
    let m
    refRe.lastIndex = 0
    while ((m = refRe.exec(text))) {
      const ref = (m[1] || m[2] || '').trim()
      if (!ref) continue
      if (/^(https?:)?\/\//i.test(ref) || /^(data|blob|mailto|tel|javascript|about):/i.test(ref) || ref.startsWith('#')) continue
      const target = resolveRef(file, ref)
      if (!target) continue
      if (files.has(target)) continue
      const key = `${file} -> ${ref}`
      if (seen.has(key)) continue
      seen.add(key)
      broken.push({ file, ref })
    }
  }
  return broken
}

function toPages(rawPages, files, baseDir) {
  const out = []
  for (let i = 0; i < rawPages.length; i += 1) {
    const raw = rawPages[i]
    let file = ''
    let title = ''
    let id = ''
    if (typeof raw === 'string') file = raw
    else if (raw && typeof raw === 'object') {
      file = String(raw.file || raw.src || raw.url || '')
      title = String(raw.title || '')
      id = String(raw.id || '')
    }
    file = file.replace(/\\/g, '/').replace(/^\.\//, '')
    if (baseDir && !file.includes('/')) file = `${baseDir}/${file}`
    if (!file || !files.has(file)) throw new Error(`deck.json 里的页面不存在：${file || `第 ${i + 1} 项`}`)
    out.push({
      id: id || `p${String(i + 1).padStart(2, '0')}`,
      file,
      title: title.trim() || titleOfHtml(files.get(file).toString('utf8'), file),
    })
  }
  return out
}

function normalizeManifest(raw, files, fallbackTitle) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const format = String(src.format || '').trim()
  if (!format) throw new Error('deck.json 缺少 format')
  if (!format.startsWith(DECK_FORMAT_PREFIX)) throw new Error(`不支持的整包格式：${format}`)
  const title = String(src.title || '').trim().slice(0, 120) || fallbackTitle || '未命名整页'
  const canvasRaw = src.canvas && typeof src.canvas === 'object' ? src.canvas : {}
  const width = Number(canvasRaw.width) > 0 ? Math.round(Number(canvasRaw.width)) : 1280
  const height = Number(canvasRaw.height) > 0 ? Math.round(Number(canvasRaw.height)) : 720
  const baseDir = typeof src.baseDir === 'string' ? src.baseDir.replace(/^\/+|\/+$/g, '') : ''

  let pages = []
  if (Array.isArray(src.pages) && src.pages.length) pages = toPages(src.pages, files, baseDir)
  let entry = typeof src.entry === 'string' ? src.entry.replace(/\\/g, '/').replace(/^\.\//, '') : ''
  if (baseDir && entry && !entry.includes('/')) entry = `${baseDir}/${entry}`
  if (entry && !files.has(entry)) throw new Error(`deck.json 里的 entry 不存在：${entry}`)
  if (!pages.length && !entry) throw new Error('deck.json 需要提供 pages 或 entry')
  const mode = pages.length ? 'pages' : 'entry'
  if (!pages.length) {
    const entryPortion = [entry, ...expandEntryRefs(entry, files)]
    pages = entryPortion.map((file) => ({ id: '', file, title: titleOfHtml(files.get(file).toString('utf8'), file) }))
      .map((p, i) => ({ id: `p${String(i + 1).padStart(2, '0')}`, ...p }))
  }

  return { format, title, canvas: { width, height }, mode, entry: mode === 'entry' ? entry : '', pages }
}

/** 入口页里 <a href> / <iframe src> 指向的同包 .html（按出现顺序），用于组合式站点导航 */
function expandEntryRefs(entry, files) {
  const out = []
  try {
    const html = files.get(entry).toString('utf8')
    const re = /(?:href|src)\s*=\s*["']([^"']+\.html?[^"']*)["']/gi
    let m
    const seen = new Set([entry])
    while ((m = re.exec(html))) {
      const target = resolveRef(entry, m[1])
      if (target && files.has(target) && !seen.has(target)) { seen.add(target); out.push(target) }
    }
  } catch { /* 入口解析失败时只保留入口页 */ }
  return out
}

/** 无 deck.json 时按目录约定推断：根目录多个 html → 按自然序逐页；单个 index.html + 其它 html → 入口站点；其余单页 */
function inferManifest(files, fallbackTitle) {
  const paths = [...files.keys()]
  const htmls = paths.filter((p) => /\.html?$/i.test(p)).sort(naturalCompare)
  if (!htmls.length) throw new Error('压缩包里没有可用的 HTML 页面')
  const rootHtmls = htmls.filter((p) => !p.includes('/'))
  const depth = (p) => p.split('/').length
  let pages = []
  let entry = ''
  if (rootHtmls.length > 1) {
    pages = rootHtmls.map((file, i) => ({ id: `p${String(i + 1).padStart(2, '0')}`, file, title: titleOfHtml(files.get(file).toString('utf8'), file) }))
  } else if (rootHtmls.length === 1) {
    const only = rootHtmls[0]
    const deeper = htmls.filter((p) => p !== only)
    const isIndex = /^index\.html?$/i.test(only)
    if (isIndex && deeper.length) entry = only
    else pages = [{ id: 'p01', file: only, title: titleOfHtml(files.get(only).toString('utf8'), only) }]
  } else {
    const shallow = htmls.slice().sort((a, b) => depth(a) - depth(b) || naturalCompare(a, b))
    entry = shallow[0]
  }
  // 入口站点：以入口页作为首页，再把它深度遍历到的其它 html 按自然序补成后续导航页（单页站点自然只有一页）
  if (entry) {
    const seen = new Set([entry])
    const nav = [entry]
    try {
      const html = files.get(entry).toString('utf8')
      const re = /(?:href|src)\s*=\s*["']([^"']+\.html?[^"']*)["']/gi
      let m
      while ((m = re.exec(html))) {
        const target = resolveRef(entry, m[1])
        if (target && files.has(target) && !seen.has(target)) { seen.add(target); nav.push(target) }
      }
    } catch { /* 入口解析失败时只用入口页 */ }
    for (const p of htmls) if (!seen.has(p)) { seen.add(p); nav.push(p) }
    pages = nav.map((file, i) => ({ id: `p${String(i + 1).padStart(2, '0')}`, file, title: titleOfHtml(files.get(file).toString('utf8'), file) }))
  }
  const mode = entry ? 'entry' : 'pages'
  const title = String(fallbackTitle || '').trim() || titleOfHtml(files.get(pages[0].file).toString('utf8'), pages[0].file)
  return {
    format: DECK_FORMAT,
    title,
    canvas: { width: 1280, height: 720 },
    mode,
    entry: entry || '',
    pages,
  }
}

/** 把原始文件 Map + 可选 deck.json 解析成规范化的 manifest（含统计与告警） */
function buildManifest(files, opts = {}) {
  const stripped = stripCommonRoot(files)
  const manifestFile = stripped.get('deck.json')
  let manifest
  if (manifestFile) {
    let raw
    try { raw = JSON.parse(manifestFile.toString('utf8')) } catch { throw new Error('deck.json 不是合法的 JSON') }
    manifest = normalizeManifest(raw, stripped, opts.title)
  } else {
    manifest = inferManifest(stripped, opts.title)
  }
  const totalBytes = [...stripped.values()].reduce((sum, b) => sum + b.length, 0)
  const broken = scanBrokenRefs(stripped)
  const warnings = []
  if (manifestFile) warnings.push('deck.json 已作为页面资源保留，不影响页面内引用')
  if (broken.length) warnings.push(`有 ${broken.length} 个相对引用在包内找不到目标`)
  return {
    files: stripped,
    manifest: {
      ...manifest,
      format: manifest.format || DECK_FORMAT,
      stats: { fileCount: stripped.size, totalBytes, htmlCount: [...stripped.keys()].filter((p) => /\.html?$/i.test(p)).length },
      brokenRefs: broken,
      warnings,
      packedAt: Date.now(),
    },
  }
}

/** 解析整包 zip：返回 { manifest, files }；不合法直接抛错（错误信息给用户看） */
function parseDeckZip(buffer, opts = {}) {
  if (!buffer || !buffer.length) throw new Error('压缩包内容为空')
  if (buffer.length > MAX_DECK_BYTES) throw new Error(`压缩包超过 ${Math.round(MAX_DECK_BYTES / (1024 * 1024))}MB 上限`)
  const files = readZip(buffer)
  if (!files.size) throw new Error('压缩包里没有文件')
  return buildManifest(files, opts)
}

/** 把文件集合打包成 zip（export / 命令行打包器共用）：deck.json 总是放在最前 */
function zipDeck(manifest, files) {
  const entries = []
  const deckJson = JSON.stringify({
    format: manifest.format || DECK_FORMAT,
    title: manifest.title,
    canvas: manifest.canvas,
    pages: manifest.pages,
    ...(manifest.mode === 'entry' ? { entry: manifest.entry } : {}),
  }, null, 2)
  entries.push({ path: 'deck.json', data: Buffer.from(deckJson, 'utf8') })
  for (const [path, data] of files) {
    if (path === 'deck.json') continue
    entries.push({ path, data })
  }
  return writeZip(entries)
}

module.exports = {
  DECK_FORMAT,
  DECK_FORMAT_PREFIX,
  MAX_DECK_BYTES,
  MAX_DECK_FILES,
  MAX_DECK_FILE_BYTES,
  MAX_MANIFEST_BYTES,
  mimeOf,
  naturalCompare,
  crc32,
  cleanZipPath,
  readZip,
  writeZip,
  resolveRef,
  scanBrokenRefs,
  stripCommonRoot,
  normalizeManifest,
  inferManifest,
  buildManifest,
  parseDeckZip,
  zipDeck,
  titleOfHtml,
  escapeRe,
}
