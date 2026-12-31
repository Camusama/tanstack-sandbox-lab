/**
 * Cloudflare R2，走它的 S3 接口。
 * 主钥匙只留在这个服务里；给机器的是用主钥匙签出来的短期钥匙，限定目录和读写权限。
 */
import { createHash, createHmac } from 'node:crypto'
import { AwsClient } from 'aws4fetch'

export interface R2Config {
  accountId: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  /** 所有东西都放在桶里的这个目录下，空着就是桶的最上层。测试用它和真数据隔开 */
  prefix: string
}

export const R2_ENV = ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY']

export function r2Config(env = process.env): R2Config {
  const missing = R2_ENV.filter((name) => !env[name]?.trim())
  if (missing.length) throw new Error(`.env 里还没填 ${missing.join('、')}`)
  const [accountId, bucket, accessKeyId, secretAccessKey] = R2_ENV.map((name) => env[name]!.trim())
  return {
    accountId: accountId!,
    bucket: bucket!,
    accessKeyId: accessKeyId!,
    secretAccessKey: secretAccessKey!,
    prefix: env.R2_PREFIX?.trim() ?? '',
  }
}

export const r2Endpoint = ({ accountId }: R2Config) => `https://${accountId}.r2.cloudflarestorage.com`

export interface ShortKey {
  accessKeyId: string
  secretAccessKey: string
  sessionToken: string
  expiresAt: number
}

/** 签一把只能动某个目录的短期钥匙。算法见 R2 文档 authenticate-r2-temp-credentials */
export function shortKey(
  config: R2Config,
  options: { prefix: string; write: boolean; seconds: number },
): ShortKey {
  const now = Math.floor(Date.now() / 1000)
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const body = [
    { alg: 'HS256', typ: 'JWT' },
    {
      sub: config.accountId,
      iss: config.accessKeyId,
      aud: new URL(r2Endpoint(config)).host,
      iat: now,
      exp: now + options.seconds,
      bucket: config.bucket,
      scope: options.write ? 'object-read-write' : 'object-read-only',
      paths: { prefixPaths: [config.prefix + options.prefix], objectPaths: [] },
    },
  ]
    .map(encode)
    .join('.')
  const jwt = `${body}.${createHmac('sha256', config.secretAccessKey).update(body).digest('base64url')}`
  return {
    accessKeyId: config.accessKeyId,
    secretAccessKey: createHash('sha256').update(jwt).digest('hex'),
    sessionToken: Buffer.from(`jwt/${jwt}`).toString('base64'),
    expiresAt: (now + options.seconds) * 1000,
  }
}

export interface StoredObject {
  body: Buffer
  etag: string
  updatedAt: number
}
export interface Listed {
  name: string
  size: number
  etag: string
  updatedAt: number
}

/** 固定存储用到的几个动作。名字都相对 prefix。测试里换成内存里的一份 */
export interface Bucket {
  get: (name: string) => Promise<StoredObject | null>
  /** ifMatch：只有还是那个版本才写；null：只有还不存在才写。对不上返回 false */
  put: (name: string, body: string | Uint8Array, ifMatch?: string | null) => Promise<boolean>
  list: (prefix: string) => Promise<Array<Listed>>
  copy: (from: string, to: string) => Promise<void>
  remove: (names: Array<string>) => Promise<void>
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const plain = (xml: string) =>
  xml.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, decimal, name) =>
    name ? (ENTITIES[name] ?? all) : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal)),
  )
const escaped = (text: string) =>
  text.replace(/[&<>"'\u0000-\u001f]/g, (char) => `&#${char.charCodeAt(0)};`)

export function r2Bucket(config: R2Config, key?: ShortKey): Bucket {
  const client = new AwsClient({
    accessKeyId: key?.accessKeyId ?? config.accessKeyId,
    secretAccessKey: key?.secretAccessKey ?? config.secretAccessKey,
    ...(key ? { sessionToken: key.sessionToken } : {}),
    service: 's3',
    region: 'auto',
    retries: 3,
  })
  const base = `${r2Endpoint(config)}/${config.bucket}`
  const path = (name: string) => (config.prefix + name).split('/').map(encodeURIComponent).join('/')

  /** 发一次请求，正文读完再返回。expected 里的状态码不算失败 */
  const send = async (what: string, url: string, init: RequestInit = {}, expected: Array<number> = []) => {
    const response = await client.fetch(url, { signal: AbortSignal.timeout(60_000), ...init })
    const body = Buffer.from(await response.arrayBuffer())
    if (!response.ok && !expected.includes(response.status)) {
      const code = /<Code>([^<]+)/.exec(body.toString())?.[1] ?? ''
      throw new Error(`R2 ${what}失败（${response.status} ${code}）`)
    }
    return { status: response.status, headers: response.headers, body }
  }

  return {
    async get(name) {
      const { status, headers, body } = await send('读取', `${base}/${path(name)}`, {}, [404])
      if (status === 404) return null
      return {
        body,
        etag: headers.get('etag') ?? '',
        updatedAt: Date.parse(headers.get('last-modified') ?? ''),
      }
    },

    async put(name, body, ifMatch) {
      const headers: Record<string, string> =
        ifMatch === undefined ? {} : ifMatch === null ? { 'if-none-match': '*' } : { 'if-match': ifMatch }
      const init = { method: 'PUT', body: Buffer.from(body as Uint8Array), headers }
      return (await send('写入', `${base}/${path(name)}`, init, [412])).status !== 412
    },

    async list(prefix) {
      const found: Array<Listed> = []
      let token = ''
      do {
        const query = new URLSearchParams({
          'list-type': '2',
          'encoding-type': 'url',
          prefix: config.prefix + prefix,
        })
        if (token) query.set('continuation-token', token)
        const xml = (await send('列目录', `${base}?${query}`)).body.toString()
        for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const field = (name: string) => plain(new RegExp(`<${name}>([^<]*)`).exec(item!)?.[1] ?? '')
          found.push({
            name: decodeURIComponent(field('Key').replace(/\+/g, ' ')).slice(config.prefix.length),
            size: Number(field('Size')),
            etag: field('ETag'),
            updatedAt: Date.parse(field('LastModified')),
          })
        }
        token = plain(/<NextContinuationToken>([^<]+)/.exec(xml)?.[1] ?? '')
      } while (token)
      return found
    },

    async copy(from, to) {
      const headers = { 'x-amz-copy-source': `/${config.bucket}/${path(from)}` }
      await send('复制', `${base}/${path(to)}`, { method: 'PUT', headers })
    },

    async remove(names) {
      for (let i = 0; i < names.length; i += 1000) {
        const items = names
          .slice(i, i + 1000)
          .map((name) => `<Object><Key>${escaped(config.prefix + name)}</Key></Object>`)
        const body = `<Delete><Quiet>true</Quiet>${items.join('')}</Delete>`
        const headers = { 'content-md5': createHash('md5').update(body).digest('base64') }
        const reply = (await send('删除', `${base}?delete=`, { method: 'POST', body, headers })).body.toString()
        // 整体回 200，个别没删掉的写在正文里
        const code = /<Error>[\s\S]*?<Code>([^<]+)/.exec(reply)?.[1]
        if (code) throw new Error(`R2 有文件没删掉（${code}）`)
      }
    },
  }
}

/** 一次最多同时做 40 个 */
export async function inBatches<T>(items: Array<T>, work: (item: T) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += 40) await Promise.all(items.slice(i, i + 40).map(work))
}
