# 交接文档

> 任何人或 Agent 只读这一份就能接手。改了代码就更新这里，再 commit、push。
> 仓库是公开的：密钥、账号信息不许写进来。

最后更新：2026-12-30

## 在做什么

一个全部用 TanStack 搭的网页工作台：一条对话配一台沙箱机器，可以在 Sprites 和 E2B 之间切换。
业务上要体现**存算分离**，固定存储在机器外面，有两个用处：
人设和记忆在页面上编辑、沙箱只能读；任务做出来的文件边做边存，机器断了换一台接着做。
功能组织参考 [hatch-os-lab](https://github.com/Camusama/hatch-os-lab)，不做它的 OS 部分。
怎么跑见 [README.md](README.md)。

## 主人定过的事

- 新起项目，全站用 TanStack 这一套；hatch-os-lab 只参考功能，不改它。不用自己实现 OS。
- 代码放 GitHub Camusama 账号下的独立仓库，**公开**。每次改完都 commit 并 push。
- 提交信息和 PR 不加 AI 署名。
- **Cloudflare 去掉了**，只留 Sprites 和 E2B。以前的实现在 git 历史里（`worker/` 目录）。
- 页面上能编辑 `Memory.md` 和 `Personal.md`，它们在固定的存储里，沙箱只能读这两个。
- 页面要有信息图标说明存储在哪、从哪挂载；页面各处要能体现「长任务干到一半机器断了，能从固定存储恢复」。
- 回答整段出现（不逐字）没关系，不用管。原因在 magpie 网关。
- E2B、模型网关的密钥复制自 hatch-os-lab 本机的 `.env`，主人同意过。
- Sprites 用本项目专用的令牌（主人让新建的），名叫 `tanstack-sandbox-lab`，只能动 `tslab-` 开头的机器。
  hatch-os-lab 的令牌限定了它自己的前缀，本项目用不了。
- 跟主人用中文沟通。

固定存储用哪种服务主人没指定，现在选的是本机磁盘（`data/store`，可用 `STORE_DIR` 改）。

## 正在做（2026-12-30）

主人嫌固定存储放在本机太简陋，要搬到 **Cloudflare R2**（S3 接口），机器里真的挂载。

- 私有桶 `tanstack-sandbox-lab` 已建好。主人别的桶不许碰。
- 等主人在 R2 页面发一把只限这个桶的 Object Read & Write 钥匙，填进 `.env` 的 `R2_ACCESS_KEY_ID`、
  `R2_SECRET_ACCESS_KEY`。wrangler 的登录发不了钥匙。
- 已写 `src/store/r2.server.ts`：读写 R2，以及用主钥匙在本机签短期钥匙（限定目录和读写权限）。还没有接上。
- 两家机器都有 `/dev/fuse` 和 sudo，能用 rclone 挂载；Sprites 要先装 fuse3。
- 接下来：人设和记忆只读挂载；实测工作文件直接放挂载盘的速度，再定挂载还是同步；
  把 `data/store` 的内容搬过去，R2 确认可用之前本机那份不删。

## 现在到哪一步

全部做完，都真实跑过（2026-12-30）：

- `pnpm live`：两家的开机、文件、命令、复用同一台、预览、人设和记忆只读、存档恢复、删除，
  以及**命令跑到一半杀掉机器**：新机器从固定存储恢复，接着跑完，不重不漏。
- 浏览器：agent 在 Sprites 写 12 章故事时断掉机器，换机后从第 5 章接着写完；切到 E2B，新机器带上
  了全部文件，再断一次也接上了。空闲时断开再手动换一台、删机器、手机宽度都看过。
- `pnpm typecheck`、`pnpm test`、`pnpm build` 通过。

没验证的：

- 机器闲置很久之后再叫醒（E2B 10 分钟暂停）没有等着看过。
- 本机服务自己在任务中途被杀：对话和机器都还在，要用户再发一句才会继续，没有专门测过。
- 几千个文件的大工作区只有上限保护，没有实测过速度。

## 结构

agent 循环跑在本机服务里，机器只是它的工具。没有用官方的 `withSandbox()`：它在停下或断线时会销毁机器。

```
src/routes/api.chat.ts            对话入口：chat() + 持久化 + 断线续传
src/agent/                        工具、系统提示词（带上人设和记忆）、停下
src/store/fixed-store.server.ts   固定存储，两个文件的正本
src/store/work-store.server.ts    固定存储，工作文件：内容、清单、存和断的记录
src/machines/store-mount.server.ts  人设和记忆只读地接到机器上
src/machines/work-sync.server.ts  工作文件在机器和固定存储之间怎么搬
src/machines/providers.server.ts  两家的配置，加一家从这里开始
src/machines/machines.server.ts   一条对话在每家一台机器；发现断了、换新机器、恢复；存档、预览
src/machines/sprites.server.ts    官方 Sprites 包的补丁，见下
src/machines/preview-proxy.server.ts  预览转发
src/server/functions.ts           页面能调的全部服务端动作
src/store/                        SQLite，文件在 data/lab.db
src/components/                   页面；StoreCards 是人设和记忆，Work 是存和断的状态，StoreInfo 是说明
```

## 机器断了怎么恢复

- **存**：会改文件的操作都经过 `machines.working()`。它在操作期间每 5 秒、结束后再一次，扫一遍
  `/workspace`，按 sha256 只取变过的内容，写进 `data/store/work/<对话>/`。先写内容后写清单，清单落地才算数。
  保留最近 20 份。没存上不会让操作失败，会在页面的记录里写出来。
- **发现**：操作报错或心跳查不到机器时才判断。只有服务商明确说没有这台才算断，断网不算。
- **恢复**：`machines.prepare()` 开新机器，放回这条对话最后存的一份（不管是哪家存的），读回来核对。
  核对完才记进 `ready_machines` 表；不在表里的机器不会被用、也不会被存，免得空工作区盖掉存好的。
- **接着做**：不替 agent 重跑命令（不一定能重跑）。工具返回 `interrupted` 和说明，由 agent 先看再接。
- 看文件（`peek`）不开机，否则页面刷新列表会把刚删的机器又开回来。
- 「模拟机器中断」直接在服务商那边关机器，不存也不改登记，走的是真断时的同一条路。

## 人设和记忆怎么保证只读

- 数据只有一个方向：正本 → 机器。没有任何代码把这两个文件从机器往回取，机器里也没有正本的地址和凭证。
  改正本的唯一入口是 `saveStoreFile`，只有页面调，agent 的工具里没有它。
- 机器里 `/store` 是一块只读挂载的内存盘，所以 root 写也会报 `Read-only file system`。
  root 可以重新挂成可写，但改的只是自己那份拷贝，这是拦不住也不需要拦的。
- 每条命令前先比对 sha256 和只读状态，不对就重挂，多一次约 0.2 秒的往返。
  已经在后台跑的服务会在下一条命令之后才看到新内容。

## 坑

- **Sprites 2 和官方包对不上。** `@tanstack/ai-sandbox-sprites` 1.1.0 用的读文件、列目录、恢复接口在
  Sprites 2 上没有了，`sprites.server.ts` 补了这三处，官方包更新后可以删。另外它的 `resume` 把任何错误
  都当成机器没了，断网时会误开新机器；这里改成只认 404，这处要留着。
- **Sprites 写文件接口写出来的文件属于 root**，在 /tmp 里要用 sudo 才删得掉。
- **改了数据库表要重启 `pnpm dev`**，热更新不会重新建表。
- **预览只有本机能打开。** 两家的端口都要带令牌才进得去，由 `preview-proxy.server.ts` 在 127.0.0.1 开
  随机端口转发。服务重启后要重新拿网址。
- **改了 `.env` 要重启服务**，开发模式也一样。
