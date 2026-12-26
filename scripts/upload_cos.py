#!/usr/bin/env python3
# 仅将大 zip 上传到腾讯云 COS，供 EO 云函数 303 跳转；小脚本由 EO 静态站直出。
# 依赖环境变量：COS_SECRET_ID、COS_SECRET_KEY、COS_BUCKET、COS_REGION
import glob, os, sys
from qcloud_cos import CosConfig, CosS3Client

sid = os.environ.get('COS_SECRET_ID', '')
skey = os.environ.get('COS_SECRET_KEY', '')
bucket = os.environ.get('COS_BUCKET', '')
region = os.environ.get('COS_REGION', 'ap-guangzhou')
if not (sid and skey and bucket):
    print('缺少 COS_SECRET_ID / COS_SECRET_KEY / COS_BUCKET，跳过上传')
    sys.exit(0)

client = CosS3Client(CosConfig(Region=region, SecretId=sid, SecretKey=skey, Scheme='https'))
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
files = []
for base, prefix in [('public/install', 'btcloud/install'), ('data/plugins/package', 'btcloud/plugins/package'), ('data/plugins/other', 'btcloud/plugins/other')]:
    for p in glob.glob(os.path.join(root, base, '**', '*'), recursive=True):
        if os.path.isfile(p) and p.lower().endswith('.zip'):
            files.append((p, prefix + '/' + os.path.relpath(p, os.path.join(root, base)).replace(os.sep, '/')))

def same_object(key, local):
    # shortcut: 仅比对文件大小；同名包内容变化时体积通常随之变化，若需绝对一致可改 ETag/MD5 校验
    try:
        r = client.head_object(Bucket=bucket, Key=key)
        return int(r.get('Content-Length', -1)) == os.path.getsize(local)
    except Exception:
        return False

count = 0
skipped = 0
for local, key in files:
    if same_object(key, local):
        skipped += 1
        continue
    client.upload_file(Bucket=bucket, LocalFilePath=local, Key=key)
    count += 1

# 清理历史遗留的小脚本对象（静态站已直出，避免白占 COS 存储与上传配额）
try:
    marker = ''
    while True:
        r = client.list_objects(Bucket=bucket, Prefix='btcloud/install/', Marker=marker)
        items = r.get('Contents', []) or []
        for o in items:
            k = o['Key']
            if k.lower().endswith('.zip'):
                continue
            try:
                client.delete_object(Bucket=bucket, Key=k)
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
print(f'已上传 {count} 个大文件、跳过 {skipped} 个未变化对象到 COS: {bucket}')
