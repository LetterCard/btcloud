// btcloud 无服务器云函数：大文件由 COS 302 直链分发，小文件/清单回退 GitHub Raw。
import crypto from 'node:crypto';
import { CFG as cfg, ROUTES as routes, PRODUCTIDS as productids, GITHUB_REPO, SITE_ORIGIN } from './data.js';
import { handleAdmin } from './admin.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const text = (s, status = 200) => new Response(s, { status });
const now = () => Math.floor(Date.now() / 1000);
const rand = (n) => crypto.randomBytes(Math.ceil(n * 2)).toString('hex').slice(0, n).replace(/[0-9]/g, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'[Math.floor(Math.random() * 52)]);
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const enc = (data, key) => { const c = crypto.createCipheriv('aes-256-cbc', Buffer.from(key), Buffer.from(key).subarray(0, 16)); return Buffer.concat([c.update(data), c.final()]).toString('base64'); };
const pemToBase64 = (pem) => pem.split('\n').filter(l => l.trim() && !l.includes('-----BEGIN') && !l.includes('-----END')).map(l => l.trim()).join('');
const encryptList = (list, serverId, uid) => {
  const key = md5(String(serverId).slice(10, 26) + uid + serverId).slice(8, 24);
  const iv = md5(key + serverId).slice(8, 24);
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

const repo = () => process.env.GITHUB_REPO || GITHUB_REPO;
const authHeaders = () => process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};

// 大文件 302 到 COS 预签名直链（COS v5 签名，桶保持私有，响应 <1KB）
function cosSignedUrl(key) {
  const sid = process.env.COS_SECRET_ID, skey = process.env.COS_SECRET_KEY, bucket = process.env.COS_BUCKET;
  if (!sid || !skey || !bucket) return null;
  const region = process.env.COS_REGION || 'ap-shanghai';
  const t = Math.floor(Date.now() / 1000), keyTime = `${t};${t + 3600}`;
  const signKey = crypto.createHmac('sha1', skey).update(keyTime).digest('hex');
  const pathname = '/btcloud/' + key.replace(/^\/+/, '');
  const httpString = `get\n${pathname}\n\n\n`;
  const stringToSign = `sha1\n${keyTime}\n${crypto.createHash('sha1').update(httpString).digest('hex')}\n`;
  const signature = crypto.createHmac('sha1', signKey).update(stringToSign).digest('hex');
  return `https://${bucket}.cos.${region}.myqcloud.com${pathname}?q-sign-algorithm=sha1&q-ak=${sid}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=&q-url-param-list=&q-signature=${signature}`;
}
function cosRedirect(key) {
  const url = cosSignedUrl(key);
  if (!url) return null;
  return new Response(null, {
    status: 303,
    headers: { Location: url, 'Cache-Control': 'public, max-age=300' },
  });
}

// 从 GitHub 仓库流式代理文件（repoPath 为仓库根相对路径，如 public/install/... 或 data/...）
async function proxy(repoPath, filename = '') {
  if (!repo()) return json({ status: false, msg: '未配置 GITHUB_REPO' });
  const url = `https://raw.githubusercontent.com/${repo()}/main/${repoPath.replace(/^\/+/, '')}`;
  const up = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(60000) });
  if (!up.ok) return json({ status: false, msg: '仓库中不存在该文件' }, 404);
  const h = new Headers({ 'Cache-Control': 'public, max-age=300' });
  for (const k of ['content-type', 'content-length', 'etag', 'last-modified']) {
    const v = up.headers.get(k); if (v) h.set(k, v);
  }
  if (filename) h.set('Content-Disposition', `attachment; filename="${filename.replace(/["\r\n]/g, '')}"`);
  return new Response(up.body, { status: 200, headers: h });
}

// 插件文件下载：补齐上游 output_file() 的 File-size 与 Content-md5 响应头
async function sendDownload(repoPath, filename) {
  if (!repo()) return json({ status: false, msg: '未配置 GITHUB_REPO' });
  const up = await fetch(`https://raw.githubusercontent.com/${repo()}/main/${repoPath}`, {
    headers: authHeaders(), signal: AbortSignal.timeout(60000),
  });
  if (!up.ok) return json({ status: false, msg: '云端不存在该插件文件' }, 404);
  const buf = Buffer.from(await up.arrayBuffer());
  return new Response(buf, { headers: {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${filename.replace(/["\r\n]/g, '')}"`,
    'Content-Length': String(buf.length),
    'File-size': String(buf.length),
    'Content-md5': crypto.createHash('md5').update(buf).digest('hex'),
    'Cache-Control': 'public, max-age=300',
  }});
}

// 读取仓库 TXT（黑白名单）
async function githubText(rel) {
  if (!repo()) return '';
  const r = await fetch(`https://raw.githubusercontent.com/${repo()}/main/${rel}`, {
    headers: authHeaders(), signal: AbortSignal.timeout(10000),
  });
  return r.ok ? await r.text() : '';
}

// 访问日志写 EO 日志服务（console.log），不写 GitHub 仓库，避免触发自动构建
const stamp = () => {
  const d = new Date(Date.now() + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
  return d;
};
function logAccess(ip, action, detail) {
  console.log(`${stamp()}\t${ip}\t${action}\t${detail}`);
}

let aclCache = { ts: 0, black: [], white: [] };
async function getAcl() {
  if (Date.now() - aclCache.ts < 300_000) return aclCache;
  const parse = s => s.split(/\r?\n/).map(x => x.trim()).filter(x => x && !x.startsWith('#'));
  try {
    const [b, w] = await Promise.all([githubText('data/config/blacklist.txt'), githubText('data/config/whitelist.txt')]);
    aclCache = { ts: Date.now(), black: parse(b), white: parse(w) };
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
    const d = (ctx.form.get('domain') || '').trim().replace(/^\*\./, '');
    return d && d.includes('.') ? json({ status: true, msg: '访问正常' }) : json({ status: false, msg: '域名格式不正确' });
  },
  get_time: () => text(String(now())),
  get_win_date: () => text(new Date().toISOString().replace('T', ' ').slice(0, 19)),
  is_pro: () => json({ endtime: true, code: 1 }),
  get_ip_address: (ctx) => text(ctx.ip),
  setup_count: () => text('ok'),
  check_cnip: () => text('False'),
};

export async function onRequest(context) {
  const req = context.request;
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method.toUpperCase();
  const form = new URLSearchParams(await req.text());
  const ctx = { req, url, form, ip: context.clientIp || req.headers.get('x-forwarded-for') || '127.0.0.1' };
  const origin = SITE_ORIGIN || url.origin;

  try {
    // 后台管理（状态存 EO Blob，不写 GitHub）
    if (path.startsWith('/admin/')) return await handleAdmin(req, path, form);

    // 黑白名单（对齐上游 checklist，TXT 存仓库 data/config/）
    const acl = await getAcl();
    if (!checkAcl(ctx.ip, acl)) return text('你的服务器被禁止使用此云端');

    // 面板安装/更新脚本与包：优先 302 到 COS，未配 COS 时回退 GitHub
    if (/^\/install\//.test(path)) {
      await logAccess(ctx.ip, 'install', path);
      return cosRedirect(path.slice(1)) || await proxy('public' + path);
    }

    // 版本与更新信息
    if (path === '/api/panel/get_version' || path === '/api/panel/getLatestOfficialVersion') return text(cfg.new_version);
    if (path === '/api/getUpdateLogs') return json([{ title: `Linux面板${cfg.new_version}`, body: cfg.update_msg, addtime: cfg.update_date }]);
    if (path === '/api/panel/get_panel_version') return json({ version: cfg.new_version, hash: cfg.panel_hash || '', update_time: Number(cfg.panel_update_time || 0) });
    if (path === '/api/panel/updateLinux') {
      const downUrl = `${origin}/install/update/LinuxPanel-${cfg.new_version}.zip`;
      return json({ force: false, version: cfg.new_version, downUrl, updateMsg: cfg.update_msg, uptime: cfg.update_date, is_beta: 0, adviser: -1, btb: '', beta: { version: cfg.new_version, downUrl, updateMsg: cfg.update_msg, uptime: cfg.update_date } });
    }

    // 插件列表与插件包（直接读仓库）
    if (/^\/(api\/)?panel\/(get_soft_list|get_soft_list_test|get_plugin_list)$/.test(path)) {
      const r = await proxy('data/config/plugin_list.json');
      return r.status === 200 ? r : json({});
    }
    if (path === '/down/download_plugin' || path === '/api/panel/download_plugin') {
      const name = form.get('name') || url.searchParams.get('name'), version = form.get('version') || url.searchParams.get('version');
      if (!name || !version || !/^[a-zA-Z0-9_]+$/.test(name) || !/^[0-9.]+$/.test(version)) return json({ status: false, msg: '参数不正确' });
      await logAccess(ctx.ip, 'download_plugin', `${name}-${version}`);
      const r = cosRedirect(`plugins/package/${name}-${version}.zip`)
        || await sendDownload(`data/plugins/package/${name}-${version}.zip`, `${name}.zip`);
      if (r.status !== 200 && r.status !== 302 && r.status !== 303) await logAccess(ctx.ip, 'download_missing', `${name}-${version}`);
      return r;
    }
    if (path === '/api/Pluginother/get_file' || path === '/plugin/download') {
      const fname = (url.searchParams.get('fname') || url.searchParams.get('filename') || '').replace(/\\/g, '/');
      if (!fname || fname.includes('..') || fname.includes('\0') || /^(?:[a-zA-Z]:)?\//.test(fname)) return json({ status: false, msg: '参数不正确' });
      return cosRedirect(`plugins/other/${fname}`)
        || await sendDownload(`data/plugins/other/${fname}`, fname.split('/').pop());
    }

    // 授权（hex post.data）
    if (path === '/api/Auth/GetAuthToken' || path === '/Auth/GetAuthToken') {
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
      const data = { ip: form.get('address') || '', uid: form.get('uid') || '', username: form.get('username') || '', serverid: form.get('serverid') || '', lasttime: now(), pro: -1, skey: '', ltd: now() + 86400 * 3650, list: Object.fromEntries(productids[0].map(pid => [pid, now() + 86400 * 3650])) };
      return text(encryptList(data, data.serverid, data.uid));
    }
    if (path === '/api/bt_cert' || path === '/bt_cert') return json({ status: false, msg: 'CA证书不存在' });

    const handler = routes[`${method} ${path}`];
    if (handler && handler.startsWith('api/')) {
      const fn = STUBS[handler.slice(4)];
      if (fn) return fn(ctx);
    }
    return json({ status: false, msg: '不支持当前操作' });
  } catch (e) {
    return json({ status: false, msg: e.message || '内部错误' }, 500);
  }
}
