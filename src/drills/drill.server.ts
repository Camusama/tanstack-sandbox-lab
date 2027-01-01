/**
 * 对比任务：在一条对话自己的机器上，按 skill 里 scripts/drill.mjs 写的步骤走一遍，一步一步报结果。
 * 要比两家，就开两条对话各跑各的（新对话里打开「对比」）。
 * 步骤由这个服务执行（要用服务商的钥匙，不能放进沙箱）；同目录其余脚本放进机器里跑。
 */
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SKILLS_FOLDER, skills } from '../agent/skills.server'
import type { DrillRow, Thread } from '../lib/types'
import type { machineService } from '../machines/machines.server'
import { openBox } from './box.server'
import type { Box, Home } from './box.server'

type Outcome = { state: 'ok' | 'warn' | 'bad' | 'info'; text: string }
export interface Step {
  title: string
  group?: DrillRow['group']
  simulated?: string
  /** notes 在各步之间传东西 */
  run: (box: Box, notes: Record<string, any>) => Promise<Outcome>
}

const DRILL_FILE = 'scripts/drill.mjs'

async function load(skill: string): Promise<{ steps: Array<Step> }> {
  const known = (await skills.list()).some(({ name }) => name === skill)
  if (!known || !(await skills.listScripts!(skill)).some(({ path }) => path === DRILL_FILE))
    throw new Error(`${skill} 没有 ${DRILL_FILE}，不能用 run_drill 跑`)
  const file = resolve(SKILLS_FOLDER, skill, DRILL_FILE)
  const { mtimeMs } = await stat(file)
  return import(/* @vite-ignore */ `${pathToFileURL(file).href}?v=${mtimeMs}`)
}

/** 一步没跑成，后面的就不做了。不管怎样最后都收拾干净 */
export async function runSteps(
  steps: Array<Step>,
  open: () => Promise<Box>,
  signal: AbortSignal,
  onRows: (rows: Array<DrillRow>) => void,
): Promise<Array<DrillRow>> {
  const rows: Array<DrillRow> = [{ title: '准备好机器' }, ...steps].map(({ title, group, simulated }: Omit<Step, 'run'>) => ({
    title,
    ...(group ? { group } : {}),
    ...(simulated ? { simulated } : {}),
    state: 'waiting',
    text: '',
  }))
  let at = 0
  const set = (index: number, state: DrillRow['state'], text: string) => {
    Object.assign(rows[index]!, { state, text })
    onRows(structuredClone(rows))
  }
  const attempt = async (work: () => Promise<Outcome>) => {
    signal.throwIfAborted()
    set(at, 'running', '')
    try {
      const counted = await box?.count()
      const { state, text } = await work()
      const traffic = await counted?.().catch(() => null)
      if (traffic) rows[at]!.traffic = traffic
      Object.assign(rows[at]!, { log: box?.take() })
      set(at++, state, text)
    } catch (error) {
      // 没跑成的更要看得到做到了哪里
      Object.assign(rows[at]!, { log: box?.take() })
      throw error
    }
  }
  let box: Box | undefined
  try {
    const started = Date.now()
    await attempt(async () => {
      box = await open()
      return { state: 'info', text: `${((Date.now() - started) / 1000).toFixed(1)} 秒，~ 已准备好` }
    })
    const notes = {}
    for (const step of steps) await attempt(() => step.run(box!, notes))
  } catch (error) {
    set(at, 'bad', signal.aborted ? '停下了' : `没跑成：${error instanceof Error ? error.message : error}`)
    for (let next = at + 1; next < rows.length; next++) set(next, 'waiting', '没做到这一步')
  } finally {
    await box?.tidy().catch((error) => console.error('对比任务装的服务没收拾掉', error))
  }
  return rows
}

export async function runDrill(
  skill: string,
  { thread, machines, home, signal, onRows }: {
    thread: Pick<Thread, 'id' | 'provider'>
    machines: ReturnType<typeof machineService>
    home?: Home | undefined
    signal: AbortSignal
    onRows: (rows: Array<DrillRow>) => void
  },
): Promise<{ rows: Array<DrillRow>; seconds: number }> {
  const { steps } = await load(skill)
  const scripts = (await skills.listScripts!(skill)).map(({ path }) => path)
  const files = async (name: string) => {
    if (!scripts.includes(`scripts/${name}`)) throw new Error(`${skill} 里没有 scripts/${name}`)
    return readFile(resolve(SKILLS_FOLDER, skill, 'scripts', name), 'utf8')
  }
  const started = Date.now()
  const rows = await runSteps(
    steps,
    () => openBox({ threadId: thread.id, provider: thread.provider, machines, home, files, signal }),
    signal,
    onRows,
  )
  return { rows, seconds: Math.round((Date.now() - started) / 1000) }
}
