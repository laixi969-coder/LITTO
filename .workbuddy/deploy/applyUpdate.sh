#!/usr/bin/env bash
# 由 update.sh 在服务器上使用已校验、已解压的归档执行。目录切换和回退须在同一文件系统上。
set -euo pipefail
umask 077
stageDir=$(cd "$1" && pwd -P)
noBuild=${2:-0}
[[ "$noBuild" == 0 || "$noBuild" == 1 ]]
[[ ${stageDir##*/} == repoStage* && -f "$stageDir/package.json" && -f "$stageDir/Dockerfile" ]]
cd "$(dirname "$stageDir")"
[[ -d repo && -f litto.env && -f docker-compose.prod.yml ]]
exec 9>.update.lock
flock -n 9 || { echo '已有更新正在运行' >&2; exit 1; }

mkdir -p backups
backupDir=$(mktemp -d "$PWD/backups/update$(date +%Y%m%d%H%M%S).XXXXXXXX")
cp -p litto.env "$backupDir/litto.env"
printf '本次备份目录 %s\n' "$backupDir"

# 使用本次归档内的构建适配，沿用服务器已配置的包镜像。
cp "$stageDir/.workbuddy/deploy/Dockerfile.patched" "$stageDir/Dockerfile"
mkdir -p "$stageDir/deployAdapt"
cp "$stageDir/.workbuddy/deploy/linkWorkspaces.ts" "$stageDir/deployAdapt/"
for config in bunfig.toml cloud/bunfig.toml; do
  if [[ -f "repo/$config" && ! -f "$stageDir/$config" ]]; then cp -p "repo/$config" "$stageDir/$config"; fi
done

compose=(docker compose -f docker-compose.prod.yml --env-file litto.env)
if [[ "$noBuild" == 0 ]]; then
  liveImage=$("${compose[@]}" config --images litto)
  previousImage=$(docker inspect --format '{{.Image}}' "$("${compose[@]}" ps -aq litto)")
  printf '%s\n' "$previousImage" > "$backupDir/previousImage"
  docker build --load --progress=plain --iidfile "$backupDir/candidateImage" "$stageDir" 2>&1 | tee "$backupDir/build.log"
fi

imageChanged=0
restoreOnFailure() {
  local status=$?
  trap - EXIT
  if [[ "$status" != 0 ]]; then
    set +e
    if [[ -d "$backupDir/repo" ]]; then
      if [[ -d repo ]]; then mv repo "$backupDir/failedRepo"; fi
      mv -T "$backupDir/repo" repo || echo "原源码恢复失败，请核对 $backupDir 和 repo" >&2
    fi
    if [[ "$imageChanged" == 1 ]]; then
      docker image tag "$previousImage" "$liveImage" && "${compose[@]}" up -d --no-build --pull never --wait --wait-timeout 180 litto || echo "原容器恢复失败，请查看 $backupDir/previousImage" >&2
    fi
  fi
  exit "$status"
}
trap restoreOnFailure EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

mv repo "$backupDir/repo"
mv -T "$stageDir" repo
if [[ "$noBuild" == 1 ]]; then echo '源码已更新，运行中的容器继续使用当前镜像'; exit 0; fi
candidateImage=$(<"$backupDir/candidateImage")
docker image tag "$previousImage" "${liveImage%:*}:previous"
imageChanged=1
docker image tag "$candidateImage" "$liveImage"
"${compose[@]}" up -d --no-build --pull never --wait --wait-timeout 180 litto
runningImage=$(docker inspect --format '{{.Image}}' "$("${compose[@]}" ps -q litto)")
[[ "$runningImage" == "$(docker image inspect --format '{{.Id}}' "$candidateImage")" ]] || { echo '运行镜像与本次构建不一致' >&2; exit 1; }
publishedPort=$("${compose[@]}" port litto 3000)
curl --fail --silent --show-error --max-time 10 --output /dev/null "http://$publishedPort/"
printf '新镜像已上线，首页检查通过。运行镜像 %s\n' "$runningImage"
