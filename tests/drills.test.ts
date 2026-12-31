import { expect, test, vi } from 'vitest'
import type { DrillRow } from '../src/lib/types'
import type { Box } from '../src/drills/box.server'
import { runSteps } from '../src/drills/drill.server'
import type { Step } from '../src/drills/drill.server'

const box = (destroy = vi.fn(async () => {})) => ({ destroy }) as unknown as Box
const states = (rows: Array<DrillRow>, id: 'e2b' | 'sprites') => rows.map(({ cells }) => cells[id].state)

test('一家出错只停这一家，另一家照样跑完，两台机器都删掉', async () => {
  const destroy = vi.fn(async () => {})
  const boxes = { e2b: box(destroy), sprites: box(destroy) }
  const steps: Array<Step> = [
    {
      title: '一',
      async run(which) {
        if (which === boxes.e2b) throw new Error('坏了')
        return { state: 'ok', text: '好' }
      },
    },
    { title: '二', run: async () => ({ state: 'warn', text: '慢' }) },
  ]
  const seen: Array<Array<DrillRow>> = []
  const rows = await runSteps(steps, async (id) => boxes[id], new AbortController().signal, (now) => seen.push(now))
  expect(states(rows, 'e2b')).toEqual(['info', 'bad', 'waiting'])
  expect(rows[1]!.cells.e2b.text).toContain('坏了')
  expect(states(rows, 'sprites')).toEqual(['info', 'ok', 'warn'])
  expect(destroy).toHaveBeenCalledTimes(2)
  expect(seen.at(-1)).toEqual(rows)
})

test('中途停下，不再往下做，机器照样删掉', async () => {
  const stop = new AbortController()
  const destroy = vi.fn(async () => {})
  const second = vi.fn()
  const steps: Array<Step> = [
    {
      title: '一',
      async run() {
        stop.abort()
        return { state: 'ok', text: '' }
      },
    },
    { title: '二', run: second },
  ]
  const rows = await runSteps(steps, async () => box(destroy), stop.signal, () => {})
  expect(second).not.toHaveBeenCalled()
  expect(rows.at(-1)!.cells.sprites.state).not.toBe('ok')
  expect(destroy).toHaveBeenCalledTimes(2)
})
