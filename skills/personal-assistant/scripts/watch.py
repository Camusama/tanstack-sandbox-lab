"""盯价格：每两秒看一次，低于心理价就记下来。店是模拟的，什么时候降价写在 sale.json 里。"""
import json, os, pathlib, time

HOME = pathlib.Path(__file__).parent
WANT = 800


def price():
    try:
        sale = json.loads((HOME / "sale.json").read_text())
    except FileNotFoundError:
        return 1299
    return 699 if sale["from"] <= time.time() < sale["to"] else 1299


while True:
    now = price()
    with open(HOME / "checks.jsonl", "a") as out:
        out.write(json.dumps({"at": time.time(), "price": now, "hit": now <= WANT, "pid": os.getpid()}) + "\n")
    time.sleep(2)
