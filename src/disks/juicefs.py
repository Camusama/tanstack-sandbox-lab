"""在机器里用 root 跑：把 JuiceFS 挂成家目录，并把它的元数据一版一版发布到 R2。

JuiceFS 的文件内容切成块放 R2，元数据（文件名、权限、哪个文件由哪些块组成）在本机的 SQLite 里。
写进去的块先落在机器盘上，再在后台上传，所以快；危险也在这里：元数据要是先到了 R2，机器这时没了，
它就会指着从来没传上去的块，文件就坏了。所以每一版都按这个顺序来：
    1. 给元数据拍一张快照   2. 等快照用到的块都传完   3. 才把快照传上去
这样 R2 上的每一版都是完整的，机器什么时候没了都一样，最多少最后几秒。
"""
import fcntl, glob, gzip, hashlib, hmac, http.client, json, os, shutil, sqlite3, subprocess, sys, time
from datetime import datetime, timezone
from urllib.parse import quote, urlsplit

LAB = '/opt/lab'
ROOT = f'{LAB}/home'
JUICEFS = f'{LAB}/juicefs'
DB = f'{ROOT}/meta.db'
# 整块盘挂在这里，家目录是它里面的 home 文件夹，再绑到 /home/me。
# 不能直接把盘挂成家目录：JuiceFS 在盘的最上层占了 .config 这几个名字，而登录状态大多存在 ~/.config
VOLUME = f'{ROOT}/volume'
HOME = f'{VOLUME}/home'
META = f'sqlite3://{DB}'
CONFIG = f'{ROOT}/config.json'
LAST = f'{ROOT}/last.json'
KEEP = 5
TRASH_DAYS = 2


def load(path, default=None):
    try:
        with open(path) as file:
            return json.load(file)
    except FileNotFoundError:
        return default


def store(path, value):
    with open(f'{path}.new', 'w', opener=lambda p, flags: os.open(p, flags, 0o600)) as file:
        json.dump(value, file)
    os.replace(f'{path}.new', path)


def s3(config, method, key, body=b''):
    """S3 的签名 V4。只用得到三个动作，不为它装一个包"""
    url = urlsplit(config['bucket'])
    path = quote(f"{url.path}/{config['volume']}/{key}")
    now = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    digest = hashlib.sha256(body).hexdigest()
    headers = {'host': url.netloc, 'x-amz-content-sha256': digest, 'x-amz-date': now, 'x-amz-security-token': config['session_token']}
    names = ';'.join(sorted(headers))
    request = '\n'.join([method, path, '', *(f'{name}:{headers[name]}' for name in sorted(headers)), '', names, digest])
    scope = f'{now[:8]}/auto/s3/aws4_request'
    secret = f"AWS4{config['secret_key']}".encode()
    for part in scope.split('/'):
        secret = hmac.new(secret, part.encode(), hashlib.sha256).digest()
    text = '\n'.join(['AWS4-HMAC-SHA256', now, scope, hashlib.sha256(request.encode()).hexdigest()])
    signature = hmac.new(secret, text.encode(), hashlib.sha256).hexdigest()
    headers['authorization'] = f"AWS4-HMAC-SHA256 Credential={config['access_key']}/{scope}, SignedHeaders={names}, Signature={signature}"
    for attempt in range(4):
        try:
            connection = http.client.HTTPSConnection(url.netloc, timeout=60)
            connection.request(method, path, body or None, headers)
            response = connection.getresponse()
            data = response.read()
            if response.status < 300:
                return data
            error = f'R2 {method} {key} 失败（{response.status}）{data[:200].decode(errors="replace")}'
            if response.status < 500 and response.status != 429:
                break
        except OSError as problem:
            error = f'R2 {method} {key} 失败（{problem}）'
        time.sleep(2**attempt / 2)
    raise RuntimeError(error)


def run(*command, **options):
    done = subprocess.run(command, capture_output=True, text=True, **options)
    if done.returncode:
        raise RuntimeError(f'{" ".join(command[:2])}：{(done.stderr or done.stdout).strip()[-400:]}')


def checkpoint(generation, number):
    return f'checkpoints/{generation:08d}/{number:08d}.db.gz'


def signature(db):
    """家目录变没变。JuiceFS 每隔十几秒的心跳也写库，那不算"""
    counters = db.execute("SELECT name, value FROM jfs_counter WHERE name IN ('nextChunk', 'usedSpace', 'totalInodes') ORDER BY name").fetchall()
    return [counters, db.execute('SELECT count(*), max(ctime * 1000 + ctimensec), total(ctime) FROM jfs_node').fetchone()]


def publish(force=False):
    with open(f'{ROOT}/publish.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        config, last = load(CONFIG), load(LAST, {'number': 0, 'signature': None})
        snapshot = f'{ROOT}/snapshot.db'
        for leftover in glob.glob(f'{snapshot}*'):
            os.remove(leftover)
        source, copy = sqlite3.connect(DB, timeout=30), sqlite3.connect(snapshot)
        source.backup(copy)
        source.close()
        now = json.loads(json.dumps(signature(copy)))
        copy.close()
        if now == last['signature'] and not force:
            return False
        # 快照拍下时已经在等上传的块。后来的不用等，它们属于下一版
        waiting = [path for path in glob.glob(f'{ROOT}/cache/*/rawstaging/**', recursive=True) if os.path.isfile(path) and not path.endswith('.tmp')]
        deadline = time.time() + 1500
        while waiting := [path for path in waiting if os.path.exists(path)]:
            if time.time() > deadline:
                raise RuntimeError(f'还有 {len(waiting)} 块没传到 R2')
            time.sleep(0.05)
        with open(snapshot, 'rb') as file:
            data = gzip.compress(file.read(), 1)
        number = last['number'] + 1
        s3(config, 'PUT', checkpoint(config['generation'], number), data)
        store(LAST, {'number': number, 'signature': now, 'at': time.time()})
        if number > KEEP:
            s3(config, 'DELETE', checkpoint(config['generation'], number - KEEP))
        return True


def mounted(at):
    with open('/proc/self/mounts') as file:
        found = [line.split()[2] for line in file if line.split()[1] == at]
    try:
        os.statvfs(at)  # 每次都要问挂载程序，它死了这里会报错。os.stat 会读到系统记着的旧答案
    except OSError:
        return False
    return bool(found) and found[-1] == 'fuse.juicefs'


def unmount(at):
    while subprocess.run(['umount', '-l', at], capture_output=True).returncode == 0:
        pass


def looping():
    try:
        with open(f'{ROOT}/loop.pid') as file, open(f'/proc/{int(file.read())}/cmdline') as command:
            return 'juicefs.py' in command.read()
    except (OSError, ValueError):
        return False


def up():
    """该在的都起来：挂载、发布。已经在的不动"""
    config = load(CONFIG)
    at = config['mountpoint']
    if not mounted(at):
        unmount(at)
        unmount(VOLUME)
        os.makedirs(VOLUME, exist_ok=True)
        os.makedirs(at, exist_ok=True)
        # 没挂上时，这个空目录写不进东西，不会有文件悄悄留在机器里
        subprocess.run(['chattr', '+i', at], capture_output=True)
        run(
            JUICEFS, 'mount', '-d', '--writeback', '--cache-dir', f'{ROOT}/cache', '--cache-size', '4G', '--buffer-size', '64M',
            '--attr-cache', '60', '--entry-cache', '60', '--dir-entry-cache', '60', '--max-uploads', '150',
            '--backup-meta', '0', '--no-usage-report', '--log', f'{LAB}/juicefs.log', '-o', 'allow_other', META, VOLUME,
            stdin=subprocess.DEVNULL,
        )
        if mounted(VOLUME):
            os.makedirs(HOME, exist_ok=True)
            run('mount', '--bind', HOME, at)
        if not mounted(at):
            raise RuntimeError('JuiceFS 没挂上')
    if not looping():
        with open(f'{LAB}/publish.log', 'a') as log:
            loop = subprocess.Popen([sys.executable, __file__, 'loop'], stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True, cwd='/')
        with open(f'{ROOT}/loop.pid', 'w') as file:
            file.write(str(loop.pid))


def use_key(config):
    """钥匙是短期的，写进 JuiceFS 的设置里，正在跑的挂载十几秒内会自己换上"""
    run(JUICEFS, 'config', META, '--yes', '--access-key', config['access_key'], '--secret-key', config['secret_key'], '--session-token', config['session_token'])


def attach(config):
    """换到这台机器：取回最新一版元数据，挂上，马上发布这台自己的第一版"""
    if os.path.exists(CONFIG):
        detach()
    # 上次可能断在半路
    unmount(config['mountpoint'])
    unmount(VOLUME)
    shutil.rmtree(ROOT, ignore_errors=True)
    os.makedirs(ROOT, mode=0o700)
    fresh = not config['checkpoint']
    if fresh:
        keys = {'ACCESS_KEY': config['access_key'], 'SECRET_KEY': config['secret_key'], 'SESSION_TOKEN': config['session_token']}
        run(JUICEFS, 'format', '--storage', 's3', '--bucket', config['bucket'], '--trash-days', str(TRASH_DAYS), '--block-size', '1M', '--force', META, config['volume'], env={**os.environ, **keys})
    else:
        with open(DB, 'wb') as file:
            file.write(gzip.decompress(s3(config, 'GET', config['checkpoint'])))
        db = sqlite3.connect(DB)
        with db:
            # 上一台机器可能还传过几块没来得及发布的，块的编号跳过去，两台不会写到同一个名字上
            db.execute("UPDATE jfs_counter SET value = value + 1000000 WHERE name = 'nextChunk'")
            # 上一台机器上的锁和会话都不作数了
            db.execute('DELETE FROM jfs_flock')
            db.execute('DELETE FROM jfs_plock')
            db.execute('UPDATE jfs_session2 SET expire = 1')
            # 两家机器的用户编号不一样
            old = db.execute("SELECT uid, gid FROM jfs_node WHERE inode = (SELECT inode FROM jfs_edge WHERE parent = 1 AND name = CAST('home' AS BLOB))").fetchone()
            for column, before, after in zip(('uid', 'gid'), old, (config['uid'], config['gid'])):
                db.execute(f'UPDATE jfs_node SET {column} = ? WHERE {column} = ?', (after, before))
        db.close()
        use_key(config)
    store(CONFIG, config)
    up()
    if fresh:
        at = config['mountpoint']
        subprocess.run(['cp', '-a', '/etc/skel/.', at], check=True)
        subprocess.run(['chown', '-R', f"{config['uid']}:{config['gid']}", at], check=True)
    publish(force=True)
    if not fresh:
        warm_up()


def warm_up():
    """不用等它：要用的文件随时能读，只是第一次要现取。小文件一个个取很慢，所以趁早在后台一起取到机器盘上"""
    db = sqlite3.connect(DB)
    used = db.execute("SELECT value FROM jfs_counter WHERE name = 'usedSpace'").fetchone()[0]
    db.close()
    if used < 3 << 30:
        subprocess.Popen([JUICEFS, 'warmup', '--threads', '100', HOME], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, cwd='/')


def release(*command):
    """刚停掉的程序要一会儿才松手，占着就再试"""
    until = time.time() + 30
    while True:
        try:
            return run(*command)
        except RuntimeError:
            if time.time() > until:
                raise
            time.sleep(0.5)


def detach():
    """已经没人在用了：发布最后一版，卸下来，机器里不留东西"""
    config = load(CONFIG)
    publish()
    try:
        with open(f'{ROOT}/loop.pid') as file:
            if looping():
                os.kill(int(file.read()), 15)
    except OSError:
        pass
    # 刚换上就又要换走时，后台还在预取，它占着盘
    subprocess.run(['pkill', '-f', f'^{JUICEFS} warmup'])
    release('umount', config['mountpoint'])
    release(JUICEFS, 'umount', VOLUME)
    shutil.rmtree(ROOT)


def empty_trash():
    """JuiceFS 自己要连开一小时才清一次回收站，机器常常开不了那么久"""
    trash = f'{VOLUME}/.trash'
    for name in os.listdir(trash):
        if time.time() - datetime.strptime(name, '%Y-%m-%d-%H').replace(tzinfo=timezone.utc).timestamp() > (TRASH_DAYS * 24 + 1) * 3600:
            shutil.rmtree(f'{trash}/{name}', ignore_errors=True)


def loop():
    try:
        empty_trash()
    except (OSError, ValueError) as error:
        print('回收站没清', error, flush=True)
    watch = None
    version = None
    while True:
        started = time.time()
        try:
            watch = watch or sqlite3.connect(DB, timeout=30)
            now = watch.execute('PRAGMA data_version').fetchone()[0]
            if now != version:
                publish()
                version = now
        except Exception as error:  # 断网之类的，下一轮再来
            print(datetime.now().isoformat(timespec='seconds'), error, flush=True)
        # 文件多了，拍一张要久一点，就隔久一点
        time.sleep(max(1, 2 * (time.time() - started)))


def main(action, *owner):
    if action == 'attach':
        attach({**json.load(sys.stdin), **dict(zip(('uid', 'gid'), map(int, owner)))})
    elif action == 'renew':
        config = {**load(CONFIG), **json.load(sys.stdin)}
        store(CONFIG, config)
        use_key(config)
    elif action == 'status':
        config = load(CONFIG)
        if config:
            fine = mounted(config['mountpoint']) and looping()
            print(json.dumps({'volume': config['volume'], 'generation': config['generation'], 'fine': fine}))
        else:
            print('null')
    else:
        {'up': up, 'publish': publish, 'detach': detach, 'loop': loop}[action]()


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except RuntimeError as problem:
        sys.exit(str(problem))
