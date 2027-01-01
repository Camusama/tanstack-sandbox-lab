/**
 * 命令行里跑一遍「两家对比」：两家各建一条临时对话，同时跑同一个任务，跑完连机器一起删。
 * 用法：pnpm live-drill            两家都跑
 *       pnpm live-drill e2b       只跑一家
 *       pnpm live-drill mounts    跑「前后对比」：同一家，s3fs 和 JuiceFS 各一遍，加上 s3fs 或 juicefs 只跑一边
 */
import { randomUUID } from 'node:crypto'
import { runDrill } from '../src/drills/drill.server'
import { juiceDisks } from '../src/disks/juicefs-disk.server'
import { R2_PROVIDERS, STORE_PREFIX, TRIAL_MOUNTS } from '../src/lib/types'
import type { ProviderId } from '../src/lib/types'
import { computerService, trialDisk } from '../src/machines/computer.server'
import { s3fs } from '../src/machines/s3fs.server'
import { machineService } from '../src/machines/machines.server'
import { machineMounts } from '../src/machines/mounts.server'
import { openDatabase } from '../src/store/db.server'
import { fixedStore } from '../src/store/fixed-store.server'
import { r2Bucket, r2Config } from '../src/store/r2.server'
import { workStore } from '../src/store/work-store.server'

const db = openDatabase(':memory:')
const config = { ...r2Config(), prefix: `test-${randomUUID()}/` }
const bucket = r2Bucket(config)
const work = workStore(db, bucket)
const machines = machineService(db, work, machineMounts(config, fixedStore(bucket)))
const stop = new AbortController()
process.once('SIGINT', () => stop.abort())

const wanted = process.argv.slice(2)
const drill = async (name: string, skill: string, provider: ProviderId, on: ReturnType<typeof machineService>, id: string, tidy: () => Promise<unknown>) => {
  try {
    const { rows, seconds } = await runDrill(skill, { thread: { id, provider }, machines: on, signal: stop.signal, onRows: () => {} })
    console.log(`\n${name}（${seconds} 秒）\n${rows.map(({ title, state, text }) => `${state.padEnd(5)} ${title}\n      ${text}`).join('\n')}`)
  } finally {
    await tidy()
    await work.remove(id)
  }
}

if (wanted[0] === 'mounts') {
  const root = r2Bucket({ ...config, prefix: '' })
  await Promise.all(
    TRIAL_MOUNTS.filter((mount) => !wanted[1] || wanted[1] === mount).map((mount) => {
      const id = `live-${randomUUID()}`
      if (mount === 's3fs') {
        const on = machineService(db, work, machineMounts(config, fixedStore(bucket), { tool: s3fs }))
        return drill(mount, 'posix-check', 'e2b', on, id, () => on.destroyAll(id))
      }
      const trial = computerService(db, work, juiceDisks(db, config, root), machineMounts(config, fixedStore(bucket), { workspace: false }), { key: id, disk: trialDisk(id) })
      return drill(mount, 'posix-check', 'e2b', trial.machines, id, trial.discard)
    }),
  )
  const volumes = await root.list(config.prefix.replace('/', '-'))
  if (volumes.length) throw new Error(`R2 里还剩 ${volumes.length} 个盘上的文件`)
} else
  await Promise.all(
    R2_PROVIDERS.filter((id) => !wanted.length || wanted.includes(id)).map((provider) => {
      const id = `live-${randomUUID()}`
      return drill(provider, 'personal-assistant', provider, machines, id, () => machines.destroyAll(id))
    }),
  )
await bucket.remove([STORE_PREFIX])
const left = await bucket.list('')
if (left.length) throw new Error(`R2 里还剩 ${left.length} 个临时文件`)
process.exit(0)
