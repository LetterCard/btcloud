// 后台管理 API：账号/ACL/日志/授权等级等状态存 EO Blob 多个 key（不写 GitHub，避免触发 EO 构建）。
import crypto from 'node:crypto';
import https from 'node:https';
import zlib from 'node:zlib';
import { getStore } from '@edgeone/pages-blob';
import { UPSTREAM } from './data.js';
import { cosSignedUrl } from './cos.js';

const store = () => getStore({ name: 'btcloud', consistency: 'strong' });
const STATE_KEY = 'admin/state.json';
const ACCESS_KEY = 'admin/access.json';
const SYNC_KEY = 'admin/sync_log.json';
const LICENSE_KEY = 'admin/license_level.json';
const THIRD_KEY = 'admin/third_cloud.json';
let thirdMem = { t: 0, d: null };
export async function getThirdCloud() {
  if (thirdMem.d && now() - thirdMem.t < 60) return thirdMem.d;
  const st = await store().get(THIRD_KEY, { type: 'json' }).catch(() => null) || {};
  thirdMem = { t: now(), d: { bt_type: Number(st.bt_type) === 1 ? 1 : 0, bt_surl: String(st.bt_surl || '') } };
  return thirdMem.d;
}
// 面板包清单（kaixin 上传面板包后写入 COS，版本校验 hash/update_time 以此为准）
let manifestCache = { t: 0, d: null };
export async function getPanelManifest() {
  if (manifestCache.t && now() - manifestCache.t < 60) return manifestCache.d;
  const url = cosSignedUrl('install/manifest.json');
  if (!url) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const m = r.ok ? await r.json() : null;
    const ok = m && /^\d+(\.\d+)+$/.test(String(m.version || '')) && /^[0-9a-f]{64}$/.test(String(m.hash || ''));
    manifestCache = { t: now(), d: ok ? m : null };
  } catch {
    manifestCache = { t: now(), d: null };
  }
  return manifestCache.d;
}
async function getPanelCreds() {
  return { url: (process.env.BT_URL || '').replace(/\/+$/, ''), key: process.env.BT_KEY || '' };
}
export async function getLicenseLevel() {
  const st = await store().get(LICENSE_KEY, { type: 'json' }).catch(() => null);
  return ['free', 'pro', 'ltd'].includes(st?.level) ? st.level : 'ltd';
}
const stamp = () => new Date(Date.now() + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
const json = (d, status = 200, headers = {}) => new Response(JSON.stringify(d), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
});
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const hashPwd = (pwd, salt) => crypto.scryptSync(String(pwd), salt, 32).toString('hex');
const verifyPwd = (pwd, s) => !!(s.admin_salt && s.admin_password === hashPwd(pwd, s.admin_salt)
  || s.legacy_sha256 && sha256(pwd) === s.legacy_sha256);
const md5 = s => crypto.createHash('md5').update(String(s)).digest('hex');
const now = () => Math.floor(Date.now() / 1000);
const hmac = (s, sec) => crypto.createHmac('sha256', sec).update(String(s)).digest('hex');
const defaults = () => {
  const salt = crypto.randomBytes(16).toString('hex');
  return { settings: { admin_username: 'admin', admin_password: hashPwd('admin', salt), admin_salt: salt, session_version: '', login_fail: 0, login_fail_ts: 0 },
    blacklist: '', whitelist: '', ops: [] };
};

async function getState() {
  const s = (await store().get(STATE_KEY, { type: 'json' })) || defaults();
  if (!s.settings.admin_salt) { // 旧无盐 sha256 数据：补随机盐并保留旧哈希，首次登录成功自动升级
    s.settings.admin_salt = crypto.randomBytes(16).toString('hex');
    s.settings.legacy_sha256 = s.settings.admin_password;
    await saveState(s);
  }
  return s;
}
async function saveState(s) { await store().setJSON(STATE_KEY, s); }
async function getAccess() { return (await store().get(ACCESS_KEY, { type: 'json' })) || []; }
export async function appendAccess(ip, action, detail) {
  // shortcut: 读-改-写单 Blob，自用低并发足够；高并发需改队列或分片
  const list = await getAccess();
  list.push({ time: stamp(), ip, action, detail });
  await store().setJSON(ACCESS_KEY, list.slice(-300));
}
export async function getAclFromBlob() {
  const s = await getState();
  return { black: s.blacklist || '', white: s.whitelist || '' };
}
// 对齐上游 BtPlugins::$block_plugins：清单屏蔽、核验过滤共用
const BLOCK = ['dns', 'bt_boce', 'ssl_verify', 'firewall', 'KylinOperatingSystem',
  'KingdeeApusicDistributedCache', 'BorlandCacheServer', 'GBase8s',
  'KingdeeApusicLoadBalancer', 'BorlandWebServer'];
const COS_FILES_KEY = 'admin/cos_files.json';
export async function getCosFiles() {
  const list = await store().get(COS_FILES_KEY, { type: 'json' });
  if (Array.isArray(list) && list.length) return list;
  // Blob 为空时从最近同步详情重建（skip=COS 已有、upload=本轮上传），零 COS 请求
  const logs = (await store().get(SYNC_KEY, { type: 'json' })) || [];
  const names = [...new Set((logs.at(-1)?.details || [])
    .filter(x => x.status === 'upload' || x.status === 'skip').map(x => x.name))];
  if (names.length) await store().setJSON(COS_FILES_KEY, names).catch(() => {});
  return names;
}
// 后台插件清单（直接取面板实时清单，实例内缓存 10 分钟）
let catalogCache = null;
async function getPluginCatalog(force = false) {
  if (!force && catalogCache && catalogCache.t > now()) return { ...catalogCache.d, cos: await getCosFiles() };
  const [d, cos] = await Promise.all([getLivePluginList(force).catch(() => null), getCosFiles()]);
  if (!d) return catalogCache ? catalogCache.d : { type: [], list: [], cos: [] };
  const out = {
    type: d.type || [],
    cos: Array.isArray(cos) ? cos : [],
    list: (d.list || []).map(p => ({
      name: p.name, title: p.title || p.name, type: p.type, price: p.price || 0,
      versions: (p.versions || []).map(v => `${v.m_version}.${v.version}`),
      files: (p.versions || []).map(v => (Number(p.type) === 10 && v.download) ? '' : `${p.name}-${v.m_version}.${v.version}.zip`),
    })),
  };
  catalogCache = { t: now() + 600, d: out };
  return out;
}
function addOp(s, ip, action, data) {
  const line = `${new Date(Date.now() + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19)}\t${action}\t${data}\t${ip}\n`;
  s.ops = [...(s.ops || []), line].slice(-200);
}
function parseCookie(req, name) {
  const m = (req.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : '';
}
async function authed(req, state, sec) {
  const token = parseCookie(req, 'bt_admin');
  const [payload, sig] = token.split('.');
  if (!payload || !sig || sig !== hmac(payload, sec)) return false;
  const [user, exp, ver] = payload.split('\t');
  return user === state.settings.admin_username && Number(exp) > now() && (ver || '') === (state.settings.session_version || '');
}
const COOKIE_TTL = 24 * 3600; // 后台自用：24 小时绝对有效期，缩短泄露窗口
function setCookie(user, sec, ver = '') {
  const exp = now() + COOKIE_TTL, payload = `${user}\t${exp}\t${ver}`;
  return `bt_admin=${encodeURIComponent(`${payload}.${hmac(payload, sec)}`)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_TTL}`;
}

const slideSig = (x, exp, sec) => hmac(`slide:${x}:${exp}`, sec);
const SLIDE_TOL = 8; // 允许 ±8px 对齐误差

const siteUrl = () => (process.env.SITE_URL || '').replace(/\/+$/, '');

// ===== COS 健康检查（EO 侧用环境变量密钥，面板侧只拿临时凭证） =====
let cosHealthCache = { t: 0, ok: false, msg: '' };
export async function cosHealth() {
  if (cosHealthCache.t && now() - cosHealthCache.t < 30) return cosHealthCache;
  const url = cosSignedUrl('install/manifest.json');
  if (!url) return { t: now(), ok: false, msg: '未配置 COS 参数（COS_SECRET_ID / COS_SECRET_KEY / COS_BUCKET）' };
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (r.ok) cosHealthCache = { t: now(), ok: true, msg: '对象储存已连通' };
    else if (r.status === 404) cosHealthCache = { t: now(), ok: true, msg: '对象储存已连通（尚未同步面板包）' };
    else cosHealthCache = { t: now(), ok: false, msg: `COS 返回 HTTP ${r.status}` };
  } catch (e) {
    cosHealthCache = { t: now(), ok: false, msg: 'COS 连接失败：' + ((e.cause && e.cause.code) || e.message || '网络不可达') };
  }
  return cosHealthCache;
}

// ===== 腾讯云 STS 临时凭证：仅授权 btcloud/ 前缀，面板插件不保存永久密钥 =====
const tcHmac = (key, msg) => crypto.createHmac('sha256', key).update(msg).digest();
async function stsTempCreds(duration = 7200) {
  const sid = process.env.COS_SECRET_ID, skey = process.env.COS_SECRET_KEY, bucket = process.env.COS_BUCKET;
  if (!sid || !skey || !bucket) return { ok: false, msg: '未配置 COS 参数' };
  const region = process.env.COS_REGION || 'ap-shanghai';
  const appid = bucket.split('-').pop();
  if (!/^\d+$/.test(appid)) return { ok: false, msg: 'COS_BUCKET 需为 name-appid 格式' };
  const policy = {
    version: '2.0',
    statement: [{
      effect: 'allow',
      action: ['name/cos:PutObject', 'name/cos:GetObject', 'name/cos:HeadObject', 'name/cos:DeleteObject', 'name/cos:GetBucket'],
      resource: [
        `qcs::cos:${region}:uid/${appid}:${bucket}/btcloud/*`,
        `qcs::cos:${region}:uid/${appid}:${bucket}/`,
      ],
    }],
  };
  const payload = JSON.stringify({
    Name: 'btcloud-kaixin',
    Policy: encodeURIComponent(JSON.stringify(policy)),
    DurationSeconds: duration,
  });
  const ts = now();
  const date = new Date(ts * 1000).toISOString().slice(0, 10);
  const host = 'sts.tencentcloudapi.com';
  const ctype = 'application/json; charset=utf-8';
  const canonicalRequest = `POST\n/\n\ncontent-type:${ctype}\nhost:${host}\n\ncontent-type;host\n${sha256(payload)}`;
  const scope = `${date}/sts/tc3_request`;
  const stringToSign = `TC3-HMAC-SHA256\n${ts}\n${scope}\n${sha256(canonicalRequest)}`;
  const kDate = tcHmac('TC3' + skey, date);
  const kService = tcHmac(kDate, 'sts');
  const kSigning = tcHmac(kService, 'tc3_request');
  const signature = tcHmac(kSigning, stringToSign).toString('hex');
  const authorization = `TC3-HMAC-SHA256 Credential=${sid}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`;
  try {
    const r = await fetch(`https://${host}/`, {
      method: 'POST', signal: AbortSignal.timeout(9000),
      headers: {
        Authorization: authorization, 'Content-Type': ctype,
        'X-TC-Action': 'GetFederationToken', 'X-TC-Timestamp': String(ts),
        'X-TC-Version': '2018-08-13', 'X-TC-Region': region,
      },
      body: payload,
    });
    const d = await r.json().catch(() => null);
    const c = d && d.Response && d.Response.Credentials;
    if (!c || !c.TmpSecretId || !c.TmpSecretKey || !c.Token) {
      const err = d && d.Response && d.Response.Error;
      return { ok: false, msg: (err && `${err.Code}：${err.Message}`) || `STS HTTP ${r.status}` };
    }
    return {
      ok: true,
      creds: {
        secret_id: c.TmpSecretId, secret_key: c.TmpSecretKey, token: c.Token,
        bucket, region, domain: process.env.COS_DOMAIN || '',
        expired: Number(d.Response.ExpiredTime || (ts + duration)),
      },
    };
  } catch (e) {
    return { ok: false, msg: ((e.cause && e.cause.code) || e.message || 'STS 请求失败') };
  }
}

async function panelCall(method, data = {}, opts = {}) {
  const { url: btUrl, key: btKey } = await getPanelCreds();
  if (!btUrl || !btKey) return { status: false, msg: '请在 EO 环境变量配置 BT_URL / BT_KEY' };
  const extra = { ...data };
  if (opts.cos) {
    const c = await stsTempCreds();
    if (!c.ok) return { status: false, msg: '获取 COS 临时凭证失败：' + c.msg };
    extra.cos = JSON.stringify(c.creds);
  }
  const t = now();
  const body = new URLSearchParams({ request_token: md5(String(t) + md5(btKey)), request_time: String(t), site: siteUrl(), ...extra });
  const u = `${btUrl}/plugin?action=a&name=kaixin&s=${method}`;
  const insecure = process.env.BT_TLS_INSECURE === '1' && btUrl.startsWith('https://');
  try {
    let r;
    if (insecure) {
      // fetch 不支持关闭 TLS 校验，自签证书场景改用 node:https
      const payload = body.toString();
      r = await new Promise((resolve, reject) => {
        const req = https.request(u, {
          method: 'POST', rejectUnauthorized: false, timeout: 15000,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(payload) },
        }, res => {
          let s = '';
          res.setEncoding('utf8');
          res.on('data', c => { s += c; });
          res.on('end', () => resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode, json: async () => JSON.parse(s),
          }));
        });
        req.on('timeout', () => req.destroy(Object.assign(new Error('请求超时'), { code: 'ETIMEDOUT' })));
        req.on('error', reject);
        req.end(payload);
      });
    } else {
      r = await fetch(u, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body, signal: AbortSignal.timeout(15000),
      });
    }
    if (!r.ok) return { status: false, msg: `面板返回 HTTP ${r.status}（请检查面板绑定域名/安全入口/IP 白名单）` };
    return await r.json();
  } catch (e) {
    const detail = (e.cause && (e.cause.code || e.cause.message)) || e.message || '网络不可达';
    const hint = btUrl.startsWith('https://')
      ? '；自签证书请在 EO 环境变量设置 BT_TLS_INSECURE=1，或为面板配置受信任证书'
      : '；HTTPS 端口不能用 http:// 访问，BT_URL 请保持 https:// 并核对端口';
    return { status: false, msg: `面板连接失败：${detail}${hint}` };
  }
}
const AUTO_KEY = 'admin/auto_sync.json';
let autoMem = 0;
export async function maybeAutoSync() {
  const tc = await getThirdCloud();
  if (tc.bt_type === 1) return false; // 第三方云端源不由本机触发面板同步
  const { url, key } = await getPanelCreds();
  if (!url || !key) return false;
  if (now() - autoMem < 300) return false; // 实例内 5 分钟最多检查一次
  autoMem = now();
  const st = (await store().get(AUTO_KEY, { type: 'json' })) || {};
  if (now() - Number(st.last_ts || 0) < 6 * 3600) return false;
  const r = await panelCall('start_sync', { scope: '1', force: '0' }, { cos: true });
  if (r && r.status) {
    await store().setJSON(AUTO_KEY, { last_ts: now() });
    return true;
  }
  return false;
}
export async function handleAdmin(req, path, form, clientIp = 'unknown') {
  const state = await getState();
  const opIp = clientIp || 'unknown';
  let sec = process.env.ADMIN_SECRET || state.secret;
  if (!sec) { // 无环境变量时生成随机密钥并持久化，避免固定密钥被伪造
    sec = crypto.randomBytes(32).toString('hex');
    state.secret = sec;
    await saveState(state);
  }
  if (path === '/admin/verifycode') {
    const x = 40 + Math.floor(Math.random() * 181); // 300px 轨道，方块 40px，落点 40~220
    const exp = now() + 300;
    return json({ x, exp, sig: slideSig(x, exp, sec) });
  }
  if (path === '/admin/login' && req.method === 'POST') {
    const slide = Number(form.get('slide')), exp = Number(form.get('exp')), sig = form.get('sig') || '';
    let slideOk = false;
    if (Number.isFinite(slide) && Number.isFinite(exp) && exp > now() && sig) {
      const pos = Math.round(slide);
      for (let d = -SLIDE_TOL; d <= SLIDE_TOL; d++) {
        if (sig === slideSig(pos + d, exp, sec)) { slideOk = true; break; }
      }
    }
    if (!slideOk) return json({ code: -1, msg: '滑动验证未通过' });
    const user = form.get('username') || '', pwd = form.get('password') || '';
    const s = state.settings;
    if (Number(s.login_fail || 0) >= 5 && now() - Number(s.login_fail_ts || 0) < 300) {
      return json({ code: -1, msg: '密码错误次数过多，请 5 分钟后再试' });
    }
    if (user !== s.admin_username || !verifyPwd(pwd, s)) {
      s.login_fail = Number(s.login_fail || 0) + 1;
      s.login_fail_ts = now();
      await saveState(state);
      return json({ code: -1, msg: '用户名或密码错误' });
    }
    s.login_fail = 0; s.login_fail_ts = 0;
    s.session_version = crypto.randomBytes(8).toString('hex'); // 单会话：新登录立即作废旧 Cookie
    if (s.legacy_sha256) { s.admin_password = hashPwd(pwd, s.admin_salt); delete s.legacy_sha256; }
    addOp(state, opIp, '登录后台', user);
    await saveState(state);
    return json({ code: 0 }, 200, { 'Set-Cookie': setCookie(user, sec, s.session_version || '') });
  }
  if (path === '/admin/logout') {
    return json({ code: 0 }, 200, { 'Set-Cookie': 'bt_admin=; Path=/; Max-Age=0' });
  }
  if (!(await authed(req, state, sec))) return json({ code: -1, msg: '未登录' }, 401);

  if (path === '/admin/state') {
    const access = await getAccess();
    return json({
      code: 0,
      must_change_pwd: verifyPwd('admin', state.settings),
      settings: { admin_username: state.settings.admin_username },
      blacklist: state.blacklist || '', whitelist: state.whitelist || '',
      ops: (state.ops || []).slice(-100).reverse(),
      access: access.slice(-100).reverse(),
      release: { version: UPSTREAM.version, update_msg: UPSTREAM.update_msg, update_date: UPSTREAM.update_date },
      stats: { ops: (state.ops || []).length, access: access.length, black: (state.blacklist || '').split(/\r?\n/).filter(Boolean).length, white: (state.whitelist || '').split(/\r?\n/).filter(Boolean).length },
    });
  }
  if (path === '/admin/third_cloud') {
    if (req.method === 'POST') {
      const btType = Number(form.get('bt_type'));
      if (![0, 1].includes(btType)) return json({ code: -1, msg: '对接方式无效' });
      const btSurl = (form.get('bt_surl') || '').trim();
      if (btSurl && !/^https?:\/\/.+\/$/.test(btSurl)) return json({ code: -1, msg: '第三方云端首页 URL 需以 http(s):// 开头且以 / 结尾' });
      const out = { bt_type: btType, bt_surl: btSurl };
      await store().setJSON(THIRD_KEY, out);
      thirdMem = { t: now(), d: out };
      addOp(state, opIp, '更新第三方云端对接', btType ? btSurl : '自建面板(EO 变量)');
      await saveState(state);
      return json({ code: 0 });
    }
    return json({ code: 0, ...await getThirdCloud() });
  }
  if (path === '/admin/third_cloud_check' && req.method === 'POST') {
    const tc = await getThirdCloud();
    const input = (form.get('bt_surl') || '').trim();
    let r, source;
    try {
      if (input) {
        if (!/^https?:\/\/.+\/$/.test(input)) return json({ code: -1, msg: '第三方云端首页 URL 需以 http(s):// 开头且以 / 结尾' });
        r = await verifyThirdCloud(input); source = 'third';
      } else if (tc.bt_type === 1 && tc.bt_surl) {
        r = await verifyThirdCloud(tc.bt_surl); source = 'third';
      } else {
        // 自建面板源：从面板清单与 COS 入库清单交集抽一个付费插件包，核验面板适配结果
        const [d, cos] = await Promise.all([getLivePluginList().catch(() => null), getCosFiles()]);
        const cosSet = new Set(cos || []);
        const items = (d?.list || []).filter(p => ![5, 10].includes(Number(p.type)) && p.versions?.length);
        const zipOf = p => `${p.name}-${p.versions[0].m_version}.${p.versions[0].version}.zip`;
        const pick = items.find(p => [8, 12].includes(Number(p.type)) && cosSet.has(zipOf(p)))
          || items.find(p => cosSet.has(zipOf(p)));
        if (!pick) return json({ code: -1, msg: 'COS 入库清单中暂无可核验的插件包，请先执行插件同步' });
        r = await verifyCosPackage('plugins/package/' + zipOf(pick)); source = 'panel';
      }
      addOp(state, opIp, '核验插件源', `${source} ${r.plugin || '-'} ${r.msg || ''}`);
      await saveState(state);
      return json({ code: 0, source, ...r });
    } catch (e) {
      return json({ code: -1, msg: '核验失败：' + (e.message || '连接异常') });
    }
  }
  if (path === '/admin/license') {
    if (req.method === 'POST') {
      const level = form.get('level') || '';
      if (!['free', 'pro', 'ltd'].includes(level)) return json({ code: -1, msg: '授权等级无效' });
      await store().setJSON(LICENSE_KEY, { level });
      addOp(state, opIp, '更新授权等级', level);
      await saveState(state);
      return json({ code: 0 });
    }
    return json({ code: 0, level: await getLicenseLevel() });
  }
  if (path === '/admin/set' && req.method === 'POST') {
    const s = state.settings;
    const newpwd = form.get('newpwd'), newuser = (form.get('newuser') || '').trim();
    if (!newpwd && !newuser) return json({ code: -1, msg: '请填写新账号或新密码' });
    if (!verifyPwd(form.get('oldpwd') || '', s)) return json({ code: -1, msg: '旧密码不正确' });
    if (newuser) {
      if (!/^[a-zA-Z0-9_-]{3,24}$/.test(newuser)) return json({ code: -1, msg: '账号需 3-24 位字母/数字/下划线/短横线' });
      s.admin_username = newuser;
    }
    if (newpwd) {
      if (newpwd !== form.get('newpwd2')) return json({ code: -1, msg: '两次新密码不一致' });
      s.admin_salt = crypto.randomBytes(16).toString('hex');
      s.admin_password = hashPwd(newpwd, s.admin_salt);
      delete s.legacy_sha256;
    }
    s.session_version = crypto.randomBytes(8).toString('hex'); // 账号/密码变更作废所有旧会话 Cookie
    addOp(state, opIp, '更新管理员账号或密码', '');
    await saveState(state);
    return json({ code: 0 }, 200, { 'Set-Cookie': 'bt_admin=; Path=/; Max-Age=0' });
  }
  if (path === '/admin/acl' && req.method === 'POST') {
    state.blacklist = form.get('blacklist') || '';
    state.whitelist = form.get('whitelist') || '';
    addOp(state, opIp, '更新黑白名单', '');
    await saveState(state);
    return json({ code: 0 });
  }
  if (path === '/admin/clear_logs' && req.method === 'POST') {
    const type = form.get('type') || 'all';
    if (type === 'all' || type === 'access') await store().setJSON(ACCESS_KEY, []);
    if (type === 'all' || type === 'ops') { state.ops = []; await saveState(state); }
    return json({ code: 0 });
  }
  if (path === '/admin/clear_sync' && req.method === 'POST') {
    const type = form.get('type') === 'panel' ? 'panel' : 'sync';
    const { url, key } = await getPanelCreds();
    // 面板侧记录为唯一写入源：先清面板（日志与进度），成功后再清 EO 缓存，避免下次读取又被面板记录填回
    if (url && key) {
      const d = await panelCall('clear_log', { kind: type });
      if (!d || !d.status) return json({ code: -1, msg: (d && d.msg) || '面板侧记录清理失败' });
    }
    if (type === 'sync') await store().setJSON(SYNC_KEY, []);
    addOp(state, opIp, type === 'panel' ? '清空面板同步记录' : '清空插件同步记录', '');
    await saveState(state);
    return json({ code: 0, msg: type === 'panel' ? '面板同步记录已清空' : '插件同步记录已清空' });
  }
  if (path === '/admin/plugins') {
    maybeAutoSync().catch(() => {});
    return json(await getPluginCatalog(new URL(req.url).searchParams.has('force')));
  }
  if (path === '/admin/sync') {
    const tc = await getThirdCloud();
    if (tc.bt_type === 1) {
      return json(req.method === 'POST'
        ? { code: -1, msg: '当前使用第三方云端源，无需本机触发面板同步；插件包由该云端提供' }
        : { code: 0, configured: !!tc.bt_surl, source: 'third', progress: null, logs: [] });
    }
    const logs = (await store().get(SYNC_KEY, { type: 'json' })) || [];
    if (req.method === 'POST') {
      const d = await panelCall('start_sync', { scope: form.get('scope') || '1', force: form.get('force') || '0' }, { cos: true });
      if (!d || !d.status) return json({ code: -1, msg: (d && d.msg) || '启动同步失败' });
      return json({ code: 0, started: true });
    }
    const pl = await panelCall('get_sync_log', {}).catch(() => null);
    const panelOk = !!(pl && pl.status && Array.isArray(pl.logs));
    if (panelOk) {
      // 面板日志为唯一权威：覆盖 EO 缓存；面板清空日志时后台同步清空
      const fresh = pl.logs.slice(-50);
      if (JSON.stringify(fresh) !== JSON.stringify(logs)) {
        await store().setJSON(SYNC_KEY, fresh);
        if (fresh.length) {
          const last = fresh[fresh.length - 1];
          addOp(state, opIp, '同步插件到 COS', `上传${last.uploaded}/跳过${last.skipped}/失败${last.failed}/下架${last.unavailable || 0}`);
          await saveState(state);
        }
      }
      logs.length = 0; logs.push(...fresh);
    }
    // 面板不可访问时只保留 EO 已有缓存，不采样写入，避免旧日志复活或耗时偏差
    const p = panelOk ? await panelCall('get_progress', {}) : null;
    const progress = p && p.status ? p.progress : null;
    const stat = panelOk ? logs[logs.length - 1] : (progress && progress.stat);
    if (stat) {
      const uploaded = (stat.details || []).filter(x => x.status === 'upload' || x.status === 'skip').map(x => x.name);
      if (uploaded.length) await store().setJSON(COS_FILES_KEY, [...new Set([...await getCosFiles(), ...uploaded])]);
    }
    const { url, key } = await getPanelCreds();
    return json({ code: 0, configured: !!(url && key), source: 'panel', progress, logs: logs.slice(-20).reverse() });
  }
  if (path === '/admin/health') {
    const { url, key } = await getPanelCreds();
    const configured = !!(url && key);
    const cos = await cosHealth();
    const p = configured
      ? await panelCall('ping', { cos_ok: cos.ok ? '1' : '0', cos_msg: cos.msg || '' }).catch(() => ({ status: false, msg: '面板不可达' }))
      : { status: false, msg: '未配置 BT_URL / BT_KEY' };
    const panelOk = !!(p && p.status);
    return json({
      code: 0, configured, site_url: siteUrl(),
      cos: { ok: !!cos.ok, msg: cos.msg || '' },
      panel: { ok: panelOk, msg: panelOk ? '面板已连接' : ((p && p.msg) || '面板已中断') },
    });
  }
  if (path === '/admin/panel_ping' && req.method === 'POST') {
    const { url, key } = await getPanelCreds();
    if (!url || !key) return json({ code: -1, ok: false, msg: '未配置面板连接：请在 EO 环境变量添加 BT_URL 与 BT_KEY' });
    const ch = await cosHealth();
    const d = await panelCall('ping', { cos_ok: ch.ok ? '1' : '0', cos_msg: ch.msg || '' });
    const ok = !!(d && d.status);
    if (ok) {
      addOp(state, opIp, '连接面板通讯', siteUrl());
      await saveState(state);
    }
    return json({ code: ok ? 0 : -1, ok, site_url: siteUrl(), msg: ok ? '面板已连接（站点域名已同步）' : ((d && d.msg) || '面板连接失败') });
  }
  if (path === '/admin/panel_sync') {
    const { url, key } = await getPanelCreds();
    const configured = !!(url && key);
    if (req.method === 'POST') {
      if (!configured) return json({ code: -1, msg: '未配置面板连接：请在 EO 环境变量添加 BT_URL 与 BT_KEY' });
      const d = await panelCall('start_panel_sync', {}, { cos: true });
      if (!d || !d.status) return json({ code: -1, msg: (d && d.msg) || '启动面板同步失败' });
      addOp(state, opIp, '同步面板包到 COS', siteUrl());
      await saveState(state);
      return json({ code: 0, started: true });
    }
    const [p, l, manifest] = await Promise.all([
      panelCall('get_panel_progress', {}).catch(() => null),
      panelCall('get_panel_log', {}).catch(() => null),
      getPanelManifest(),
    ]);
    return json({
      code: 0, configured, site_url: siteUrl(), manifest,
      progress: p && p.status ? p.progress : null,
      logs: l && l.status ? (l.logs || []).slice(-10).reverse() : [],
    });
  }
  return json({ code: -1, msg: '不支持当前操作' }, 404);
}

// 一键部署清单：对齐上游 Plugins::get_deplist，主面板 kaixin.get_deplist 实时拉官方 v2，Blob 缓存兜底
const DEPLIST_KEY = 'admin/deplist.json';
let deplistCache = { t: 0, d: null, fail: 0 };
export async function getLiveDeplist(force = false) {
  if (!force && deplistCache.d && now() - deplistCache.t < 600) return deplistCache.d;
  const cached = await store().get(DEPLIST_KEY, { type: 'json' }).catch(() => null);
  const fallback = cached?.d && now() - Number(cached.t) < 7 * 86400 ? cached.d : null;
  if (!force && cached?.d && now() - Number(cached.t) < 600) return cached.d;
  if (!force && deplistCache.fail && now() - deplistCache.fail < 600) return fallback;
  const d = await panelCall('get_deplist', {}).catch(() => null);
  if (!d || !Array.isArray(d.list) || !Array.isArray(d.type)) {
    deplistCache.fail = now();
    return fallback;
  }
  deplistCache = { t: now(), d, fail: 0 };
  await store().setJSON(DEPLIST_KEY, { t: deplistCache.t, d }).catch(() => {});
  return d;
}

// 客户端插件清单：优先面板 kaixin 实时拉取，补齐授权字段；Blob 缓存 10 分钟，失败兜底最长 7 天
const CATALOG_KEY = 'admin/plugin_catalog.json';
const CATALOG_TTL = 600, CATALOG_MAX_STALE = 7 * 86400, CATALOG_FAIL_BACKOFF = 600;
let liveCache = { t: 0, d: null, fail: 0, level: '', src: '' };
export async function getLivePluginList(force = false) {
  const level = await getLicenseLevel();
  const tc = await getThirdCloud();
  const src = tc.bt_type === 1 ? `third:${tc.bt_surl || ''}` : 'panel';
  if (!force && liveCache.d && liveCache.src === src && liveCache.level === level && now() - liveCache.t < CATALOG_TTL) return liveCache.d;
  const cached = await store().get(CATALOG_KEY, { type: 'json' }).catch(() => null);
  const age = cached?.t ? now() - Number(cached.t) : Infinity;
  const fallback = cached?.d && cached.src === src && cached.level === level && age < CATALOG_MAX_STALE ? cached.d : null;
  if (!force && cached?.d && cached.src === src && cached.level === level && age < CATALOG_TTL) {
    liveCache = { t: Number(cached.t), d: cached.d, fail: 0, level, src };
    return cached.d;
  }
  if (!force && liveCache.fail && now() - liveCache.fail < CATALOG_FAIL_BACKOFF) return fallback;
  // 二选一：bt_type=1 走第三方云端清单（对齐 ThirdPlugins::get_plugin_list），否则走自建专业版面板
  let d = null;
  if (tc.bt_type === 1) {
    if (/^https?:\/\/.+\/$/.test(tc.bt_surl)) {
      d = await fetch(tc.bt_surl + 'api/panel/get_soft_list', { signal: AbortSignal.timeout(12000) })
        .then(r => r.ok ? r.json() : null).catch(() => null);
    }
  } else {
    d = await panelCall('get_plugin_list', {}).catch(() => null);
  }
  if (!d || !Array.isArray(d.list) || !Array.isArray(d.type) || !d.list.length) {
    liveCache.fail = now();
    return fallback;
  }
  const c = crypto.createCipheriv('aes-128-cbc', Buffer.from('FB8upo8XMgP5by54'), Buffer.from('lOrrq3lNEURZNdK7'));
  d.aln = Buffer.concat([c.update('9999'), c.final()]).toString('base64');
  Object.assign(d, { ip: '127.0.0.1', serverid: '', beta: 0, uid: 1, skey: '',
    pro: level === 'free' ? -1 : 0, ltd: level === 'ltd' ? 0 : -1 });
  // 与同步 scope 同口径：免费版仅免费、专业版含专业版、企业版全量；运行环境(type 5)与第三方应用(type 10)均保留
  d.list = d.list.filter(p => {
    const t = Number(p.type);
    if (BLOCK.includes(p.name)) return false; // 对齐上游 BtPlugins::$block_plugins
    if (level === 'free' && (t === 8 || t === 12)) return false;
    if (level === 'pro' && t === 12) return false;
    return true;
  });
  for (const p of d.list) if ('endtime' in p) p.endtime = 0;
  liveCache = { t: now(), d, fail: 0, level, src };
  await store().setJSON(CATALOG_KEY, { t: liveCache.t, level, src, d }).catch(() => {});
  return d;
}

// ===== 插件源包体核验（对齐上游拉取规则） =====
// 第三方云端对接核验：严格对齐上游 BtPlugins.php / ThirdPlugins.php 拉取官方插件的规则。
// 清单需含非空 list/type 并过滤 $block_plugins；POST down/download_plugin {name,version,os} + PK 头校验；
// 主程序适配判定同 upstream 的 decode_plugin_main_local（含 'import ' 即明文）；接口引用逐条核对。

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

export function zipEntryBuf(buf, target) {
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
      return method === 0 ? raw : zlib.inflateRawSync(raw);
    }
    off += 46 + nlen + elen + clen;
  }
  return null;
}

export function zipRead(buf, target) {
  const b = zipEntryBuf(buf, target);
  return b ? b.toString('utf8') : null;
}

// 审计用：检查插件包主程序是否明文、UTF-8 无乱码、已去官方接口暗桩
export function auditPluginZip(zip, name) {
  if (zip.subarray(0, 4).toString('hex') !== '504b0304') return { ok: false, utf8: false, decoded: false, noauth: false, hooks: [], msg: '不是有效 ZIP' };
  let bytes;
  try { bytes = zipEntryBuf(zip, `${name}/${name}_main.py`); } catch { bytes = null; }
  if (!bytes) return { skip: true, ok: false, msg: '包内无主程序文件' };
  let text, utf8 = true;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { utf8 = false; text = bytes.toString('utf8'); }
  const garble = text.includes('\uFFFD');
  const decoded = bytes.length > 10 && text.includes('import ');
  const hooks = HOOKS.filter(h => text.includes(h));
  const noauth = !hooks.length;
  const ok = utf8 && !garble && decoded && noauth;
  return {
    ok, utf8, garble, decoded, noauth, hooks: hooks.slice(0, 5), hookCount: hooks.length,
    lines: text.split('\n').length, size: bytes.length,
    msg: ok ? '明文且已去暗桩'
      : (!utf8 || garble) ? '主程序含非法 UTF-8/乱码'
      : !decoded ? '主程序未解密'
      : `残留官方接口引用 ${hooks.length} 条`,
  };
}

// 审计用：扫描面板包内脚本是否残留占位域名
export function scanPanelZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const hits = [];
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const size = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28), elen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    off += 46 + nlen + elen + clen;
    if (!/\.(py|sh|js)$/i.test(name)) continue;
    let data;
    try {
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
      const raw = buf.subarray(start, start + size);
      data = method === 0 ? raw : zlib.inflateRawSync(raw);
    } catch { continue; }
    if (data.includes('http://www.example.com') || data.includes('http:\\/\\/www.example.com')) hits.push(name);
  }
  return hits;
}

export async function auditPackage(name, version) {
  const url = cosSignedUrl(`plugins/package/${name}-${version}.zip`);
  if (!url) return { status: false, msg: '未配置 COS 参数' };
  const r = await fetch(url, { signal: AbortSignal.timeout(30000) }).catch(() => null);
  if (!r || !r.ok) return { status: true, name, version, ok: false, msg: `COS 读取失败（HTTP ${r ? r.status : 'timeout'}）` };
  return { status: true, name, version, ...auditPluginZip(Buffer.from(await r.arrayBuffer()), name) };
}

export async function auditPanel(which = 'update') {
  const manifest = await getPanelManifest();
  const version = manifest?.version || UPSTREAM.version;
  const key = which === 'src' ? 'install/src/panel6.zip' : `install/update/LinuxPanel-${version}.zip`;
  const url = cosSignedUrl(key);
  if (!url) return { status: false, msg: '未配置 COS 参数' };
  const r = await fetch(url, { signal: AbortSignal.timeout(120000) }).catch(() => null);
  if (!r || !r.ok) return { status: true, which, key, version, ok: false, msg: `COS 读取失败（HTTP ${r ? r.status : 'timeout'}）` };
  const buf = Buffer.from(await r.arrayBuffer());
  const pk = buf.subarray(0, 4).toString('hex') === '504b0304';
  const hits = pk ? scanPanelZip(buf) : null;
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return {
    status: true, which, key, version, ok: pk && !!hits && !hits.length, size: buf.length, pk, sha256,
    placeholderCount: hits ? hits.length : -1, placeholder: hits ? hits.slice(0, 10) : [],
    manifest: manifest ? { version: manifest.version, hash: manifest.hash, update_time: manifest.update_time, site_url: manifest.site_url || '' } : null,
    hashMatch: which === 'update' && manifest ? sha256 === manifest.hash : null,
  };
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
    msg: decoded && noauth ? '包体已适配、接口检查通过' : (!decoded ? '包体待适配' : `发现 ${hooks.length} 条官方接口引用`),
  };
}

async function verifyThirdCloud(surl, timeout = 15000) {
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

// 自建面板源：核验本云端 COS 中由面板适配直传的插件包
async function verifyCosPackage(key, timeout = 15000) {
  const url = cosSignedUrl(key);
  if (!url) return { ok: false, msg: '未配置 COS 参数' };
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!r.ok) return { ok: false, msg: `COS 插件包 HTTP ${r.status}` };
  const m = key.match(/plugins\/package\/(.+)-([0-9.]+)\.zip$/);
  if (!m) return { ok: false, msg: '插件包路径格式不正确' };
  return verifyZip(Buffer.from(await r.arrayBuffer()), m[1], m[2], '');
}
