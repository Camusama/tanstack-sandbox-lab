/**
 * 逐家真实跑一遍机器层，会开真机器，跑完就删。
 * 用法：pnpm live            两家都跑
 *       pnpm live e2b        只跑一家
 *       pnpm live e2b s3fs   不用 rclone，换 s3fs 挂
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { R2_PROVIDERS } from '../src/lib/types'
import type { ProviderId, StoreFileName, Thread } from '../src/lib/types'
import { runSkillScript } from '../src/agent/skills.server'
import { machineTools } from '../src/agent/tools.server'
import { quote } from '../src/lib/shell.server'
import { runCommand, startService } from '../src/machines/commands.server'
import { MachineLost, machineService, workspaceFiles } from '../src/machines/machines.server'
import { providerInfo } from '../src/providers/providers.server'
import { machineMounts } from '../src/mounts/machine-mounts.server'
import { rclone } from '../src/mounts/rclone.server'
import { s3fs } from '../src/mounts/s3fs.server'
import { openDatabase } from '../src/store/db.server'
import { fixedStore } from '../src/store/fixed-store.server'
import { r2Bucket, r2Config } from '../src/store/r2.server'
import { workStore } from '../src/store/work-store.server'
import { watchService } from '../src/watches/watches.server'

const PORT = 8080
const tool = process.argv.includes('s3fs') ? s3fs : rclone
const wanted = process.argv.slice(2).filter((word) => word !== 's3fs')
const targets = R2_PROVIDERS.filter((id) => !wanted.length || wanted.includes(id))
if (!targets.length) throw new Error(`没有这一家：${wanted.join(' ')}`)

function expect(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(what)
}

async function check(provider: ProviderId, db: DatabaseSync) {
  // 用同一个桶，但单独一个目录，碰不到真的人设、记忆和工作文件
  const config = { ...r2Config(), prefix: `test-${randomUUID()}/` }
  const bucket = r2Bucket(config)
  const work = workStore(db, bucket)
  const store = fixedStore(bucket)
  const mounts = machineMounts(config, store, { tool })
  const machines = machineService(db, work, mounts)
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
    const files = workspaceFiles(handle)

    await step('文件：机器写的 R2 里有，页面改的机器看得到', async () => {
      const page = work.files(threadId)
      await files.write('a/你好.txt', '第一行\n')
      expect((await files.read('a/你好.txt')) === '第一行\n', '读回来的内容不对')
      expect((await mounts.settle(handle, 20)) === 0, '没传完')
      expect((await page.read('a/你好.txt')) === '第一行\n', 'R2 里的内容不对')
      await page.write('a/你好.txt', '页面改的')
      await page.rename('a/你好.txt', 'a/b.txt')
      // s3fs 没法叫它忘掉目录缓存，只能等 5 秒到期
      const settled = () => (tool === s3fs ? new Promise((done) => setTimeout(done, 6000)) : undefined)
      await settled()
      await machines.open(threadId, provider)
      expect((await files.read('a/b.txt')) === '页面改的', '机器没看到页面改的')
      expect((await files.list('a')).length === 1, '机器里还有老名字')
      await page.remove('a')
      await settled()
      await machines.open(threadId, provider)
      expect(!(await files.list('.')).some((f) => f.name === 'a'), 'a 没删掉')
    })

    await step('工作区能当普通目录用：git、sqlite、改名、链接、一直追加', async () => {
      const done = await machines.working(threadId, provider, handle, () => runCommand(handle, `set -e; mkdir -p t/空; cd t
git init -q .; echo 1 > a; git add -A; git -c user.name=a -c user.email=a@a commit -qm x; test -z "$(git status -s)"
python3 -c "import sqlite3; c=sqlite3.connect('t.db'); c.execute('create table t(a)'); c.executemany('insert into t values(?)',[(i,) for i in range(1000)]); c.commit()"
ln -s a l; test "$(readlink l)" = a; mkdir -p d/e; echo 2 > d/e/f; mv d d2; test "$(cat d2/e/f)" = 2
for i in 1 2 3; do echo $i >> log; done; test "$(wc -l < log)" -eq 3; rm -r d2; echo 好`))
      expect(done.stdout.trim() === '好', `${done.stdout}${done.stderr}`)
      const names = (await bucket.list(`work/${threadId}/files/t/`)).map(({ name }) => name.split('/files/t/')[1])
      expect(names.includes('t.db') && names.includes('空/') && !names.some((n) => n?.startsWith('d2')), names.join(' '))
      await work.files(threadId).remove('t')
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
      const again = await machineService(db, work, mounts).open(threadId, provider)
      expect(again.id === handle.id, `换成了 ${again.id}`)
      expect((await workspaceFiles(again).read('keep.txt')) === 'v1', '文件丢了')
    })

    await step('等它自己睡着，读写文件不叫醒它，跑命令才醒', async () => {
      const thread: Thread = { id: threadId, title: '', provider, approval: 'auto', pairId: null, computer: false, mount: null, createdAt: 0, updatedAt: 0 }
      const tools = machineTools(thread, { machines, key: threadId }, work, watchService(db), new AbortController().signal)
      const use = async (name: string, input: object) => {
        const tool = tools.find((item) => item.name === name) as unknown as { execute: (input: object) => Promise<unknown> }
        const started = Date.now()
        const result = await tool.execute(input)
        return { result, seconds: ((Date.now() - started) / 1000).toFixed(1) }
      }
      const waiting = Date.now()
      while (await machines.awake(threadId, provider)) {
        expect(Date.now() - waiting < 300_000, '5 分钟还没睡')
        await new Promise((done) => setTimeout(done, 3000))
      }
      log(`  闲了 ${Math.round((Date.now() - waiting) / 1000)} 秒睡着`)
      const wrote = await use('write_file', { path: 'asleep.txt', content: '一 二' })
      const edited = await use('edit_file', { path: 'asleep.txt', oldText: '二', newText: '三' })
      const read = await use('read_file', { path: 'keep.txt' })
      expect(read.result === 'v1', `读到 ${String(read.result)}`)
      expect(!(await machines.awake(threadId, provider)), '读写文件把机器叫醒了')
      const woke = await use('run_command', { command: 'cat asleep.txt; echo 醒 > woke.txt' })
      expect((woke.result as { stdout: string }).stdout === '一 三', `机器看到的是 ${JSON.stringify(woke.result)}`)
      expect(await machines.awake(threadId, provider), '跑了命令，状态却还是睡着')
      const again = await use('read_file', { path: 'woke.txt' })
      expect(again.result === '醒\n', '读不到刚写的')
      log(`  睡着时：写 ${wrote.seconds} 秒，改 ${edited.seconds} 秒，读 ${read.seconds} 秒；叫醒跑命令 ${woke.seconds} 秒；醒着时读 ${again.seconds} 秒`)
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

    await step('带脚本的 skill：放进机器跑，调得到大模型，机器里没有钥匙', async () => {
      await files.write('doc/长文.txt', '四月在杭州开店，五月卖出 312 件，六月搬到苏州。\n'.repeat(60))
      const digest = (...args: Array<string>) =>
        runSkillScript(provider, handle, { skill: 'doc-digest', script: 'scripts/digest.py', args }, { timeoutS: 300 })
      const plan = await digest('doc', '--dry-run')
      expect(plan.exitCode === 0 && JSON.parse(plan.stdout).files === 1, `切块不对：${plan.stdout}${plan.stderr}`)
      const done = await digest('doc', '--out', 'digest')
      // 钥匙没补上会是 401；402 说明补上了，只是 DeepSeek 账户没钱
      if (done.stderr.includes('HTTP 402')) log('  钥匙补上了，但 DeepSeek 余额不足，摘要没跑出来')
      else expect(done.exitCode === 0 && (await files.read('digest/摘要.md')).trim(), `没跑成：${done.stderr}`)
      // 只按钥匙的样子找，不把钥匙送进机器
      const found = await handle.process.exec(
        `{ env; grep -raohE 'sk-[0-9a-f]{32}' /tmp "$HOME" /etc; } 2>/dev/null | grep -cE 'sk-[0-9a-f]{32}'`,
      )
      expect(found.stdout.trim() === '0', '机器里搜得到像钥匙的东西')
    })

    await step('人设和记忆：读得到、root 写不进、拿钥匙直接写 R2 也不行', async () => {
      const save = async (name: StoreFileName, text: string) =>
        store.save(name, text, (await store.read(name)).version)
      const proven = async (when: string) => {
        await machines.open(threadId, provider)
        const { files, direct } = await mounts.prove(handle)
        expect(files.length === 2, `${when}：只有 ${files.length} 个文件`)
        for (const file of files) expect(file.readable && !file.writable, `${when}：${JSON.stringify(file)}`)
        expect(!direct.writable && direct.refusal === 'AccessDenied', `${when}：${JSON.stringify(direct)}`)
      }
      await save('Personal.md', `说话简短。'"$HOME\n`)
      await save('Memory.md', '记住：红色')
      await proven('第一次')
      await save('Memory.md', '记住：蓝色')
      await proven('页面上改过以后')

      // 拿工作区那把能写的钥匙去够别的目录
      for (const name of ['profile/Memory.md', 'work/other/files/x']) {
        const reach = await runCommand(handle, `sudo -n sh -c ${quote(tool.put(config, 'work', name))} 2>&1`)
        expect(reach.exitCode !== 0, `钥匙管得太宽：写得进 ${name}`)
      }

      // 机器里的 root 在上面另盖一层假的：正本不动，下一次核对就换回来
      const forced = await runCommand(
        handle,
        `sudo -n sh -c 'mount -t tmpfs tmpfs /store && echo 黑的 > /store/Memory.md'`,
      )
      expect(forced.exitCode === 0, `没能模拟篡改：${forced.stderr}`)
      await machines.open(threadId, provider)
      const after = await runCommand(handle, 'ls -A /store; cat /store/Memory.md')
      expect(after.stdout === 'Memory.md\nPersonal.md\n记住：蓝色', `没换回来：${after.stdout}`)
    })

    await step('挂载程序崩了：下次用之前重新挂上', async () => {
      await files.write('crash.txt', '还在')
      await mounts.settle(handle, 20)
      await runCommand(handle, `sudo -n pkill -9 -f '${tool.process}'; true`)
      await machines.open(threadId, provider)
      expect((await files.read('crash.txt')) === '还在', '文件没了')
    })

    await step('钥匙快到期：先传完再换新的重新挂', async () => {
      await runCommand(handle, `sudo -n sh -c 'echo 0 > /opt/lab/expires'; for i in $(seq 100); do echo $i > renew-$i; done`)
      await machines.open(threadId, provider)
      const now = await runCommand(handle, `ls renew-* | wc -l; sudo -n cat /opt/lab/expires; pgrep -fc '${tool.process}'`)
      const [count, expires, running] = now.stdout.trim().split('\n').map(Number)
      expect(count === 100 && expires! * 1000 > Date.now() + 20 * 3600_000 && running === 2, now.stdout)
      expect((await bucket.list(`work/${threadId}/files/renew-`)).length === 100, '没传完就换了')
      await runCommand(handle, 'rm renew-*')
    })

    await step('任务干到一半杀掉机器，新机器挂上 R2 接着干', async () => {
      const first = await machines.open(threadId, provider)
      const book = `for i in $(seq -w 1 12); do [ -s book/$i.md ] && continue; mkdir -p book; echo "第 $i 章" > book/$i.md; echo $i >> book/写过.log; sleep 2; done`
      await workspaceFiles(first).write("怪 名字's.sh", '#!/bin/bash\necho ok\n')
      await runCommand(first, `head -c 30000000 /dev/urandom > 大.bin; touch 空的; sha256sum < 大.bin > 大.sum`)
      expect((await mounts.settle(first, 60)) === 0, '大文件没传完')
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
      expect(recovery?.lost && recovery.save, '没有挂上原来的工作区')
      const chapters = recovery.save.files.filter((file) => /^book\/\d+\.md$/.test(file.path)).length
      expect(chapters >= 2 && chapters < 12, `恢复了 ${chapters} 章`)
      const odd = await runCommand(second, `./"怪 名字's.sh"; sha256sum < 大.bin | cmp - 大.sum && stat -c %s 空的`)
      expect(odd.stdout === 'ok\n0\n', `文件不对：${odd.stdout}${odd.stderr}`)
      await machines.working(threadId, provider, second, () => runCommand(second, book))
      const done = await runCommand(second, 'ls book/*.md | wc -l; sort -u book/写过.log | wc -l')
      expect(done.stdout.trim().split(/\s+/)[0] === '12', `没有接上：${done.stdout}`)
      const kinds = work.events(threadId).map((event) => event.kind)
      expect(kinds.includes('lost') && kinds.includes('restored'), kinds.join())
      log(`  断之前传上去 ${chapters} 章，最后一个是断掉 ${((killedAt - recovery.save.at) / 1000).toFixed(1)} 秒前写的，新机器补完其余`)
      await workspaceFiles(second).write('keep.txt', 'v1')
    })

    await step('存档再恢复：文件和机器一起回去', async () => {
      const before = await machines.open(threadId, provider)
      await runCommand(before, 'echo v1 > ~/soft.txt')
      await machines.checkpoint(threadId, provider, '存档')
      await workspaceFiles(before).write('keep.txt', 'v2')
      await workspaceFiles(before).write('later.txt', 'x')
      await runCommand(before, 'echo v2 > ~/soft.txt')
      await machines.restore(threadId, provider, machines.checkpoints(threadId, provider)[0]!.id)
      const restored = await machines.open(threadId, provider)
      const text = await runCommand(restored, 'cat keep.txt; echo; cat ~/soft.txt; ls later.txt 2>/dev/null; true')
      expect(text.stdout === 'v1\nv1\n', `恢复后是 ${text.stdout}`)
      await workspaceFiles(restored).write('keep.txt', 'v3')
      expect((await mounts.settle(restored, 20)) === 0, '恢复后写不进 R2')
      expect((await work.files(threadId).read('keep.txt')) === 'v3', '恢复后写的没到 R2')
    })
  } finally {
    await step('删机器和测试文件', async () => {
      await machines.destroy(threadId, provider)
      await bucket.remove((await bucket.list('')).map(({ name }) => name))
    })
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
