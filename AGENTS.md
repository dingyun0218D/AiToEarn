# AGENTS.md

本文件定义 Codex 在 `AiToEarn` 仓库内的默认工作规则。

## Communication

- 默认使用简体中文回复。

## Project Layout

- `project/aitoearn-backend` 是 Nx + pnpm 后端工作区。
- `project/aitoearn-web` 是 Next.js + pnpm 前端项目。
- 根目录主要维护 README、Docker 部署文档、`docker-compose.yml` 和展示资源。

## Package & Command Rules

- backend/web 使用 `pnpm`。
- 根目录没有统一 package，不要在根目录随手执行 install/build。
- backend 改动优先在 `project/aitoearn-backend` 用 `pnpm nx ...` 验证，并遵循 `project/aitoearn-backend/CLAUDE.md`。
- web 改动在 `project/aitoearn-web` 验证，优先使用 `pnpm run type-check` 和 `pnpm build`。
- 纯文档改动至少运行 `git diff --check`。

## Documentation Rules

- 根 README 对外文档包含 `README.md`、`README_EN.md`、`README_JA.md`；涉及用户可见能力、安装、OpenClaw、MCP、Relay、API Key 或环境地址时默认三语同步。
- Docker 部署说明涉及生产部署、环境变量或 `docker compose` 时，同步检查 `DOCKER_DEPLOYMENT_CN.md` 和 `DOCKER_DEPLOYMENT_EN.md`。
- README 类改动保持最小可用改写，不要把参考文档整段复制进来。
- 用户可见 README、skill、capability reference 只写当前能力与环境规则，不写 `dev`、测试环境、验证日期等来源说明。

## Environment Rules

- OpenClaw、MCP、Relay 都必须明确区分中国版和国际版环境：`*.aitoearn.cn` 属于中国版，`*.aitoearn.ai` 属于国际版。
- 中国版 API Key 只能搭配 `aitoearn.cn` 相关 URL；国际版 API Key 只能搭配 `aitoearn.ai` 相关 URL。环境和 Key 不匹配会导致 401。
- MCP 示例需要按环境区分 `https://aitoearn.cn/api/unified/mcp` / `https://aitoearn.ai/api/unified/mcp`，SSE 示例同理区分 `/api/unified/sse`。
- Relay 示例需要按 `RELAY_API_KEY` 来源选择 `RELAY_SERVER_URL`：中国版使用 `https://aitoearn.cn/api`，国际版使用 `https://aitoearn.ai/api`。

## Local Docker Deployment

- 根目录 `docker-compose.override.yml` 会被 Docker Compose 自动加载，将 `aitoearn-ai`、`aitoearn-server`、`aitoearn-web` 的 `pull_policy` 覆盖为 `never`，避免 `docker compose up` 拉取远端镜像覆盖本地源码构建的镜像。
- 统一使用 `scripts/local-deploy.sh` 进行本地构建与日常运维：
  - `./scripts/local-deploy.sh up`：启动或恢复全部容器（不重新构建镜像；修改 `.env` 后使用）。
  - `./scripts/local-deploy.sh restart [service...]`：重启服务（默认重启 3 个业务服务；修改 `config.yaml` 或 `nginx/nginx.conf` 后只需重启，无需重建镜像）。
  - `./scripts/local-deploy.sh rebuild [all|server|ai|web]`：修改源码后按需增量重建单个服务镜像或全量重建，并自动重建对应容器。
  - `./scripts/local-deploy.sh status` / `logs [service...]`：查看容器健康状态与日志。
