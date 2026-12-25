#!/bin/sh
# 构造干净部署目录（public/* 铺到根，保持面板硬编码路径）并部署到 EdgeOne Makers。
set -e
OUT=$(mktemp -d /tmp/btcloud-deploy.XXXXXX)
trap 'rm -rf "$OUT"' EXIT
cp -r public/* "$OUT/"
cp -r cloud-functions package.json "$OUT/"
PAGES_SOURCE=skills edgeone makers deploy "$OUT" -n btcloud --json
