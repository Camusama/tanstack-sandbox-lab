/**
 * 装进家目录的软件。它们跟着 ~ 走，换机器、换对话都不用重装。
 *
 * 命令行软件用 pixi 装（conda-forge 的包，不要 root，连系统库一起放进 ~/.local/envs，命令放进 ~/.local/bin），
 * npm 的全局包已经指到 ~/.local，Claude Code 官方安装脚本本来就装在 ~/.local。
 */
import type { SandboxHandle } from '@tanstack/ai-sandbox'
import { HOME_DIR } from '../lib/types'
import type { HomeTool } from '../lib/types'
import { quote } from './commands.server'

const PIXI = {
  url: 'https://github.com/prefix-dev/pixi/releases/download/v0.87.0/pixi-x86_64-unknown-linux-musl.tar.gz',
  sha256: '8b101f60fcd7a3792e5788f92477f9e5d77ab7aa57f30ab25e244fbf7bac6aa7',
}

/** 登录 shell 都会读。JAVA_HOME 每次现看，装了 Java 就有 */
const ENV = `export PIXI_HOME=${HOME_DIR}/.local
[ -d ${HOME_DIR}/.local/envs/openjdk/lib/jvm ] && export JAVA_HOME=${HOME_DIR}/.local/envs/openjdk/lib/jvm
true`

/** 每台新机器都写环境变量；pixi 只在家目录里还没有时下一次，没下成不耽误用电脑 */
export const PREPARE_TOOLS = [
  `printf '%s\\n' ${quote(ENV)} | $([ "$(id -u)" = 0 ] || echo sudo -n) tee /etc/profile.d/lab-home.sh > /dev/null`,
  `if [ ! -x .local/bin/pixi ]; then (
    set -e; file=$(mktemp); curl -fsSL --max-time 60 -o $file ${PIXI.url}
    echo "${PIXI.sha256}  $file" | sha256sum -c - > /dev/null
    tar xzf $file -C .local/bin pixi; rm $file
  ) || echo '没装上 pixi' >&2; fi`,
].join('\n')

/** 只看装的人主动要的，不列它们各自带进来的依赖 */
const LIST = `
import glob, json, os, re
os.chdir('${HOME_DIR}/.local')
found = {}
def add(name, version, by): found.setdefault(name, {'name': name, 'version': version, 'by': by})
try: manifest = open('manifests/pixi-global.toml').read()
except OSError: manifest = ''
for env, body in re.findall(r'^\\[envs\\.([^\\]]+)\\]\\n(.*?)(?=^\\[|\\Z)', manifest, re.M | re.S):
    env = env.strip('"')
    for name in re.findall(r'(?:[{,]\\s*)"?([\\w.-]+)"?\\s*=', (re.search(r'^dependencies\\s*=\\s*(\\{.*\\})', body, re.M) or [None, ''])[1]):
        for path in glob.glob(f'envs/{env}/conda-meta/{name}-*.json'):
            meta = json.load(open(path))
            if meta['name'] == name: add(name, meta['version'], 'pixi')
for path in glob.glob('lib/node_modules/*/package.json') + glob.glob('lib/node_modules/@*/*/package.json'):
    meta = json.load(open(path)); add(meta['name'], meta.get('version', ''), 'npm')
if os.path.islink('bin/claude') and '/claude/versions/' in os.readlink('bin/claude'):
    add('claude', os.path.basename(os.readlink('bin/claude')), '官方安装脚本')
if os.path.isdir('bin'):
    known = {name[:-5] for name in os.listdir('bin/trampoline_configuration')} if os.path.isdir('bin/trampoline_configuration') else set()
    for name in sorted(os.listdir('bin')):
        path = f'bin/{name}'
        if name in known | {'pixi', 'claude'} or not os.path.isfile(path) or not os.access(path, os.X_OK) or 'node_modules' in os.path.realpath(path): continue
        add(name, '', '单个程序')
print(json.dumps(list(found.values())))
`

export async function listTools(handle: SandboxHandle): Promise<Array<HomeTool>> {
  const { exitCode, stdout, stderr } = await handle.process.exec(`timeout 60 python3 -c ${quote(LIST)}`, { cwd: '/' })
  if (exitCode !== 0) throw new Error(stderr.trim().slice(-300) || `退出码 ${exitCode}`)
  return JSON.parse(stdout) as Array<HomeTool>
}
