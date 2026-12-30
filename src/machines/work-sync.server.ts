/**
 * 工作文件在机器和固定存储之间怎么走。
 * 存和恢复都由这个服务发起：机器不知道固定存储在哪，也没有它的凭证。
 */
import { randomUUID } from 'node:crypto'
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import {
  WORK_COUNT_LIMIT,
  WORK_FILE_LIMIT,
  WORK_IGNORED,
  WORK_TOTAL_LIMIT,
  WORKSPACE,
} from '../lib/types'
import type { ProviderId, WorkFile, WorkSave } from '../lib/types'
import { sha256 } from '../store/work-store.server'
import type { WorkStore } from '../store/work-store.server'

const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`
const MB = 1024 * 1024

async function run(handle: SandboxHandle, command: string): Promise<string> {
  const result = await handle.process.exec(command, { cwd: WORKSPACE })
  if (result.exitCode !== 0)
    throw new Error(result.stderr.trim().slice(-300) || `退出码 ${result.exitCode}`)
  return result.stdout
}

/** 工作区现在有哪些文件。名字和校验值都走 base64，怪名字不会在路上变样 */
async function scan(handle: SandboxHandle): Promise<Pick<WorkSave, 'files' | 'skipped'>> {
  const ignored = WORK_IGNORED.map((name) => `-name ${name}`).join(' -o ')
  const find = `find . \\( ${ignored} \\) -prune -o`
  const output = await run(
    handle,
    [
      `${find} ! -type d -printf '%y %m %s %p\\0' | base64 -w0; echo`,
      `${find} -type f -size -${WORK_FILE_LIMIT + 1}c -print0 | xargs -0 -r sha256sum -z 2>/dev/null | base64 -w0; echo`,
      'echo END',
    ].join('\n'),
  )
  const [listing, sums, end] = output.split('\n')
  if (end !== 'END') throw new Error('工作区没有读完整')
  const records = (text: string) => Buffer.from(text, 'base64').toString('utf8').split('\0').filter(Boolean)
  const hashes = new Map(records(sums!).map((line) => [line.slice(66), line.slice(0, 64)]))

  const files: Array<WorkFile> = []
  const skipped: WorkSave['skipped'] = []
  let total = 0
  const rows = records(listing!)
    .map((line) => /^(\S) (\d+) (\d+) ([\s\S]+)$/.exec(line)!)
    .sort((a, b) => (a[4]! < b[4]! ? -1 : 1))
  for (const [, type, mode, bytes, raw] of rows) {
    const path = raw!.replace(/^\.\//, '')
    const size = Number(bytes)
    const hash = hashes.get(raw!)
    const reason =
      type !== 'f'
        ? '不是普通文件'
        : size > WORK_FILE_LIMIT
          ? `超过 ${WORK_FILE_LIMIT / MB} MB`
          : files.length >= WORK_COUNT_LIMIT
            ? `文件超过 ${WORK_COUNT_LIMIT} 个`
            : total + size > WORK_TOTAL_LIMIT
              ? `合计超过 ${WORK_TOTAL_LIMIT / MB} MB`
              : hash
                ? ''
                : '读不了'
    if (reason) skipped.push({ path, reason })
    else {
      total += size
      files.push({ path, size, mode: mode!, hash: hash! })
    }
  }
  return { files, skipped }
}

/** 一次命令既不能太长也不能吐太多 */
function batches<T>(items: Array<T>, weigh: (item: T) => { bytes: number; chars: number }) {
  const groups: Array<Array<T>> = []
  let bytes = Infinity
  let chars = 0
  for (const item of items) {
    const weight = weigh(item)
    if (bytes + weight.bytes > 2 * MB || chars + weight.chars > 4000) {
      groups.push([])
      bytes = 0
      chars = 0
    }
    groups.at(-1)!.push(item)
    bytes += weight.bytes
    chars += weight.chars
  }
  return groups
}

/** 把工作区存进固定存储，只搬变过的文件。没有变化返回 false */
export async function saveWork(
  handle: SandboxHandle,
  work: WorkStore,
  threadId: string,
  provider: ProviderId,
  during: boolean,
): Promise<boolean> {
  const { files, skipped } = await scan(handle)
  const contents = new Map<string, Uint8Array>()
  const wanted = files.filter((file) => !work.has(threadId, file.hash))
  const gone = new Set<WorkFile>()
  for (const group of batches(wanted, (f) => ({ bytes: f.size, chars: f.path.length + 5 }))) {
    const names = group.map((file) => quote(`./${file.path}`)).join(' ')
    const output = await run(handle, `for f in ${names}; do base64 -w0 < "$f"; echo; done`)
    const lines = output.split('\n')
    group.forEach((file, index) => {
      const bytes = Buffer.from(lines[index] ?? '', 'base64')
      // 列完之后又被改了：以真正读到的为准；已经没了就不算它
      if (bytes.length === 0 && file.size > 0) return gone.add(file)
      file.hash = sha256(bytes)
      file.size = bytes.length
      contents.set(file.hash, bytes)
    })
  }
  return work.commit(
    threadId,
    { provider, sandboxId: handle.id, files: files.filter((f) => !gone.has(f)), skipped },
    contents,
    during,
  )
}

/** 把存好的一份放进新机器，放完读回来核对 */
export async function restoreWork(
  handle: SandboxHandle,
  work: WorkStore,
  threadId: string,
  save: WorkSave,
): Promise<void> {
  const payload = `/tmp/work-${randomUUID()}`
  for (const group of batches(save.files, (file) => ({ bytes: file.size, chars: 0 }))) {
    const lines: Array<string> = []
    for (const { path, mode, hash } of group) {
      const content = await work.read(threadId, hash)
      lines.push(`${mode} ${Buffer.from(`./${path}`).toString('base64')} ${content.toString('base64')}\n`)
    }
    await handle.fs.write(payload, lines.join(''))
    await run(
      handle,
      [
        'set -e',
        'while read -r mode name content; do',
        '  f=$(printf %s "$name" | base64 -d)',
        '  mkdir -p "$(dirname "$f")"',
        '  printf %s "$content" | base64 -d > "$f"',
        '  chmod "$mode" "$f"',
        `done < ${payload}`,
        // Sprites 写进去的文件属于 root，/tmp 里只有 root 删得掉
        `rm -f ${payload} 2>/dev/null || sudo -n rm -f ${payload}`,
      ].join('\n'),
    )
  }
  const placed = new Map((await scan(handle)).files.map((file) => [file.path, file.hash]))
  const wrong = save.files.filter((file) => placed.get(file.path) !== file.hash)
  if (wrong.length)
    throw new Error(`从固定存储恢复后对不上：${wrong.slice(0, 3).map((f) => f.path).join('、')}`)
}
