#!/bin/sh
# 构造干净部署目录（public/* 铺到根，保持面板硬编码路径）并部署到 EdgeOne Makers。
set -e
OUT=$(mktemp -d /tmp/btcloud-deploy.XXXXXX)
trap 'rm -rf "$OUT"' EXIT
cp -r public/* "$OUT/"
# 大于平台单文件上限的面板 zip 不进部署包，由云函数按原路径代理 GitHub Raw
rm -f "$OUT"/install/src/panel6.zip "$OUT"/install/update/LinuxPanel-*.zip
cp -r cloud-functions package.json "$OUT/"
PAGES_SOURCE=skills edgeone makers deploy "$OUT" -n btcloud --json
