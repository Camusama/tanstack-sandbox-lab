/**
 * 把固定存储接到机器上：在 /store 挂一块只读的内存盘，里面是两个文件的当前内容。
 *
 * 每次跑命令前都核对一遍，内容旧了、盘没了（机器重启过）或被动过，就重新挂。
 * 机器里的 root 能把自己这块盘改成可写，但改的只是它手里的拷贝：
 * 它没有正本的地址和凭证，改不回去，下一条命令之前还会被换掉。
 */
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { randomUUID } from 'node:crypto'
import { STORE_FILES, STORE_MOUNT } from '../lib/types'
import type { StoreFile, StoreProof } from '../lib/types'
import type { FixedStore } from '../store/fixed-store.server'

/** 只看最上面那块盘，挂载选项的第一项是 ro 才算只读 */
const READ_ONLY = `awk '$2=="${STORE_MOUNT}"{o=$4} END{exit !(o ~ /^ro(,|$)/)}' /proc/mounts`

const verify = (files: Array<StoreFile>) =>
  [
    READ_ONLY,
    `[ "$(ls -A ${STORE_MOUNT} | wc -l)" -eq ${files.length} ]`,
    `printf '%s\\n' ${files.map((f) => `'${f.version}  ${STORE_MOUNT}/${f.name}'`).join(' ')} | sha256sum -c --status`,
  ].join(' && ')

const attaching = new Map<string, Promise<void>>()

/** 同一台机器同时只挂一次，后来的排在后面再核对 */
export function attachStore(handle: SandboxHandle, store: FixedStore): Promise<void> {
  const previous = attaching.get(handle.id) ?? Promise.resolve()
  const work = previous.catch(() => undefined).then(() => attach(handle, store))
  attaching.set(handle.id, work)
  const forget = () => {
    if (attaching.get(handle.id) === work) attaching.delete(handle.id)
  }
  work.then(forget, forget)
  return work
}

async function attach(handle: SandboxHandle, store: FixedStore): Promise<void> {
  const files = await store.list()
  if ((await handle.process.exec(verify(files))).exitCode === 0) return

  const staging = `/tmp/store-${randomUUID()}`
  await handle.fs.mkdir(staging)
  for (const file of files) await handle.fs.write(`${staging}/${file.name}`, file.content)
  const mount = [
    'set -e',
    `while umount -l ${STORE_MOUNT} 2>/dev/null; do :; done`,
    `mkdir -p ${STORE_MOUNT}`,
    `mount -t tmpfs -o size=1m,mode=755 tmpfs ${STORE_MOUNT}`,
    ...files.map((f) => `install -m 444 ${staging}/${f.name} ${STORE_MOUNT}/${f.name}`),
    `mount -o remount,ro ${STORE_MOUNT}`,
    `rm -rf ${staging}`,
  ].join('\n')
  const result = await handle.process.exec(`sudo -n sh -c "${mount}" && ${verify(files)}`)
  if (result.exitCode !== 0)
    throw new Error(`固定存储没接到机器上：${(result.stderr || result.stdout).trim().slice(-300)}`)
}

/** 在机器里真的读一遍、写一遍。写用 root，普通用户写不进只说明权限，不说明盘是只读的。 */
export async function proveStore(handle: SandboxHandle, store: FixedStore): Promise<StoreProof> {
  await attachStore(handle, store)
  const files: StoreProof['files'] = []
  for (const name of STORE_FILES) {
    const path = `${STORE_MOUNT}/${name}`
    const { version } = await store.read(name)
    const read = await handle.process.exec(`sha256sum < ${path}`)
    const write = await handle.process.exec(`sudo -n sh -c 'printf x >> ${path}' 2>&1`)
    files.push({
      name,
      readable: read.stdout.startsWith(version),
      writable: write.exitCode === 0,
      refusal: write.stdout.trim(),
    })
  }
  return { files }
}
