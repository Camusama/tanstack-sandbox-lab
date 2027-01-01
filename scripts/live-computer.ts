/**
 * 真机验证「我的电脑」：家目录用 JuiceFS 挂 R2，换机器、机器反复突然没了、挂载程序崩掉、换一家之后都原样接回来。
 * 用法：pnpm live-computer        先 E2B，再换到 Sprites；后面加数字是随机断几次，默认 3
 */
import { randomUUID } from 'node:crypto'
import { juiceDisks } from '../src/disks/juicefs-disk.server'
import { HOME_DIR } from '../src/lib/types'
import type { ProviderId } from '../src/lib/types'
import { runCommand } from '../src/machines/commands.server'
import { COMPUTER, computerService } from '../src/machines/computer.server'
import { machineMounts } from '../src/mounts/machine-mounts.server'
import { openDatabase } from '../src/store/db.server'
import { fixedStore } from '../src/store/fixed-store.server'
import { r2Bucket, r2Config, r2Endpoint, shortKey } from '../src/store/r2.server'
import { workStore } from '../src/store/work-store.server'
import { CHECK, CHECK_AFTER_CRASH, commits, expect, SETUP, step, WRITER } from './home-check'

const ROUNDS = Number(process.argv[2] ?? 3)
const db = openDatabase(':memory:')
const config = { ...r2Config(), prefix: `test-${randomUUID().slice(0, 8)}/` }
const bucket = r2Bucket(config)
const root = r2Bucket({ ...config, prefix: '' })
const mine = config.prefix.replaceAll('/', '-')
const disks = juiceDisks(db, config, root)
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

/** 不停地新建、覆盖、改名、删除，每个文件开头写着自己内容的摘要，断在哪一刻都查得出坏没坏 */
const CHURN = `mkdir -p churn; cat > .churn.py <<'PY'
import hashlib, os, random
os.chdir(os.path.expanduser('~/churn'))
while True:
    body = os.urandom(random.choice([10, 3000, 40000, 1500000]))
    name = f'{random.randrange(300)}.bin'
    with open('tmp', 'wb') as file: file.write(hashlib.sha256(body).hexdigest().encode() + body)
    os.replace('tmp', name)
    if random.random() < 0.2:
        with open(name, 'r+b') as file: file.write(hashlib.sha256(b'short').hexdigest().encode() + b'short'); file.truncate()
    if random.random() < 0.1: os.remove(name)
PY
setsid nohup python3 .churn.py >/dev/null 2>&1 & sleep 1`
/** 用到的都得是家目录里那份，Java 要真的编译运行一次 */
const TOOLS = `set -e; for c in git java javac claude; do [ "$(command -v $c)" = ${HOME_DIR}/.local/bin/$c ]; done
d=$(mktemp -d); echo 'public class A{public static void main(String[] a){System.out.println("java "+System.getProperty("java.version"));}}' > $d/A.java; javac -d $d $d/A.java; java -cp $d A
"$JAVA_HOME/bin/java" -version 2>/dev/null; git --version; claude --version`
const CHURN_CHECK = `python3 - <<'PY'
import hashlib, os
good = 0
for name in os.listdir('churn'):
    data = open('churn/' + name, 'rb').read()  # 缺了块，这里就读不出来
    if name == 'tmp': continue
    # 覆盖不是原子的，断在写到一半是应用自己的事；这里只放过「短的内容还没截断」这一种
    fine = data[:64].decode() == hashlib.sha256(data[64:]).hexdigest() or data[64:69] == b'short'
    assert fine, name
    good += 1
assert good > 20, good
print(good, '个文件都对')
PY
git -C proj fsck --no-dangling 2>&1`

try {
  await step('E2B 开机，挂上空的家目录', async () => void (await machines.open(COMPUTER, 'e2b')))
  await step('放进登录状态、仓库、数据库、命令', () => sh('e2b', SETUP))
  await step('核对', () => sh('e2b', CHECK))
  await step('后台一直写 SQLite，两条对话同时提交代码', async () => {
    await sh('e2b', WRITER)
    await Promise.all([sh('e2b', commits('x')), sh('e2b', commits('y'))])
    return sh('e2b', 'git -C proj merge -q x y -m both; git -C proj log --oneline | wc -l')
  })
  const crash = async () => {
    const before = machines.status(COMPUTER, 'e2b').sandboxId
    await machines.interrupt(COMPUTER, 'e2b')
    const { recovery } = await machines.prepare(COMPUTER, 'e2b')
    expect(recovery?.lost && recovery.save && machines.status(COMPUTER, 'e2b').sandboxId !== before, '没有换机器')
  }
  await step('等都写到 R2，机器突然没了，换一台接回来', async () => {
    await disks.sync(await machines.open(COMPUTER, 'e2b'), HOME_DIR)
    await crash()
  })
  await step('核对，写到一半断掉的库也是完整的', () => sh('e2b', CHECK_AFTER_CRASH))
  for (let round = 1; round <= ROUNDS; round++)
    await step(`不停改文件时随机一刻断掉，第 ${round} 次`, async () => {
      await sh('e2b', `(${WRITER})`)
      await sh('e2b', CHURN)
      await new Promise((done) => setTimeout(done, 5000 + Math.random() * 6000))
      await crash()
      return `${await sh('e2b', CHURN_CHECK)}\n${await sh('e2b', CHECK_AFTER_CRASH)}`
    })
  await step('挂载程序崩了，在原来的机器上重新挂，刚写的也在', async () => {
    const handle = await machines.open(COMPUTER, 'e2b')
    await sh('e2b', 'echo 刚写的 > just.txt')
    await handle.process.exec('sudo -n pkill -9 -x juicefs; sudo -n pkill -9 -f "[j]uicefs.py loop"', { cwd: '/' })
    expect((await sh('e2b', 'cat just.txt')) === '刚写的' && (await machines.open(COMPUTER, 'e2b')).id === handle.id, '没接上')
  })
  await step('装 VS Code（code-server）进家目录', async () => {
    await sh('e2b', `set -e; curl -fsSL https://code-server.dev/install.sh | sh -s -- --method=standalone --prefix=$HOME/.local >/dev/null 2>&1; code-server --version | head -1; mkdir -p .config/code-server; printf 'bind-addr: 0.0.0.0:8080\\nauth: password\\npassword: demo\\ncert: false\\n' > .config/code-server/config.yaml; printf 'setsid nohup code-server >/dev/null 2>&1 &\\n' >> startup.sh`, 600)
    const at = Date.now()
    await disks.sync(await machines.open(COMPUTER, 'e2b'), HOME_DIR)
    return `${await sh('e2b', 'du -sh .local/lib | cut -f1')}，都写到 R2 又等了 ${((Date.now() - at) / 1000).toFixed(0)} 秒`
  })
  await step('装 Git、Java、Claude Code 进家目录', async () => {
    await sh('e2b', `set -e; pixi global install git openjdk >/dev/null 2>&1; curl -fsSL https://claude.ai/install.sh | bash >/dev/null 2>&1`, 600)
    return sh('e2b', TOOLS)
  })
  await step('页面上列得出装了什么', async () => {
    for (let i = 0; i < 60 && !(await computer.state()).tools?.some(({ name }) => name === 'claude'); i++) await new Promise((done) => setTimeout(done, 1000))
    const { tools = [] } = await computer.state()
    expect(['git', 'openjdk', 'claude'].every((name) => tools.find((tool) => tool.name === name)?.version), JSON.stringify(tools))
    return tools.map(({ name, version }) => `${name} ${version}`).join('，')
  })
  await step('等都写到 R2，机器突然没了，换一台直接用', async () => {
    await disks.sync(await machines.open(COMPUTER, 'e2b'), HOME_DIR)
    await crash()
    return sh('e2b', TOOLS)
  })
  await step('E2B 写完扔掉', async () => {
    await machines.retire(COMPUTER, 'e2b')
    const [disk] = await disks.disks.list()
    expect(disk!.mountedOn === null, '盘还挂着')
  })
  await step('刚开好一台，后台还在预取时马上又扔掉', async () => {
    await machines.open(COMPUTER, 'e2b')
    await machines.retire(COMPUTER, 'e2b')
  })
  await step('换到 Sprites，挂上同一个家目录', async () => void (await machines.open(COMPUTER, 'sprites')))
  await step('在 Sprites 上核对', () => sh('sprites', CHECK))
  await step('装过的 Git、Java、Claude Code 在 Sprites 上也直接用', () => sh('sprites', TOOLS))
  await step('VS Code 自己起来了，要密码才能进', () =>
    sh('sprites', `for i in $(seq 90); do curl -s -o /dev/null http://127.0.0.1:8080/ && break; sleep 1; done; curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://127.0.0.1:8080/; echo " 等了 $i 秒"`))
  await step('另一家还登记着时不许抢盘', async () => {
    await machines.open(COMPUTER, 'e2b').then(
      () => expect(false, '居然挂上了两台'),
      (error: Error) => expect(error.message.includes('还挂在'), error.message),
    )
    await machines.destroy(COMPUTER, 'e2b')
  })
  await step('别的对话的钥匙读不到家目录；机器用户自己也读不到盘的钥匙', async () => {
    const [disk] = await disks.disks.list()
    const key = shortKey(config, { prefix: 'work/other/files/', write: true, seconds: 600 })
    const { AwsClient } = await import('aws4fetch')
    const other = new AwsClient({ ...key, service: 's3', region: 'auto' })
    const url = `${r2Endpoint(config)}/${config.bucket}`
    const read = await other.fetch(`${url}/${mine}${disk!.id}/juicefs_uuid`)
    const list = await other.fetch(`${url}?list-type=2&prefix=${mine}`)
    expect(read.status === 403 && list.status === 403, `读 ${read.status}，列 ${list.status}`)
    await sh('sprites', '! cat /opt/lab/home/config.json 2>/dev/null')
  })
  await step('换钥匙，不用重新挂；后台程序写的也到了 R2', async () => {
    db.prepare('UPDATE disks SET key_until = 0').run()
    await computer.tend()
    expect(Number(db.prepare('SELECT key_until FROM disks').get()!.key_until) > Date.now(), '没换')
    await sh('sprites', 'setsid nohup bash -c "sleep 20; echo 后来 > ~/later.txt; sleep 60" >/dev/null 2>&1 &')
    await new Promise((done) => setTimeout(done, 30_000))
    await machines.interrupt(COMPUTER, 'sprites')
    expect((await sh('sprites', 'cat later.txt')) === '后来', '没有写上去')
  })
} finally {
  for (const provider of ['e2b', 'sprites'] as const) await machines.destroy(COMPUTER, provider)
  await bucket.remove((await bucket.list('')).map(({ name }) => name))
  await root.remove((await root.list(mine)).map(({ name }) => name))
}
process.exit(0)
