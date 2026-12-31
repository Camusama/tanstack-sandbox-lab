"""记账本：账存在机器自己盘上的 SQLite，每记一笔往 R2 备份一份。R2 挂在哪由第一个参数说。"""
import json, os, pathlib, shutil, sqlite3, sys
from http.server import BaseHTTPRequestHandler, HTTPServer

BOOK = pathlib.Path(__file__).parent / "ledger.db"
BACKUP = pathlib.Path(sys.argv[1]) / "ledger.db"

if not BOOK.exists() and BACKUP.exists():
    shutil.copyfile(BACKUP, BOOK)
db = sqlite3.connect(BOOK)
db.execute("create table if not exists spent (item text, amount real)")
db.commit()


def summary():
    count, total = db.execute("select count(*), coalesce(sum(amount), 0) from spent").fetchone()
    return {"count": count, "total": total, "pid": os.getpid()}


class Ledger(BaseHTTPRequestHandler):
    def reply(self, body):
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply(summary())

    def do_POST(self):
        entry = json.loads(self.rfile.read(int(self.headers["content-length"])))
        db.execute("insert into spent values (?, ?)", (entry["item"], entry["amount"]))
        db.commit()
        shutil.copyfile(BOOK, BACKUP)
        self.reply(summary())

    def log_message(self, *_):
        pass


HTTPServer(("0.0.0.0", 8080), Ledger).serve_forever()
