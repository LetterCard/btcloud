// 第三方云端对接核验：内存解析 ZIP，检查主程序是否已解密、是否残留上游暗桩 URL。
// 仅用 Node 内置 zlib，不新增依赖；由后台管理员手动触发。
import zlib from 'node:zlib';

const HOOKS = [
  'www.bt.cn/api/panel/get_soft_list',
  'www.bt.cn/api/panel/notpro',
  'www.bt.cn/api/wpanel/',
  'www.bt.cn/api/bt_waf/',
  'www.bt.cn/api/v2/contact/nps/',
  'www.bt.cn/api/Auth',
  'brandnew.aapanel.com/api/panel/getSoftList',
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

export async function verifyThirdCloud(surl, timeout = 15000) {
  const base = String(surl).replace(/\/+$/, '') + '/';
  const sig = AbortSignal.timeout(timeout);
  const lr = await fetch(base + 'api/panel/get_soft_list', { signal: sig });
  if (!lr.ok) return { ok: false, msg: `清单接口 HTTP ${lr.status}` };
  const list = await lr.json();
  if (!Array.isArray(list?.list) || !list.list.length) return { ok: false, msg: '插件清单为空或格式不符' };
  // 优先抽付费插件（免费插件本来就是明文，测不出解密能力）
  const p = list.list.find(x => [8, 12].includes(Number(x.type)) && x.versions?.length)
    || list.list.find(x => x.versions?.length);
  if (!p) return { ok: false, msg: '清单中没有可用版本' };
  const v = p.versions[0];
  const ver = `${v.m_version}.${v.version}`;
  const dr = await fetch(`${base}down/download_plugin?name=${encodeURIComponent(p.name)}&version=${encodeURIComponent(ver)}`, { signal: sig });
  if (!dr.ok) return { ok: false, msg: `插件包 HTTP ${dr.status}` };
  const src = zipRead(Buffer.from(await dr.arrayBuffer()), `${p.name}/${p.name}_main.py`);
  if (!src) return { ok: false, msg: `压缩包内未找到 ${p.name}/${p.name}_main.py` };
  const lines = src.split('\n').map(x => x.trim()).filter(Boolean);
  const cipher = lines.filter(x => /^[A-Za-z0-9+/=]{24,60}$/.test(x)).length;
  const decoded = /\b(import|class|def)\s/.test(src) && cipher < lines.length * 0.5;
  const hooks = HOOKS.filter(h => src.includes(h));
  return {
    ok: decoded && !hooks.length,
    plugin: `${p.name}-${ver}`,
    decoded, noauth: !hooks.length, hooks,
    lines: lines.length, cipher,
    msg: decoded && !hooks.length ? '已解密、已去暗桩' : (!decoded ? '主程序疑似仍为密文' : '主程序残留官方暗桩 URL'),
  };
}
