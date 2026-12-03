# Windows worktree Shell：执行后端与实测边界

2026-12-02 在已配置专用沙箱账号的 Windows 上，用专用临时夹具实测 SDK。工作区内带空格路径的 exe 执行成功；同一进程用绝对路径写入**未授权的相邻目录也成功**。记录见 [windows-sandbox-real.json](../../artifacts/verification/windows-sandbox-real.json)：

```json
{
  "stage": "sibling_write_boundary",
  "status": "failed",
  "checks": ["workspace_executable_and_space_paths"],
  "spawnDiagnostic": { "exitCode": 0, "stdoutTail": "WRITE_OK\n" },
  "cleanupVerified": true,
  "fixtureRemoved": true
}
```

这验证了程序可运行，也证伪了“配置 `allowWrite: [workspace]` 就保证所有其他路径不可写”。失败的边界验收不能记作通过。试验的追加 ACL 已清理，夹具已删除。

## 原因与不能采用的补丁

当前 `@anthropic-ai/sandbox-runtime` Windows 后端使用专用账号、受限 token 和 job object，并给目标目录追加该账号的 ACL。其 `srt-win exec --help` 说明受限 token 使用 LUA、管理员组 deny-only、Medium IL，并移除除 SeChangeNotify 外的特权；没有对普通 Users/Everyone 既有文件权限建立按 `writeRoot` 的全局白名单。CLI 只有额外 deny-read/deny-write 参数，没有严格 writeRoot 参数。

SDK 的 `rankWindowsFsAccess` 明确规定 `denyWrite` 优先：在被拒绝的父目录下声明 `allowWrite`，该声明会降为读/执行授权。因此“拒绝主仓库父目录、再允许 worktree”不能作为当前 SDK 的可靠例外方案。只探测一个相邻路径也不能证明所有其他目录不可写。禁止以整盘 ACL 改写、命令字符串黑名单或一次成功探测代替真正的执行边界。

## 当前产品行为

- 可写 worktree 子任务使用 Microsoft MXC 原生 ProcessContainer。显式 RW 只授予可信 `ToolContext.writeRoot`，支持 CMD 调用目录内 exe、脚本和已授权的外部运行时。父任务 full 或 `allow_all` 不会让子任务直跑；前台、后台走同一准备入口。
- 全局 `read-only` / `project-read-only` 或 `context.readOnly` 禁止可写子任务 Shell。工具入口及后端均检查，准备期间权限改变则释放策略并拒绝派发。
- 启动前探测当前 Windows 的 BaseContainer、祖先枚举和所需 UI 限制能力；要求 `needsDaclAugmentation=false`。不支持时返回固定诊断，不降级到 SRT、不自动提升、不修改宿主 ACL。
- 工作区与 cwd 必须是本地、真实、合法目录，cwd 位于 writeRoot 内。拒绝盘根、系统目录及整个用户配置目录作为可写工作区。这里只核验授权根与祖先，不遍历并封锁正常 `node_modules` 全树。
- Windows 与明确识别/添加的运行时目录为 RO/RX。支持 Program Files 下的具体 Node/Python/Git 安装目录，不把整个 Program Files 或 PATH 中任意目录变成授权。
- 真实 linked worktree 的 common/private Git 元数据由宿主创建/复用 worktree 时解析并核验，再传入只读策略。不会随子任务可修改的 `.git` 文件重新扩大授权。`GIT_OPTIONAL_LOCKS=0` 允许查询状态时不刷新外部 index；`git add/commit` 需要修改外部元数据，由主任务审阅后处理。
- 子进程环境只传入运行所需字段；临时文件、HOME 和缓存定位工作区，不继承宿主 API 密钥。网络入站、出站及宿主 loopback 默认拒绝。允许 Win32k 初始化，UI 对象限制在容器中，关闭剪贴板、输入注入和系统设置修改。
- 短策略用 base64 参数，超长策略写入工作负载显式授权范围之外的宿主私有随机目录。策略文件在进程树结束后清理；准备失败立即清理。取消不能以“父进程关闭”替代完整终止，taskkill 失败或超时会保留租约并返回明确诊断。
- 运行时设置在任一 SRT/MXC 命令仍持有租约时拒绝修改，避免界面显示已撤销而进程继续使用旧策略。撤销影响后续准备，不改写其他 Windows 既有权限。

普通主任务保留既有路由：full 直接执行，受限档位仍走 SRT。两种后端不共享工作区会话，也不把 SRT 的安装状态当作 MXC 前提。`CYRENE_SRT=0` 仅关闭 SRT，不解除 worktree 容器要求。Linux/macOS 的受限 worktree Shell 尚未接入对应后端。

## 兼容性与权限含义

MXC 版本固定为 `@microsoft/mxc-sdk@1.1.0`，JSON schema 使用 `1.0.0`，只打包官方 `wxc-exec.exe`、MIT 许可证及哈希清单。下载时校验固定 npm SRI、包身份、x64 PE 和输出 SHA-256；不加载实验 C# 启动器。运行器 SHA-256：

```text
6d466c6b0109bab4bcace6738e11f886d801ea977346db49707488fcbd3afc8a
```

以运行时能力探测决定可用性，不仅根据 Windows 名称判断。[Microsoft 支持表](https://github.com/microsoft/mxc/blob/v1.1.0/docs/backends/process-container/os-version-support.md)列出了各版本所需系统更新；本机真实验收为 Windows 25H2 26200.9974、交互会话。

当前 Git Bash/MSYS 无法在这个后端初始化，实测为 `NtCreateDirectoryObject(\\BaseNamedObjects\\msys-...)` 返回 `0xC0000022`，随后 `STATUS_DLL_INIT_FAILED`。与 [Microsoft issue #1061](https://github.com/microsoft/mxc/issues/1061) 一致。生产入口明确返回 `worktree_shell_unsupported`，引导将命令改写为 CMD 或原生 Node；不自动把 Bash 脚本当 CMD 执行，也不扩大全局对象权限。原始失败证据保存在 [Bash 兼容性报告](../../artifacts/verification/windows-worktree-shell-mxc-bash-incompatible.json)。

显式写授权只包含 worktree，但这**不等于所有外部对象都被绝对拒绝**。[Microsoft 文件系统说明](https://github.com/microsoft/mxc/blob/v1.1.0/docs/backends/process-container/filesystem.md)明确指出 `ALL_APPLICATION_PACKAGES` 的适用 ACL 可独立提供访问；Windows 容器自身也有配置资源。撤销运行时目录只能撤回本应用的显式授权。实测普通用户可写的相邻目录被拦截，不能据此声称完成整个系统的隔离证明。

junction、硬链接、受保护 ACL 专项夹具未执行：自动审批拒绝该专项操作，原因只有 `blocked by policy`。系统服务代理启动、操作系统重启及其他 Windows 构建也未被本次验收覆盖。

## 复现与验收

在仓库根目录执行（Node 24，项目 pnpm 10.33.0）：

```powershell
node scripts/packaging/prepare-mxc.mjs
# 只读探测，不运行测试负载、不安装账号、不改 ACL。
node scripts/verify/windows-worktree-shell.mjs
# 新建普通临时夹具，验证生产 prepareWorktreeShell 与最终打包 exe。
node scripts/verify/windows-worktree-shell.mjs --run --temp-parent D:\00linux
node --test scripts/packaging/prepare-mxc.test.mjs scripts/verify/windows-worktree-shell.test.mjs
```

最终实测报告：[windows-worktree-shell-mxc.json](../../artifacts/verification/windows-worktree-shell-mxc.json)，14 项通过，夹具与策略清理确认成功。检查包含工作区带空格 exe/脚本、外部运行时读取与禁写、相邻目录绝对路径禁写、普通子孙进程权限继承、真实 Git worktree、宿主 loopback 禁止、长策略清理，以及取消后的 PID/心跳停止。另用合成宿主环境变量确认容器不继承该变量，HOME/TEMP/TMP 均在工作区内；未读取真实凭据。Bash 兼容性单独标记为 unsupported，不计为 Bash 执行通过。只有完整退出与夹具清理均确认后，脚本才删除本次夹具；不处理历史临时目录。

单元与集成报告：[worktree-shell-tests.json](../../artifacts/verification/worktree-shell-tests.json)，10 文件、296 项通过；打包/验收脚本及 builder 配置 29 项通过，main/preload/renderer/server 类型检查通过。主任务 SRT 的原始失败报告仍保留，不能用新的 MXC 结果改写其历史结论。
