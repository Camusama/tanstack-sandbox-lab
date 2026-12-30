import { expect, test } from 'vitest'
import { workspacePath } from '../src/machines/paths'

const ROOT = '/home/sprite/workspace'

test.each([
  ['.', '/workspace'],
  ['', '/workspace'],
  ['a/b.txt', '/workspace/a/b.txt'],
  ['./a/../b', '/workspace/b'],
  ['/workspace/a', '/workspace/a'],
  [`${ROOT}/a`, '/workspace/a'],
  ['..foo', '/workspace/..foo'],
])('%s 收进工作区', (input, expected) => {
  expect(workspacePath(input, ROOT)).toBe(expected)
})

test.each(['..', '../x', 'a/../../etc/passwd', '/etc/passwd', '/workspace/../etc', '/workspace2/a', `${ROOT}2/a`])(
  '%s 跑出工作区，拒绝',
  (input) => expect(() => workspacePath(input, ROOT)).toThrow('只能读写'),
)
