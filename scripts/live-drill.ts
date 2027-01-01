/**
 * 命令行里跑一遍「E2B 对比 Sprites」：E2B 用 JuiceFS 的 ~，Sprites 用自带的盘，各建一条临时对话，同时跑同一个任务，跑完连机器一起删。
 * 用法：pnpm live-drill            两家都跑
 *       pnpm live-drill e2b       只跑一家
 *       pnpm live-drill mounts    跑「s3fs 对比 JuiceFS」：同一家，s3fs 和 JuiceFS 各一遍，加上 s3fs 或 juicefs 只跑一边
 * 前面加 VERBOSE=1，每一步执行了什么、返回了什么也打出来
 */
import { randomUUID } from 'node:crypto'
import { runDrill } from '../src/drills/drill.server'
import { juiceDisks } from '../src/disks/juicefs-disk.server'
import { ownDisks } from '../src/disks/own-disk.server'
import { MOUNT_LABELS, STORE_PREFIX } from '../src/lib/types'
import type { ProviderId, TrialMount } from '../src/lib/types'
import { computerService, trialDisk } from '../src/machines/computer.server'
import { s3fsDisks } from '../src/disks/s3fs-disk.server'
import { machineMounts } from '../src/mounts/machine-mounts.server'
import { openDatabase } from '../src/store/db.server'
import { fixedStore } from '../src/store/fixed-store.server'
import { r2Bucket, r2Config } from '../src/store/r2.server'
import { workStore } from '../src/store/work-store.server'

const db = openDatabase(':memory:')
const config = { ...r2Config(), prefix: `test-${randomUUID()}/` }
const bucket = r2Bucket(config)
const work = workStore(db, bucket)
const root = r2Bucket({ ...config, prefix: '' })
const stop = new AbortController()
process.once('SIGINT', () => stop.abort())

const wanted = process.argv.slice(2)
const drill = async (skill: string, { provider, mount }: { provider: ProviderId; mount: TrialMount }) => {
  const id = `live-${randomUUID()}`
  const disks = { s3fs: () => s3fsDisks(db, config, root), juicefs: () => juiceDisks(db, config, root), own: () => ownDisks(db) }[mount]()
  const trial = computerService(db, work, disks, machineMounts(config, fixedStore(bucket), { workspace: false }), { key: id, disk: trialDisk(id) })
  try {
    const { rows, seconds } = await runDrill(skill, { thread: { id, provider }, machines: trial.machines, home: trial, signal: stop.signal, onRows: () => {} })
    console.log(`\n${provider} · ${MOUNT_LABELS[mount]}（${seconds} 秒）`)
    for (const { title, group, state, text, log = [], traffic } of rows) {
      if (group) console.log(`== ${group.title}`)
      console.log(`${state.padEnd(5)} ${title}\n      ${text}`)
      if (traffic) console.log(`      R2：${JSON.stringify(traffic.calls)} 等了 ${traffic.waitedMs}`)
      if (process.env.VERBOSE) for (const entry of log) console.log(`        [${new Date(entry.at).toLocaleTimeString()} ${entry.machine} ${entry.ms}ms] ${entry.what}\n          -> ${entry.out}`)
    }
  } finally {
    await trial.discard()
    await work.remove(id)
  }
}

const sides: Array<{ provider: ProviderId; mount: TrialMount }> =
  wanted[0] === 'mounts'
    ? [{ provider: 'e2b', mount: 's3fs' }, { provider: 'e2b', mount: 'juicefs' }]
    : [{ provider: 'e2b', mount: 'juicefs' }, { provider: 'sprites', mount: 'own' }]
const only = wanted[0] === 'mounts' ? wanted[1] : wanted[0]
await Promise.all(
  sides.filter(({ provider, mount }) => !only || only === mount || only === provider).map((side) => drill(wanted[0] === 'mounts' ? 'posix-check' : 'personal-assistant', side)),
)
const volumes = await root.list(config.prefix.replace('/', '-'))
if (volumes.length) throw new Error(`R2 里还剩 ${volumes.length} 个盘上的文件`)
await bucket.remove([STORE_PREFIX])
const left = await bucket.list('')
if (left.length) throw new Error(`R2 里还剩 ${left.length} 个临时文件`)
process.exit(0)
