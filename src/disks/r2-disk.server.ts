/**
 * 盘的第一种实现：平时就是机器自己盘上的一个普通目录，所以文件锁、原子改名、权限、SQLite 都和本地盘一样；
 * 隔一会儿用 restic 把改动存到 R2 的 disks/<盘>/，换机器时再从那里取回来。
 *
 * restic 只传变了的块，存进去的是加密的，每次存一个版本。
 * 代价：机器突然没了，会丢掉上次存完以后的改动。
 *
 * 钥匙：每次操作现签一把只能动这块盘的短期钥匙，用完就从机器里删掉。
 */
import type { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { serial } from '../lib/serial'
import { quote } from '../machines/commands.server'
import { r2Endpoint, shortKey } from '../store/r2.server'
import type { Bucket, R2Config } from '../store/r2.server'
import type { Disk, DiskClient } from './disk'

const RESTIC = {
  version: '0.20.0',
  sha256: '0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7',
}
const HOME = '/opt/lab'
/** 只有存完整、取完整了才写这个文件，里面是盘的编号 */
const marker = (mountpoint: string) => `${HOME}/disk${mountpoint.replaceAll('/', '-')}`

const INSTALL = [
  `mkdir -p ${HOME} && chmod 700 ${HOME}`,
  `if ! ${HOME}/restic version 2>/dev/null | grep -q "^restic ${RESTIC.version} "; then`,
  `  curl -fsSL --retry 3 -o ${HOME}/restic.bz2 https://github.com/restic/restic/releases/download/v${RESTIC.version}/restic_${RESTIC.version}_linux_amd64.bz2`,
  `  echo "${RESTIC.sha256}  ${HOME}/restic.bz2" | sha256sum -c --status`,
  `  bunzip2 -c ${HOME}/restic.bz2 > ${HOME}/restic && chmod 755 ${HOME}/restic && rm ${HOME}/restic.bz2`,
  'fi',
]

/**
 * 正在用这个目录的程序，加上机器用户自己的全部程序。跳过正在跑的这段脚本和它的上级，还有平台自己的 envd。
 * SQLite、Git 存到一半的样子不能要，所以存的那几秒先让它们停住，存完接着走，等于拍下同一刻的照片。
 */
const users = (mountpoint: string) => [
  'skip=" "; p=$$; while [ "${p:-0}" -gt 1 ]; do skip="$skip$p "; p=$(awk \'/^PPid:/{print $2}\' /proc/$p/status 2>/dev/null); done',
  'using() {',
  '  {',
  '    ps -eo pid=,uid=,ppid= | awk -v u="$owner" -v self="$$" \'$2==u && $3!=self{print $1}\'',
  `    find /proc/[0-9]*/cwd /proc/[0-9]*/fd -maxdepth 1 -type l \\( -lname ${quote(mountpoint)} -o -lname ${quote(`${mountpoint}/*`)} \\) 2>/dev/null | cut -d/ -f3`,
  '  } | sort -nu | while read -r p; do',
  '    case "$skip" in *" $p "*) continue;; esac',
  '    case "$(cat /proc/$p/comm 2>/dev/null)" in envd|restic|"") continue;; esac',
  '    echo "$p"',
  '  done',
  '}',
]

const freeze = [
  'stopped=$(mktemp); touch "$stopped.on"; loop=',
  // 先停上级、先放开下级，终端里的 shell 才不会以为程序被挂起了
  'thaw() { rm -f "$stopped.on"; [ -z "$loop" ] || wait "$loop"; sort -rnu "$stopped" | while read -r p; do kill -CONT "$p" 2>/dev/null; done; rm -f "$stopped"; }',
  'trap thaw EXIT; trap "exit 1" INT TERM HUP',
  'stop() { using | while read -r p; do grep -qx "$p" "$stopped" || { echo "$p" >> "$stopped"; kill -STOP "$p" 2>/dev/null; }; done; true; }',
  'stop; stop',
  // 存的时候新冒出来的程序也停住
  '( while [ -e "$stopped.on" ]; do stop; sleep 0.3; done ) & loop=$!',
]

export function r2Disks(db: DatabaseSync, config: R2Config, bucket: Bucket): DiskClient {
  const prefix = (id: string) => `disks/${id}/`
  const row = (id: string) => {
    const found = db.prepare('SELECT * FROM disks WHERE id = ?').get(id)
    if (!found) throw new Error('这块盘不存在')
    return found
  }
  const toDisk = (found: Record<string, unknown>): Disk => ({
    id: String(found.id),
    name: String(found.name),
    mountedOn: found.mounted_on === null ? null : String(found.mounted_on),
    syncedAt: found.synced_at === null ? null : Number(found.synced_at),
    files: Number(found.files),
    bytes: Number(found.bytes),
  })
  const mounted = (handle: SandboxHandle, mountpoint: string) => {
    const found = db.prepare('SELECT * FROM disks WHERE mounted_on = ? AND mountpoint = ?').get(handle.id, mountpoint)
    if (!found) throw new Error(`${mountpoint} 上没有挂盘`)
    return found
  }

  /** 用 root 跑一段脚本，$restic 是带好钥匙的 restic。钥匙放在只有它读得到的文件里，一开头就删掉 */
  const run = async (handle: SandboxHandle, id: string, lines: Array<string>, seconds: number) => {
    const key = shortKey(config, { prefix: prefix(id), write: true, seconds: seconds + 300 })
    const staging = `/tmp/lab-${randomUUID()}`
    const env = {
      AWS_ACCESS_KEY_ID: key.accessKeyId,
      AWS_SECRET_ACCESS_KEY: key.secretAccessKey,
      AWS_SESSION_TOKEN: key.sessionToken,
      AWS_DEFAULT_REGION: 'auto',
      RESTIC_REPOSITORY: `s3:${r2Endpoint(config)}/${config.bucket}/${config.prefix}disks/${id}`,
      RESTIC_PASSWORD: String(row(id).token),
      RESTIC_CACHE_DIR: `${HOME}/restic-cache`,
    }
    await handle.process.exec(`mkdir -m 700 ${staging}`, { cwd: '/' })
    await handle.fs.write(`${staging}/env`, Object.entries(env).map(([k, v]) => `export ${k}=${quote(v)}`).join('\n'))
    const script = [
      `. ${staging}/env; owner=$(stat -c %u ${staging}); group=$(stat -c %g ${staging}); rm -rf ${staging}`,
      'set -e',
      ...INSTALL,
      `restic=${HOME}/restic`,
      ...lines,
    ].join('\n')
    const result = await handle.process.exec(`sudo -n timeout -k 5 ${seconds} bash -c ${quote(script)}`, { cwd: '/' })
    if (result.exitCode !== 0)
      throw new Error((result.stderr.trim() || result.stdout.trim() || `退出码 ${result.exitCode}`).slice(-400))
    return result.stdout
  }

  /** 只有这个服务会写，所以留下来的锁都是上次半路断掉的 */
  const UNLOCK = '$restic unlock --remove-all --quiet'
  const backup = (mountpoint: string, tag: string) =>
    `$restic backup --quiet --json --host lab --tag ${tag} ${quote(mountpoint)}`

  /** 停住程序存一份。start 是停住的那一刻，之后的改动算下一次的 */
  const save = (mountpoint: string) => [
    `touch ${marker(mountpoint)}.next`,
    backup(mountpoint, 'disk'),
    `mv ${marker(mountpoint)}.next ${marker(mountpoint)}.synced`,
  ]
  const saved = (id: string, output: string) => {
    const line = output.split('\n').findLast((text) => text.includes('"message_type":"summary"'))
    if (!line) throw new Error(`存到 R2 没有完成：${output.slice(-200)}`)
    const { total_files_processed: files, total_bytes_processed: bytes } = JSON.parse(line) as Record<string, number>
    db.prepare('UPDATE disks SET synced_at = ?, files = ?, bytes = ? WHERE id = ?').run(Date.now(), files!, bytes!, id)
  }

  const inTurn = serial()
  /** 说不清就报错，不能当成没挂上：重新挂会先清空那个目录 */
  const isMounted = async (handle: SandboxHandle, id: string, mountpoint: string) => {
    const file = marker(mountpoint)
    const { stdout, stderr } = await handle.process.exec(
      `sudo -n sh -c ${quote(`if [ -e ${file} ]; then cat ${file}; else echo none; fi`)}`,
      { cwd: '/' },
    )
    const found = stdout.trim()
    if (!found) throw new Error(`查不到 ${mountpoint} 挂没挂上：${stderr.trim()}`)
    return found === id
  }

  return {
    disks: {
      async create({ name }) {
        const id = `dsk-${randomBytes(8).toString('hex')}`
        // token 是 restic 的密码，只在本机的库里。丢了它，R2 里的内容就解不开了
        db.prepare('INSERT INTO disks (id, name, token, created_at) VALUES (?, ?, ?, ?)').run(
          id,
          name,
          randomBytes(32).toString('base64url'),
          Date.now(),
        )
        return toDisk(row(id))
      },
      get: async (id) => toDisk(row(id)),
      list: async () => db.prepare('SELECT * FROM disks ORDER BY created_at').all().map(toDisk),
      async delete(id) {
        if (row(id).mounted_on !== null) throw new Error('这块盘还挂着，先卸下来再删')
        await bucket.remove((await bucket.list(prefix(id))).map(({ name }) => name))
        db.prepare('DELETE FROM disks WHERE id = ?').run(id)
      },
    },

    async mount(handle, id, mountpoint, { force = false } = {}) {
      // 已经挂好的不排队，正在存的时候也不用等
      if (row(id).mounted_on === handle.id && (await isMounted(handle, id, mountpoint))) return false
      return inTurn(id, async () => {
        const { mounted_on: holder, synced_at: syncedAt } = row(id)
        if (holder === handle.id && (await isMounted(handle, id, mountpoint))) return false
        if (holder !== null && holder !== handle.id && !force) throw new Error(`这块盘还挂在 ${String(holder)} 上`)
        const at = quote(mountpoint)
        await run(
          handle,
          id,
          [
            `rm -rf ${marker(mountpoint)}*; mkdir -p ${at}; find ${at} -mindepth 1 -delete`,
            ...(syncedAt === null
              ? [
                  // 空盘：仓库已经在就不重建（上次可能断在这里），再放进系统给新用户的那几个文件
                  '$restic cat config >/dev/null 2>&1 || $restic init --quiet >/dev/null',
                  `cp -a /etc/skel/. ${at}; chown -R $owner:$group ${at}`,
                ]
              : [
                  `$restic restore latest --quiet --tag disk --target / >/dev/null`,
                  // 两家机器的用户编号不一样
                  `old=$(stat -c %u ${at}); [ "$old" = "$owner" ] || chown -hR --from=$old $owner:$group ${at}`,
                  `touch ${marker(mountpoint)}.synced`,
                ]),
            `echo ${id} > ${marker(mountpoint)}`,
          ],
          1800,
        )
        db.prepare('UPDATE disks SET mounted_on = ?, mountpoint = ? WHERE id = ?').run(handle.id, mountpoint, id)
        return true
      })
    },

    sync(handle, mountpoint) {
      const id = String(mounted(handle, mountpoint).id)
      return inTurn(id, async () => {
        const synced = `${marker(mountpoint)}.synced`
        const changed = `sudo -n sh -c ${quote(`[ ! -e ${synced} ] || [ -n "$(find ${quote(mountpoint)} -cnewer ${synced} -print -quit)" ]`)}`
        if ((await handle.process.exec(changed, { cwd: '/' })).exitCode !== 0) return false
        // 先边跑边传一遍，大头都传完了，停住的时间才短
        await run(handle, id, [UNLOCK, `${backup(mountpoint, 'warm')} >/dev/null || [ $? = 3 ]`, '$restic forget --quiet --tag warm --group-by tags --keep-last 1 >/dev/null'], 1800)
        saved(id, await run(handle, id, [UNLOCK, ...users(mountpoint), ...freeze, ...save(mountpoint)], 120))
        return true
      })
    },

    unmount(handle, mountpoint) {
      const id = String(mounted(handle, mountpoint).id)
      return inTurn(id, async () => {
        if (!(await isMounted(handle, id, mountpoint))) throw new Error('机器上的盘不完整，没有存')
        const output = await run(
          handle,
          id,
          [
            UNLOCK,
            ...users(mountpoint),
            'using | xargs -r kill 2>/dev/null || true',
            'for i in $(seq 25); do [ -z "$(using)" ] && break; sleep 0.2; done',
            'using | xargs -r kill -9 2>/dev/null || true',
            ...save(mountpoint),
            // 存好了才算数，后面清理旧版本没成功也不要紧
            '$restic forget --quiet --prune --tag disk --tag warm --group-by tags --keep-last 5 --keep-daily 14 >/dev/null 2>&1 || true',
            `rm -f ${marker(mountpoint)}*`,
          ],
          1800,
        )
        saved(id, output)
        db.prepare('UPDATE disks SET mounted_on = NULL, mountpoint = NULL WHERE id = ?').run(id)
      })
    },
  }
}
