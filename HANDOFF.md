# 交接文档

> 任何人或 Agent 只读这一份就能接手。改了代码就更新这里，再 commit、push。
> 仓库是公开的：密钥、账号信息不许写进来。

最后更新：2026-12-31

## 在做什么

一个全部用 TanStack 搭的网页工作台：一条对话配一台沙箱机器，可以在 E2B 和 Sprites 之间切换，默认 E2B。
业务上要体现**存算分离**，固定存储在机器外面，有两个用处：
人设和记忆在页面上编辑、沙箱只能读；任务做出来的文件写在挂载的盘上，机器断了换一台接着做。
功能组织参考 [hatch-os-lab](https://github.com/Camusama/hatch-os-lab)，不做它的 OS 部分。
怎么跑见 [README.md](README.md)。

## 主人定过的事

- 新起项目，全站用 TanStack 这一套；hatch-os-lab 只参考功能，不改它。不用自己实现 OS。
- 代码放 GitHub Camusama 账号下的独立仓库，**公开**。每次改完都 commit 并 push。
- 提交信息和 PR 不加 AI 署名。
- **Cloudflare 的沙箱去掉了**，只留 Sprites 和 E2B。以前的实现在 git 历史里（`worker/` 目录）。
- 页面上能编辑 `Memory.md` 和 `Personal.md`，它们在固定的存储里，沙箱只能读这两个。
- 固定存储用 **Cloudflare R2，要挂载**，放本机太简陋。只用桶 `tanstack-sandbox-lab`，主人别的桶不许碰。
- 页面要有信息图标：一句话说存储在哪，下面用真实代码片段讲后端怎么走 S3 API、怎么挂到机器上，不要大段文字。
  片段写在 `StoreInfo.tsx`，改了 `r2.server.ts` 或 `mounts.server.ts` 要一起改。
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
- 跟主人用中文沟通。

## 现在到哪一步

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

- 两家对比（2026-12-31）：命令行和页面真模型都跑完整场，中途刷新、停下也试过，结论见「两家到底差在哪」。

没验证的：

- Sprites 连开几天没有真等过，只确认了能关掉自动睡觉、E2B 不答应超过 1 小时。

- 本机服务自己在任务中途被杀：对话和机器都还在，要用户再发一句才会继续，没有专门测过。
- 上万个文件的工作区没有试过，最多试过不到九百个（装依赖）。

待主人做：`.env` 里现在这把 R2 钥匙在聊天里贴过，而且能碰到账号里别的桶。换一把只选
`tanstack-sandbox-lab` 的，填进 `.env`，重启服务，再把老的删掉。换完后开着的机器会在下次用时重新挂载。

DeepSeek 的钥匙也在聊天里贴过，换的时候改 `.env` 再跑 `pnpm model-key`。

## 结构

agent 循环跑在本机服务里，机器只是它的工具。没有用官方的 `withSandbox()`：它在停下或断线时会销毁机器。

```
src/routes/api.chat.ts            对话入口：chat() + 持久化 + 断线续传
src/agent/                        工具、系统提示词（带上人设和记忆）、停下
skills/                           每个文件夹一个 skill，SKILL.md 格式
src/agent/skills.server.ts        读 skill；把带脚本的放进沙箱执行
src/machines/model-access.server.ts  沙箱里的脚本怎么调大模型
src/store/r2.server.ts            R2 的读写，以及给机器签短期钥匙
src/store/fixed-store.server.ts   人设和记忆的正本
src/store/work-store.server.ts    工作文件：页面直接看和改、存档的副本、写入和断开的记录
src/machines/mounts.server.ts     把 R2 挂到机器上、核对、重新挂、等传完
src/machines/providers.server.ts  两家的配置，加一家从这里开始
src/machines/machines.server.ts   一条对话在每家一台机器；发现断了、换新机器、接着挂；存档、预览
src/machines/sprites.server.ts    官方 Sprites 包的补丁，见下
src/machines/preview-proxy.server.ts  预览转发
src/drills/                       对比任务：能对这条对话的机器做的动作、按步骤跑
src/watches/                      定时检查：取网页、挑出要比的部分、比较、提醒
src/server/functions.ts           页面能调的全部服务端动作
src/store/                        SQLite，文件在 data/lab.db
src/components/                   页面；StoreCards 是人设和记忆，Work 是存和断的状态，StoreInfo 是说明
```

## 怎么挂载

桶里：`profile/` 是人设和记忆，`work/<对话>/files/` 是工作区，`work/<对话>/saves/<存档>/` 是存档的副本。

- 机器里装 rclone（版本和校验值写死在 `mounts.server.ts`），开两个挂载进程，配置、缓存、日志都在 `/opt/lab`。
- **钥匙**：主钥匙只在本机。每块盘用它在本地签一把 24 小时的短期钥匙，限定目录，`/store` 那把只读。
  机器里的 root 看得到这两把，所以安全靠的是钥匙的权限，不是靠藏。
- **每次用机器前核对**：最上层挂载对不对、挂载进程在不在、钥匙还剩不剩一小时、是不是现在这把主钥匙签的、人设和记忆的 sha256。
  不对就重挂；换钥匙前先等没传完的传完。核对时顺便清掉目录缓存，这样页面和另一家机器的改动才看得到。
- `/workspace` 底下的空目录设成不可写（`chattr +i`），盘没挂上时写入会报错，不会悄悄留在机器里。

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

都是真机测的，E2B 是免费版。对比时两家走同一套步骤，E2B 没有的接口用机器里的 systemd 补上。

| 事情 | E2B | Sprites |
| --- | --- | --- |
| 程序崩了自己重启 | 能，自己写 systemd 服务 | 能，登记一次服务 |
| 睡着时被网址叫醒 | 能，约 0.5 秒（要开 `autoResume`） | 能，约 2 到 3 秒 |
| 睡着时到点自己干活 | **不能**，机器里的定时器也停了，要外面有人叫 | 能，平台自带的定时器会叫醒它 |
| 一直开着 | **最多 1 小时**（Pro 24 小时），暂停后重新计时 | 没有上限 |
| 退回存档 | 只能开新机器，**网址会变** | 原地退回，网址不变 |
| 整台没了 | 盘也没了，从 R2 拿回来 | 一样 |

自带的盘不算差别：两家睡着再醒都在，删了都没。跨机器、跨两家要用的文件放 R2。

- 「两家对比」按键：`createComparison` 一次建两条对话，`threads.pair_id` 相同。页面看到成对的就左右并排（网址带 `solo` 只看一条），
  空的成对对话一打开就自己发出 `/personal-assistant`（`COMPARE`，在 `lib/types.ts`）。这两条里跑 `run_drill` 不用再批准，别的操作照旧。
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
