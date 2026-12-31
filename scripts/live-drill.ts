/**
 * 真开机器跑两家同场对比，跑完就删。
 * 用法：pnpm live-drill                 三个都跑
 *       pnpm live-drill deal-watch     只跑一个
 */
import { randomUUID } from 'node:crypto'
import { runDrill } from '../src/drills/drill.server'
import { machineMounts } from '../src/machines/mounts.server'
import { openDatabase } from '../src/store/db.server'
import { fixedStore } from '../src/store/fixed-store.server'
import { r2Bucket, r2Config } from '../src/store/r2.server'
import { workStore } from '../src/store/work-store.server'

const config = { ...r2Config(), prefix: `test-${randomUUID()}/` }
const bucket = r2Bucket(config)
const work = workStore(openDatabase(':memory:'), bucket)
const mounts = machineMounts(config, fixedStore(bucket))
const stop = new AbortController()
process.once('SIGINT', () => stop.abort())

const wanted = process.argv.slice(2)
for (const skill of wanted.length ? wanted : ['morning-brief', 'expense-tracker', 'deal-watch']) {
  const { rows, seconds } = await runDrill(skill, { mounts, work, signal: stop.signal, onRows: () => {} })
  console.log(`\n${skill}（${seconds} 秒）`)
  for (const { title, cells } of rows)
    console.log(`${title}\n  E2B      ${cells.e2b.state.padEnd(5)} ${cells.e2b.text}\n  Sprites  ${cells.sprites.state.padEnd(5)} ${cells.sprites.text}`)
}
const left = await bucket.list('')
if (left.length) throw new Error(`R2 里还剩 ${left.length} 个临时文件`)
process.exit(0)
