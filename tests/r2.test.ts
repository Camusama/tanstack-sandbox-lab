import { createHash } from 'node:crypto'
import { expect, test } from 'vitest'
import { r2Config, shortKey } from '../src/store/r2.server'

const config = { accountId: 'acct', bucket: 'b', accessKeyId: 'id', secretAccessKey: 'secret' }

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
