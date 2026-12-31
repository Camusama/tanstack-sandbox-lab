import type { FileEntry } from './types'

const READ_LIMIT = 512 * 1024

/** 当文本打开。太大的、二进制的不开 */
export function asText(bytes: Uint8Array): string {
  if (bytes.length > READ_LIMIT)
    throw new Error(`文件有 ${Math.round(bytes.length / 1024)} KB，超过 512 KB，不能直接打开`)
  if (bytes.includes(0)) throw new Error('这是二进制文件，不能当文本打开')
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
}

/** 目录在前，再按名字排 */
export const inOrder = (entries: Array<FileEntry>): Array<FileEntry> =>
  entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
