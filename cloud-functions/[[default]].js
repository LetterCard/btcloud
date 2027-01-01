// btcloud 无服务器云函数：大文件走 COS 303 预签名直链，清单与授权由 EO 云函数提供，小脚本由静态站直出。
import crypto from 'node:crypto';
import { UPSTREAM } from './data.js';
import { handleAdmin, getAclFromBlob, appendAccess, maybeAutoSync, getLivePluginList, getLiveDeplist, getLicenseLevel, getThirdCloud, zipRead,
  getPanelManifest, auditPackage, auditPanel, getCosFiles, cosHealth } from './admin.js';
import { cosRedirect, cosSignedUrl } from './cos.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const text = (s, status = 200) => new Response(s, { status });
const now = () => Math.floor(Date.now() / 1000);
const rand = (n) => Array.from(crypto.randomBytes(n), b => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 62]).join(''); // 对齐上游 random()：字母数字混合
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const enc = (data, key) => { const c = crypto.createCipheriv('aes-256-cbc', Buffer.from(key), Buffer.from(key).subarray(0, 16)); return Buffer.concat([c.update(data), c.final()]).toString('base64'); };
const pemToBase64 = (pem) => pem.split('\n').filter(l => l.trim() && !l.includes('-----BEGIN') && !l.includes('-----END')).map(l => l.trim()).join('');
// 对齐上游 Plugins::encrypt_plugin_list：IV 由完整 md5 派生后再与 key 一起截断
const encryptList = (list, serverId, uid) => {
  const full = md5(String(serverId).slice(10, 26) + uid + serverId);
  const key = full.slice(8, 24);
  const iv = md5(full + serverId).slice(8, 24);
  let out = '';
  for (const block of JSON.stringify(list).match(/.{1,51200}/gs) || []) {
    const c = crypto.createCipheriv('aes-128-cbc', Buffer.from(key), Buffer.from(iv));
    out += Buffer.concat([c.update(block), c.final()]).toString('base64') + '\n';
  }
  return out;
};
const parseHex = (hex) => {
  if (!hex || typeof hex !== 'string' || hex.length % 2 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const arr = Object.fromEntries(new URLSearchParams(Buffer.from(hex, 'hex').toString('utf8')));
  return Object.keys(arr).length ? arr : null;
};

const repo = () => process.env.GITHUB_REPO || '';
const authHeaders = () => process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};

// 从 GitHub 仓库流式代理文件（repoPath 为仓库根相对路径，兜底用）
// 文本脚本类按站点域名替换占位域名
async function proxy(repoPath, origin) {
  if (!repo()) return json({ status: false, msg: '未配置 GITHUB_REPO' });
  const url = `https://raw.githubusercontent.com/${repo()}/main/${repoPath.replace(/^\/+/, '')}`;
  const up = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(60000) });
  if (!up.ok) return json({ status: false, msg: '仓库中不存在该文件' }, 404);
  if (origin && /\.(sh|py|pl)$/i.test(repoPath)) {
    let s = await up.text();
    if (s.includes('www.example.com')) {
      s = s.replaceAll('http://www.example.com', origin)
        .replaceAll('http:\\/\\/www.example.com', origin.replaceAll('/', '\\/'));
    }
    return new Response(s, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
  }
  const h = new Headers({ 'Cache-Control': 'public, max-age=300' });
  for (const k of ['content-type', 'content-length', 'etag', 'last-modified']) {
    const v = up.headers.get(k); if (v) h.set(k, v);
  }
  return new Response(up.body, { status: 200, headers: h });
}

// 访问日志同时写 EO 日志服务与独立 Blob（不写 GitHub，避免触发自动构建）
const stamp = () => new Date(Date.now() + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
async function logAccess(ip, action, detail) {
  console.log(`${stamp()}\t${ip}\t${action}\t${detail}`);
  try { await appendAccess(ip, action, detail); } catch (e) { console.error('访问日志写入失败', e); }
}

let aclCache = { ts: 0, black: [], white: [] };
async function getAcl() {
  if (Date.now() - aclCache.ts < 300_000) return aclCache;
  const parse = s => s.split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#'));
  try {
    const { black, white } = await getAclFromBlob();
    aclCache = { ts: Date.now(), black: parse(black), white: parse(white) };
  } catch {
    aclCache = { ts: Date.now(), black: [], white: [] };
  }
  return aclCache;
}
function matchIp(ip, rule) {
  if (rule === ip) return true;
  if (rule.endsWith('.*')) return ip.startsWith(rule.slice(0, -1));
  if (rule.includes('/')) {
    const [net, bits] = rule.split('/');
    const toLong = s => s.split('.').reduce((a, x) => (a << 8) + (Number(x) || 0), 0) >>> 0;
    const mask = bits === '0' ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0;
    return (toLong(ip) & mask) === (toLong(net) & mask);
  }
  return false;
}
function checkAcl(ip, acl) {
  if (acl.white.length) return acl.white.some(r => matchIp(ip, r));
  return !acl.black.some(r => matchIp(ip, r));
}

// 常量桩：与原 Api.php 一一对应
const STUBS = {
  return_success: () => json({ status: true, msg: 1, data: {} }),
  return_success2: () => json({ success: true, res: '操作成功', nonce: now() }),
  return_error: () => json({ status: false, msg: '不支持当前操作' }),
  return_error2: () => json({ success: false, res: '不支持当前操作' }),
  return_empty: () => text(''),
  return_empty_array: () => json([]),
  return_page_data: () => json({ page: "<div><span class='Pcurrent'>1</span><span class='Pnumber'>1/0</span><span class='Pline'>从1-1000条</span><span class='Pcount'>共计0条数据</span></div>", data: [] }),
  get_plugin_remarks: () => json({ list: [], pro_list: [], kfqq: '', kf: '', qun: '' }),
  get_plugin_socre: () => json({ total: 0, split: [0, 0, 0, 0, 0], page: "<div><span class='Pcurrent'>1</span><span class='Pcount'>共计0条数据</span></div>", data: [] }),
  plugin_score: () => json({ status: true, msg: '您的评分已成功提交，感谢您的支持!' }),
  nps_check: () => json({ err_no: 0, success: true, res: true, nonce: now() }),
  nps_questions: () => json({ err_no: 0, success: true, res: [], nonce: now() }),
  nps_submit: () => json({ err_no: 0, success: true, res: 'Success', nonce: now() }),
  get_user_give_away: () => json({ no_exceed_limit: false, user_give: true }),
  email_user_surplus: () => json({ success: true, msg: '获取成功', res: { free: { surplus: '120000', total: '120000', used: '0' }, period: { surplus: '2000000', total: '2000000', used: '0' } } }),
  get_ssl_list: () => json({ status: true, msg: '', data: Buffer.from('[]').toString('hex') }),
  is_obtained_btw_trial: () => json({ status: true, err_no: 0, data: Buffer.from(JSON.stringify({ is_obtained: 0 })).toString('hex'), msg: '检测成功' }),
  btwaf_latest_version: (ctx) => json({ status: true, err_no: 0, msg: '获取成功', data: Buffer.from(JSON.stringify({ version: ctx.form.get('type') === '1' ? '1.1' : '3.0', description: '暂无更新日志', create_time: 1705315163 })).toString('hex') }),
  cloudc_version_info: () => json({ status: true, msg: '获取成功', data: { version: '1.0.5', download: '', uptime: '2025/06/16', upmsg: '暂无更新日志' } }),
  cloudc_get_version: () => json({ status: true, msg: '', oid: '', data: { officialVersion: { version: '1.0.5', download: '', uptime: '2025/06/16', updateMsg: '暂无更新日志' } } }),
  cloudc_order_status: (ctx) => json({ status: true, msg: '获取成功', oid: '', data: { id: 1, address: ctx.ip, buytime: now(), endtime: now() + 86400 * 3650, num: 9999, max_num: 9999, pid: 100000023, renew_price: 0, state: 1 } }),
  get_beta_logs: () => json({ beta_ps: '当前暂无内测版', list: [] }),
  check_auth_key: () => text('1'),
  check_domain: (ctx) => {
    const d = (ctx.form.get('domain') || '').trim();
    if (!d) return json({ status: false, msg: '域名不能为空' });
    if (!d.includes('.')) return json({ status: false, msg: '域名格式不正确' });
    return json({ status: true, msg: '访问正常' });
  },
  get_time: () => text(String(now())),
  get_win_date: () => text(stamp()), // 上游 default_timezone=Asia/Shanghai
  is_pro: () => json({ endtime: true, code: 1 }),
  get_ip_address: (ctx) => text(ctx.ip),
  setup_count: () => text('ok'),
  get_ip_info: () => json({}),
  check_cnip: () => text('False'),
  // WAF 情报接口对齐上游返回结构；自用脱离官方，不下发官方情报数据
  btwaf_getspiders: () => json({ status: true, data: [] }),
  get_spider: () => json([]),
  btwaf_getmalicious: () => json({ success: true, res: [] }),
  get_malicious_ip_list: () => json({ status: true, msg: '', data: Buffer.from('[]').toString('hex') }),
  // 对齐上游 Api::download_plugin_main：从库存插件包解出主文件返回；面板修复主程序时校验 Content-md5
  download_plugin_main: async (ctx) => {
    const name = ctx.form.get('name'), version = ctx.form.get('version');
    if (!name || !version) return json({ status: false, msg: '参数不能为空' });
    if (!/^[a-zA-Z0-9_]+$/.test(name) || !/^[a-zA-Z0-9._-]+$/.test(version) || version.includes('..')) return json({ status: false, msg: '参数不正确' });
    const url = cosSignedUrl(`plugins/package/${name}-${version}.zip`);
    if (!url) return json({ status: false, msg: '云端不存在该插件主文件' });
    const r = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(30000) });
    if (!r.ok) return json({ status: false, msg: '云端不存在该插件主文件' });
    const main = zipRead(Buffer.from(await r.arrayBuffer()), `${name}/${name}_main.py`);
    if (!main) return json({ status: false, msg: '插件包中不存在该主文件' });
    const buf = Buffer.from(main, 'utf8');
    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${name}_main.py"`,
        'Content-Length': String(buf.length),
        'File-size': String(buf.length),
        'Content-md5': md5(buf),
        'Cache-Control': 'public, max-age=300',
      },
    });
  },
};

const thirdRedirect = (tc, tail) => tc?.bt_type === 1 && /^https?:\/\/.+\/$/.test(tc.bt_surl || '')
  ? new Response(null, { status: 303, headers: { Location: tc.bt_surl.replace(/\/+$/, '') + '/' + tail, 'Cache-Control': 'public, max-age=300' } })
  : null;

export async function onRequest(context) {
  const req = context.request;
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method.toUpperCase();
  const form = new URLSearchParams(await req.text());
  const ctx = { req, url, form, ip: context.clientIp || 'unknown' };
  // 站点域名由 EO 环境变量 SITE_URL 提供（未配置时用请求域名兜底）
  const origin = (process.env.SITE_URL || url.origin).replace(/\/+$/, '');

  try {
    // 后台管理（状态存 EO Blob，不写 GitHub）
    if (path.startsWith('/admin/')) return await handleAdmin(req, path, form, ctx.ip);

    // 黑白名单（对齐上游 checklist，存在 EO Blob）
    const acl = await getAcl();
    if (!checkAcl(ctx.ip, acl)) return text('你的服务器被禁止使用此云端');

    // 供边缘函数判断插件包来源（边缘函数读不到 Blob；不返回任何凭证）
    if (path === '/api/panel/source') {
      const tc = await getThirdCloud();
      return json({ bt_type: tc.bt_type, bt_surl: tc.bt_surl, site_url: origin });
    }
    // 供面板插件页状态灯查询 COS 连通性（只返回布尔状态，不返回任何凭证）
    if (path === '/api/panel/status') {
      const c = await cosHealth();
      return json({ status: true, cos: { ok: !!c.ok, msg: c.msg || '' } });
    }

    // 面板安装/更新脚本与大包：脚本由云函数按站点域名现场替换，大 zip 走 COS 303 预签名直链
    if (/^\/install\//.test(path)) {
      await logAccess(ctx.ip, 'install', path);
      const p = path.replace(/\/+$/, '');
      if (/\.zip$/i.test(p)) return cosRedirect(p.slice(1)) || await proxy(`public${p}`, origin);
      if (/\.pl$/i.test(p)) {
        const m = await getPanelManifest();
        const ver = m?.version || UPSTREAM.version;
        if (p !== `/install/update/LinuxPanel-${ver}.pl`) return text('Not Found', 404);
        return json({ hash: m?.hash || '', update_time: String(m?.update_time || '') });
      }
      if (typeof UPSTREAM.scripts[p] === 'string') {
        let s = UPSTREAM.scripts[p];
        if (s.includes('www.example.com')) {
          s = s.replaceAll('http://www.example.com', origin).replaceAll('http:\\/\\/www.example.com', origin.replaceAll('/', '\\/'));
        }
        return new Response(s, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
      }
      return await proxy(`public${p}`, origin);
    }

    const panelInfo = async () => {
      const m = await getPanelManifest();
      return {
        ver: m?.version || UPSTREAM.version,
        hash: m?.hash || '',
        ut: Number(m?.update_time || 0),
      };
    };

    // 版本与更新信息（面板包 hash/update_time 以 kaixin 写入 COS 的 manifest 为准）
    if (path === '/api/panel/get_version' || path === '/api/panel/getLatestOfficialVersion') return text((await panelInfo()).ver);
    if (path === '/api/getUpdateLogs') return json([{ title: `Linux面板${UPSTREAM.version}`, body: UPSTREAM.update_msg, addtime: UPSTREAM.update_date }]);
    if (path === '/api/panel/get_panel_version') {
      const i = await panelInfo();
      return json({ version: i.ver, hash: i.hash, update_time: i.ut });
    }
    if (path === '/api/panel/get_panel_version_v2' || path === '/api/panel/get_panel_version_v3') {
      const i = await panelInfo();
      const downUrl = `${origin}/install/update/LinuxPanel-${i.ver}.zip`;
      return json({ OfficialVersion: { version: i.ver, downUrl, updateMsg: UPSTREAM.update_msg, uptime: UPSTREAM.update_date }, OfficialVersionLatest: [], AccountVersion: [] });
    }
    if (path === '/api/panel/updateLinux') {
      const i = await panelInfo();
      const downUrl = `${origin}/install/update/LinuxPanel-${i.ver}.zip`;
      return json({ force: false, version: i.ver, downUrl, updateMsg: UPSTREAM.update_msg, uptime: UPSTREAM.update_date, is_beta: 0, adviser: -1, btb: '', beta: { version: i.ver, downUrl, updateMsg: UPSTREAM.update_msg, uptime: UPSTREAM.update_date } });
    }

    // 审计接口（GitHub 工作流调用：检查 COS 插件包明文/去暗桩/乱码、面板包域名与 hash）
    if (path === '/api/panel/audit_package') {
      const name = url.searchParams.get('name') || '', version = url.searchParams.get('version') || '';
      if (!name || !version) return json({ status: false, msg: '参数不能为空' });
      if (!/^[a-zA-Z0-9_]+$/.test(name) || !/^[a-zA-Z0-9._-]+$/.test(version) || version.includes('..')) return json({ status: false, msg: '参数不正确' });
      return json(await auditPackage(name, version));
    }
    if (path === '/api/panel/audit_panel') {
      const which = url.searchParams.get('which') === 'src' ? 'src' : 'update';
      return json(await auditPanel(which));
    }
    if (path === '/api/panel/cos_files') return json({ status: true, files: await getCosFiles() });

    // 一键部署清单（对齐上游 ThirdPlugins/BtPlugins::get_deplist）
    if (path === '/api/Btdeployment/get_deplist' || path === '/api/panel/get_deplist') {
      const tr = thirdRedirect(await getThirdCloud(), 'api/panel/get_deplist');
      if (tr) return tr;
      const d = await getLiveDeplist().catch(() => null);
      return d ? json(d) : json([]);
    }

    // 插件清单（面板实时）与插件包（COS 303）
    if (/^\/(api\/)?panel\/(get_soft_list|get_soft_list_test|get_plugin_list)$/.test(path)) {
      maybeAutoSync().catch(() => {});
      const live = await getLivePluginList().catch(() => null);
      if (live) return json(live);
      return json({ status: false, msg: '插件清单暂不可用' });
    }
    if (path === '/down/download_plugin' || path === '/api/panel/download_plugin') {
      const name = form.get('name') || url.searchParams.get('name'), version = form.get('version') || url.searchParams.get('version');
      // 运行环境版本可能含 -/字母（如 openresty.1.25、-Tengine3.1.0），禁止路径穿越即可
      if (!name || !version) return json({ status: false, msg: '参数不能为空' });
      if (!/^[a-zA-Z0-9_]+$/.test(name) || !/^[a-zA-Z0-9._-]+$/.test(version) || version.includes('..')) return json({ status: false, msg: '参数不正确' });
      await logAccess(ctx.ip, 'download_plugin', `${name}-${version}`);
      const tr = thirdRedirect(await getThirdCloud(), `down/download_plugin?name=${name}&version=${version}`);
      if (tr) return tr;
      // 常规由 edge-functions/down/download_plugin.js 代理补头；此处作为无边缘函数时的兜底
      const r = cosRedirect(`plugins/package/${name}-${version}.zip`)
        || json({ status: false, msg: '云端不存在该插件包' }, 404);
      if (r.status !== 200 && r.status !== 302 && r.status !== 303) await logAccess(ctx.ip, 'download_missing', `${name}-${version}`);
      return r;
    }
    if (path === '/api/Pluginother/get_file' || path === '/plugin/download' || path.toLowerCase() === '/api/plugin/download') {
      const fname = (url.searchParams.get('fname') || url.searchParams.get('filename') || form.get('fname') || form.get('filename') || '').replace(/\\/g, '/');
      if (!fname) return json({ status: false, msg: '参数不能为空' });
      if (fname.includes('..') || fname.includes('\0') || /^(?:[a-zA-Z]:)?\//.test(fname)) return json({ status: false, msg: '参数不正确' });
      const tr = thirdRedirect(await getThirdCloud(), `api/Pluginother/get_file?fname=${encodeURIComponent(fname)}`);
      if (tr) return tr;
      // 第三方应用文件不解密、不占 COS，与上游 kaixin.download_plugin_other 一致直连官方
      return new Response(null, {
        status: 303,
        headers: { Location: `https://www.bt.cn/api/Pluginother/get_file?fname=${encodeURIComponent(fname)}`, 'Cache-Control': 'public, max-age=300' },
      });
    }

    // 授权（hex post.data）
    if (path === '/api/Auth/GetAuthToken' || path === '/api/Auth/GetCloudToken' || path === '/Auth/GetAuthToken') {
      const arr = parseHex(form.get('data')); if (!arr) return json({ status: false, msg: '参数不能为空' });
      return json({ status: true, msg: '登录成功！', data: Buffer.from(JSON.stringify({ uid: 1, username: 'Administrator', address: '127.0.0.1', serverid: arr.serverid || '', access_key: rand(48), secret_key: rand(48), ukey: md5(String(now())), state: 1 })).toString('hex') });
    }
    if (path === '/api/authorization/login' || path === '/authorization/login') {
      const arr = parseHex(form.get('data')); if (!arr) return json({ status: false, msg: '参数不能为空' });
      return json({ status: true, err_no: 0, msg: '账号绑定成功', data: Buffer.from(JSON.stringify({ uid: 1, username: 'Administrator', ip: '127.0.0.1', server_id: arr.serverid || '', access_key: rand(48), secret_key: rand(48) })).toString('hex') });
    }
    if (path === '/api/authorization/info' || path === '/authorization/info' || path === '/authorization/info_v2') {
      const arr = parseHex(form.get('data')); if (!arr) return json({ status: false, msg: '参数不能为空' });
      return json({ status: true, err_no: 0, data: Buffer.from(JSON.stringify({ id: Number(arr.id) > 0 ? Number(arr.id) : 1, product: arr.product || '', status: 2, clients: 9999, durations: 0, end_time: now() + 86400 * 3650 })).toString('hex') });
    }
    if (path === '/api/authorization/update_license' || path === '/authorization/update_license') {
      const arr = parseHex(form.get('data')); if (!arr) return json({ status: false, msg: '参数不能为空' });
      if (!arr.product || !arr.serverid) return json({ status: false, msg: '缺少参数' });
      const pub = process.env.LICENSE_PUBLIC_KEY, priv = process.env.LICENSE_PRIVATE_KEY;
      if (!pub || !priv) return json({ status: false, msg: '生成密钥失败' });
      const pubB64 = pemToBase64(pub);
      const licenseData = { product: arr.product, uid: rand(32), phone: '138****8888', auth_id: rand(32), server_id: String(arr.serverid).slice(0, 32), auth: { apis: [], menu: [], extra: { type: 3, location: -1, smart_cc: -1, site: 0 } }, pages: [], end_time: now() + 86400 * 3650 };
      const k1 = rand(32), k2 = pubB64.slice(0, 32);
      const signData = enc(JSON.stringify(licenseData), k1) + '.' + enc(k1, k2);
      const sig = crypto.sign('sha256', Buffer.from(signData), priv).toString('base64');
      return json({ status: true, err_no: 0, msg: '授权获取成功', data: Buffer.from(JSON.stringify({ public_key: pubB64, license: Buffer.from(signData + '.' + sig).toString('base64') })).toString('hex') });
    }
    if (path === '/api/panel/get_plugin_auth' || path === '/panel/get_plugin_auth') {
      const level = await getLicenseLevel();
      // 0=永久授权（面板内核以 0 判定永久，-1 未授权，>0 为到期时间戳）
      const data = { ip: form.get('address') || '', uid: form.get('uid') || '', username: form.get('username') || '', serverid: form.get('serverid') || '', lasttime: now(),
        pro: level === 'free' ? -1 : 0, skey: '', ltd: level === 'ltd' ? 0 : -1,
        list: level === 'free' ? {} : Object.fromEntries(UPSTREAM.productids[0].map(pid => [pid, 0])) };
      return text(encryptList(data, data.serverid, data.uid));
    }
    if (path === '/api/bt_cert' || path === '/bt_cert') return json({ status: false, msg: 'CA证书不存在' });

    const handler = UPSTREAM.routes[`${method} ${path}`];
    if (handler && handler.startsWith('api/')) {
      const fn = STUBS[handler.slice(4)];
      if (fn) return fn(ctx);
    }
    return json({ status: false, msg: '不支持当前操作' });
  } catch (e) {
    return json({ status: false, msg: e.message || '内部错误' }, 500);
  }
}
