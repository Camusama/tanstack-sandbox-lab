import { beforeEach, expect, test } from 'vitest'
import { openDatabase } from '../src/store/db.server'
import { workStore } from '../src/store/work-store.server'
import { memoryBucket } from './memory-bucket'

let bucket = memoryBucket()
let work = workStore(openDatabase(':memory:'), bucket)
beforeEach(() => {
  bucket = memoryBucket()
  work = workStore(openDatabase(':memory:'), bucket)
})
const names = async (prefix = '') => (await bucket.list(prefix)).map(({ name }) => name)
const where = { provider: 'e2b', sandboxId: 'm1' } as const

test('页面上的文件操作直接落在 R2 里，不碰别的对话', async () => {
  const files = work.files('t1')
  await files.write('a/你好.txt', '甲')
  await files.write('ab.txt', '不该动')
  await files.mkdir('空的')
  await work.files('t2').write('a/别人的.txt', '乙')
  expect((await files.list('.')).map((f) => `${f.type} ${f.name}`)).toEqual(['dir a', 'dir 空的', 'file ab.txt'])
  await files.rename('a', 'b/c')
  expect(await files.read('b/c/你好.txt')).toBe('甲')
  await files.remove('b')
  expect(await names('work/t1/')).toEqual(['work/t1/files/ab.txt', 'work/t1/files/空的/'])
  expect(await names('work/t2/')).toEqual(['work/t2/files/a/别人的.txt'])
})

test('不能删掉、跳出工作区，也不能盖掉已有的', async () => {
  const files = work.files('t1')
  await files.write('a', '1')
  await files.write('b', '2')
  await expect(files.remove('.')).rejects.toThrow()
  await expect(files.write('../t2/x', 'x')).rejects.toThrow()
  await expect(files.rename('a', 'b')).rejects.toThrow('已经有')
  await expect(work.latest('../x')).rejects.toThrow()
})

test('改文件时中间被别处改过，就不写', async () => {
  await work.files('t1').write('x.txt', '甲')
  const racing = work.files('t1').edit('x.txt', (text) => {
    void bucket.put('work/t1/files/x.txt', '别处写的')
    return text + '乙'
  })
  await expect(racing).rejects.toThrow('别处')
  expect(await work.files('t1').read('x.txt')).toBe('别处写的')
})

test('记下机器改了几个、删了几个，没变化不记', async () => {
  for (const name of ['a', 'b', 'c']) await bucket.put(`work/t1/files/${name}`, name)
  expect(await work.latest('t1')).toMatchObject({ count: 3, size: 3 })
  await bucket.put('work/t1/files/b', '改')
  await bucket.remove(['work/t1/files/c'])
  await work.record('t1', where, true)
  await work.record('t1', where, false)
  expect(work.events('t1')).toHaveLength(1)
  expect(work.events('t1')[0]).toMatchObject({ kind: 'saved', changed: 1, removed: 1, files: 2, during: true })
})

test('恢复存档：改过的换回去，后来多的删掉，存档还能再用', async () => {
  const files = work.files('t1')
  await files.write('a', '1')
  await work.keep('t1', 's1')
  await files.write('a', '2')
  await files.write('后来的', 'x')
  await work.bringBack('t1', 's1')
  expect(await files.read('a')).toBe('1')
  expect(await names('work/t1/files/')).toEqual(['work/t1/files/a'])
  expect(await names('work/t1/saves/')).toEqual(['work/t1/saves/s1/a'])
})

test('删对话时文件、存档和记录一起删，别的对话还在', async () => {
  await work.files('t1').write('a', '1')
  await work.keep('t1', 's1')
  await work.files('t10').write('a', '1')
  await work.remove('t1')
  expect(await names()).toEqual(['work/t10/files/a'])
  expect(work.events('t1')).toEqual([])
})

test('记录只留最近一百条，库不会越来越大', () => {
  const db = openDatabase(':memory:')
  const { note, events } = workStore(db, bucket)
  note('t2', { kind: 'started', ...where })
  for (let i = 0; i < 130; i++) note('t1', { kind: 'edited', path: String(i), by: 'page' })
  expect(events('t1')).toHaveLength(100)
  expect(events('t1')[0]).toMatchObject({ path: '129' })
  expect(db.prepare('SELECT count(*) AS n FROM work_events').get()).toMatchObject({ n: 101 })
})
