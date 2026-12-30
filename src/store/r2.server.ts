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
}

export function r2Config(env = process.env): R2Config {
  const names = ['R2_ACCOUNT_ID', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const
  const missing = names.filter((name) => !env[name]?.trim())
  if (missing.length) throw new Error(`.env 里还没填 ${missing.join('、')}`)
  const [accountId, bucket, accessKeyId, secretAccessKey] = names.map((name) => env[name]!.trim())
  return {
    accountId: accountId!,
    bucket: bucket!,
    accessKeyId: accessKeyId!,
    secretAccessKey: secretAccessKey!,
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
      paths: { prefixPaths: [options.prefix], objectPaths: [] },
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

export interface R2Object {
  body: Buffer
  etag: string
  updatedAt: number
}

export function r2Bucket(config: R2Config, key: Partial<ShortKey> = {}) {
  const client = new AwsClient({
    accessKeyId: key.accessKeyId ?? config.accessKeyId,
    secretAccessKey: key.secretAccessKey ?? config.secretAccessKey,
    ...(key.sessionToken ? { sessionToken: key.sessionToken } : {}),
    service: 's3',
    region: 'auto',
    retries: 3,
  })
  const base = `${r2Endpoint(config)}/${config.bucket}`
  const at = (name: string) => `${base}/${name.split('/').map(encodeURIComponent).join('/')}`
  const send = (url: string, init: RequestInit = {}) =>
    client.fetch(url, { signal: AbortSignal.timeout(60_000), ...init })
  const fail = async (what: string, response: Response): Promise<never> => {
    const code = /<Code>([^<]+)/.exec(await response.text())?.[1] ?? ''
    throw new Error(`R2 ${what}失败（${response.status} ${code}）`)
  }

  return {
    async get(name: string): Promise<R2Object | null> {
      const response = await send(at(name))
      if (response.status === 404) {
        await response.body?.cancel()
        return null
      }
      if (!response.ok) return fail('读取', response)
      return {
        body: Buffer.from(await response.arrayBuffer()),
        etag: response.headers.get('etag') ?? '',
        updatedAt: Date.parse(response.headers.get('last-modified') ?? ''),
      }
    },

    /** ifMatch：只有还是那个版本才写；null：只有还不存在才写。对不上返回 false */
    async put(name: string, body: string | Uint8Array, ifMatch?: string | null): Promise<boolean> {
      const response = await send(at(name), {
        method: 'PUT',
        body: Buffer.from(body as Uint8Array),
        headers:
          ifMatch === undefined ? {} : ifMatch === null ? { 'if-none-match': '*' } : { 'if-match': ifMatch },
      })
      if (response.status === 412) {
        await response.body?.cancel()
        return false
      }
      if (!response.ok) return fail('写入', response)
      await response.body?.cancel()
      return true
    },

    async remove(name: string) {
      const response = await send(at(name), { method: 'DELETE' })
      if (!response.ok) return fail('删除', response)
      await response.body?.cancel()
    },

    async list(prefix: string): Promise<Array<{ name: string; size: number }>> {
      const found: Array<{ name: string; size: number }> = []
      let token = ''
      do {
        const query = new URLSearchParams({ 'list-type': '2', 'encoding-type': 'url', prefix })
        if (token) query.set('continuation-token', token)
        const response = await send(`${base}?${query}`)
        if (!response.ok) return fail('列目录', response)
        const xml = await response.text()
        for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g))
          found.push({
            name: decodeURIComponent(/<Key>([^<]*)/.exec(item!)![1]!.replace(/\+/g, ' ')),
            size: Number(/<Size>(\d+)/.exec(item!)![1]),
          })
        token = /<NextContinuationToken>([^<]+)/.exec(xml)?.[1] ?? ''
      } while (token)
      return found
    },
  }
}

export type R2Bucket = ReturnType<typeof r2Bucket>
