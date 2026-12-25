---
name: pack-html-ppt-deck
description: "把任意形式的 HTML 演示 / 网页 PPT / 静态站点目录打成规范 deck.zip（html-ppt-deck/1），供 InfiGO 知识库「导入整包」直接上传。当用户要打包 HTML PPT、把一页一个 HTML 的项目或带资源/子目录的网页课件整理成可上传的整包、或问「这个 HTML PPT 怎么传到 InfiGO 知识库」时使用。只约束外壳（deck.json + 页面原样 + 资源原样），不改写任何页面 CSS/JS。"
---

# HTML 整包打包（html-ppt-deck/1）

把一个 HTML PPT / 静态站点目录打成 `xxx.deck.zip`，上传到 InfiGO 知识库的「导入整包」。

**核心边界：只改外壳，不改页面内部。** 页面 HTML、CSS、JS、`@keyframes` 一律原样进包，相对资源按原目录结构原样保留；绝不拆页、不加作用域、不合并脚本、不内联图片（除非用户明确要求）。

## 包结构

```
xxx.deck.zip
├── deck.json              ← 唯一约定文件：format / title / canvas / pages（或 entry）
├── pages/ 或根目录 *.html  ← 页面原样
└── assets/ …              ← 页面相对引用的资源，按原路径
```

`deck.json` 字段（除 `format` 外都可省）：

| 字段 | 说明 |
|---|---|
| `format` | 固定 `html-ppt-deck/1` |
| `title` | 缺省取第一页 `title`/文件名 |
| `canvas` | 缺省 `{ "width": 1280, "height": 720 }`，用于播放器按比例缩放 |
| `pages` | 页序数组：`"pages/01.html"` 或 `{ "file": "…", "title": "…" }` |
| `entry` | 入口 HTML（整个站点当一页时用，与 `pages` 二选一） |

没有 `deck.json` 也能自动识别：根目录多个 `.html` → 自然序逐页；唯一 `index.html` → 入口站点（它 `href`/`src` 指向的其它 html 按序补成导航页）；唯一 `.html` → 单页。

## 用法

```bash
# 自动识别并打包（最常用）
node scripts/pack-deck.cjs <源目录> --out xxx.deck.zip

# 手动指定页序 / 画布 / 标题
node scripts/pack-deck.cjs <源目录> \
  --pages 01.html,02.html --canvas 1600x900 --title "标题" --out xxx.deck.zip

# 入口式静态站
node scripts/pack-deck.cjs <源目录> --entry index.html --out xxx.deck.zip

# 把大块内联 data:image base64 抽成 assets 文件（无损，减小 HTML 体积）
node scripts/pack-deck.cjs <源目录> --strip-data-uri --out xxx.deck.zip

# 机器可读报告（页数、体积、缺失引用）
node scripts/pack-deck.cjs <源目录> --json
```

不传 `--out` 时输出到 `<源目录>/../<目录名>.deck.zip`。脚本只用 Node 内置模块，无依赖；`scripts/deck-pack-core.cjs` 是自包含的打包核心。

## 工作流程

1. **看清目录**：列出源目录结构，判断形态（一页一个 HTML？单文件多页？带 `demo/` 子目录的站点？），确认入口与页序。用户没说清页序时按文件名自然序，并在结果里报出来。
2. **先跑一遍**：`node scripts/pack-deck.cjs <目录> --out <输出>.deck.zip`，读取输出里的页数、文件数、体积与「引用缺失」提示。缺失多为运行时拼接路径，可忽略；若是真实缺图，提醒用户补。
3. **核对**：把页序列出来让用户确认（尤其排序不是 01,02,03 时）；体积接近上限（zip ≤ 40MB、解压 ≤ 40MB、单文件 ≤ 24MB）就提示可加 `--strip-data-uri` 瘦身。
4. **交付**：给出 `.deck.zip` 路径 + 一行上传说明（InfiGO 知识库 →「新建 HTML-PPT」→「导入整包」→ 选或拖入该 zip；也可点「导入目录」选含 `deck.json` 的文件夹）。

## 硬限制（超出会被服务端拒绝）

- 压缩包 ≤ 40MB、解压后 ≤ 40MB、单文件 ≤ 24MB、文件数 ≤ 2000；
- 拒绝加密 zip 与 ZIP64；
- 忽略 `.DS_Store`、`Thumbs.db`、`__MACOSX`、`._*`。

## 排错

| 现象 | 处理 |
|---|---|
| `打包失败：目录里没有文件` | 源路径写错或目录为空 |
| `压缩包里没有可用的 HTML 页面` | 目录里没有 `.html`，或 html 都在子目录且没有可识别入口 |
| `deck.json 里的页面不存在` | 手写的 `pages`/`entry` 路径与包内实际路径不一致（路径相对 zip 根） |
| 页序不对 | 加 `--pages a.html,b.html,c.html` 显式指定 |
| 上传后图片 404 | 检查 html 里的相对路径是否与 zip 内路径一致（`<img src="assets/x.png">` 对应 zip 里的 `assets/x.png`） |

## 参考

- 完整规范与 InfiGO 端处理方式见 `references/deck-pack-format.md`。
- 打包核心实现见 `scripts/deck-pack-core.cjs`（zip 读写、`deck.json` 校验与推断、引用扫描、`zipDeck`）。
