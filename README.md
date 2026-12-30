# BTCloud（EdgeOne 无服务器版）

宝塔面板第三方云端，仅保留国内 Linux 最新版（13.2.0）。无 MySQL、无 PHP 服务器、无分片；依托腾讯云 COS + EdgeOne Makers，完整实现面板端与后台管理。

## 架构

```
专业版宝塔面板（公网可达，只装 public/file/kaixin.zip）
   │  面板内直连官方下载 → 解密去暗桩 → 直传 COS（国内线路，不经海外）
   ▼
GitHub Actions（sync.yml）
   ├─ 同步上游面板包/脚本并回传 COS
   └─ 日常同步零 git 提交，不触发 EO 自动构建

COS 私有桶（面板包与插件包）
   └─ install/**/*.zip、plugins/package/*.zip

EdgeOne Makers（云函数 + 静态站 + EO Blob）
   ├─ /、/admin/          静态安装页与后台管理 SPA（含 install/*.sh 与 .pl 小文件）
   ├─ /install/**/*.zip、/down/* → COS 303 预签名直链（桶保持私有）
   ├─ /api/*、/Auth/*     版本、授权、插件清单（直连面板实时获取）、常量桩（125 条路由）
   ├─ /admin/*           后台 API（登录、改密、ACL、操作日志、授权等级、插件同步、插件列表）
   └─ EO Blob            后台账号、黑白名单、操作日志、同步统计、授权等级、插件清单缓存、COS 入库清单
```

## 目录结构

```
├── public/
│   ├── index.html               # 主页（下载页与弹窗）
│   ├── admin/index.html          # 后台管理 SPA
│   ├── install/                  # 面板安装/更新脚本与包
│   └── file/kaixin.zip           # 面板专用插件（不进 EO 构建目录）
├── cloud-functions/
│   ├── [[default]].js            # 面板 API + COS 303 重定向
│   ├── admin.js                  # 后台 API（Blob 状态层）
│   ├── cos.js                    # COS v5 签名与存在性探测
│   ├── config.json               # 站点与版本配置
│   └── data.js                   # 自动生成的内联数据
├── scripts/
│   ├── sync_upstream_panel.py    # 同步上游 Release
│   ├── replace_domain.py         # 替换域名并生成 .pl
│   ├── build_function_data.js    # 生成 data.js
│   ├── upload_cos.py             # 上传大文件到 COS
│   └── build.sh                  # 生成 .edgeone-dist
└── .github/workflows/sync.yml    # 每日同步 + 中文摘要
```

## 配置

1. **面板数据源**：专业版且绑定官方账号，装 `public/file/kaixin.zip` → `bt restart` → 取 `bt_key`，面板需公网可达。

2. **腾讯云 COS 准备**：
   - 创建私有桶（如 `bt-backup-1251501736`），记录桶名 `COS_BUCKET` 与地域 `COS_REGION`（如 `ap-shanghai`）；
   - 到腾讯云 CAM「访问密钥 → API 密钥管理」创建密钥，得到 `SecretId`（`COS_SECRET_ID`）与 `SecretKey`（`COS_SECRET_KEY`）；
   - 密钥权限至少覆盖该桶 `btcloud/` 前缀的 `PutObject`、`HeadObject`、`GetObject`、`ListBucket`、`DeleteObject`（重建桶后需重新确认策略）；
   - 桶域名默认是 `${COS_BUCKET}.cos.${COS_REGION}.myqcloud.com`；若使用自定义加速域名，填到 `COS_DOMAIN`（带不带 `https://` 均可，末尾 `/` 会自动去除）。COS v5 签名只签路径 `/btcloud/...`、不签 host，换域名不影响签名，但域名必须指向同一桶；
   - **EO 环境变量、GitHub Actions、面板 kaixin 插件设置页三处的 COS 凭据必须指向同一桶同一账号**，否则 EO 303 直链会返回 `NoSuchKey`，客户端下载失败；

3. **GitHub Actions**（仓库 → Settings → Secrets and variables → Actions，分两个标签页填）：

   | 标签页 | 名称 | 值 / 获取方式 |
   |---|---|---|
   | **Secrets**（机密，密文） | `COS_SECRET_ID` / `COS_SECRET_KEY` | 上面 CAM 的 SecretId / SecretKey |
   | **Variables**（变量，明文） | `SITE_URL` | `https://baota.1000.run` |
   | **Variables** | `COS_BUCKET` / `COS_REGION` | 桶名与地域 |
   | **Variables** | `COS_DOMAIN`（可选） | 303 直链域名，默认桶域名；与 EO 侧保持一致 |

   判断规则：workflow 中写 `secrets.` 的放 **Secrets**，写 `vars.` 的放 **Variables**；凡密钥、token 一律放 Secrets。

4. **EdgeOne Makers**（与 GitHub Actions 是两套独立配置，两处都要填）：
   - 环境变量：`GITHUB_TOKEN`（Contents 只读 PAT）、`COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_BUCKET`、`COS_REGION`、`COS_DOMAIN`（可选，默认桶域名，自定义域名需指向同一桶）、`ADMIN_SECRET`（可选，后台登录签名密钥，不填则自动生成随机密钥存 EO Blob）、`BT_URL` / `BT_KEY`（自建面板源的唯一凭据入口，供清单、同步与自动同步直连面板）；
     - Actions 只同步上游面板包并回传 COS，EO 云函数负责生成 303 预签名直链；
     - 面板使用自签证书时，`BT_URL` 必须保持 `https://`（8888 是 HTTPS 端口，发 `http://` 会被直接 `ECONNRESET`），另加 Variables `BT_TLS_INSECURE=1` 让云函数跳过证书校验（仅自签场景开启，存在中间人风险；更推荐给面板配置受信任证书）；
     - 同步分工：插件清单由 EO 直连面板 `kaixin.get_plugin_list` 实时补齐授权字段并缓存 10 分钟（失败回退 EO Blob 缓存最长 7 天），插件包解密直传 COS 也由 EO 链路完成（访问插件列表 6 小时节流自动触发、后台手动触发）；
   - 「设置 → Git 管理」关联 `LetterCard/btcloud`；
   - 「构建部署配置」：根目录 `.`、输出目录 `.edgeone-dist`、编译命令 `npm run build`；
   - 绑定 `baota.1000.run`。

## 插件源（二选一）

授权设置页的「对接方式」对齐上游 `bt_type`，决定本云端插件清单与插件包的来源：

| 模式 | `bt_type` | 清单来源 | 插件包来源 | 面板同步 |
|---|---|---|---|---|
| 自建面板源（默认） | 0 | 本机专业版面板 `kaixin.get_plugin_list` | 面板解密去暗桩后直传本云端 COS，EO 303 分发 | 支持后台手动、访问 6 小时节流自动触发 |
| 第三方云端源 | 1 | `${bt_surl}api/panel/get_soft_list` | EO 303 转发至 `${bt_surl}down/download_plugin` | 不触发本机面板同步 |

- 面板安装包与 `.pl` 校验始终由本云端分发，不受插件源切换影响。
- 授权等级过滤、`get_plugin_auth`、客户端缓存逻辑在两种模式下通用；缓存按源隔离，切换后即时重新拉取。
- 「核验解密与去暗桩」按当前源只读体检：自建面板源核验本云端 COS 已入库的付费插件包，第三方云端源核验其在线包，按上游同一套规则判定，不切换源。

## 后台

访问 `https://baota.1000.run/admin/`，默认 `admin / admin`（会话 Cookie 24 小时、单会话，新登录作废旧 Cookie），首次登录会自动跳转「安全设置」提醒改密（改密后作废旧会话）。后台包含概览、插件列表（默认全部，可按已入库/仅缺失筛选）、插件同步、黑白名单（搜索 IP、一键拉黑/解除）、使用记录、操作日志、授权设置（含对齐上游的国内 Linux 第三方云端对接与 EO 端按上游规则核验解密/去暗桩，不含 Windows / aaPanel 版）、安全设置。访问记录与同步统计写入独立 EO Blob，不写 GitHub；IP 仅取 EO 平台 `clientIp`，不信任 `X-Forwarded-For`。

## 面板 kaixin 插件

在面板「插件管理」安装 `public/file/kaixin.zip`，重启面板后进入插件设置页：

- 「COS 设置」填写 `SecretId / SecretKey / Bucket / Region / 自定义域名（可选）` 与默认同步范围，点「测试连接」验证；
- 「同步管理」点「立即同步到 COS」：面板直连官方获取插件，解密并去除官方暗桩后**直接上传 COS**（不经 GitHub Actions 跨境传输），已入库同名版本默认跳过；
- 「统计日志」查看每次同步的时间、范围、检查/上传/跳过/失败/下架/解密数与耗时，支持清空同步日志与进度。

## 自动更新

`sync.yml` 每天 03:17（UTC）检查上游 Release，有新版本时同步面板包、替换域名并生成 `.pl` 校验文件；EO 后台访问插件清单时按 6 小时节流自动触发面板同步，也可在后台「插件同步」页手动触发。插件包只存 COS、不提交 GitHub，日常零 git 提交，不触发 EO 自动构建；仅上游 Release 更新时 `panel` job 会产生一次提交。

## 已知限制

- 面板离线期间无法获取最新插件清单，EO 使用 Blob 缓存兜底最长 7 天，已入库 COS 的插件不受影响；
- 授权等级切换后，客户端面板自带的缓存约 1 小时到期后自动向 EO 重拉，无需定时任务或手动清理；
- 仅支持自用，请遵守上游项目声明。
