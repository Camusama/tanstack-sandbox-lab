/**
 * 命令行里跑一遍「两家对比」：两家各建一条临时对话，同时跑同一个任务，跑完连机器一起删。
 * 用法：pnpm live-drill            两家都跑
 *       pnpm live-drill e2b       只跑一家
 */
import { randomUUID } from 'node:crypto'
import { runDrill } from '../src/drills/drill.server'
import { PROVIDER_IDS } from '../src/lib/types'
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
await Promise.all(
  PROVIDER_IDS.filter((id) => !wanted.length || wanted.includes(id)).map(async (provider) => {
    const id = `live-${randomUUID()}`
    try {
      const { rows, seconds } = await runDrill('personal-assistant', { thread: { id, provider }, machines, signal: stop.signal, onRows: () => {} })
      console.log(`\n${provider}（${seconds} 秒）\n${rows.map(({ title, state, text }) => `${state.padEnd(5)} ${title}\n      ${text}`).join('\n')}`)
    } finally {
      await machines.destroyAll(id)
      await work.remove(id)
    }
  }),
)
const left = await bucket.list('')
if (left.length) throw new Error(`R2 里还剩 ${left.length} 个临时文件`)
process.exit(0)
