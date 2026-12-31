/**
 * 真机验证 Archil：沙箱和家目录盘都用它的。机器突然没了、扔掉再开，登录状态、Git、SQLite、装的软件都要在。
 * 用法：pnpm live-archil        约 2 分钟机器时间，免费档每月 60 分钟
 * 只动盘上的 tanstack-sandbox-lab/test-… 文件夹，跑完删掉。
 */
import { randomUUID } from 'node:crypto'
import { archilClient, archilDisks } from '../src/disks/archil-disk.server'
import { archil, archilAwake, archilStore } from '../src/machines/archil.server'
import { runCommand } from '../src/machines/commands.server'
import { ARCHIL_COMPUTER, computerService } from '../src/machines/computer.server'
import { archilConfig } from '../src/machines/providers.server'
import { openDatabase } from '../src/store/db.server'
import { fixedStore } from '../src/store/fixed-store.server'
import { workStore } from '../src/store/work-store.server'
import { memoryBucket } from '../tests/memory-bucket'
import { CHECK, CHECK_AFTER_CRASH, commits, expect, SETUP, step, WRITER } from './home-check'

const config = archilConfig(`test-${randomUUID().slice(0, 8)}/`)
const db = openDatabase(':memory:')
const bucket = memoryBucket()
const store = fixedStore(bucket)
const computer = computerService(db, workStore(db, bucket), archilDisks(config), archilStore(store), {
  key: ARCHIL_COMPUTER,
  open: () => archil(config),
  control: { awake: (id) => archilAwake(config, id) },
})
const { machines } = computer
const id = () => machines.status(ARCHIL_COMPUTER, 'archil').sandboxId
const open = () => machines.open(ARCHIL_COMPUTER, 'archil')
/** 和页面、agent 走同一条路跑一条命令，失败就报错 */
async function sh(command: string, timeoutS = 300) {
  const handle = await open()
  const result = await machines.working(ARCHIL_COMPUTER, 'archil', handle, () => runCommand(handle, command, { timeoutS }))
  expect(result.exitCode === 0, `退出码 ${result.exitCode}：${command.slice(0, 80)}\n${result.stdout.slice(-600)}\n${result.stderr.slice(-600)}`)
  return result.stdout.trim()
}

try {
  await store.save('Personal.md', '说话简短', (await store.read('Personal.md')).version)
  await step('开机，挂上空的家目录', async () => void (await open()))
  await step('放进登录状态、仓库、数据库、命令', () => sh(SETUP))
  await step('核对', () => sh(CHECK))
  await step('人设读得到、写不进；页面上改了，下次用就是新的', async () => {
    expect((await sh('cat /store/Personal.md; ! touch /store/x 2>/dev/null')) === '说话简短', '读到的不对')
    await store.save('Personal.md', '说话详细', (await store.read('Personal.md')).version)
    expect((await sh('cat /store/Personal.md')) === '说话详细', '还是旧的')
  })
  await step('后台一直写 SQLite、两条对话同时提交代码', async () => {
    await sh(WRITER)
    await Promise.all([sh(commits('x')), sh(commits('y'))])
    return sh('git -C proj merge -q x y -m both; git -C proj log --oneline | wc -l')
  })
  const before = id()
  await step('机器突然没了，换一台接回来', async () => {
    await machines.interrupt(ARCHIL_COMPUTER, 'archil')
    const { recovery } = await machines.prepare(ARCHIL_COMPUTER, 'archil')
    expect(recovery?.lost && recovery.save?.live && id() !== before, '没有换机器')
  })
  await step('核对，写到一半断掉的库也是完整的', () => sh(CHECK_AFTER_CRASH))
  await step('装 VS Code（code-server）进家目录', async () => {
    await sh(
      `set -e; v=$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/coder/code-server/releases/latest | sed 's/.*v//')
mkdir -p .local/lib; curl -fsSL https://github.com/coder/code-server/releases/download/v$v/code-server-$v-linux-amd64.tar.gz | tar xz -C .local/lib
ln -sf ../lib/code-server-$v-linux-amd64/bin/code-server .local/bin/code-server; code-server --version | head -1
mkdir -p .config/code-server; printf 'bind-addr: 0.0.0.0:8080\\nauth: password\\npassword: demo\\ncert: false\\n' > .config/code-server/config.yaml
printf 'setsid nohup code-server >/dev/null 2>&1 &\\n' >> startup.sh`,
      600,
    )
    return sh('du -sh .local/lib | cut -f1; find .local/lib -type f | wc -l')
  })
  await step('存好扔掉', () => machines.retire(ARCHIL_COMPUTER, 'archil'))
  await step('下次用再开一台', async () => void (await open()))
  await step('核对', () => sh(CHECK))
  await step('VS Code 自己起来了，从本机预览打开要密码', async () => {
    await sh('for i in $(seq 60); do curl -s -o /dev/null http://127.0.0.1:8080/ && break; sleep 1; done')
    const url = await machines.preview(await open(), 'archil', 8080)
    const page = await fetch(url)
    expect(page.url.endsWith('/login') || page.url.includes('/login?'), `打开的是 ${page.url} ${page.status}`)
    return `${page.status} /login`
  })
  await step('暂停以后，下次用自己醒，程序还在', async () => {
    const sandbox = await archilClient(config).sandboxes.get(id()!)
    await sandbox.pause()
    expect(!(await machines.awake(ARCHIL_COMPUTER, 'archil')), '没睡着')
    return sh('pgrep -f code-server | wc -l')
  })
  await step('睡了几小时没人用就扔掉', async () => {
    await (await archilClient(config).sandboxes.get(id()!)).pause()
    await computer.tend(Date.now() + 5 * 3600_000)
    expect(id() === null, '没扔')
  })
} finally {
  await machines.destroy(ARCHIL_COMPUTER, 'archil')
  // 用一台临时机器删，比一个个删对象快
  const cleaner = await archil(config).create({})
  await cleaner.process.exec('cd /home/me && find . -mindepth 1 -delete; archil sync /home/me', { cwd: '/' })
  await (await archilClient(config).sandboxes.get(cleaner.id)).stop()
  await cleaner.destroy()
  const disk = await archilClient(config).disks.get(config.diskId)
  for (const folder of [`${config.folder}/home/`, `${config.folder}/`]) await disk.deleteObject(folder)
}
process.exit(0)
