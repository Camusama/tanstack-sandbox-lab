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
import type { ProviderId, WorkSave, WorkState } from '../lib/types'
import type { WorkStore } from '../store/work-store.server'
import { quote } from './commands.server'
import { machineService } from './machines.server'
import type { MachineMounts } from './mounts.server'
import { providerEntry } from './providers.server'

/** 机器登记和记录里，用它代替对话的编号。两个家目录各一台：E2B 和 Sprites 共用一个，Archil 的在它自己的盘上 */
export const COMPUTER = 'computer'
export const ARCHIL_COMPUTER = 'archil'
const DISK_NAME = 'home'
/** 命令一直在跑的时候，隔这么久存一次 */
const SYNC_MS = 60_000
/** 连着跑很多条命令时，两次之间至少隔这么久：每次存都要让程序停两三秒 */
const GAP_MS = 15_000
const E2B_AWAKE_MS = 10 * 60_000

/** 刚挂上：告诉系统家目录在这里（ssh 只认系统里登记的），让 npm -g 装进家目录，再把用户自己要起的东西起起来 */
const SETTLE_IN = [
  'set -e; ready=/tmp/lab-home-ready; [ ! -e $ready ] || exit 0',
  `$([ "$(id -u)" = 0 ] || echo sudo -n) sed -i -E ${quote('s#^(')}"$(id -un)"${quote(`:([^:]*:){4})[^:]*#\\1${HOME_DIR}#`)} /etc/passwd`,
  `cd ${HOME_DIR} && mkdir -p .local/bin`,
  `[ -e .npmrc ] || echo ${quote('prefix=${HOME}/.local')} > .npmrc`,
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
    open = (id: ProviderId) => providerEntry(id).open(HOME_DIR),
    control = null,
  }: {
    key?: typeof COMPUTER | typeof ARCHIL_COMPUTER
    open?: (id: ProviderId) => SandboxProvider
    control?: Parameters<typeof machineService>[4]
  } = {},
) {
  let creating: Promise<string> | undefined
  /** 每个人就一块，第一次用时建 */
  const diskId = () =>
    (creating ??= (async () => {
      const found = (await disks.disks.list()).find(({ name }) => name === DISK_NAME)
      return (found ?? (await disks.disks.create({ name: DISK_NAME }))).id
    })())

  const latest = async (): Promise<WorkSave | null> => {
    const { syncedAt, files, bytes } = await disks.disks.get(await diskId())
    return syncedAt === null ? null : { at: syncedAt, count: files, size: bytes, files: [], ...(disks.live ? { live: true } : {}) }
  }

  /** 存一大堆东西时别睡过去：E2B 从最后一次连接算起 2 分钟就暂停，不管里面在干什么 */
  const keepingAwake = async <T>(handle: SandboxHandle, task: () => Promise<T>): Promise<T> => {
    const timer = setInterval(() => void open(handle.provider as ProviderId).resume({ id: handle.id }).catch(() => undefined), 30_000)
    try {
      return await task()
    } finally {
      clearInterval(timer)
    }
  }

  const syncs = new Map<string, { again: boolean; stopped: boolean }>()
  let syncedAt = 0
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
  /** 在后台存一次。正在存就等它存完再存一次，不耽误下一条命令 */
  const sync = async (handle: SandboxHandle): Promise<void> => {
    const running = syncs.get(handle.id)
    if (running) return void (running.again = true)
    const where = { provider: handle.provider as ProviderId, sandboxId: handle.id }
    const state = { again: true, stopped: false }
    syncs.set(handle.id, state)
    try {
      while (state.again) {
        await pause(Math.max(0, syncedAt + GAP_MS - Date.now()))
        if (state.stopped) return
        state.again = false
        const changed = await keepingAwake(handle, () => disks.sync(handle, HOME_DIR))
        syncedAt = Date.now()
        if (changed)
          work.note(key, { kind: 'saved', ...where, changed: 0, removed: 0, files: (await latest())!.count, during: false })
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
    if (disks.live) return disks.mount(handle, id, HOME_DIR)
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
        throw new Error('「我的电脑」没有存档')
      },
      bringBack: async () => {},
      dropCopy: async () => {},
    },
    {
      async attach(handle, _, root) {
        await store.attach(handle, key, root)
        await mount(handle)
        if (ready.has(handle.id)) return
        const result = await handle.process.exec(SETTLE_IN, { cwd: '/' })
        if (result.exitCode !== 0) throw new Error(`家目录没准备好：${result.stderr.trim().slice(-300)}`)
        ready.add(handle.id)
      },
      async settle(handle) {
        void sync(handle)
        return 0
      },
      during(handle) {
        if (Date.now() - syncedAt > SYNC_MS) void sync(handle)
      },
      async detach(handle) {
        // 卸载自己会存最后一次，排着队的就不用存了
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

    /** 页面上看的：上次存了多少、断过没有 */
    state: async (): Promise<WorkState> => ({
      // 一直在盘上的没有「上次存」这回事，也就不去问
      save: disks.live ? null : await latest(),
      events: work.events(key),
      disk: await diskId(),
    }),

    /**
     * 每分钟看一眼。醒着就存一次：开着的编辑器、后台服务不经过这里也会改文件。
     * 睡了几小时没人用就存好、扔掉。
     */
    async tend(now = Date.now()) {
      for (const provider of PROVIDER_IDS) {
        const { sandboxId, lastUsedAt } = machines.status(key, provider)
        if (!sandboxId) continue
        const idle = now - lastUsedAt!
        if (!(await machines.awake(key, provider))) {
          if (idle >= COMPUTER_IDLE_HOURS * 3600_000) await machines.retire(key, provider)
          continue
        }
        if (disks.live) continue
        // E2B 每连一次就多醒 2 分钟，一直去存它就睡不着了；它没人用最多也只醒 10 分钟
        if (provider === 'e2b' && idle > E2B_AWAKE_MS) continue
        if ((await disks.disks.get(await diskId())).mountedOn !== sandboxId) continue
        const handle = await open(provider).resume({ id: sandboxId })
        if (handle) await sync(handle)
      }
    },
  }
}
