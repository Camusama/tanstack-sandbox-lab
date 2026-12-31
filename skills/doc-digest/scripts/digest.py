#!/usr/bin/env python3
"""切块、并行调大模型逐块提炼，再合并成一份摘要。只用标准库。

结果写进 --out：每块一个文件，最后是 摘要.md。重跑时跳过做好的块。
标准输出是一行 JSON，进度写在标准错误里。
"""
import argparse
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

TEXT = {".md", ".txt", ".csv", ".json", ".log", ".html", ".py", ".js", ".ts", ".tsx", ".yaml", ".yml"}


def fail(code, message):
    print(message, file=sys.stderr)
    sys.exit(code)


def read_source(source):
    paths = sorted(p for p in source.rglob("*") if p.is_file() and p.suffix in TEXT) if source.is_dir() else [source]
    if not paths or not paths[0].is_file():
        fail(2, f"没有找到能读的文本：{source}")
    try:
        return [(str(p), p.read_text("utf-8")) for p in paths]
    except UnicodeDecodeError as error:
        fail(2, f"不是 UTF-8 文本：{error}")


def split(documents, size):
    """按行切，每块不超过 size 个字，并带上出自哪个文件。太长的一行从中间切开"""
    chunks, current, length = [], [], 0
    for name, text in documents:
        header = f"【{name}】\n"
        for line in [header, *text.splitlines(keepends=True)]:
            for start in range(0, len(line), size):
                part = line[start : start + size]
                if current and length + len(part) > size:
                    chunks.append("".join(current))
                    current, length = ([] if part is header else [header]), 0
                current.append(part)
                length += len(part)
    if current:
        chunks.append("".join(current))
    return chunks


class Model:
    """OpenAI 兼容接口，地址和钥匙按通用的环境变量名读"""

    def __init__(self):
        self.base = os.environ.get("OPENAI_BASE_URL", "").rstrip("/")
        self.key = os.environ.get("OPENAI_API_KEY", "")
        self.name = os.environ.get("OPENAI_MODEL", "")
        if not (self.base and self.key and self.name):
            fail(3, "没有大模型接口：需要 OPENAI_BASE_URL、OPENAI_API_KEY、OPENAI_MODEL")

    def ask(self, instruction, text):
        body = json.dumps(
            {
                "model": self.name,
                "messages": [{"role": "system", "content": instruction}, {"role": "user", "content": text}],
            }
        ).encode()
        request = urllib.request.Request(
            f"{self.base}/chat/completions",
            data=body,
            headers={"content-type": "application/json", "authorization": f"Bearer {self.key}"},
        )
        for attempt in range(3):
            try:
                with urllib.request.urlopen(request, timeout=180) as response:
                    answer = json.load(response)["choices"][0]["message"]["content"]
                if answer and answer.strip():
                    return answer.strip()
                problem = "回答是空的"
            except urllib.error.HTTPError as error:
                problem = f"HTTP {error.code} {error.read()[:200].decode('utf-8', 'replace')}"
                if error.code not in (408, 429) and error.code < 500:
                    break
            except (OSError, ValueError, LookupError, TypeError) as error:
                problem = str(error)
            if attempt < 2:
                time.sleep(2**attempt)
        raise RuntimeError(problem)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="文件或目录")
    parser.add_argument("--out", type=Path, default=Path("digest"), help="结果目录，默认 digest")
    parser.add_argument("--focus", default="", help="特别想知道什么")
    parser.add_argument("--chunk-chars", type=int, default=8000, help="每块多少字，默认 8000")
    parser.add_argument("--workers", type=int, default=4, help="同时处理几块，默认 4")
    parser.add_argument("--dry-run", action="store_true", help="只切块，不调大模型，不写文件")
    options = parser.parse_args()
    if options.chunk_chars < 500 or options.workers < 1:
        fail(2, "--chunk-chars 至少 500，--workers 至少 1")

    documents = read_source(options.source)
    chunks = split(documents, options.chunk_chars)
    report = {"files": len(documents), "chars": sum(len(text) for _, text in documents), "chunks": len(chunks)}
    if options.dry_run:
        print(json.dumps(report, ensure_ascii=False))
        return

    model = Model()
    options.out.mkdir(parents=True, exist_ok=True)
    focus = f"用户特别想知道：{options.focus}。" if options.focus else ""

    def digest(item):
        number, chunk = item
        # 内容或要求变了，文件名就变，不会拿到旧结果
        mark = hashlib.sha256((focus + chunk).encode()).hexdigest()[:8]
        path = options.out / f"{number:03d}-{mark}.md"
        if path.exists() and path.stat().st_size:
            return path, "skipped"
        try:
            answer = model.ask(f"提炼这段原文的要点，保留数字、人名和结论，不超过 300 字，不要编造。{focus}", chunk)
        except RuntimeError as error:
            print(f"第 {number} 块没做成：{error}", file=sys.stderr)
            return path, "failed"
        path.write_text(answer + "\n", "utf-8")
        print(f"第 {number}/{len(chunks)} 块好了", file=sys.stderr)
        return path, "done"

    with ThreadPoolExecutor(options.workers) as pool:
        results = list(pool.map(digest, enumerate(chunks, 1)))
    states = [state for _, state in results]
    report.update({state: states.count(state) for state in ("done", "skipped", "failed")})
    if report["failed"]:
        print(json.dumps(report, ensure_ascii=False))
        sys.exit(4)

    notes = "\n\n".join(path.read_text("utf-8") for path, _ in results)
    try:
        answer = model.ask(f"把这些分段要点合并成一份摘要：开头一句总结，再分点写，去掉重复，不要编造。{focus}", notes)
    except RuntimeError as error:
        fail(4, f"合并没做成：{error}")
    target = options.out / "摘要.md"
    target.write_text(answer + "\n", "utf-8")
    print(json.dumps({**report, "output": str(target)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
