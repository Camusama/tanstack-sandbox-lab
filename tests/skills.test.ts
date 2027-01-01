import { expect, test, vi } from 'vitest'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { listSkills, readSkillFile, runSkillScript, skillsFor } from '../src/agent/skills.server'
import { SLASH } from '../src/lib/types'
import { hasModelKey } from '../src/providers/model-access.server'

vi.mock('../src/providers/model-access.server', () => ({ hasModelKey: vi.fn(() => true), modelEnv: vi.fn() }))

// 写坏的 SKILL.md 会被官方包悄悄跳过，所以这里点名
test('每个 skill 都读得到，分得清要不要机器', async () => {
  const found = (await listSkills()).map(({ name, scripts, resources, needsModel }) => ({ name, scripts, resources, needsModel }))
  expect(found).toEqual([
    { name: 'doc-digest', scripts: ['scripts/digest.py'], resources: [], needsModel: true },
    {
      name: 'game-arena',
      scripts: ['scripts/arena.mjs', 'scripts/lib/model.mjs', 'scripts/lib/referee.mjs', 'scripts/lib/site.mjs', 'scripts/stage.mjs'],
      resources: ['assets/gallery.html'],
      needsModel: true,
    },
    { name: 'meeting-minutes', scripts: [], resources: ['references/template.md'], needsModel: false },
    {
      name: 'personal-assistant',
      scripts: ['scripts/brief.py', 'scripts/drill.mjs', 'scripts/ledger.py', 'scripts/watch.py'],
      resources: [],
      needsModel: false,
    },
    { name: 'posix-check', scripts: ['scripts/check.py', 'scripts/drill.mjs'], resources: [], needsModel: false },
  ])
})

test('看 skill 的原文，只给它自己的文件', async () => {
  expect(await readSkillFile('doc-digest', 'SKILL.md')).toMatch(/^---\nname: doc-digest/)
  expect(await readSkillFile('doc-digest', 'scripts/digest.py')).toContain('import')
  await expect(readSkillFile('doc-digest', '../../.env')).rejects.toThrow('没有')
  await expect(readSkillFile('../src', 'SKILL.md')).rejects.toThrow('没有')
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
  const { source, order } = await skillsFor({ provider: 'e2b', computer: false, mount: null }, '/doc-digest 资料')
  expect((await source.list()).map(({ name }) => name)).toEqual(['meeting-minutes'])
  expect(order[0]).toContain('现在不能用')
})

test('脚本的进度一行一行交给页面，不进给模型看的结果', async () => {
  const seen: Array<unknown> = []
  async function* chunks(...parts: Array<string>) {
    yield* parts
  }
  const handle = {
    id: 'x',
    fs: { write: async () => {} },
    process: {
      exec: async () => ({ stdout: '', stderr: '', exitCode: 0 }),
      spawn: async () => ({
        stdout: chunks('{"ok":true}'),
        // 一行可能断成两截送来
        stderr: chunks('开始\n::progress {"items":[{"label":"1","te', 'xt":"写","done":0.5,"state":"running"}]}\n::progress 坏的\n结束'),
        wait: async () => 0,
      }),
    },
  } as unknown as SandboxHandle
  const result = await runSkillScript('e2b', handle, { skill: 'doc-digest', script: 'scripts/digest.py', args: [] }, { onProgress: (p) => seen.push(p) })
  expect(seen).toEqual([{ line: '开始' }, { items: [{ label: '1', text: '写', done: 0.5, state: 'running' }] }, { line: '结束' }])
  expect(result.stderr).toBe('开始\n结束')
})

test('游戏擂台只发比赛的文件，游戏一律关在没有来源身份、不能联网的框里', async () => {
  // @ts-expect-error 脚本是给沙箱里的 Node 直接跑的，没有类型
  const { answer, gameHeaders } = await import('../skills/game-arena/scripts/lib/site.mjs')
  for (const path of ['/state.json', '/m/../../.env', '/m/abc/../state.json', '/m/abc/5.html', '/.env']) expect(answer(path, '')[0]).toBe(404)
  expect(gameHeaders['content-security-policy']).toMatch(/^sandbox allow-scripts; default-src 'none'/)
})
