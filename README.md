# BTCloud（EdgeOne 无服务器版）

宝塔面板第三方云端：用**一台**专业版面板作为上游插件源，借助 EdgeOne Makers + 腾讯云 COS 把授权、插件清单与安装包分发给内部多台服务器。无 MySQL、无 PHP 服务端、无分片，日常零维护。

## 架构与隔离边界

```
专业版宝塔面板（仅一台，装 kaixin）
   │  官方加密包 → 本地 AES 解密去暗桩 → 直传 COS
   ▼
COS 私有桶（面板包 / 插件包，仅接受 EO 预签名访问）
   ▲
EdgeOne Makers（https://<你的域名>）
   ├─ 静态站：安装/更新脚本、.pl 校验、后台 SPA
   ├─ 云函数：清单、授权、COS 303 直链、后台 API
   └─ EO Blob：后台账号、黑白名单、授权等级、日志与缓存
   ▲
客户端服务器（安装后只连 EO + COS，不装 kaixin）
```

- **客户端零感知上游**：安装、升级、插件清单、授权校验、插件下载全部指向 `https://<你的域名>`；大包由 EO 303 到 COS，客户端不接触专业版面板或任何第三方云端。
- **上游插件源二选一**（后台「授权设置」）：默认自建面板源（EO 通过 `BT_URL` / `BT_KEY` 连主面板）；也可切换第三方云端源。核验按钮只读体检，不切换源。
- **维护边界**：上游 `flucont/btcloud` 发布新版时 GitHub Actions 自动同步面板包、替换域名并回传 COS；`kaixin` 的解密顺序、密钥派生与 25 条去暗桩替换均与上游 `BtPlugins.php` 逐行对齐，平时无需改动。

## 一键部署

### 1. 准备

- EdgeOne Makers 项目与自定义域名；腾讯云 COS 私有桶（桶策略允许 `btcloud/` 前缀的 `PutObject`、`HeadObject`、`GetObject`、`ListBucket`）及 CAM 密钥。
- 一台已绑定宝塔专业版账号且公网可达的面板（自签证书需另设 `BT_TLS_INSECURE=1`）。
- 一个 GitHub 仓库，用于 EO 关联源码与 Actions 同步面板包。

### 2. 替换域名

仓库中以下文件含实际部署域名与仓库标识，Fork 后替换为你自己的值（或将 `SITE_URL` 配到 Actions Variables，由同步脚本自动替换面板包与脚本）：

| 文件 | 需要替换的内容 |
|---|---|
| `scripts/replace_domain.py`、`scripts/sync_upstream_panel.py` | 默认 `SITE_URL` |
| `cloud-functions/config.json`、`cloud-functions/data.js` | `github_repo`、`SITE_ORIGIN`、`GITHUB_REPO` |
| `public/install/*.sh`、`public/index.html` | 脚本内的 `Btapi_Url` 与安装命令 |

改完后执行 `npm run build` 生成 `.edgeone-dist`。

### 3. 配置 GitHub Actions

仓库 → Settings → Secrets and variables → Actions：

| 类型 | 名称 | 值 |
|---|---|---|
| Secrets | `COS_SECRET_ID` / `COS_SECRET_KEY` | CAM 密钥（与面板 `kaixin`、EO 三处必须一致） |
| Variables | `SITE_URL` | `https://<你的域名>` |
| Variables | `COS_BUCKET` / `COS_REGION` | 桶名与地域 |
| Variables | `COS_DOMAIN`（可选） | 303 直链域名，默认桶域名 |

手动 Run workflow 一次，把面板包回传 COS。之后每天 03:17（UTC）自动检查上游 Release，仅在新版时产生一次 git 提交。

### 4. 配置 EdgeOne Makers

环境变量：`GITHUB_TOKEN`（Contents 只读 PAT）、`COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_BUCKET`、`COS_REGION`、`COS_DOMAIN`（可选）、`ADMIN_SECRET`（可选，不填则自动生成随机密钥存 Blob）、`BT_URL` / `BT_KEY`（自建面板源凭据）、`BT_TLS_INSECURE=1`（仅面板自签证书时开启，存在中间人风险，更推荐受信任证书）。

- 「设置 → Git 管理」关联你的仓库；
- 「构建部署配置」：根目录 `.`、输出目录 `.edgeone-dist`、编译命令 `npm run build`；
- 绑定你的域名并开启 HTTPS。

### 5. 主面板与客户端

主面板安装 `public/file/kaixin.zip` → `bt restart` → 插件设置页填写与上面同一套 COS 参数 → 「测试连接」→「立即同步」，将插件解密去暗桩后直传 COS。

客户端服务器一键安装 / 升级：

```bash
curl -sSO https://<你的域名>/install/install_panel.sh && bash install_panel.sh
# 升级面板
curl https://<你的域名>/install/update6.sh|bash
```

### 6. 首次登录后台

访问 `https://<你的域名>/admin/`，默认 `admin / admin`（Cookie 24 小时、单会话、连续 5 次密码错误锁 5 分钟），首次登录强提醒修改账号与密码。授权设置页可切换授权等级、插件源并执行解密/去暗桩核验。

## 目录结构

```
├── public/
│   ├── index.html               # 安装页与脚本弹窗
│   ├── admin/index.html          # 后台管理 SPA
│   ├── install/                  # 面板安装/更新脚本与包
│   └── file/kaixin.zip           # 主面板专用插件（不进 EO 构建目录）
├── cloud-functions/
│   ├── [[default]].js            # 面板 API + COS 303 重定向
│   ├── admin.js                  # 后台 API（Blob 状态层）
│   ├── cos.js                    # COS v5 签名
│   ├── third_check.js            # 插件源解密/去暗桩核验
│   ├── config.json               # 站点与版本配置
│   └── data.js                   # 自动生成的内联路由与授权数据
├── scripts/
│   ├── sync_upstream_panel.py    # 同步上游 Release
│   ├── replace_domain.py         # 替换域名并生成 .pl
│   ├── build_function_data.js    # 生成 data.js
│   ├── upload_cos.py             # 上传面板包到 COS
│   └── build.sh                  # 生成 .edgeone-dist
└── .github/workflows/sync.yml    # 每日同步 + 摘要
```

## 插件源（二选一）

后台「授权设置」的插件源对齐上游 `bt_type`，决定清单与插件包的来源：

| 模式 | `bt_type` | 清单来源 | 插件包来源 | 面板同步 |
|---|---|---|---|---|
| 自建面板源（默认） | 0 | `BT_URL` / `BT_KEY` 指向的主面板 `kaixin.get_plugin_list` | 面板解密去暗桩后直传本云端 COS，EO 303 分发 | 支持后台手动、访问 6 小时节流自动触发 |
| 第三方云端源 | 1 | `${bt_surl}api/panel/get_soft_list` | EO 303 转发至 `${bt_surl}down/download_plugin` | 不触发本机面板同步 |

- 面板安装包与 `.pl` 校验始终由本云端分发，不受插件源切换影响。
- 授权等级过滤、`get_plugin_auth`、客户端缓存逻辑在两种模式下通用；缓存按源隔离，切换后即时重新拉取。
- 「核验解密与去暗桩」按当前源只读体检：自建面板源核验 COS 已入库的付费插件包，第三方云端源核验其在线包，不切换源。
- 若要求客户端**绝不直连第三方云端**，请勿启用 `bt_type=1`；需要时可将 EO 改为代理回传或转存 COS。

## 后台功能

概览、插件列表（分类仅显示有数据项、支持搜索）、插件同步、黑白名单（搜索 IP、一键拉黑/解除）、使用记录、操作日志、授权设置、安全设置。访问记录与同步统计写入独立 EO Blob，不写 GitHub；IP 仅取 EO 平台 `clientIp`，不信任 `X-Forwarded-For`。

## 恢复默认

删除 EO Blob 命名空间 `btcloud` 即恢复出厂设置：账号密码回到 `admin / admin`、授权等级回到企业版、插件源回到自建面板，历史日志与黑白名单清空，旧 Cookie 失效。COS 上的面板包与插件包不受影响，下次访问自动重建命名空间与清单缓存。

## 已知限制

- 面板离线期间无法获取最新插件清单，EO 使用 Blob 缓存兜底最长 7 天，已入库 COS 的插件不受影响。
- 授权等级切换后，客户端面板缓存约 1 小时到期自动重拉，无需定时任务。
- 插件源核验每次抽样 1 个付费插件，不穷举全部插件包。
- 仅支持自用，请遵守上游项目声明。
