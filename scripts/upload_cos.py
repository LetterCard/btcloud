#!/usr/bin/env python3
# 仅将 public/install 下的大 zip 上传到腾讯云 COS，供 EO 云函数 303 跳转；小脚本由 EO 静态站直出。
import glob, hashlib, os, signal, sys, threading, time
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
    os._exit(0)
signal.signal(signal.SIGALRM, _timeout)
signal.setitimer(signal.ITIMER_REAL, 240)

_tls = threading.local()
def client():
    if not hasattr(_tls, 'c'):
        _tls.c = CosS3Client(CosConfig(Region=region, SecretId=sid, SecretKey=skey, Scheme='https', Timeout=20))
    return _tls.c

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
files = [(p, 'btcloud/install/' + os.path.relpath(p, os.path.join(root, 'public/install')).replace(os.sep, '/'))
         for p in glob.glob(os.path.join(root, 'public/install', '**', '*.zip'), recursive=True) if os.path.isfile(p)]
print(f'COS 桶 {bucket}（{region}），待检查 {len(files)} 个面板包', flush=True)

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
        return remote == digest if remote else str(r.get('ETag', '')).strip('"') == digest
    except Exception:
        return False

def handle(item):
    local, key = item
    if same_object(key, local): return ('skip', key, '')
    meta = {'md5': md5_file(local)}
    for attempt in range(3):
        try:
            if attempt < 2:
                client().upload_file(Bucket=bucket, LocalFilePath=local, Key=key, Metadata=meta, PartSize=10, MAXThread=1)
            else:
                with open(local, 'rb') as f:
                    client().put_object(Bucket=bucket, Key=key, Body=f, Metadata=meta, ContentLength=os.path.getsize(local))
            return ('put', key, '')
        except Exception as e:
            if hasattr(_tls, 'c'): del _tls.c
            if attempt < 2: time.sleep(2 ** attempt)
            else: return ('err', key, str(e))

count = skipped = 0; errors = []
with ThreadPoolExecutor(max_workers=2) as pool:
    futs = [pool.submit(handle, it) for it in files]
    for i, fut in enumerate(as_completed(futs), 1):
        op, key, err = fut.result()
        if op == 'put': count += 1
        elif op == 'err': errors.append(f'{key}: {err}')
        else: skipped += 1
        if i % 10 == 0 or i == len(files):
            print(f'进度 {i}/{len(files)}：已上传 {count}，跳过 {skipped}，失败 {len(errors)}', flush=True)
if errors:
    for e in errors: print('上传失败', e, flush=True)
print(f'已上传 {count} 个面板包、跳过 {skipped} 个未变化对象到 COS: {bucket}', flush=True)
