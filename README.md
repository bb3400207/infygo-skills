# infygo-skills

InfiGO 可安装技能包（Agent Skills）。每条技能是一个标准 `SKILL.md` + `scripts/` + `references/` 目录，可直接装进任意 Agent 的技能目录。

## 一键安装

```bash
# 安装指定技能（会自动探测本机已装的 Agent 技能目录）
curl -fsSL https://raw.githubusercontent.com/bb3400207/infygo-skills/main/install.sh | sh -s pack-html-ppt-deck

# 或安装仓库里的全部技能
curl -fsSL https://raw.githubusercontent.com/bb3400207/infygo-skills/main/install.sh | sh
```

脚本会自动检测并安装到本机存在的这些目录：`~/.workbuddy/skills`、`~/.codebuddy/skills`、`~/.agents/skills`、`~/.trae/skills`、`~/.claude/skills`、`~/.cursor/skills`；一个都没有时默认新建 `~/.workbuddy/skills`。也可以：

```bash
# 指定只装到某个目录（空格或冒号分隔多个）
AGENT_SKILL_DIRS="$HOME/.codebuddy/skills" sh install.sh pack-html-ppt-deck
```

也可以手动克隆后安装：

```bash
git clone https://github.com/bb3400207/infygo-skills.git
cp -R infygo-skills/pack-html-ppt-deck ~/.workbuddy/skills/
```

## 技能列表

| 技能 | 用途 |
|---|---|
| `pack-html-ppt-deck` | 把任意形式的 HTML 演示 / 网页 PPT / 静态站点目录打成规范 `deck.zip`（html-ppt-deck/1），供 InfiGO 知识库「导入整包」上传；只约束外壳，不改写页面 CSS/JS |

## pack-html-ppt-deck

```bash
node pack-html-ppt-deck/scripts/pack-deck.cjs <源目录> --out xxx.deck.zip
```

打包后上传：InfiGO 知识库 →「新建 HTML-PPT」→「导入整包」→ 选或拖入该 zip。
规范与字段说明见 `pack-html-ppt-deck/references/deck-pack-format.md`。
