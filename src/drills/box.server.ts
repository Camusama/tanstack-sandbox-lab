/**
 * 同场对比用的临时机器。两家做成同一套动作，对比的步骤里不许分是哪一家，这样才公平：
 * 每个动作都用那一家自己最合适的办法。E2B 没有服务和定时的接口，但机器里有 systemd，就用它。
 * 和对话的机器无关，用完就删。
 */
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { Sandbox as E2B } from 'e2b'
import type { ProviderId } from '../lib/types'
import { quote } from '../machines/commands.server'
import type { MachineMounts } from '../machines/mounts.server'
import { providerEntry } from '../machines/providers.server'
import { restoreSprite, spriteApi } from '../machines/sprites.server'

/** 程序放在机器自己的盘上 */
export const HOME = '/opt/drill'
/** 记账这类网页服务用的端口，两家都能从外面访问 */
export const PORT = 8080
const HOUR = 3600_000
/** 比 E2B 任何自助套餐能连开的都久 */
const WANTED_HOURS = 25
/** 临时机器的编号都这么开头，后面跟着开始的时间，漏删的认得出来 */
export const DRILL = 'drill-'

export const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done, fail) => {
    const stop = () => (clearTimeout(timer), fail(new Error('停下了')))
    const timer = setTimeout(() => (signal?.removeEventListener('abort', stop), done()), ms)
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })

interface Limit {
  hours: number | null
  said: string
}

/** 每家自己的部分 */
interface Machine {
  handle: SandboxHandle
  address: () => { url: string; headers: Record<string, string> }
  /** 崩了自己重启，开机自己起来。两家都用 root 跑 */
  service: (name: string, argv: Array<string>, port: number | null) => Promise<void>
  /** 每分钟跑一次 */
  everyMinute: (name: string, argv: Array<string>) => Promise<void>
  /** 现在就去睡；自己会睡的那家等它睡 */
  sleep: () => Promise<void>
  awake: () => Promise<boolean>
  /** 开机时要它一直别睡，最多给几小时，null 是没有上限；said 是不给更久时的原话 */
  limit: Limit
  /** 连开时间到了会怎样，现在就让它发生。没有上限的那家什么也不会发生 */
  reachLimit: () => Promise<void>
  /** 退回存档，返回退回以后的机器 */
  back: (id: string) => Promise<Machine>
  destroy: () => Promise<unknown>
}

const spritesKey = () => process.env.SPRITES_API_KEY!.trim()
const e2bKey = () => ({ apiKey: process.env.E2B_API_KEY!.trim() })

const exec = async (handle: SandboxHandle, script: string, seconds = 300) => {
  const result = await handle.process.exec(`sudo -n timeout -k 5 ${seconds} bash -c ${quote(script)}`, { cwd: '/' })
  if (result.exitCode !== 0)
    throw new Error((result.stderr.trim() || result.stdout.trim() || `退出码 ${result.exitCode}`).slice(-300))
  return result.stdout.trim()
}

async function openSprite(id: string, always: boolean, signal: AbortSignal): Promise<Machine> {
  const provider = providerEntry('sprites').open()
  let handle: SandboxHandle
  if (always) {
    // 官方包建机器时不能带配置；建好以后再改，项目的令牌又没有权限
    const name = `tslab-${id}`
    await spriteApi(spritesKey(), 'POST', '', { name, config: { auto_idle: false } })
    handle = (await provider.resume({ id: name }))!
  } else handle = await provider.create({ id })
  const call = (method: string, path: string, body?: object) => spriteApi(spritesKey(), method, `/${handle.id}${path}`, body)
  const url = String(((await call('GET', '')) as { url: string }).url)
  const awake = () => providerEntry('sprites').awake(handle.id)
  const self: Machine = {
    handle,
    address: () => ({ url, headers: { authorization: `Bearer ${spritesKey()}`, accept: 'application/json' } }),
    async service(name, argv, port) {
      await call('PUT', `/services/${port ? 'http' : name}`, {
        ...(port ? { endpoint: { port, protocol: 'http' } } : {}),
        restart: 'always',
        process: { argv: ['sudo', '-n', ...argv] },
      })
    },
    async everyMinute(name, argv) {
      await call('PUT', `/automations/${name}`, {
        when: { type: 'cron', expression: '* * * * *', timezone: 'UTC' },
        action: { type: 'exec', argv: ['sudo', '-n', ...argv], after: 'sleep_if_woken', timeout: 50 },
      })
    },
    // 闲 30 秒自己就睡，不用催
    async sleep() {
      for (let i = 0; i < 60 && (await awake()); i++) await pause(2000, signal)
      if (await awake()) throw new Error('等了两分钟还没睡')
    },
    awake,
    limit: { hours: null, said: '' },
    async reachLimit() {},
    async back(snapshot) {
      await restoreSprite(spritesKey(), snapshot)
      return self
    },
    destroy: () => provider.destroy({ id: handle.id }),
  }
  return self
}

async function openE2B(id: string, always: boolean, signal: AbortSignal, snapshot?: string): Promise<Machine> {
  const create = (hours: number) =>
    E2B.create(snapshot ?? 'base', {
      ...e2bKey(),
      timeoutMs: hours * HOUR,
      lifecycle: { onTimeout: 'pause', autoResume: true },
      metadata: { drill: id },
    })
  const limit: Limit = { hours: 1, said: '' }
  const longest = async () => {
    try {
      return await create(WANTED_HOURS)
    } catch (error) {
      limit.said = error instanceof Error ? error.message : String(error)
      limit.hours = Number(/greater than (\d+) hour/.exec(limit.said)?.[1])
      if (!limit.hours) throw error
      return create(limit.hours)
    }
  }
  const box = await (always ? longest() : create(1))
  const destroy = async () => {
    await box.kill()
    // 还有机器在用的存档删不掉，所以排在关机后面
    if (snapshot) await E2B.deleteSnapshot(snapshot, e2bKey())
  }
  try {
    const handle = (await providerEntry('e2b').open().resume({ id: box.sandboxId }))!
    const run = (script: string) => exec(handle, script)
    const awake = () => providerEntry('e2b').awake(box.sandboxId)
    const unit = (name: string, body: string) =>
      run(`printf %s ${quote(body)} > /etc/systemd/system/${name}`)
    const line = (argv: Array<string>) => argv.map((word) => `"${word}"`).join(' ')
    return {
      handle,
      address: () => ({
        url: `https://${box.getHost(PORT)}`,
        headers: { 'e2b-traffic-access-token': box.trafficAccessToken ?? '' },
      }),
      async service(name, argv) {
        await unit(
          `${name}.service`,
          `[Unit]\nStartLimitIntervalSec=0\n[Service]\nExecStart=/usr/bin/env ${line(argv)}\nRestart=always\nRestartSec=1\n[Install]\nWantedBy=multi-user.target\n`,
        )
        await run(`systemctl daemon-reload && systemctl enable --now ${name} 2>&1`)
      },
      async everyMinute(name, argv) {
        await unit(`${name}.service`, `[Service]\nType=oneshot\nExecStart=/usr/bin/env ${line(argv)}\n`)
        await unit(`${name}.timer`, `[Timer]\nOnCalendar=*:*:00\nAccuracySec=1s\nPersistent=true\n[Install]\nWantedBy=timers.target\n`)
        await run(`systemctl daemon-reload && systemctl enable --now ${name}.timer 2>&1`)
      },
      // 主动暂停和闲到时间暂停是同一回事
      async sleep() {
        await box.pause()
      },
      awake,
      limit,
      async reachLimit() {
        await box.setTimeout(1000)
        for (let i = 0; i < 60 && (await awake()); i++) await pause(1000, signal)
        if (await awake()) throw new Error('时间到了一分钟还没停')
      },
      // 存档只能拿来开新机器
      async back(saved) {
        const next = await openE2B(id, false, signal, saved)
        await destroy()
        return next
      },
      destroy,
    }
  } catch (error) {
    await destroy()
    throw error
  }
}

const OPEN: Record<ProviderId, (id: string, always: boolean, signal: AbortSignal) => Promise<Machine>> = { sprites: openSprite, e2b: openE2B }

export interface Reply {
  status: number
  body: any
  ms: number
}

/** 对比的步骤能对机器做的事。R2 是机器外面的存储，两家挂的方法一样 */
export async function openBox(
  provider: ProviderId,
  id: string,
  mounts: Pick<MachineMounts, 'attach' | 'settle'>,
  files: (name: string) => Promise<string>,
  signal: AbortSignal,
  /** 要一直开着，不许闲了就睡 */
  always = false,
) {
  let machine = await OPEN[provider](id, always, signal)
  let mounted = false
  const run = (script: string, seconds?: number) => exec(machine.handle, script, seconds)
  const attach = (clean = false) => mounts.attach(machine.handle, id, providerEntry(provider).root, clean)

  /** 从外面访问它的网址，和用户、别的服务来访问一样 */
  const visit = async (path: string, body?: object): Promise<Reply> => {
    const { url, headers } = machine.address()
    const started = Date.now()
    const response = await fetch(url + path, {
      headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    })
    const text = await response.text()
    try {
      return { status: response.status, body: JSON.parse(text), ms: Date.now() - started }
    } catch {
      return { status: response.status, body: text, ms: Date.now() - started }
    }
  }

  return {
    signal,
    run,
    visit,
    wait: (seconds: number) => pause(seconds * 1000, signal),
    url: () => machine.address().url,
    awake: () => machine.awake(),
    sleep: () => machine.sleep(),
    limit: () => machine.limit,
    /** 挂上 R2 以后，它在机器里的真实位置 */
    r2: providerEntry(provider).root,
    reachLimit: () => machine.reachLimit(),
    everyMinute: (name: string, argv: Array<string>) => machine.everyMinute(name, argv),
    /** 网页服务要写端口 */
    service: (name: string, argv: Array<string>, port: number | null = null) => machine.service(name, argv, port),

    /** 把 skill 里的文件放到机器自己的盘上 */
    async put(name: string) {
      const draft = `/tmp/drill-${name}`
      await machine.handle.fs.write(draft, await files(name))
      await run(`mkdir -p ${HOME} && chmod 777 ${HOME} && install -m 755 ${draft} ${HOME}/${name} && rm ${draft}`)
      return `${HOME}/${name}`
    },

    /** 一直访问到它好了为止 */
    async until(path: string, good: (reply: Reply) => boolean = ({ status }) => status === 200, seconds = 90) {
      const started = Date.now()
      let last = '没有回应'
      while (Date.now() - started < seconds * 1000) {
        try {
          const reply = await visit(path)
          if (good(reply)) return { ...reply, ms: Date.now() - started }
          last = `回应是 ${reply.status}`
        } catch (error) {
          signal.throwIfAborted()
          last = error instanceof Error ? error.message : String(error)
        }
        await pause(300, signal)
      }
      throw new Error(`等了 ${seconds} 秒网址还没好：${last}`)
    },

    /** 把 R2 挂成 /workspace */
    async mount() {
      mounted = true
      await attach()
    },
    async save() {
      if (mounted) await mounts.settle(machine.handle, 60)
      return (await machine.handle.snapshot!('drill')).id
    },
    async back(id: string) {
      machine = await machine.back(id)
      if (mounted) await attach(true)
    },
    /** 整台没了，换一台新的。只有 R2 里的还在 */
    async replace() {
      if (mounted) await mounts.settle(machine.handle, 60)
      await machine.destroy()
      machine = await OPEN[provider](id, always, signal)
      if (mounted) await attach()
    },
    destroy: () => machine.destroy(),
  }
}

export type Box = Awaited<ReturnType<typeof openBox>>

/** 上次半路断电漏下的临时机器，开始超过两小时的都删掉 */
export async function sweep(): Promise<void> {
  const old = (text: string) => {
    const started = parseInt(new RegExp(`${DRILL}([a-z0-9]+)-`).exec(text)?.[1] ?? '', 36)
    return started > 0 && Date.now() - started > 2 * HOUR
  }
  const { sprites } = (await spriteApi(spritesKey(), 'GET', `?prefix=tslab-${DRILL}`)) as { sprites: Array<{ name: string }> }
  for (const { name } of sprites)
    if (name.startsWith(`tslab-${DRILL}`) && old(name)) await providerEntry('sprites').open().destroy({ id: name })
  const pages = E2B.list({ ...e2bKey(), query: { state: ['running', 'paused'] } })
  while (pages.hasNext)
    for (const { sandboxId, metadata } of await pages.nextItems())
      if (metadata?.drill && old(metadata.drill)) await E2B.kill(sandboxId, e2bKey())
}
