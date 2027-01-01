import { HOME_DIR, WORKSPACE } from '../lib/types'

/**
 * 把模型或页面给的路径统一成 /workspace/…。
 * 认相对路径、/workspace 路径，以及这家机器上的真实路径（命令输出里会出现）。
 */
export function workspacePath(input: string, root: string = WORKSPACE): string {
  let path = input.trim() || '.'
  if (root === HOME_DIR) path = path.replace(/^~(?=\/|$)/, root)
  if (path === root || path.startsWith(`${root}/`)) path = WORKSPACE + path.slice(root.length)
  if (!path.startsWith('/')) path = `${WORKSPACE}/${path}`
  const parts: Array<string> = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  const clean = `/${parts.join('/')}`
  if (clean !== WORKSPACE && !clean.startsWith(`${WORKSPACE}/`))
    throw new Error(`只能读写 ${WORKSPACE} 里的文件：${input}`)
  return clean
}
