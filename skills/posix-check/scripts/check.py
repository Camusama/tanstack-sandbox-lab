#!/usr/bin/env python3
"""在一个目录里做一件平常的事，量多久、对不对。用法：check.py <目录> <哪一项>

标准输出是一行 JSON。脚本不知道、也不判断自己在哪种盘上。
"""
import fcntl
import hashlib
import json
import os
import random
import signal
import sqlite3
import subprocess
import sys
import threading
import time

ROOT, WHAT = sys.argv[1:3]
LOG = 50 << 20
os.makedirs(ROOT, exist_ok=True)
os.chdir(ROOT)
os.environ.update(GIT_AUTHOR_NAME='a', GIT_AUTHOR_EMAIL='a@a', GIT_COMMITTER_NAME='a', GIT_COMMITTER_EMAIL='a@a', npm_config_cache='/tmp/posix-npm')
# ~/.local/bin 也在 ~ 里，不去那里找命令，量到的就只是这件事本身
os.environ['PATH'] = ':'.join(p for p in os.environ['PATH'].split(':') if not p.startswith('/home/me'))


def write(path, text):
    with open(path, 'w') as file:
        file.write(text)


DID = []


def sh(command, seconds=300, show=None):
    """跑一条命令，把它和返回、时间记下来给页面看。返回 (做完没有, 输出)；到时间没做完就连它起的程序一起停掉"""
    started = time.time()
    job = subprocess.Popen(['bash', '-c', command], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
    try:
        output, _ = job.communicate(timeout=seconds)
        late = False
    except subprocess.TimeoutExpired:
        os.killpg(job.pid, signal.SIGKILL)
        output, late = job.communicate()[0] + f'\n（{seconds} 秒没做完，停掉了）', True
    did(show or command, output.strip() or ('' if job.returncode == 0 else f'退出码 {job.returncode}'), started)
    if job.returncode and not late:
        raise RuntimeError(output.strip()[-200:])
    return not late, output.strip()


def did(what, out, started):
    DID.append({'at': round(started * 1000), 'ms': round((time.time() - started) * 1000), 'what': what, 'out': out[-500:]})


def count(folder):
    try:
        return len(os.listdir(folder))
    except FileNotFoundError:
        return None


def fingerprint():
    """开始时放的那些文件的内容。照片在哪个文件夹都算，后来往日志里加的不算"""
    total = hashlib.sha256(open('说明.md', 'rb').read())
    with open('日志.log', 'rb') as file:
        total.update(file.read(LOG))
    found = {}
    for folder in ('照片', '照片-2026'):
        for name in os.listdir(folder) if os.path.isdir(folder) else []:
            found[name] = open(f'{folder}/{name}', 'rb').read()
    for name in sorted(found):
        total.update(name.encode() + found[name])
    return total.hexdigest()[:8]


def start():
    """两边开始时放一模一样的文件：说明、50 MB 日志、40 张照片"""
    started = time.time()
    write('说明.md', '开始时两边放的是同一份文件。\n')
    with open('日志.log', 'wb') as file:
        file.write(random.Random(1).randbytes(1 << 20) * (LOG >> 20))
    os.mkdir('照片')
    names = list(range(40))

    def work():
        while names:
            try:
                i = names.pop()
            except IndexError:
                return
            with open(f'照片/{i}.jpg', 'wb') as file:
                file.write(random.Random(i).randbytes(20000))

    workers = [threading.Thread(target=work) for _ in range(20)]
    [worker.start() for worker in workers]
    [worker.join() for worker in workers]
    did('# 同一段程序、同一个随机种子，所以两边内容一模一样\n写 说明.md、日志.log（50 MB）、照片/0.jpg 到 39.jpg（20 个一起写）', '', started)
    sh('ls -lh; ls 照片 | wc -l')
    return {'right': count('照片') == 40, 'fingerprint': fingerprint()}


def files():
    sh('mkdir notes && for i in $(seq 15); do echo "第 $i 条" > notes/$i.md; done')
    _, text = sh('cat notes/*.md | sort -V')
    return {'right': text.split('\n') == [f'第 {i} 条' for i in range(1, 16)]}


def link():
    _, text = sh('echo 1 > a.txt && ln a.txt b.txt && echo 22 > a.txt && cat b.txt')
    return {'right': text == '22'}


def append():
    sh('for i in 1 2 3 4 5; do echo line | dd of=日志.log oflag=append conv=notrunc,fsync status=none; done')
    return {'right': os.path.getsize('日志.log') == LOG + 25}


BOOK = """python3 - <<'PY'
import sqlite3
db = sqlite3.connect('book.db')
db.execute('create table book(n)')
for n in range(10):
    with db:
        db.execute('insert into book values(?)', (n,))
print(db.execute('select count(*) from book').fetchone()[0], db.execute('pragma integrity_check').fetchone()[0])
PY"""


def database():
    return {'right': sh(BOOK)[1] == '10 ok'}


def git():
    """最多等 30 秒"""
    return {'finished': sh('git init -q repo && cd repo && for i in 1 2 3; do echo $i > $i.txt; git add .; git commit -qm $i; done; git log --oneline', 30)[0]}


TOGETHER = """cd team
save() {
  echo $1 > $1.txt
  until git add $1.txt && git commit -qm "$1" $1.txt; do sleep 0.3; done 2>>../team-$1.log
  echo "$1 提交好了"
}
for who in 甲 乙 丙 丁; do save $who & done
wait"""


def together():
    """4 个一起往同一个仓库提交，抢不到锁就再试，最多 30 秒"""
    sh('git init -q team && cd team && git commit -q --allow-empty -m 开始')
    finished, text = sh(TOGETHER, 30)
    return {'finished': finished, 'saved': text.count('提交好了'), 'seconds': DID[-1]['ms'] / 1000}


def npm():
    """最多等 30 秒"""
    return {'finished': sh('mkdir app && cd app && npm init -y >/dev/null && npm install --no-audit --no-fund express@5', 30)[0]}


def swap():
    """程序更新配置都是这么做的：写个临时文件，再改名盖上去。另外 12 个一直在读，应该永远读得到完整的一份。出错要碰巧，所以最多试 60 秒，碰上就停"""
    write('config.json', '0' * 5000)
    until, seen, lock = time.time() + 60, {'reads': 0, 'missing': 0, 'broken': 0, 'writes': 0}, threading.Lock()
    when = []
    started = time.time()

    def going():
        return time.time() < until and not seen['missing'] and not seen['broken']

    def read():
        while going():
            try:
                text = open('config.json').read()
                what = 'reads' if len(text) == 5000 and len(set(text)) == 1 else 'broken'
            except FileNotFoundError:
                what = 'missing'
                when.append(time.strftime('%H:%M:%S'))
            with lock:
                seen[what] += 1

    readers = [threading.Thread(target=read) for _ in range(12)]
    [reader.start() for reader in readers]
    while going():
        write('config.tmp', str(seen['writes'] % 10) * 5000)
        os.replace('config.tmp', 'config.json')
        seen['writes'] += 1
        time.sleep(0.05)
    [reader.join() for reader in readers]
    did(
        '# 一个一直更新\nwhile true; do echo 新内容 > config.tmp; mv config.tmp config.json; sleep 0.05; done\n# 同时 12 个一直读\nwhile true; do cat config.json; done',
        f"{time.time() - started:.0f} 秒里更新 {seen['writes']} 次，读到 {seen['reads']} 次完整的，{seen['broken']} 次不完整的，{seen['missing']} 次报错"
        + (f"\n{when[0]} cat: config.json: No such file or directory" if when else ''),
        started,
    )
    return seen


def same():
    """权限、软链接、同一台机器上的文件锁"""
    _, text = sh('echo x > key && chmod 600 key && ln -s key link && stat -c %a key && readlink link && flock lock -c "flock -n lock -c true && echo 没锁住 || echo 锁住了"')
    lines = text.split('\n')
    return {'mode': lines[0] == '600', 'link': lines[1:2] == ['key'], 'lock': lines[2:3] == ['锁住了']}


def rename():
    """一直在后台跑，等着被断掉"""
    def book():
        db = sqlite3.connect('ledger.db')
        db.execute('create table ledger(n)')
        for n in range(1, 100000):
            with db:
                db.execute('insert into ledger values(?)', (n,))
            write('/tmp/posix-count', str(n))
            time.sleep(0.2)

    threading.Thread(target=book, daemon=True).start()
    while not os.path.exists('/tmp/posix-count'):
        time.sleep(0.1)
    started = time.time()
    write('/tmp/posix-started', '')
    subprocess.run(['mv', '照片', '照片-2026'], check=True)
    write('/tmp/posix-renamed', str(time.time() - started))
    time.sleep(600)


def after():
    """换了机器以后看剩下什么"""
    db = sqlite3.connect('ledger.db')
    fine = db.execute('pragma integrity_check').fetchone()[0] == 'ok'
    sh('ls 照片 2>/dev/null | wc -l; ls 照片-2026 2>/dev/null | wc -l')
    return {'old': count('照片'), 'new': count('照片-2026'), 'fine': fine, 'rows': db.execute('select count(*) from ledger').fetchone()[0], 'fingerprint': fingerprint()}


if __name__ == '__main__':
    started = time.time()
    try:
        result = globals()[WHAT]()
    except Exception as error:
        result = {'right': False, 'error': str(error)[:200]}
    print(json.dumps({'seconds': time.time() - started, 'did': DID, **result}, ensure_ascii=False))
    sys.stdout.flush()
    os._exit(0)
