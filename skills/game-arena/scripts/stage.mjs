#!/usr/bin/env node
/** 开展厅：在后台起网页服务，然后退出。已经开着就直接用。退出码：0 好了，2 端口被别的服务占着，4 起不来 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, openSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { answer, LIVE, ROOT } from './lib/site.mjs'

const port = Number(process.argv.find((arg) => /^\d+$/.test(arg)) ?? 8080)
const self = fileURLToPath(import.meta.url)
/** 目录名里有内容的摘要，所以路径一样就是同一版 */
const mark = encodeURIComponent(self)

if (process.argv.includes('--serve')) {
  const gallery = readFileSync(new URL('../assets/gallery.html', import.meta.url))
  createServer((request, response) => {
    const [status, headers, body] = answer(new URL(request.url, 'http://x').pathname, gallery)
    response.writeHead(status, { ...headers, 'x-game-arena': mark, 'x-game-arena-pid': process.pid }).end(body)
  }).listen(port, '0.0.0.0')
} else {
  const peek = async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) })
      await response.arrayBuffer()
      return { mark: response.headers.get('x-game-arena'), pid: Number(response.headers.get('x-game-arena-pid')) }
    } catch {
      return null
    }
  }
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const found = await peek()
  if (found && !found.mark) {
    console.error(`${port} 端口上已经有别的服务，先停掉它`)
    process.exit(2)
  }
  if (found && found.mark !== mark) {
    process.kill(found.pid)
    await pause(500)
  }
  if (found?.mark !== mark) {
    mkdirSync(ROOT, { recursive: true })
    mkdirSync(LIVE, { recursive: true })
    const log = openSync(`${LIVE}/stage.log`, 'a')
    spawn(process.execPath, [self, '--serve', String(port)], { detached: true, stdio: ['ignore', log, log] }).unref()
    for (let i = 0; i < 40 && (await peek())?.mark !== mark; i++) await pause(250)
    if ((await peek())?.mark !== mark) {
      console.error(`展厅没起来，看 ${LIVE}/stage.log`)
      process.exit(4)
    }
  }
  console.log(JSON.stringify({ port, message: `展厅开在 ${port} 端口` }))
}
