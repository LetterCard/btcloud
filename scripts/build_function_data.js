// 生成云函数内联数据：从上游解析面板 API 路由与授权产品 ID，合并配置写入 cloud-functions/data.js。
// EO 云函数只打包 JS 模块，不附带 JSON 文件，因此必须内联为 JS 模块。
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2] || '';           // 上游 Release 解压目录（可选，不传则沿用现有数据）
const site = process.argv[3] || process.env.SITE_URL || '';
const cfg = JSON.parse(fs.readFileSync('cloud-functions/config.json', 'utf8'));
const dataFile = 'cloud-functions/data.js';

let routes = {}, productids = [];
if (src) {
  const s = fs.readFileSync(path.join(src, 'route/app.php'), 'utf8');
  const re = /Route::(get|post|any)\('([^']+)',\s*'([^']+)'\)/g;
  const add = (m, p, h) => {
    if (!h.startsWith('api/')) return;
    if (/wpanel|bt_monitor|En|EN|Windows|Btm|btm|getSoftList|get_version_en|updateLinuxEn/.test(p)) return;
    routes[`${m.toUpperCase()} ${p}`] = h;
  };
  for (const m of s.split("Route::group('authorization'")[0].matchAll(re)) add(m[1], m[2], m[3]);
  for (const prefix of ['authorization', 'api']) {
    const g = s.match(new RegExp(`Route::group\\('${prefix}',\\s*function\\s*\\(\\)\\s*\\{([\\s\\S]*?)\\n\\}\\);`));
    if (g) for (const m of g[1].matchAll(re)) add(m[1], `/${prefix}${m[2]}`, m[3]);
  }
  const api = fs.readFileSync(path.join(src, 'app/controller/Api.php'), 'utf8');
  productids = [...api.matchAll(/\$productids = \[([^\]]+)\];/g)]
    .map(m => [...m[1].matchAll(/"(\d+)"/g)].map(x => x[1]));
} else if (fs.existsSync(dataFile)) {
  const prev = fs.readFileSync(dataFile, 'utf8');
  routes = JSON.parse(prev.match(/export const ROUTES = (.*);/)[1]);
  productids = JSON.parse(prev.match(/export const PRODUCTIDS = (.*);/)[1]);
}

fs.writeFileSync(dataFile,
  '// 本文件由 scripts/build_function_data.js 从上游生成，请勿手改。\n' +
  `export const SITE_ORIGIN = ${JSON.stringify(site)};\n` +
  `export const GITHUB_REPO = ${JSON.stringify(process.env.GITHUB_REPO || cfg.github_repo || '')};\n` +
  `export const CFG = ${JSON.stringify(cfg)};\n` +
  `export const ROUTES = ${JSON.stringify(routes)};\n` +
  `export const PRODUCTIDS = ${JSON.stringify(productids)};\n`);
console.log(`已生成 data.js：${Object.keys(routes).length} 条路由`);
