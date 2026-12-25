#!/usr/bin/env node
/**
 * HTML 整包打包器：把一个 HTML PPT / 静态站点目录打成「规范 deck.zip」，供 InfiGO 知识库「导入整包」上传。
 *
 * 用法：
 *   node scripts/pack-deck.cjs <源目录> [--out xx.deck.zip] [--title 标题] [--canvas 1280x720]
 *                             [--pages 01.html,02.html] [--entry index.html] [--manifest 已有 deck.json]
 *                             [--strip-data-uri] [--json]
 *
 * 规范（docs/deck-pack-format.md）：只约束外壳，不改页面内部——
 * 页面 HTML 原样进包，相对引用的资源按原目录结构原样保留，deck.json 记录页序/标题/画布。
 * 无 deck.json 时也可自动推断：根目录多个 .html → 按自然序逐页；唯一 index.html → 入口站点。
 */
const fs = require('fs')
const path = require('path')
const pack = require('./deck-pack-core.cjs')

function parseArgs(argv) {
  const args = { src: '', out: '', title: '', canvas: '', pages: '', entry: '', manifest: '', stripDataUri: false, json: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (!a.startsWith('--')) { if (!args.src) args.src = a; continue }
    const key = a.replace(/^--/, '')
    if (key === 'strip-data-uri') { args.stripDataUri = true; continue }
    if (key === 'json') { args.json = true; continue }
    const val = argv[i + 1] || ''
    i += 1
    if (key === 'out') args.out = val
    else if (key === 'title') args.title = val
    else if (key === 'canvas') args.canvas = val
    else if (key === 'pages') args.pages = val
    else if (key === 'entry') args.entry = val
    else if (key === 'manifest') args.manifest = val
    else throw new Error(`未知参数：--${key}`)
  }
  return args
}

/** 递归收集目录文件为 Map<相对路径, Buffer>，跳过系统垃圾与常见本地产物 */
function collectDir(dir) {
  const files = new Map()
  const walk = (cur, rel) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === '.DS_Store' || ent.name === 'Thumbs.db' || ent.name === '__MACOSX' || ent.name.startsWith('._')) continue
      const abs = path.join(cur, ent.name)
      const nextRel = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) { walk(abs, nextRel); continue }
      if (!ent.isFile()) continue
      files.set(nextRel, fs.readFileSync(abs))
    }
  }
  walk(dir, '')
  return files
}

function parseCanvas(raw) {
  const m = String(raw || '').match(/^(\d+)\s*[x×X*]\s*(\d+)$/)
  if (!m) return null
  return { width: Number(m[1]), height: Number(m[2]) }
}

/**
 * 把 HTML 里内联的 data: URI 抽成 assets 文件并改回相对路径（无损，仅减小 HTML 体积、方便资源复用）。
 * 返回改动后的文件 Map 与抽取数量。
 */
function extractDataUris(files) {
  const out = new Map(files)
  const mimeExt = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg',
    'font/woff': 'woff', 'font/woff2': 'woff2', 'font/ttf': 'ttf', 'font/otf': 'otf',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg',
  }
  let count = 0
  for (const [file, buf] of [...out.entries()]) {
    if (!/\.html?$/i.test(file)) continue
    if (buf.length > 24 * 1024 * 1024) continue
    let text = buf.toString('utf8')
    const dir = path.dirname(file) === '.' ? '' : `${path.dirname(file)}/`
    const re = /data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]{2000,})/g
    let changed = false
    text = text.replace(re, (all, mime, b64) => {
      const type = String(mime).toLowerCase().split(';')[0]
      const ext = mimeExt[type]
      if (!ext) return all
      const clean = String(b64).replace(/\s+/g, '')
      let data
      try { data = Buffer.from(clean, 'base64') } catch { return all }
      if (!data.length) return all
      const assetName = `assets/inline-${String(count + 1).padStart(3, '0')}.${ext}`
      out.set(`${dir}${assetName}`, data)
      count += 1
      changed = true
      return assetName
    })
    if (changed) out.set(file, Buffer.from(text, 'utf8'))
  }
  return { files: out, count }
}

function run() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.src) {
    console.error('用法：node scripts/pack-deck.cjs <源目录> [--out xx.deck.zip] [--title 标题] [--canvas 1280x720] [--pages 01.html,02.html] [--entry index.html]')
    process.exit(1)
  }
  const srcDir = path.resolve(args.src)
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) throw new Error(`源目录不存在：${srcDir}`)
  let files = collectDir(srcDir)
  if (!files.size) throw new Error('目录里没有文件')

  // 显式 --manifest 时优先用它（可沿用已有 deck.json 的页序/画布）
  if (args.manifest) {
    const manifestPath = path.resolve(args.manifest)
    if (!fs.existsSync(manifestPath)) throw new Error(`manifest 不存在：${manifestPath}`)
    files.set('deck.json', fs.readFileSync(manifestPath))
  } else if (args.pages || args.entry) {
    // 命令行给出了页序或入口：生成一份 deck.json 覆盖自动推断
    const pages = args.pages ? args.pages.split(',').map((s) => s.trim()).filter(Boolean) : []
    const deck = {
      format: pack.DECK_FORMAT,
      ...(args.title ? { title: args.title } : {}),
      ...(args.canvas ? { canvas: parseCanvas(args.canvas) || { width: 1280, height: 720 } } : {}),
      ...(pages.length ? { pages: pages.map((file, i) => ({ id: `p${String(i + 1).padStart(2, '0')}`, file })) } : {}),
      ...(args.entry ? { entry: args.entry } : {}),
    }
    files.set('deck.json', Buffer.from(JSON.stringify(deck, null, 2), 'utf8'))
  } else if (args.canvas && files.has('deck.json')) {
    // 只给了画布：把画布合并进已有 deck.json
    try {
      const raw = JSON.parse(files.get('deck.json').toString('utf8'))
      raw.canvas = parseCanvas(args.canvas) || raw.canvas
      files.set('deck.json', Buffer.from(JSON.stringify(raw, null, 2), 'utf8'))
    } catch { /* 已有 deck.json 损坏时保持原样，交给 buildManifest 报错 */ }
  }

  let stripped = files
  if (args.stripDataUri) {
    const res = extractDataUris(files)
    stripped = res.files
    if (res.count) console.log(`已抽取 ${res.count} 处内联 data URI 到 assets/`)
  }

  const { manifest, files: normalized } = pack.buildManifest(stripped, { title: args.title || path.basename(srcDir) })
  const zip = pack.zipDeck(manifest, normalized)
  const outFile = path.resolve(args.out || path.join(srcDir, '..', `${path.basename(srcDir)}.deck.zip`))
  fs.writeFileSync(outFile, zip)

  const report = {
    ok: true,
    out: outFile,
    title: manifest.title,
    mode: manifest.mode,
    canvas: manifest.canvas,
    pages: manifest.pages.map((p) => ({ id: p.id, file: p.file, title: p.title })),
    stats: { ...manifest.stats, zipBytes: zip.length },
    brokenRefs: manifest.brokenRefs,
    warnings: manifest.warnings,
  }
  if (args.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`已生成：${outFile}`)
    console.log(`  ${report.pages.length} 页 · ${report.stats.fileCount} 个文件 · zip ${(zip.length / 1024).toFixed(1)} KB · ${manifest.mode === 'entry' ? '入口站点' : '多页'}`)
    for (const p of report.pages) console.log(`  - ${p.id}  ${p.file}  ${p.title}`)
    if (manifest.brokenRefs.length) {
      console.log(`  提示：${manifest.brokenRefs.length} 个相对引用在包内找不到目标（多为运行时拼接，可忽略）`)
      for (const r of manifest.brokenRefs.slice(0, 8)) console.log(`    · ${r.file} → ${r.ref}`)
    }
  }
}

try {
  run()
} catch (err) {
  console.error(`打包失败：${err.message || err}`)
  process.exit(1)
}
