# 安全与隐私说明

> 更新：2026-12-17。

## 1. 检查结论

- 当前仓库源码与文档中未发现 API Key、WiFi 密码、令牌、私人地址或本地绝对路径。
- 页面不上传数据：布局、底图与配置只保存在浏览器 `localStorage`（键 `perfboard.studio.v1`），无后端、无登录、无外部 CDN。
- 本次扫描范围为默认分支当前文件；历史提交的逐字节扫描未在本地执行。

## 2. 使用注意

- 公共电脑上使用后建议导出 JSON 备份并清理浏览器站点数据，避免布局与上传的底图留在本机浏览器。
- 上传的 Proteus 截图会以 data URL 形式存入 `localStorage` 或导出 JSON；分享 JSON 前请确认底图不含隐私信息。
- 若通过静态服务器托管，请仅托管 `index.html` 与 `docs/preview.svg` 等静态资源，不要暴露 `.git` 或本地工作目录。

## 3. 本次文档改动

- 新增 `docs/STATUS.md`、`docs/SECURITY_AND_PRIVACY.md`，并在 README 顶部补充文档入口说明。
- 未改动源码、构建脚本与交付产物。
