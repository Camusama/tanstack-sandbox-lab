import { createHash } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import { r2Bucket, r2Config, shortKey } from '../src/store/r2.server'

const config = { accountId: 'acct', bucket: 'b', accessKeyId: 'id', secretAccessKey: 'secret', prefix: '' }

test('短期钥匙限定桶、目录、权限和时间，不带主钥匙', () => {
  const key = shortKey(config, { prefix: 'profile/', write: false, seconds: 60 })
  const token = Buffer.from(key.sessionToken, 'base64').toString()
  expect(token.startsWith('jwt/')).toBe(true)
  const jwt = token.slice(4)
  expect(key.secretAccessKey).toBe(createHash('sha256').update(jwt).digest('hex'))
  const claims = JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString())
  expect(claims).toMatchObject({
    bucket: 'b',
    scope: 'object-read-only',
    paths: { prefixPaths: ['profile/'], objectPaths: [] },
  })
  expect(claims.exp - claims.iat).toBe(60)
  expect(JSON.stringify(key) + token).not.toContain('"secret"')
})

test('没填全时说清楚缺哪几个', () => {
  expect(() => r2Config({ R2_BUCKET: 'b' } as unknown as NodeJS.ProcessEnv)).toThrow('R2_ACCESS_KEY_ID')
})

afterEach(() => vi.unstubAllGlobals())

test('列目录时怪名字原样还原，目录前缀去掉', async () => {
  const keys = ['p/it&apos;s+%25%E4%BD%A0', 'p/a&amp;b&#10;c']
  const xml = keys.map((key) => `<Contents><Key>${key}</Key><Size>3</Size><ETag>&quot;e&quot;</ETag></Contents>`)
  vi.stubGlobal('fetch', async () => new Response(`<R>${xml.join('')}</R>`))
  const found = await r2Bucket({ ...config, prefix: 'p/' }).list('')
  expect(found.map(({ name, etag }) => [name, etag])).toEqual([["it's %你", '"e"'], ['a&b\nc', '"e"']])
})
