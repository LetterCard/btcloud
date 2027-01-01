// 上游面板包校验信息（GitHub 内容 API 的 git blob sha 与大小），供 kaixin 校验镜像下载内容。
const ALLOW = /^(src\/panel6\.zip|update\/LinuxPanel-[0-9][0-9.]*\.zip)$/;
const fail = (msg, status = 502) => new Response(JSON.stringify({ status: false, msg }), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
});
export async function onRequest(context) {
  const file = new URL(context.request.url).searchParams.get('file') || '';
  if (!ALLOW.test(file)) return fail('参数不正确', 400);
  let r, d;
  try {
    r = await fetch(`https://api.github.com/repos/flucont/btcloud/contents/public/install/${file}`, {
      headers: { 'User-Agent': 'btcloud-edge', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(15000),
    });
    d = r.ok ? await r.json() : null;
  } catch (e) {
    return fail('获取校验信息失败：' + ((e && e.message) || e));
  }
  if (!r.ok || !d || !d.sha || !d.size) return fail(`GitHub API HTTP ${r.status}`);
  return new Response(JSON.stringify({ status: true, sha: d.sha, size: d.size }), {
    status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
  });
}
