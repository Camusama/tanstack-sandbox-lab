/** 前后端共用的形状。这里不放任何服务器代码。 */
export const PROVIDER_IDS = ['archil', 'e2b', 'sprites', 'cloudflare'] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]
/** 文件在 R2 里的两家，能互相换。Archil 的在它自己的盘上；Cloudflare 的在每条对话自己的 Durable Object 里 */
export const R2_PROVIDERS = ['e2b', 'sprites'] as const satisfies ReadonlyArray<ProviderId>
export const inR2 = (id: ProviderId) => (R2_PROVIDERS as ReadonlyArray<ProviderId>).includes(id)

// ---- 对话 ----

/** ask：改动和命令先问；auto：直接做 */
export const APPROVAL_MODES = ['ask', 'auto'] as const
export type ApprovalMode = (typeof APPROVAL_MODES)[number]

/** own：机器自带的盘 */
export const TRIAL_MOUNTS = ['s3fs', 'juicefs', 'own'] as const
export type TrialMount = (typeof TRIAL_MOUNTS)[number]

export interface Thread {
  id: string
  title: string
  provider: ProviderId
  approval: ApprovalMode
  /** 「对比」一起建的两条对话，这个值相同。平时是 null */
  pairId: string | null
  /** 用「我的电脑」：和别的这类对话共用一台机器和一个家目录。新对话默认是它。false 是以前建的独立机器（工作区用 rclone 挂 R2），现在页面上不再建。Archil 上的都是 true */
  computer: boolean
  /** 这条对话自己的 ~ 怎么挂：单独选的，或者对比的一边。平时共用的那个是 null */
  mount: TrialMount | null
  createdAt: number
  updatedAt: number
}

// ---- 机器 ----

export interface ProviderInfo {
  id: ProviderId
  label: string
  hint: string
  /** 没配好的原因；空 = 可以用 */
  missing: string
  /** 能预览的端口；null = 任意 */
  previewPort: number | null
}

export interface Machine {
  provider: ProviderId
  /** null = 这条对话在这一家还没有机器 */
  sandboxId: string | null
  lastUsedAt: number | null
}

export interface FileEntry {
  name: string
  path: string
  type: 'file' | 'dir'
}

export interface CommandResult {
  exitCode: number
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
  ms: number
}

export interface Checkpoint {
  id: string
  label: string
  createdAt: number
}

export const WORKSPACE = '/workspace'

/** 「我的电脑」的家目录挂在哪。两家都用同一个位置，记着绝对路径的软件换了机器才不会坏 */
export const HOME_DIR = '/home/me'
/** 电脑睡了这么久没人用，就存好、把机器扔掉，下次用再开一台 */
export const COMPUTER_IDLE_HOURS = 4

// ---- Skill ----

/** 消息开头的 `/名字`，点名用哪个 skill */
export const SLASH = /^\/([a-z0-9-]*)(?=\s|$)/

export interface SkillInfo {
  name: string
  description: string
  /** 空 = 只有说明，用它不需要机器 */
  scripts: Array<string>
  resources: Array<string>
  /** 脚本自己要调大模型 */
  needsModel: boolean
  /** SKILL.md 原文 */
  content: string
  /** 用哪家机器时为什么不能用；空 = 能用 */
  blocked: Record<ProviderId, string>
}

/** 这条对话的机器是不是和别的对话共用的 */
export const sharesMachine = ({ computer, mount }: Pick<Thread, 'computer' | 'mount'>) => computer && !mount

/** 对比用的 skill 会把机器弄断、退回存档，只能在自己有一台机器的对话里跑 */
export const ownMachineOnly = ({ scripts }: Pick<SkillInfo, 'scripts'>) => scripts.includes('scripts/drill.mjs')
export const OWN_MACHINE = '它会把机器弄断，不能在共用的「我的电脑」上跑，点「新对话」，打开「对比」再用'

/** 脚本跑着时报的进度：要么是几条并行的活，要么是一行字 */
export interface SkillProgress {
  items?: Array<{
    label: string
    text: string
    done: number
    state: 'running' | 'ok' | 'bad'
    /** 正在写的东西的最后一段 */
    code?: string
    /** 已经走过的步骤 */
    log?: Array<{ text: string; state: 'info' | 'ok' | 'bad' }>
  }>
  line?: string
}

// ---- 对比和运行细节 ----

/** 挂载程序真的发给 R2 的请求 */
export interface Traffic {
  calls: Array<{ method: string; count: number; ms: number }>
  /** 有请求在路上、还没回来的时间。null = 在后台传，程序不用等 */
  waitedMs: number | null
  /** 最前面的几个，不含 shell */
  first: Array<{ at: number; method: string; path: string; status: number; ms: number }>
  /** 开终端时读 .bashrc 这些的，算在总数里，没列在 first 里 */
  shell?: number
}

/** 对比时真的做过的一件事：一条命令，或者对服务商接口的一次调用 */
export interface DrillEntry {
  at: number
  machine: string
  what: string
  out: string
  ms: number
}

/** 对比任务的一步。两家各在自己的对话里走同样的步骤 */
export interface DrillRow {
  title: string
  /** 从这一步起是新的一组，写在上面的标题 */
  group?: { title: string; note?: string }
  /** ok 扛住了；warn 能用但有代价；bad 没扛住；info 只是交代发生了什么 */
  state: 'waiting' | 'running' | 'ok' | 'warn' | 'bad' | 'info'
  text: string
  /** 哪里是模拟的，空 = 都是真的 */
  simulated?: string
  log?: Array<DrillEntry>
  traffic?: Traffic
}

// ---- 新对话里的选择 ----

/** 对比建好两条对话后，各自发的第一句话：两家不同就比机器，同一家就比 ~ 的挂法 */
export const COMPARE = { providers: '/personal-assistant', mounts: '/posix-check' }
export const MOUNT_LABELS: Record<TrialMount, string> = { s3fs: 's3fs', juicefs: 'JuiceFS', own: '自带的盘' }

/** 新对话里选的一边：哪家的机器，~ 放在哪 */
export interface Side {
  provider: ProviderId
  /** Archil 和 Cloudflare 只有它们自己的放法，是 null */
  mount: TrialMount | null
}
/** 每家能选的 ~，第一个是默认 */
export const HOMES: Record<ProviderId, ReadonlyArray<TrialMount>> = { e2b: ['juicefs', 's3fs'], sprites: ['own', 'juicefs'], archil: [], cloudflare: [] }

// ---- 固定存储 ----

/** 固定存储在 Cloudflare R2。人设和记忆不属于任何机器，机器里只读地挂着。 */
export const STORE_FILES = ['Personal.md', 'Memory.md'] as const
export type StoreFileName = (typeof STORE_FILES)[number]
/** 在桶里的哪个目录 */
export const STORE_PREFIX = 'profile/'
/** 机器里挂在哪 */
export const STORE_MOUNT = '/store'
export const STORE_FILE_LIMIT = 64 * 1024

export interface StoreFile {
  name: StoreFileName
  content: string
  /** 内容的 sha256，保存时用来发现别处改过，也用来核对机器里那份是不是最新 */
  version: string
  /** null = 还没写过 */
  updatedAt: number | null
}

/** 真的在机器里试一遍读和写得到的结果 */
export interface StoreProof {
  files: Array<{
    name: StoreFileName
    /** 机器里读到的和存储里的一样 */
    readable: boolean
    /** 写进去了没有；应当永远是 false */
    writable: boolean
    /** 机器拒绝写入时的原话 */
    refusal: string
  }>
  /** 绕开挂载，拿机器里的钥匙直接写 R2 */
  direct: { writable: boolean; refusal: string }
}

export interface StoreState {
  bucket: string
  /** 桶里的目录，平时是空的 */
  prefix: string
  files: Array<StoreFile>
}

// ---- 工作文件和家目录 ----

/** 命令跑着的时候，每隔几秒看一眼 R2 里多了什么 */
export const WORK_LOOK_SECONDS = 5
/** 页面上最多列多少个文件 */
export const WORK_SHOWN = 200

/** 一条对话的 /workspace 就是 R2 里的一个目录，这是它现在的样子 */
export interface WorkSave {
  /** 最后一个文件是什么时候写进去的 */
  at: number
  count: number
  size: number
  /** 前 WORK_SHOWN 个 */
  files: Array<{ path: string; size: number }>
}

export type WorkEvent = { at: number } & (
  | ({ provider: ProviderId; sandboxId: string } & (
      | { kind: 'started' }
      /** during：命令还在跑的时候看到的 */
      | { kind: 'saved'; changed: number; removed: number; files: number; during: boolean }
      | { kind: 'failed'; message: string }
      | { kind: 'lost' }
      | { kind: 'restored'; files: number; savedAt: number }
      | { kind: 'deleted' }
    ))
  /** 直接改在 R2 里，没经过机器。by 空着是老记录，都是页面改的 */
  | { kind: 'edited'; path: string; by?: 'page' | 'agent' }
)

/** 装在家目录里的一样软件 */
export interface HomeTool {
  name: string
  version: string
  /** 怎么装的 */
  by: string
}

export interface WorkState {
  /** 「我的电脑」的是上次存进 R2 的家目录，不列文件名 */
  save: WorkSave | null
  /** 「我的电脑」那块盘的编号 */
  disk?: string
  /** 「我的电脑」上次跑完命令时，家目录里装了什么。机器不在也看得到 */
  tools?: Array<HomeTool>
  /** 新的在前 */
  events: Array<WorkEvent>
}

// ---- 定时检查 ----

/** 定时检查比较哪一部分。都空着就比整页的字 */
export interface WatchPick {
  /** 接口返回 JSON 时取其中一项，比如 `data.items[0].price` */
  jsonPath: string
  /** 只看带这几个字的行 */
  keyword: string
}
export interface WatchInput extends Partial<WatchPick> {
  title: string
  url: string
  minutes: number
}
export const WATCH_MINUTES = { min: 5, max: 1440 }
export const WATCH_LIMIT = 50

export interface WatchChange {
  id: number
  /** failing：连着几次都查不成，after 里是原因 */
  kind: 'changed' | 'failing'
  at: number
  before: string
  after: string
  seen: boolean
}
export interface Watch extends WatchPick {
  id: string
  threadId: string
  title: string
  url: string
  minutes: number
  paused: boolean
  /** 上次查到的内容，只有开头一段 */
  value: string
  checkedAt: number
  checks: number
  /** 上一次没查成的原因 */
  error: string
  /** 新的在前 */
  changes: Array<WatchChange>
}
