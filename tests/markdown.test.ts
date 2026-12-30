import { expect, test } from 'vitest'
import { fenceUrls } from '../src/lib/markdown'

test.each([
  ['**http://127.0.0.1:63902**（本机）', '**<http://127.0.0.1:63902>**（本机）'],
  ['打开 https://a.dev/x?y=1，看看', '打开 <https://a.dev/x?y=1>，看看'],
  ['[网页](https://a.dev)（本机）', '[网页](https://a.dev)（本机）'],
  ['<https://a.dev>（本机）', '<https://a.dev>（本机）'],
  ['https://a.dev 看看', 'https://a.dev 看看'],
])('%s', (input, expected) => expect(fenceUrls(input)).toBe(expected))
