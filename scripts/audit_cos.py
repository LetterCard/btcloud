#!/usr/bin/env python3
# 审计 COS 内的插件包与面板包（经 EO 接口读取，不直连 COS）：
# 1) 插件包主程序是否明文、UTF-8 无乱码、已去官方接口暗桩；2) 面板包占位域名替换与版本 hash 是否一致。
# 所有异常写入 GITHUB_STEP_SUMMARY 告警，不阻断工作流。
import concurrent.futures, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

SITE = (os.environ.get('SITE_URL') or '').rstrip('/')
TARGET = ''
SCRIPTS = ['/install/install_panel.sh', '/install/public.sh', '/install/update6.sh',
           '/install/update_panel.sh', '/install/update/update_prep_script.sh']

warnings, infos = [], []

def get(path, timeout=60):
    req = urllib.request.Request(SITE + path, headers={'User-Agent': 'btcloud-audit'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, r.read()

def get_json(path, timeout=90):
    try:
        status, body = get(path, timeout)
        return status, json.loads(body.decode('utf-8'))
    except urllib.error.HTTPError as e:
        return e.code, None
    except Exception as e:
        return 0, {'_error': str(e)}

def audit_scripts(host):
    for p in SCRIPTS:
        try:
            status, body = get(p, 30)
            s = body.decode('utf-8', 'replace')
            if status != 200:
                warnings.append(f'安装脚本 {p} HTTP {status}')
            elif 'www.example.com' in s:
                warnings.append(f'安装脚本 {p} 仍含占位域名 www.example.com')
            elif host and host not in s:
                warnings.append(f'安装脚本 {p} 未包含站点域名 {host}')
        except Exception as e:
            warnings.append(f'安装脚本 {p} 获取失败：{e}')

def audit_panel(host):
    _, pv = get_json('/api/panel/get_panel_version', 30)
    if not pv or not pv.get('version') or not pv.get('hash'):
        warnings.append('面板版本接口 get_panel_version 不可用')
        return
    ver, phash = pv['version'], pv['hash']
    try:
        _, pl = get(f'/install/update/LinuxPanel-{ver}.pl', 20)
        if json.loads(pl.decode()).get('hash') != phash:
            warnings.append(f'面板校验文件 .pl hash 与 get_panel_version 不一致（{ver}）')
    except Exception as e:
        warnings.append(f'面板校验文件 .pl 读取失败：{e}')
    for which in ('update', 'src'):
        _, d = get_json(f'/api/panel/audit_panel?which={which}', 180)
        if not d or not d.get('status'):
            warnings.append(f'面板包审计失败（{which}）：{(d or {}).get("msg", "无响应")}')
            continue
        if not d.get('ok'):
            reason = d.get('msg') or (f'占位域名 {d.get("placeholderCount")} 处' if d.get('placeholderCount') else '校验未通过')
            warnings.append(f'面板包 {d.get("key")} 异常：{reason}')
        m = d.get('manifest')
        if not m:
            warnings.append('COS 缺少 install/manifest.json（请先在 kaixin 或 EO 后台执行同步面板包）')
        else:
            if m.get('version') != ver:
                warnings.append(f'manifest 版本 {m.get("version")} 与当前版本 {ver} 不一致')
            if (m.get('site_url') or '').rstrip('/') != (TARGET or SITE):
                warnings.append(f'manifest.site_url={m.get("site_url")!r} 与 EO 站点域名={(TARGET or SITE)!r} 不一致')
            if which == 'update' and not d.get('hashMatch'):
                warnings.append(f'LinuxPanel 包 sha256 与 manifest.hash 不一致（{ver}）')
        infos.append(f'面板包 {d.get("key")}：{d.get("size")} 字节，占位域名 {d.get("placeholderCount")} 处' +
                     (f'，sha256 {str(d.get("sha256"))[:12]}…' if d.get('sha256') else ''))

def audit_plugins():
    tasks = []
    _, cf = get_json('/api/panel/cos_files', 30)
    for f in (cf or {}).get('files') or []:
        m = re.match(r'^(.+?)-([0-9][0-9A-Za-z._-]*)\.zip$', str(f))
        if m:
            tasks.append((m.group(1), m.group(2)))
    if not tasks:
        _, d = get_json('/api/panel/get_plugin_list', 60)
        if not d or not isinstance(d.get('list'), list):
            _, d = get_json('/api/panel/get_soft_list', 60)
        if not d or not isinstance(d.get('list'), list):
            warnings.append('COS 入库清单与插件清单接口均不可用，跳过插件包审计')
            return
        for p in d['list']:
            if int(p.get('type') or 0) == 10:
                continue
            name = p.get('name') or ''
            for v in p.get('versions') or []:
                ver = f"{v.get('m_version', '')}.{v.get('version', '')}"
                if name and ver:
                    tasks.append((name, ver))
    if not tasks:
        warnings.append('未找到已入库的插件包，跳过插件包审计')
        return
    print(f'审计 {len(tasks)} 个插件包…', flush=True)
    ok = skip = 0
    bad = []
    def one(t):
        name, ver = t
        q = urllib.parse.urlencode({'name': name, 'version': ver})
        _, r = get_json(f'/api/panel/audit_package?{q}', 120)
        return name, ver, r or {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for i, (name, ver, r) in enumerate(ex.map(one, tasks), 1):
            if r.get('skip'):
                skip += 1
            elif r.get('ok'):
                ok += 1
            else:
                bad.append(f'{name}-{ver}: {r.get("msg") or r.get("_error") or "审计失败"}')
            if i % 50 == 0:
                print(f'  已审计 {i}/{len(tasks)}', flush=True)
    infos.append(f'插件包：共 {len(tasks)}，通过 {ok}，无主程序跳过 {skip}，异常 {len(bad)}')
    for b in bad[:20]:
        warnings.append(f'插件包异常 {b}')
    if len(bad) > 20:
        warnings.append(f'…另有 {len(bad) - 20} 个插件包异常未逐条列出')

def main():
    global TARGET
    if not SITE:
        msg = '## BTCloud COS 审计摘要\n\n⚠️ 未提供站点地址：请在 workflow_dispatch 输入 site_url（与 EO 环境变量 SITE_URL 一致）\n'
        print(msg)
        sp = os.environ.get('GITHUB_STEP_SUMMARY')
        if sp:
            with open(sp, 'a', encoding='utf-8') as f:
                f.write(msg)
        return
    t0 = time.time()
    _, src = get_json('/api/panel/source', 20)
    live_site = ((src or {}).get('site_url') or '').rstrip('/')
    TARGET = live_site or SITE
    if live_site and live_site != SITE:
        warnings.append(f'输入的站点地址 {SITE!r} 与 EO /api/panel/source 返回 {live_site!r} 不一致，以下以 EO 为准')
    host = urllib.parse.urlparse(TARGET).netloc
    audit_scripts(host)
    audit_panel(host)
    audit_plugins()

    lines = ['## BTCloud COS 审计摘要',
             f'- 站点：`{SITE}`',
             f'- 结果：' + ('⚠️ 发现 %d 条告警' % len(warnings) if warnings else '✅ 全部通过'),
             f'- 耗时：{round(time.time() - t0, 1)}s']
    lines += [f'- {x}' for x in infos]
    if warnings:
        lines += ['', '### ⚠️ 告警明细'] + [f'- {w}' for w in warnings]
    summary = '\n'.join(lines) + '\n'
    print(summary)
    sp = os.environ.get('GITHUB_STEP_SUMMARY')
    if sp:
        with open(sp, 'a', encoding='utf-8') as f:
            f.write(summary)

if __name__ == '__main__':
    main()
