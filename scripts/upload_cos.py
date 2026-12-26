#!/usr/bin/env python3
# 将面板包与插件包上传到腾讯云 COS，供 EO 云函数 302 跳转。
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
        if os.path.isfile(p):
            files.append((p, prefix + '/' + os.path.relpath(p, os.path.join(root, base)).replace(os.sep, '/')))

count = 0
for local, key in files:
    client.upload_file(Bucket=bucket, LocalFilePath=local, Key=key)
    count += 1
print(f'已上传 {count} 个文件到 COS: {bucket}')
