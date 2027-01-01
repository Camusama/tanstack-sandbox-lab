/**
 * 对比任务能对机器做的事，用的就是这条对话自己的机器。
 * 两家是同一套动作，步骤里不许分是哪一家，这样才公平；每家具体怎么做在 ways.server.ts。
 */
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { pause } from '../lib/pause'
import { execAsRoot } from '../lib/shell.server'
import type { DrillEntry, ProviderId, Traffic } from '../lib/types'
import type { computerService } from '../machines/computer.server'
import type { machineService } from '../machines/machines.server'
import { PORT, WAYS } from './ways.server'
import type { Note, Ways } from './ways.server'

type Machines = ReturnType<typeof machineService>
/** ~ 是一块盘的对话才有：挂载程序发了什么、是不是机器自带的盘 */
export type Home = Pick<ReturnType<typeof computerService>, 'traffic' | 'mountCommand' | 'onMachine'>

/** 程序和数据放在机器自己的盘上，不在 ~ 里 */
const BOX_DIR = '/opt/drill'

interface Reply {
  status: number
  body: any
  ms: number
}

export async function openBox(
  { threadId, provider, machines, home, files, signal }: {
    threadId: string
    provider: ProviderId
    machines: Machines
    home?: Home | undefined
    /** 读 skill 里 scripts/ 下的文件 */
    files: (name: string) => Promise<string>
    signal: AbortSignal
  },
) {
  let handle: SandboxHandle
  let ways: Ways
  let asleep = true
  /** 这一步真的做过的事，页面上能展开看。编号和网址只留一截，投屏时不会被人拿去打开 */
  let log: Array<DrillEntry> = []
  /** 正在数的这一步。机器被弄断前先数完，断了就问不到了 */
  let counting: { at: string; mark: string; traffic: Traffic | null } | undefined
  const tally = async () => {
    if (counting && !asleep && handle.id === counting.at) counting.traffic = (await home!.traffic!(handle, counting.mark)).traffic
    return counting?.traffic ?? null
  }
  const hide = (text: string) => (handle ? text.replaceAll(handle.id, `…${handle.id.slice(-6)}`) : text)
  const note: Note = (what, out, started, ms = Date.now() - started) => {
    if (log.length < 24)
      log.push({ at: started, machine: handle ? `…${handle.id.slice(-6)}` : '', what: hide(what).slice(0, 700), out: hide(out).slice(0, 700), ms })
  }
  const wake = async (stop?: AbortSignal) => {
    handle = await machines.open(threadId, provider, stop)
    ways = WAYS[provider]!(handle, note)
    await ways.hold()
    asleep = false
  }
  /** 睡过的机器，下次有事找它时再叫醒 */
  const quiet = async (script: string, seconds = 300) => {
    if (asleep) await wake(signal)
    return execAsRoot(handle, script, seconds)
  }
  const run = async (script: string, seconds = 300) => {
    if (asleep) await wake(signal)
    const started = Date.now()
    const out = await execAsRoot(handle, script, seconds)
    note(script, out, started)
    return out
  }
  const tidy = async () => {
    if (asleep) await wake()
    await ways.tidy()
  }
  const slept = async (what: string) => {
    for (let i = 0; i < 75; i++) {
      if (!(await machines.awake(threadId, provider))) return void (asleep = true)
      await pause(2000, signal)
    }
    throw new Error(`${what}，等了两分半还没停`)
  }
  const address = async () => {
    const { url, headers } = await handle.ports.connect(PORT)
    return { url: url.replace(/\/$/, ''), headers: headers ?? {} }
  }
  const visit = async (path: string, body?: object): Promise<Reply> => {
    if (asleep) await wake(signal)
    const { url, headers } = await address()
    const started = Date.now()
    const response = await fetch(url + path, {
      headers: { accept: 'application/json', ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    })
    const text = await response.text()
    note(`curl ${body ? `-d '${JSON.stringify(body)}' ` : ''}机器的网址${path}`, `HTTP ${response.status} ${text.slice(0, 200)}`, started)
    try {
      return { status: response.status, body: JSON.parse(text), ms: Date.now() - started }
    } catch {
      return { status: response.status, body: text, ms: Date.now() - started }
    }
  }

  await wake(signal)
  // 上次跑剩下的不要
  await tidy()
  await ways!.hold()
  await quiet(`rm -rf ${BOX_DIR} && mkdir -p ${BOX_DIR}`)
  log = []
  if (home?.mountCommand) {
    const started = Date.now()
    note(await home.mountCommand(handle!), '~ 已经挂上', started)
  }

  return {
    /** 拿走这一步的记录，下一步从空的开始 */
    take() {
      const taken = log
      log = []
      return taken
    },
    /** 从现在起数挂载程序发给 R2 的请求。返回的函数叫一次，拿到数出来的；中途断过机器的，数到断之前 */
    async count() {
      counting = undefined
      if (home?.traffic && !asleep) counting = { at: handle.id, mark: (await home.traffic(handle, null)).mark, traffic: null }
      return tally
    },
    /** 一样是跑命令，只是不记：里面真的做了什么，由脚本自己报，再用 note 记下来 */
    quiet,
    note,
    /** 用 root 在机器里跑一段 bash */
    run,
    visit,
    wait: (seconds: number) => pause(seconds * 1000, signal),
    url: async () => (await address()).url,
    /** 网页服务要写端口 */
    service: (name: string, argv: Array<string>, port: number | null = null) => ways.service(name, argv, port),
    everyMinute: (name: string, argv: Array<string>) => ways.everyMinute(name, argv),
    stayOn: () => ways.stayOn(),
    /** 让连开时间现在就到。有上限的那家会停下 */
    async reachLimit(hours: number | null) {
      await ways.reachLimit()
      if (hours !== null) await slept('时间到了')
    },
    async sleep() {
      await ways.letSleep()
      await slept('没人用了')
    },

    /** 把 skill 里的文件放到机器自己的盘上 */
    async put(name: string) {
      const draft = `/tmp/drill-${name}`
      await handle.fs.write(draft, await files(name))
      await quiet(`install -m 755 ${draft} ${BOX_DIR}/${name} && rm ${draft}`)
      return `${BOX_DIR}/${name}`
    },

    /** 一直访问到它好了为止 */
    async until(path: string, seconds = 90) {
      const started = Date.now()
      let last = '没有回应'
      while (Date.now() - started < seconds * 1000) {
        try {
          const reply = await visit(path)
          if (reply.status === 200) return reply
          last = `回应是 ${reply.status}`
        } catch (error) {
          signal.throwIfAborted()
          last = error instanceof Error ? error.message : String(error)
        }
        await pause(300, signal)
      }
      throw new Error(`等了 ${seconds} 秒网址还没好：${last}`)
    },

    /** 工作目录，就是要比的那块盘 */
    root: () => handle.workspaceRoot,
    /** 机器当场没了，不存。下一次用会换一台新的，把盘挂回来；放在机器自己盘上的东西要重新放 */
    async crash() {
      await tally().catch(() => null)
      const started = Date.now()
      await machines.interrupt(threadId, provider)
      note('调服务商的接口，直接把整台机器删掉，不存', '机器没了', started)
      asleep = true
      const again = Date.now()
      await quiet(`mkdir -p ${BOX_DIR}`)
      note('开一台新机器，准备好 ~', `新机器 …${handle.id.slice(-6)}`, again)
    },

    /** 弄坏以前留个退路。自带的盘：给机器存档，~ 也在里面。~ 在 R2 上的：等它写完就行，机器本来就是随时可换的 */
    async save(label: string): Promise<string | null> {
      const started = Date.now()
      if (!home?.onMachine) {
        await pause(8000, signal)
        note('~ 一直在往 R2 存，等 8 秒让它写完', '不用给机器存档', started)
        return null
      }
      const id = await machines.checkpoint(threadId, provider, label)
      note(`服务商接口：给机器存档「${label}」`, '好了', started)
      return id
    },
    /** 退回去。返回是不是换了一台机器 */
    async back(saved: string | null): Promise<boolean> {
      const old = handle.id
      const started = Date.now()
      if (saved) {
        await machines.restore(threadId, provider, saved)
        note('服务商接口：把存档恢复到机器上', '好了', started)
      } else {
        await machines.interrupt(threadId, provider)
        note('扔掉弄坏的机器', '好了', started)
      }
      asleep = true
      await wake(signal)
      note(saved ? '看看现在是哪台' : '开一台新机器，挂回同一个 ~', `…${old.slice(-6)} 换成 …${handle.id.slice(-6)}`, started)
      await quiet(`mkdir -p ${BOX_DIR}`)
      return handle.id !== old
    },
    /** 别处存着的老网址，现在还打得开吗。返回状态码，0 是连不上 */
    async knock(url: string, path: string) {
      const started = Date.now()
      const { headers } = await address()
      const status = await fetch(url + path, { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) }).then((reply) => reply.status, () => 0)
      note(`curl 原来的网址${path}`, status ? `HTTP ${status}` : '连不上', started)
      return status
    },

    tidy,
  }
}

export type Box = Awaited<ReturnType<typeof openBox>>
