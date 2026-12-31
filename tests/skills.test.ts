import { expect, test } from 'vitest'
import { listSkills } from '../src/agent/skills.server'

// 写坏的 SKILL.md 会被官方包悄悄跳过，所以这里点名
test('两种 skill 都读得到，分得清要不要机器', async () => {
  const found = (await listSkills()).map(({ name, scripts, resources, needsModel }) => ({ name, scripts, resources, needsModel }))
  expect(found).toEqual([
    { name: 'doc-digest', scripts: ['scripts/digest.py'], resources: [], needsModel: true },
    { name: 'meeting-minutes', scripts: [], resources: ['references/template.md'], needsModel: false },
  ])
})
