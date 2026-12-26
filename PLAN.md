# BTCloud 无服务器完整重构规划（COS + EdgeOne Makers）

> 版本 v1.0 · 2026-12-25 · 状态：规划待确认，确认后分段实施
> 依据：`btcloud_3.8.2` 全量源码、上游 README/wiki、EdgeOne Makers 技能文档、以及本会话全部线上实测数据

## 1. 目标与实测约束

**目标**：依托腾讯 EdgeOne Makers + 腾讯云 COS，构建无服务器、无数据库的 btcloud，尽可能完整实现上游全部功能（含后台管理），面板客户端协议 100% 兼容。

**已实测的平台硬约束（不可绕开，方案必须服从）**

| 实测项 | 结果 |
|---|---|
| EO 云函数响应体 | 47KB 插件 200 / 4.26s；6.44MB → 504（31s）；13MB、38MB → 413 |
| EO CDN 缓存 | 连续 3 次 `POST /down/download_plugin` 均 `Cache Miss`、`Age: 0`（POST 不缓存） |
| EO 静态托管单文件 | 38MB 部署失败（早期 Upload 型实测）；20MB 成功 |
| GitHub 私有仓库 raw | 未认证 404；302 给客户端会暴露 PAT，不可行 |
| 写 GitHub 仓库触发构建 | 云函数写 `access.txt` 产生 commit → EO 自动构建队列堆积（已实测） |
| 当前仓库规模 | 415 个插件包 223MB（最大 22.19MB）+ 2 个面板包各 38MB，共约 300MB |
| 线上状态 | `baota.1000.run` 已绑定 Github Provider 项目，主页/版本/插件列表接口 200；小插件可下载，大文件失败 |

## 2. 总体架构

```
专业版宝塔面板（公网可达，只装 kaixin.zip）
   │  HTTPS GET /download?request_token=...&filename=...
   ▼
GitHub Actions（每日，GitHub 云主机）
   ├─ sync_upstream_panel.py：同步上游面板包/脚本 → 上传 COS
   ├─ sync_plugins.php：调面板 kaixin 接口拉插件（含付费）→ 上传 COS
   └─ 生成并 push 清单 JSON 到 GitHub 仓库（仅清单，不放大文件）

COS 存储桶 + CDN（唯一大文件源，约 300MB）
   ├─ install/src/panel6.zip、install/update/LinuxPanel-<ver>.zip
   ├─ plugins/<os>/<name>-<version>.zip
   └─ 版本化文件名 → CDN 缓存 365 天安全

EdgeOne Makers（1 个云函数 + 静态后台）
   ├─ 静态：download 主页、后台 SPA
   ├─ 云函数 /install/*、/down/*、/api/*、/admin/*
   │    ├─ 黑白名单校验（读 Blob）
   │    ├─ 大文件请求 → 302 到 COS 直链（302 <1KB，不触发 413/504）
   │    ├─ 面板 API：版本、授权、插件列表、常量桩（对齐 125 条路由）
   │    └─ 后台 API：登录、设置、ACL、日志、证书、同步触发
   └─ EO Blob（免费 1GB）：后台配置/ACL/记录/日志等小状态
        └─ 绝不写 GitHub（避免触发 EO 自动构建）
```

**分工原则**

| 存储 | 存什么 | 读写方 |
|---|---|---|
| COS | 所有 zip 大文件（~300MB） | Actions 上传；EO 云函数 302 跳转；客户端 CDN 直下 |
| EO Blob | 后台配置、黑白名单、使用记录、操作日志（<10MB） | EO 云函数读写 |
| GitHub 仓库 | 代码、脚本、清单 JSON（plugin_list.json）、`.pl` | Actions 同步；EO 云函数只读清单 |
| 专业版面板 | 官方插件数据源（kaixin 接口） | Actions 每日同步时调用 |

## 3. 上游功能完整对照与规划

### 3.1 面板端（上游 `Api.php` 62 个方法 / 125 条路由）

| 上游功能 | 无服务器实现 |
|---|---|
| 版本/更新日志/更新检测/`get_panel_version` | 云函数读 `config.json` 与 `.pl`，返回结构完全对齐 |
| 安装脚本/更新包下载 | 302 到 COS；保留 `downUrl` 与版本校验协议 |
| 插件列表 `get_soft_list` / `get_plugin_list` | 云函数读 GitHub 清单 JSON，缓存 5 分钟 |
| 插件包下载 `down/download_plugin` | 302 到 COS `plugins/<name>-<version>.zip` |
| 其他插件文件 `Pluginother/get_file` | 302 到 COS `plugins/other/<fname>` |
| 授权 `Auth/GetAuthToken`、`authorization/*` | 云函数无状态 hex 解析与 RSA 4096 签发（密钥放环境变量） |
| `bt_cert` 自签名证书 | Node `crypto` 用 CA 签发，CA 私钥放环境变量 |
| 黑白名单 `checklist` | 云函数读 Blob TXT，缓存 5 分钟，支持 IP/CIDR |
| 使用记录 `touch_record` | 云函数写 Blob `records/<ip>.json`（或仅后台统计） |
| 访问日志 `errorlog`/`logerror` | EO 日志服务 `console.log` |
| 其余 33 条常量桩 | 路由映射表逐条对齐 |

### 3.2 后台管理（上游 `Admin.php` 12 个页面 / 35 个设置项）

| 上游后台功能 | 无服务器实现 |
|---|---|
| 验证码登录、账号密码修改 | 云函数 `/admin/login`：密码哈希存 Blob/环境变量，HMAC 签名 Cookie，Node 生成验证码 |
| 系统基本设置（白名单开关、下载页开关、版本号/日志/日期、35 项） | 后台 SPA 表单 → `/admin/set` → Blob `config/settings.json`；面板包版本与 `.pl` 同步 |
| API 对接设置（面板地址/密钥/范围） | 后台只读展示 Actions Secrets 配置说明（密钥不落前端） |
| 插件列表与单插件下载 | 读 GitHub 清单；单插件下载触发 Actions 或直接从 COS 下载 |
| 一键部署列表 | 读 GitHub `data/config/deployment_list.json` |
| 使用记录（IP/首次/最近） | Blob `records/<ip>.json` 汇总分页 |
| 操作日志 | Blob `logs/ops.jsonl` 追加（后台操作才写，非请求级） |
| IP 黑白名单增删改查 | Blob `acl/blacklist.txt`、`whitelist.txt` 编辑，云函数 5 分钟内生效 |
| 定时任务设置 | 展示 Actions 定时配置与手动触发链接 |
| 批量替换工具 | 展示域名替换命令/说明（或云函数在线生成 `.pl`） |
| 自签名证书签发 | 后台表单 → `/admin/ssl` → Node crypto 签发 |
| 系统信息 | EO 运行时信息 + 版本号 + 存储用量 |

后台前端：单页静态 HTML+JS（沿用当前暗金风格），托管在 EO，零 npm 依赖；所有后台状态存 EO Blob，绝不写 GitHub。

## 4. COS 方案细则

1. **存储桶**：腾讯云 COS，与 EO 同账号，私有读写 + CDN 加速域名（或公开只读 + Referer 防盗链）。
2. **目录结构（与上游对齐）**：
   ```
   install/src/panel6.zip
   install/update/LinuxPanel-<ver>.zip
   install/update/LinuxPanel-<ver>.pl
   plugins/package/<name>-<version>.zip
   plugins/other/<fname>
   ```
3. **302 逻辑**：云函数校验黑白名单后，按请求路径映射 COS 对象键，返回 `302 Location: <CDN域名>/<key>`；文件名带版本号，COS/CDN 可安全配置 `Cache-Control: max-age=31536000`。
4. **同步方式**：Actions 用 `coscmd` 或腾讯云 COS Node SDK 上传（SecretId/SecretKey 存 GitHub Secrets）；仅上传变更文件，增量同步。
5. **待验证**：宝塔面板客户端跟随 302 后是否依赖原 `File-size`/`Content-md5` 头；若依赖，用 COS 自定义响应头或保留小插件云函数直出（带全头）。

## 5. 实施阶段（确认后执行）

| 阶段 | 内容 | 验收 |
|---|---|---|
| W0 准备 | 建 COS 桶、配 CDN、拿到 SecretId/SecretKey；存 GitHub Secrets | COS 直链可下载 38MB 文件 |
| W1 302 分发 | 云函数改造 `/install/*`、`/down/*` 为 COS 302；保留黑白名单与 API | 38MB 面板包与 13MB 插件下载 200，sha256 与 `.pl` 一致；实测下载速度 |
| W2 Actions 同步 | `sync_upstream_panel.py`、`sync_plugins.php` 增加上传 COS；清单继续 push GitHub | 一次 Actions 后 COS 出现完整面板包与插件包 |
| W3 后台状态层 | 引入 `@edgeone/pages-blob`，建立 config/acl/records/logs 读写层与登录鉴权 | 后台可读写配置与黑白名单，且零 GitHub commit |
| W4 后台前端 | 实现登录、设置、插件、ACL、记录、日志、证书等页面 | 浏览器实测完整后台流程 |
| W5 端到端 | 真实安装脚本拉起面板 → 更新 → 授权 → 插件下载；全量回归 | 面板端与后台均通过 |

## 6. 依赖与成本

| 依赖 | 用途 | 成本 |
|---|---|---|
| 腾讯云 COS | 300MB 文件 + CDN 流量 | 约 300MB 存储 + 少量外网流量，按量计费（低） |
| EdgeOne Makers | 云函数 + 静态 + Blob | 免费额度内 |
| GitHub 仓库 + Actions | 代码与每日同步 | 免费 |
| 专业版宝塔面板 | 插件数据源 | 已有 |

## 7. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 面板客户端依赖 `File-size`/`Content-md5` 头 | W1 先用真实面板实测；若依赖，小插件保留云函数直出或 COS 自定义头 |
| 后台写 Blob 与 Actions 写 GitHub 不一致 | 明确分工：后台状态只写 Blob；同步清单只由 Actions 写 GitHub |
| COS 密钥泄露 | 仅存 GitHub Secrets 与 EO 环境变量；使用最小权限子账号（仅该桶读写） |
| 国内访问 COS CDN | 同腾讯云账号 + 国内节点，实测速度 |
| 上游接口变更 | 同步器直接复用上游原版 PHP 类，跟随上游更新 |

## 8. 确认事项

1. 是否接受新建 COS 存储桶（约 300MB，按量计费）？
2. 是否按「面板端 100% 兼容 + 后台功能完整」范围实施？
3. 后台登录账号密码是否沿用上游默认 `admin/123456` 首次登录再改密？

确认后从 W0 开始逐阶段实施并实测。
