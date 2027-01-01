import type { SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { beforeEach, expect, test } from 'vitest'
import { machineTools } from '../src/agent/tools.server'
import type { Disk, DiskClient } from '../src/disks/disk'
import { juiceDisks } from '../src/disks/juicefs-disk.server'
import { HOME_DIR } from '../src/lib/types'
import type { ProviderId, Thread } from '../src/lib/types'
import { COMPUTER, computerService } from '../src/machines/computer.server'
import { describeRecovery } from '../src/machines/machines.server'
import { workspacePath } from '../src/machines/paths'
import { openDatabase } from '../src/store/db.server'
import { threadStore } from '../src/store/threads.server'
import { workStore } from '../src/store/work-store.server'
import { watchService } from '../src/watches/watches.server'
import { memoryBucket } from './memory-bucket'

let alive: Set<string>
let awake: Set<string>
let log: Array<string>
let disk: Disk | undefined
let unmountFails: boolean
let expiring: boolean
beforeEach(() => {
  alive = new Set()
  awake = new Set()
  log = []
  disk = undefined
  unmountFails = false
  expiring = false
})

let count = 0
const open = (name: ProviderId): SandboxProvider => {
  const handle = (id: string) =>
    ({
      id,
      provider: name,
      workspaceRoot: HOME_DIR,
      fs: { exists: async () => false, mkdir: async () => {}, write: async (path: string) => void log.push(`写 ${path}`), readBytes: async () => Buffer.from('家里的') },
      process: { exec: async () => ({ stdout: '', stderr: '', exitCode: 0 }) },
      env: { set: async () => {} },
      destroy: async () => void alive.delete(id),
    }) as unknown as SandboxHandle
  return {
    name,
    capabilities: () => ({}) as ReturnType<SandboxProvider['capabilities']>,
    create: async () => {
      const id = `${name}-${++count}`
      alive.add(id)
      return handle(id)
    },
    resume: async ({ id }) => (alive.has(id) ? handle(id) : null),
    destroy: async ({ id }) => void alive.delete(id),
  }
}

/** 照 Archil 的规矩做的假盘：同一时间只能挂在一台上，抢要用 force */
const disks: DiskClient = {
  disks: {
    create: async ({ name }) => (disk = { id: 'dsk-1', name, mountedOn: null, used: false }),
    get: async () => disk!,
    list: async () => (disk ? [disk] : []),
    delete: async () => {},
  },
  async mount(handle, _, mountpoint, { force } = {}) {
    if (disk!.mountedOn === handle.id) {
      if (expiring) log.push(`再挂 ${handle.id}`)
      return false
    }
    if (disk!.mountedOn && !force) throw new Error(`这块盘还挂在 ${disk!.mountedOn} 上`)
    log.push(`挂 ${handle.id} ${mountpoint}`)
    Object.assign(disk!, { mountedOn: handle.id, used: true })
    return true
  },
  sync: async () => {},
  expiring: () => expiring,
  async unmount(handle) {
    if (unmountFails) throw new Error('没存成')
    log.push(`卸 ${handle.id}`)
    Object.assign(disk!, { mountedOn: null })
  },
}
const service = (db = openDatabase(':memory:'), work = workStore(db, memoryBucket())) =>
  computerService(db, work, disks, { attach: async () => {} }, { open, control: { awake: async (id) => awake.has(id) } })

test('几条对话共用一台机器，家目录只挂一次', async () => {
  const { machines } = service()
  const [a, b] = await Promise.all([machines.open(COMPUTER, 'e2b'), machines.open(COMPUTER, 'e2b')])
  expect(a.id).toBe(b.id)
  expect(log).toEqual([`挂 ${a.id} ${HOME_DIR}`])
})

test('机器断了：新机器直接接过那块盘，告诉 agent 家目录还在', async () => {
  const { machines } = service()
  const first = await machines.open(COMPUTER, 'e2b')
  alive.delete(first.id)
  const { handle, recovery } = await machines.prepare(COMPUTER, 'e2b')
  expect(handle.id).not.toBe(first.id)
  expect(disk!.mountedOn).toBe(handle.id)
  expect(describeRecovery(recovery!, true)).toMatch(/断了.*家目录一直在盘上/)
})

test('盘还挂在另一家的机器上就不抢；那边存好扔掉以后才换得过去', async () => {
  const { machines } = service()
  const first = await machines.open(COMPUTER, 'e2b')
  await expect(machines.open(COMPUTER, 'sprites')).rejects.toThrow(`还挂在 ${first.id}`)
  await machines.retire(COMPUTER, 'e2b')
  expect(alive.has(first.id)).toBe(false)
  expect(disk!.mountedOn).toBeNull()
  expect((await machines.open(COMPUTER, 'sprites')).id).toBe(disk!.mountedOn)
})

test('家目录没存成就不扔机器', async () => {
  const { machines } = service()
  const { id } = await machines.open(COMPUTER, 'e2b')
  unmountFails = true
  await expect(machines.retire(COMPUTER, 'e2b')).rejects.toThrow('没存成')
  expect(alive.has(id)).toBe(true)
  expect(machines.status(COMPUTER, 'e2b').sandboxId).toBe(id)
})

test('钥匙快到期才去碰醒着的机器；睡了几小时没人用才扔', async () => {
  const { machines, tend } = service()
  const { id } = await machines.open(COMPUTER, 'e2b')
  const mounts = () => log.filter((line) => line.startsWith('再挂')).length
  awake.add(id)
  await tend()
  expect(mounts()).toBe(0)
  expiring = true
  await tend()
  expect(mounts()).toBe(1)

  const later = Date.now() + 5 * 3600_000
  await tend(later)
  expect(alive.has(id)).toBe(true)
  awake.clear()
  await tend(later)
  expect(log.at(-1)).toBe(`卸 ${id}`)
  expect(alive.has(id)).toBe(false)
})

test('电脑上的文件只经过机器读写，不进 R2 的工作文件；也不能在上面跑对比任务', async () => {
  const db = openDatabase(':memory:')
  const bucket = memoryBucket()
  const work = workStore(db, bucket)
  const { machines } = service(db, work)
  const thread: Thread = { id: 't1', title: '', provider: 'e2b', approval: 'auto', pairId: null, computer: true, mount: null, createdAt: 0, updatedAt: 0 }
  const tools = machineTools(thread, { machines, key: COMPUTER }, work, watchService(db), new AbortController().signal)
  const run = (name: string, input: object) =>
    (tools.find((tool) => tool.name === name) as unknown as { execute: (input: object) => Promise<unknown> }).execute(input)
  expect(await run('read_file', { path: '~/a.txt' })).toBe('家里的')
  await run('write_file', { path: 'b.txt', content: '乙' })
  expect(log).toContain('写 /workspace/b.txt')
  expect(await bucket.list('')).toEqual([])
  expect(tools.some((tool) => tool.name === 'run_drill')).toBe(false)
})

test('家目录里的路径：认 ~ 和真实位置，出不去', () => {
  expect(workspacePath('~/a', HOME_DIR)).toBe('/workspace/a')
  expect(workspacePath(`${HOME_DIR}/a`, HOME_DIR)).toBe('/workspace/a')
  expect(() => workspacePath('~/../x', HOME_DIR)).toThrow()
  expect(() => workspacePath('/etc/passwd', HOME_DIR)).toThrow()
})

test('R2 的盘：查不清挂没挂上就报错，不去清空家目录；还挂着不能删', async () => {
  const db = openDatabase(':memory:')
  const config = { accountId: 'a', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's', prefix: '' }
  const client = juiceDisks(db, config, memoryBucket())
  const { id } = await client.disks.create({ name: 'home' })
  db.prepare('UPDATE disks SET mounted_on = ?, mountpoint = ? WHERE id = ?').run('m1', HOME_DIR, id)
  const commands: Array<string> = []
  const handle = {
    id: 'm1',
    process: { exec: async (command: string) => (commands.push(command), { stdout: '', stderr: '断网', exitCode: 1 }) },
  } as unknown as SandboxHandle
  await expect(client.mount(handle, id, HOME_DIR, { force: true })).rejects.toThrow('断网')
  expect(commands).toHaveLength(1)
  await expect(client.disks.delete(id)).rejects.toThrow('还挂着')
})

test('用过的盘在 R2 上找不到元数据就停下，不当成空盘重建', async () => {
  const db = openDatabase(':memory:')
  const config = { accountId: 'a', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's', prefix: '' }
  const client = juiceDisks(db, config, memoryBucket())
  const { id } = await client.disks.create({ name: 'home' })
  db.prepare('UPDATE disks SET generation = 3 WHERE id = ?').run(id)
  const handle = { id: 'm1', process: { exec: async () => ({ stdout: 'null', stderr: '', exitCode: 0 }) } } as unknown as SandboxHandle
  await expect(client.mount(handle, id, HOME_DIR)).rejects.toThrow('找不到这块盘的元数据')
})

test('Archil 上的对话总是「我的电脑」；换到别家就按原来建的算', () => {
  const threads = threadStore(openDatabase(':memory:'))
  const { id, computer } = threads.create('archil')
  expect(computer).toBe(true)
  expect(threads.update(id, { provider: 'e2b' })!.computer).toBe(false)
})
