/**
 * 官方 spritesSandbox 外面包一层。
 *
 * Sprites 2（API 2026-12-01）去掉了读文件和列目录的接口，恢复存档也换了地址；
 * @tanstack/ai-sandbox-sprites 1.1.0 还在用老的，会得到 409 unsupported_on_sprites_2。
 * 这里换掉这三处：读和列改成跑命令，恢复直接调新接口。
 *
 * 另外三处和官方不同，官方包跟上以后也要留着：
 * - 名字带随机尾巴。机器断了马上重开时，老名字可能还没释放。
 * - resume 只有在确实没有这台（404）时才说没有。官方把断网也当成没有，会误开新机器，丢下老的继续计费。
 * - 写工作区里的文件要绕一下：/workspace 是挂载的 R2，官方接口写不进去。
 */
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { spritesSandbox } from '@tanstack/ai-sandbox-sprites'
import type { SandboxHandle, SandboxProvider } from '@tanstack/ai-sandbox'
import { quote } from './commands.server'

export const SPRITES_ROOT = '/home/sprite/workspace'
const API = 'https://api.sprites.dev/v1/sprites'

/** 上一个操作（比如刚存完档）还没收尾时，它什么都没做就回 409，等一会再发就行 */
const BUSY = 'sprite_operation_in_progress'
const BUSY_MS = 60_000

/** 发请求，正文读完再返回。404 交给调用的人看，别的失败都报错 */
async function request(
  apiKey: string,
  method: string,
  path: string,
  { body, seconds = 60, signal }: { body?: object; seconds?: number; signal?: AbortSignal } = {},
): Promise<{ status: number; text: string }> {
  const giveUp = Date.now() + BUSY_MS
  for (;;) {
    const response = await fetch(API + path, {
      method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        'sprites-api-version': '2026-12-01',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: signal ?? AbortSignal.timeout(seconds * 1000),
    })
    const text = await response.text()
    if (response.status === 409 && text.includes(BUSY) && Date.now() < giveUp) {
      await sleep(2000, undefined, signal ? { signal } : {})
      continue
    }
    if (!response.ok && response.status !== 404)
      throw new Error(`Sprites 没答应（${response.status}）：${text.slice(0, 200)}`)
    return { status: response.status, text }
  }
}

const at = (name: string) => `/${encodeURIComponent(name)}`

function adapt(handle: SandboxHandle, root: string): SandboxHandle {
  const real = (path: string) => path.replace(/^\/workspace(?=\/|$)/, root)
  /** 内容走 base64，二进制和奇怪的文件名都不会在路上变样 */
  const output = async (command: string, signal?: AbortSignal): Promise<Buffer> => {
    const result = await handle.process.exec(command, { ...(signal ? { signal } : {}) })
    if (result.exitCode !== 0)
      throw new Error(result.stderr.trim() || result.stdout.trim() || `退出码 ${result.exitCode}`)
    return Buffer.from(result.stdout, 'base64')
  }
  handle.fs.readBytes = async (path, options) =>
    new Uint8Array(await output(`base64 < ${quote(real(path))}`, options?.signal))
  handle.fs.read = async (path, options) =>
    new TextDecoder().decode(await handle.fs.readBytes(path, options))
  handle.fs.list = async (path, options) => {
    const listing = await output(
      `cd ${quote(real(path))} && find . -mindepth 1 -maxdepth 1 -printf '%Y%f\\0' | base64`,
      options?.signal,
    )
    return listing
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .map((entry) => ({
        name: entry.slice(1),
        path: `${path.replace(/\/$/, '')}/${entry.slice(1)}`,
        type: entry[0] === 'd' ? ('dir' as const) : ('file' as const),
      }))
  }
  // 它的写文件接口写不进挂载盘（500），先写到 /tmp 再搬。搬完要用 root 删，那份是 root 的
  const write = handle.fs.write.bind(handle.fs)
  handle.fs.write = async (path, data, options) => {
    const target = real(path)
    if (!target.startsWith(`${root}/`)) return write(path, data, options)
    const draft = `/tmp/lab-${randomUUID()}`
    await write(draft, data, options)
    await output(
      `cat ${draft} > ${quote(target)}; code=$?; sudo -n rm -f ${draft}; exit $code`,
      options?.signal,
    )
  }
  return handle
}

export function sprites(apiKey: string, root = SPRITES_ROOT): SandboxProvider {
  // urlAuth: 'sprite' 表示机器的网址要带令牌才打得开，预览由本机转发带上。
  const official = spritesSandbox({ apiKey, workdir: root, urlAuth: 'sprite' })
  return {
    name: official.name,
    capabilities: () => official.capabilities(),
    destroy: (input) => official.destroy(input),
    // 令牌只许动 tslab- 开头的机器，和账号里别的项目隔开。
    create: async (input) => {
      const named = { ...input, id: `tslab-${input.id ?? 'lab'}-${randomUUID().slice(0, 6)}` }
      if (root === SPRITES_ROOT) return adapt(await official.create(named), root)
      // 官方包用普通用户建工作目录，/home 底下建不了，所以先照平常的建，再用 root 补上这个目录
      const first = await spritesSandbox({ apiKey, workdir: SPRITES_ROOT, urlAuth: 'sprite' }).create(named)
      const made = await first.process.exec(`sudo -n install -d -o "$(id -u)" -g "$(id -g)" ${quote(root)}`, { cwd: '/' })
      const handle = made.exitCode === 0 ? await official.resume({ id: first.id }) : null
      if (handle) return adapt(handle, root)
      await first.destroy()
      throw new Error(`Sprites 建不了 ${root}：${made.stderr.trim()}`)
    },
    resume: async (input) => {
      const options = input.signal ? { signal: input.signal } : { seconds: 30 }
      if ((await request(apiKey, 'GET', at(input.id), options)).status === 404) return null
      const handle = await official.resume(input)
      return handle && adapt(handle, root)
    },
  }
}

/** 官方包没有的接口（服务、定时、配置）直接调。path 接在 /v1/sprites 后面。没有这一项返回 null */
export async function spriteApi(apiKey: string, method: string, path: string, body?: object): Promise<unknown> {
  const { status, text } = await request(apiKey, method, path, body ? { body } : {})
  return status === 404 || !text ? null : JSON.parse(text)
}

/** 只看状态，不会叫醒它 */
export async function spriteAwake(apiKey: string, name: string): Promise<boolean> {
  const { status, text } = await request(apiKey, 'GET', at(name), { seconds: 10 })
  if (status === 404) return false
  const sprite = JSON.parse(text) as { status?: string }
  return !['suspended', 'cold', 'warm', 'stopped'].includes(sprite.status ?? '')
}

/** 存档号是 `<机器名>#v3`。恢复会重启机器，存档之后的改动都没了。 */
export async function restoreSprite(apiKey: string, snapshotId: string): Promise<void> {
  const [name, id] = snapshotId.split('#')
  const { text } = await request(apiKey, 'POST', `${at(name!)}/restore`, { body: { id }, seconds: 300 })
  // 开始之后才失败的话，状态码仍是 200，结果写在流的最后几行里
  if (!text.split('\n').filter(Boolean).some((line) => JSON.parse(line).type === 'restore'))
    throw new Error(`Sprites 恢复没有完成：${text.slice(-200)}`)
}
