// 生成云函数内联数据：读取 cloud-functions/upstream.json 并内联 public/install 脚本，
// 输出 cloud-functions/data.js（构建产物，不入库）。
// 带 --sync <上游解压目录> 时先重新解析上游 route/app.php 与 Api.php 更新 upstream.json。
import fs from 'node:fs';
import path from 'node:path';

const UP_FILE = 'cloud-functions/upstream.json';
const DATA_FILE = 'cloud-functions/data.js';
const up = JSON.parse(fs.readFileSync(UP_FILE, 'utf8'));

const argv = process.argv.slice(2);
const si = argv.indexOf('--sync');
if (si >= 0) {
  const src = argv[si + 1] || '';
  const s = fs.readFileSync(path.join(src, 'route/app.php'), 'utf8');
  const re = /Route::(get|post|any)\('([^']+)',\s*'([^']+)'\)/g;
  const routes = {};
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
  up.routes = routes;
  up.productids = [...api.matchAll(/\$productids = \[([^\]]+)\];/g)]
    .map(m => [...m[1].matchAll(/"(\d+)"/g)].map(x => x[1]));
  fs.writeFileSync(UP_FILE, JSON.stringify(up, null, 2) + '\n');
  console.log(`已更新 upstream.json：${Object.keys(routes).length} 条路由`);
}

const scripts = {};
for (const rel of ['install_panel.sh', 'public.sh', 'update6.sh', 'update_panel.sh', 'update/update_prep_script.sh']) {
  const p = path.join('public/install', rel);
  if (fs.existsSync(p)) scripts['/install/' + rel] = fs.readFileSync(p, 'utf8');
}

fs.writeFileSync(DATA_FILE,
  '// 本文件由 scripts/build_function_data.js 从 upstream.json 生成（构建产物，不入库）。\n' +
  `export const UPSTREAM = ${JSON.stringify({ ...up, scripts })};\n`);
console.log(`已生成 data.js：${Object.keys(up.routes).length} 条路由，${Object.keys(scripts).length} 个脚本，版本 ${up.version}`);
