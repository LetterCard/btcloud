#!/usr/bin/env python3
# 每次更新：查上游 Release → 同步安装/更新脚本与版本/路由信息到 cloud-functions/upstream.json。
# 面板包由 kaixin 插件拉取并替换域名回传 COS，运行时版本以 COS manifest 为准。
import hashlib, json, os, re, subprocess, sys, tempfile, time, urllib.error, urllib.request, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UP_FILE = os.path.join(ROOT, 'cloud-functions/upstream.json')

def get(url, tries=3):
    h = {'User-Agent': 'btcloud-sync'}
    token = os.environ.get('GITHUB_TOKEN', '')
    if token and 'api.github.com' in url:
        h['Authorization'] = 'Bearer ' + token
    for i in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=60).read()
        except urllib.error.HTTPError as e:
            if i == tries - 1 or e.code not in (403, 429, 500, 502, 503, 504):
                raise
            print(f'上游请求 {e.code}，{i + 1}/{tries} 重试…')
            time.sleep(2 ** i)

if len(sys.argv) > 2 and sys.argv[1] == '--local':
    buf, tag, rel = open(sys.argv[2], 'rb').read(), 'local', {}
else:
    rel = json.loads(get('https://api.github.com/repos/flucont/btcloud/releases/latest'))
    tag = rel['tag_name']
    prev = json.load(open(UP_FILE)).get('tag', '') if os.path.isfile(UP_FILE) else ''
    if tag == prev and '--force' not in sys.argv:
        print('up to date:', tag); sys.exit(0)
    buf = get(rel['assets'][0]['browser_download_url'])
    digest = rel['assets'][0].get('digest', '')
    if digest.startswith('sha256:'):
        assert hashlib.sha256(buf).hexdigest() == digest.split(':')[1], 'sha256 mismatch'
    print('upstream:', prev, '->', tag)

with tempfile.TemporaryDirectory() as td:
    zp = os.path.join(td, 'up.zip')
    open(zp, 'wb').write(buf)
    with zipfile.ZipFile(zp) as z:
        names = [
            'public/install/update/update_prep_script.sh',
            'public/install/install_panel.sh',
            'public/install/public.sh',
            'public/install/update6.sh',
            'public/install/update_panel.sh',
        ]
        for n in names:
            p = os.path.join(ROOT, n)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, 'wb').write(z.read(n))
            print('updated', n)
        sql = z.read('install.sql').decode()
        new = dict(re.findall(r"\('([^']+)',\s*'([^']*)'\)", sql.split('INSERT INTO `cloud_config`')[1].split(';')[0]))
        up = json.load(open(UP_FILE))
        for k, name in (('version', 'new_version'), ('update_date', 'update_date'), ('update_msg', 'update_msg')):
            if name in new:
                up[k] = new[name]
        open(UP_FILE, 'w').write(json.dumps(up, ensure_ascii=False, indent=2) + '\n')

        for src in ['route/app.php', 'app/controller/Api.php']:
            p = os.path.join(td, src)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, 'wb').write(z.read(src))
        # 重新解析路由/产品ID 回写 upstream.json 并生成 data.js
        subprocess.run(['node', 'scripts/build_function_data.js', '--sync', td], cwd=ROOT, check=True)

if rel:
    up = json.load(open(UP_FILE))
    up.update({'tag': tag, 'published_at': rel.get('published_at', '')})
    open(UP_FILE, 'w').write(json.dumps(up, ensure_ascii=False, indent=2) + '\n')
    subprocess.run(['node', 'scripts/build_function_data.js'], cwd=ROOT, check=True)
print('同步完成', tag)
