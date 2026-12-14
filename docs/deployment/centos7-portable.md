# CentOS 7.9 便携 Web 服务包

项目使用 Node.js 24，不能直接把 Ubuntu 上的官方 Node 二进制放到 CentOS 7 的系统 glibc 2.17 下运行。此打包方式使用静态启动器和包内独立动态库，为 Node、原生依赖与 Chromium 设置专用 ELF interpreter/RPATH；不会替换系统 glibc，也不会全局设置 `LD_LIBRARY_PATH`。

已有预编译包时，请直接参阅 [Windows、Ubuntu 与 CentOS 7.9 的下载和安装步骤](../releases/2026-12-15-v1.3.7-25.md)。

## 构建

在 Ubuntu 24.04 x86_64 上安装 gcc、libc6-dev、patchelf、git，以及 Node.js 24 官方发行版（需要带 npm 和 LICENSE）。使用仓库固定的 pnpm 10.33.0，并确保 `pnpm --version` 也返回该版本，因为打包器会调用它。

```bash
export ELECTRON_SKIP_BINARY_DOWNLOAD=1
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
corepack pnpm@10.33.0 install --frozen-lockfile
corepack pnpm@10.33.0 run check:server
corepack pnpm@10.33.0 run check:renderer
corepack pnpm@10.33.0 run build:web
corepack pnpm@10.33.0 exec playwright install-deps chromium
node scripts/packaging/create-centos7-portable.mjs '/absolute/new/Cyrene Web CentOS7'
```

输出目录必须在源码目录之外且尚不存在。构建需要网络下载 Linux 生产依赖和两套 Chromium。受限网络下可配置 sharp 的 `npm_config_sharp_dist_base_url`、`npm_config_sharp_binary_host` 以及 Playwright 的下载镜像；不能用 Windows 的 `node_modules` 替代。

小内存构建机应串行构建、打包和测试，并设置进程或 cgroup 资源上限。网页静态资源可在内存充足的机器上用相同源码构建后传入；Linux 服务端、原生依赖和运行库仍必须在 Linux 上生成，分别记录来源和哈希。没有 KVM 的 QEMU 使用 CPU 模拟，不适合与构建同时运行。

`BUILD-INFO.json` 记录 Node/glibc、源码版本及打包脚本哈希。使用包含未提交修改的源码快照时，设置 `CYRENE_SOURCE_COMMIT`、`CYRENE_SOURCE_DIFF_SHA256`、`CYRENE_SOURCE_ARCHIVE_SHA256` 保留真实来源。

## 启动与搬迁

```bash
export CYRENE_DATA_DIR="$HOME/.local/share/cyrene-agent"
export CYRENE_WEB_HOST=127.0.0.1
export CYRENE_WEB_PORT=4317
./cyrene-web
```

首次启动会修正包内 ELF 的绝对 interpreter 路径，并用文件锁防止并发准备。目录搬迁后的首次启动会重新准备。安装目录在准备时需要可写，用户数据应保存在独立目录，运行时不要移动安装目录。完成准备后，启动器直接 exec 包内 Node，保留正常的 SIGTERM、子进程、工作线程及 MCP 行为。

CentOS 标准工具 `sh`、coreutils 和 `flock` 必须可用。Git、工作区项目所需的编译器、外部 MCP 服务及模型配置按实际任务安装。远程访问使用 HTTPS 反向代理；首次管理员初始化见包内 README。远程首次配置可使用 SSH 本地端口转发，浏览器访问 127.0.0.1。长期对外提供服务时启用 HTTPS，并保留安全 Cookie。

## 验收边界

在路径含空格的安装目录中，以包内 Node 运行 `scripts/verify/linux-portable.mjs <安装目录>`，验证原生模块、Web/API/WebSocket 登录、SQLite 工作进程、重启持久化和 SIGTERM 正常退出。另行验证两个 Chromium 版本能打开页面并截图。

CentOS 容器只能证明 glibc/用户空间兼容，仍共享构建机内核。发行前还应在 CentOS 7.9 的 3.10 内核虚拟机或目标机器上重复验收，并记录实际内核、CPU、浏览器沙箱参数和结果，不能把容器启动成功写成完整的 3.10 内核验收。

打包器依赖 patchelf 的两次独立修改：先写 RPATH，再写 interpreter。合并成一个调用可能破坏某些 Node ELF 文件。运行库清单和许可位于 `runtime/LIBRARIES.json` 与 `LICENSES/linux-runtime`。
