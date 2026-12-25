# HTML 整包规范（html-ppt-deck/1）

把任何形态的 HTML 演示 / 静态站点整理成一个可上传的 `deck.zip`，InfiGO 知识库「导入整包」按这个约定读取。
**规范只约束外壳，不改写页面内部**：页面 HTML 原样进包，CSS/JS/动效不碰，相对引用的资源按原目录结构原样保留。

## 包结构

```
xxx.deck.zip
├── deck.json              ← 唯一约定文件：格式、标题、画布、页序
├── pages/ 或根目录 *.html  ← 页面原样（不拆页、不加作用域、不改 CSS/JS）
└── assets/ …              ← 页面相对引用的图片 / 字体 / 脚本 / 样式，原路径保留
```

`deck.json` 字段（全部可选，除 `format`）：

| 字段 | 说明 |
|---|---|
| `format` | 固定 `html-ppt-deck/1`（缺省或非该前缀会被拒绝） |
| `title` | 包标题，缺省取第一页 `title`/文件名 |
| `canvas` | 画布尺寸，缺省 `{ "width": 1280, "height": 720 }`，用于播放器按比例缩放 |
| `pages` | 页序数组，元素可以是 `"pages/01.html"` 或 `{ "file": "...", "title": "..." }`；路径必须在包内 |
| `entry` | 入口 HTML（整个站点当一页时用，与 `pages` 二选一） |
| `baseDir` | 页面相对路径的基准目录（可选） |

zip 内所有文件都在同一个顶层目录时（整目录打包常见），读取时会自动剥掉这层根目录。
`deck.json` 可省略——没有它时按目录推断：

- 根目录多个 `.html` → 按自然序逐页；
- 唯一 `index.html` 且还有其它 `.html` → 入口站点（`entry`）；
- 唯一 `.html` → 单页。

## 打包

命令行（推荐，deflate 压缩）：

```bash
# 从源目录自动识别并打包
node scripts/pack-deck.cjs <源目录> --out xxx.deck.zip

# 显式指定页序 / 画布 / 标题
node scripts/pack-deck.cjs <源目录> --pages pages/01.html,pages/02.html --canvas 1600x900 --title "产教数智融合基座" \
  --out 产教数智融合基座.deck.zip

# 把大块内联 data:image base64 抽成 assets 文件（无损，减小 HTML 体积）
node scripts/pack-deck.cjs <源目录> --strip-data-uri --out xxx.deck.zip
```

不传 `--out` 时输出到 `<源目录>/../<目录名>.deck.zip`；`--json` 输出机器可读报告（页数、体积、缺失引用）。

也可以在 InfiGO 知识库「新建 → 导入整包」里直接选 `.zip`，或选含 `deck.json` 的目录（前端按目录结构打成 zip 再上传）。
上限：压缩包 ≤ 40MB、解压后 ≤ 40MB、单文件 ≤ 24MB、文件数 ≤ 2000。

## InfiGO 如何处理

1. `POST /api/knowledge/decks?spaceId=...` 上传 zip，服务端解包并按原路径逐文件存 `knowledge_deck_files`（BLOB），
   文档行 `kind = 'html-deck'`、`data` 里存 `deck` 元信息（pages / canvas / stats / brokenRefs），`content` 留空。
2. 取单文件：`GET /api/knowledge/decks/:id/file/<path>`（按原始 MIME 返回，支持 `?download=1`）。
3. 播放：整包里每一页是一个**独立 iframe**，`src = /api/knowledge/decks/:id/file/<page>`——页面自己的
   相对路径（`./assets/x.png`、`../demo/index.js`）直接按原目录命中。不拆页、不注入作用域样式、不合并脚本：
   页间隔离天然成立，`@keyframes` 重名、全局变量污染都不存在。
4. 导出：`GET /api/knowledge/decks/:id/export` 打回同构 `deck.zip`（deck.json + 原路径文件），导入→导出无损。

## 与单文件 HTML-PPT 的关系

单文件 `.html` 导入仍保留（走 `html-ppt` 工作台的拆页 / 编辑 / AI 改），但它要求整份文档 ≤ 12MB 且需要拆页；
资源多、体积大、一页一个文件或整个站点（如带 `demo/` 子目录的课件）用整包导入，不需要任何改写，也就不会出现
「拆页丢 head 样式 / 动效」。
