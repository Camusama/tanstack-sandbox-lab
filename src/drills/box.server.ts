/**
 * 对比任务能对机器做的事，用的就是这条对话自己的机器。
 * 两家做成同一套动作，步骤里不许分是哪一家，这样才公平：每个动作都用那一家自己最合适的办法。
 * E2B 没有服务和定时的接口，但机器里有 systemd，就用它。
 */
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { Sandbox as E2B } from 'e2b'
import type { DrillEntry, ProviderId, Traffic } from '../lib/types'
import type { computerService } from '../machines/computer.server'
import { quote } from '../machines/commands.server'
import type { machineService } from '../machines/machines.server'
import { spriteApi } from '../machines/sprites.server'

type Machines = ReturnType<typeof machineService>
/** ~ 是一块盘的对话才有：挂载程序发了什么、是不是机器自带的盘 */
export type Home = Pick<ReturnType<typeof computerService>, 'traffic' | 'mountCommand' | 'onMachine'>
type Note = (what: string, out: string, started: number, ms?: number) => void

/** 程序和数据放在机器自己的盘上 */
const HOME = '/opt/drill'
/** 网页服务用的端口，两家都能从外面访问 */
const PORT = 8080
const HOUR = 3600_000
/** 平时和跑任务时，E2B 从现在起留多久 */
const E2B_IDLE = 120_000
const E2B_WORKING = 1800_000

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done, fail) => {
    const stop = () => (clearTimeout(timer), fail(new Error('停下了')))
    const timer = setTimeout(() => (signal?.removeEventListener('abort', stop), done()), ms)
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })

const exec = async (handle: SandboxHandle, script: string, seconds = 300) => {
  const result = await handle.process.exec(`sudo -n timeout -k 5 ${seconds} bash -c ${quote(script)}`, { cwd: '/' })
  if (result.exitCode !== 0)
    throw new Error((result.stderr.trim() || result.stdout.trim() || `退出码 ${result.exitCode}`).slice(-300))
  return result.stdout.trim()
}

/** 每家自己的部分。都对着 handle 这一台 */
interface Ways {
  /** 干活的时候别睡 */
  hold: () => Promise<unknown>
  /** 崩了自己重启，开机自己起来，用 root 跑 */
  service: (name: string, argv: Array<string>, port: number | null) => Promise<unknown>
  /** 每分钟跑一次，用 root 跑 */
  everyMinute: (name: string, argv: Array<string>) => Promise<unknown>
  /** 让机器自己一直开着，返回最多连开几小时，null 是没有上限 */
  stayOn: () => Promise<number | null>
  /** 连开时间到了会怎样，现在就让它发生。没有上限的那家什么也不会发生 */
  reachLimit: () => Promise<unknown>
  /** 开始睡。自己会睡的那家只是不再拦着 */
  letSleep: () => Promise<unknown>
  /** 收拾掉上面装的服务和定时，包括以前半路断掉没收拾的 */
  tidy: () => Promise<unknown>
}

function spriteWays(handle: SandboxHandle, note: Note): Ways {
  const call = async (method: string, path: string, body?: object) => {
    const started = Date.now()
    const reply = await spriteApi(process.env.SPRITES_API_KEY!.trim(), method, `/${handle.id}${path}`, body)
    note(`Sprites 接口 ${method} /sprites/…${path}${body ? ` ${JSON.stringify(body)}` : ''}`, reply && !(method === 'PUT' && path.startsWith('/services')) ? JSON.stringify(reply) : '好了', started)
    return reply
  }
  const list = async (kind: 'services' | 'automations') => ((await call('GET', `/${kind}`)) as { data: any }).data
  const service = (name: string, argv: Array<string>, port: number | null) =>
    call('PUT', `/services/${name}`, {
      ...(port ? { endpoint: { port, protocol: 'http' } } : {}),
      restart: 'always',
      process: { argv },
    })
  const drop = (path: string) => call('DELETE', path)
  /** 网址只通到名叫 http 的那个服务 */
  const named = (name: string, port: number | null) => (port ? 'http' : `drill-${name}`)
  const letSleep = async () => {
    await drop('/services/drill-stay-on')
    await drop('/keep-awake')
  }
  return {
    // 闲 30 秒才睡，跑着命令不会睡
    hold: async () => {},
    service: (name, argv, port) => service(named(name, port), ['sudo', '-n', ...argv], port),
    everyMinute(name, argv) {
      // 本机服务要是半路没了，这个定时也只会再跑一两个小时，不会一直叫醒机器
      const [now, next] = [new Date(), new Date(Date.now() + HOUR)]
      const both = (part: (time: Date) => number) => [...new Set([part(now), part(next)])].join(',')
      const expression = `* ${both((t) => t.getUTCHours())} ${both((t) => t.getUTCDate())} * *`
      return call('PUT', `/automations/drill-${name}`, {
        when: { type: 'cron', expression, timezone: 'UTC' },
        action: { type: 'exec', argv: ['sudo', '-n', ...argv], after: 'sleep_if_woken', timeout: 50 },
      })
    },
    // 一次最多续一小时，机器里的程序可以自己一直续。这里只续半小时左右：
    // 本机服务要是半路没了，没人来收拾，机器也会自己睡，不会一直计费
    async stayOn() {
      const renew = 'for i in {1..15}; do /.sprite/bin/sprite-env keep-awake --for 5m; sleep 120; done; sleep infinity'
      await service('drill-stay-on', ['bash', '-c', renew], null)
      for (let i = 0; i < 20; i++) {
        await pause(500)
        if (((await call('GET', '/keep-awake')) as { keep_awake_until_ms: number | null }).keep_awake_until_ms) return null
      }
      throw new Error('机器没能让自己醒着')
    },
    reachLimit: async () => {},
    letSleep,
    async tidy() {
      await letSleep()
      const [services, automations] = await Promise.all([list('services'), list('automations')])
      // 接网址的服务只能换不能删，换成一个什么也不做的，把端口让出来
      if (services.http) await service('http', ['sleep', 'infinity'], PORT)
      for (const name of Object.keys(services)) if (name.startsWith('drill-')) await drop(`/services/${name}`)
      for (const { name } of automations) if (name.startsWith('drill-')) await drop(`/automations/${name}`)
    },
  }
}

function e2bWays(handle: SandboxHandle, note: Note): Ways {
  const key = { apiKey: process.env.E2B_API_KEY!.trim() }
  const stopIn = (ms: number) => E2B.setTimeout(handle.id, ms, key)
  const run = async (script: string) => {
    const started = Date.now()
    const out = await exec(handle, script)
    note(script, out, started)
    return out
  }
  const unit = (name: string, body: string) => run(`printf %s ${quote(body)} > /etc/systemd/system/drill-${name}`)
  const enable = (name: string) => run(`systemctl daemon-reload && systemctl enable --now drill-${name} 2>&1`)
  const line = (argv: Array<string>) => argv.map((word) => `"${word}"`).join(' ')
  return {
    hold: () => stopIn(E2B_WORKING),
    async service(name, argv) {
      await unit(
        `${name}.service`,
        `[Unit]\nStartLimitIntervalSec=0\n[Service]\nExecStart=/usr/bin/env ${line(argv)}\nRestart=always\nRestartSec=1\n[Install]\nWantedBy=multi-user.target\n`,
      )
      await enable(`${name}.service`)
    },
    async everyMinute(name, argv) {
      await unit(`${name}.service`, `[Service]\nType=oneshot\nExecStart=/usr/bin/env ${line(argv)}\n`)
      await unit(`${name}.timer`, `[Timer]\nOnCalendar=*:*:00\nAccuracySec=1s\nPersistent=true\n[Install]\nWantedBy=timers.target\n`)
      await enable(`${name}.timer`)
    },
    // 要 25 小时，比自助套餐里最长的还久。给不了不报错，悄悄按上限给，所以要再查一次
    async stayOn() {
      const started = Date.now()
      await stopIn(25 * HOUR)
      note(`Sandbox.setTimeout('…', ${25 * HOUR})   // 要 25 小时`, '没有报错', started)
      const { startedAt, endAt } = await E2B.getInfo(handle.id, key)
      note("Sandbox.getInfo('…')   // 实际给了多久", `startedAt ${startedAt.toISOString()}\nendAt     ${endAt.toISOString()}`, started)
      return Math.round((endAt.getTime() - startedAt.getTime()) / HOUR)
    },
    async reachLimit() {
      const started = Date.now()
      await stopIn(1000)
      note("Sandbox.setTimeout('…', 1000)   // 快进：让上限 1 秒后就到", '好了', started)
    },
    // 主动暂停和到时间暂停是同一回事
    async letSleep() {
      const started = Date.now()
      await E2B.pause(handle.id, key)
      note("Sandbox.pause('…')", '好了', started)
    },
    async tidy() {
      await run('cd /etc/systemd/system && for u in $(ls | grep ^drill-); do systemctl disable --now $u; rm -f $u; done >/dev/null 2>&1; systemctl daemon-reload')
      await stopIn(E2B_IDLE)
    },
  }
}

/** 只比有自己机器的两家，对比任务不会在 Archil 上跑 */
const WAYS: Partial<Record<ProviderId, (handle: SandboxHandle, note: Note) => Ways>> = { sprites: spriteWays, e2b: e2bWays }

export interface Reply {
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
  const quiet = async (script: string, seconds?: number) => {
    if (asleep) await wake(signal)
    return exec(handle, script, seconds)
  }
  const run = async (script: string, seconds?: number) => {
    if (asleep) await wake(signal)
    const started = Date.now()
    const out = await exec(handle, script, seconds)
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
  await quiet(`rm -rf ${HOME} && mkdir -p ${HOME}`)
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
      await quiet(`install -m 755 ${draft} ${HOME}/${name} && rm ${draft}`)
      return `${HOME}/${name}`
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
      await quiet(`mkdir -p ${HOME}`)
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
      await quiet(`mkdir -p ${HOME}`)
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
