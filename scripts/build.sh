#!/bin/sh
# 生成 EO 部署目录：public/* 铺到根，排除大 zip（由 COS 303 直链分发），小脚本随静态站直出
set -e
OUT=.edgeone-dist
rm -rf "$OUT"
mkdir -p "$OUT"
cp -r public/* "$OUT/"
rm -rf "$OUT/file"
rm -f "$OUT"/install/src/panel6.zip "$OUT"/install/update/LinuxPanel-*.zip
cp -r cloud-functions edge-functions package.json "$OUT/"
# 构建时注入 SITE_URL，Fork 后无需手改源码中的域名
if [ -n "$SITE_URL" ]; then
  SITE_URL="$SITE_URL" node -e '
const fs=require("fs"),path=require("path");
const site=process.env.SITE_URL.replace(/\/+$/,"");
for(const f of ["index.html","install/install_panel.sh","install/public.sh","install/update6.sh","install/update_panel.sh"]){
  const p=path.join(".edgeone-dist",f);
  if(!fs.existsSync(p))continue;
  let s=fs.readFileSync(p,"utf8");
  s=s.replace(/http:\/\/www\.example\.com/g,site).replace(/http:\\\/\\\/www\.example\.com/g,site.replace(/\//g,"\\/"));
  fs.writeFileSync(p,s);
}
console.log("已按 SITE_URL 替换域名:",site);
'
else
  echo "提示：未设置 SITE_URL，产物保留占位域名 http://www.example.com（EO 部署需配置 SITE_URL）"
fi
echo "已生成 $OUT"
