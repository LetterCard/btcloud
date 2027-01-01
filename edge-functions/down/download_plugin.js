// 边缘函数代理 COS 插件包：补 File-size / Content-md5（面板 __download_plugin 强依赖），无云函数 6MB body 上限。
// shortcut: 仅覆盖默认自建面板源(bt_type=0)；切第三方云端源(bt_type=1)时需在边缘函数侧另读 Blob 配置再转发。
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
const sha1 = async (s) => hex(await crypto.subtle.digest('SHA-1', enc.encode(s)));
const hmac = async (key, s) => {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(s)));
};
const json = (d, status = 200) => new Response(JSON.stringify(d), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
});

async function cosSignedUrl(key, method, env) {
  const sid = env.COS_SECRET_ID, skey = env.COS_SECRET_KEY, bucket = env.COS_BUCKET;
  if (!sid || !skey || !bucket) return null;
  const region = env.COS_REGION || 'ap-shanghai';
  const domain = (env.COS_DOMAIN || `${bucket}.cos.${region}.myqcloud.com`).replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const t = Math.floor(Date.now() / 1000), keyTime = `${t};${t + 3600}`;
  const signKey = await hmac(skey, keyTime);
  const pathname = '/btcloud/' + key.replace(/^\/+/, '');
  const httpString = `${method}\n${pathname}\n\n\n`;
  const stringToSign = `sha1\n${keyTime}\n${await sha1(httpString)}\n`;
  const signature = await hmac(signKey, stringToSign);
  return `https://${domain}${pathname}?q-sign-algorithm=sha1&q-ak=${sid}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=&q-url-param-list=&q-signature=${signature}`;
}

export async function onRequest(context) {
  const req = context.request, url = new URL(req.url);
  const form = new URLSearchParams(await req.text().catch(() => ''));
  const name = form.get('name') || url.searchParams.get('name');
  const version = form.get('version') || url.searchParams.get('version');
  if (!name || !version || !/^[a-zA-Z0-9_]+$/.test(name) || !/^[a-zA-Z0-9._-]+$/.test(version) || version.includes('..')) {
    return json({ status: false, msg: '参数不正确' });
  }
  const key = `plugins/package/${name}-${version}.zip`;
  const env = context.env || {};
  const headUrl = await cosSignedUrl(key, 'head', env);
  const getUrl = await cosSignedUrl(key, 'get', env);
  if (!headUrl || !getUrl) return json({ status: false, msg: '未配置 COS 参数' }, 404);
  const head = await fetch(headUrl, { method: 'HEAD' });
  if (!head.ok) return json({ status: false, msg: '云端插件包暂不可用' }, 404);
  const size = head.headers.get('content-length'), md5 = head.headers.get('x-cos-meta-md5');
  if (!size || !md5) return json({ status: false, msg: '云端插件包缺少校验信息，请重新同步' }, 404);
  const up = await fetch(getUrl);
  if (!up.ok || !up.body) return json({ status: false, msg: '云端插件包暂不可用' }, 404);
  return new Response(up.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'public, max-age=300',
      'File-size': size,
      'Content-md5': md5,
    },
  });
}
