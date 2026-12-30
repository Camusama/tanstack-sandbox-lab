/**
 * 逐家真实跑一遍机器层，会开真机器，跑完就删。
 * 用法：pnpm live            两家都跑
 *       pnpm live e2b        只跑一家
 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import type { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROVIDER_IDS } from '../src/lib/types'
import type { ProviderId, StoreFileName } from '../src/lib/types'
import { runCommand, startService } from '../src/machines/commands.server'
import { MachineLost, machineService, workspaceFiles } from '../src/machines/machines.server'
import { providerInfo } from '../src/machines/providers.server'
import { attachStore, proveStore } from '../src/machines/store-mount.server'
import { openDatabase } from '../src/store/db.server'
import { fixedStore } from '../src/store/fixed-store.server'
import { workStore } from '../src/store/work-store.server'

const PORT = 8080
const wanted = process.argv.slice(2)
const targets = PROVIDER_IDS.filter((id) => !wanted.length || wanted.includes(id))
if (!targets.length) throw new Error(`没有这一家：${wanted.join(' ')}`)

function expect(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(what)
}

async function check(provider: ProviderId, db: DatabaseSync) {
  const dir = await mkdtemp(join(tmpdir(), 'lab-store-'))
  const work = workStore(join(dir, 'work'))
  const machines = machineService(db, work)
  const threadId = `live-${randomUUID()}`
  const log = (text: string) => console.log(`${providerInfo(provider).label} ${text}`)
  const step = async <T>(name: string, work: () => Promise<T>): Promise<T> => {
    const started = Date.now()
    try {
      const value = await work()
      log(`✓ ${name}（${((Date.now() - started) / 1000).toFixed(1)} 秒）`)
      return value
    } catch (error) {
      log(`✗ ${name}`)
      throw error
    }
  }

  try {
    const handle = await step('开机', () => machines.open(threadId, provider))
    const files = workspaceFiles(handle, provider)

    await step('文件增删改查', async () => {
      await files.write('a/你好.txt', '第一行\n')
      expect((await files.read('a/你好.txt')) === '第一行\n', '读回来的内容不对')
      await files.write('a/你好.txt', '改过了')
      await files.rename('a/你好.txt', 'a/b.txt')
      expect((await files.read('a/b.txt')) === '改过了', '改名后内容不对')
      expect((await files.list('.')).some((f) => f.name === 'a' && f.type === 'dir'), '目录里没看到 a')
      await files.remove('a')
      expect(!(await files.list('.')).some((f) => f.name === 'a'), 'a 没删掉')
    })

    await step('命令：输出、退出码、时限', async () => {
      const both = await runCommand(handle, `pwd; echo "it's 错误" >&2; exit 3`)
      expect(both.exitCode === 3, `退出码是 ${both.exitCode}`)
      expect(both.stdout.trim().endsWith('/workspace'), `目录是 ${both.stdout}`)
      expect(both.stderr.includes("it's 错误"), `stderr 是 ${both.stderr}`)
      const slow = await runCommand(handle, 'sleep 30', { timeoutS: 2 })
      expect(slow.timedOut && slow.ms < 15_000, `超时没生效：${JSON.stringify(slow)}`)
    })

    await step('再取一次还是同一台，文件还在', async () => {
      await files.write('keep.txt', 'v1')
      const again = await machineService(db, work).open(threadId, provider)
      expect(again.id === handle.id, `换成了 ${again.id}`)
      expect((await workspaceFiles(again, provider).read('keep.txt')) === 'v1', '文件丢了')
    })

    await step('起服务，打开预览网址', async () => {
      await files.write('index.html', 'hello from lab')
      const service = await startService(
        handle,
        `python3 -m http.server ${PORT} --bind 0.0.0.0 || npx -y serve -l ${PORT}`,
        PORT,
      )
      expect(service.ready, `服务没起来：${service.log}`)
      const url = await machines.preview(handle, provider, PORT)
      let last = ''
      for (let i = 0; i < 20; i++) {
        last = await fetch(url).then(
          async (r) => `${r.status} ${(await r.text()).slice(0, 200)}`,
          (error: Error) => String(error.cause ?? error),
        )
        if (last.includes('hello from lab')) return
        await new Promise((done) => setTimeout(done, 2000))
      }
      throw new Error(`${new URL(url).hostname} 打不开：${last}`)
    })

    await step('固定存储：读得到、root 也写不进、改了能更新', async () => {
      const store = fixedStore(dir)
      const save = async (name: StoreFileName, text: string) =>
        store.save(name, text, (await store.read(name)).version)
      const proven = async (when: string) => {
        for (const file of (await proveStore(handle, store)).files)
          expect(file.readable && !file.writable, `${when}：${JSON.stringify(file)}`)
      }
      await save('Personal.md', `说话简短。'"$HOME\n`)
      await proven('第一次')
      await save('Memory.md', '记住：蓝色')
      await proven('页面上改过以后')

      // 机器里的 root 把自己那块盘强行改成可写：正本不动，下一次核对就换回来
      const forced = await runCommand(
        handle,
        `sudo -n sh -c 'mount -o remount,rw /store && echo 黑的 > /store/Memory.md && touch /store/多的'`,
      )
      expect(forced.exitCode === 0, `没能模拟篡改：${forced.stderr}`)
      expect((await store.read('Memory.md')).content === '记住：蓝色', '正本被改了')
      await attachStore(handle, store)
      const after = await runCommand(handle, 'ls -A /store; cat /store/Memory.md')
      expect(after.stdout === 'Memory.md\nPersonal.md\n记住：蓝色', `没换回来：${after.stdout}`)
      await proven('篡改之后')
    })

    await step('任务干到一半杀掉机器，新机器从固定存储接着干', async () => {
      const first = await machines.open(threadId, provider)
      const book = `for i in $(seq -w 1 12); do [ -s book/$i.md ] && continue; mkdir -p book; echo "第 $i 章" > book/$i.md; echo $i >> book/写过.log; sleep 2; done`
      await workspaceFiles(first, provider).write("怪 名字's.sh", '#!/bin/bash\necho ok\n')
      await runCommand(first, `chmod 755 *.sh; head -c 3000000 /dev/urandom > 大.bin; mkdir -p node_modules; touch node_modules/x 空的`)
      const running = machines
        .working(threadId, provider, first, () => runCommand(first, book))
        .then(() => null, (error: unknown) => error)
      await new Promise((done) => setTimeout(done, 13_000))
      await machines.interrupt(threadId, provider)
      const killedAt = Date.now()
      const error = await running
      expect(error instanceof MachineLost, `没发现机器断了：${String(error)}`)
      const { handle: second, recovery } = await machines.prepare(threadId, provider)
      expect(second.id !== first.id, '还是原来那台')
      expect(recovery?.lost && recovery.save, '没有从固定存储恢复')
      const chapters = recovery.save.files.filter((file) => /^book\/\d+\.md$/.test(file.path)).length
      expect(chapters >= 2 && chapters < 12, `恢复了 ${chapters} 章`)
      const odd = await runCommand(second, `./"怪 名字's.sh"; stat -c %s 大.bin 空的; ls node_modules 2>&1 | wc -l`)
      expect(odd.stdout.startsWith('ok\n3000000\n0\n'), `恢复的文件不对：${odd.stdout}${odd.stderr}`)
      await machines.working(threadId, provider, second, () => runCommand(second, book))
      const done = await runCommand(second, 'ls book/*.md | wc -l; wc -l < book/写过.log')
      expect(done.stdout.trim().split(/\s+/).join() === '12,12', `没有正好接上：${done.stdout}`)
      const kinds = (await work.events(threadId)).map((event) => event.kind)
      expect(kinds.includes('lost') && kinds.includes('restored'), kinds.join())
      log(`  中途存了 ${chapters} 章，断掉 ${((recovery.save.at - killedAt) / -1000).toFixed(1)} 秒前存的，新机器补完其余`)
      await workspaceFiles(second, provider).write('keep.txt', 'v1')
    })

    await step('存档再恢复', async () => {
      await machines.checkpoint(threadId, provider, '存档')
      const now = await machines.open(threadId, provider)
      await workspaceFiles(now, provider).write('keep.txt', 'v2')
      await machines.restore(threadId, provider, machines.checkpoints(threadId, provider)[0]!.id)
      const restored = await machines.open(threadId, provider)
      const text = await workspaceFiles(restored, provider).read('keep.txt')
      expect(text === 'v1', `恢复后是 ${text}`)
    })
  } finally {
    await step('删机器', () => machines.destroy(threadId, provider))
    await rm(dir, { recursive: true })
  }
}

// 几家互不相干，一起跑
const results = await Promise.all(
  targets.map(async (provider) => {
    const { label, missing } = providerInfo(provider)
    try {
      if (missing) throw new Error(missing)
      await check(provider, openDatabase(':memory:'))
      return true
    } catch (error) {
      console.log(`${label} 没通过：${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }),
)
process.exit(results.every(Boolean) ? 0 : 1)
