/** 在沙箱里跑命令的几个小工具，哪家的机器都一样用。只依赖 @tanstack/ai-sandbox */
import { randomUUID } from 'node:crypto'
import type { SandboxHandle } from '@tanstack/ai-sandbox'

export const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`

/** 跑完拿回输出；没跑成就报错，带上机器说的最后几句 */
export async function exec(
  handle: Pick<SandboxHandle, 'process'>,
  command: string,
  options: Parameters<SandboxHandle['process']['exec']>[1] = { cwd: '/' },
): Promise<string> {
  const { exitCode, stdout, stderr } = await handle.process.exec(command, options)
  if (exitCode !== 0) throw new Error((stderr.trim() || stdout.trim() || `退出码 ${exitCode}`).slice(-400))
  return stdout.trim()
}

/** 用 root 跑一段 bash，到时间就停掉 */
export const execAsRoot = (handle: Pick<SandboxHandle, 'process'>, script: string, seconds = 60) =>
  exec(handle, `sudo -n timeout -k 5 ${seconds} bash -c ${quote(script)}`)

/**
 * 把几个文件放进机器里一个新的临时目录，返回它的位置。别的用户看不到，用完由调用的人删。
 * 带钥匙的内容都这样送进去，不出现在命令行上。这个目录的主人就是机器平时用的那个用户。
 */
export async function stage(handle: SandboxHandle, files: Record<string, string>): Promise<string> {
  const folder = `/tmp/lab-${randomUUID()}`
  await handle.process.exec(`mkdir -m 700 ${folder}`, { cwd: '/' })
  for (const [name, body] of Object.entries(files)) await handle.fs.write(`${folder}/${name}`, body)
  return folder
}
