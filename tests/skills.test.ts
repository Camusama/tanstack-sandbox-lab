import { expect, test, vi } from 'vitest'
import { listSkills, skillsFor } from '../src/agent/skills.server'
import { SLASH } from '../src/lib/types'
import { hasModelKey } from '../src/machines/model-access.server'

vi.mock('../src/machines/model-access.server', () => ({ hasModelKey: vi.fn(() => true), modelEnv: vi.fn() }))

// 写坏的 SKILL.md 会被官方包悄悄跳过，所以这里点名
test('两种 skill 都读得到，分得清要不要机器', async () => {
  const found = (await listSkills()).map(({ name, scripts, resources, needsModel }) => ({ name, scripts, resources, needsModel }))
  expect(found).toEqual([
    { name: 'doc-digest', scripts: ['scripts/digest.py'], resources: [], needsModel: true },
    { name: 'meeting-minutes', scripts: [], resources: ['references/template.md'], needsModel: false },
  ])
})

test('斜杠只认消息开头的完整名字', () => {
  const name = (text: string) => SLASH.exec(text)?.[1]
  expect(name('/doc-digest 资料')).toBe('doc-digest')
  expect(name('/')).toBe('')
  expect(name('/tmp/a.txt 里是什么')).toBeUndefined()
  expect(name('看看 /doc-digest')).toBeUndefined()
})

test('没存大模型钥匙的那家，要调模型的 skill 不提供，点名了就说明原因', async () => {
  vi.mocked(hasModelKey).mockReturnValue(false)
  const { source, order } = await skillsFor('e2b', '/doc-digest 资料')
  expect((await source.list()).map(({ name }) => name)).toEqual(['meeting-minutes'])
  expect(order[0]).toContain('现在不能用')
})
