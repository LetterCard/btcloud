# BTCloud（EdgeOne 无服务器版）

宝塔面板第三方云端，仅保留国内 Linux 最新版（13.2.0）。无 MySQL、无 PHP 服务器、无分片；依托腾讯云 COS + EdgeOne Makers，完整实现面板端与后台管理。

## 架构

```
专业版宝塔面板（公网可达，只装 public/file/kaixin.zip）
   │  面板内直连官方下载 → 解密去暗桩 → 直传 COS（国内线路，不经海外）
   ▼
GitHub Actions（sync.yml）
   ├─ 同步上游面板包/脚本、插件清单；触发面板直传 COS
   └─ 日常同步零 git 提交，不触发 EO 自动构建

COS 私有桶（大文件与清单源，约 300MB）
   └─ install/**/*.zip、plugins/package/*.zip、config/plugin_list.json、config/cos_files.json

EdgeOne Makers（云函数 + 静态站 + EO Blob）
   ├─ /、/admin/          静态安装页与后台管理 SPA（含 install/*.sh 与 .pl 小文件）
   ├─ /install/**/*.zip、/down/* → COS 预签名 303 直链（桶保持私有）
   ├─ /api/*、/Auth/*     版本、授权、插件列表（读 COS 清单）、常量桩（125 条路由）
   ├─ /admin/*           后台 API（登录、改密、ACL、操作日志、插件同步、插件列表）
   └─ EO Blob            后台账号、黑白名单、操作日志、同步统计
```

## 目录结构

```
├── public/
│   ├── index.html               # 主页（下载页与弹窗）
│   ├── admin/index.html          # 后台管理 SPA
│   ├── install/                  # 面板安装/更新脚本与包
│   └── file/kaixin.zip           # 面板专用插件（不进 EO 构建目录）
├── data/                         # 跟随上游结构
│   └── config/plugin_list.json    # 插件清单（COS 优先，仓库作回退）
│   └── plugins/package/           # 运行时下载目录，不入库
├── cloud-functions/
│   ├── [[default]].js            # 面板 API + COS 303 重定向
│   ├── admin.js                  # 后台 API（Blob 状态层）
│   ├── config.json               # 站点与版本配置
│   └── data.js                   # 自动生成的内联数据
├── scripts/
│   ├── sync_upstream_panel.py    # 同步上游 Release
│   ├── replace_domain.py         # 替换域名并生成 .pl
│   ├── build_function_data.js    # 生成 data.js
│   ├── sync_plugins.php          # 调面板 kaixin 接口同步插件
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
   - 桶域名默认是 `${COS_BUCKET}.cos.${COS_REGION}.myqcloud.com`；若使用自定义加速域名，填到 `COS_DOMAIN`（带不带 `https://` 均可，末尾 `/` 会自动去除）。COS v5 签名只签路径 `/btcloud/...`、不签 host，换域名不影响签名，但域名必须指向同一桶。

3. **GitHub Actions**（仓库 → Settings → Secrets and variables → Actions，分两个标签页填）：

   | 标签页 | 名称 | 值 / 获取方式 |
   |---|---|---|
   | **Secrets**（机密，密文） | `BT_KEY` | 面板的 `bt_key` |
   | **Secrets** | `COS_SECRET_ID` / `COS_SECRET_KEY` | 上面 CAM 的 SecretId / SecretKey |
   | **Variables**（变量，明文） | `SITE_URL` | `https://baota.1000.run` |
   | **Variables** | `BT_URL` | 面板地址含端口，如 `https://159.75.230.216:8888` |
   | **Variables** | `COS_BUCKET` / `COS_REGION` | 桶名与地域 |
   | **Variables** | `COS_DOMAIN`（可选） | 303 直链域名，默认桶域名；与 EO 侧保持一致 |
   | **Variables** | `BT_TLS_INSECURE`（可选） | 面板自签证书时设 `1`；Actions 遇自签证书也会自动回退忽略校验，配置受信任证书更安全 |

   判断规则：workflow 中写 `secrets.` 的放 **Secrets**，写 `vars.` 的放 **Variables**；凡密钥、token 一律放 Secrets。

4. **EdgeOne Makers**（与 GitHub Actions 是两套独立配置，两处都要填）：
   - 环境变量：`GITHUB_TOKEN`（Contents 只读 PAT）、`COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_BUCKET`、`COS_REGION`、`COS_DOMAIN`（可选，默认桶域名，自定义域名需指向同一桶）、`ADMIN_SECRET`（可选，后台登录签名密钥，不填则自动生成随机密钥存 EO Blob）、`BT_URL` / `BT_KEY`（可选，用于后台「插件同步」页直连面板触发同步）；
     - Actions 负责同步面板包与清单，EO 云函数负责生成 303 预签名直链，缺任一侧都会导致大包下载 403；
     - 面板使用自签证书时，`BT_URL` 必须保持 `https://`（8888 是 HTTPS 端口，发 `http://` 会被直接 `ECONNRESET`），另加 Variables `BT_TLS_INSECURE=1` 让云函数跳过证书校验（仅自签场景开启，存在中间人风险；更推荐给面板配置受信任证书）；
     - 同步分工：EO 为主链路（访问插件列表 6 小时节流自动触发、后台手动触发），Actions 每日定时兜底并刷新 `cos_files.json` 入库清单；24 小时内已同步或面板正在同步时 Actions 跳过重复触发，避免双跑；
   - 「设置 → Git 管理」关联 `LetterCard/btcloud`；
   - 「构建部署配置」：根目录 `.`、输出目录 `.edgeone-dist`、编译命令 `npm run build`；
   - 绑定 `baota.1000.run`。

## 后台

访问 `https://baota.1000.run/admin/`，默认 `admin / 123456`，登录后请在「安全设置」改密。后台功能：概览（只读版本/名单/日志统计）、IP 黑白名单（支持一键拉黑与移出）、已同步插件列表（364 个，按分类/关键词筛选，金色猫爪标注 COS 已入库、粉色猫爪标注缺失）、使用记录（记录服务器 IP 使用安装/更新脚本与下载插件的明细，可一键拉黑并清空）、操作日志（可清空）、安全设置（改密后作废旧会话并跳转登录）、插件同步（直连面板触发解密并上传 COS，查看同步统计）。访问记录与同步统计写入独立 EO Blob，不写 GitHub。

5. **面板 kaixin 插件**（在面板「插件管理」安装 `public/file/kaixin.zip`，重启面板后进入插件设置页）：
   - 「COS 设置」填写 `SecretId / SecretKey / Bucket / Region / 自定义域名（可选）` 与默认同步范围，点「测试连接」验证；
   - 「同步管理」点「立即同步到 COS」：面板直连官方获取插件，解密并去除官方暗桩后**直接上传 COS**（不经 GitHub Actions 跨境传输），已入库同名版本默认跳过；
   - 「统计日志」查看每次同步的时间、范围、检查/上传/跳过/失败/解密数与耗时（保留 50 次）。

## 自动更新

`sync.yml` 每天 03:17（UTC）同步上游面板包与插件清单，并调用面板 `kaixin` 接口触发直连 COS 同步；也可在 Actions 页面手动 Run workflow 或在 EO 后台「插件同步」页点「立即同步」。插件包只存 COS、不提交 GitHub，日常零 git 提交，不触发 EO 自动构建；仅上游 Release 更新时 `panel` job 会产生一次提交。

## 已知限制

- 面板离线期间 Actions 无法同步新插件，已入库 COS 的插件不受影响；
- 仅支持自用，请遵守上游项目声明。
