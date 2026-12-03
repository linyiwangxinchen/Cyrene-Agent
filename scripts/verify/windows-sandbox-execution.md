# Windows 沙箱执行验收

默认命令只调用已安装 SDK 的状态探测，不创建账号、凭证、WFP 规则、临时夹具或 ACL。没有沙箱账号/凭证时返回 `blocked`（退出码 2），不能据此声称真实执行已通过。

```powershell
node scripts/verify/windows-sandbox-execution.mjs
node --test scripts/verify/windows-sandbox-execution.test.mjs
```

## 安装前提（必须单独授权）

当前 SDK 的一次性安装命令如下。验收脚本不调用它，也不自动提权。只有用户明确同意系统安装后才人工执行；安装器会弹出 UAC。

```powershell
node node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js windows-install
```

安装器会创建/配置 `srt-sandbox` 本地隔离账号、`sandbox-runtime-users` 本地组、机器范围的加密凭证与 SDK 状态，以及按隔离账号 SID 生效的 WFP 网络过滤配置。已有安装上再次执行可能轮换隔离账号密码并修复配置，不应当作只读检查。安装不是本验收的一部分，不需要为验收给仓库或用户目录授予权限，也不安装额外常驻服务。隔离账号的凭证及 SDK ACL 记账由 SDK 自身管理，脚本不读取凭证明文。

安装后先重跑默认预检。`networkFilter: cannot-read` 表示当前非管理员进程无法枚举 WFP，不等同于过滤缺失；真正执行之前，SDK 仍须通过本地回环网络的 WFP 行为检查，失败就停止，不能转到 full 模式。

## 明确运行

```powershell
node scripts/verify/windows-sandbox-execution.mjs --run
```

默认位置仍是系统 `%TEMP%`。本机真实试验已经发现：虽然复制的 Node exe 能启动，但加载用户 profile 下的脚本时，Node 对 `AppData` 祖先目录执行 `lstat` 被 SDK 拒绝（EPERM）。此结果不能记为该路径兼容通过，也不应为绕过验收给整个 AppData 追加 ACL。

可显式选择一个已有、绝对路径的专用工作区父目录，例如：

```powershell
node scripts/verify/windows-sandbox-execution.mjs --run --temp-parent D:\00linux
```

参数只改变本次 `mkdtemp` 夹具的位置：父目录与其中已有文件不会被授权或清理。结果通过 `fixtureLocationKind: system-temp | custom-parent` 区分环境，不输出精确父目录；清理失败时仍保留 `retainedFixture` 供人工定位。自定义位置通过不代表默认 AppData 路径下的 Node 已兼容。

本机在工作区父目录的真实试验还确认了另一限制：SRT 的 `allowWrite` 是追加工作区授权，不会自动移除隔离账号通过 Users/Everyone 等获得的外部继承写权限；相邻目录可能仍能写入。因此当前 SDK 不能仅凭 `allowWrite=workspace` 宣称严格目录隔离。脚本将这种外写记入 `failures`、保留首个边界失败的退出码/输出，并继续独立核验运行时 RX、显式运行时写保护、取消、ACL 恢复和会话重建；整体仍返回 failed。不会给相邻目录添加 deny 掩盖此问题。初始化或工作区 exe 本身失败仍立即停止后续用例并清理。

`--run` 只在账号、凭证和 WFP 状态门槛满足后，创建 `%TEMP%/cyrene-sandbox-acceptance-*` 专用临时目录。复制当前 Node 可执行程序及 SDK helper，创建工作区、外部运行时、相邻目录和小型依赖文件。显式 ACL 只作用于这棵临时目录；工作区可写，运行时只读可执行。相邻目录由宿主先写入哨兵文件证明可写，既不为沙箱授权，也不添加额外 deny，避免人为禁写掩盖工作区边界失效。SDK 初始化会启动本地代理、进行本地 WFP 检查并维护自己的会话 ACL 记账，不创建账号、安装网络策略、导入 CA 或调用外部服务。

依次检查：工作区带空格路径的 exe 执行并写入；仅凭隔离账号与工作区授权，绝对路径向相邻目录写入被拒；外部运行时和依赖可读取执行；外部运行时目录写入被拒；Node 夹具再启动一个真实子进程，两个进程分别写心跳，待子进程就绪后取消整棵进程树，确认两份心跳均停止变化；reset 后临时路径 ACL 与原始 SDDL 一致；重新初始化的会话仍可执行。最后再次 reset，显式核对 grant/deny 撤销结果与 SDDL，核验完成才删除临时目录。清理不能确认时返回失败并保留 `retainedFixture`，不得把它记为通过。

`status: passed` 和退出码 0 仅代表这组真实 SDK 临时夹具通过。这里的“重启”是 SDK 会话 reset 后重新初始化，不是系统重启、进程崩溃恢复、Cyrene UI 全链路或所有第三方运行时兼容性。离线测试验证预检不变更系统、缺前提时拒绝执行、临时目录与授权边界，以及普通 Node 夹具确实存在双进程心跳；它不初始化 SDK，也不能替代真实 ACL/WFP/沙箱进程树取消验收。

退出码：0 为预检可继续或真实执行通过（通过 `mode` 区分）；1 为检查/清理失败；2 为缺前提或平台不支持。脚本不输出 SID、凭证、完整 ACL 或模型配置。若安装后希望卸载，须再次明确授权，使用 SDK 自带 `windows-uninstall`，不要手工删除账号或数据库来绕过清理。

ACL 快照使用系统 Windows PowerShell 5，并只给该子进程设置其系统 `Modules` 路径，避免继承 PowerShell 7 的不兼容模块；不修改父进程或用户环境变量。失败结果包含 `stage`。初始准备/快照失败且尚未授予 ACL 时，仅删除本次创建、路径已核验的临时根；删除失败返回 `retainedFixture`。脚本不会扫描或自动删除以前遗留的夹具。

固定夹具命令失败时，`spawnDiagnostic` 保留命令所处阶段、退出码/信号以及 stdout/stderr 各最后 2000 个字符，临时根、SID 和常见凭据形式均脱敏；不输出 SDK argv 或环境变量。SDK 返回的 `env` 已包含宿主环境与代理设置，脚本直接用于 broker；隔离子进程由 SDK 使用独立 profile 与显式 overlay。命令按 SDK 的 `cmd.exe /d /s /c` 包装，宿主始终使用 `shell: false`。
