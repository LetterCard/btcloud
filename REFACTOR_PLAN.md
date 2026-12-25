# btcloud 最终方案：GitHub 仓库存文件 + EO 流式代理

> v5.0 · 2026-12-25 · 零分片、零数据库、零 Blob、不改上游脚本

## 架构

```
GitHub 仓库（唯一文件源，公开或私有）
  ├─ public/install/*、public/install/update/*、public/install/src/panel6.zip（完整 38MB）
  ├─ public/download/index.html、public/static/*（356KB）
  ├─ data/config/plugin_list.json、data/plugins/package/*.zip（插件包）
  └─ GitHub Actions 每日同步 flucont/btcloud Release 并自动 commit/push

EdgeOne Makers（部署包 <500KB）
  ├─ 静态：download/index.html、static/*
  └─ 1 个云函数 cloud-functions/[[default]].js
       ├─ /install/*、/static/*、/plugins/*、/data/*
       │    → fetch(raw.githubusercontent.com/<repo>/main/public/<path>)
       │      流式透传 + Cache-Control: public, max-age=300（EO CDN 缓存）
       └─ /api/*、/down/*、/Auth/* → 版本、授权、插件映射、常量桩
```

## 上传 GitHub 后只需 2 处配置

1. `cloud-functions/config.json` 填 `"github_repo": "你的用户名/仓库名"`，然后 `node scripts/gen-data.js <你的站点域名>`（或在 EO 环境变量设 `GITHUB_REPO` 覆盖，无需改文件）。
2. 仓库 Settings → Variables 设 `SITE_URL`（你的 EO 域名），Actions 自动同步上游时用它替换域名并生成 `.pl`。

插件包放进仓库 `data/plugins/package/` 与 `data/config/plugin_list.json`，EO 运行时完全不依赖你的面板在线，也不耗面板带宽。

## 本地脚本

| 脚本 | 作用 |
|---|---|
| `scripts/convert.py` | 替换 `http://www.example.com` 为站点域名、生成 `.pl`、刷新 `data.js` |
| `scripts/upstream-sync.py` | 查上游 Release → 覆盖国内 5 个文件 → 调 `convert.py` |
| `scripts/gen-routes.js` | 从上游 `route/app.php` 生成面板 API 路由表（排除 admin/install） |
| `scripts/gen-data.js` | 把 3 个小 JSON 内联成 `cloud-functions/data.js`（EO 函数只打包 index.mjs） |

## 保留 / 删除

- 只保留国内 Linux 最新版：`panel6.zip`、`LinuxPanel-13.2.0.zip`、`.pl`、`update_prep_script.sh`、`install_panel.sh`、`public.sh`、`update6.sh`、`update_panel.sh`、`kaixin.zip`。
- 已删除：Win、aaPanel 国际版、云监控、分片 `.part*`、Blob 上传脚本、后台专用 CSS/JS/字体。

## 已知限制

- 公开仓库免 token；私有仓库需在 EO 环境变量配 `GITHUB_TOKEN`，云函数代理时带 `Authorization` 头（当前版本未加，先用公开仓库）。
- GitHub Raw 与 EO CDN 各缓存约 5 分钟，更新后有几分钟延迟。
