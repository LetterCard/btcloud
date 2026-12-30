#!/usr/bin/env python3
# 每次更新：查上游 Release → 只替换 4 个面板包/脚本 → 换域名 + 生成 .pl → 更新版本号。
import hashlib, json, os, re, subprocess, sys, tempfile, time, urllib.error, urllib.request, zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.environ.get('SITE_URL', '')
if not SITE and '--local' not in sys.argv:
    print('缺少 SITE_URL（请在 GitHub Variables 配置）'); sys.exit(1)
SITE = SITE.rstrip('/') or 'https://baota.1000.run'
VER_FILE = os.path.join(ROOT, 'cloud-functions/upstream_version.json')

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
    prev = json.load(open(VER_FILE))['tag'] if os.path.isfile(VER_FILE) else ''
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
        # 版本号来自上游 convert.sh 的 Linux_Version 变量
        cv = z.read('app/script/convert.sh').decode()
        ver = re.search(r'Linux_Version="([^"]+)"', cv).group(1)
        names = [
            f'public/install/update/LinuxPanel-{ver}.zip',
            'public/install/update/update_prep_script.sh',
            'public/install/install_panel.sh',
            'public/install/public.sh',
            'public/install/src/panel6.zip',
        ]
        for n in names:
            p = os.path.join(ROOT, n)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, 'wb').write(z.read(n))
            print('updated', n)
        sql = z.read('install.sql').decode()
        new = dict(re.findall(r"\('([^']+)',\s*'([^']*)'\)", sql.split('INSERT INTO `cloud_config`')[1].split(';')[0]))
        cfg_path = os.path.join(ROOT, 'cloud-functions/config.json')
        cfg = json.load(open(cfg_path))
        cfg.update({k: new[k] for k in ('new_version', 'update_date', 'update_msg') if k in new})
        open(cfg_path, 'w').write(json.dumps(cfg, ensure_ascii=False, indent=2) + '\n')

        for src in ['route/app.php', 'app/controller/Api.php']:
            p = os.path.join(td, src)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, 'wb').write(z.read(src))
        subprocess.run([sys.executable, 'scripts/replace_domain.py', ROOT, SITE], cwd=ROOT, check=True)
        subprocess.run(['node', 'scripts/build_function_data.js', td, SITE], cwd=ROOT, check=True)
        # 只保留当前版本的更新包与校验文件，清理旧版本
        upd = os.path.join(ROOT, 'public/install/update')
        keep = {'LinuxPanel-' + ver + '.zip', 'LinuxPanel-' + ver + '.pl', 'update_prep_script.sh'}
        for fn in os.listdir(upd):
            if fn.startswith('LinuxPanel-') and fn not in keep:
                os.remove(os.path.join(upd, fn))
                print('已清理旧版本', fn)
if rel:
    open(VER_FILE, 'w').write(json.dumps({'tag': tag, 'published_at': rel['published_at']}, indent=2) + '\n')
print('同步完成', tag)
