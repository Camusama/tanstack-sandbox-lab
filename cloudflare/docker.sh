#!/bin/sh
# wrangler 用的 docker，改了两处，别的原样交给 docker：
# 1. 管网络的镜像是这里自己打的（见 network/），它要拉取时改成打一个
# 2. 它打镜像时带的两个参数只有 buildx 认得，没装就去掉，用 docker 自带的办法打
if [ "$1" = pull ] && [ "$2" = "$MINIFLARE_CONTAINER_EGRESS_IMAGE" ]; then
  DOCKER_BUILDKIT=0 exec docker build -t "$2" "$(dirname "$0")/network"
fi
if [ "$1" = build ] && ! docker buildx version >/dev/null 2>&1; then
  for arg; do
    shift
    case "$arg" in --load | --provenance=*) ;; *) set -- "$@" "$arg" ;; esac
  done
  export DOCKER_BUILDKIT=0
fi
exec docker "$@"
