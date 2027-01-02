/**
 * Skill：skills/ 下每个文件夹一个，格式是通用的 Agent Skills（SKILL.md）。
 * 目录、load_skill、read_skill_resource 都用官方的 @tanstack/ai-skills，在本机服务里跑，不碰机器。
 * 官方包只列出脚本、不执行，执行由这里做：把整个文件夹放进沙箱，再在工作区里跑。
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { filter } from '@tanstack/ai-skills'
import type { SkillSource } from '@tanstack/ai-skills'
import { skillDirectory } from '@tanstack/ai-skills/node'
import { quote } from '../lib/shell.server'
import { OWN_MACHINE, ownMachineOnly, PROVIDER_IDS, sharesMachine, SLASH } from '../lib/types'
import type { CommandResult, ProviderId, SkillInfo, SkillProgress, Thread } from '../lib/types'
import { clip, runCommand } from '../machines/commands.server'
import { hasModelKey, modelEnv } from '../providers/model-access.server'
import { providerInfo } from '../providers/providers.server'

/** 所有 skill 放在这里，每个一个文件夹 */
export const SKILLS_FOLDER = resolve('skills')
export const skills = skillDirectory(SKILLS_FOLDER)

const RUNNERS: Record<string, string> = { '.py': 'python3', '.sh': 'bash', '.js': 'node', '.mjs': 'node' }

/** SKILL.md 的 metadata 里写了 model: required，脚本才能调大模型 */
const needsModel = (metadata?: Record<string, string>) => metadata?.model === 'required'

export async function listSkills(source: SkillSource = skills): Promise<Array<SkillInfo>> {
  const found = await source.list()
  return Promise.all(
    found
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(async ({ name, description, metadata }) => {
        const scripts = (await source.listScripts!(name)).map(({ path }) => path)
        const reason = (provider: ProviderId) => {
          if (provider === 'cloudflare') return '这一家还没接 skill'
          // 只有说明的不用机器，换哪家都能用
          if (!scripts.length) return ''
          const { label, missing } = providerInfo(provider)
          if (missing) return missing
          if (needsModel(metadata) && provider === 'archil')
            return 'Archil 免费档不能替机器补上大模型的钥匙，这个 skill 用 E2B 或 Sprites 跑'
          return needsModel(metadata) && !hasModelKey(provider)
            ? `${label} 那边还没存大模型的钥匙，跑一次 pnpm model-key`
            : ''
        }
        return {
          name,
          description,
          scripts,
          blocked: Object.fromEntries(PROVIDER_IDS.map((id) => [id, reason(id)])) as SkillInfo['blocked'],
          resources: await source.listResources!(name),
          needsModel: needsModel(metadata),
          content: await source.load(name),
        }
      }),
  )
}

/** 一个文件的原文，给人看的。只认这个 skill 自己列出来的文件 */
export async function readSkillFile(name: string, path: string): Promise<string> {
  const skill = (await listSkills()).find((item) => item.name === name)
  if (!skill || !['SKILL.md', ...skill.resources, ...skill.scripts].includes(path)) throw new Error(`没有 ${name}/${path}`)
  const body = await readFile(resolve(SKILLS_FOLDER, name, path))
  return body.includes(0) ? '（不是文本文件，这里看不了）' : body.toString('utf8')
}

/** 这条对话现在能用哪些，以及用户这条消息点名了哪个 */
export async function skillsFor(thread: Pick<Thread, 'provider' | 'computer' | 'mount'>, message: string) {
  const { provider } = thread
  const all = (await listSkills()).map((skill) =>
    sharesMachine(thread) && ownMachineOnly(skill) ? { ...skill, blocked: { ...skill.blocked, [provider]: OWN_MACHINE } } : skill,
  )
  const usable = new Set(all.filter((skill) => !skill.blocked[provider]).map(({ name }) => name))
  const name = SLASH.exec(message)?.[1]
  const asked = all.find((skill) => skill.name === name)
  const order = !asked
    ? []
    : usable.has(asked.name)
      ? [`用户这条消息用 /${name} 点名了 skill「${name}」：第一步就用 load_skill 加载它，再照它的说明做；后面的字是要求。说明里要用户给内容而用户没写，才先问。`]
      : [`用户用 /${name} 点名的 skill 现在不能用：${asked.blocked[provider]}。照实告诉用户原因，不要用别的办法代替。`]
  return { source: filter(skills, (skill) => usable.has(skill.name)), order }
}

/** 放进机器，返回目录。目录名带内容的摘要：没变就不重复放，改过就是新目录 */
async function install(source: SkillSource, handle: SandboxHandle, name: string): Promise<string> {
  const files: Array<[string, string | Uint8Array]> = [['SKILL.md', await source.load(name)]]
  for (const path of await source.listResources!(name)) files.push([path, await source.readResource!(name, path)])
  for (const { path } of await source.listScripts!(name)) files.push([path, await source.readScript!(name, path)])

  const hash = createHash('sha256')
  for (const [path, body] of files) hash.update(`${path}\0`).update(body).update('\0')
  const target = `/tmp/lab-skills/${name}-${hash.digest('hex').slice(0, 12)}`
  if ((await handle.process.exec(`test -d ${target}`)).exitCode === 0) return target

  // 先放到旁边，齐了再改名，断在半路不会留下缺文件的目录
  const draft = `/tmp/lab-skills/.${randomUUID()}`
  const folders = files.map(([path]) => quote(resolve(draft, path, '..')))
  const run = async (command: string) => {
    const result = await handle.process.exec(command)
    if (result.exitCode !== 0) throw new Error(`skill 放不进机器：${result.stderr || result.stdout}`)
  }
  await run(`mkdir -p ${folders.join(' ')}`)
  for (const [path, body] of files) await handle.fs.write(`${draft}/${path}`, body)
  await run(`mv -T ${draft} ${target}`)
  return target
}

/** 脚本往标准错误写 `::progress {"items":[…]}`，页面上就实时显示；写普通的字，页面显示最后一行 */
const PROGRESS = '::progress '
function readProgress(line: string): SkillProgress | null {
  if (!line.startsWith(PROGRESS)) return line.trim() ? { line: line.trim().slice(0, 300) } : null
  try {
    const { items } = JSON.parse(line.slice(PROGRESS.length)) as SkillProgress
    return Array.isArray(items) ? { items } : null
  } catch {
    return null
  }
}

export async function runSkillScript(
  provider: ProviderId,
  handle: SandboxHandle,
  request: { skill: string; script: string; args: Array<string> },
  options: { timeoutS?: number; signal?: AbortSignal; onProgress?: (progress: SkillProgress) => void } = {},
  source: SkillSource = skills,
): Promise<CommandResult> {
  const { skill, script, args } = request
  const scripts = (await source.listScripts!(skill)).map(({ path }) => path)
  if (!scripts.includes(script))
    throw new Error(`${skill} 里没有 ${script}。有的脚本：${scripts.join('、') || '无'}`)
  const runner = RUNNERS[extname(script)]
  if (!runner) throw new Error(`不会跑 ${script}，只支持 ${Object.keys(RUNNERS).join('、')}`)
  const { metadata } = (await source.list()).find(({ name }) => name === skill)!
  const folder = await install(source, handle, skill)
  const env = needsModel(metadata) ? await modelEnv(provider, handle) : {}
  const { onProgress, ...rest } = options
  const progress = (line: string) => {
    const found = readProgress(line)
    if (found) onProgress?.(found)
  }
  // 进度只给页面看，不进结果，模型不用读几百行
  const keep: Array<string> = []
  const result = await runCommand(handle, [runner, `${folder}/${script}`, ...args].map(quote).join(' '), {
    ...rest,
    env,
    onLine(line) {
      if (!line.startsWith(PROGRESS)) keep.push(line)
      progress(line)
    },
  })
  return { ...result, stderr: clip(keep.join('\n')).text }
}
