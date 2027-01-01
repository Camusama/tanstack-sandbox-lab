/**
 * 同一件事，E2B 和 Sprites 各用自己最合适的办法做：常驻服务、定时、一直开着、睡。
 * E2B 没有服务和定时的接口，但机器里有 systemd，就用它。
 */
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { Sandbox as E2B } from 'e2b'
import { pause } from '../lib/pause'
import { execAsRoot, quote } from '../lib/shell.server'
import type { ProviderId } from '../lib/types'
import { spriteApi } from '../providers/sprites.server'

/** 网页服务用的端口，两家都能从外面访问 */
export const PORT = 8080
const HOUR = 3600_000
/** 平时和跑任务时，E2B 从现在起留多久 */
const E2B_IDLE = 120_000
const E2B_WORKING = 1800_000

/** 记下真的做过的一件事，页面上能展开看 */
export type Note = (what: string, out: string, started: number, ms?: number) => void

/** 每家自己的部分。都对着 handle 这一台 */
export interface Ways {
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
    const out = await execAsRoot(handle, script, 300)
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
export const WAYS: Partial<Record<ProviderId, (handle: SandboxHandle, note: Note) => Ways>> = { sprites: spriteWays, e2b: e2bWays }
