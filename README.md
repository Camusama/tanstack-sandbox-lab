# 沙箱工作台

一个网页，左边是对话，右边是一台真的 Linux 机器。你说要做什么，agent 在机器上写文件、跑命令、
起网页服务。机器可以在 **Sprites、E2B、Cloudflare** 三家之间随时切换。

全站用 TanStack：Start、Router、Query，agent 和三家沙箱都走
[TanStack AI](https://tanstack.com/ai/latest/docs/sandbox/providers)。

## 能做什么

- 每条对话在每一家各有自己的一台机器，用到时才开，换走再换回来还是原来那台。
- 改文件、跑命令前先问你，也可以关掉让它直接做。
- 随时停下；刷新页面或重启服务后，对话和等批准的操作都还在。
- 右侧面板直接管机器：文件增删改查、终端、网页预览、存档和恢复、删除机器。

| | Sprites | E2B | Cloudflare |
| --- | --- | --- | --- |
| 闲置后 | 睡着，文件还在 | 10 分钟后暂停，文件和内存还在 | 20 分钟后停下，**文件清空** |
| 存档和恢复 | 有 | 有 | 没有 |
| 能预览的端口 | 只有 8080 | 任意 | 除 3000 外任意 |

## 跑起来

需要 Node 22.13 以上和 pnpm。只用 Cloudflare 时才需要 docker。

```bash
pnpm install
cp .env.example .env
pnpm dev
```

填好 `.env` 后打开 <http://127.0.0.1:3300>。哪家的密钥填了，哪家就能选。改了 `.env` 要重启。

Cloudflare 沙箱只能从 Worker 里打开，所以另开一个终端在本机跑 Worker，不需要部署：

```bash
cp worker/.dev.vars.example worker/.dev.vars
pnpm worker:dev
```

`worker/.dev.vars` 里的 `SANDBOX_TOKEN` 自己定一串长随机字符，和 `.env` 里的
`CLOUDFLARE_SANDBOX_TOKEN` 相同。docker 默认用 colima 的 default 实例，用别的就自己设 `DOCKER_HOST`。

## 检查

```bash
pnpm typecheck
pnpm test
pnpm live
```

`pnpm live` 会在三家各开一台真机器，把开机、文件、命令、预览、存档走一遍，然后删掉。
后面加名字只跑一家，例如 `pnpm live e2b`。

## 注意

这个应用没有登录，谁能打开它就能在你的机器上跑命令，所以只监听 127.0.0.1。不要直接放到公网。

接手开发先读 [HANDOFF.md](HANDOFF.md)。
