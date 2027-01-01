import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { localPreview } from '../src/providers/preview-proxy.server'

const upstream = http.createServer((request, response) =>
  response.end(JSON.stringify({ url: request.url, auth: request.headers.authorization })),
)
let target = ''
beforeAll(async () => {
  await new Promise<void>((ready) => upstream.listen(0, '127.0.0.1', ready))
  target = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/base`
})
afterAll(() => void upstream.close())

test('带上令牌转发，路径和参数不变', async () => {
  const url = await localPreview(target, { authorization: 'Bearer x' })
  expect(await (await fetch(`${url}/a?b=1`)).json()).toEqual({
    url: '/base/a?b=1',
    auth: 'Bearer x',
  })
})

test('同一个目标再取一次，网址不变，令牌用新的', async () => {
  const first = await localPreview(target, { authorization: 'Bearer old' })
  const second = await localPreview(target, { authorization: 'Bearer new' })
  expect(second).toBe(first)
  expect(await (await fetch(second)).json()).toMatchObject({ auth: 'Bearer new' })
})

test('用别的域名借道的请求拒掉', async () => {
  const { port } = new URL(await localPreview(target, {}))
  const status = await new Promise((done) =>
    http.get({ host: '127.0.0.1', port, headers: { host: 'evil.example' } }, (r) => {
      r.resume()
      done(r.statusCode)
    }),
  )
  expect(status).toBe(403)
})

test('浏览器走了，到机器的那条连接也跟着断，不然机器一直睡不着', async () => {
  let closed = () => {}
  const gone = new Promise<void>((done) => (closed = done))
  const live = http.createServer((_, response) => {
    response.write('data: 1\n\n')
    response.on('close', closed)
  })
  await new Promise<void>((ready) => live.listen(0, '127.0.0.1', ready))
  const url = await localPreview(`http://127.0.0.1:${(live.address() as AddressInfo).port}`, {})
  const leave = new AbortController()
  const page = await fetch(url, { signal: leave.signal })
  await page.body!.getReader().read()
  leave.abort()
  await gone
  live.close()
}, 3000)
