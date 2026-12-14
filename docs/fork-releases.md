# Fork 的 Windows 与 Linux 发行

本仓库保留上游的 `electron-builder.yml`。Fork 发版使用独立的
`electron-builder.fork.yml`，更新源为 `linyiwangxinchen/Cyrene-Agent`，
安装器名明确包含 Windows 和 x64。不要将 fork 安装包发布到上游更新源。

## Windows x64 安装器

在 Windows 安装 Node.js 24、pnpm 10.33.0 和 Rust stable 后，于仓库根目录执行：

构建前确认 `pnpm --version` 为 10.33.0。electron-builder 的依赖收集器也从 PATH 查找 pnpm；
即使入口使用 `corepack pnpm exec`，仍需防止 PATH 中的其他版本覆盖它。必要时仅为构建进程
前置本机 Corepack shims，示例见当前发行验收记录。

```powershell
pnpm install --frozen-lockfile
pnpm run build
node scripts/build/screenshot-helper.mjs
node scripts/packaging/prepare-mxc.mjs
node scripts/packaging/prepare-mingit.mjs
node scripts/packaging/prepare-mpv.mjs
pnpm exec electron-builder --config electron-builder.fork.yml --win nsis --x64 --publish never
node scripts/verify/installer-artifacts.mjs --config electron-builder.fork.yml
```

产物为 `release/Cyrene-Windows-x64-Setup-<版本>.exe`、同名 `.blockmap` 和
`release/latest.yml`。验证脚本检查真实 SHA-512、文件大小、随包辅助程序和
`resources/app-update.yml` 的更新源。如果构建时指定了单独的输出目录，验收时传入同一
路径 `--output-dir`。发布前用隔离用户数据目录启动 `win-unpacked/Cyrene.exe`，
核对窗口加载和根目录许可文件。

没有配置代码签名证书时，安装包未签名。不要声称已签名；Windows 可能提示未知发布者。
Release 必须同时上传安装器、blockmap、latest.yml 及 SHA-256 清单。

## Linux x64 便携服务

GitHub Actions 的 **Build Linux portable** 工作流通过手动运行，使用 Ubuntu 24.04
原生构建和验收，不会连接或部署到生产服务器。

也可在 Ubuntu 24.04 x86_64 源码目录执行，输出目录必须是仓库外的新目录：

```bash
set -eu
ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile
pnpm run check:server
pnpm run check:renderer
pnpm run build:web
pnpm exec playwright install-deps chromium
bundle="$(dirname "$(pwd -P)")/Cyrene Linux portable"
node scripts/packaging/create-linux-portable.mjs "$bundle"
"$bundle/runtime/node" scripts/verify/linux-portable.mjs "$bundle"
cd "$bundle"
./cyrene-web --node scripts/verify/shared-core-parity.mjs
./cyrene-web --node scripts/verify/shared-core-voice-mcp.mjs
```

这是原生 ELF 启动器与完整依赖目录，包含官方 Node.js/npm/npx、Linux 生产依赖、
Web 静态资源、SQLite worker、提示词和两套 Playwright Chromium。用户无需安装
Node/pnpm 或在目标机器重新编译，但需保留整个目录，且浏览器仍需操作系统动态库。
不适用于 Windows、ARM、Alpine/musl；目前验收平台为 Ubuntu 24.04 x86_64。

验收覆盖隔离端口和数据目录、登录认证、HTTP/WebSocket、实际 SQLite worker、
重启持久化、SIGTERM 正常退出，以及现有工具/语音/MCP 验收。
工作流在验收后删除测试脚本和结果目录，再打包 tar.gz；保留
`BUILD-INFO.json`、`PORTABLE-ACCEPTANCE.json` 与随包 `README-LINUX.md`。
模型 API、微信账号、用户数据、工作区内容和外部 MCP 配置不会随包提供。

部署步骤见解压目录内 `README-LINUX.md`。启动 `./cyrene-web`，前台按 Ctrl+C 停止；
systemd 使用该启动器作为 ExecStart，数据目录继续由 `CYRENE_DATA_DIR` 指定。
升级时先停止服务、备份数据目录，再切换完整发行目录，不能覆盖已有用户数据。

### Linux Web 本地向量模型

进入「设置 → 记忆」，切换到向量模式。事件片段下可以从魔搭社区下载 BGE-M3 并补建向量索引，也可以下载并启用 bge-reranker-base。已有完整模型时，可以直接修复索引或启用重排。任务由 Web 服务进程执行，切换设置页面后仍会继续。

模型分别落在数据目录下的 `models/Xenova/bge-m3` 和 `models/bge-reranker-base`。服务进程需要可写的数据目录、磁盘空间和通往魔搭模型文件服务的网络。两个模型合计约 842 MiB。BGE-M3 的量化权重与旧下载源一致，已有兼容索引可以继续使用。

## Release 与上游同步

Windows 打包完成后可执行 `node scripts/verify/windows-packaged.mjs release/win-unpacked`，
使用独立临时数据运行实际发行程序，验证 CLI、翁法罗斯 IPC/界面、历史读取与重启持久化。
该检查抑制系统登录项、全局快捷键和窗口显示，不替代完整安装/卸载测试。
Windows 安装与更新见 [1.3.7-23 下载和安装](releases/2026-12-14-v1.3.7-23.md)，Linux 见 [1.3.7-22 下载和安装](releases/2026-12-14-v1.3.7-22.md)。CentOS 7.9 专用构建参见 [兼容包说明](deployment/centos7-portable.md)。

历史构建与验收记录见 [1.3.7-19 发行验收](releases/2026-12-07-v1.3.7-19.md)；
历史记录见 [1.3.7-18 发行验收](releases/2026-12-06-v1.3.7-18.md)、[1.3.7-17 发行验收](releases/2026-12-06-v1.3.7-17.md)、[1.3.7-12 发行验收](releases/2026-12-04-v1.3.7-12.md)、[1.3.7-11 发行验收](releases/2026-12-04-v1.3.7-11.md)、[1.3.7-10 发行验收](releases/2026-12-03-v1.3.7-10.md) 和 [1.3.5-2 发行验收](releases/2026-11-11-v1.3.5-2.md)。

Fork 使用独立且不覆盖上游的标签，例如 `1.3.4+fork.20261019`。不要移动已存在的
上游 `v1.3.4` 标签。发布说明注明 Windows/Linux 平台、源码提交、上游基线、
实际验收和签名状态。更新元数据内的应用版本仍来自 package.json，后续希望触发
自动升级的发行必须增加应用版本，不能只更换标签日期。

Fork 配置、打包脚本和独立工作流集中放置，合并上游时保留共享构建配置原貌，
减少同一个配置文件上的冲突。发布前确认资产不含密钥、个人配置或服务数据。
