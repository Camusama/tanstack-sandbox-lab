# 交接文档

> 任何人或 Agent 只读这一份就能接手。改了代码就更新这里，再 commit、push。
> 仓库是公开的：密钥、账号信息不许写进来。

最后更新：2026-12-30

## 在做什么

一个全部用 TanStack AI 搭的网页工作台：一条对话配一台沙箱机器，可以在
Sprites、E2B、Cloudflare 三家之间切换。功能组织参考
[hatch-os-lab](https://github.com/Camusama/hatch-os-lab)，但不做它的 OS 部分。

## 主人定过的事

- 新起项目，全站用 TanStack 这一套；hatch-os-lab 只参考功能，不改它。
- 不用自己实现 OS，三家沙箱都真正跑起来就行。
- 代码放 GitHub Camusama 账号下的独立仓库，**公开**。每次改完都 commit 并 push。
- 提交信息和 PR 不加 AI 署名。
- Cloudflare 这家**先在本机跑来调试，不部署**到主人的账号。要部署先问。
- Sprites、E2B、模型网关的密钥从 hatch-os-lab 本机的 `.env` 复制到本项目的 `.env`，主人同意过。
- 跟主人用中文沟通。

## 现在到哪一步

- [x] 选型、协议、存储层代码
- [x] 机器层、agent、接口代码（还没真跑过）
- [ ] 页面
- [ ] 三家逐一真实验证
- [ ] README

## 本机 docker

Cloudflare 本地调试要 docker。用的是 colima 的 default 实例，每条命令都要显式写
`DOCKER_HOST=unix://$HOME/.colima/default/docker.sock`。本机默认的 docker context 是主人自己的
homelab，不许碰。
