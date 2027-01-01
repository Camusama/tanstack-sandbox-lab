"""从 s3fs 的日志里数它真的发给 R2 的请求。用法：s3fs-traffic.py <日志> <从第几个字节读起，空 = 只问现在到哪了>

只挑出方法、文件、状态码和时间。日志原文里有账号网址，不往外给。
日志不写是哪个线程发的，几个请求同时在路上时，按先发先回配对：个数和“等了多久”是准的，单个的耗时是大概的。
"""
import json
import os
import re
import sys
from datetime import datetime

PATH, SINCE = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else ''
KINDS = {
    'HeadRequest': 'HEAD', 'ListBucketRequest': 'LIST', 'GetObjectRequest': 'GET', 'PutRequest': 'PUT', 'PutHeadRequest': 'COPY',
    'DeleteRequest': 'DELETE', 'PreMultipartUploadRequest': 'POST', 'MultipartUploadComplete': 'POST', 'MultipartUploadContentPartSetup': 'PUT', 'MultipartUploadPartSetup': 'PUT',
}
LINE = re.compile(r'^(\S+) \[\w+\]\s+(\S+?):(\w+)\(\d+\): (.*)')


def read():
    kind, path, flying, done, wall, since = '', '', [], [], 0, 0
    with open(PATH, 'rb') as log:
        log.seek(int(SINCE))
        for raw in log:
            line = LINE.match(raw.decode(errors='replace'))
            if not line:
                continue
            at = datetime.fromisoformat(line[1].replace('Z', '+00:00')).timestamp()
            where, text = line[3], line[4]
            if where in KINDS:
                found = re.search(r'\[t?path=([^\]]*)\]', text)
                kind, path = KINDS[where], found[1] if found else path
            elif where == 'url_to_host' and kind:
                if not flying:
                    since = at
                flying.append((at, kind, path))
            elif where == 'RequestPerform' and 'HTTP response code' in text and flying:
                start, what, name = flying.pop(0)
                done.append({'at': round(start * 1000), 'method': what, 'path': name, 'status': int(re.search(r'code (\d+)', text)[1]), 'ms': round((at - start) * 1000)})
                if not flying:
                    wall += at - since
    calls = {}
    for one in done:
        sum_ = calls.setdefault(one['method'], {'method': one['method'], 'count': 0, 'ms': 0})
        sum_['count'] += 1
        sum_['ms'] += one['ms']
    # 每条命令都开一个终端，它先读这些。算在总数里，但不占列出来的那几条
    shown = [one for one in done if not one['path'].endswith(('/.bashrc', '/.profile', '/.bash_profile', '/.bash_login'))]
    return {'calls': sorted(calls.values(), key=lambda c: -c['count']), 'waitedMs': round(wall * 1000), 'first': shown[:12], 'shell': len(done) - len(shown)}


mark = str(os.path.getsize(PATH))
print(json.dumps({'mark': mark, 'traffic': read() if SINCE else None}, ensure_ascii=False))
