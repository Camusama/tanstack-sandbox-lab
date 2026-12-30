import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import { sha256, workStore } from '../src/store/work-store.server'
import type { WorkStore } from '../src/store/work-store.server'

let work: WorkStore
beforeEach(async () => {
  work = workStore(await mkdtemp(join(tmpdir(), 'work-test-')))
})

function commit(files: Record<string, string>, sandboxId = 'm1') {
  const contents = new Map<string, Uint8Array>()
  const list = Object.entries(files).map(([path, text]) => {
    const bytes = Buffer.from(text)
    const hash = sha256(bytes)
    contents.set(hash, bytes)
    return { path, size: bytes.length, mode: '644', hash }
  })
  return work.commit('t1', { provider: 'e2b', sandboxId, files: list, skipped: [] }, contents, false)
}

test('存了能原样取回，没变化不重复存', async () => {
  expect(await commit({ 'a.txt': '甲', 'b/c.txt': '乙' })).toBe(true)
  expect(await commit({ 'a.txt': '甲', 'b/c.txt': '乙' })).toBe(false)
  const save = (await work.latest('t1'))!
  expect(save.files.map((f) => f.path)).toEqual(['a.txt', 'b/c.txt'])
  expect((await work.read('t1', save.files[0]!.hash)).toString()).toBe('甲')
})

test('记下改了几个、删了几个', async () => {
  await commit({ a: '1', b: '2', c: '3' })
  await commit({ a: '1', b: '改' })
  expect((await work.events('t1'))[0]).toMatchObject({ kind: 'saved', changed: 1, removed: 1, files: 2 })
})

test('缺内容的一份不算数，上一份还在', async () => {
  await commit({ a: '1' })
  const files = [{ path: 'a', size: 1, mode: '644', hash: 'f'.repeat(64) }]
  await expect(
    work.commit('t1', { provider: 'e2b', sandboxId: 'm1', files, skipped: [] }, new Map(), false),
  ).rejects.toThrow('没存下来')
  expect((await work.latest('t1'))!.files[0]!.hash).toBe(sha256(Buffer.from('1')))
})

test('只留最近 20 份，用不到的内容一起清掉', async () => {
  for (let i = 0; i < 25; i++) await commit({ a: `第 ${i} 版`, same: '不变' })
  expect(await readdir(join(work.home('t1'), 'saves'))).toHaveLength(20)
  expect(await readdir(join(work.home('t1'), 'blobs'))).toHaveLength(21)
})

test('对话编号不能跳出目录', async () => {
  await expect(work.latest('../x')).rejects.toThrow()
})
