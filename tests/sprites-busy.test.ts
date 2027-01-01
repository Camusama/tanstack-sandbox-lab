import { expect, it, vi } from 'vitest'
import { spriteApi } from '../src/providers/sprites.server'
it('上一个操作没收尾就等一下再发', async () => {
  const replies = [new Response('{"error":{"code":"sprite_operation_in_progress"}}', { status: 409 }), new Response('{"ok":1}')]
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => replies.shift()!)
  expect(await spriteApi('k', 'POST', '/x')).toEqual({ ok: 1 })
  expect(fetch).toHaveBeenCalledTimes(2)
  fetch.mockImplementation(async () => new Response('{"error":{"code":"other"}}', { status: 409 }))
  await expect(spriteApi('k', 'POST', '/x')).rejects.toThrow('409')
  fetch.mockRestore()
})
