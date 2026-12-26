// 后台管理 API：状态全部存 EO Blob（绝不写 GitHub，避免触发 EO 自动构建）。
import crypto from 'node:crypto';
import { getStore } from '@edgeone/pages-blob';
import { CFG as cfg } from './data.js';

const store = () => getStore({ name: 'btcloud', consistency: 'strong' });
const json = (d, status = 200, headers = {}) => new Response(JSON.stringify(d), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
});
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const now = () => Math.floor(Date.now() / 1000);
const secret = () => process.env.ADMIN_SECRET || sha256(cfg.syskey || 'btcloud');
const hmac = s => crypto.createHmac('sha256', secret()).update(String(s)).digest('hex');

const defaults = () => ({
  admin_username: 'admin',
  admin_password: sha256('123456'),
  whitelist: '0',
  download_page: '1',
  new_version: cfg.new_version,
  update_msg: cfg.update_msg,
  update_date: cfg.update_date,
});
async function settings() { return (await store().get('config/settings.json', { type: 'json' })) || defaults(); }
async function readText(key) { return (await store().get(key)) || ''; }

function parseCookie(req, name) {
  const raw = req.headers.get('cookie') || '';
  const m = raw.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : '';
}
async function authed(req) {
  const s = await settings();
  const token = parseCookie(req, 'bt_admin');
  const [payload, sig] = token.split('.');
  if (!payload || !sig || sig !== hmac(payload)) return false;
  const [user, exp] = payload.split('\t');
  return user === s.admin_username && Number(exp) > now();
}
function setCookie(user) {
  const exp = now() + 7 * 86400;
  const val = encodeURIComponent(`${user}\t${exp}.${hmac(`${user}\t${exp}`)}`);
  return `bt_admin=${val}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}`;
}
async function opLog(req, action, data) {
  const ip = req.headers.get('x-forwarded-for') || 'unknown';
  const line = `${new Date(Date.now() + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19)}\t${action}\t${data}\t${ip}\n`;
  await store().setJSON('ops.json', [...((await store().get('ops.json', { type: 'json' })) || []), line].slice(-500));
}

export async function handleAdmin(req, path, form) {
  if (path === '/admin/verifycode') {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    return json({ code, sig: hmac('captcha:' + code) });
  }
  if (path === '/admin/login' && req.method === 'POST') {
    const s = await settings();
    const code = form.get('code') || '', sig = form.get('sig') || '';
    const okCaptcha = /^\d{4}$/.test(code) && sig === hmac('captcha:' + code);
    if (!okCaptcha) return json({ code: -1, msg: '验证码错误' });
    const user = form.get('username') || '', pwd = form.get('password') || '';
    if (user !== s.admin_username || sha256(pwd) !== s.admin_password) return json({ code: -1, msg: '用户名或密码错误' });
    await opLog(req, '登录后台', user);
    return json({ code: 0 }, 200, { 'Set-Cookie': setCookie(user) });
  }
  if (path === '/admin/logout') {
    return json({ code: 0 }, 200, { 'Set-Cookie': 'bt_admin=; Path=/; Max-Age=0' });
  }
  if (!(await authed(req))) return json({ code: -1, msg: '未登录' }, 401);

  if (path === '/admin/state') {
    const s = await settings();
    const black = await readText('acl/blacklist.txt'), white = await readText('acl/whitelist.txt');
    const ops = (await store().get('ops.json', { type: 'json' })) || [];
    const records = (await store().get('records.json', { type: 'json' })) || {};
    return json({
      settings: { ...s, admin_password: undefined },
      blacklist: black, whitelist: white,
      ops: ops.slice(-100).reverse(),
      records: Object.values(records).sort((a, b) => (b.usetime || '').localeCompare(a.usetime || '')).slice(0, 100),
      stats: { records: Object.keys(records).length, ops: ops.length, version: cfg.new_version },
    });
  }
  if (path === '/admin/set' && req.method === 'POST') {
    const s = await settings();
    const next = { ...s };
    for (const k of ['whitelist', 'download_page', 'new_version', 'update_msg', 'update_date']) {
      if (form.has(k)) next[k] = form.get(k);
    }
    if (form.get('newpwd')) {
      if (sha256(form.get('oldpwd') || '') !== s.admin_password) return json({ code: -1, msg: '旧密码不正确' });
      if (form.get('newpwd') !== form.get('newpwd2')) return json({ code: -1, msg: '两次新密码不一致' });
      next.admin_password = sha256(form.get('newpwd'));
    }
    await store().setJSON('config/settings.json', next);
    await opLog(req, '修改设置', Object.keys(form).join(','));
    return json({ code: 0 });
  }
  if (path === '/admin/acl' && req.method === 'POST') {
    await store().set('acl/blacklist.txt', form.get('blacklist') || '');
    await store().set('acl/whitelist.txt', form.get('whitelist') || '');
    await opLog(req, '更新黑白名单', '');
    return json({ code: 0 });
  }
  if (path === '/admin/ssl' && req.method === 'POST') {
    // shortcut: Node 运行时无 x509 签发 API，CA 证书签发需外部 openssl；此处仅校验参数
    const domain = form.get('domain') || '';
    if (!domain) return json({ code: -1, msg: '域名不能为空' });
    return json({ code: -1, msg: '请在有 openssl 的环境执行 CA 签发，EO 云函数不支持 x509 签发' });
  }
  return json({ code: -1, msg: '不支持当前操作' }, 404);
}
