/**
 * 在本机真的跑一遍 Cloudflare Computer，不用大模型：三种执行方式看到同一批文件，停掉容器文件还在，
 * 容器能上网但碰不到这台电脑。要先开着 Docker，第一次要下载镜像。用法：pnpm live-cloudflare
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cloudflare } from '../src/providers/cloudflare.server'

const id = `live-${randomUUID()}`
const run = async (backend: Parameters<typeof cloudflare.exec>[1], source: string) => {
  const { stdout, stderr, exitCode, ms } = await cloudflare.exec(id, backend, source)
  console.log(`${backend}（${ms} 毫秒）退出码 ${exitCode}\n${[stdout, stderr].join('\n').trim()}\n`)
  return stdout
}

try {
  const files = cloudflare.files(id)
  await files.write('a.txt', '你好\n')
  assert.match(await run('worker-shell', 'cat a.txt; echo shell > b.txt'), /你好/)
  assert.match(
    await run('codemode', "import fs from 'node:fs/promises'; export default async () => { await fs.writeFile('/workspace/c.txt', 'js'); return fs.readdir('/workspace') }"),
    /b\.txt/,
  )
  assert.match(await run('container-shell', 'uname -s; cat b.txt c.txt; echo linux > d.txt'), /Linux\nshell\njs/)

  // 能上网
  assert.match(await run('container-shell', 'mkdir -p p && cd p && npm init -y > /dev/null && npm install ms > /dev/null 2>&1; node -p "require(\'ms\')(\'2 days\')"'), /172800000/)
  // 碰不到这台电脑和局域网。3301 是这个 Worker 自己，一定开着
  const closed = await run(
    'container-shell',
    'for host in host.docker.internal 192.168.5.2 172.17.0.1; do curl -s -m 4 -H "x-lab: 1" http://$host:3301/health && echo " 连上了 $host"; done; curl -s -m 4 http://example.com; true',
  )
  assert.doesNotMatch(closed, /连上了/)
  assert.match(closed, /不许访问/)

  await cloudflare.stopContainer(id)
  assert.equal((await cloudflare.state(id)).container, false)
  assert.equal(await files.read('d.txt'), 'linux\n')
  assert.match(await run('container-shell', 'cat d.txt; ls p/node_modules'), /linux\nms/)
  console.log('全部通过')
} finally {
  await cloudflare.erase(id)
}
process.exit(0)
