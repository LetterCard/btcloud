// 上游面板包流式代理：供主面板 kaixin 拉取 panel6.zip / LinuxPanel 更新包，避免国内直连 GitHub 慢或不通。
const ALLOW = /^(src\/panel6\.zip|update\/LinuxPanel-[0-9][0-9.]*\.zip)$/;
const fail = (msg, status = 502) => new Response(JSON.stringify({ status: false, msg }), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
});
export async function onRequest(context) {
  const file = new URL(context.request.url).searchParams.get('file') || '';
  if (!ALLOW.test(file)) return fail('参数不正确', 400);
  let r;
  try {
    r = await fetch(`https://raw.githubusercontent.com/flucont/btcloud/main/public/install/${file}`, { signal: AbortSignal.timeout(300000) });
  } catch (e) {
    return fail('上游下载失败：' + ((e && e.message) || e));
  }
  if (!r.ok) return fail('上游 HTTP ' + r.status);
  const h = new Headers({ 'Content-Type': 'application/zip', 'Cache-Control': 'public, max-age=600' });
  for (const k of ['content-length', 'etag', 'last-modified']) {
    const v = r.headers.get(k); if (v) h.set(k, v);
  }
  return new Response(r.body, { status: 200, headers: h });
}
