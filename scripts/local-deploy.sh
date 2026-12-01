#!/bin/bash
# 本地源码构建与 Docker Compose 一键运维脚本
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

usage() {
  cat <<'EOF'
用法: ./scripts/local-deploy.sh <command> [args...]

Commands:
  up                          启动或恢复全部服务（不重新构建镜像）
  restart [service...]        重启服务（默认重启 aitoearn-ai aitoearn-server aitoearn-web）
  rebuild [all|server|ai|web] 重新构建本地镜像并重建对应容器（默认 all）
  status                      查看全部容器状态
  logs [service...]           查看服务日志（默认跟随输出最近 100 行）
EOF
}

compose_up_args() {
  # 存在 docker-compose.override.yml 时由其保护本地业务镜像（同时允许按需拉取缺失的基础镜像）
  # 若 override 文件不存在，则自动加 --pull never 兜底
  if [ -f "$PROJECT_ROOT/docker-compose.override.yml" ]; then
    echo "up -d"
  else
    echo "up -d --pull never"
  fi
}

build_backend_service() {
  local app_name="$1"
  local date_tag git_hash image_tag

  echo "=== Building ${app_name} ==="
  cd "$PROJECT_ROOT/project/aitoearn-backend"
  date_tag="$(node -e "console.log(new Date().toISOString().slice(0, 10).replace(/-/g, ''))")"
  git_hash="$(git rev-parse --short HEAD)"
  image_tag="${date_tag}-${git_hash}"

  node scripts/build-docker.mjs "$app_name"
  docker tag "${app_name}:${image_tag}" "aitoearn/${app_name}:latest"
  cd "$PROJECT_ROOT"
}

build_web_service() {
  echo "=== Building aitoearn-web ==="
  cd "$PROJECT_ROOT/project/aitoearn-web"
  docker build -t aitoearn/aitoearn-web:latest .
  cd "$PROJECT_ROOT"
}

refresh_nginx() {
  # 业务容器重启或重建后可能分配新 IP，重启 nginx 以刷新静态 proxy_pass 的 DNS 缓存
  if [ -n "$(docker compose ps -q nginx 2>/dev/null || true)" ]; then
    echo "=== Restarting nginx to refresh upstream DNS ==="
    docker compose restart nginx
  fi
}

cmd="${1:-}"
shift || true

case "$cmd" in
  up)
    # shellcheck disable=SC2046
    docker compose $(compose_up_args) "$@"
    refresh_nginx
    ;;
  restart)
    if [ "$#" -eq 0 ]; then
      docker compose restart aitoearn-ai aitoearn-server aitoearn-web
      refresh_nginx
    else
      docker compose restart "$@"
      if [ "$#" -ne 1 ] || [ "$1" != "nginx" ]; then
        refresh_nginx
      fi
    fi
    ;;
  rebuild)
    target="${1:-all}"
    case "$target" in
      all)
        bash "$PROJECT_ROOT/scripts/build.sh"
        # shellcheck disable=SC2046
        docker compose $(compose_up_args) --force-recreate aitoearn-server aitoearn-ai aitoearn-web
        ;;
      server)
        build_backend_service "aitoearn-server"
        # shellcheck disable=SC2046
        docker compose $(compose_up_args) --no-deps --force-recreate aitoearn-server
        ;;
      ai)
        build_backend_service "aitoearn-ai"
        # shellcheck disable=SC2046
        docker compose $(compose_up_args) --no-deps --force-recreate aitoearn-ai
        ;;
      web)
        build_web_service
        # shellcheck disable=SC2046
        docker compose $(compose_up_args) --no-deps --force-recreate aitoearn-web
        ;;
      *)
        echo "未知的 rebuild 目标: $target（可选: all | server | ai | web）" >&2
        exit 1
        ;;
    esac
    refresh_nginx
    ;;
  status)
    docker compose ps -a
    ;;
  logs)
    docker compose logs -f --tail=100 "$@"
    ;;
  -h|--help|"")
    usage
    ;;
  *)
    echo "未知命令: $cmd" >&2
    usage
    exit 1
    ;;
esac
