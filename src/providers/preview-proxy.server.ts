/**
 * 预览网址。两家的机器端口都不对外公开，要带请求头才进得去，浏览器自己加不了这个头。
 * 这里在本机开一个小转发替浏览器带上，令牌不离开这个进程。
 * 所以预览网址只有这台电脑打得开，服务重启后要重新拿。
 */
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { pipeline } from 'node:stream'

const running = new Map<string, { url: string; headers: Record<string, string> }>()

export async function localPreview(target: string, headers: Record<string, string>): Promise<string> {
  const known = running.get(target)
  if (known) {
    known.headers = headers
    return known.url
  }
  const { protocol, hostname, port, host, pathname } = new URL(target)
  const client = protocol === 'https:' ? https : http
  const entry = { url: '', headers }

  const forward = (request: http.IncomingMessage) =>
    client.request({
      hostname,
      port,
      method: request.method,
      path: pathname.replace(/\/$/, '') + request.url,
      headers: { ...request.headers, ...entry.headers, host },
    })
  // 别的网站可以把自己的域名解析到 127.0.0.1 来借道，所以只认本机地址
  const local = (request: http.IncomingMessage) => request.headers.host === new URL(entry.url).host

  const server = http.createServer((request, response) => {
    if (!local(request)) return void response.writeHead(403).end()
    const upstream = forward(request)
    upstream.on('response', (reply) => {
      response.writeHead(reply.statusCode ?? 502, reply.headers)
      pipeline(reply, response, () => {})
    })
    upstream.on('error', () => {
      if (!response.headersSent)
        response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('机器没有回应')
    })
    // 浏览器走了就断开机器那头：连接开着，机器睡不着，一直计费
    response.on('close', () => {
      if (!response.writableFinished) upstream.destroy()
    })
    request.pipe(upstream)
  })
  server.on('upgrade', (request, socket, head) => {
    if (!local(request)) return void socket.destroy()
    const upstream = forward(request)
    upstream.on('upgrade', (reply, remote, rest) => {
      const lines = Object.entries(reply.headers).map(([name, value]) => `${name}: ${String(value)}`)
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join('\r\n')}\r\n\r\n`)
      remote.write(head)
      socket.write(rest)
      remote.pipe(socket).pipe(remote)
      remote.on('error', () => socket.destroy())
      remote.on('close', () => socket.destroy())
      socket.on('close', () => remote.destroy())
    })
    upstream.on('response', () => socket.destroy())
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
    upstream.end()
  })
  await new Promise<void>((ready, fail) => {
    server.once('error', fail).listen(0, '127.0.0.1', ready)
  })
  server.unref()
  entry.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  running.set(target, entry)
  return entry.url
}
