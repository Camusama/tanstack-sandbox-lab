import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SCHEMA_SQL } from './schema'

export function openDatabase(file: string): DatabaseSync {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  const upgrading = !db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'ready_machines'`).get()
  db.exec(SCHEMA_SQL)
  // 有这张表之前就开着的机器，里面已经是用户的文件，不能拿固定存储里的去盖
  if (upgrading)
    db.exec('INSERT INTO ready_machines SELECT DISTINCT provider_sandbox_id FROM sandbox_instances')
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
