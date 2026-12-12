#!/usr/bin/env bash
# dsh-balance-card 安装脚本（Linux / macOS / WSL）
#
#   ./install.sh              装进默认 profile（web）：插件复制到 <profile>/plugins/ 下再登记
#   ./install.sh tui          装进别的 profile
#   ./install.sh web --link   不复制，直接让 profile 指向本目录（插件放在哪就一直在哪）
#
# 做三件事：
#   1) 把插件放到 <profile>/plugins/dsh-balance-card（--link 时跳过）
#   2) 用 `dsh plugin add file:` 登记依赖，并把 dsh-balance-card 追加进 profile 的
#      dsh.profile.bundles（DSH 自己的 reconcile 会做这一步）
#   3) 打印重启提示
set -euo pipefail

PROFILE="web"
MODE="copy"
for arg in "$@"; do
  case "$arg" in
    --link) MODE="link" ;;
    -*) echo "error: 未知参数 $arg" >&2; exit 2 ;;
    *) PROFILE="$arg" ;;
  esac
done

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DSH_HOME_DIR="${DSH_HOME:-$HOME/.dsh}"
PROFILE_DIR="$DSH_HOME_DIR/profiles/$PROFILE"
TARGET_DIR="$PROFILE_DIR/plugins/dsh-balance-card"

log() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v dsh  >/dev/null 2>&1 || die "找不到 dsh，请先安装 @deepseek-ai/dsh 并让它进 PATH"
command -v pnpm >/dev/null 2>&1 || die "找不到 pnpm，dsh plugin 用它管理 profile 依赖"
[ -f "$PROFILE_DIR/package.json" ] || die "profile 不存在/未初始化：$PROFILE_DIR
   先运行一次  dsh --profile $PROFILE  让它生成 profile，再退出后重试"

# 选安装位置
if [ "$MODE" = "link" ]; then
  INSTALL_PATH="$SRC_DIR"
else
  case "$TARGET_DIR" in
    */profiles/*/plugins/dsh-balance-card) ;;
    *) die "拒绝写入可疑路径：$TARGET_DIR" ;;
  esac
  if [ "$(cd "$SRC_DIR" && pwd -P)" != "$(cd "$TARGET_DIR" 2>/dev/null && pwd -P || echo -)" ]; then
    log "复制插件到 $TARGET_DIR"
    mkdir -p "$PROFILE_DIR/plugins"
    rm -rf "$TARGET_DIR"
    mkdir -p "$TARGET_DIR"
    cp "$SRC_DIR/package.json" "$SRC_DIR/cordis.patch.yml" "$TARGET_DIR/"
    cp -R "$SRC_DIR/lib" "$TARGET_DIR/lib"
  fi
  INSTALL_PATH="$TARGET_DIR"
fi

log "登记到 profile '$PROFILE'：$INSTALL_PATH"
dsh plugin --profile "$PROFILE" add "file:$INSTALL_PATH"

log "校验 profile 清单"
node -e '
  const fs = require("node:fs")
  const file = process.argv[1]
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"))
  const dep = manifest.dependencies?.["dsh-balance-card"]
  const bundles = manifest.dsh?.profile?.bundles ?? []
  console.log("    dependencies  dsh-balance-card: " + (dep ?? "缺失"))
  console.log("    bundles 里已启用: " + (bundles.includes("dsh-balance-card") ? "是" : "否"))
  if (dep === undefined || !bundles.includes("dsh-balance-card")) process.exit(1)
' "$PROFILE_DIR/package.json" || die "登记没生效，检查 $PROFILE_DIR/package.json"

cat <<EOF

完成。让改动生效：
  1) 退出正在跑的 DSH（Web 界面所在的  dsh web  进程）
  2) 重新启动： dsh --profile $PROFILE
  3) 打开 设置 → 余额  看到两张并排的卡片；侧边栏底部也会出现常驻小条

凭据来自 \$DSH_HOME/.credentials.yaml（refs.DEEPSEEK_API_KEY 与
records['deepseek-account-platform/default'].payload.token），缺失时卡片显示错误提示而不是崩溃。
EOF
