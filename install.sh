#!/bin/sh
# InfiGO 技能安装脚本：把一个技能装进本机所有 Agent 的技能目录。
#
# 用法：
#   curl -fsSL https://raw.githubusercontent.com/bb3400207/infygo-skills/main/install.sh | sh -s pack-html-ppt-deck
#   或安装仓库里的全部技能：
#   curl -fsSL https://raw.githubusercontent.com/bb3400207/infygo-skills/main/install.sh | sh
#
# 也可先在本地克隆仓库后直接执行：
#   sh ./install.sh pack-html-ppt-deck
#
# 支持的 Agent 技能目录（存在哪个就装哪个，都不存在时默认新建 ~/.workbuddy/skills）：
#   ~/.workbuddy/skills  ~/.codebuddy/skills  ~/.agents/skills
#   ~/.trae/skills       ~/.claude/skills     ~/.cursor/skills
# 可用环境变量 AGENT_SKILL_DIRS 覆盖（空格或冒号分隔的多个目录）。

set -e

REPO_URL="${SKILLS_REPO_URL:-https://github.com/bb3400207/infygo-skills.git}"
SKILL_NAME="${1:-}"

# 1) 取技能文件：优先用当前目录（本地克隆后执行），否则克隆仓库到临时目录
if [ -d "./${SKILL_NAME}/SKILL.md" ] 2>/dev/null || [ -f "./${SKILL_NAME}/SKILL.md" ] || { [ -z "$SKILL_NAME" ] && [ -d "./pack-html-ppt-deck" ]; }; then
  SRC_DIR="$(pwd)"
else
  TMP_DIR="$(mktemp -d)"
  git clone --depth 1 "$REPO_URL" "$TMP_DIR/repo" >/dev/null 2>&1 || {
    echo "无法克隆技能仓库：$REPO_URL" >&2
    exit 1
  }
  SRC_DIR="$TMP_DIR/repo"
fi

# 2) 待安装的技能目录列表
if [ -n "$SKILL_NAME" ]; then
  if [ ! -f "$SRC_DIR/$SKILL_NAME/SKILL.md" ]; then
    echo "技能不存在：$SKILL_NAME（可用技能：$(ls -1 "$SRC_DIR" | grep -v '\.' | tr '\n' ' ')）" >&2
    exit 1
  fi
  SKILLS_TO_INSTALL="$SKILL_NAME"
else
  SKILLS_TO_INSTALL="$(for d in "$SRC_DIR"/*/; do [ -f "$d/SKILL.md" ] && basename "$d"; done)"
fi

# 3) 探测本机 Agent 技能目录
if [ -n "$AGENT_SKILL_DIRS" ]; then
  DIRS="$(echo "$AGENT_SKILL_DIRS" | tr ':' ' ')"
else
  DIRS=""
  for d in "$HOME/.workbuddy/skills" "$HOME/.codebuddy/skills" "$HOME/.agents/skills" "$HOME/.trae/skills" "$HOME/.claude/skills" "$HOME/.cursor/skills"; do
    [ -d "$d" ] && DIRS="$DIRS $d"
  done
  # 一个都没装过：默认落到 WorkBuddy，并提示其他目录
  [ -z "$DIRS" ] && DIRS="$HOME/.workbuddy/skills"
fi

# 4) 逐个目录安装
for dest_root in $DIRS; do
  mkdir -p "$dest_root"
  for name in $SKILLS_TO_INSTALL; do
    rm -rf "$dest_root/$name"
    cp -R "$SRC_DIR/$name" "$dest_root/$name"
    echo "已安装 $name → $dest_root/$name"
  done
done

[ -n "${TMP_DIR:-}" ] && rm -rf "$TMP_DIR"
echo "完成。"
