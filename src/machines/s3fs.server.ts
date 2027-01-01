/**
 * 用 s3fs 挂 R2：一个文件就是桶里的一个对象，改名是复制再删除，没有硬链接。选了 s3fs 的对话用它（src/disks/s3fs-disk.server.ts）。
 *
 * 系统自带的 s3fs（Debian 12 是 1.90）开机要列整个桶，只能动一个目录的钥匙过不了；s3fs 自己又不发布编译好的程序。
 * 所以从 conda-forge 装，版本和校验值都在 s3fs.lock 里写死。
 *
 * 普通对话没有换成它：写小文件慢几十倍；文件夹里套着文件夹时，改名会报错，文件过去了但留下空的旧文件夹。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { r2Endpoint } from '../store/r2.server'
import { LAB, r2Key } from './mount-tool.server'
import type { MountTool } from './mount-tool.server'

const MAMBA = {
  version: '2.10.0-1',
  sha256: '73ffc9f5294c552c6abf3c647a014e3076a19e6dccd01286302e923a1cba9d1d',
}
const VERSION = '1.97'

export const s3fs: MountTool = {
  type: 'fuse',
  process: `^${LAB}/s3fs/bin/s3fs`,
  install: [
    `if ! ${LAB}/s3fs/bin/s3fs --version 2>/dev/null | grep -q "V${VERSION} "; then`,
    `  curl -fsSL --retry 3 -o ${LAB}/mamba https://github.com/mamba-org/micromamba-releases/releases/download/${MAMBA.version}/micromamba-linux-64`,
    `  echo "${MAMBA.sha256}  ${LAB}/mamba" | sha256sum -c --status && chmod 700 ${LAB}/mamba`,
    `  ${LAB}/mamba create -yq -r ${LAB}/conda -p ${LAB}/s3fs -f $staging/s3fs.lock >/dev/null`,
    `  rm -rf ${LAB}/mamba ${LAB}/conda`,
    'fi',
  ],
  files: { 's3fs.lock': () => readFileSync(resolve('src/machines/s3fs.lock'), 'utf8') },
  needsMarker: true,

  // 带会话令牌的钥匙只能从环境变量给
  settings(config, folder) {
    const key = r2Key(config, folder)
    return `AWS_ACCESS_KEY_ID=${key.accessKeyId}\nAWS_SECRET_ACCESS_KEY=${key.secretAccessKey}\nAWS_SESSION_TOKEN=${key.sessionToken}\n`
  },

  mount: (config, { id, prefix, at, write, alone }, owner) => [
    [
      `( set -a; . ${LAB}/${id}.conf; exec ${LAB}/s3fs/bin/s3fs ${config.bucket}:/${config.prefix}${prefix.replace(/\/$/, '')} ${at}`,
      `-o fsname=r2:${config.bucket}/${config.prefix}${prefix.replace(/\/$/, '')}`,
      `-o url=${r2Endpoint(config)} -o endpoint=auto -o use_path_request_style -o use_session_token`,
      // compat_dir：页面写进去的文件旁边没有目录标记，不加就看不见那些目录。
      // dbglevel=info：日志里有每个请求的方法、文件和时间，页面上要列出来。不含钥匙和签名（那要 curldbg 才会写）
      // nomixupload：R2 要求每段一样大，不加的话给大文件追加会报错
      `-o compat_dir -o nomixupload -o allow_other ${owner('-o uid=%u -o gid=%g')} -o logfile=${LAB}/${id}.log`,
      write ? (alone ? '-o dbglevel=info' : '-o stat_cache_expire=5') : '-o ro -o umask=0222 -o stat_cache_expire=1',
      '</dev/null >/dev/null 2>&1 )',
    ].join(' '),
    // 它先退到后台再去连，挂好要等一会儿
    `for i in $(seq 100); do grep -q " ${at} fuse " /proc/mounts && break; sleep 0.1; done`,
  ],

  forget: () => 'true',
  // 关文件、fsync 时就已经传完，没有排着队的
  flushed: () => 'exit 0',
  put: (config, id, name) =>
    `( . ${LAB}/${id}.conf; echo x | curl -sS --fail-with-body -T - --aws-sigv4 aws:amz:auto:s3 --user "$AWS_ACCESS_KEY_ID:$AWS_SECRET_ACCESS_KEY" -H "x-amz-security-token: $AWS_SESSION_TOKEN" ${r2Endpoint(config)}/${config.bucket}/${config.prefix}${name} )`,
}
