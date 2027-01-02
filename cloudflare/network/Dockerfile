# 本机跑时管容器网络的那个小容器，官方的镜像加一道规则。线上没有它，Cloudflare 自己管
# 版本是 wrangler 4.177.0 里写着的那个，升级 wrangler 时一起看
FROM cloudflare/proxy-everything:3cb1195@sha256:0ef6716c52430096900b150d84a3302057d6cd2319dae7987128c85d0733e3c8
COPY start.sh /start.sh
ENTRYPOINT ["/bin/sh", "/start.sh"]
