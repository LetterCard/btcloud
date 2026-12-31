// COS v5 预签名直链：桶保持私有，签名只签路径，COS_DOMAIN 可指向同一桶的自定义域名。
import crypto from 'node:crypto';

export function cosSignedUrl(key, method = 'get') {
  const sid = process.env.COS_SECRET_ID, skey = process.env.COS_SECRET_KEY, bucket = process.env.COS_BUCKET;
  if (!sid || !skey || !bucket) return null;
  const region = process.env.COS_REGION || 'ap-shanghai';
  const domain = (process.env.COS_DOMAIN || `${bucket}.cos.${region}.myqcloud.com`).replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const t = Math.floor(Date.now() / 1000), keyTime = `${t};${t + 3600}`;
  const signKey = crypto.createHmac('sha1', skey).update(keyTime).digest('hex');
  const pathname = '/btcloud/' + key.replace(/^\/+/, '');
  const httpString = `${method}\n${pathname}\n\n\n`;
  const stringToSign = `sha1\n${keyTime}\n${crypto.createHash('sha1').update(httpString).digest('hex')}\n`;
  const signature = crypto.createHmac('sha1', signKey).update(stringToSign).digest('hex');
  return `https://${domain}${pathname}?q-sign-algorithm=sha1&q-ak=${sid}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=&q-url-param-list=&q-signature=${signature}`;
}

// 面板客户端 __download_plugin 强依赖 File-size / Content-md5（COS 只回 Content-Length / x-cos-meta-md5），故代理并补齐响应头
export async function cosProxy(key) {
  const headUrl = cosSignedUrl(key, 'head'), getUrl = cosSignedUrl(key);
  if (!headUrl || !getUrl) return null;
  const head = await fetch(headUrl, { method: 'HEAD', signal: AbortSignal.timeout(15000) });
  if (!head.ok) return null;
  const size = head.headers.get('content-length'), md5 = head.headers.get('x-cos-meta-md5');
  if (!size || !md5) return null;
  const up = await fetch(getUrl);
  if (!up.ok || !up.body) return null;
  const h = new Headers({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=300' });
  h.set('File-size', size);
  h.set('Content-md5', md5);
  const len = up.headers.get('content-length');
  if (len) h.set('Content-Length', len);
  return new Response(up.body, { status: 200, headers: h });
}

export function cosRedirect(key) {
  const url = cosSignedUrl(key);
  if (!url) return null;
  return new Response(null, {
    status: 303,
    headers: { Location: url, 'Cache-Control': 'public, max-age=300' },
  });
}
