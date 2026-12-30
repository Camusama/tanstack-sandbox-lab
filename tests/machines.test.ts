import type { SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { runSandboxInstanceStoreConformance } from '@tanstack/ai-sandbox/testkit'
import { beforeEach, expect, test } from 'vitest'
import type { ProviderId } from '../src/lib/types'
import { machineService } from '../src/machines/machines.server'
import { openDatabase } from '../src/store/db.server'
import { sqliteInstanceStore } from '../src/store/instances.server'
import { threadStore } from '../src/store/threads.server'

runSandboxInstanceStoreConformance('SQLite', () => sqliteInstanceStore(openDatabase(':memory:')))

/** 只记谁活着的假 provider */
let alive: Set<string>
let created: number
let destroyFails: boolean
beforeEach(() => {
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
  const first = await machineService(db, fake).open('t1', 'sprites')
  expect((await machineService(db, fake).open('t1', 'sprites')).id).toBe(first.id)
  expect(created).toBe(1)
})

test('换一家、换一条对话都是另一台，换回来还是原来那台', async () => {
  const machines = machineService(openDatabase(':memory:'), fake)
  const sprites = await machines.open('t1', 'sprites')
  const cloudflare = await machines.open('t1', 'cloudflare')
  const other = await machines.open('t2', 'sprites')
  expect(new Set([sprites.id, cloudflare.id, other.id]).size).toBe(3)
  expect((await machines.open('t1', 'sprites')).id).toBe(sprites.id)
  expect(machines.status('t1', 'cloudflare').sandboxId).toBe(cloudflare.id)
})

test('机器自己没了就重新建一台', async () => {
  const machines = machineService(openDatabase(':memory:'), fake)
  const first = await machines.open('t1', 'cloudflare')
  alive.delete(first.id)
  const second = await machines.open('t1', 'cloudflare')
  expect(second.id).not.toBe(first.id)
  expect(machines.status('t1', 'cloudflare').sandboxId).toBe(second.id)
})

test('同时要机器也只建一台', async () => {
  const machines = machineService(openDatabase(':memory:'), fake)
  const [a, b] = await Promise.all([machines.open('t1', 'sprites'), machines.open('t1', 'sprites')])
  expect(a.id).toBe(b.id)
  expect(alive.size).toBe(1)
})

test('删机器没成功时登记还在，之后能再删', async () => {
  const machines = machineService(openDatabase(':memory:'), fake)
  await machines.open('t1', 'cloudflare')
  destroyFails = true
  await expect(machines.destroy('t1', 'cloudflare')).rejects.toThrow('网络断了')
  expect(machines.status('t1', 'cloudflare').sandboxId).not.toBeNull()
  destroyFails = false
  await machines.destroy('t1', 'cloudflare')
  expect(machines.status('t1', 'cloudflare').sandboxId).toBeNull()
  expect(alive.size).toBe(0)
})

test('标题只用第一句话起一次，改过名就不再动', () => {
  const threads = threadStore(openDatabase(':memory:'))
  const { id } = threads.create('sprites')
  threads.touch(id, '第一句')
  threads.touch(id, '第二句')
  expect(threads.get(id)?.title).toBe('第一句')
})
