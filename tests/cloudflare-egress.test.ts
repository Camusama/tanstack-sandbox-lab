import { expect, test } from 'vitest'
import { allowed } from '../cloudflare/src/allowed'

test('容器只能去带正常证书的 HTTPS 网站和 Debian 软件源', () => {
  for (const address of ['https://registry.npmjs.org/ms', 'https://github.com/a/b.git', 'http://deb.debian.org/debian/'])
    expect(allowed(address), address).toBe(true)
  for (const address of [
    'http://example.com/',
    'http://host.docker.internal:3300/',
    'https://host.docker.internal:3425/',
    'https://localhost/',
    'https://127.0.0.1/',
    'https://2130706433/',
    'https://[::1]/',
    'https://example.com:8443/',
    'http://deb.debian.org:8080/',
  ])
    expect(allowed(address), address).toBe(false)
})
