#!/bin/sh
# 生成 EO 部署目录：静态资源铺到根；/install/* 全部由云函数处理（脚本按 EO 变量 SITE_URL 现场替换，大包 303 到 COS）
set -e
OUT=.edgeone-dist
rm -rf "$OUT"
mkdir -p "$OUT"
cp -r public/* "$OUT/"
rm -rf "$OUT/file" "$OUT/install"
node scripts/build_function_data.js
node -e '
const fs=require("fs");
const up=JSON.parse(fs.readFileSync("cloud-functions/upstream.json","utf8"));
const p=".edgeone-dist/index.html";
if(fs.existsSync(p)){
  const s=fs.readFileSync(p,"utf8").replace(/__NEW_VERSION__/g,up.version||"");
  fs.writeFileSync(p,s);
}
'
cp -r cloud-functions edge-functions package.json "$OUT/"
echo "已生成 $OUT"
