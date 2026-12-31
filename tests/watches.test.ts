import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from 'vitest'
import { openDatabase } from '../src/store/db.server'
import { difference, extract, visibleLines } from '../src/watches/extract.server'
import { checkUrl, fetchPage, isPublic } from '../src/watches/fetch.server'
import { watchService } from '../src/watches/watches.server'

const pick = { jsonPath: '', keyword: '' }

test('只去公网，本机、局域网、VPN 和绕弯写法都不去', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '100.64.0.1', '169.254.169.254', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::'])
    expect(isPublic(address), address).toBe(false)
  for (const address of ['1.1.1.1', '172.66.147.243', '2606:4700::1111']) expect(isPublic(address), address).toBe(true)
  for (const url of ['http://127.0.0.1:3300/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'file:///etc/passwd', 'ftp://a.com', 'https://a:b@example.com', '不是网址'])
    expect(() => checkUrl(url), url).toThrow()

  // 名字解析到本机的，连接那一刻拦下
  let hits = 0
  const server = http.createServer((_, response) => (hits++, response.end('x'))).listen(0, '127.0.0.1')
  await new Promise((ready) => server.once('listening', ready))
  await expect(fetchPage(`http://localhost:${(server.address() as AddressInfo).port}/`)).rejects.toThrow('公网')
  expect(hits).toBe(0)
  server.close()
})

test('网页只留看得见的字，能挑一项或几行', () => {
  const html = '<!doctype html><head><title>x</title></head><body><script>var a="<b>"</script><p>票价 <b>&yen;300</b></p><style>p{}</style><div>剩 2 张</div></body>'
  expect(visibleLines(html)).toEqual(['票价 ¥300', '剩 2 张'])
  const page = { type: 'text/html', text: html }
  expect(extract(page, { ...pick, keyword: '票价' })).toBe('票价 ¥300')
  expect(extract(page, { ...pick, keyword: '没有的' })).toBe('')
  expect(() => extract({ type: 'text/html', text: '<body><div id="root"></div></body>' }, pick)).toThrow('浏览器')
  const json = { type: 'application/json', text: '{"data":{"items":[{"price":300}]}}' }
  expect(extract(json, { ...pick, jsonPath: 'data.items[0].price' })).toBe('300')
  expect(() => extract(json, { ...pick, jsonPath: 'data.constructor' })).toThrow('没有')
  expect(difference('甲\n乙', '甲\n丙')).toEqual({ before: '乙', after: '丙' })
})

test('变了才提醒，连着三次查不成提醒一次，停了不查', async () => {
  let text = '300'
  let calls = 0
  const db = openDatabase(':memory:')
  const watches = watchService(db, async () => {
    calls++
    if (!text) throw new Error('网站回了 500')
    return { type: 'text/plain', text }
  })
  const { id } = await watches.create('t1', { title: '票价', url: 'https://example.com/', minutes: 5 })
  const due = () => db.prepare('UPDATE watches SET next_at = 0').run()
  const round = async () => (due(), await watches.tick())
  const now = () => watches.list('t1')[0]!

  await watches.tick()
  expect(calls).toBe(1)
  await round()
  expect(now()).toMatchObject({ checks: 2, changes: [] })
  text = '280'
  await round()
  expect(now().changes).toMatchObject([{ kind: 'changed', before: '300', after: '280', seen: false }])
  watches.seen(now().changes[0]!.id)

  text = ''
  for (let i = 0; i < 4; i++) await round()
  expect(now()).toMatchObject({ value: '280', error: '网站回了 500' })
  expect(now().changes.map((c) => [c.kind, c.seen])).toEqual([['failing', false], ['changed', true]])
  text = '280'
  await round()
  expect(now()).toMatchObject({ error: '' })
  expect(now().changes).toHaveLength(2)

  watches.pause(id, true)
  const before = calls
  due()
  await watches.tick()
  expect(calls).toBe(before)
  watches.removeThread('t1')
  expect(watches.list()).toEqual([])
})

test('第一次就查不到的不建，间隔太短的不建', async () => {
  const watches = watchService(openDatabase(':memory:'), async () => { throw new Error('网站回了 404') })
  const input = { title: 'x', url: 'https://example.com/', minutes: 5 }
  await expect(watches.create('t1', input)).rejects.toThrow('404')
  await expect(watches.create('t1', { ...input, minutes: 1 })).rejects.toThrow('间隔')
  expect(watches.list()).toEqual([])
})
