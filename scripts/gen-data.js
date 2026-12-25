// 把 JSON 数据打包为 JS 模块，避免云函数运行时读取 /var/user/*.json 失败。
import fs from 'node:fs';
const dir = 'cloud-functions/';
const cfg = JSON.parse(fs.readFileSync(dir + 'config.json', 'utf8'));
const routes = JSON.parse(fs.readFileSync(dir + 'routes.json', 'utf8'));
const productids = JSON.parse(fs.readFileSync(dir + 'productids.json', 'utf8'));
fs.writeFileSync(dir + 'data.js',
  `export const SITE_ORIGIN = ${JSON.stringify(process.argv[2] || '')};\nexport const GITHUB_REPO = ${JSON.stringify(process.env.GITHUB_REPO || cfg.github_repo || '')};\nexport const CFG = ${JSON.stringify(cfg)};\nexport const ROUTES = ${JSON.stringify(routes)};\nexport const PRODUCTIDS = ${JSON.stringify(productids)};\n`);
console.log('generated data.js');
