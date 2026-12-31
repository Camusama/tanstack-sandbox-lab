/** 服务端的单例，路由和 server function 都从这里取。 */
import { sqlitePersistence } from '../store/chat-persistence.server'
import { database } from '../store/db.server'
import { fixedStore } from '../store/fixed-store.server'
import { r2Bucket, r2Config } from '../store/r2.server'
import { threadStore } from '../store/threads.server'
import { workStore } from '../store/work-store.server'
import { machineService } from '../machines/machines.server'
import { machineMounts } from '../machines/mounts.server'
import { startTicking, watchService } from '../watches/watches.server'
import type { Thread } from '../lib/types'

function build() {
  const db = database()
  const config = r2Config()
  const bucket = r2Bucket(config)
  const work = workStore(db, bucket)
  const store = fixedStore(bucket)
  const mounts = machineMounts(config, store)
  const watches = watchService(db)
  startTicking(watches)
  return {
    persistence: sqlitePersistence(db),
    threads: threadStore(db),
    machines: machineService(db, work, mounts),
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

/** 换机器、删机器、恢复存档之前：正在回复或等批准时不许动 */
export async function requireIdle(threadId: string) {
  const { runs, interrupts } = lab().persistence.stores
  if (await runs.findActiveRun!(threadId)) throw new Error('这条对话正在回复，等它结束再操作')
  if ((await interrupts.listPending(threadId)).length)
    throw new Error('这条对话停着等你批准，先处理那一条再操作')
}
