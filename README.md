# BTCloud（EdgeOne 无服务器版）

宝塔面板第三方云端：默认以**一台**专业版面板作为上游插件源（也可在后台切换为第三方云端源），借助 EdgeOne Makers + 腾讯云 COS 把授权、插件清单与安装包分发给内部多台服务器。无 MySQL、无 PHP 服务端、无分片，日常零维护。

[![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://edgeone.ai/makers/new?repository-url=YOUR_REPO_URL&build-command=npm%20run%20build&install-command=npm%20install&output-directory=.edgeone-dist&env=SITE_URL,COS_SECRET_ID,COS_SECRET_KEY,COS_BUCKET,COS_REGION,GITHUB_TOKEN,GITHUB_REPO,BT_URL,BT_KEY,BT_TLS_INSECURE)

> 把按钮链接里的 `YOUR_REPO_URL` 换成你 Fork 后的仓库地址（URL 编码后）。构建配置已写在 `edgeone.json`，点击按钮即自动预填仓库、构建参数与环境变量列表。

## 架构与隔离边界

```
专业版宝塔面板（默认上游，仅一台，装面板通讯插件）
   │  官方插件包 → 本地适配处理 → 直传 COS
   ▼
COS 私有桶（面板包 / 插件包，仅接受 EO 预签名访问）
   ▲
EdgeOne Makers（https://<你的域名>）
   ├─ 静态站：安装页、后台 SPA
   ├─ 云函数：安装/更新脚本（现场替换域名）、清单、授权、后台 API
   ├─ 边缘函数：插件包代理 COS（补 File-size/Content-md5，无 6MB 上限）
   └─ EO Blob：后台账号、黑白名单、授权等级、日志与缓存
   ▲
客户端服务器（安装后只连 EO + COS，不装面板通讯插件）
```

- **客户端零感知上游**：安装、升级、插件清单、授权校验、插件下载全部指向 `https://<你的域名>`；大包由 EO 303 到 COS，客户端不接触专业版面板或任何第三方云端。
- **上游插件源二选一**（后台「授权设置」）：默认自建面板源（EO 通过 `BT_URL` / `BT_KEY` 连主面板）；也可切换第三方云端源。核验按钮只读体检，不切换源。
- **维护边界**：站点域名只在 EO 环境变量 `SITE_URL` 配置一处（仓库不含任何明文域名）；云函数输出安装脚本、下发 kaixin、工作流审计都以它为准。上游 `flucont/btcloud` 发布新版时手动运行 GitHub Actions 同步安装脚本并审计 COS，面板包由 kaixin 插件（或 EO 后台）拉取、替换域名后回传 COS。
- **上游更新零手改**：手动运行一次 workflow 会自动把上游最新脚本、版本信息、API 路由与授权产品 ID 回写进 `public/install/` 与 `cloud-functions/upstream.json`；`data.js` 是构建产物不入库，运行时面板版本/hash 来自 kaixin 写入 COS 的 `install/manifest.json`（缺失时才用 `upstream.json` 的版本兜底）。

## 一键部署（3 步）

### 1. 点上方按钮创建项目

创建页会预填仓库与构建配置，只需填环境变量：

| 环境变量 | 说明 |
|---|---|
| `SITE_URL` | 必填，`https://<你的域名>`，站点域名唯一配置点（仓库不存明文域名）。云函数输出安装脚本时现场替换占位 `http://www.example.com`，并通过 `/api/panel/source` 下发给 kaixin |
| `COS_SECRET_ID` / `COS_SECRET_KEY` | 必填，CAM 密钥，与主面板通讯插件的 COS 配置保持一致 |
| `COS_BUCKET` / `COS_REGION` | 必填，COS 私有桶名与地域（桶策略允许 `btcloud/` 前缀的 Put/Head/Get/List） |
| `GITHUB_TOKEN` | 必填，Contents 只读 PAT，供 EO 读取安装脚本与云函数代码 |
| `GITHUB_REPO` | 必填，你的仓库 `owner/repo` |
| `BT_URL` / `BT_KEY` | 自建面板源凭据：`https://<主面板地址>:8888` 与面板 `bt_key` |
| `BT_TLS_INSECURE` | 可选，面板自签证书时填 `1`（存在中间人风险，更推荐受信任证书） |
| `COS_DOMAIN` / `ADMIN_SECRET` | 可选，303 自定义域名 / 后台登录签名密钥（不填自动生成随机密钥存 Blob） |

点击「立即创建」，平台自动安装依赖、构建并上线。

### 2. 回传面板包到 COS

确保 EO 环境变量已配置 `SITE_URL=https://<你的域名>`。之后在以下方式中任选其一同步面板包：

- 主面板通讯插件「同步管理」页点「同步面板包」；
- EO 后台「面板同步」页点「同步面板包」；
- GitHub Actions 手动运行 workflow：只同步上游安装脚本并审计 COS（插件包是否明文 / 去暗桩 / 乱码，面板包是否残留占位域名、hash 与站点域名是否一致），告警写入运行摘要，不阻断。审计目标站点在手动运行输入框 `site_url` 填写，或在仓库 Actions Secret 配置 `SITE_URL`（不落库、不显示明文）。

面板包与插件包均由 kaixin 插件直传 COS（国内 → 上海 COS，不走跨境上传）。

### 3. 主面板与客户端

主面板安装 `public/file/kaixin.zip` → `bt restart` → 插件设置页填写与上面同一套 COS 参数 →「测试连接」→「立即同步」，将插件包适配处理后直传 COS。面板包同步前需由 EO 后台触发过一次（下发 `site_url`），之后在插件页可直接操作。

客户端服务器一键安装 / 升级：

```bash
curl -sSO https://<你的域名>/install/install_panel.sh && bash install_panel.sh
# 升级面板
curl https://<你的域名>/install/update6.sh|bash
```

首次登录后台访问 `https://<你的域名>/admin/`，默认 `admin / admin`（Cookie 24 小时、单会话、连续 5 次密码错误锁 5 分钟），首次登录强提醒修改账号与密码。授权设置页可切换授权等级、插件源并执行「核验插件」。

## 目录结构

```
├── public/
│   ├── index.html               # 安装页与脚本弹窗
│   ├── admin/index.html          # 后台管理 SPA
│   ├── install/                  # 面板安装/更新脚本（云函数内联输出，构建时不进静态目录）
│   └── file/kaixin.zip           # 主面板专用插件（不进 EO 构建目录）
├── cloud-functions/
│   ├── [[default]].js            # 面板 API + COS 303 重定向
│   ├── admin.js                  # 后台 API（Blob 状态层）+ 审计逻辑
│   ├── cos.js                    # COS v5 签名
│   ├── upstream.json             # 上游派生数据（版本/路由/产品ID，工作流自动回写，勿手改）
│   └── data.js                   # 构建产物：由 upstream.json + 脚本生成（不入库）
├── edge-functions/
│   └── down/download_plugin.js    # 边缘函数代理 COS 插件包，补 File-size/Content-md5
├── scripts/
│   ├── sync_upstream_panel.py    # 同步上游 Release 的安装/更新脚本
│   ├── audit_cos.py              # 审计 COS 插件包与面板包（经 EO 接口）
│   ├── build_function_data.js    # 生成 data.js 构建产物
│   └── build.sh                  # 生成 .edgeone-dist
├── .github/workflows/sync.yml    # 手动：同步上游脚本 + 审计 COS
└── edgeone.json                  # EO 一键部署构建配置
```

与上游 `flucont/btcloud` 的对应关系（减少维护点，改动优先以上游为参照）：

| 本项目 | 上游位置 | 说明 |
|---|---|---|
| `cloud-functions/[[default]].js` | `route/app.php` + `app/controller/Api.php` | 路由分发、脚本与插件包接口、授权 |
| `cloud-functions/admin.js` | `app/controller/Admin.php` | 后台 API（状态改存 EO Blob） |
| `cloud-functions/upstream.json` | `route/app.php`、`Api.php` 的 `$productids`、`install.sql` 版本信息 | 工作流自动回写；`data.js` 构建时由它生成，不入库 |
| `cloud-functions/cos.js` | 无（无服务器替代 `data/` 本地存储） | COS v5 预签名直链 |
| `edge-functions/down/download_plugin.js` | `Api::download_plugin` 的 `output_file` | 代理 COS 并补 `File-size`/`Content-md5` |
| `public/file/kaixin.zip` | 上游 README 的主面板通讯插件 | 面板侧同步插件包/面板包（替换域名）、解密、直传 COS |
| `scripts/sync_upstream_panel.py` 等 | 上游 Release 与「批量替换工具」 | 同步安装脚本；面板包域名替换改由 kaixin 直传，工作流只做审计 |

## 插件源（二选一）

后台「授权设置」的插件源对齐上游 `bt_type`，决定清单与插件包的来源：

| 模式 | `bt_type` | 清单来源 | 插件包来源 | 面板同步 |
|---|---|---|---|---|
| 自建面板源（默认） | 0 | `BT_URL` / `BT_KEY` 指向的主面板通讯插件的清单接口 | 面板适配处理后直传本云端 COS，EO 303 分发 | 支持后台手动、访问 6 小时节流自动触发 |
| 第三方云端源 | 1 | `${bt_surl}api/panel/get_soft_list` | 边缘函数代发 POST 并流式透传 `${bt_surl}down/download_plugin` | 不触发本机面板同步 |

- 对齐上游 `BtPlugins::download_plugin`：除 `type=10` 且含 `versions[0].download` 的第三方应用文件由 EO 303 直连官方（不解密、不入库 COS、不占额度）外，运行环境/免费/安全/专业/企业/Docker 等插件包均按需解密主程序、替换官方接口暗桩后回传 `plugins/package/`；一键部署清单实时取主面板官方 v2。
- 面板安装包与 `.pl` 校验始终由本云端分发，不受插件源切换影响。
- 授权等级过滤、`get_plugin_auth`、客户端缓存逻辑在两种模式下通用；缓存按源隔离，切换后即时重新拉取。
- 「核验插件」按当前源只读体检：自建面板源核验 COS 已入库的付费插件包，第三方云端源核验其在线包，不切换源。
- 第三方云端源下，插件包由边缘函数向 `/api/panel/source` 取得源配置（不含凭证）后向对端 POST 代取并透传响应头，客户端不直连第三方云端；仅 type 10 第三方应用文件仍 303 直连官方。

## 与上游对齐与有意差异

对齐上游 `flucont/btcloud`（`Api.php` / `BtPlugins.php` / `Plugins.php` / `ThirdPlugins.php`）的部分：

- 路由表与处理器由 `scripts/build_function_data.js` 从上游 `route/app.php` 提取，`STUBS` 与 `Api.php` 的桩返回逐条对应。
- 清单屏蔽 `BtPlugins::$block_plugins`（`admin.js` 的 `BLOCK`），插件包响应 `File-size` / `Content-md5`、主程序去暗桩 25 条替换（`kaixin` 与后台核验 `HOOKS`）均按上游口径。
- 面板安装/更新脚本中的占位域名在代理时按请求域名替换，等价上游「批量替换工具」。

有意保留的差异：

| 项目 | 上游 | 本项目 | 原因 |
|---|---|---|---|
| 授权永久判定 | `pro=-1`、`ltd=list[pid]=+10 年` | `pro=0`、`ltd=list[pid]=0` | 面板内核以 `0` 判定永久，避免显示到期时间 |
| `download_plugin` 版本号校验 | `[0-9.]+` | `[a-zA-Z0-9._-]+`（禁 `..`） | 运行环境存在 `openresty.1.25`、`-Tengine3.1.0` 等版本 |
| 第三方应用（type 10）文件 | 下载后存 `plugins/other` 再分发 | 303 直连官方，不落 COS | 明文不需要解密，不占 COS 额度 |
| `download_plugin_main` | 从库存插件包解压主文件返回 | 从 COS 插件包解出主文件并带 `File-size` / `Content-md5` | 无差异，已对齐上游 |
| `update_license` 签名密钥 | 每次请求临时生成密钥对 | 环境变量 `LICENSE_PUBLIC_KEY` / `LICENSE_PRIVATE_KEY` | 无服务器无常驻临时目录，固定密钥对便于验证 |

## 后台功能

概览、插件列表（分类仅显示有数据项、支持搜索）、插件同步、黑白名单（搜索 IP、一键拉黑/解除）、使用记录、操作日志、授权设置、安全设置。访问记录与同步统计写入独立 EO Blob，不写 GitHub；IP 仅取 EO 平台 `clientIp`，不信任 `X-Forwarded-For`。

## 恢复默认

删除 EO Blob 命名空间 `btcloud` 即恢复出厂设置：账号密码回到 `admin / admin`、授权等级回到企业版、插件源回到自建面板，历史日志与黑白名单清空，旧 Cookie 失效。COS 上的面板包与插件包不受影响，下次访问自动重建命名空间与清单缓存。

## 已知限制

- 面板离线期间无法获取最新插件清单，EO 使用 Blob 缓存兜底最长 7 天，已入库 COS 的插件不受影响。
- 授权等级切换后，客户端面板缓存约 1 小时到期自动重拉，无需定时任务。
- 插件源核验每次抽样 1 个付费插件，不穷举全部插件包。
- 仅支持自用，请遵守上游项目声明。

## 声明

1. 本项目参考上游 `flucont/btcloud` 的第三方云端架构，仅以自用为目的，不得侵犯堡塔公司及其他第三方的知识产权和其他合法权利。
2. 搭建与使用本项目需具备一定的编程与 Linux 运维基础。
