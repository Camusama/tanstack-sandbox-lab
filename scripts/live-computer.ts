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

const db = openDatabase(':memory:')
const config = { ...r2Config(), prefix: `test-${randomUUID()}/` }
const bucket = r2Bucket(config)
const disks = r2Disks(db, config, bucket)
const work = workStore(db, bucket)
const computer = computerService(db, work, disks, machineMounts(config, fixedStore(bucket), { workspace: false }))
const { machines } = computer

const expect = (ok: unknown, message: string) => {
  if (!ok) throw new Error(message)
}
async function step<T>(name: string, task: () => Promise<T>): Promise<T> {
  const started = Date.now()
  try {
    const value = await task()
    console.log(`✓ ${name}（${((Date.now() - started) / 1000).toFixed(1)} 秒）${typeof value === 'string' ? `\n    ${value}` : ''}`)
    return value
  } catch (error) {
    console.log(`✗ ${name}`)
    throw error
  }
}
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

/** 每换一次机器都核对这些 */
const CHECK = `set -e
[ "$HOME" = ${HOME_DIR} ] && [ "$PWD" = ${HOME_DIR} ]
[ "$(getent passwd "$(id -un)" | cut -d: -f6)" = ${HOME_DIR} ]
[ "$(stat -c '%a %U' .ssh/id_test)" = "600 $(id -un)" ]
[ "$(cat .config/app/login.json)" = '{"user":"demo"}' ]
[ "$(git config --global credential.helper)" = store ]
[ -L link ] && [ "$(readlink link)" = proj/a.txt ]
[ -x .local/bin/hi ] && [ "$(hi)" = hi ]
git -C proj fsck --strict --no-progress
[ -z "$(git -C proj status --porcelain)" ]
python3 - <<'PY'
import sqlite3
c = sqlite3.connect('app.db')
assert c.execute('pragma integrity_check').fetchone()[0] == 'ok'
print(c.execute('select count(*), max(n) from t').fetchone())
PY`

try {
  await step('E2B 开机，挂上空的家目录', async () => void (await machines.open(COMPUTER, 'e2b')))
  await step('放进登录状态、仓库、数据库、命令', () =>
    sh('e2b', `set -e
mkdir -p .ssh .config/app proj; chmod 700 .ssh; echo 假钥匙 > .ssh/id_test; chmod 600 .ssh/id_test
printf '{"user":"demo"}' > .config/app/login.json
git config --global credential.helper store; git config --global user.name t; git config --global user.email t@example.com
cd proj; git init -q -b main; echo 1 > a.txt; git add .; git commit -qm 1; cd ..; ln -s proj/a.txt link
printf '#!/bin/sh\\necho hi\\n' > .local/bin/hi; chmod +x .local/bin/hi
python3 -c "import sqlite3; c=sqlite3.connect('app.db'); c.execute('pragma journal_mode=wal'); c.execute('create table t(n integer)'); c.commit()"
printf 'cd ~/proj && setsid nohup python3 -m http.server 8090 >/dev/null 2>&1 &\\n' > startup.sh
echo 好了`))
  await step('核对', () => sh('e2b', CHECK))

  await step('后台一直写 SQLite、两条对话同时提交代码，一边存', async () => {
    // 不停写：n 和 m 总在同一个事务里，存到一半就会对不上
    await sh('e2b', `cat > .writer.py <<'PY'
import sqlite3, time
c = sqlite3.connect('/home/me/app.db', timeout=30)
c.execute('create table if not exists m(n integer)'); n = 0
while True:
    n += 1
    with c: c.execute('insert into t values(?)', (n,)); c.execute('insert into m values(?)', (n,))
    time.sleep(0.005)
PY
setsid nohup python3 .writer.py >/dev/null 2>&1 & sleep 1`)
    const one = (name: string) =>
      sh('e2b', `set -e; cd ~/proj; git worktree add -q ../wt-${name} -b ${name}; cd ../wt-${name}; for i in $(seq 40); do echo $i > ${name}-$i; git add .; git commit -qm $i; sleep 0.2; done`)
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
    sh('e2b', `${CHECK}
python3 -c "import sqlite3; c=sqlite3.connect('app.db'); a=c.execute('select count(*) from t').fetchone(); b=c.execute('select count(*) from m').fetchone(); assert a==b and a[0]>100, (a,b)"
sleep 2; curl -sf http://127.0.0.1:8090/a.txt >/dev/null && echo 'startup.sh 起的服务也回来了'`))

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
