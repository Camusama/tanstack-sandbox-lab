/** 真机验证家目录时共用的：放进去什么、每换一次机器核对什么 */
import { HOME_DIR } from '../src/lib/types'

export const expect = (ok: unknown, message: string) => {
  if (!ok) throw new Error(message)
}
export async function step<T>(name: string, task: () => Promise<T>): Promise<T> {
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

export const SETUP = `set -e
mkdir -p .ssh .config/app proj; chmod 700 .ssh; echo 假钥匙 > .ssh/id_test; chmod 600 .ssh/id_test
printf '{"user":"demo"}' > .config/app/login.json
git config --global credential.helper store; git config --global user.name t; git config --global user.email t@example.com
cd proj; git init -q -b main; echo 1 > a.txt; git add .; git commit -qm 1; cd ..; ln -s proj/a.txt link
printf '#!/bin/sh\\necho hi\\n' > .local/bin/hi; chmod +x .local/bin/hi
python3 -c "import sqlite3; c=sqlite3.connect('app.db'); c.execute('pragma journal_mode=wal'); c.execute('create table t(n integer)'); c.commit()"
printf 'cd ~/proj && setsid nohup python3 -m http.server 8090 >/dev/null 2>&1 &\\n' > startup.sh
echo 好了`

/** 每换一次机器都核对这些 */
export const CHECK = `set -e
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

/** 不停写：n 和 m 总在同一个事务里，存到一半就会对不上 */
export const WRITER = `cat > .writer.py <<'PY'
import sqlite3, time
c = sqlite3.connect('/home/me/app.db', timeout=30)
c.execute('create table if not exists m(n integer)'); n = 0
while True:
    n += 1
    with c: c.execute('insert into t values(?)', (n,)); c.execute('insert into m values(?)', (n,))
    time.sleep(0.005)
PY
setsid nohup python3 .writer.py >/dev/null 2>&1 & sleep 1`

/** 一条对话在自己的 worktree 里连着提交 40 次 */
export const commits = (name: string) =>
  `set -e; cd ~/proj; git worktree add -q ../wt-${name} -b ${name}; cd ../wt-${name}; for i in $(seq 40); do echo $i > ${name}-$i; git add .; git commit -qm $i; sleep 0.2; done`

export const CHECK_AFTER_CRASH = `${CHECK}
python3 -c "import sqlite3; c=sqlite3.connect('app.db'); a=c.execute('select count(*) from t').fetchone(); b=c.execute('select count(*) from m').fetchone(); assert a==b and a[0]>100, (a,b)"
for i in $(seq 20); do curl -sf http://127.0.0.1:8090/a.txt >/dev/null && break; sleep 1; done; curl -sf http://127.0.0.1:8090/a.txt >/dev/null || { cat ~/startup.log; ps aux | grep http.server; exit 1; }; echo "等了 $i 秒" && echo 'startup.sh 起的服务也回来了'`
