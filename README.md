# 沙箱工作台

一个网页，左边是对话，右边是一台真的 Linux 机器。你说要做什么，agent 在机器上写文件、跑命令、
起网页服务。机器可以在 **E2B 和 Sprites** 之间随时切换，新对话默认用 E2B。

全站用 TanStack：Start、Router、Query，agent 和沙箱都走
[TanStack AI](https://tanstack.com/ai/latest/docs/sandbox/providers)。

## 存算分离

机器只管跑，随时可能断、可以删。要留下来的都在 **Cloudflare R2** 的一个私有桶里，机器把它当硬盘挂上。

```
R2 桶
├── profile/              ──只读挂载──▶  机器 /store        Personal.md、Memory.md
└── work/<对话>/files/    ──读写挂载──▶  机器 /workspace    任务做出来的文件
```

两块都是真的网络挂载（rclone 走 S3 接口），不是复制来复制去。

**人设和记忆**：只有页面能改，所有对话共用。机器里 root 也写不进；机器手里的钥匙本身就只有读的权限，
绕开挂载直接写 R2 也会被拒绝。

**工作文件**：写完一两秒就在 R2 里。机器断了会自动换一台，挂上同一个目录，agent 从断的地方接着做。
Sprites 和 E2B 看到的是同一份。没有机器时，页面上的「文件」照样能看能改。左下角「设置」的「对话文件」里能管每个对话的目录。

想亲眼看：新建对话，点第一个示例，跑起来后在右侧点「模拟机器中断」。机器会真的被关掉，
页面上能看到写进了什么、什么时候断的、新机器怎么接上的。

**什么还是会丢**：断之前几秒内写的文件，一下写很多时排队没传完的也算；还开着没关的文件，比如一直在写的
日志；装过的软件、起着的服务、`/workspace` 以外的文件。

**代价**：在工作区里装依赖比本地盘慢（express 加 vite，2 秒变成 10 到 19 秒），删除和改名每个文件约 0.1 秒。

## 机器平时睡着

agent 跑在机器外面，机器只是它跑命令的工具，睡着就不收运行的钱。这个思路参考了
[Building a personal agent on Modal](https://michaelsiu.me/blog/personal-agent-on-modal)。

| 要做的事 | 后端 | 大模型 | 机器 |
| --- | --- | --- | --- |
| 定时检查网页变没变 | 用 | 不用 | 不用 |
| 聊天、看和改工作区里的文件 | 用 | 用 | 不叫醒 |
| 跑命令、起服务、跑带脚本的 skill | 用 | 用 | 叫醒 |

**定时检查**：在对话里说「每 15 分钟看看这个网页的票价变没变」，或者在「设置」的「定时检查」里加。后端隔一阵去查，
变了在那条对话里提醒，不会自动让 agent 去做事。可以只比 JSON 里的一项，或者只比带某几个字的行。
只能查公网上不用登录的网页，后端没开着的时候不查。

## Skill

`skills/` 下每个文件夹一个，格式是通用的 [Agent Skills](https://agentskills.io/specification)。点左下角「设置」能看每个文件的原文。
输入框打「/」会列出现在能用的，选一个就一定用它；不打斜杠，模型自己判断。

- **只有说明**（`meeting-minutes`）：后端读出来交给模型，不开机器。
- **带脚本**（`doc-digest`）：整个文件夹放进沙箱执行。脚本自己调 DeepSeek，钥匙不在沙箱里，
  由 E2B 的 Secrets、Sprites 的 Connectors 在请求离开沙箱时补上。
- **两家同场对比**（`/morning-brief` 每日简报、`/expense-tracker` 记账本、`/deal-watch` 盯降价）：E2B 和 Sprites 各开一台临时机器，
  做一样的事、当场弄断，页面上左右并排看结果。差别的汇总见 [HANDOFF.md](HANDOFF.md)。命令行跑：`pnpm live-drill`。
- **游戏擂台**（`/game-arena 一只猫在躲陨石`）：一句话，两个 HTML 小游戏同场比。脚本并行调大模型写，用沙箱里的真浏览器
  试玩，出错自动修，最后打分选冠军。写代码、试玩、修错在对话里和展厅网页里都是直播，做完两个都能玩。
  一场约两分钟、几美分，最多调 16 次大模型。

`.env` 里填好 `DEEPSEEK_API_KEY` 后跑一次 `pnpm model-key`，存进这两家；换钥匙也是再跑一次。Sprites 那边用的是本机 `fly` 的登录，
而且只有带 `tanstack-sandbox-lab-model` 标签的机器才放行，所以 `SPRITES_API_KEY` 要用 `policy.label` 是这个标签的令牌，它建的机器会自动带上。

## 还能做什么

- 每条对话在每一家各有自己的一台机器，用到时才开，换走再换回来还是原来那台。
- 改文件、跑命令前先问你，也可以关掉让它直接做。
- 随时停下；刷新页面或重启服务后，对话和等批准的操作都还在。
- 右侧面板直接管机器：文件增删改查、终端、网页预览、存档和恢复、删除机器。

| | Sprites | E2B |
| --- | --- | --- |
| 闲置后 | 睡着，软件还在 | 2 分钟后暂停（开过预览的 10 分钟），软件和内存还在 |
| 能预览的端口 | 只有 8080 | 任意 |

## 跑起来

需要 Node 22.13 以上和 pnpm。

```bash
pnpm install
cp .env.example .env
pnpm dev
```

先建一个私有的 R2 桶（`wrangler r2 bucket create <名字>`），再到
[R2 概览页](https://dash.cloudflare.com/?to=/:account/r2/overview)的 API Tokens 里发一把
Object Read & Write、只选这个桶的钥匙。

填好 `.env` 后打开 <http://127.0.0.1:3300>。哪家的密钥填了，哪家就能选。改了 `.env` 要重启。

## 检查

```bash
pnpm typecheck
pnpm test
pnpm live
```

`pnpm live` 会在两家各开一台真机器，把挂载、文件、命令、预览、只读、
中途杀掉机器再接上、存档走一遍，然后删掉。它在同一个桶里用单独的 `test-…/` 目录，碰不到真数据。
后面加名字只跑一家，例如 `pnpm live e2b`。

## 注意

这个应用没有登录，谁能打开它就能在你的机器上跑命令，所以只监听 127.0.0.1。不要直接放到公网。

接手开发先读 [HANDOFF.md](HANDOFF.md)。
