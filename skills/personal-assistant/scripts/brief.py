"""出一份简报：天气加今天的热门新闻，记进 briefs.jsonl。"""
import json, pathlib, time, urllib.request

HOME = pathlib.Path(__file__).parent


def get(url):
    with urllib.request.urlopen(url, timeout=8) as reply:
        return json.load(reply)


def weather():
    now = get("https://api.open-meteo.com/v1/forecast?latitude=31.23&longitude=121.47&current=temperature_2m,relative_humidity_2m")["current"]
    return f"上海 {now['temperature_2m']} 度，湿度 {now['relative_humidity_2m']}%"


def news():
    top = get("https://hacker-news.firebaseio.com/v0/topstories.json")[0]
    return get(f"https://hacker-news.firebaseio.com/v0/item/{top}.json")["title"]


started = time.time()
parts = []
for name, part in (("天气", weather), ("头条", news)):
    try:
        parts.append(part())
    except Exception as error:  # 一样取不到，别的照出
        parts.append(f"{name}没取到（{type(error).__name__}）")
line = {"at": started, "text": "；".join(parts)}
with open(HOME / "briefs.jsonl", "a") as out:
    out.write(json.dumps(line, ensure_ascii=False) + "\n")
print(line["text"])
