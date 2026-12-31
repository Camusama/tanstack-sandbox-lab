---
name: doc-digest
description: 给工作区里的长文本或一整个目录的文本写摘要。用户要求读完、总结、提炼多个文件或长文时使用。脚本切块、并行调大模型逐块提炼，再合并成一份。
compatibility: 需要沙箱、Python 3，以及大模型接口（OPENAI_BASE_URL、OPENAI_API_KEY、OPENAI_MODEL）
metadata:
  model: required
---

# 长文摘要

由脚本调大模型读原文，你只读最后的摘要。不要自己把原文读进对话，文件不大也一样。

1. 跑脚本。用户有特别想知道的，用 `--focus` 写上：
   `scripts/digest.py <文件或目录> --out digest --focus "用户关心什么"`
2. 读 `digest/摘要.md`，把要点告诉用户，并说明完整内容在哪。

- 每块的结果各存一个文件。中途断了用同样的参数再跑一次，做完的会跳过。
- 加 `--dry-run` 只看会切成几块，不调大模型。
- 路径相对工作区。只读 UTF-8 文本。
- 退出码：0 成功，2 参数或文件不对，3 没有大模型接口，4 有的块没做成（再跑一次只补这些）。
