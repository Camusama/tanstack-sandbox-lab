# 交接文档

> 任何人或 Agent 只读这一份就能接手。改了代码就更新这里，再 commit、push。
> 仓库是公开的：密钥、账号信息不许写进来。

最后更新：2026-12-30

## 在做什么

一个全部用 TanStack 搭的网页工作台：一条对话配一台沙箱机器，可以在 Sprites、E2B、Cloudflare
三家之间切换。功能组织参考 [hatch-os-lab](https://github.com/Camusama/hatch-os-lab)，不做它的 OS 部分。
怎么跑见 [README.md](README.md)。

## 主人定过的事

- 新起项目，全站用 TanStack 这一套；hatch-os-lab 只参考功能，不改它。
- 不用自己实现 OS，三家沙箱都真正跑起来就行。
- 代码放 GitHub Camusama 账号下的独立仓库，**公开**。每次改完都 commit 并 push。
- 提交信息和 PR 不加 AI 署名。
- Cloudflare 这家在本机跑来调试，**没有部署**。要部署先问。
- E2B、模型网关的密钥复制自 hatch-os-lab 本机的 `.env`，主人同意过。
- Sprites 用本项目专用的令牌（主人让新建的），名叫 `tanstack-sandbox-lab`，只能动 `tslab-` 开头的机器。
  hatch-os-lab 的令牌限定了它自己的前缀，本项目用不了。
- 跟主人用中文沟通。

## 现在到哪一步

全部做完，都真实跑过（2026-12-30）：

- `pnpm live`：三家的开机、文件、命令、复用同一台、预览、删除，以及 Sprites 和 E2B 的存档恢复。
- 浏览器里让 agent 在三家各干了一次活，试过批准、拒绝、停下、刷新后接上、重启服务后接着批准、
  删对话时三家机器一起删。深色、浅色、手机宽度都看过。
- `pnpm typecheck`、`pnpm test`、`pnpm build` 通过。

没做、没验证的：

- Worker 没有部署到 Cloudflare，只在本机 `wrangler dev` 上验证过。
- 三家闲置很久之后再叫醒没有等着看过（E2B 10 分钟暂停、Cloudflare 20 分钟清空）。
- 页面上点「恢复存档」没点过，恢复本身由 `pnpm live` 验证。

## 结构

agent 循环跑在本机服务里，机器只是它的工具。没有用官方的 `withSandbox()`：它在停下或断线时会销毁机器。

```
src/routes/api.chat.ts          对话入口：chat() + 持久化 + 断线续传
src/agent/                      工具、系统提示词、停下
src/machines/providers.server.ts  三家的配置，加一家从这里开始
src/machines/machines.server.ts   一条对话在每家一台机器；存档、预览；文件操作
src/machines/sprites.server.ts    官方 Sprites 包的补丁，见下
src/machines/remote-cloudflare.server.ts ↔ worker/src/index.ts   Cloudflare 的两端
src/machines/preview-proxy.server.ts   预览转发
src/server/functions.ts         页面能调的全部服务端动作
src/store/                      SQLite，文件在 data/lab.db
src/components/                 页面
```

## 坑

- **Sprites 2 和官方包对不上。** `@tanstack/ai-sandbox-sprites` 1.1.0 用的读文件、列目录、恢复接口在
  Sprites 2 上没有了。`sprites.server.ts` 补了这三处，官方包更新后可以删。
- **预览只有本机能打开。** 三家的端口都要带令牌才进得去，由 `preview-proxy.server.ts` 在 127.0.0.1 开
  随机端口转发。服务重启后要重新拿网址。
- **没用 Cloudflare 快速隧道做预览。** 2026-12-30 实测 `trycloudflare.com` 发出来的域名解析不了，
  Cloudflare 自己也报 1016，在沙箱里和在本机起都一样。所以改成经 Worker 转发到容器端口。
- **Cloudflare 的容器睡过一次，文件就没了。** Worker 建机器时放一个标记文件，标记不在就当机器没了，重新建。
- **改了 `.env` 要重启服务**，开发模式也一样。
- **回答不会一个字一个字出来。** 现在用的 magpie 网关一次性返回整段，不是本项目的问题。

## 本机 docker

只有 Cloudflare 本地调试要用。用的是 colima 的 default 实例（为本项目新开的，2 核 4 GB）。没在跑就执行
`colima start --activate=false`。直接敲 docker 命令时必须显式写
`DOCKER_HOST=unix://$HOME/.colima/default/docker.sock`，因为本机默认的 docker context 是主人自己的
homelab，不许碰。`pnpm worker:dev` 已经写好了。
