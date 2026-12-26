# BTCloud（EdgeOne 无服务器版）

宝塔面板第三方云端，仅保留国内 Linux 最新版（13.2.0）。无 MySQL、无 PHP 服务器、无分片；依托腾讯云 COS + EdgeOne Makers，完整实现面板端与后台管理。

## 架构

```
专业版宝塔面板（公网可达，只装 public/file/kaixin.zip）
   │  Actions 每日调 kaixin 接口同步插件（含付费）
   ▼
GitHub Actions（sync.yml）
   ├─ 同步上游面板包/脚本、面板插件 → 上传 COS
   └─ 清单 JSON 提交回 GitHub 仓库

COS 私有桶（唯一大文件源，约 300MB）
   └─ install/**/*.zip、plugins/package/*.zip（版本化文件名，CDN 可长缓存）

EdgeOne Makers（云函数 + 静态站 + EO Blob）
   ├─ /、/admin/          静态安装页与后台管理 SPA（含 install/*.sh 与 .pl 小文件）
   ├─ /install/**/*.zip、/down/* → COS 预签名 303 直链（桶保持私有）
   ├─ /api/*、/Auth/*     版本、授权、插件列表、常量桩（125 条路由）
   ├─ /admin/*           后台 API（登录、设置、ACL、记录、日志）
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
│   └── config/plugin_list.json
│   └── plugins/package/*.zip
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

1. **面板**：专业版且绑定官方账号，装 `public/file/kaixin.zip` → `bt restart` → 取 `bt_key`，公网可达。
2. **GitHub Actions**（Settings → Secrets and variables → Actions）：

| 位置 | 名称 | 值 |
|---|---|---|
| Variables | `SITE_URL` | `https://baota.1000.run` |
| Variables | `BT_URL` | 面板地址含端口 |
| Variables | `COS_BUCKET` / `COS_REGION` | COS 桶名与区域 |
| Variables | `COS_DOMAIN`（可选） | 303 直链域名，默认 `${COS_BUCKET}.cos.${COS_REGION}.myqcloud.com`，配自定义域名时填此项 |
| Secrets | `BT_KEY` | 面板接口密钥 |
| Secrets | `COS_SECRET_ID` / `COS_SECRET_KEY` | COS 最小权限密钥 |

3. **EdgeOne Makers**：
   - 环境变量：`GITHUB_TOKEN`（Contents 只读）、`COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_BUCKET`、`COS_REGION`、`COS_DOMAIN`（可选，桶域名或自定义加速域名，需指向同一桶；COS 签名只签路径，换域名不影响签名）；
   - 「设置 → Git 管理」关联 `LetterCard/btcloud`；
   - 「构建部署配置」：根目录 `.`、输出目录 `.edgeone-dist`、编译命令 `npm run build`；
   - 绑定 `baota.1000.run`。

## 后台

访问 `https://baota.1000.run/admin/`，默认 `admin / 123456`，登录后请在「安全设置」改密。后台只保留真实生效的功能：概览（只读版本/名单/日志统计与安装脚本入口）、IP 黑白名单、已同步插件列表（364 个，按分类/关键词筛选）、操作日志、修改密码。面板版本、更新日志与插件包由 GitHub Actions 自动同步，不在后台手填；访问记录在 EO 日志服务查看。状态全存单个 EO Blob，不写 GitHub，避免触发 EO 构建。

## 自动更新

`sync.yml` 每天 03:17（UTC）自动同步面板包、插件（固定专业版范围 `UPDATEALL_TYPE=1`）与 COS，也可在 Actions 页面手动 Run workflow，无需选择参数。

## 已知限制

- 面板离线期间 Actions 无法同步新插件，已入库 COS 的插件不受影响；
- 仅支持自用，请遵守上游项目声明。
