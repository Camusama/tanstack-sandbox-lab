/**
 * 对比任务能对机器做的事，用的就是这条对话自己的机器。
 * 两家做成同一套动作，步骤里不许分是哪一家，这样才公平：每个动作都用那一家自己最合适的办法。
 * E2B 没有服务和定时的接口，但机器里有 systemd，就用它。
 */
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { Sandbox as E2B } from 'e2b'
import type { ProviderId } from '../lib/types'
import { quote } from '../machines/commands.server'
import type { machineService } from '../machines/machines.server'
import { spriteApi } from '../machines/sprites.server'

type Machines = ReturnType<typeof machineService>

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

function spriteWays(handle: SandboxHandle): Ways {
  const call = (method: string, path: string, body?: object) =>
    spriteApi(process.env.SPRITES_API_KEY!.trim(), method, `/${handle.id}${path}`, body)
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

function e2bWays(handle: SandboxHandle): Ways {
  const key = { apiKey: process.env.E2B_API_KEY!.trim() }
  const stopIn = (ms: number) => E2B.setTimeout(handle.id, ms, key)
  const run = (script: string) => exec(handle, script)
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
      await stopIn(25 * HOUR)
      const { startedAt, endAt } = await E2B.getInfo(handle.id, key)
      return Math.round((endAt.getTime() - startedAt.getTime()) / HOUR)
    },
    reachLimit: () => stopIn(1000),
    // 主动暂停和到时间暂停是同一回事
    letSleep: () => E2B.pause(handle.id, key),
    async tidy() {
      await run('cd /etc/systemd/system && for u in $(ls | grep ^drill-); do systemctl disable --now $u; rm -f $u; done >/dev/null 2>&1; systemctl daemon-reload')
      await stopIn(E2B_IDLE)
    },
  }
}

/** 只比有自己机器的两家，对比任务不会在 Archil 上跑 */
const WAYS: Partial<Record<ProviderId, (handle: SandboxHandle) => Ways>> = { sprites: spriteWays, e2b: e2bWays }

export interface Reply {
  status: number
  body: any
  ms: number
}

export async function openBox(
  { threadId, provider, machines, files, signal }: {
    threadId: string
    provider: ProviderId
    machines: Machines
    /** 读 skill 里 scripts/ 下的文件 */
    files: (name: string) => Promise<string>
    signal: AbortSignal
  },
) {
  let handle: SandboxHandle
  let ways: Ways
  let asleep = true
  const wake = async (stop?: AbortSignal) => {
    handle = await machines.open(threadId, provider, stop)
    ways = WAYS[provider]!(handle)
    await ways.hold()
    asleep = false
  }
  /** 睡过的机器，下次有事找它时再叫醒 */
  const run = async (script: string, seconds?: number) => {
    if (asleep) await wake(signal)
    return exec(handle, script, seconds)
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
  await run(`rm -rf ${HOME} && mkdir -p ${HOME}`)

  return {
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
      await run(`install -m 755 ${draft} ${HOME}/${name} && rm ${draft}`)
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
      await machines.interrupt(threadId, provider)
      asleep = true
      await run(`mkdir -p ${HOME}`)
    },

    /** 和页面上「存档」「恢复」是同一条路，存档会留在这条对话里 */
    save: (label: string) => machines.checkpoint(threadId, provider, label),
    async back(id: string) {
      await machines.restore(threadId, provider, id)
      await wake(signal)
    },

    tidy,
  }
}

export type Box = Awaited<ReturnType<typeof openBox>>
