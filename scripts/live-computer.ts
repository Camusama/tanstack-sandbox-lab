/**
 * 真机验证「我的电脑」：家目录在换机器、机器突然没了、换一家之后都原样接回来，几个对话同时用不出错。
 * 用法：pnpm live-computer        先 E2B，再换到 Sprites
 */
import { randomUUID } from 'node:crypto'
import { r2Disks } from '../src/disks/r2-disk.server'
import { HOME_DIR } from '../src/lib/types'
import type { ProviderId } from '../src/lib/types'
import { quote, runCommand } from '../src/machines/commands.server'
import { COMPUTER, computerService } from '../src/machines/computer.server'
import { machineMounts } from '../src/machines/mounts.server'
import { openDatabase } from '../src/store/db.server'
import { fixedStore } from '../src/store/fixed-store.server'
import { r2Bucket, r2Config, r2Endpoint, shortKey } from '../src/store/r2.server'
import { workStore } from '../src/store/work-store.server'
import { CHECK, CHECK_AFTER_CRASH, commits, expect, SETUP, step, WRITER } from './home-check'

const db = openDatabase(':memory:')
const config = { ...r2Config(), prefix: `test-${randomUUID()}/` }
const bucket = r2Bucket(config)
const disks = r2Disks(db, config, bucket)
const work = workStore(db, bucket)
const computer = computerService(db, work, disks, machineMounts(config, fixedStore(bucket), { workspace: false }))
const { machines } = computer

/** 和页面、agent 走同一条路跑一条命令，失败就报错 */
async function sh(provider: ProviderId, command: string, timeoutS = 300) {
  const handle = await machines.open(COMPUTER, provider)
  const result = await machines.working(COMPUTER, provider, handle, () => runCommand(handle, command, { timeoutS }))
  expect(result.exitCode === 0, `退出码 ${result.exitCode}：${command.slice(0, 80)}\n${result.stdout.slice(-600)}\n${result.stderr.slice(-600)}`)
  return result.stdout.trim()
}
const savedAfter = async (at: number) => {
  for (let i = 0; i < 300; i++) {
    const { save, events } = await computer.state()
    const failed = events.find((event) => event.kind === 'failed')
    if (failed?.kind === 'failed') throw new Error(`没存成：${failed.message}`)
    if (save && save.at > at) return save
    await new Promise((done) => setTimeout(done, 1000))
  }
  throw new Error('一直没存上')
}
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`

try {
  await step('E2B 开机，挂上空的家目录', async () => void (await machines.open(COMPUTER, 'e2b')))
  await step('放进登录状态、仓库、数据库、命令', () =>
    sh('e2b', SETUP))
  await step('核对', () => sh('e2b', CHECK))

  await step('后台一直写 SQLite、两条对话同时提交代码，一边存', async () => {
    await sh('e2b', WRITER)
    const one = (name: string) =>
      sh('e2b', commits(name))
    const at = Date.now()
    await Promise.all([one('x'), one('y')])
    await savedAfter(at)
    await sh('e2b', `git -C proj merge -q x y -m both; git -C proj log --oneline | wc -l`)
    const save = await savedAfter(Date.now())
    return `家目录 ${save.count} 个文件，${mb(save.size)}`
  })

  const before = machines.status(COMPUTER, 'e2b').sandboxId
  await step('机器突然没了，换一台接回来', async () => {
    await sh('e2b', 'sleep 3')
    await machines.interrupt(COMPUTER, 'e2b')
    const { recovery } = await machines.prepare(COMPUTER, 'e2b')
    expect(recovery?.lost && machines.status(COMPUTER, 'e2b').sandboxId !== before, '没有换机器')
  })
  await step('核对，写到一半被拍下的库也是完整的', () =>
    sh('e2b', CHECK_AFTER_CRASH))

  await step('装 VS Code（code-server）进家目录', async () => {
    const started = Date.now()
    await sh('e2b', `set -e; curl -fsSL https://code-server.dev/install.sh | sh -s -- --method=standalone --prefix=$HOME/.local >/dev/null 2>&1; code-server --version | head -1; mkdir -p .config/code-server; printf 'bind-addr: 0.0.0.0:8080\\nauth: password\\npassword: demo\\ncert: false\\n' > .config/code-server/config.yaml; printf 'setsid nohup code-server >/dev/null 2>&1 &\\n' >> startup.sh`, 600)
    const at = Date.now()
    const save = await savedAfter(at)
    return `存了 ${save.count} 个文件，${mb(save.size)}，装 ${((at - started) / 1000).toFixed(0)} 秒，存 ${((Date.now() - at) / 1000).toFixed(0)} 秒`
  })

  await step('E2B 存好扔掉', async () => {
    await machines.retire(COMPUTER, 'e2b')
    const [disk] = await disks.disks.list()
    expect(disk!.mountedOn === null, '盘还挂着')
  })
  await step('换到 Sprites，家目录接回来', async () => void (await machines.open(COMPUTER, 'sprites')))
  await step('在 Sprites 上核对', () => sh('sprites', CHECK))
  await step('VS Code 自己起来了，要密码才能进', () =>
    sh('sprites', `for i in $(seq 40); do curl -s -o /dev/null http://127.0.0.1:8080/ && break; sleep 1; done; curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://127.0.0.1:8080/`))
  await step('另一家还登记着时不许抢盘', async () => {
    await machines.open(COMPUTER, 'e2b').then(
      () => expect(false, '居然挂上了两台'),
      (error: Error) => expect(error.message.includes('还挂在'), error.message),
    )
    await machines.destroy(COMPUTER, 'e2b')
  })

  await step('别的对话的钥匙读不到家目录，机器里不留家目录的钥匙', async () => {
    const [disk] = await disks.disks.list()
    const key = shortKey(config, { prefix: 'work/other/files/', write: true, seconds: 600 })
    const { AwsClient } = await import('aws4fetch')
    const other = new AwsClient({ ...key, service: 's3', region: 'auto' })
    const url = `${r2Endpoint(config)}/${config.bucket}`
    const read = await other.fetch(`${url}/${config.prefix}disks/${disk!.id}/config`)
    const list = await other.fetch(`${url}?list-type=2&prefix=${config.prefix}disks/`)
    expect(read.status === 403 && list.status === 403, `读 ${read.status}，列 ${list.status}`)
    const token = String(db.prepare('SELECT token FROM disks').get()!.token)
    const handle = await machines.open(COMPUTER, 'sprites')
    const found = await handle.process.exec(`sudo -n sh -c ${quote(`grep -rlF ${token.slice(0, 20)}'${token.slice(20)}' /opt/lab /tmp /home 2>/dev/null; true`)}`, { cwd: '/' })
    expect(!found.stdout.trim(), `留在了 ${found.stdout}`)
  })
  await step('没跑命令，后台程序自己改的也会存', async () => {
    await sh('sprites', 'setsid nohup bash -c "sleep 25; echo 后来 > ~/later.txt; sleep 60" >/dev/null 2>&1 &')
    const at = Date.now()
    await new Promise((done) => setTimeout(done, 32_000))
    await computer.tend()
    const save = await savedAfter(at + 26_000)
    await machines.interrupt(COMPUTER, 'sprites')
    expect((await sh('sprites', 'cat later.txt')) === '后来', '没有存上')
    return `${save.count} 个文件`
  })
  await step('没改东西就不存', async () => {
    const handle = await machines.open(COMPUTER, 'sprites')
    await sh('sprites', 'pkill -f [w]riter.py || true; pkill -f [c]ode-server || true; sleep 1')
    for (let i = 0; i < 5; i++) await disks.sync(handle, HOME_DIR)
    expect(!(await disks.sync(handle, HOME_DIR)), '又存了一次')
  })
} finally {
  for (const provider of ['e2b', 'sprites'] as const) await machines.destroy(COMPUTER, provider)
  await bucket.remove((await bucket.list('')).map(({ name }) => name))
}
process.exit(0)
