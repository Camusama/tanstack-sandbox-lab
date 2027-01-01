/**
 * 「我的电脑」：家目录才是这台电脑，机器只是临时借来的。
 *
 * 选了它的对话共用一台机器、一个家目录。家目录是一块盘（src/disks/），同一时间只挂在一台机器上；
 * 机器断了、换到另一家、或者几小时没人用被扔掉，下次用时开一台新的，把盘挂回来，登录过的、装在家目录里的都还在。
 *
 * 机器的开、断、换都走 machineService 那一套，这里只是把「工作区挂 R2」换成「家目录挂盘」。
 */
import type { DatabaseSync } from 'node:sqlite'
import type { SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import type { DiskClient } from '../disks/disk'
import { COMPUTER_IDLE_HOURS, HOME_DIR, PROVIDER_IDS } from '../lib/types'
import type { HomeTool, ProviderId, WorkSave, WorkState } from '../lib/types'
import type { WorkStore } from '../store/work-store.server'
import { quote } from './commands.server'
import { listTools, PREPARE_TOOLS } from './home-tools.server'
import { machineService } from './machines.server'
import type { MachineMounts } from './mounts.server'
import { providerEntry } from './providers.server'

/** 机器登记和记录里，用它代替对话的编号。两个家目录各一台：E2B 和 Sprites 共用一个，Archil 的在它自己的盘上 */
export const COMPUTER = 'computer'
export const ARCHIL_COMPUTER = 'archil'
const DISK_NAME = 'home'
/** 对比的两边，和单独选了 s3fs 或自带的盘的对话：各自一台机器、一块自己的盘，不碰「我的电脑」 */
export const trialDisk = (threadId: string) => `trial-${threadId}`

/** 刚挂上：告诉系统家目录在这里（ssh 只认系统里登记的），让 npm -g 装进家目录，再把用户自己要起的东西起起来 */
const settleIn = (tools: boolean) => [
  'set -e; ready=/tmp/lab-home-ready; [ ! -e $ready ] || exit 0',
  `$([ "$(id -u)" = 0 ] || echo sudo -n) sed -i -E ${quote('s#^(')}"$(id -un)"${quote(`:([^:]*:){4})[^:]*#\\1${HOME_DIR}#`)} /etc/passwd`,
  `cd ${HOME_DIR} && mkdir -p .local/bin`,
  `[ -e .npmrc ] || echo ${quote('prefix=${HOME}/.local')} > .npmrc`,
  ...(tools ? [PREPARE_TOOLS] : []),
  `if [ -f startup.sh ]; then HOME=${HOME_DIR} setsid nohup bash -lc 'bash ~/startup.sh' > startup.log 2>&1 < /dev/null & fi`,
  'touch $ready',
].join('\n')

export function computerService(
  db: DatabaseSync,
  work: WorkStore,
  disks: DiskClient,
  store: Pick<MachineMounts, 'attach'>,
  {
    key = COMPUTER,
    disk = DISK_NAME,
    open = (id: ProviderId) => providerEntry(id).open(HOME_DIR),
    control = null,
  }: {
    key?: string
    disk?: string
    open?: (id: ProviderId) => SandboxProvider
    control?: Parameters<typeof machineService>[4]
  } = {},
) {
  let creating: Promise<string> | undefined
  /** 每个人就一块，第一次用时建 */
  const diskId = () =>
    (creating ??= (async () => {
      const found = (await disks.disks.list()).find(({ name }) => name === disk)
      return (found ?? (await disks.disks.create({ name: disk }))).id
    })())

  const latest = async (): Promise<WorkSave | null> => {
    // 一直在盘上，只分是不是新的，不去数有多少文件
    return (await disks.disks.get(await diskId())).used ? { at: Date.now(), count: 0, size: 0, files: [] } : null
  }

  /** 写一大堆东西时别睡过去：E2B 从最后一次连接算起 2 分钟就暂停，不管里面在干什么 */
  const keepingAwake = async <T>(handle: SandboxHandle, task: () => Promise<T>): Promise<T> => {
    const timer = setInterval(() => void open(handle.provider as ProviderId).resume({ id: handle.id }).catch(() => undefined), 30_000)
    try {
      return await task()
    } finally {
      clearInterval(timer)
    }
  }

  const toolsOf = (): Array<HomeTool> => {
    const row = db.prepare("SELECT value_json FROM metadata WHERE scope = 'home-tools' AND key = ?").get(key)
    return row ? JSON.parse(String(row.value_json)) : []
  }
  const rememberTools = async (handle: SandboxHandle) => {
    db.prepare("INSERT INTO metadata (scope, key, value_json) VALUES ('home-tools', ?, ?) ON CONFLICT (scope, key) DO UPDATE SET value_json = excluded.value_json")
      .run(key, JSON.stringify(await listTools(handle)))
  }

  const syncs = new Map<string, { again: boolean; stopped: boolean }>()
  /** 命令跑完，在后台等它写的都到固定存储，没写成就告诉用户。平时盘自己会写，不靠这一下 */
  const sync = async (handle: SandboxHandle): Promise<void> => {
    const running = syncs.get(handle.id)
    if (running) return void (running.again = true)
    const where = { provider: handle.provider as ProviderId, sandboxId: handle.id }
    const state = { again: true, stopped: false }
    syncs.set(handle.id, state)
    try {
      while (state.again && !state.stopped) {
        state.again = false
        // 只是给页面看的，没列出来不算出错
        await rememberTools(handle).catch(() => undefined)
        await keepingAwake(handle, () => disks.sync(handle, HOME_DIR))
      }
    } catch (error) {
      if (state.stopped) return
      // 机器断了的话，下次用的时候会发现，不在这里说
      const alive = await open(where.provider).resume({ id: handle.id }).catch(() => null)
      if (alive) work.note(key, { kind: 'failed', ...where, message: error instanceof Error ? error.message : String(error) })
    } finally {
      syncs.delete(handle.id)
    }
  }

  /** 这次服务运行期间确认过已经安顿好的机器 */
  const ready = new Set<string>()

  const registered = (sandboxId: string) =>
    Boolean(db.prepare('SELECT 1 FROM sandbox_instances WHERE thread_id = ? AND provider_sandbox_id = ?').get(key, sandboxId))

  const mount = async (handle: SandboxHandle) => {
    const id = await diskId()
    const { mountedOn } = await disks.disks.get(id)
    // 登记里已经没有的机器就是断掉的那台，直接接过来；还在登记里的是另一家那台，不能抢
    const force = mountedOn !== null && !registered(mountedOn)
    return keepingAwake(handle, () => disks.mount(handle, id, HOME_DIR, { force }))
  }

  const machines = machineService(
    db,
    {
      note: work.note,
      latest,
      // 存了什么由 sync 自己记
      record: async () => {},
      keep: async () => {
        if (!disks.onMachine) throw new Error('「我的电脑」没有存档')
      },
      bringBack: async () => {},
      dropCopy: async () => {},
    },
    {
      async attach(handle, _, root) {
        await store.attach(handle, key, root)
        await mount(handle)
        if (ready.has(handle.id)) return
        // Archil 免费档连不上 conda 的软件源，放了也用不了；临时的盘上不装软件
        const result = await handle.process.exec(settleIn(disk === DISK_NAME && handle.provider !== 'archil'), { cwd: '/' })
        if (result.exitCode !== 0) throw new Error(`家目录没准备好：${result.stderr.trim().slice(-300)}`)
        ready.add(handle.id)
      },
      async settle(handle) {
        void sync(handle)
        return 0
      },
      during() {},
      async detach(handle) {
        // 卸载自己会写完最后的，排着队的就不用等了
        const waiting = syncs.get(handle.id)
        if (waiting) waiting.stopped = true
        await mount(handle)
        await keepingAwake(handle, () => disks.unmount(handle, HOME_DIR))
      },
    },
    open,
    control,
    () => HOME_DIR,
  )

  return {
    machines,

    /** 连机器带盘一起删，里面的东西就没有了。只给临时的盘用 */
    async discard() {
      if (disk === DISK_NAME) throw new Error('「我的电脑」的家目录不能这样删')
      await machines.destroyAll(key)
      const found = (await disks.disks.list()).find(({ name }) => name === disk)
      if (found) await disks.disks.delete(found.id, { force: true })
    },

    /** 挂载程序真的发给 R2 的请求，和真的在跑的挂载命令。自带的盘没有 */
    traffic: disks.traffic,
    mountCommand: disks.mountCommand,
    onMachine: disks.onMachine,

    /** 页面上看的：是哪块盘、断过没有 */
    state: async (): Promise<WorkState> => ({
      save: null,
      events: work.events(key),
      disk: await diskId(),
      tools: toolsOf(),
    }),

    /**
     * 每分钟看一眼。睡了几小时没人用就写完、扔掉。一直醒着的，钥匙快到期就换一把。
     */
    async tend(now = Date.now()) {
      for (const provider of PROVIDER_IDS) {
        const { sandboxId, lastUsedAt } = machines.status(key, provider)
        if (!sandboxId) continue
        const idle = now - lastUsedAt!
        if (!(await machines.awake(key, provider))) {
          if (!disks.onMachine && idle >= COMPUTER_IDLE_HOURS * 3600_000) await machines.retire(key, provider)
          continue
        }
        const id = await diskId()
        if (!disks.expiring?.(id) || (await disks.disks.get(id)).mountedOn !== sandboxId) continue
        const handle = await open(provider).resume({ id: sandboxId })
        if (handle) await mount(handle)
      }
    },
  }
}
