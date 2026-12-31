/**
 * 定时检查用的取网页。它跑在主人的电脑上，网址又可能是 agent 填的，
 * 所以只许去公网：本机、家里局域网、VPN 里的地址一律不去，每次跳转、每次解析域名都重新核对。
 */
import { lookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import type { LookupFunction } from 'node:net'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'

const SIZE_LIMIT = 2 * 1024 * 1024
const TIMEOUT_MS = 20_000
const MAX_REDIRECTS = 5

const inside = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const)
  inside.addSubnet(net, bits, 'ipv4')
const publicV6 = new BlockList()
publicV6.addSubnet('2000::', 3, 'ipv6')
// 里面包着 IPv4 地址的两段，可以绕到内网
const wrappedV4 = new BlockList()
wrappedV4.addSubnet('2002::', 16, 'ipv6')
wrappedV4.addSubnet('2001::', 32, 'ipv6')

export function isPublic(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !inside.check(address, 'ipv4')
  return family === 6 && publicV6.check(address, 'ipv6') && !wrappedV4.check(address, 'ipv6')
}

const refuse = () => new Error('只能查公网上的网址，本机和局域网的不行')

/** 连接时用的就是这里核对过的地址，域名不能前后解析成两个 */
const publicOnly: LookupFunction = (hostname, options, done) =>
  lookup(hostname, { ...options, all: true }, (error, found) => {
    if (error) return done(new Error(`找不到 ${hostname}`), '', 0)
    if (!found.length || !found.every(({ address }) => isPublic(address))) return done(refuse(), '', 0)
    if (options.all) return done(null, found as never)
    done(null, found[0]!.address, found[0]!.family)
  })

export function checkUrl(text: string): URL {
  const url = URL.canParse(text) ? new URL(text) : null
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error('网址要以 http:// 或 https:// 开头')
  if (url.username || url.password) throw new Error('网址里不要带账号密码')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) && !isPublic(host)) throw refuse()
  return url
}

export interface Page {
  type: string
  text: string
}

interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  body: Buffer
}

function request(url: URL, signal: AbortSignal): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http
    const headers = {
      'user-agent': 'Mozilla/5.0 (compatible; page-watch/1.0)',
      accept: 'text/html,application/json;q=0.9,text/*;q=0.8,*/*;q=0.5',
      'accept-encoding': 'gzip, deflate, br',
    }
    const call = client.get(url, { lookup: publicOnly, headers, signal, agent: false }, (response) => {
      const chunks: Array<Buffer> = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > SIZE_LIMIT) return void call.destroy(new Error('页面超过 2 MB，太大了'))
        chunks.push(chunk)
      })
      response.on('end', () =>
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }),
      )
      response.on('error', reject)
    })
    call.on('error', reject)
  })
}

function unpack({ headers, body }: Reply): Buffer {
  const limit = { maxOutputLength: SIZE_LIMIT }
  switch (headers['content-encoding']) {
    case 'gzip':
      return gunzipSync(body, limit)
    case 'deflate':
      return inflateSync(body, limit)
    case 'br':
      return brotliDecompressSync(body, limit)
    default:
      return body
  }
}

export async function fetchPage(address: string): Promise<Page> {
  let url = checkUrl(address)
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const reply = await request(url, signal).catch((error: Error) => {
      throw signal.aborted ? new Error('20 秒没有回应') : error
    })
    if (reply.status >= 300 && reply.status < 400 && reply.headers.location) {
      url = checkUrl(new URL(reply.headers.location, url).href)
      continue
    }
    if (reply.status !== 200) throw new Error(`网站回了 ${reply.status}`)
    const type = reply.headers['content-type'] ?? ''
    if (type && !/^text\/|json|xml|javascript/i.test(type)) throw new Error(`不是文字内容（${type}）`)
    const body = unpack(reply)
    const charset = /charset=["']?([\w-]+)/i.exec(`${type} ${body.subarray(0, 2048).toString('latin1')}`)?.[1]
    let decoder = new TextDecoder()
    try {
      if (charset) decoder = new TextDecoder(charset)
    } catch {
      // 写了个不认识的编码，按 UTF-8 读
    }
    return { type, text: decoder.decode(body) }
  }
  throw new Error('跳转太多次')
}
