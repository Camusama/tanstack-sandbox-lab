import type { SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { runSandboxInstanceStoreConformance } from '@tanstack/ai-sandbox/testkit'
import { beforeEach, expect, test } from 'vitest'
import type { ProviderId } from '../src/lib/types'
import { machineTools } from '../src/agent/tools.server'
import { machineService } from '../src/machines/machines.server'
import { openDatabase } from '../src/store/db.server'
import { sqliteInstanceStore } from '../src/store/instances.server'
import { threadStore } from '../src/store/threads.server'
import { workStore } from '../src/store/work-store.server'
import type { Bucket } from '../src/store/r2.server'
import { watchService } from '../src/watches/watches.server'
import { memoryBucket } from './memory-bucket'

runSandboxInstanceStoreConformance('SQLite', () => sqliteInstanceStore(openDatabase(':memory:')))

/** 只记谁活着的假 provider */
let alive: Set<string>
let created: number
let destroyFails: boolean
let bucket: Bucket
let attached: Array<string>
let mounted: boolean
let awake: Set<string>
beforeEach(() => {
  bucket = memoryBucket()
  attached = []
  mounted = true
  awake = new Set()
  alive = new Set()
  created = 0
  destroyFails = false
})

function fake(name: ProviderId): SandboxProvider {
  const handle = (id: string) =>
    ({
      id,
      provider: name,
      workspaceRoot: '/workspace',
      fs: { mkdir: async () => {}, exists: async () => false, write: async () => {} },
      process: { exec: async () => ({ stdout: '', stderr: '', exitCode: 0 }) },
      env: { set: async () => {} },
      destroy: async () => void alive.delete(id),
    }) as unknown as SandboxHandle
  return {
    name,
    capabilities: () => ({}) as ReturnType<SandboxProvider['capabilities']>,
    create: async () => {
      const id = `${name}-${++created}`
      alive.add(id)
      return handle(id)
    },
    resume: async ({ id }) => (alive.has(id) ? handle(id) : null),
    destroy: async ({ id }) => {
      if (destroyFails) throw new Error('网络断了')
      alive.delete(id)
    },
  }
}

/** 挂载换成假的，只记给谁挂过 */
const mounts = {
  attach: async ({ id }: SandboxHandle, threadId: string) => void attached.push(`${id} ${threadId}`),
  settle: async () => 0,
  detach: async ({ id }: SandboxHandle, threadId: string) => {
    if (mounted) attached.push(`${id} ${threadId}`)
  },
}
const service = (db = openDatabase(':memory:'), open = fake) =>
  machineService(db, workStore(db, bucket), mounts, open, { awake: async (id) => awake.has(id) && alive.has(id) })

test('同一条对话一直用同一台，服务重启后也是', async () => {
  const db = openDatabase(':memory:')
  const first = await service(db).open('t1', 'sprites')
  expect((await service(db).open('t1', 'sprites')).id).toBe(first.id)
  expect(created).toBe(1)
})

test('换一家、换一条对话都是另一台，换回来还是原来那台', async () => {
  const machines = service()
  const sprites = await machines.open('t1', 'sprites')
  const e2b = await machines.open('t1', 'e2b')
  const other = await machines.open('t2', 'sprites')
  expect(new Set([sprites.id, e2b.id, other.id]).size).toBe(3)
  expect((await machines.open('t1', 'sprites')).id).toBe(sprites.id)
  expect(machines.status('t1', 'e2b').sandboxId).toBe(e2b.id)
})

test('机器自己没了就重新建一台，还是挂同一条对话的工作区', async () => {
  const db = openDatabase(':memory:')
  const machines = service(db)
  await bucket.put('work/t1/files/a.txt', '甲')
  const first = await machines.open('t1', 'e2b')
  alive.delete(first.id)
  const second = await machines.open('t1', 'e2b')
  expect(second.id).not.toBe(first.id)
  expect(machines.status('t1', 'e2b').sandboxId).toBe(second.id)
  expect(attached).toEqual([`${first.id} t1`, `${second.id} t1`])
  expect(workStore(db, bucket).events('t1').map((e) => e.kind)).toEqual(['restored', 'lost', 'restored'])
})

test('同时要机器也只建一台', async () => {
  const machines = service()
  const [a, b] = await Promise.all([machines.open('t1', 'sprites'), machines.open('t1', 'sprites')])
  expect(a.id).toBe(b.id)
  expect(alive.size).toBe(1)
})

test('删机器没成功时登记还在，之后能再删', async () => {
  const machines = service()
  await machines.open('t1', 'e2b')
  destroyFails = true
  await expect(machines.destroy('t1', 'e2b')).rejects.toThrow('网络断了')
  expect(machines.status('t1', 'e2b').sandboxId).not.toBeNull()
  destroyFails = false
  await machines.destroy('t1', 'e2b')
  expect(machines.status('t1', 'e2b').sandboxId).toBeNull()
  expect(alive.size).toBe(0)
})

test('从没挂上过 R2 的机器，删的时候不再去挂', async () => {
  const machines = service()
  await machines.open('t1', 'sprites')
  attached = []
  mounted = false
  await machines.retire('t1', 'sprites')
  expect(attached).toEqual([])
  expect(alive.size).toBe(0)
})

test('机器睡着或还没开，文件工具直接对 R2，不开也不叫醒；醒着才经过机器', async () => {
  const db = openDatabase(':memory:')
  const machines = service(db)
  const work = workStore(db, bucket)
  const thread = { id: 't1', title: '', provider: 'e2b', approval: 'auto', pairId: null, computer: false, mount: null, createdAt: 0, updatedAt: 0 } as const
  const tools = machineTools(thread, { machines, key: 't1' }, work, watchService(db), new AbortController().signal)
  const use = (name: string, input: object) => {
    const tool = tools.find((item) => item.name === name) as unknown as { execute: (input: object) => Promise<unknown> }
    return tool.execute(input)
  }
  await use('write_file', { path: 'a/b.txt', content: '一 二' })
  await use('edit_file', { path: '/home/user/workspace/a/b.txt', oldText: '二', newText: '三' })
  await expect(use('edit_file', { path: 'a/b.txt', oldText: '没有', newText: '' })).rejects.toThrow('0 次')
  expect(await use('read_file', { path: 'a/b.txt' })).toBe('一 三')
  expect(await use('list_files', { path: '.' })).toEqual(['a/'])
  expect(created).toBe(0)
  expect(work.events('t1').map((e) => e.kind === 'edited' && e.by)).toEqual(['agent', 'agent'])

  const { id } = await machines.open('t1', 'e2b')
  attached = []
  await use('read_file', { path: 'a/b.txt' })
  expect(attached).toEqual([])
  awake.add(id)
  await use('write_file', { path: 'c.txt', content: '' })
  expect(attached).toEqual([`${id} t1`])
})

test('标题只用第一句话起一次，改过名就不再动', () => {
  const threads = threadStore(openDatabase(':memory:'))
  const { id } = threads.create('sprites')
  threads.touch(id, '第一句')
  threads.touch(id, '第二句')
  expect(threads.get(id)?.title).toBe('第一句')
})

test('查不到机器的情况时不另开一台', async () => {
  const flaky = (id: ProviderId): SandboxProvider => ({
    ...fake(id),
    resume: async () => {
      throw new Error('断网')
    },
  })
  const db = openDatabase(':memory:')
  await service(db).open('t1', 'sprites')
  await expect(service(db, flaky).open('t1', 'sprites')).rejects.toThrow('断网')
  expect(created).toBe(1)
})

test('干活时写进 R2 的变化会记下来', async () => {
  const db = openDatabase(':memory:')
  const machines = service(db)
  const handle = await machines.open('t1', 'e2b')
  await machines.working('t1', 'e2b', handle, () => bucket.put('work/t1/files/a.txt', '甲'))
  expect(workStore(db, bucket).events('t1')[0]).toMatchObject({ kind: 'saved', changed: 1, files: 1 })
})
