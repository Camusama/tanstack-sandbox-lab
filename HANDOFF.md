# 交接文档

> 任何人或 Agent 只读这一份就能接手。改了代码就更新这里，再 commit、push。
> 仓库是公开的：密钥、账号信息不许写进来。

最后更新：2027-01-01

## 在做什么

一个全部用 TanStack 搭的网页工作台：一条对话配一台沙箱机器，可以在 E2B 和 Sprites 之间切换，默认 E2B；也可以选 Archil（家目录在它的盘上），或 Cloudflare（完全用 Cloudflare Computer 自己那一套）。
业务上要体现**存算分离**，固定存储在机器外面，有两个用处：
人设和记忆在页面上编辑、沙箱只能读；任务做出来的文件写在挂载的盘上，机器断了换一台接着做。
功能组织参考 [hatch-os-lab](https://github.com/Camusama/hatch-os-lab)，不做它的 OS 部分。
怎么跑见 [README.md](README.md)。

## 主人定过的事

- 新起项目，全站用 TanStack 这一套；hatch-os-lab 只参考功能，不改它。不用自己实现 OS。
- 代码放 GitHub Camusama 账号下的独立仓库，**公开**。每次改完都 commit 并 push。
- 提交信息和 PR 不加 AI 署名。
- 最早那版 Cloudflare 沙箱去掉了，实现在 git 历史里（`worker/` 目录）。
  **2027-01-01 又加回一个选项**：和 E2B、Sprites、Archil 并列，完全用 Cloudflare Computer 自己那一套，演示它会长什么样。不新建仓库。这个仓库从头到尾是为了学习，别的部分保持市面上最标准的做法，不许弄乱。
  只在本机跑，主人没有同意过部署。
- 页面上能编辑 `Memory.md` 和 `Personal.md`，它们在固定的存储里，沙箱只能读这两个。
- 固定存储用 **Cloudflare R2，要挂载**，放本机太简陋。只用桶 `tanstack-sandbox-lab`，主人别的桶不许碰。
- 页面要有信息图标：一句话说存储在哪，下面用真实代码片段讲后端怎么走 S3 API、怎么挂到机器上，不要大段文字。
  片段写在 `StoreInfo.tsx`，改了 `r2.server.ts` 或 `machine-mounts.server.ts` 要一起改。
- 页面各处要能体现「长任务干到一半机器断了，能从固定存储恢复」。
- skill 要支持两种：只有说明的不开机器；带脚本的在沙箱里跑，脚本自己能调大模型。用**典型做法**，不自己造中转。
  沙箱里的大模型用 DeepSeek 官方接口。
- `/game-arena` 是两个游戏同场（不是四个），做成 HTML，页面上要能看到制作的过程。
- 回答整段出现（不逐字）没关系，不用管。原因在 magpie 网关。
- E2B、模型网关的密钥复制自 hatch-os-lab 本机的 `.env`，主人同意过。
- Sprites 用本项目专用的令牌（主人同意新建的），名叫 `tanstack-sandbox-lab（自动加标签）`，只能动 `tslab-` 开头、
  带 `tanstack-sandbox-lab-model` 标签的机器，新建的机器会自动带上这个标签。
  重建时用 `POST /v1/tokens`，`policy` 里写 `name_prefix` 和 `label`。
  hatch-os-lab 的令牌限定了它自己的前缀，本项目用不了。
- 参考 [这篇文章](https://michaelsiu.me/blog/personal-agent-on-modal) 的思路（2026-12-31）：只有跑命令才叫醒机器，定时检查不经过机器。
  只学思路，沙箱还是 Sprites 和 E2B，没有换成 Modal。
- E2B 放左边、是默认（2026-12-31）。Sprites 不删，主人还没决定要不要长期留。
- 要用 skill 体现两家的差别：例子从 7×24 小时个人助手（Meta 的 Muse 那类）的常见任务里选，不要奇怪的；一跑起来就当场弄断，不用等 24 小时。
- **「我的电脑」**（2026-12-31）：家目录才是系统本身，机器是无状态的消耗品，几条对话共用。尽量简单，存储接口和 Archil 对齐。
- **接 Archil**（2026-12-31）：放在 E2B 左边，沙箱和家目录盘都用它的，E2B 和 Sprites 保留。用的是免费档，主人没有同意付费。
- **E2B 上用 JuiceFS 加 R2 复刻同一套**（2026-12-31），重点是家目录的挂载。要新注册、付费或开公网地址的办法先问主人。
- **s3fs 对比 JuiceFS**（2027-01-01 改的，原来叫「前后对比」）：要能给别人当场演示，只演示真机上真的有差别的。两边必须对等：同样的机器、都挂整个 `~`、开始放同一份文件。
  「做不对」和「慢」分开说，不能让人以为慢是 POSIX 语义造成的。
  以前的独立机器对话继续用 rclone，s3fs 是单独的一个选项。
- **页面上直接选**（2027-01-01）：不要每样东西一个按键。先选机器，再选 `~` 放在哪，「对比」是个开关。「开一台独立机器」的入口去掉了，旧对话照常能用。
- **每个结果都要有运行细节**：执行了什么、返回了什么、哪台机器、几点，取自那次运行，不许写死；模拟的要标出来。日志里的账号网址和签名不许上页面。
- E2B 那边比之前要接上真的持久化（JuiceFS 的 `~`），接上后没了的差别就去掉。
- 主人的演示顺序见 README「新建对话」，改页面别弄断它。
- 挂载原理（FUSE、按路径还是按编号）写在 s3fs 和 JuiceFS 选项后面的信息图标里（`MountInfo.tsx`），要短。
- **`~` 是用户的，不是对话的**（2027-01-01）：装 Claude Code、Git、Java 这类工具就装进 `~`，换机器、换对话都能直接用。新对话默认用它，这个默认值是协调者替主人选的，主人可以改。
- 跟主人用中文沟通。

## 现在到哪一步

**2027-01-01 的状态：手上没有做到一半的事。** 主人要的都做完、推送了，本机 3300 跑的是最新代码。

- 最近做完的：加了 Cloudflare Computer 选项，见「Cloudflare Computer」。再往前：整理代码，按用途分了 `disks`、`mounts`、`providers`，加了最小例子，功能没变。再往前：新对话页直接选机器和 `~`，打开「对比」多一边；对比的每一步能看到真实命令、返回和 R2 请求；E2B 接上 JuiceFS 再和 Sprites 比。
  主人准备拿它给别人演示，顺序见 README「新建对话」。
- 等主人定的（没定之前都不要动）：
  - Sprites 要不要长期留。
  - 要不要让 3300 开机登录后自己启动。现在重启电脑后要手动 `pnpm dev`。
  - 要不要自动删掉闲了 3 天以上的机器。现在只有「我的电脑」闲 4 小时会收，别的对话的机器要删对话才删。
  - Sprites 的旧令牌 `tanstack-sandbox-lab` 要不要删，见下面「待主人做」。

### 以前做完的

全部做完，都真实跑过（2026-12-30）：

- `pnpm live`：两家的挂载、git 和 sqlite 等普通用法、页面和机器互相看得到改动、人设和记忆只读、
  拿机器里的钥匙越权写读都被拒、挂载程序崩掉、钥匙快到期、**命令跑到一半杀掉机器**、存档恢复、删除。
- 浏览器用真模型：Sprites 写 12 章故事，写到第 6 章断掉机器，新机器从第 7 章接着写完；切到 E2B 看到同一份
  文件；删掉 E2B 机器文件还在；切回闲了七分钟的 Sprites，看得到 E2B 写的新文件。
- `pnpm typecheck`、`pnpm test`、`pnpm build` 通过。
- 主人的人设和记忆已从 `data/store` 搬进 R2，核对一致。本机那份现在没有代码会读，留着当备份，主人说删才删。

- 两种 skill（2026-12-30）：会议纪要全程没开机器；长文摘要在 E2B 里调 DeepSeek 跑出摘要，走的是页面加真模型。
  Sprites 也一样跑通了，`pnpm live sprites` 全部通过。
- 游戏擂台（2026-12-30）：在页面上打斜杠选中，E2B 和 Sprites 都跑完整场，两个游戏都用键盘鼠标真玩过；
  游戏里读外层页面、读存储、联网都试过，全被拦下。高峰价一场约 $0.03 到 $0.05，一两分钟；修得多会更贵更久。

- 不叫醒机器（2026-12-31，`pnpm live` 两家都过）：E2B 闲 121 秒、Sprites 闲 31 秒自己睡着；睡着时写、改、读文件 0.2 到 0.6 秒，
  机器一直没醒；叫醒跑命令 E2B 3.1 秒、Sprites 5.0 秒，看得到睡着时的改动。
- 定时检查（2026-12-31）：在页面上用真模型建过、提醒过、让它看过，全程没开机器。

- E2B 对比 Sprites（2026-12-31）：命令行和页面真模型都跑完整场，中途刷新、停下也试过，结论见「两家到底差在哪」。

- 我的电脑（2026-12-31）：家目录换成 JuiceFS 加 R2。`pnpm live-computer` 整套通过，包括一边不停改文件一边随机断机 5 次，页面上用真模型也走过一遍。

- Archil（2026-12-31）：`pnpm live-archil` 整套通过，页面上用真模型也走过一遍，细节见「Archil」。

- 新建对话的选择页、每步的运行细节、主人的四步演示（2027-01-01）：页面上用真模型各走了一遍，两个对比命令行也各跑过。
- s3fs 对比 JuiceFS（2027-01-01 两边都改成整个 `~`）：命令行和页面真模型都跑完整场，删对话后机器、盘、R2 都清干净了。挂载拆出工具以后，`pnpm live e2b` 又全部通过，Sprites 这次没有重跑。

- 工具跟着 `~` 走（2027-01-01）：页面上用真模型装了 Git、Java、Claude Code，断掉机器后在另一条对话里直接用，再换到 Sprites 上编译运行了 Java。
  登录 Claude Code 只走到它的欢迎页，没有用真账号登录过。

- Cloudflare Computer（2027-01-01）：页面上用真模型走过批准、刷新后接着看、中途停下（容器里的程序真的停了）、停掉容器文件还在、服务重启后文件和对话还在；`pnpm live-cloudflare` 通过。
  加它的同时在页面上用真模型重跑过 E2B 的 `~` 和两个对比，结果照旧。Archil 这次没有重跑。

没验证的：

- Cloudflare Computer：只在本机的 `wrangler dev` 里跑过，没有部署，线上的快慢、费用、休眠都没测。容器闲 5 分钟自己停，是把时间调成 20 秒试的：页面开着也会停，跑得比这更久的命令不会被停掉。

- 我的电脑：真的闲 4 小时后自动收起来没有等过（自动测试里拨快时间测了）；几万个文件以上的家目录没有试过，最多试过 1.2 万个。JuiceFS 连着挂几天、回收站到期清理没有等过。

- Sprites 真的连开过 72 分钟（2026-12-31）：没人碰它，机器里的程序自己续时，每 10 秒记一次，中间没断过。连开几天还没真等过。

- 本机服务自己在任务中途被杀：对话和机器都还在，要用户再发一句才会继续，没有专门测过。
- 上万个文件的工作区没有试过，最多试过不到九百个（装依赖）。

待主人做：`.env` 里现在这把 R2 钥匙在聊天里贴过，而且能碰到账号里别的桶。换一把只选
`tanstack-sandbox-lab` 的，填进 `.env`，重启服务，再把老的删掉。换完后开着的机器会在下次用时重新挂载。

DeepSeek 的钥匙也在聊天里贴过，换的时候改 `.env` 再跑 `pnpm model-key`。

Archil 的钥匙也在聊天里贴过，换的时候改 `.env` 里的 `ARCHIL_API_KEY`，重启服务，再把老的删掉。

Sprites 的旧令牌 `tanstack-sandbox-lab` 还在 Fly 账号里，已经不用了：现在用的是名字带「（自动加标签）」的那把。删旧的要主人点头，还没问到答复，别删错。

## 结构

agent 循环跑在本机服务里，机器只是它的工具。没有用官方的 `withSandbox()`：它在停下或断线时会销毁机器。

```
examples/disk-on-e2b.ts           最小的例子：一块盘先后挂两台机器（pnpm example）
src/routes/api.chat.ts            对话入口：chat() + 持久化 + 断线续传

src/server/lab.server.ts          整个应用怎么拼起来；一条对话用哪台机器、哪个 ~
src/server/functions.ts           页面能调的全部服务端动作
src/agent/                        工具、系统提示词（带上人设和记忆）、停下；skills.server.ts 读 skill，把带脚本的放进沙箱执行
src/drills/                       对比任务：drill 按步骤跑，box 是能对机器做的动作，ways 是每家具体怎么做

src/machines/machines.server.ts   一条对话在每家一台机器；发现断了、换新机器、接着挂；存档、预览
src/machines/computer.server.ts   我的电脑：共用的机器，家目录挂盘，闲了收起来
src/machines/commands.server.ts   跑用户的命令、起服务；home-tools.server.ts 软件怎么装进家目录

src/providers/providers.server.ts 各家的配置，加一家从这里开始
src/providers/sprites.server.ts   官方 Sprites 包的补丁，见下
src/providers/archil.server.ts    Archil 的沙箱，接成 SandboxProvider；人设和记忆的副本
src/providers/model-access.server.ts  沙箱里的脚本怎么调大模型；preview-proxy.server.ts 预览转发

src/providers/cloudflare.server.ts  要用时把 cloudflare/ 在本机跑起来，再把请求转给它
cloudflare/src/computer.ts        Cloudflare Computer：一条对话一个 Durable Object，文件、对话、agent、三种执行方式
cloudflare/                       其余：index 是入口，egress 管容器能上哪些网站，network/ 堵住局域网，docker.sh 是 wrangler 用的 docker

src/disks/disk.ts                 盘的接口，照 Archil。下面四种实现，一种一个文件
src/disks/juicefs-disk.server.ts  JuiceFS 加 R2（E2B、Sprites）；机器里跑的是 juicefs.py
src/disks/s3fs-disk.server.ts     s3fs 直接挂 R2；s3fs-traffic.py 从它的日志里数请求
src/disks/own-disk.server.ts      就用机器自己的盘（Sprites 的「自带的盘」），机器没了就没了
src/disks/archil-disk.server.ts   Archil 的盘，开新机器前把家目录腾出来
src/disks/disk-table.server.ts    盘的登记；r2-disk.server.ts 是 JuiceFS 和 s3fs 共用的

src/mounts/mount-tool.server.ts   挂载工具的接口；rclone.server.ts 平时用，s3fs.server.ts（版本在 s3fs.lock）选了 s3fs 才用
src/mounts/machine-mounts.server.ts  把 R2 的目录挂到机器上、核对、重新挂、等传完

src/store/r2.server.ts            R2 的读写，以及给机器签短期钥匙
src/store/fixed-store.server.ts   人设和记忆的正本
src/store/work-store.server.ts    工作文件：页面直接看和改、存档的副本、写入和断开的记录
src/store/                        其余是 SQLite，文件在 data/lab.db
src/lib/                          前后端共用的形状（types.ts）和小工具；shell.server.ts 是在沙箱里跑命令的那几个
src/watches/                      定时检查：取网页、挑出要比的部分、比较、提醒
skills/                           每个文件夹一个 skill，SKILL.md 格式
src/components/                   页面；Start 是新对话的选择页，DrillSteps 和 TrafficView 是运行细节，StoreCards 是人设和记忆，Work 是存和断的状态，StoreInfo 是说明
```

引用只朝一个方向：`lib`、`store`，往上 `mounts`、`disks`、`providers`、`machines`，最上面 `drills`、`agent`、`server`。
别的项目要借用哪块，README「想借用哪块」有清单；改了这几个文件夹之间的引用要一起改它。

老的独立机器（工作区用 rclone 挂 R2）页面上已经不再新建，但以前的对话还在用，所以代码留着。哪天那几条对话不要了，
`rclone.server.ts`、`machine-mounts.server.ts` 里 workspace 那半、`work-store.server.ts` 的大部分可以一起删。

## 怎么挂载

桶里：`profile/` 是人设和记忆，`work/<对话>/files/` 是工作区，`work/<对话>/saves/<存档>/` 是存档的副本。

- 机器里装 rclone（版本和校验值写死在 `rclone.server.ts`），开两个挂载进程，配置、缓存、日志都在 `/opt/lab`。
- **钥匙**：主钥匙只在本机。每块盘用它在本地签一把 24 小时的短期钥匙，限定目录，`/store` 那把只读。
  机器里的 root 看得到这两把，所以安全靠的是钥匙的权限，不是靠藏。
- **每次用机器前核对**：最上层挂载对不对、挂载进程在不在、钥匙还剩不剩一小时、是不是现在这把主钥匙签的、人设和记忆的 sha256。
  不对就重挂；换钥匙前先等没传完的传完。核对时顺便清掉目录缓存，这样页面和另一家机器的改动才看得到。
- `/workspace` 底下的空目录设成不可写（`chattr +i`），盘没挂上时写入会报错，不会悄悄留在机器里。

## 我的电脑

代码里叫「我的电脑」（`threads.computer`），页面上叫「我的 ~」。新对话默认建的就是：几条对话共用一台机器和一个家目录 `/home/me`。
选了 s3fs 或自带的盘，就是这条对话自己一台机器、一块自己的盘（`threads.mount`）。`computer` 是 false 的是旧的独立机器，工作区用 rclone 挂 R2，页面上不再新建。侧栏按看到的是哪个 `~` 分组。

- **软件装进 `~`**（`home-tools.server.ts`）：命令行软件用 pixi 装（conda-forge 的包，不要 root，连系统库一起放进 `~/.local/envs`，命令在 `~/.local/bin`）。
  第一次用时把 pixi 放进 `~/.local/bin`，每台新机器写一份 `/etc/profile.d/lab-home.sh`（`PIXI_HOME`、`JAVA_HOME`）。npm 全局包和 Claude Code 官方脚本本来就装在 `~/.local`。
  这些规矩写在系统提示词里，用户只说「帮我装 Java」就行；机器自带的那份不算装过，不许用 apt。
- 装了什么：每次命令跑完在后台数一遍，记在 `metadata` 表，机器不在时页面也看得到。
- 刚换机器时第一次跑要从 R2 取：`~` 里 1.4 GB 时 `java -version` 约 10 秒、`claude --version` 约 5 秒；约 2 GB 又带着 code-server 自己起来时，编译运行 Java 加看三个版本一共约 50 秒。之后就正常。
- 换机器后后台会预取整个 `~`，它占着盘；马上又换走时 `detach()` 先停掉它，卸载占着就重试 30 秒。
- 页面的「终端」一次只跑一条命令。要交互的（登录 Claude Code）让 agent 装 `ttyd` 起在 8080，预览网址只有本机能打开。
- 有两个「我的电脑」，家目录互不相通：Archil 上的（要在右边选），和 E2B、Sprites 共用的。下面说的存取是后一个，前一个见「Archil」。
- 新对话默认在 E2B，已经有共用的对话就跟着它在的那家。Archil 要在发第一句话之前在右边选：免费档每月只有 1 小时，也连不上 conda 的软件源。
- **接口**在 `disk.ts`，和 Archil 的对应关系：

  | 我们的 | Archil |
  | --- | --- |
  | `disks.create / get / list / delete` | npm 包 `disk` 的同名方法（删除是 `disk.delete()`） |
  | `mount(handle, 盘, 目录)` | `archil mount <盘> <目录> --region … --exclusive`，令牌走 `ARCHIL_MOUNT_TOKEN` |
  | `mount(…, { force: true })` | `archil mount … --force` |
  | `sync` / `unmount` | `archil sync <目录>` / `archil unmount <目录>` |

- **现在的实现是 JuiceFS 加 R2**（`juicefs-disk.server.ts` 在本机服务里，`juicefs.py` 在机器里）：家目录是真的挂载，文件切成块放 R2 的 `<盘>/chunks/`，
  元数据（文件名、权限、由哪些块组成）是机器盘上的一个 SQLite，不用另开数据库，也就不用注册、付费或开公网地址。
- **元数据怎么到 R2**：每秒看一眼，有改动就拍一张快照，**等快照用到的块都传完，才传快照**（`checkpoints/<世代>/<编号>.db.gz`）。
  这个顺序不能改：块是先落机器盘、后台再传的（`--writeback`，不这样每个小文件都要等 R2 三百毫秒），元数据先到的话断机后文件会缺块。
  [Sprites 早期用 JuiceFS 就栽在这里](https://fly.io/blog/sprites-block-device/)。没有用 Litestream，也是因为它不会等块。
- **世代**：每换一台机器加一，只从最新的一版接着写，块的编号跳过一百万。旧机器万一又活过来，写的是旧世代，没人会读。
  钥匙 24 小时到期，删掉的块留 48 小时，所以失联的旧机器也删不到新机器要用的。
- **会丢多少**：机器突然没了，丢最后几秒。一口气写几千个小文件（装依赖）时，要等它们都传完才有新的一版，可能丢这一两分钟的。丢的是最近的改动，留下的都是完整的。
- **快慢**（E2B，真机）：换机器约 4 秒能用；1.2 万个文件的 `npm install` 32 到 48 秒，机器自己的盘 16 秒，之后约 50 秒传完；
  500 次 SQLite 事务约 1 秒；新机器第一次读要现取，所以挂好就在后台预取（不到 3 GB 时），1.2 万个文件 28 秒。
- 盘挂在 `/opt/lab/home/volume`，里面的 `home` 再绑到 `/home/me`：JuiceFS 在盘的最上层占了 `.config` 这个名字，直接挂会用不了 `~/.config`。
- E2B 只有约 500 MB 内存，挂盘时加 1 GB 交换空间，不加的话装个 npm 包整台会卡死。
- 盘在桶的最上层，名字是 `dsk-…`（JuiceFS 不支持放进子目录）。测试的带 `test-…-` 前缀。
- **什么时候换机器**：断了、换到另一家、点「换一台机器」、睡了 4 小时没人用（`COMPUTER_IDLE_HOURS`，本机服务开着才会查）。
- 盘记着自己挂在哪台上。那台还在登记里就不许别的机器抢；登记里没有了（断掉的）才用 `force` 接过来。
- 放在家目录外面的都会丢。换到新机器后会在后台跑一遍 `~/startup.sh`（日志 `~/startup.log`），要自动装的软件、自动起的服务写在里面。
- 两家的用户名和编号不一样，所以家目录固定在 `/home/me`，挂之前在元数据里改成当前用户的，`/etc/passwd` 也改过去（ssh 只认它）。命令用登录 shell 跑。
- 内容在 R2 里**没有另外加密**（以前用 restic 时有），靠的是桶不公开。要加可以用 JuiceFS 的 `--encrypt-rsa-key`。
- `data/lab.db` 丢了，R2 里的家目录还在，但要手动把 `disks` 表里的编号和世代补回来。
- **谁读得到**：家目录里会有登录凭证。普通对话的机器钥匙只管自己的 `work/` 目录，读不到盘（实测 403）；设置里的「对话文件」不列这类对话；
  电脑自己的「文件」页不列最外层的隐藏文件。盘的短期钥匙在机器里，只有 root 读得到，而且只能动这块盘。
  但电脑里的 agent 本来就能读家目录，提示词只是要求它别打印、别外传，真正的关口是跑命令前的批准。
- 没做的：退回某个旧版本（删掉的文件在 `/opt/lab/home/volume/.trash` 里留两天，要用 root 去拿）；页面上删掉整个家目录。对比任务会弄断机器，不许在电脑上跑。

## s3fs 对比 JuiceFS

- 选择页走 `startThreads({ sides })`：一边就建一条，两边就建一对（`pair_id` 相同）。两边同一家就跑 `/posix-check`，不同家就跑 `/personal-assistant`（`COMPARE`）。结果表在 README。
- **运行细节**：`box.server.ts` 把每条命令、每次服务商接口的调用记成一条（`note`），机器编号只留尾巴。开机写单元文件这类准备工作也记，纯粹等结果的用 `quiet` 不记。
- **R2 请求**：s3fs 开 `dbglevel=info` 写日志，`s3fs-traffic.py` 只挑方法、文件、状态码和时间；日志里有账号网址，原文不许往外给。
  几个请求同时在路上时日志分不清谁是谁，个数和「等了多久」准，单个耗时是大概的。断机的那一步数到断之前。
  JuiceFS 没有这种日志，只从它的 `.stats` 数个数，它在后台传，所以没有「等了多久」。
- **边更新边读**：s3fs 改名是复制再删，别的程序会正好读到文件不存在。只试 20 秒时 5 次里碰上 3 次，所以最多试 60 秒、碰上就停，两边规则一样。这样连试 6 次都碰上了（7 到 32 秒），JuiceFS 试了 3 次、各 60 秒，一次没有。没碰上就照实显示没碰上。
- Git 同时提交：s3fs 上另外量过放开时间跑，4 个里成了 3 个，用了 293 秒，1 个重试 30 次后放弃，`git fsck` 没有坏。所以放在「快不快」。
- 两边都是 `computerService` 加一块叫 `trial-<对话>` 的临时盘，只有盘的实现不同（`s3fs-disk.server.ts`、`juicefs-disk.server.ts`，共用的在 `r2-disk.server.ts`）。
  不碰主人真的家目录，所以能放心断机；`computer` 是 true 但不共用，代码里用 `sharesMachine()` 区分。删对话时连盘一起删。
- 步骤在 `skills/posix-check/scripts/drill.mjs`，在机器里干活的是 `check.py`，都不知道自己在哪一边。开始时放的文件是固定种子生成的，
  算一个内容指纹，断机换机器后再算一次：改名停在一半时内容也没丢，只是分在两个文件夹。
- Archil 没有放进按键：断机会动到主人真的电脑，也费每月 1 小时的免费额度。单独在它上面跑过一遍类似的操作（不断机）：硬链接、SQLite、Git、npm、文件锁都正常。
- **s3fs 的参数已经调到它最好**，别冤枉它：`nomixupload` 不加的话给大文件追加会报 EIO（R2 要求分段一样大）；`compat_dir` 不加看不到页面建的目录；
  开缓存、加并发都试过，没有变快。新建一个小文件它要发 11 个请求，慢在这里。
- 系统自带的 s3fs 1.90 要列整个桶，过不了只能动一个目录的短期钥匙，所以用 conda-forge 的 1.97。空目录要先放一个标记（`needsMarker`）才挂得上。
- **独立机器的对话换成 s3fs 会怎样**（真机，同一家 E2B）：
  - 写 30 个小文件 34 秒，现在的 rclone 0.6 秒；Git 提交 3 次 rclone 17 秒，s3fs 30 秒做不完；npm 装 express rclone 38 秒，s3fs 60 秒做不完。
  - 文件夹里套着文件夹时 `mv` 必报错（5 次都是 `Directory not empty`），文件过去了，留下空的旧文件夹。`pnpm live e2b s3fs` 就停在这一步。
  - 老文件：rclone 存的软链接会变成 `.rclonelink` 普通文件，脚本没有执行权限。页面改的文件，机器最多晚 5 秒看到。
  - 好处是权限真的能改，写完就在 R2。
  - 要换的话，改 `machine-mounts.server.ts` 里 `tool` 的默认值，再处理上面这几条。

## Archil

- 选了 Archil 的对话总是「我的电脑」，几条共用一台机器和一个家目录。盘是主人在控制台建的，编号在 `.env`，
  我们只用里面的 `tanstack-sandbox-lab/home`，盘上别的东西不碰。
- 开机时由 Archil 挂到 `/home/me`，独占写（`queueMs`）。写进去约一秒就到盘上，没有隔一阵存一次这回事。
- 机器没有正常关就没了，写入权会留在盘上，新机器挂不上。`freeHome` 在开新机器前先停掉漏登记的，再收回已经断开的那份，只看我们这个文件夹。
- 实测：开机约 3 秒，机器删掉到换一台能用约 3 到 4 秒；登录文件和权限、Git worktree、写到一半的 SQLite、npm 全局包、code-server 都在。
- **免费档**：每月 1 小时机器（1 核 2 GB）、一次最多连开 30 分钟、盘最多 10 GiB，用完停用不扣费。闲 2 分钟就暂停省时间。
  盘只能在它自己的机器里挂，不能挂到 E2B 或 Sprites 上（要付费版）。
- 装软件进 `~`：npm 的包可以（Claude Code 实测装得上）；conda 的源连不上，别的要从 GitHub 发布页下能直接用的版本。
- **免费档的机器只连得上名单里的网站**：软件源、GitHub 这类、大模型接口。实测 claude.ai、platform.claude.com、x.com 都连不上，
  所以 Claude Code 只能用 API 钥匙，网页账号登录不了；R2 也连不上。
- 所以人设和记忆不是挂 R2，而是把原件抄进机器，再只读地绑到 `/store`，每次用机器前按 sha256 核对。同一块盘一台机器里只能挂一次，没法再挂个只读文件夹。
- 要调大模型的 skill 在 Archil 上不能用：免费档不能在机器外面补钥匙，也不许把钥匙放进去。用 E2B 或 Sprites。
- 命令一结束，Archil 会杀掉它那一组进程，`setsid … &` 有时来不及脱开，所以 `archil.server.ts` 让每条命令晚 0.1 秒结束。
- SDK 里一个程序的输出只能有一个读者：先调 `wait()`，`output` 就读不到东西了。
- 对话有了消息就不能在 Archil 和另外两家之间换，文件不在一处。
- `pnpm live-archil` 约用 2 分钟机器时间，用自己的 `test-…` 文件夹，跑完删掉。

## Cloudflare Computer

- 不走机器那一套（`machines`、`disks` 都不碰）。`/api/chat` 看到是它的对话，就把请求原样转给 Worker，回答也原样递回来；文件、终端、停下、删除也是转过去。对话记录在 Durable Object 里，`data/lab.db` 里只有 `threads` 那一行。
- **都用官方现成的**：`withWorkspace`、三个 backend、`createTanStackTools`。「先问我」就是它的 `approve: 'mutating'`。页面上「刚才发生的」来自它的 `observer`，没有写死的。
- 对话表的建表语句和读写和本机共用（`chat-schema.ts`、`chat-persistence.server.ts`），只换了底下的 SQLite。
- 页面刷新后接着看回答的请求里没有对话编号，所以 `Chat.tsx` 每个请求带上 `x-thread`，后端才知道去哪一家取。
- **Worker 怎么起来**：第一次用到时 `cloudflare.server.ts` 起 `wrangler dev`，端口 3301，日志在 `data/cloudflare.log`，数据在 `data/cloudflare/`（删了文件和对话就没了）。已经有一个在跑就直接用。
  终端里 Ctrl-C 会一起停。用 `kill` 停本机服务时它会留着，下次接着用；**改了 `cloudflare/` 里的 Dockerfile、`start.sh`、`network/` 或升级了包，要先停掉它**，`src/` 里的改动它自己会更新，但更新前开着的容器要先点「停掉容器」，不然下一条命令会卡一分钟再报错（防火墙只认原来的端口）。
- Worker 只听 127.0.0.1，而且要带 `x-lab` 头才理，别的网站借浏览器发不了这个头。它只从 `.env` 拿 `LLM_` 开头的三个，容器里一个都没有。
- **容器碰不到这台电脑**，这是自己加的，别拆：
  - 官方的本机版把局域网地址放过去了，没加之前从容器里真的连上过大模型网关和电脑的 SSH。`network/` 在它管网络的镜像上加了防火墙规则。线上没有这个问题，是 Cloudflare 自己管的。
  - 别的 HTTP 和 HTTPS 都经过 `egress.ts`，只放行 HTTPS 域名和 `deb.debian.org`。容器要信它的证书，在 `start.sh` 里加；Node 不看系统证书，镜像里给 `node` 包了一层。
  - `network/Dockerfile` 里的版本要和 wrangler 里写的一样（`grep proxy-everything node_modules/wrangler/wrangler-dist/cli.js`）。升级 wrangler 或 `@cloudflare/computer` 后跑一遍 `pnpm live-cloudflare`，它会试着从容器连这台电脑。
  - 本机版给容器开了 `SYS_ADMIN`（挂 FUSE 要用），所以它的隔离不如 E2B、Sprites 那种虚拟机，不要拿来跑来路不明的东西。
- 这台 Mac 没装 buildx，wrangler 打镜像会报 `unknown flag: --load`，`docker.sh` 把那两个参数去掉了；装了 buildx 就原样走。
- 官方标着「实验」的是 `worker-shell` 和 `container-shell`，升级时可能要跟着改。
- 没接的：网页预览、skill、定时检查、对比、人设和记忆挂进机器（它们只写在系统提示里）。
- 参考资料（主人要求记下的）：[TennyZhuang 谈这种架构适合谁](https://x.com/zty0826/status/2139211835094270433)，要点和他的实验代码 antiproton 记在 README「参考：这种架构适合谁」。只是记录，没有因此改代码。

## Skill

- 格式是通用的 [Agent Skills](https://agentskills.io/specification)。目录、`load_skill`、`read_skill_resource` 用官方的
  `@tanstack/ai-skills`，平时只给模型看名字和简介，用到才读全文。这些都在本机服务里，不碰机器。
- 输入框打「/」列出这条对话现在能用的 skill，选中后消息以 `/名字` 开头，后端在系统提示里要求这一轮先加载它（`skillsFor`）。
  没配好的（那家没填密钥，或脚本要调大模型但 `pnpm model-key` 没存成功）菜单里没有，模型也看不到，「Skill」标签里写着原因。
  存没存成功记在 `data/model-key.json`，它只记「存过」，不会发现你后来在那两家手动删了。
- 左下角「设置」的「Skill」页（`SettingsSkills.tsx`）列出每个 skill 的文件，点了看磁盘上的原文，只能看不能改。后端 `readSkillFile` 只认 skill 自己列出的文件。
- 官方包不执行脚本，`run_skill_script` 是我们加的：把整个文件夹放到机器的 `/tmp/lab-skills/<名字>-<内容摘要>`，在工作区里跑。
  支持 `.py`、`.sh`、`.js`、`.mjs`。
- 脚本要调大模型，就在 SKILL.md 的 `metadata` 写 `model: required`（这是本项目的约定，规范里没有），
  脚本会拿到 `OPENAI_BASE_URL`、`OPENAI_API_KEY`（占位的字，不是钥匙）、`OPENAI_MODEL`。
- **钥匙由沙箱外面的代理补上**，沙箱里没有。钥匙存在两家自己的密钥库，`pnpm model-key` 存一次：
  - E2B：Secret 存钥匙，「发往 api.deepseek.com 时补上」这条规则由代码在每次跑之前下发。
  - Sprites：连接器里同时存钥匙和规则（只放行有标签的机器、只许 `/chat/completions`），脚本请求机器里的 `sprite.internal`。
- **进度**：脚本往标准错误写 `::progress {"items":[{label,text,done,state,code?,log?}]}`，后端转成 `skill-progress` 事件，
  工具卡片实时画出来，不进给模型看的结果。这是本项目的约定。跑完后步骤留在卡片上，刷新页面就没了；展厅里一直有。
- **游戏擂台** `skills/game-arena`：`arena.mjs` 管比赛，`lib/referee.mjs` 装 Chromium 并试玩，`lib/model.mjs` 调大模型并限次数，
  `stage.mjs` 在 8080 开展厅。作品和 `state.json` 在工作区 `arena/<编号>/`，同一句话再跑会接着做。
  写代码不开思考（开了又慢又贵还常写不完），修错只交改动片段。游戏不可信，靠响应头里的 `sandbox` 和 `default-src 'none'` 隔离。
- 沙箱里的程序拿不到钥匙，但能借它调 DeepSeek，花的是账户余额，这一点两家都没有限额。

## 两家到底差在哪

对比里 E2B 用 JuiceFS 的 `~`，Sprites 用自带的盘，结果表在 README「E2B 对比 Sprites」。都是真机测的，E2B 是免费版。E2B 没有的接口用机器里的 systemd 补上。

- 程序崩了自己重启、睡着时被网址叫醒，两家都能（E2B 约 0.5 秒，要开 `autoResume`；Sprites 约 2 到 3 秒），所以不放进对比。
- 「换机器丢数据」接上 JuiceFS 后不算 E2B 的短处了，已经去掉；Sprites 自带的盘反而会随机器一起没。Sprites 也能选 JuiceFS，那样就不会。
- 2026-12-31 查过文档：E2B 的连开上限是 Hobby 1 小时、Pro 24 小时，暂停再叫醒会重新计时，没有找到能叫醒睡着机器的定时功能；存档只能开成新机器。
  Sprites 有定时（cron），没写连开上限，存档不含内存。连开 25 小时没有真等过，最长等过 72 分钟。
- 成对的对话左右并排（网址带 `solo` 只看一条），空的成对对话一打开就自己发第一句。这两条里跑 `run_drill` 不用再批准，别的操作照旧。
- Sprites 刚存完档就恢复，有时回 409 `sprite_operation_in_progress`，它什么都没做，`sprites.server.ts` 会等两秒再发，最多一分钟。
- **一条对话只用自己那台机器**，不在一条对话里同时跑两家，这是用户定的。
- 步骤写在 `skills/personal-assistant/scripts/drill.mjs`，由**后端**执行（`run_drill`，`src/drills/`），因为要用服务商的钥匙；
  里面不许分是哪一家。同目录的 `.py` 放进机器里跑。能对机器做的动作在 `box.server.ts`。跑完或停下都会把装的服务和定时收拾掉。
- Sprites 一直开着靠机器里的程序自己续（`sprite-env keep-awake`，一次最多一小时，可以一直续）。对比里只续半小时左右，定时也只在这一两个小时里有效，
  本机服务半路没了也不会一直计费。项目的令牌不能改已有机器的 `auto_idle`（403），所以没用它。
- Sprites 名叫 `http` 的服务删不掉（409），只能换。
- 对比装的服务和定时都以 `drill-` 开头。本机服务半路没了会留在机器上，下次在同一条对话里跑时先按这个名字清掉。
- E2B 给已有机器延时，超过上限不报错，悄悄按上限给；建机器时写超了才报错。还有机器在用的存档删不掉，要先关机器。
- Sprites 的服务和定时用 `sprite` 用户跑，E2B 用 root，对比里统一成 root。

## 什么时候叫醒机器

- `run_command`、`start_service`、`run_skill_script`、`open_preview` 会叫醒。聊天、读写文件不会。
- 四个文件工具先问服务商机器醒没醒（`machines.awake()`，问不会叫醒它）：睡着或没有，直接读写 R2；醒着才经过机器。
  醒着也直接读 R2 的话，还开着没关的日志读不到；直接写 R2 的话，正在跑的 Vite 收不到文件变动，页面不会更新。
- 直接改 R2 时带 etag，读和写之间被别处改过就报错，不会盖掉。
- E2B 闲 2 分钟暂停。开过预览的机器每次干完活留 10 分钟（`keepForPreview`），记在内存里，重启服务就忘了，预览网址那时也失效了。

## 定时检查

- `src/watches/`：每 15 秒看一眼谁到点了，取网页，和上次比，变了写一条 `watch_changes`，页面 10 秒内看到。不开机器、不调模型。
- 第一次有请求进来才开始计时（`lab()` 是用到才建的），所以重启服务后要打开一次页面。没开着时欠的，开了以后补查一次。
- **只许去公网**（`fetch.server.ts`）：网址可能是 agent 填的，而它跑在主人电脑上。连接时用的就是核对过的地址，每次跳转重新核对。别放宽。
- 网页内容不进系统提示词。提醒里点「让它看看」只发一句话，agent 自己用 `list_watches` 去读，当资料看。
- 变了只提醒，不自动跑 agent：网页是外人写的，不能让它的改动自己触发命令。定时叫 agent 做事也还没做。
- 连着 3 次查不成提醒一次。

## 机器断了怎么接上

- **写**：文件关上约 1 秒后由 rclone 传到 R2。`machines.working()` 每 5 秒看一眼 R2 多了什么，记到页面上；
  命令结束后等传完再返回，20 秒还没完就先返回并记下还剩几个。
- **发现**：操作报错或心跳查不到机器时才判断。只有服务商明确说没有这台才算断，断网不算。
- **接上**：`machines.prepare()` 开新机器，挂上同一个目录。没有恢复这一步，文件本来就不在机器里。
- **接着做**：不替 agent 重跑命令（不一定能重跑）。工具返回 `interrupted` 和说明，由 agent 先看再接。
- 页面上的「文件」直接读写 R2，不开机器。左下角「设置」的「对话文件」页（`SettingsFiles.tsx`）用的是同一个 `FilesTab`，能选任意一条对话。
- 「模拟机器中断」直接在服务商那边关机器，不改登记，走的是真断时的同一条路。
- **存档**：机器快照里没有工作区，所以在 R2 里另存一份副本，恢复时两边一起换回去。

## 坑

- **页面上没在看的东西不许碰机器。** E2B 每连一次就从那时起至少再醒 2 分钟。「文件」标签以前藏着也会去列目录，
  撞上对比里「连开上限到了」那一秒，E2B 就停不下来，结果变成「一直开着」。现在打开「文件」才列。

- **Ubuntu 下载源偶尔连上了不回话**（域名后面十来台服务器，常有几台很慢或不通），`apt-get` 会一直等。Sprites 新机器要装 fuse3，所以下载限时重试（`INSTALL_FUSE`），
  最多约两分钟，装不上就报原因。
  游戏擂台装浏览器的系统库用 apt 的 `mirror+file:` 给一份镜像名单，不通自动换（`referee.mjs`）；挂载那边以后再卡也可以这么改。
- **E2B 里 Node 调大模型要认系统证书**：补钥匙的代理用自己的证书，Node 不看系统的，所以 `modelEnv` 带上 `NODE_EXTRA_CA_CERTS`。
- **E2B 机器只有约 500 MB 内存**，跑 Chromium 要加 1 GB 交换空间，而且一次只试玩一个。
- **Sprites 连接器不能按名字前缀放行**：那样项目令牌就不许再建这个前缀的机器（403），所以改用标签。
- **短期钥匙不能原地续。** 同一把主钥匙签出来的 access key id 都一样，rclone 里的 AWS SDK 会按它缓存签名，
  换了密钥就报 `SignatureDoesNotMatch`，只能重新挂载。
- **一直开着没关的文件不会上传**，关上才传。长任务要一份一份写成文件。
- **删除、改名每个文件约 0.13 秒**，并行也快不了。装依赖慢，权限一律 755，`chmod` 不起作用。
- **rclone 的 `--daemon` 要把输入输出都重定向掉**，否则 E2B 的命令一直不返回。
- 挂载路径结尾要带斜杠，否则 rclone 会先查同名文件，而短期钥匙没有这个权限。

- **Sprites 2 和官方包对不上。** `@tanstack/ai-sandbox-sprites` 1.1.0 用的读文件、列目录、恢复接口在
  Sprites 2 上没有了，`sprites.server.ts` 补了这三处，官方包更新后可以删。另外它的 `resume` 把任何错误
  都当成机器没了，断网时会误开新机器；这里改成只认 404，这处要留着。
- **Sprites 写文件接口写不进挂载盘**（500），所以先写 /tmp 再搬过去。它写出来的文件属于 root，要用 sudo 删。
- **改了数据库表要重启 `pnpm dev`**，热更新不会重新建表。
- **预览只有本机能打开。** 两家的端口都要带令牌才进得去，由 `preview-proxy.server.ts` 在 127.0.0.1 开
  随机端口转发。服务重启后要重新拿网址。
- **改了 `.env` 要重启服务**，开发模式也一样。
