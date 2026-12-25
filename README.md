# BTCloud（EdgeOne 无服务器版）

宝塔面板第三方云端，只保留**国内 Linux 最新版（13.2.0）**。无数据库、无 Blob、无常驻服务器、无分片，你的服务器不需要装 PHP 或放任何脚本。

## 原理

```
GitHub 仓库（唯一文件源）
  ├─ public/install/*            面板安装包、更新包、脚本（完整原版结构）
  ├─ public/index.html           一键安装页（主页）
  └─ data/                       插件清单与插件包（由 Actions 自动同步）

EdgeOne Makers（1 个云函数 + CDN）
  ├─ /install/*、/data/* → 流式代理 GitHub Raw + CDN 缓存
  └─ /api/*、/down/*、/Auth/*       → 版本、授权、插件映射、常量桩
```

GitHub Actions 每日在 GitHub 云端运行 `sync.yml`：同步上游 Release 的面板包与脚本、调你的专业版面板 `kaixin` 接口同步插件（含付费），自动 commit/push。面板侧只在同步时工作，EO 运行时不碰你的面板、不耗面板带宽。

## 目录结构

```
├── public/                      # 与上游同名同结构
│   ├── index.html               # 主页（下载页与弹窗）
│   ├── install/
│   │   ├── install_panel.sh、public.sh、update6.sh、update_panel.sh
│   │   ├── src/panel6.zip
│   │   └── update/LinuxPanel-13.2.0.zip + .pl + update_prep_script.sh
│   └── file/kaixin.zip         # 面板专用插件（仅存仓库，不进 EO 构建目录）
├── data/                        # 【跟随上游】首次同步后自动生成
│   ├── config/blacklist.txt、whitelist.txt
│   ├── logs/panel.txt、plugins.txt、access.txt
│   ├── config/plugin_list.json
│   └── plugins/package/*.zip
├── cloud-functions/             # EO 唯一云函数
│   ├── [[default]].js           # GitHub Raw 代理 + 面板 API
│   ├── config.json              # 站点与版本配置
│   └── data.js                  # 自动生成的内联数据（路由/配置/授权 ID）
├── scripts/                     # 前 4 个在 Actions 云端运行，deploy.sh 本地运行
│   ├── sync_upstream_panel.py   # 同步上游 Release 面板包
│   ├── replace_domain.py        # 替换域名并生成 .pl 校验文件
│   ├── build_function_data.js   # 从上游生成 cloud-functions/data.js
│   ├── sync_plugins.php         # 调面板 kaixin 接口同步插件（含付费）
│   └── deploy.sh                # 本地部署到 EdgeOne
│   └── build.sh                 # 生成 .edgeone-dist 部署目录（EO 自动部署也调用）
└── .github/workflows/sync.yml   # 每日同步 + 中文摘要
```

## 准备步骤

1. **面板**：专业版且已绑定宝塔官方账号，安装 `public/file/kaixin.zip` 后执行 `bt restart`，在「接口密钥」获取 `bt_key`，并确保面板公网可达。
2. **GitHub Actions 配置**（仓库 Settings → Secrets and variables → Actions）：
   | 位置 | 名称 | 值 |
   |---|---|---|
   | Variables（变量） | `SITE_URL` | 你的云端域名，如 `https://baota.1000.run` |
   | Variables（变量） | `BT_URL` | 面板地址（含端口） |
   | Secrets（机密） | `BT_KEY` | 面板接口密钥（敏感，必须加密） |
   | Secrets（机密） | `EDGEONE_PAGES_API_TOKEN` | EdgeOne API Token，供 Actions 按需部署 |
3. **EdgeOne Makers**：
   - 环境变量配置 `GITHUB_TOKEN`（Contents 读写权限的 GitHub PAT，用于读取私有仓库与追加访问日志），并把自定义域名绑定到项目。
   - **关闭 main 分支自动部署**（避免插件清单、日志回写等提交白耗构建配额），改为由 Actions 按需部署。
   - 「构建部署配置」点编辑：**根目录**填 `.`，**输出目录**填 `.edgeone-dist`，**编译命令**填 `npm run build`；框架预设、安装命令留空。这样构建产物约 220KB（大 zip 由云函数代理 GitHub Raw），不触发单文件上限。
   - 本地手动发布可执行 `npm run deploy`。
4. 手动触发一次 Actions（Run workflow），确认 `data/` 生成并 push 回仓库。

## kaixin 对接

`sync_plugins.php` 在 GitHub Actions 云端用 `BT_URL`/`BT_KEY` 计算 `request_token = md5(time + md5(bt_key))`，POST 到面板 `/plugin?action=a&name=kaixin&s=...`，直接复用上游原版类完成付费下单、解密、去授权，产出写入仓库 `data/`。你的服务器只装 `kaixin.zip` 并暴露面板公网，不需要 PHP 或其他脚本。

## 日志与黑白名单（TXT，对齐上游）

全部存 `data/`，随 Actions 自动入库，纯文本可直接查看：

| 文件 | 内容 |
|---|---|
| `data/logs/panel.txt` | 上游包同步日志：`时间\t动作\t详情` |
| `data/logs/plugins.txt` | 统一插件入库日志，按日记录，仅保留最近 15 天，旧的自动覆盖（5 路并行分片日志由 summary 合并后清除） |
| `data/logs/access.txt` | 云函数追加：`时间\tIP\t动作\t详情`，记录哪台服务器 IP 何时访问安装脚本、下载了哪个插件（如 `download_plugin`、`download_missing`） |
| `data/config/blacklist.txt` | 每行一个 IP 或 CIDR，命中即拒绝 |
| `data/config/whitelist.txt` | 非空时启用白名单模式，仅名单内 IP 可访问 |

黑白名单由云函数读取并缓存 5 分钟；`access.txt` 由云函数通过 GitHub Contents API 追加，因此 `GITHUB_TOKEN` 需要 **Contents: Read and write** 权限（只写日志，不改动代码）。

## 自动更新

`sync.yml` 每天 03:17（UTC）自动执行，也可手动触发，运行页会显示中文摘要（上游版本、面板版本、更新包 SHA256、插件同步数量）。手动触发时可选「插件下载范围」，对齐上游 `updateall_type`：`0` 仅免费、`1` 免费+专业版（**专业版面板默认选此项**）、`2` 免费+专业版+企业版（需企业版面板）。后续跟进上游只需等待 Actions，EdgeOne 无需重新部署。

## 已知限制

- 私有仓库需 `GITHUB_TOKEN`；公开仓库免 Token。
- GitHub Raw 与 EO CDN 各有约 5 分钟缓存，更新后有几分钟延迟。
- 面板离线期间 Actions 无法同步新插件，已入库的插件不受影响。
- 仅支持自用，请遵守上游项目声明。
