/**
 * 用 JuiceFS 加 R2 做出和 Archil 一样的盘，给 E2B 和 Sprites 用：家目录是真的挂载，用到哪个文件才取哪个。
 *
 * R2 的 <盘>/ 下面：chunks/ 是文件内容切成的块，checkpoints/<世代>/<编号> 是一版一版的元数据。
 * 换一台机器就进一个世代，只从最新的一版接着写。旧机器万一又活过来，写的是旧世代，不会有人再读。
 * 机器里干活的是 juicefs.py：挂载，以及保证元数据不会先于文件内容到 R2。
 *
 * 钥匙是只能动这块盘的短期钥匙，24 小时有效；JuiceFS 删掉的块留 48 小时，所以失联的旧机器删不到新机器要用的。
 */
import type { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { serial } from '../lib/serial'
import { execAsRoot, quote, stage } from '../lib/shell.server'
import type { Traffic } from '../lib/types'
import { KEY_HOURS, LAB } from '../mounts/mount-tool.server'
import { r2Endpoint, removeAll, shortKey } from '../store/r2.server'
import type { Bucket, R2Config } from '../store/r2.server'
import type { DiskClient } from './disk'
import { diskTable } from './disk-table.server'
import { PREPARE, runningCommand, stopUsers, volumeOf } from './r2-disk.server'

const JUICEFS = {
  version: '1.4.2',
  sha256: '79648a0a67145bf42ca4e8336578c13a5bbc9a0bd34df340b3b93dac1e975247',
}
const KEY_SECONDS = KEY_HOURS * 3600

const INSTALL = [
  ...PREPARE,
  `if ! ${LAB}/juicefs version 2>/dev/null | grep -q "version ${JUICEFS.version}"; then`,
  `  curl -fsSL --retry 3 -o ${LAB}/juicefs.tar.gz https://github.com/juicedata/juicefs/releases/download/v${JUICEFS.version}/juicefs-${JUICEFS.version}-linux-amd64.tar.gz`,
  `  echo "${JUICEFS.sha256}  ${LAB}/juicefs.tar.gz" | sha256sum -c --status`,
  `  tar xzf ${LAB}/juicefs.tar.gz -C ${LAB} juicefs && rm ${LAB}/juicefs.tar.gz`,
  'fi',
]

/** 调机器里的 juicefs.py */
const python = (action: string) => `python3 ${LAB}/juicefs.py ${action}`

/** 用 root 跑，juicefs.py 每次都换成最新的。input 在脚本里是文件 $input，钥匙这样送进去，不出现在命令行上 */
async function run(handle: SandboxHandle, lines: Array<string>, seconds: number, input: object = {}) {
  const staging = await stage(handle, {
    input: JSON.stringify(input),
    'juicefs.py': readFileSync(resolve('src/disks/juicefs.py'), 'utf8'),
  })
  const script = [
    `set -e; trap 'rm -rf ${staging}' EXIT; input=${staging}/input`,
    `owner=$(stat -c %u ${staging}); group=$(stat -c %g ${staging})`,
    `mkdir -p ${LAB}; chmod 700 ${LAB}; install -m 600 ${staging}/juicefs.py ${LAB}/juicefs.py`,
    ...lines,
  ]
  await execAsRoot(handle, script.join('\n'), seconds)
}

/** 机器里现在是哪块盘、第几世代、该在的都在不在。说不清就报错，不能当成没挂上 */
async function status(handle: SandboxHandle): Promise<{ volume: string; generation: number; fine: boolean } | null> {
  const { stdout, stderr } = await handle.process.exec(
    `sudo -n sh -c ${quote(`if [ -e ${LAB}/juicefs.py ]; then ${python('status')}; else echo null; fi`)}`,
    { cwd: '/' },
  )
  if (!stdout.trim()) throw new Error(`查不到家目录挂没挂上：${stderr.trim().slice(-300)}`)
  return JSON.parse(stdout)
}

/** JuiceFS 自己记着每种请求发了几个、共花多久，在 .stats 里一行一项。两次一减就是这段时间的 */
const STATS = `grep -E '^juicefs_object_request_durations_histogram_seconds_[A-Z]+_(total|sum) ' ${LAB}/home/volume/.stats || true`
function trafficBetween(before: string, after: string): Traffic {
  const read = (text: string) =>
    new Map([...text.matchAll(/seconds_(\w+) (\S+)/g)].map(([, name, value]) => [name!, Number(value)]))
  const [old, now] = [read(before), read(after)]
  const grown = (name: string) => (now.get(name) ?? 0) - (old.get(name) ?? 0)
  const calls = [...now.keys()]
    .filter((name) => name.endsWith('_total') && grown(name) > 0)
    .map((name) => name.replace('_total', ''))
    .map((method) => ({ method, count: grown(`${method}_total`), ms: Math.round(grown(`${method}_sum`) * 1000) }))
  // 写是在后台传的，程序不用等
  return { calls, waitedMs: null, first: [] }
}

/** config.prefix 只在测试时有。JuiceFS 只能把东西放在桶最上层的一个目录里，所以拼进名字；bucket 也要是桶的最上层 */
export function juiceDisks(db: DatabaseSync, config: R2Config, bucket: Bucket): DiskClient {
  const table = diskTable(db)
  const volume = (id: string) => volumeOf(config, id)
  const checkpoints = async (id: string) => (await bucket.list(`${volume(id)}/checkpoints/`)).map(({ name }) => name).toSorted()

  /** 新签一把钥匙，和它到什么时候 */
  const newKey = (id: string) => {
    const until = Date.now() + KEY_SECONDS * 1000
    const signed = shortKey({ ...config, prefix: '' }, { prefix: `${volume(id)}/`, write: true, seconds: KEY_SECONDS })
    return { until, key: { access_key: signed.accessKeyId, secret_key: signed.secretAccessKey, session_token: signed.sessionToken } }
  }

  /** 已经挂在这台上：坏了的修好，钥匙快到期的换掉 */
  const keepMounted = async (handle: SandboxHandle, id: string, { fine, expiring }: { fine: boolean; expiring: boolean }) => {
    // 挂载程序崩了就在原地重新挂，机器盘上的元数据和没传完的块都还在
    if (!fine) await run(handle, [python('up')], 120)
    if (!expiring) return
    const { key, until } = newKey(id)
    await run(handle, [`${python('renew')} < $input`], 120, key)
    table.renewed(id, until)
  }

  /** 挂到一台新机器，进一个新世代，从 R2 上最新的一版元数据接着写 */
  const attach = async (handle: SandboxHandle, id: string, mountpoint: string, last: number) => {
    const generation = last + 1
    const newest = (await checkpoints(id)).at(-1)
    // 用过的盘一定有元数据。查不到就停下，不能当成空盘重建
    if (!newest && last) throw new Error('R2 上找不到这块盘的元数据，没有挂')
    const { key, until } = newKey(id)
    const settings = {
      volume: volume(id),
      generation,
      mountpoint,
      checkpoint: newest?.slice(volume(id).length + 1) ?? null,
      bucket: `${r2Endpoint(config)}/${config.bucket}`,
      ...key,
    }
    await run(handle, [...INSTALL, `${python('attach')} $owner $group < $input`], 600, settings)
    table.attached(id, handle.id, mountpoint, generation, until)
    // 新世代的第一版已经在 R2 上了，以前的只留最后一版
    const older = newest ? (await checkpoints(id)).filter((name) => name < newest) : []
    if (older.length) await bucket.remove(older)
  }

  const inTurn = serial()
  return {
    disks: table.disks((id) => removeAll(bucket, `${volume(id)}/`)),

    mount: (handle, id, mountpoint, { force } = {}) =>
      inTurn(id, async () => {
        const { mine, last, expiring } = table.claim(handle, id, force)
        const now = await status(handle)
        if (mine && now?.volume === volume(id) && now.generation === last) {
          await keepMounted(handle, id, { fine: now.fine, expiring })
          return false
        }
        await attach(handle, id, mountpoint, last)
        return true
      }),

    async sync(handle, mountpoint) {
      table.mountedAt(handle, mountpoint)
      await run(handle, [python('publish')], 1800)
    },

    unmount(handle, mountpoint) {
      const id = table.mountedAt(handle, mountpoint)
      return inTurn(id, async () => {
        await run(handle, [...stopUsers(mountpoint), python('detach')], 1800)
        table.detached(id)
      })
    },

    expiring: table.expiring,
    async traffic(handle, mark) {
      const now = await execAsRoot(handle, STATS)
      return { mark: now, traffic: mark === null ? null : trafficBetween(mark, now) }
    },
    mountCommand: (handle) => runningCommand(handle, `^${LAB}/juicefs mount`),
  }
}
