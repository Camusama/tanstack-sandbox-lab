/** 用 rclone 挂 R2。普通对话用的就是它 */
import { quote } from '../lib/shell.server'
import { INSTALL_FUSE, LAB, r2Key } from './mount-tool.server'
import type { MountTool } from './mount-tool.server'
import { r2Endpoint } from '../store/r2.server'

const RCLONE = {
  version: '1.76.1',
  sha256: '76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31',
}
const ZIP = `rclone-v${RCLONE.version}-linux-amd64`

const call = (disk: string, method: string) =>
  `curl -sf --max-time 10 --unix-socket ${LAB}/${disk}.sock -X POST http://x/${method}`

export const rclone: MountTool = {
  type: 'fuse.rclone',
  process: `^${LAB}/rclone mount`,
  install: [
    `if ! ${LAB}/rclone version 2>/dev/null | grep -q "v${RCLONE.version}$"; then`,
    `  curl -fsSL --retry 3 -o ${LAB}/rclone.zip https://downloads.rclone.org/v${RCLONE.version}/${ZIP}.zip`,
    `  echo "${RCLONE.sha256}  ${LAB}/rclone.zip" | sha256sum -c --status`,
    `  unzip -qjo ${LAB}/rclone.zip ${ZIP}/rclone -d ${LAB} && rm ${LAB}/rclone.zip`,
    'fi',
    ...INSTALL_FUSE,
  ],
  files: () => ({}),
  needsMarker: false,

  settings(config, disk) {
    const key = r2Key(config, disk)
    return [
      '[r2]',
      'type = s3',
      'provider = Cloudflare',
      'region = auto',
      `endpoint = ${r2Endpoint(config)}`,
      `access_key_id = ${key.accessKeyId}`,
      `secret_access_key = ${key.secretAccessKey}`,
      `session_token = ${key.sessionToken}`,
      'no_check_bucket = true',
      'directory_markers = true',
      '',
    ].join('\n')
  },

  mount: (config, { id, prefix, at, write }, owner) => [
    `rm -f ${LAB}/${id}.sock`,
    [
      `${LAB}/rclone mount "r2:${config.bucket}/${config.prefix}${prefix}" ${at}`,
      `--config ${LAB}/${id}.conf --allow-other ${owner('--uid %u --gid %g')}`,
      `--rc --rc-addr unix://${LAB}/${id}.sock --rc-no-auth --log-file ${LAB}/${id}.log`,
      write
        ? `--file-perms 0755 --dir-perms 0755 --vfs-cache-mode full --vfs-cache-max-size 5G --vfs-links --vfs-write-back 1s --transfers 32 --dir-cache-time 5s --cache-dir ${LAB}/cache`
        : '--read-only --file-perms 0444 --dir-perms 0555 --dir-cache-time 1s',
      '--daemon </dev/null >/dev/null 2>&1',
    ].join(' '),
  ],

  forget: (id) => `${call(id, 'vfs/forget')} >/dev/null`,

  flushed: (seconds) =>
    [
      `end=$(($(date +%s) + ${seconds}))`,
      'while :; do',
      // 挂载程序没有回应就不等了
      `  stats=$(${call('work', 'vfs/stats')}) || { echo '挂载程序没有回应' >&2; exit 4; }`,
      `  left=$(echo "$stats" | tr -d ' \\t\\n' | sed -n 's/.*"uploadsInProgress":\\([0-9]*\\),"uploadsQueued":\\([0-9]*\\).*/\\1 \\2/p')`,
      '  [ "$left" = "0 0" ] && exit 0',
      '  [ $(date +%s) -ge $end ] && break',
      '  sleep 0.2',
      'done',
      'set -- $left; echo $((${1:-0} + ${2:-0})); exit 3',
    ].join('\n'),

  put: (config, id, name) =>
    `echo x | ${LAB}/rclone rcat --config ${LAB}/${id}.conf --retries 1 --low-level-retries 1 ${quote(`r2:${config.bucket}/${config.prefix}${name}`)}`,
}
