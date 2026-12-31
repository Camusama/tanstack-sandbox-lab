import { beforeEach, expect, test } from 'vitest'
import { STORE_FILE_LIMIT } from '../src/lib/types'
import { fixedStore } from '../src/store/fixed-store.server'
import { memoryBucket } from './memory-bucket'

let bucket = memoryBucket()
beforeEach(() => {
  bucket = memoryBucket()
})

test('没写过时是空的，存了以后重开还在', async () => {
  const store = fixedStore(bucket)
  const empty = await store.read('Memory.md')
  expect(empty).toMatchObject({ content: '', updatedAt: null })
  await store.save('Memory.md', '记住这个', empty.version)
  expect(await fixedStore(bucket).read('Memory.md')).toMatchObject({ content: '记住这个' })
  expect((await bucket.list('')).map(({ name }) => name)).toEqual(['profile/Memory.md'])
})

test('两处同时改，后存的不会盖掉先存的', async () => {
  const store = fixedStore(bucket)
  const { version } = await store.read('Personal.md')
  const results = await Promise.allSettled([
    store.save('Personal.md', '甲', version),
    store.save('Personal.md', '乙', version),
  ])
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  expect((await store.read('Personal.md')).content).toBe('甲')
})

test('太大的不收', async () => {
  const store = fixedStore(bucket)
  const { version } = await store.read('Personal.md')
  await expect(store.save('Personal.md', 'x'.repeat(STORE_FILE_LIMIT + 1), version)).rejects.toThrow(
    '存不下',
  )
})
