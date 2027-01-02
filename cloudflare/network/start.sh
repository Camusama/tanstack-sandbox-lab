#!/bin/sh
# 官方的本机版不拦局域网地址，沙箱里的命令能直接连到这台电脑上的其他服务。这里补上：
# 局域网地址一律不许主动连，只留下它自己要用的那个端口（所有请求都从那里交给 Egress）。
set -e
args=" $* "
port=${args#* --http-egress-port }
iptables -A OUTPUT -p tcp --dport "${port%% *}" -j ACCEPT
iptables -A OUTPUT -d 10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16,100.64.0.0/10 -m conntrack --ctdir ORIGINAL -j REJECT
exec /proxy-everything "$@"
