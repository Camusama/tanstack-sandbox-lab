/** 服务端的单例，路由和 server function 都从这里取。整个应用怎么拼起来，看 build() */
import { archilDisks } from '../disks/archil-disk.server'
import { juiceDisks } from '../disks/juicefs-disk.server'
import { ownDisks } from '../disks/own-disk.server'
import { s3fsDisks } from '../disks/s3fs-disk.server'
import { sharesMachine } from '../lib/types'
import type { Thread, TrialMount } from '../lib/types'
import { ARCHIL_COMPUTER, COMPUTER, computerService, trialDisk } from '../machines/computer.server'
import { machineService } from '../machines/machines.server'
import { machineMounts } from '../mounts/machine-mounts.server'
import { archilStore } from '../providers/archil.server'
import { cloudflare } from '../providers/cloudflare.server'
import { archilConfig, providerInfo } from '../providers/providers.server'
import { sqlitePersistence } from '../store/chat-persistence.server'
import { database } from '../store/db.server'
import { fixedStore } from '../store/fixed-store.server'
import { r2Bucket, r2Config } from '../store/r2.server'
import { threadStore } from '../store/threads.server'
import { workStore } from '../store/work-store.server'
import { startTicking, watchService } from '../watches/watches.server'

function build() {
  const db = database()
  const config = r2Config()
  const bucket = r2Bucket(config)
  const work = workStore(db, bucket)
  const store = fixedStore(bucket)
  const mounts = machineMounts(config, store)
  const watches = watchService(db)
  startTicking(watches)
  const threads = threadStore(db)

  const top = r2Bucket({ ...config, prefix: '' })
  const disks = { juicefs: juiceDisks(db, config, top), s3fs: s3fsDisks(db, config, top), own: ownDisks(db) }
  const storeOnly = machineMounts(config, store, { workspace: false })
  const computer = computerService(db, work, disks.juicefs, storeOnly)
  /** 对比的两边，和单独选了 s3fs 或自带的盘的对话：自己一台机器、一块自己的盘 */
  const trials = new Map<string, typeof computer>()
  const trial = (threadId: string, mount: TrialMount) => {
    const known = trials.get(threadId) ?? computerService(db, work, disks[mount], storeOnly, { key: threadId, disk: trialDisk(threadId) })
    trials.set(threadId, known)
    return known
  }

  const archilComputer = providerInfo('archil').missing
    ? null
    : computerService(db, work, archilDisks(archilConfig()), archilStore(store), { key: ARCHIL_COMPUTER })

  setInterval(() => {
    const own = threads.list().flatMap(({ id, mount }) => (mount ? [trial(id, mount)] : []))
    for (const each of [computer, archilComputer, ...own])
      each?.tend().catch((error) => console.error('没照看好「我的电脑」', error))
  }, 60_000).unref()
  return {
    persistence: sqlitePersistence(db),
    threads,
    machines: machineService(db, work, mounts),
    trial,
    computer,
    archilComputer,
    mounts,
    work,
    store,
    watches,
    /** 页面上显示固定存储在哪 */
    place: { bucket: config.bucket, prefix: config.prefix },
  }
}

let instance: ReturnType<typeof build> | undefined
export const lab = () => (instance ??= build())

export function requireThread(id: string): Thread {
  const thread = lab().threads.get(id)
  if (!thread) throw new Error('这条对话不存在')
  return thread
}

/** 这条对话的 ~：自己单独的，或者几条对话共用的「我的电脑」。老的独立机器没有 */
export function computerOf({ id, provider, mount }: Pick<Thread, 'id' | 'provider' | 'mount'>) {
  if (mount) return lab().trial(id, mount)
  if (provider !== 'archil') return lab().computer
  const { archilComputer } = lab()
  if (!archilComputer) throw new Error(`Archil 用不了：${providerInfo('archil').missing}`)
  return archilComputer
}

/** 这条对话用哪台机器。key 是机器登记里的编号 */
export function machineOf(thread: Pick<Thread, 'id' | 'computer' | 'provider' | 'mount'>) {
  const { id, computer, provider, mount } = thread
  if (provider === 'cloudflare') throw new Error('Cloudflare Computer 没有单独的机器')
  if (!computer) return { machines: lab().machines, key: id, home: undefined }
  const home = computerOf(thread)
  return { machines: home.machines, home, key: mount ? id : provider === 'archil' ? ARCHIL_COMPUTER : COMPUTER }
}

/** 用同一台电脑的对话，包括它自己 */
export const sharing = (thread: Thread) =>
  lab().threads.list().filter((other) => sharesMachine(other) && (other.provider === 'archil') === (thread.provider === 'archil'))

/** 在不在回复、有没有等批准的。Cloudflare 的对话记录在它自己的 Durable Object 里 */
export async function activity(threadId: string): Promise<{ busy: boolean; waiting: boolean }> {
  if (requireThread(threadId).provider === 'cloudflare') return cloudflare.state(threadId)
  const { runs, interrupts } = lab().persistence.stores
  return { busy: Boolean(await runs.findActiveRun!(threadId)), waiting: (await interrupts.listPending(threadId)).length > 0 }
}

/** 换机器、删机器、恢复存档之前：正在回复或等批准时不许动 */
export async function requireIdle(threadId: string) {
  const { busy, waiting } = await activity(threadId)
  if (busy) throw new Error('这条对话正在回复，等它结束再操作')
  if (waiting)
    throw new Error('这条对话停着等你批准，先处理那一条再操作')
}

/** 动机器之前。「我的电脑」是共用的，别的对话正在用也不许动 */
export async function requireMachineIdle(thread: Thread) {
  if (!sharesMachine(thread)) return requireIdle(thread.id)
  for (const { id, title } of sharing(thread))
    if (await lab().persistence.stores.runs.findActiveRun!(id)) throw new Error(`「${title}」正在用这台电脑，等它结束再操作`)
}
