// 第三方云端对接核验：严格对齐上游 BtPlugins.php / ThirdPlugins.php 拉取官方插件的规则。
// 清单需含非空 list/type 并过滤 $block_plugins；POST down/download_plugin {name,version,os} + PK 头校验；
// 主程序加密判定同 decode_plugin_main_local（含 'import ' 即明文）；去暗桩逐条核对 noauth_plugin_main 的 25 条替换。
import zlib from 'node:zlib';
import { cosSignedUrl } from './cos.js';

const BLOCK = ['dns', 'bt_boce', 'ssl_verify', 'firewall', 'KylinOperatingSystem',
  'KingdeeApusicDistributedCache', 'BorlandCacheServer', 'GBase8s',
  'KingdeeApusicLoadBalancer', 'BorlandWebServer'];

// 对应上游 noauth_plugin_main 的 25 条 str_replace（去重 24 个 URL），统一去引号以兼容不同引号写法
const HOOKS = [
  'http://www.bt.cn/api/panel/get_soft_list_test',
  'https://www.bt.cn/api/panel/get_soft_list_test',
  'http://www.bt.cn/api/panel/get_soft_list',
  'https://www.bt.cn/api/panel/get_soft_list',
  'http://www.bt.cn/api/panel/notpro',
  'https://www.bt.cn/api/panel/notpro',
  'http://www.bt.cn/api/wpanel/get_soft_list_test',
  'https://www.bt.cn/api/wpanel/get_soft_list_test',
  'http://www.bt.cn/api/wpanel/get_soft_list',
  'https://www.bt.cn/api/wpanel/get_soft_list',
  'http://www.bt.cn/api/wpanel/notpro',
  'https://www.bt.cn/api/wpanel/notpro',
  'https://www.bt.cn/api/bt_waf/get_malicious',
  'http://www.bt.cn/api/bt_waf/getSpiders',
  'https://www.bt.cn/api/bt_waf/getSpiders',
  'http://www.bt.cn/api/bt_waf/addSpider',
  'https://www.bt.cn/api/bt_waf/addSpider',
  'https://www.bt.cn/api/bt_waf/getVulScanInfoList',
  'https://www.bt.cn/api/bt_waf/reportInterceptFail',
  'https://www.bt.cn/api/v2/contact/nps/questions',
  'https://www.bt.cn/api/v2/contact/nps/submit',
  'http://www.bt.cn/api/Auth',
  'https://www.bt.cn/api/Auth',
  'https://brandnew.aapanel.com/api/panel/getSoftList',
];

function zipRead(buf, target) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const size = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28), elen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    if (name === target) {
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
      const raw = buf.subarray(start, start + size);
      return method === 0 ? raw.toString('utf8') : zlib.inflateRawSync(raw).toString('utf8');
    }
    off += 46 + nlen + elen + clen;
  }
  return null;
}

function verifyZip(zip, name, ver, type) {
  if (zip.subarray(0, 4).toString('hex') !== '504b0304') return { ok: false, msg: '下载内容不是有效 ZIP（PK 头 504b0304 校验失败）' };
  // 对齐上游解压路径 {name}/{name}_main.py
  const src = zipRead(zip, `${name}/${name}_main.py`);
  if (!src) return { ok: false, msg: `压缩包内未找到 ${name}/${name}_main.py` };
  // 对齐 BtPlugins::download_plugin_package 与 decode_plugin_main_local：>10 字节且含 'import ' 即明文
  const decoded = src.length > 10 && src.includes('import ');
  const hooks = HOOKS.filter(h => src.includes(h));
  const noauth = !hooks.length;
  return {
    ok: decoded && noauth,
    plugin: `${name}-${ver}`,
    type,
    decoded, noauth, hooks,
    hookTotal: HOOKS.length,
    lines: src.split('\n').length,
    msg: decoded && noauth ? '已解密、已去暗桩' : (!decoded ? '主程序仍为密文（未解密）' : `主程序残留 ${hooks.length} 条官方暗桩`),
  };
}

export async function verifyThirdCloud(surl, timeout = 15000) {
  const base = String(surl).replace(/\/+$/, '') + '/';
  const sig = AbortSignal.timeout(timeout);
  const lr = await fetch(base + 'api/panel/get_soft_list', { signal: sig });
  if (!lr.ok) return { ok: false, msg: `清单接口 HTTP ${lr.status}` };
  const list = await lr.json();
  if (!list || !Array.isArray(list.list) || !Array.isArray(list.type) || !list.list.length || !list.type.length) {
    return { ok: false, msg: '插件清单为空或缺少 list/type（与上游规则不符）' };
  }
  // 对齐 BtPlugins::get_plugin_list 的 $block_plugins 过滤
  const items = list.list.filter(x => !BLOCK.includes(x.name));
  // 对齐 BtPlugins::download_plugin：type 10 走第三方文件接口，type 5/10 不参与 zip 包核验；优先抽专业版(type 8)
  const candidates = items.filter(x => ![5, 10].includes(Number(x.type)) && x.versions?.length);
  const p = candidates.find(x => Number(x.type) === 8) || candidates.find(x => Number(x.type) === 12) || candidates[0];
  if (!p) return { ok: false, msg: '清单中没有可核验的付费插件版本' };
  const v = p.versions[0];
  const ver = `${v.m_version}.${v.version}`;
  // 对齐 ThirdPlugins::download_plugin_package：POST down/download_plugin 带 name/version/os
  const dr = await fetch(base + 'down/download_plugin', {
    method: 'POST', signal: sig,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: p.name, version: ver, os: 'Linux' }).toString(),
  });
  if (!dr.ok) return { ok: false, msg: `插件包接口 HTTP ${dr.status}` };
  const zip = Buffer.from(await dr.arrayBuffer());
  return verifyZip(zip, p.name, ver, p.type);
}

// 自建面板源：核验本云端 COS 中由面板解密直传的插件包
export async function verifyCosPackage(key, timeout = 15000) {
  const url = cosSignedUrl(key);
  if (!url) return { ok: false, msg: '未配置 COS 参数' };
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!r.ok) return { ok: false, msg: `COS 插件包 HTTP ${r.status}` };
  const m = key.match(/plugins\/package\/(.+)-([0-9.]+)\.zip$/);
  if (!m) return { ok: false, msg: '插件包路径格式不正确' };
  return verifyZip(Buffer.from(await r.arrayBuffer()), m[1], m[2], '');
}
