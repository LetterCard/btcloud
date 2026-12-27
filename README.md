# BTCloud（EdgeOne 无服务器版）

宝塔面板第三方云端，仅保留国内 Linux 最新版（13.2.0）。无 MySQL、无 PHP 服务器、无分片；依托腾讯云 COS + EdgeOne Makers，完整实现面板端与后台管理。

## 架构

```
专业版宝塔面板（公网可达，只装 public/file/kaixin.zip）
   │  Actions 每日调 kaixin 接口同步插件（含付费）
   ▼
GitHub Actions（sync.yml）
   ├─ 同步上游面板包/脚本、插件清单与插件包 → 全部直传 COS
   └─ 日常同步零 git 提交，不触发 EO 自动构建

COS 私有桶（大文件与清单源，约 300MB）
   └─ install/**/*.zip、plugins/package/*.zip、config/plugin_list.json、config/cos_files.json

EdgeOne Makers（云函数 + 静态站 + EO Blob）
   ├─ /、/admin/          静态安装页与后台管理 SPA（含 install/*.sh 与 .pl 小文件）
   ├─ /install/**/*.zip、/down/* → COS 预签名 303 直链（桶保持私有）
   ├─ /api/*、/Auth/*     版本、授权、插件列表（读 COS 清单）、常量桩（125 条路由）
   ├─ /admin/*           后台 API（登录、改密、ACL、操作日志、插件列表读 COS 清单）
   └─ EO Blob            后台账号、黑白名单、操作日志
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

   判断规则：workflow 中写 `secrets.` 的放 **Secrets**，写 `vars.` 的放 **Variables**；凡密钥、token 一律放 Secrets。

4. **EdgeOne Makers**（与 GitHub Actions 是两套独立配置，两处都要填）：
   - 环境变量：`GITHUB_TOKEN`（Contents 只读 PAT）、`COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_BUCKET`、`COS_REGION`、`COS_DOMAIN`（可选，默认桶域名，自定义域名需指向同一桶）、`ADMIN_SECRET`（可选，后台登录签名密钥，不填则自动生成随机密钥存 EO Blob）；
     - Actions 负责把大文件上传到 COS，EO 云函数负责生成 303 预签名直链，缺任一侧都会导致大包下载 403；
   - 「设置 → Git 管理」关联 `LetterCard/btcloud`；
   - 「构建部署配置」：根目录 `.`、输出目录 `.edgeone-dist`、编译命令 `npm run build`；
   - 绑定 `baota.1000.run`。

## 后台

访问 `https://baota.1000.run/admin/`，默认 `admin / 123456`，登录后请在「安全设置」改密。后台功能：概览（只读版本/名单/日志统计）、IP 黑白名单（支持一键拉黑与移出）、已同步插件列表（364 个，按分类/关键词筛选，金色猫爪标注 COS 已入库、粉色猫爪标注缺失）、使用记录（记录服务器 IP 使用安装/更新脚本与下载插件的明细，可一键拉黑并清空）、操作日志（可清空）、修改密码。面板版本、更新日志与插件包由 GitHub Actions 自动同步，不在后台手填；访问记录同时写入 EO 日志服务与独立 EO Blob，不写 GitHub，避免触发 EO 构建。

## 自动更新

`sync.yml` 每天 03:17（UTC）自动同步面板包、插件清单与增量插件到 COS，也可在 Actions 页面手动 Run workflow，无需选择参数。插件同步先比对仓库与 COS 入库清单，已存在的直接跳过，只下载并上传新增版本；清单与插件包只存 COS、不提交 GitHub，日常同步零 git 提交，因此不会触发 EO 自动构建；仅上游 Release 更新时 `panel` job 会产生一次提交。

## 已知限制

- 面板离线期间 Actions 无法同步新插件，已入库 COS 的插件不受影响；
- 仅支持自用，请遵守上游项目声明。
