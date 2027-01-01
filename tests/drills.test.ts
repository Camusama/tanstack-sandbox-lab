import { expect, test, vi } from 'vitest'
import { runSteps } from '../src/drills/drill.server'
import type { Step } from '../src/drills/drill.server'
import type { Box } from '../src/drills/box.server'
import type { DrillRow } from '../src/lib/types'
import { openDatabase } from '../src/store/db.server'
import { threadStore } from '../src/store/threads.server'

const setup = () => {
  const tidy = vi.fn(async () => {})
  return { tidy, open: async () => ({ tidy, take: () => [], count: async () => async () => null }) as unknown as Box }
}

test('一步没跑成，后面的不做，已经有的结果留着，装的东西照样收拾', async () => {
  const { tidy, open } = setup()
  const last = vi.fn()
  const steps: Array<Step> = [
    { title: '一', run: async () => ({ state: 'warn', text: '慢' }) },
    { title: '二', run: async () => Promise.reject(new Error('坏了')) },
    { title: '三', run: last },
  ]
  const seen: Array<Array<DrillRow>> = []
  const rows = await runSteps(steps, open, new AbortController().signal, (now) => seen.push(now))
  expect(rows.map(({ state }) => state)).toEqual(['info', 'warn', 'bad', 'waiting'])
  expect(rows[2]!.text).toContain('坏了')
  expect(last).not.toHaveBeenCalled()
  expect(tidy).toHaveBeenCalledOnce()
  expect(seen.at(-1)).toEqual(rows)
})

test('中途停下，不再往下做，装的东西照样收拾', async () => {
  const { tidy, open } = setup()
  const stop = new AbortController()
  const next = vi.fn()
  const steps: Array<Step> = [
    { title: '一', run: async () => (stop.abort(), { state: 'ok', text: '' }) },
    { title: '二', run: next },
  ]
  const rows = await runSteps(steps, open, stop.signal, () => {})
  expect(next).not.toHaveBeenCalled()
  expect(rows.at(-1)).toMatchObject({ state: 'bad', text: '停下了' })
  expect(tidy).toHaveBeenCalledOnce()
})

test('一对对话记得住彼此，平时建的没有对子', () => {
  const threads = threadStore(openDatabase(':memory:'))
  expect(threads.create('e2b').pairId).toBeNull()
  expect(threads.create('sprites', { title: '甲', pairId: 'p' }).pairId).toBe('p')
})
