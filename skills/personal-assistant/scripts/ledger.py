"""记账本：账存在机器自己盘上的 SQLite，会被故意弄坏，再退回存档。"""
import json, os, pathlib, sqlite3
from http.server import BaseHTTPRequestHandler, HTTPServer

BOOK = pathlib.Path(__file__).parent / "ledger.db"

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
        self.reply(summary())

    def log_message(self, *_):
        pass


HTTPServer(("0.0.0.0", 8080), Ledger).serve_forever()
