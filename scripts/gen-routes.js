// 从上游 route/app.php 生成面板 API 路由表（排除 admin/install 与 Win/EN/btm）。
import fs from 'node:fs';
import path from 'node:path';
const src = process.argv[2] || '历史版本/btcloud_3.8.2/route/app.php';
const out = process.argv[3] || 'cloud-functions/routes.json';
const s = fs.readFileSync(src, 'utf8');
const routes = {};
const re = /Route::(get|post|any)\('([^']+)',\s*'([^']+)'\)/g;
const add = (method, path, handler) => {
  if (!handler.startsWith('api/')) return;
  if (/wpanel|bt_monitor|En|EN|Windows|Btm|btm|getSoftList|get_version_en|updateLinuxEn/.test(path)) return;
  routes[`${method.toUpperCase()} ${path}`] = handler;
};
// 全局路由（第一个 Route::group 之前）
for (const m of s.split("Route::group('authorization'")[0].matchAll(re)) add(m[1], m[2], m[3]);
// 仅展开 authorization / api 两个 group
for (const prefix of ['authorization', 'api']) {
  const g = s.match(new RegExp(`Route::group\\('${prefix}',\\s*function\\s*\\(\\)\\s*\\{([\\s\\S]*?)\\n\\}\\);`));
  if (!g) continue;
  for (const m of g[1].matchAll(re)) add(m[1], `/${prefix}${m[2]}`, m[3]);
}
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(routes, null, 2) + '\n');
console.log('generated', Object.keys(routes).length, 'routes ->', out);
