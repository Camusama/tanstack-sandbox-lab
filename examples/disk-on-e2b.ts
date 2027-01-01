/**
 * 最小的例子：一块存在 R2 的盘，先后挂到两台 E2B 机器上，第一台没了，文件还在。
 * 用法：pnpm example（.env 里要有 E2B 和 R2 的钥匙，跑完自己收拾干净）
 *
 * 换成 s3fs：juiceDisks 改成 s3fsDisks。换成 Sprites：provider 改成 sprites(SPRITES_API_KEY)，见 src/providers/sprites.server.ts。
 */
import { DatabaseSync } from 'node:sqlite'
import { e2bSandbox } from '@tanstack/ai-sandbox-e2b'
import { DISKS_SQL } from '../src/disks/disk-table.server'
import { juiceDisks } from '../src/disks/juicefs-disk.server'
import { exec } from '../src/lib/shell.server'
import { r2Bucket, r2Config } from '../src/store/r2.server'

const HOME = '/home/me'

// 盘的登记放在 SQLite 里：有哪几块、各挂在哪台机器上。真用时换成一个文件
const db = new DatabaseSync(':memory:')
db.exec(DISKS_SQL)
const config = r2Config()
const disks = juiceDisks(db, { ...config, prefix: 'example-' }, r2Bucket({ ...config, prefix: '' }))
const provider = e2bSandbox({ apiKey: process.env.E2B_API_KEY!, timeoutMs: 10 * 60_000 })

const { id } = await disks.disks.create({ name: 'home' })
const first = await provider.create({})
let second: typeof first | undefined
try {
  await disks.mount(first, id, HOME)
  await exec(first, `echo 你好 > ${HOME}/note.txt`)
  await disks.sync(first, HOME)
  console.log('第一台写好了，现在把它删掉')
  await first.destroy()

  second = await provider.create({})
  // force：盘还登记在第一台上，但它已经没了
  await disks.mount(second, id, HOME, { force: true })
  console.log('第二台读到：', await exec(second, `cat ${HOME}/note.txt`))
  await disks.unmount(second, HOME)
} finally {
  await first.destroy().catch(() => undefined)
  await second?.destroy()
  await disks.disks.delete(id, { force: true })
}
