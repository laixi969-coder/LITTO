#!/usr/bin/env bash
# 已部署站点的日常更新。在 Mac 上运行，--head 上传已提交的 HEAD，默认上传 Git 跟踪的工作区文件。
# --no-build 只更新服务器源码，并备份原源码。
set -euo pipefail

repoDir="${LITTO_REPO_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
sshKey="${LITTO_SSH_KEY:-$HOME/.ssh/litto_tencent}"
deployHost="${LITTO_HOST:-root@162.14.110.219}"
mode=worktree
noBuild=0
for arg in "$@"; do
  case "$arg" in
    --head) mode=head ;;
    --no-build) noBuild=1 ;;
    -h|--help) sed -n '2,3p' "$0"; exit 0 ;;
    *) printf '未知参数 %s\n' "$arg" >&2; exit 2 ;;
  esac
done

umask 077
archiveDir=$(mktemp -d "${TMPDIR:-/tmp}/milimiliUpdate.XXXXXXXX")
trap 'rm -rf -- "$archiveDir"' EXIT
archive="$archiveDir/milimiliUpdate.tar.gz"
if [[ "$mode" == head ]]; then
  git -C "$repoDir" archive --format=tar.gz --output="$archive" HEAD
  printf '已打包提交 %s\n' "$(git -C "$repoDir" log -1 --format='%h %s')"
else
  (cd "$repoDir" && git ls-files -z | COPYFILE_DISABLE=1 tar -czf "$archive" --null -T -)
fi
(cd "$archiveDir" && shasum -a 256 milimiliUpdate.tar.gz > milimiliUpdate.sha256)

sshOptions=(-i "$sshKey" -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new)
uploadDir=$(ssh "${sshOptions[@]}" "$deployHost" 'mktemp -d /tmp/milimiliUpdate.XXXXXXXX')
[[ "$uploadDir" =~ ^/tmp/milimiliUpdate\.[[:alnum:]]{8}$ ]]
if ! scp "${sshOptions[@]}" "$archive" "$archiveDir/milimiliUpdate.sha256" "$deployHost:$uploadDir/"; then
  ssh "${sshOptions[@]}" "$deployHost" "rm -rf -- '$uploadDir'"
  exit 1
fi
ssh "${sshOptions[@]}" "$deployHost" bash -s -- "$uploadDir" "$noBuild" <<'REMOTE'
set -euo pipefail
umask 077
uploadDir=$1
cd "$uploadDir"
trap 'rm -rf -- "$uploadDir"' EXIT
sha256sum -c milimiliUpdate.sha256
stageDir=$(mktemp -d /opt/litto/repoStageXXXXXXXX)
trap 'rm -rf -- "$uploadDir" "$stageDir"' EXIT
tar --no-same-owner -xzf milimiliUpdate.tar.gz -C "$stageDir"
bash "$stageDir/.workbuddy/deploy/applyUpdate.sh" "$stageDir" "$2"
REMOTE
if [[ "$noBuild" == 0 ]]; then
  siteUrl="${LITTO_SITE_URL:-https://milimili.net.cn}"
  curl --fail --silent --show-error --max-time 20 --output /dev/null --write-out "站点 HTTP %{http_code}\n" "$siteUrl/" || echo "容器已就绪，请检查外部访问 $siteUrl" >&2
fi
