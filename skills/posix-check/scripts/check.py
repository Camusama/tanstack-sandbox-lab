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


def write(path, text):
    with open(path, 'w') as file:
        file.write(text)


def sh(command, seconds):
    """跑完返回 True，到时间没跑完就连它起的程序一起停掉，返回 False"""
    job = subprocess.Popen(command, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
    try:
        output, _ = job.communicate(timeout=seconds)
    except subprocess.TimeoutExpired:
        os.killpg(job.pid, signal.SIGKILL)
        return False
    if job.returncode:
        raise RuntimeError(output.strip()[-200:])
    return True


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
    return {'right': count('照片') == 40, 'fingerprint': fingerprint()}


def files():
    os.mkdir('notes')
    for i in range(15):
        write(f'notes/{i}.md', f'第 {i} 条\n')
    return {'right': all(open(f'notes/{i}.md').read() == f'第 {i} 条\n' for i in range(15))}


def link():
    write('a.txt', '1')
    os.link('a.txt', 'b.txt')
    write('a.txt', '22')
    return {'right': open('b.txt').read() == '22' and os.stat('a.txt').st_nlink == 2}


def append():
    """往 50 MB 的日志末尾加 5 行，每行都要落盘"""
    with open('日志.log', 'ab') as file:
        for _ in range(5):
            file.write(b'line\n')
            file.flush()
            os.fsync(file.fileno())
    return {'right': os.path.getsize('日志.log') == LOG + 25}


def database():
    db = sqlite3.connect('book.db')
    db.execute('create table book(n)')
    for i in range(10):
        with db:
            db.execute('insert into book values(?)', (i,))
    right = db.execute('select count(*) from book').fetchone()[0] == 10 and db.execute('pragma integrity_check').fetchone()[0] == 'ok'
    return {'right': right}


def git():
    """最多等 30 秒"""
    finished = sh('git init -q repo && cd repo && for i in 1 2 3; do echo $i > $i.txt; git add .; git commit -qm $i; done', 30)
    return {'finished': finished}


def npm():
    """最多等 30 秒"""
    os.mkdir('app')
    write('app/package.json', '{"name":"app"}')
    return {'finished': sh('cd app && npm install --no-audit --no-fund express@5', 30)}


def same():
    """权限、软链接、同一台机器上的文件锁"""
    write('key', 'x')
    os.chmod('key', 0o600)
    os.symlink('key', 'link')
    with open('lock', 'w') as held, open('lock') as other:
        fcntl.flock(held, fcntl.LOCK_EX)
        try:
            fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
            locked = False
        except BlockingIOError:
            locked = True
    return {'mode': os.stat('key').st_mode & 0o777 == 0o600, 'link': os.readlink('link') == 'key', 'lock': locked}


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
    os.rename('照片', '照片-2026')
    write('/tmp/posix-renamed', str(time.time() - started))
    time.sleep(600)


def after():
    """换了机器以后看剩下什么"""
    db = sqlite3.connect('ledger.db')
    fine = db.execute('pragma integrity_check').fetchone()[0] == 'ok'
    return {'old': count('照片'), 'new': count('照片-2026'), 'fine': fine, 'rows': db.execute('select count(*) from ledger').fetchone()[0], 'fingerprint': fingerprint()}


if __name__ == '__main__':
    started = time.time()
    try:
        result = globals()[WHAT]()
    except Exception as error:
        result = {'right': False, 'error': str(error)[:200]}
    print(json.dumps({'seconds': time.time() - started, **result}, ensure_ascii=False))
    sys.stdout.flush()
    os._exit(0)
