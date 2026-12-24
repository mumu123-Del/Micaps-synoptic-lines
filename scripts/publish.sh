#!/usr/bin/env bash
# 把本仓库的全部内容推到另一个仓库（例如在 github.com/mumu123-Del 下新建的仓库）。
#
#   bash scripts/publish.sh <仓库地址> [分支名，默认 main]
#
# 例：bash scripts/publish.sh https://github.com/mumu123-Del/Micaps-synoptic-analysis.git
#
# 目标仓库须先建好（可以是空仓库）。凭据由 git 提示输入，不写进任何文件。
set -euo pipefail

url=${1:?"用法：bash scripts/publish.sh <仓库地址> [分支名]"}
branch=${2:-main}
root=$(git rev-parse --show-toplevel)
cd "$root"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git ls-files -z | tar -cf "$work/tree.tar" --null -T -
mkdir "$work/out"
tar -xf "$work/tree.tar" -C "$work/out"
cd "$work/out"

git init -q -b "$branch"
git add -A
git -c user.name="${GIT_AUTHOR_NAME:-mumu123-Del}" -c user.email="${GIT_AUTHOR_EMAIL:-mumu123-Del@users.noreply.github.com}" \
  commit -qm "$(git -C "$root" log -1 --format=%s 2>/dev/null || echo '天气系统线客观分析')"
git remote add origin "$url"
git push -u origin "$branch"
echo "已推送 $(git ls-files | wc -l) 个文件到 $url（分支 $branch）"
