# 沙箱工作台

一个网页，左边是对话，右边是一台真的 Linux 机器。你有一个自己的家目录 `~`，机器随时可换，`~` 一直在。你说要做什么，agent 在机器上写文件、跑命令、
起网页服务。机器可以在 **E2B 和 Sprites** 之间随时切换，新对话默认用 E2B。
还可以选 **Archil**：`~` 在它自己的盘上，和另外两家的 `~` 不通，所以要在对话开始前选。
第四个是 **Cloudflare**：不是借一台机器，而是完全用 [Cloudflare Computer](https://github.com/cloudflare/computer) 自己那一套，见[下面](#cloudflare-computer)。

全站用 TanStack：Start、Router、Query，agent 和沙箱都走
[TanStack AI](https://tanstack.com/ai/latest/docs/sandbox/providers)。

## 存算分离

这一节说的是最早的「独立机器」：工作区用 rclone 挂 R2。现在页面上不再新建这种对话，以前建的照常能用。你的 `~` 见[你的 ~](#你的-)。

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

## 你的 ~

`~` 是你自己的，不属于哪条对话，也不属于哪台机器。点「新对话」用的就是它：装过的软件、登录过的账号、写过的代码，
换条对话、换台机器、从 E2B 换到 Sprites 都还在。机器断了或几小时没人用被收走，下次用时自动换一台接回来。

想亲眼看：新对话里说「帮我装 Git、Java 和 Claude Code」，装好后在右边点「模拟机器中断」，再开一条新对话问「java、claude 还能用吗」。
右边「家目录」列着装在 `~` 里的软件和版本。要登录 Claude Code 就说「我要登录 Claude Code」，它会开一个浏览器里的真终端给你操作。

- 用 Archil 时家目录在它的盘上；用 E2B 或 Sprites 时，家目录用 JuiceFS 存在 R2，没有另外加密，靠桶不公开。
- 家目录存在哪块盘上记在 `data/lab.db` 里，记得备份。
- 软件默认装进 `~`。只有 apt 才装得上的，和要自动起的服务，写进 `~/startup.sh`，每次换到新机器会自己跑一遍。
- 机器突然没了，会丢最后几秒的改动。正在装大量依赖时可能是一两分钟的。

真机检查：`pnpm live-computer`。

## 新建对话

点「新对话」，直接在页面上选：

1. **机器**：E2B、Sprites、Archil 或 Cloudflare。
2. **`~` 放在哪**：E2B 可以选 JuiceFS（默认，就是你平时的 `~`）或 s3fs；Sprites 可以选自带的盘或 JuiceFS。
   每个选项后面的图标讲它怎么挂、一次读写怎么走。选 s3fs 或自带的盘时，这条对话自己一台机器、一个新的 `~`。
3. 打开**「对比」**就多出一边，两边各选各的，左右并排跑同一套步骤。用的都是临时的 `~`，不碰你平时那个。

每条命令下面写着用了多久、往 R2 发了多少请求。对比的每一步都能展开看：几点、哪台机器、执行了什么、返回了什么、
发给 R2 的是哪些请求。这些都取自那一次运行，没有写死的。故意弄坏、快进或假的东西标着「模拟」。

**演示顺序**：E2B 选 s3fs，装个小依赖；E2B 选 JuiceFS，做同样的事；s3fs 对比 JuiceFS；E2B 加 JuiceFS 对比 Sprites。
现场装依赖用 `ms` 这个包：s3fs 30 到 40 秒，JuiceFS 约 2 秒。别的小包在 s3fs 上可能要好几分钟（cowsay、dayjs、lodash 都超过 4 分钟没装完）。

## s3fs 对比 JuiceFS

两边的机器、路径（都是整个 `~`）、开始时放的文件、做的步骤都一样，只有挂载这一层不同，中途都真的把机器断掉、换一台挂回来。约 7 分钟。

```
~ ← s3fs    ← R2 里的原文件
~ ← JuiceFS ← R2 里的数据块
```

两种存法在 R2 里格式不同，不能共用一个目录，所以是内容相同的两份，页面上有内容指纹可以核对。2026-12-31 在 E2B 上的结果：

| 做不做得对 | s3fs | JuiceFS |
| --- | --- | --- |
| 硬链接 | **做不了** | 正常 |
| 一个程序在更新配置文件，12 个同时在读 | **7 到 32 秒内就有一个读到「文件不存在」**，连试 6 次都这样 | 60 秒读了几十万次，每次都完整 |
| 给 40 张照片的文件夹改名，10 秒后断机 | **停在一半**：老的 21 张，新的 20 张 | 40 张都在新名字下 |
| 权限、软链接、同机文件锁 | 正常 | 正常 |
| 换机器后还是原来那份内容吗 | 是 | 是 |
| 断机那一刻正在记的账 | 一笔没丢 | 没坏，丢了最后几笔 |

| 快不快 | s3fs | JuiceFS |
| --- | --- | --- |
| 新建 15 个小文件再读一遍 | 18 秒，173 个请求 | 0.05 秒 |
| 往 50 MB 日志末尾加 5 行 | 11 秒 | 0.02 秒 |
| SQLite 记 10 笔 | 23 秒 | 0.12 秒 |
| 4 个人同时往一个 Git 仓库提交 | 30 秒一个都没成，约 1000 个请求 | 1.1 秒，4 个都成 |
| Git 提交 3 次 | 30 秒没做完 | 0.23 秒 |
| npm 装 express | 30 秒没做完 | 4.6 秒 |

第一张表的差别来自 S3 本身：它只会整个放、整个取和删除，改名只能一个个复制再删，所以会停在一半，也会让别的程序正好读到「文件不存在」。
JuiceFS 把文件名、目录、链接单独记在元数据里，改名只改一条记录。
第二张表主要是写法不同：s3fs 每做一小步都等 R2 回话，一次几十到几百毫秒；JuiceFS 先写在机器上，几秒内再传，所以快，也所以断机会丢最后几秒。
Git 同时提交在 s3fs 上是慢，锁一直占着，仓库没有坏。测的都是一台机器上的并发，几台机器同时写，JuiceFS 这套也没有解决。

## E2B 对比 Sprites

E2B 用 JuiceFS 的 `~`，Sprites 用自带的盘，各装同一个 7×24 小时助手。约 6 分钟。

| 事情 | E2B 加 JuiceFS | Sprites 自带的盘 |
| --- | --- | --- |
| 系统弄坏了，回到之前 | 换台新机器，数据都在，**网址变了** | 原地退回，网址不变 |
| 睡着时到点出简报 | **不出**，要外面有人叫 | 自己醒来出，出完接着睡 |
| 要连开 25 小时 | **只给 1 小时**（Pro 24 小时） | 可以一直续，文档没写上限 |
| 整台机器突然没了 | 数据都在 | **数据跟着没了** |

E2B 接上 JuiceFS 以后，「换机器会丢数据」这个差别就没有了，反过来是 Sprites 自带的盘会丢。所以剩下的真差别是三件：到点自己醒、一直开着、原地退回。

## Cloudflare Computer

另外三家是「对话在这边，借一台机器跑命令」。它反过来：一条对话就是一个 Durable Object，文件、聊天记录和 agent 都在里面，要执行时才临时找地方跑，用的是同一批文件。

| 执行方式 | 是什么 | 本机实测 |
| --- | --- | --- |
| `worker-shell` | JavaScript 写的 bash，没有 npm、python、git | 几十毫秒 |
| `codemode` | 直接跑一段 JavaScript | 几十毫秒 |
| `container-shell` | 真的 Linux 容器 | 第一次开机 3 到 5 秒 |

```
浏览器 ─▶ 本机服务 ─▶ Durable Object：chat() + 官方工具 + 文件（SQLite）
                          ├─ worker-shell
                          ├─ codemode
                          └─ container-shell：执行前把文件送进去，执行完把改动收回来
```

想亲眼看：新对话选 Cloudflare，点第一个例子，再点右边的「停掉容器」，「文件」里都还在。右边「刚才发生的」是它自己报的每一步。

- **只在本机跑，没有部署**，用的是官方的 `wrangler dev`。选它时自动起来，要开着 Docker；第一次要下载镜像，要几分钟。容器的快慢和线上不一样。
- 大模型用的还是 `.env` 里那个，不是 Cloudflare 的。
- 文件在这条对话自己那里，不和你的 `~` 通，也不和别的对话通，所以不能中途换别家。
- 容器能上 HTTPS 网站和 Debian 软件源，连不到这台电脑和局域网。
- 还没接：网页预览、skill、定时检查、对比。

代码在 `cloudflare/`，先看 `cloudflare/src/computer.ts`。真机检查：`pnpm live-cloudflare`。

### 参考：这种架构适合谁

来自 [TennyZhuang 的 X 帖子](https://x.com/zty0826/status/2139211835094270433)（2027-01-01）。下面是他的看法，我们没有验证：

- agent 不住在机器里，这种架构本身很好，但他试过以后认为只有 Cloudflare 这样的厂商适合做，小厂做不了。
- 主要的问题是模型费用：agent 由平台来跑，就只能用正价 API，用不了用户的模型订阅。卖沙箱的可以让用户在机器里登录自己的订阅，他说这是打擦边球。
- 所以他认为适合两头：没有 AI 订阅的普通用户，和本来就用正价 API、要求数据不留存的企业。

对应到这个项目：Cloudflare 选项用的是 `.env` 里的 API 钥匙；在 E2B 的 `~` 里装 Claude Code，就是让用户登录自己订阅的那种，但没有用真账号登录过，能不能这样用要看模型厂商的条款。

他的实验代码是 [antiproton](https://github.com/botiverse/antiproton)（Apache-2.0，同样跑在 Cloudflare Durable Objects 上）。值得看的是：等模型回答时让 Durable Object 先休眠，真要编译、开浏览器时才临时挂一台沙箱。

## Skill

`skills/` 下每个文件夹一个，格式是通用的 [Agent Skills](https://agentskills.io/specification)。点左下角「设置」能看每个文件的原文。
输入框打「/」会列出现在能用的，选一个就一定用它；不打斜杠，模型自己判断。

- **只有说明**（`meeting-minutes`）：后端读出来交给模型，不开机器。
- **带脚本**（`doc-digest`）：整个文件夹放进沙箱执行。脚本自己调 DeepSeek，钥匙不在沙箱里，
  由 E2B 的 Secrets、Sprites 的 Connectors 在请求离开沙箱时补上。
- **7×24 小时助手**（`personal-assistant`）：[E2B 对比 Sprites](#e2b-对比-sprites) 跑的就是它。命令行跑：`pnpm live-drill`，
  前面加 `VERBOSE=1` 连每一步的命令和返回一起打出来。
- **文件夹检查**（`posix-check`）：[s3fs 对比 JuiceFS](#s3fs-对比-juicefs) 跑的就是它。命令行跑：`pnpm live-drill mounts`。
- **游戏擂台**（`/game-arena 一只猫在躲陨石`）：一句话，两个 HTML 小游戏同场比。脚本并行调大模型写，用沙箱里的真浏览器
  试玩，出错自动修，最后打分选冠军。写代码、试玩、修错在对话里和展厅网页里都是直播，做完两个都能玩。
  一场约两分钟、几美分，最多调 16 次大模型。

`.env` 里填好 `DEEPSEEK_API_KEY` 后跑一次 `pnpm model-key`，存进这两家；换钥匙也是再跑一次。Sprites 那边用的是本机 `fly` 的登录，
而且只有带 `tanstack-sandbox-lab-model` 标签的机器才放行，所以 `SPRITES_API_KEY` 要用 `policy.label` 是这个标签的令牌，它建的机器会自动带上。

## 还能做什么

- 独立机器的对话，在每一家各有自己的一台机器，用到时才开，换走再换回来还是原来那台。
- 改文件、跑命令前先问你，也可以关掉让它直接做。
- 随时停下；刷新页面或重启服务后，对话和等批准的操作都还在。
- 右侧面板直接管机器：文件增删改查、终端、网页预览、存档和恢复、删除机器。

| | Sprites | E2B |
| --- | --- | --- |
| 闲置后 | 睡着，软件还在 | 2 分钟后暂停（开过预览的 10 分钟），软件和内存还在 |
| 能预览的端口 | 只有 8080 | 任意 |

## 想借用哪块

先看 [examples/disk-on-e2b.ts](examples/disk-on-e2b.ts)：40 来行，一块存在 R2 的盘先后挂到两台 E2B 机器上，第一台删掉，文件还在。
`pnpm example` 能直接跑，十几秒，跑完自己收拾。

| 想要 | 看这里 | 一起带走 |
| --- | --- | --- |
| 盘的接口 | `src/disks/disk.ts` | `src/lib/types.ts` 里的 `Traffic` |
| `~` 存在 R2，换机器还在（JuiceFS） | `src/disks/juicefs-disk.server.ts`、`juicefs.py` | 同目录的 `disk-table`、`r2-disk`，`src/mounts/mount-tool`，`src/store/r2`，`src/lib/shell`、`serial` |
| 同上，用 s3fs | `src/disks/s3fs-disk.server.ts`、`s3fs-traffic.py` | 上一行除了 JuiceFS 那两个，加 `src/mounts/s3fs.server.ts`、`s3fs.lock` |
| 只把 R2 的一个目录挂上，能读写或只读 | `src/mounts/machine-mounts.server.ts`、`rclone.server.ts` | `src/mounts/mount-tool`、`src/store/` |
| 只给一个目录、会过期的 R2 钥匙 | `src/store/r2.server.ts` 的 `shortKey` | 不用 |
| Sprites 接 TanStack AI，补上官方包的坑 | `src/providers/sprites.server.ts` | `src/lib/shell`、`pause` |
| Archil 接 TanStack AI（官方没有） | `src/providers/archil.server.ts` | `src/disks/archil-disk`，`src/lib/shell`、`pause` |
| Cloudflare Computer 接 TanStack AI，本机就能跑 | `cloudflare/` | `src/store/chat-persistence`、`chat-schema`，`src/agent/runs`，`src/lib/` 里它引用的几个 |
| 沙箱里的脚本调大模型，钥匙不进沙箱 | `src/providers/model-access.server.ts` | 不用 |
| 机器断了自动换一台接着做 | `src/machines/machines.server.ts` | 和这个应用连得紧，适合照着写，不适合直接搬 |

几个 `.py` 和 `.lock` 是运行时按 `src/…` 的路径读的，换了位置要改读它的那一行。

引用只朝一个方向：`lib`、`store` 在最底下，往上是 `mounts`、`disks`、`providers`、`machines`，最上面是 `drills`、`agent`、`server`。
例外只有两处：`store/schema.ts` 从 `disks` 拿盘的建表语句；`lib/queries.ts` 是页面取数据用的，会用到 `server`。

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
