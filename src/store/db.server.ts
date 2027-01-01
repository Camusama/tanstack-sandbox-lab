import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SCHEMA_SQL } from './schema'

export function openDatabase(file: string): DatabaseSync {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  // 上一版的盘是另一种存法，没有人用过就换成新的表
  const old = db.prepare('PRAGMA table_info(disks)').all().some(({ name }) => name === 'token')
  if (old && !db.prepare('SELECT 1 FROM disks').get()) db.exec('DROP TABLE disks')
  db.exec(SCHEMA_SQL)
  // 老库里没有这几列
  const columns = db.prepare('PRAGMA table_info(threads)').all().map(({ name }) => name)
  if (!columns.includes('pair_id')) db.exec('ALTER TABLE threads ADD COLUMN pair_id text')
  if (!columns.includes('computer')) db.exec('ALTER TABLE threads ADD COLUMN computer integer NOT NULL DEFAULT 0')
  if (!columns.includes('mount')) db.exec('ALTER TABLE threads ADD COLUMN mount text')
  // 进程死掉时还标着 running 的运行不可能再继续，否则页面会一直等它。
  db.exec(
    `UPDATE runs SET status = 'failed', error = '服务重启，这次回复中断了', finished_at = ${Date.now()}
     WHERE status = 'running'`,
  )
  return db
}

// 开发模式下模块会热更新，连接挂在 globalThis 上才不会越开越多，也不会误清正在跑的记录。
const slot = globalThis as typeof globalThis & { __labDb?: DatabaseSync }

export function database(): DatabaseSync {
  return (slot.__labDb ??= openDatabase(resolve(process.env.LAB_DB ?? 'data/lab.db')))
}
