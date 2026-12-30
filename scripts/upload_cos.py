#!/usr/bin/env python3
# 仅将大 zip 上传到腾讯云 COS，供 EO 云函数 303 跳转；小脚本由 EO 静态站直出。
# 依赖环境变量：COS_SECRET_ID、COS_SECRET_KEY、COS_BUCKET、COS_REGION
import glob, hashlib, json, os, signal, sys, threading, time
from concurrent.futures import ThreadPoolExecutor, as_completed
from qcloud_cos import CosConfig, CosS3Client

sid = os.environ.get('COS_SECRET_ID', '')
skey = os.environ.get('COS_SECRET_KEY', '')
bucket = os.environ.get('COS_BUCKET', '')
region = os.environ.get('COS_REGION', 'ap-guangzhou')
if not (sid and skey and bucket):
    missing = [n for n, v in [('COS_SECRET_ID', sid), ('COS_SECRET_KEY', skey), ('COS_BUCKET', bucket)] if not v]
    print('缺少 COS 配置，无法上传：' + ', '.join(missing)); sys.exit(1)

def _timeout(signum, frame):
    print('警告：COS 上传整体超时（240s），本轮跳过，下轮定时自动补传', flush=True)
    os._exit(0)  # 非守护工作线程可能卡在网络，直接退出避免被 join 拖死
signal.signal(signal.SIGALRM, _timeout)
signal.setitimer(signal.ITIMER_REAL, 240)

_tls = threading.local()
def client():
    if not hasattr(_tls, 'c'):
        _tls.c = CosS3Client(CosConfig(Region=region, SecretId=sid, SecretKey=skey, Scheme='https', Timeout=20))
    return _tls.c
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
only_plugins = '--plugins-only' in sys.argv
install_only = '--install-only' in sys.argv
def arg_value(name):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv and sys.argv.index(name) + 1 < len(sys.argv) else ''
files_from = arg_value('--files-from')
files = []
if files_from:
    if os.path.isfile(files_from):
        names = [x.strip() for x in open(files_from, encoding='utf-8') if x.strip()]
        files = [(os.path.join(root, 'data/plugins/package', n), 'btcloud/plugins/package/' + n) for n in names]
else:
    bases = [('public/install', 'btcloud/install')] if install_only else (
        [('data/plugins/package', 'btcloud/plugins/package'), ('data/plugins/other', 'btcloud/plugins/other')] if only_plugins else [
            ('public/install', 'btcloud/install'),
            ('data/plugins/package', 'btcloud/plugins/package'),
            ('data/plugins/other', 'btcloud/plugins/other'),
        ]
    )
    for base, prefix in bases:
        for p in glob.glob(os.path.join(root, base, '**', '*'), recursive=True):
            if os.path.isfile(p) and p.lower().endswith('.zip'):
                files.append((p, prefix + '/' + os.path.relpath(p, os.path.join(root, base)).replace(os.sep, '/')))
print(f'COS 桶 {bucket}（{region}），待检查 {len(files)} 个 zip' + ('（仅新增）' if files_from else ''), flush=True)
if not files and not files_from:
    print('警告：工作区未找到 zip 文件，请检查 actions/checkout 与数据目录')

def md5_file(path):
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()

def same_object(key, local):
    digest = md5_file(local)
    try:
        r = client().head_object(Bucket=bucket, Key=key)
        remote = next((v for k, v in r.items() if k.lower() == 'x-cos-meta-md5'), '')
        if remote:
            return remote == digest
        return str(r.get('ETag', '')).strip('"') == digest  # 存量对象回退 ETag
    except Exception:
        return False

def handle(item):
    local, key = item
    if same_object(key, local):
        return ('skip', key, '')
    meta = {'md5': md5_file(local)}
    for attempt in range(3):
        try:
            if attempt < 2:
                client().upload_file(Bucket=bucket, LocalFilePath=local, Key=key, Metadata=meta, PartSize=10, MAXThread=1)
            else:
                # 分片反复失败时降级为单次 put_object，避免 multipart 残留拖垮后续重试
                with open(local, 'rb') as f:
                    client().put_object(Bucket=bucket, Key=key, Body=f, Metadata=meta, ContentLength=os.path.getsize(local))
            return ('put', key, '')
        except Exception as e:
            if hasattr(_tls, 'c'):
                del _tls.c  # 重建连接，避免复用失败的连接
            if attempt < 2:
                time.sleep(2 ** attempt)
            else:
                return ('err', key, str(e))

count = 0
skipped = 0
errors = []
with ThreadPoolExecutor(max_workers=2 if (only_plugins or files_from) else 3) as pool:
    futs = [pool.submit(handle, it) for it in files]
    for i, fut in enumerate(as_completed(futs), 1):
        op, key, err = fut.result()
        if op == 'put':
            count += 1
        elif op == 'err':
            errors.append(f'{key}: {err}')
        else:
            skipped += 1
        if i % 20 == 0 or i == len(files):
            print(f'进度 {i}/{len(files)}：已上传 {count}，跳过 {skipped}，失败 {len(errors)}', flush=True)
if errors:
    for e in errors[:20]:
        print('上传失败', e, flush=True)
    if only_plugins or install_only:
        print(f'分片有 {len(errors)} 个文件未传，将由 cos job 兜底补传', flush=True)
    else:
        fatal = [e for e in errors if not e.startswith('btcloud/install/')]
        if fatal:
            print(f'共有 {len(fatal)} 个插件文件上传失败，请重跑工作流补传', flush=True)
            sys.exit(1)
        print(f'面板包有 {len(errors)} 个上传失败，EO 303 将回退 GitHub 仓库，不阻断工作流', flush=True)

# 清理历史遗留的小脚本对象（静态站已直出，避免白占 COS 存储与上传配额）
if not (only_plugins or install_only):
    try:
        marker = ''
        while True:
            r = client().list_objects(Bucket=bucket, Prefix='btcloud/install/', Marker=marker)
            items = r.get('Contents', []) or []
            for o in items:
                k = o['Key']
                if k.lower().endswith('.zip'):
                    continue
                try:
                    client().delete_object(Bucket=bucket, Key=k)
                    print('已清理', k)
                except Exception as e:
                    print('清理跳过（无删除权限或对象不存在）', k, e)
            if str(r.get('IsTruncated', 'false')).lower() != 'true':
                break
            marker = r.get('NextMarker') or (items[-1]['Key'] if items else '')
            if not marker:
                break
    except Exception as e:
        print('清理小文件失败，不影响上传：', e)
print(f'已上传 {count} 个大文件、跳过 {skipped} 个未变化对象到 COS: {bucket}', flush=True)
