import type { SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { runSandboxInstanceStoreConformance } from '@tanstack/ai-sandbox/testkit'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import type { ProviderId } from '../src/lib/types'
import { machineService } from '../src/machines/machines.server'
import { openDatabase } from '../src/store/db.server'
import { sqliteInstanceStore } from '../src/store/instances.server'
import { threadStore } from '../src/store/threads.server'
import { workStore } from '../src/store/work-store.server'
import type { WorkStore } from '../src/store/work-store.server'

runSandboxInstanceStoreConformance('SQLite', () => sqliteInstanceStore(openDatabase(':memory:')))

/** 只记谁活着的假 provider */
let alive: Set<string>
let created: number
let destroyFails: boolean
let work: WorkStore
beforeEach(() => {
  work = workStore(mkdtempSync(join(tmpdir(), 'work-')))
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

test('同一条对话一直用同一台，服务重启后也是', async () => {
  const db = openDatabase(':memory:')
  const first = await machineService(db, work, fake).open('t1', 'sprites')
  expect((await machineService(db, work, fake).open('t1', 'sprites')).id).toBe(first.id)
  expect(created).toBe(1)
})

test('换一家、换一条对话都是另一台，换回来还是原来那台', async () => {
  const machines = machineService(openDatabase(':memory:'), work, fake)
  const sprites = await machines.open('t1', 'sprites')
  const e2b = await machines.open('t1', 'e2b')
  const other = await machines.open('t2', 'sprites')
  expect(new Set([sprites.id, e2b.id, other.id]).size).toBe(3)
  expect((await machines.open('t1', 'sprites')).id).toBe(sprites.id)
  expect(machines.status('t1', 'e2b').sandboxId).toBe(e2b.id)
})

test('机器自己没了就重新建一台', async () => {
  const machines = machineService(openDatabase(':memory:'), work, fake)
  const first = await machines.open('t1', 'e2b')
  alive.delete(first.id)
  const second = await machines.open('t1', 'e2b')
  expect(second.id).not.toBe(first.id)
  expect(machines.status('t1', 'e2b').sandboxId).toBe(second.id)
  expect((await work.events('t1')).map((e) => e.kind)).toEqual(['started', 'lost', 'started'])
})

test('同时要机器也只建一台', async () => {
  const machines = machineService(openDatabase(':memory:'), work, fake)
  const [a, b] = await Promise.all([machines.open('t1', 'sprites'), machines.open('t1', 'sprites')])
  expect(a.id).toBe(b.id)
  expect(alive.size).toBe(1)
})

test('删机器没成功时登记还在，之后能再删', async () => {
  const machines = machineService(openDatabase(':memory:'), work, fake)
  await machines.open('t1', 'e2b')
  destroyFails = true
  await expect(machines.destroy('t1', 'e2b')).rejects.toThrow('网络断了')
  expect(machines.status('t1', 'e2b').sandboxId).not.toBeNull()
  destroyFails = false
  await machines.destroy('t1', 'e2b')
  expect(machines.status('t1', 'e2b').sandboxId).toBeNull()
  expect(alive.size).toBe(0)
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
  await machineService(db, work, fake).open('t1', 'sprites')
  await expect(machineService(db, work, flaky).open('t1', 'sprites')).rejects.toThrow('断网')
  expect(created).toBe(1)
})

test('看一眼不会开机器', async () => {
  const machines = machineService(openDatabase(':memory:'), work, fake)
  expect(await machines.peek('t1', 'e2b')).toBeNull()
  const { id } = await machines.open('t1', 'e2b')
  expect((await machines.peek('t1', 'e2b'))?.id).toBe(id)
  alive.delete(id)
  expect(await machines.peek('t1', 'e2b')).toBeNull()
  expect(created).toBe(1)
})
