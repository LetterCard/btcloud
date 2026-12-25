#!/usr/bin/env python3
# 替换上游占位域名并生成版本校验 .pl（不切分、不改动上游脚本逻辑）。
import hashlib, json, os, sys, time, zipfile

ROOT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = (sys.argv[2] if len(sys.argv) > 2 else os.environ.get('SITE_URL', 'https://btcloud-kvkupz95.edgeone.run')).rstrip('/')
cfg = json.load(open(os.path.join(ROOT, 'cloud-functions/config.json')))
V = cfg['new_version']
ESC = SITE.replace('/', r'\/')
FILES = [
    f'public/install/update/LinuxPanel-{V}.zip',
    'public/install/update/update_prep_script.sh',
    'public/install/install_panel.sh',
    'public/install/src/panel6.zip',
    'public/install/public.sh',
]

def rep(b):
    for old in (b'http://www.example.com', b'http://127.0.0.1:8088', b'https://btcloud-kvkupz95.edgeone.run'):
        b = b.replace(old, SITE.encode())
    for old in (rb'http:\/\/www.example.com', rb'http:\/\/127.0.0.1:8088', rb'https:\/\/btcloud-kvkupz95.edgeone.run'):
        b = b.replace(old, ESC.encode())
    return b

for rel in FILES:
    p = os.path.join(ROOT, rel)
    if not os.path.isfile(p): continue
    if rel.endswith('.zip'):
        with zipfile.ZipFile(p) as z:
            items = [(i, z.read(i)) for i in z.infolist()]
        tmp = p + '.tmp'
        with zipfile.ZipFile(tmp, 'w') as zout:
            for info, data in items:
                if info.filename.lower().endswith(('.py', '.sh', '.js')):
                    data = rep(data)
                zout.writestr(info, data)
        os.replace(tmp, p)
    else:
        data = open(p, 'rb').read()
        open(p, 'wb').write(rep(data))

h = hashlib.sha256(open(os.path.join(ROOT, f'public/install/update/LinuxPanel-{V}.zip'), 'rb').read()).hexdigest()
update_time = str(int(time.time()))
open(os.path.join(ROOT, f'public/install/update/LinuxPanel-{V}.pl'), 'w').write(
    json.dumps({'hash': h, 'update_time': update_time}) + '\n')
cfg['panel_hash'] = h
cfg['panel_update_time'] = update_time
open(os.path.join(ROOT, 'cloud-functions/config.json'), 'w').write(json.dumps(cfg, ensure_ascii=False, indent=2) + '\n')
page = os.path.join(ROOT, 'public/download/index.html')
if os.path.isfile(page):
    html = open(page, encoding='utf-8').read().replace('__NEW_VERSION__', V)
    open(page, 'w', encoding='utf-8').write(html)
import subprocess
subprocess.run(['node', 'scripts/gen-data.js', SITE], cwd=ROOT, check=True)
print('converted LinuxPanel', V, h)
