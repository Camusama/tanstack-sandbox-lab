/**
 * 两家同场对比：同一套步骤，在 Sprites 和 E2B 上各开一台临时机器同时跑，当场弄断，一格一格填结果。
 * 步骤写在 skill 自己的 scripts/drill.mjs 里，由这个服务执行（要用两家的钥匙，不能放进沙箱）；
 * 其余脚本放进机器里跑。
 */
import { randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SKILLS_FOLDER, skills } from '../agent/skills.server'
import { PROVIDER_IDS } from '../lib/types'
import type { DrillCell, DrillRow, ProviderId } from '../lib/types'
import { providerInfo } from '../machines/providers.server'
import type { MachineMounts } from '../machines/mounts.server'
import type { WorkStore } from '../store/work-store.server'
import { DRILL, openBox, sweep } from './box.server'
import type { Box } from './box.server'

type Outcome = { state: 'ok' | 'warn' | 'bad' | 'info'; text: string }
export interface Step {
  title: string
  /** notes 在同一家的各步之间传东西 */
  run: (box: Box, notes: Record<string, any>) => Promise<Outcome>
}

const DRILL_FILE = 'scripts/drill.mjs'

/** always：这个 skill 的机器要一直开着 */
async function load(skill: string): Promise<{ steps: Array<Step>; always?: boolean }> {
  const known = (await skills.list()).some(({ name }) => name === skill)
  if (!known || !(await skills.listScripts!(skill)).some(({ path }) => path === DRILL_FILE))
    throw new Error(`${skill} 不是两家对比的 skill`)
  const file = resolve(SKILLS_FOLDER, skill, DRILL_FILE)
  const { mtimeMs } = await stat(file)
  return import(/* @vite-ignore */ `${pathToFileURL(file).href}?v=${mtimeMs}`)
}

/** 各走各的，谁也不等谁。一步出错，这家后面的就不做了 */
export async function runSteps(
  steps: Array<Step>,
  open: (provider: ProviderId) => Promise<Box>,
  signal: AbortSignal,
  onRows: (rows: Array<DrillRow>) => void,
): Promise<Array<DrillRow>> {
  const titles = ['各开一台新机器', ...steps.map(({ title }) => title)]
  const rows: Array<DrillRow> = titles.map((title) => ({
    title,
    cells: Object.fromEntries(PROVIDER_IDS.map((id) => [id, { state: 'waiting', text: '' }])) as DrillRow['cells'],
  }))
  const set = (index: number, provider: ProviderId, cell: DrillCell) => {
    rows[index]!.cells[provider] = cell
    onRows(structuredClone(rows))
  }
  await Promise.all(
    PROVIDER_IDS.map(async (provider) => {
      let box: Box | undefined
      let at = 0
      const attempt = async (work: () => Promise<Outcome>) => {
        signal.throwIfAborted()
        set(at, provider, { state: 'running', text: '' })
        set(at, provider, await work())
        at++
      }
      try {
        const started = Date.now()
        await attempt(async () => {
          box = await open(provider)
          return { state: 'info', text: `${((Date.now() - started) / 1000).toFixed(1)} 秒` }
        })
        const notes = {}
        for (const step of steps) await attempt(() => step.run(box!, notes))
      } catch (error) {
        const why = signal.aborted ? '停下了' : `没跑成：${error instanceof Error ? error.message : error}`
        set(at, provider, { state: 'bad', text: why })
        for (let next = at + 1; next < rows.length; next++) set(next, provider, { state: 'waiting', text: '没做到这一步' })
      } finally {
        await box?.destroy().catch((error) => console.error(`${provider} 的临时机器没删掉`, error))
      }
    }),
  )
  return rows
}

export async function runDrill(
  skill: string,
  deps: { mounts: MachineMounts; work: WorkStore; signal: AbortSignal; onRows: (rows: Array<DrillRow>) => void },
): Promise<{ rows: Array<DrillRow>; seconds: number }> {
  const { mounts, work, signal, onRows } = deps
  const { steps, always } = await load(skill)
  for (const id of PROVIDER_IDS) {
    const { label, missing } = providerInfo(id)
    if (missing) throw new Error(`两家都要能用才比得了。${label}：${missing}`)
  }
  sweep().catch((error) => console.error('清理以前的临时机器时出错', error))

  const files = async (name: string) => {
    const path = `scripts/${name}`
    if (!(await skills.listScripts!(skill)).some((script) => script.path === path)) throw new Error(`${skill} 里没有 ${path}`)
    return readFile(resolve(SKILLS_FOLDER, skill, path), 'utf8')
  }
  const started = Date.now()
  const id = (provider: ProviderId) => `${DRILL}${started.toString(36)}-${randomBytes(3).toString('hex')}-${provider}`
  const used: Array<string> = []
  try {
    const rows = await runSteps(
      steps,
      (provider) => {
        const name = id(provider)
        used.push(name)
        return openBox(provider, name, mounts, files, signal, always)
      },
      signal,
      onRows,
    )
    return { rows, seconds: Math.round((Date.now() - started) / 1000) }
  } finally {
    for (const name of used) await work.remove(name).catch((error) => console.error('R2 里的临时文件没删掉', error))
  }
}
