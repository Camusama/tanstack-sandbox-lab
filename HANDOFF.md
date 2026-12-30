# 交接文档

> 任何人或 Agent 只读这一份就能接手。改了代码就更新这里，再 commit、push。
> 仓库是公开的：密钥、账号信息不许写进来。

最后更新：2026-12-30

## 在做什么

一个全部用 TanStack 搭的网页工作台：一条对话配一台沙箱机器，可以在 Sprites 和 E2B 之间切换。
业务上要体现**存算分离**：人设和记忆放在机器外面的固定存储里，页面上编辑，沙箱只能读。
功能组织参考 [hatch-os-lab](https://github.com/Camusama/hatch-os-lab)，不做它的 OS 部分。
怎么跑见 [README.md](README.md)。

## 主人定过的事

- 新起项目，全站用 TanStack 这一套；hatch-os-lab 只参考功能，不改它。不用自己实现 OS。
- 代码放 GitHub Camusama 账号下的独立仓库，**公开**。每次改完都 commit 并 push。
- 提交信息和 PR 不加 AI 署名。
- **Cloudflare 去掉了**，只留 Sprites 和 E2B。以前的实现在 git 历史里（`worker/` 目录）。
- 页面上能编辑 `Memory.md` 和 `Personal.md`，它们在固定的存储里，沙箱只能读这两个。
- 回答整段出现（不逐字）没关系，不用管。原因在 magpie 网关。
- E2B、模型网关的密钥复制自 hatch-os-lab 本机的 `.env`，主人同意过。
- Sprites 用本项目专用的令牌（主人让新建的），名叫 `tanstack-sandbox-lab`，只能动 `tslab-` 开头的机器。
  hatch-os-lab 的令牌限定了它自己的前缀，本项目用不了。
- 跟主人用中文沟通。

固定存储用哪种服务主人没指定，现在选的是本机磁盘（`data/store`，可用 `STORE_DIR` 改）。

## 现在到哪一步

全部做完，都真实跑过（2026-12-30）：

- `pnpm live`：两家的开机、文件、命令、复用同一台、预览、固定存储、存档恢复、删除。
  固定存储这一项包括：读到的和正本一样；root 写不进；正本改了机器里跟着变；
  机器里 root 把盘强行改成可写再篡改，正本不动，下一次核对就换回来。
- 浏览器：编辑人设和记忆、没保存就离开会提醒、agent 按人设回答、agent 用 sudo 写被拒绝、
  面板里试读写、改记忆后终端里立刻读到新的。
- `pnpm typecheck`、`pnpm test`、`pnpm build` 通过。

没验证的：

- 机器闲置很久之后再叫醒（E2B 10 分钟暂停）没有等着看过。固定存储每条命令前都核对，盘没了会重新挂。
- 页面上点「恢复存档」没点过，恢复本身由 `pnpm live` 验证。

## 结构

agent 循环跑在本机服务里，机器只是它的工具。没有用官方的 `withSandbox()`：它在停下或断线时会销毁机器。

```
src/routes/api.chat.ts            对话入口：chat() + 持久化 + 断线续传
src/agent/                        工具、系统提示词（带上人设和记忆）、停下
src/store/fixed-store.server.ts   固定存储，两个文件的正本
src/machines/store-mount.server.ts  把固定存储只读地接到机器上
src/machines/providers.server.ts  两家的配置，加一家从这里开始
src/machines/machines.server.ts   一条对话在每家一台机器；存档、预览；文件操作
src/machines/sprites.server.ts    官方 Sprites 包的补丁，见下
src/machines/preview-proxy.server.ts  预览转发
src/server/functions.ts           页面能调的全部服务端动作
src/store/                        SQLite，文件在 data/lab.db
src/components/                   页面；StoreCards.tsx 是人设和记忆
```

## 固定存储怎么保证只读

- 数据只有一个方向：正本 → 机器。没有任何代码从机器往回取，机器里也没有正本的地址和凭证。
  改正本的唯一入口是 `saveStoreFile`，只有页面调，agent 的工具里没有它。
- 机器里 `/store` 是一块只读挂载的内存盘，所以 root 写也会报 `Read-only file system`。
  root 可以重新挂成可写，但改的只是自己那份拷贝，这是拦不住也不需要拦的。
- 每条命令前先比对 sha256 和只读状态，不对就重挂，多一次约 0.2 秒的往返。
  已经在后台跑的服务会在下一条命令之后才看到新内容。

## 坑

- **Sprites 2 和官方包对不上。** `@tanstack/ai-sandbox-sprites` 1.1.0 用的读文件、列目录、恢复接口在
  Sprites 2 上没有了。`sprites.server.ts` 补了这三处，官方包更新后可以删。
- **预览只有本机能打开。** 两家的端口都要带令牌才进得去，由 `preview-proxy.server.ts` 在 127.0.0.1 开
  随机端口转发。服务重启后要重新拿网址。
- **改了 `.env` 要重启服务**，开发模式也一样。
