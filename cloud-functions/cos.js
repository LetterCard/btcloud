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

export async function cosRedirect(key) {
  const url = cosSignedUrl(key);
  if (!url) return null;
  // COS 缺对象或凭据不匹配时返回 404，先 HEAD 探测再决定 303，避免把 XML 错误页当 zip 分发
  const head = cosSignedUrl(key, 'head');
  try {
    const probe = await fetch(head, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
    if (!probe.ok) return null;
  } catch { return null; }
  return new Response(null, {
    status: 303,
    headers: { Location: url, 'Cache-Control': 'public, max-age=300' },
  });
}

export async function cosJson(key) {
  const url = cosSignedUrl(key);
  if (!url) return null;
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  return r.ok ? await r.json() : null;
}
