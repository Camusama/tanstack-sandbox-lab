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
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { serial } from '../lib/serial'
import { quote } from '../machines/commands.server'
import { r2Endpoint, shortKey } from '../store/r2.server'
import type { Bucket, R2Config } from '../store/r2.server'
import { asRoot, diskTable, PREPARE, runningCommand, stopUsers, volumeOf } from './common.server'
import type { DiskClient } from './disk'

const JUICEFS = {
  version: '1.4.2',
  sha256: '79648a0a67145bf42ca4e8336578c13a5bbc9a0bd34df340b3b93dac1e975247',
}
const LAB = '/opt/lab'
const KEY_SECONDS = 24 * 3600
const RENEW_MS = 2 * 3600_000

const INSTALL = [
  ...PREPARE,
  `if ! ${LAB}/juicefs version 2>/dev/null | grep -q "version ${JUICEFS.version}"; then`,
  `  curl -fsSL --retry 3 -o ${LAB}/juicefs.tar.gz https://github.com/juicedata/juicefs/releases/download/v${JUICEFS.version}/juicefs-${JUICEFS.version}-linux-amd64.tar.gz`,
  `  echo "${JUICEFS.sha256}  ${LAB}/juicefs.tar.gz" | sha256sum -c --status`,
  `  tar xzf ${LAB}/juicefs.tar.gz -C ${LAB} juicefs && rm ${LAB}/juicefs.tar.gz`,
  'fi',
]

/** config.prefix 只在测试时有。JuiceFS 只能把东西放在桶最上层的一个目录里，所以拼进名字；bucket 也要是桶的最上层 */
export function juiceDisks(db: DatabaseSync, config: R2Config, bucket: Bucket): DiskClient {
  const volume = (id: string) => volumeOf(config, id)
  const table = diskTable(db)

  /** 用 root 跑。带钥匙的内容从文件里读，不出现在命令行上 */
  const run = async (handle: SandboxHandle, lines: Array<string>, seconds: number, input?: object) => {
    const staging = `/tmp/lab-${randomUUID()}`
    await handle.process.exec(`mkdir -m 700 ${staging}`, { cwd: '/' })
    if (input) await handle.fs.write(`${staging}/input`, JSON.stringify(input))
    await handle.fs.write(`${staging}/juicefs.py`, readFileSync(resolve('src/disks/juicefs.py'), 'utf8'))
    const script = [
      `trap 'rm -rf ${staging}' EXIT; set -e; owner=$(stat -c %u ${staging}); group=$(stat -c %g ${staging})`,
      `mkdir -p ${LAB}; chmod 700 ${LAB}; install -m 600 ${staging}/juicefs.py ${LAB}/juicefs.py`,
      ...lines.map((line) => line.replace('$input', `${staging}/input`)),
    ].join('\n')
    const result = await handle.process.exec(`sudo -n timeout -k 5 ${seconds} bash -c ${quote(script)}`, { cwd: '/' })
    if (result.exitCode !== 0)
      throw new Error((result.stderr.trim() || result.stdout.trim() || `退出码 ${result.exitCode}`).slice(-400))
    return result.stdout
  }
  const python = (action: string) => `python3 ${LAB}/juicefs.py ${action}`

  const key = (id: string) => {
    const signed = shortKey({ ...config, prefix: '' }, { prefix: `${volume(id)}/`, write: true, seconds: KEY_SECONDS })
    return { access_key: signed.accessKeyId, secret_key: signed.secretAccessKey, session_token: signed.sessionToken }
  }
  const keyUntil = () => Date.now() + KEY_SECONDS * 1000

  /** 机器里现在是哪块盘、第几世代、该在的都在不在。说不清就报错，不能当成没挂上 */
  const status = async (handle: SandboxHandle) => {
    const { stdout, stderr } = await handle.process.exec(
      `sudo -n sh -c ${quote(`if [ -e ${LAB}/juicefs.py ]; then ${python('status')}; else echo null; fi`)}`,
      { cwd: '/' },
    )
    if (!stdout.trim()) throw new Error(`查不到家目录挂没挂上：${stderr.trim().slice(-300)}`)
    return JSON.parse(stdout) as { volume: string; generation: number; fine: boolean } | null
  }

  const inTurn = serial()
  return {
    disks: table.disks(async (id) => bucket.remove((await bucket.list(`${volume(id)}/`)).map(({ name }) => name))),

    mount: (handle, id, mountpoint, { force = false } = {}) =>
      inTurn(id, async () => {
        const { mine, last, until } = table.claim(handle, id, force)
        const now = await status(handle)
        if (mine && now?.volume === volume(id) && now.generation === last) {
          // 挂载程序崩了就在原地重新挂，机器盘上的元数据和没传完的块都还在
          if (!now.fine) await run(handle, [python('up')], 120)
          if (until - Date.now() < RENEW_MS) {
            await run(handle, [`${python('renew')} < $input`], 120, key(id))
            table.renewed(id, keyUntil())
          }
          return false
        }
        const generation = last + 1
        const newest = (await bucket.list(`${volume(id)}/checkpoints/`)).map(({ name }) => name).toSorted().at(-1)
        // 用过的盘一定有元数据。查不到就停下，不能当成空盘重建
        if (!newest && last) throw new Error('R2 上找不到这块盘的元数据，没有挂')
        const settings = {
          volume: volume(id),
          generation,
          mountpoint,
          checkpoint: newest?.slice(volume(id).length + 1) ?? null,
          bucket: `${r2Endpoint(config)}/${config.bucket}`,
          ...key(id),
        }
        const until2 = keyUntil()
        await run(
          handle,
          [
            ...INSTALL,
            `python3 -c ${quote('import json,sys; c=json.load(open(sys.argv[1])); c["uid"],c["gid"]=int(sys.argv[2]),int(sys.argv[3]); json.dump(c,sys.stdout)')} $input $owner $group | ${python('attach')}`,
          ],
          600,
          settings,
        )
        table.attached(id, handle.id, mountpoint, generation, until2)
        // 新世代的第一版已经在 R2 上了，以前的只留最后一版
        const older = (await bucket.list(`${volume(id)}/checkpoints/`)).map(({ name }) => name).filter((name) => name < newest!)
        if (newest && older.length) await bucket.remove(older)
        return true
      }),

    // 它自己记着每种请求发了几个、共花多久。写是在后台传的，程序不用等
    async traffic(handle, mark) {
      const now = await asRoot(handle, `grep -E '^juicefs_object_request_durations_histogram_seconds_[A-Z]+_(total|sum) ' ${LAB}/home/volume/.stats || true`)
      const read = (text: string) =>
        new Map(text.split('\n').filter(Boolean).map((line) => [line.slice(line.indexOf('seconds_') + 8, line.indexOf(' ')), Number(line.slice(line.indexOf(' ')))] as const))
      if (mark === null) return { mark: now, traffic: null }
      const [before, after] = [read(mark), read(now)]
      const grown = (name: string) => (after.get(name) ?? 0) - (before.get(name) ?? 0)
      const calls = [...after.keys()]
        .filter((name) => name.endsWith('_total') && grown(name) > 0)
        .map((name) => name.replace('_total', ''))
        .map((method) => ({ method, count: grown(`${method}_total`), ms: Math.round(grown(`${method}_sum`) * 1000) }))
      return { mark: now, traffic: { calls, waitedMs: null, first: [] } }
    },
    mountCommand: (handle) => runningCommand(handle, `^${LAB}/juicefs mount`),

    expiring: (id) => Number(table.row(id).key_until) - Date.now() < RENEW_MS,

    async sync(handle, mountpoint) {
      table.mounted(handle, mountpoint)
      await run(handle, [python('publish')], 1800)
    },

    unmount(handle, mountpoint) {
      const id = String(table.mounted(handle, mountpoint).id)
      return inTurn(id, async () => {
        await run(handle, [...stopUsers(mountpoint), python('detach')], 1800)
        table.detached(id)
      })
    },
  }
}
