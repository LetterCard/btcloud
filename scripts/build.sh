#!/bin/sh
# 生成 EO 部署目录：public/* 铺到根，排除大 zip（由 COS 303 直链分发），小脚本随静态站直出
set -e
OUT=.edgeone-dist
rm -rf "$OUT"
mkdir -p "$OUT"
cp -r public/* "$OUT/"
rm -rf "$OUT/file" "$OUT/admin"
rm -f "$OUT"/install/src/panel6.zip "$OUT"/install/update/LinuxPanel-*.zip
cp -r cloud-functions package.json "$OUT/"
echo "已生成 $OUT"
