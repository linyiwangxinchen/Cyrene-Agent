# 执行可靠性与长期相处完善清单

基线：v1.3.7-9，已有改动继续保留。本轮落实用户确认的七项完善，不把源码验证等同于发布验证或真实模型语义验证。

共同约束：完整 soul、昔涟身份、已确认的恋人关系、昵称音符、调情、有场景依据的动作以及 Chat 工作笔记规则保持有效；不新增每条聊天都调用第二次模型的默认流程。原有 Live2D 资源改动不属于本轮。

- [x] 1. 配置读取失败时停止可选运行时自动授权，明确报告错误，保留坏文件与撤销语义；覆盖损坏、错误版本和读取失败后的重启。
- [x] 2. 分开任务终态与进程清理状态，支持失败后的身份核验和重试；精确回收可确认已结束的私有策略文件，不误删活动或无关文件。
- [x] 3. worktree 启动前检查依赖；提供按依赖清单核验的本地准备方式，明确缺失、不可复用及离线限制；用真实小项目完成修改和测试。
- [x] 4. 分开显示 SRT 与 MXC 的只读状态和诊断；将 MXC exe、许可证、固定版本与哈希纳入最终安装包验收。
- [x] 5. 对齐生产与评测提示组装，增强有界的多轮原话核对；补验真实误解、错误指责、长回复回指、倾听和严格 JSON。
- [x] 6. 增加长对话的内容与节奏评审，减少整段套路重复；允许持续使用角色特色，不以昵称或音符次数判断质量。
- [x] 7. 长期有效偏好与滚动历史分开保留，并维持来源撤回；工作经验增加近期失败降权与重新验证，避免历史成功掩盖失效。
- [x] 汇总相关回归、四端类型检查、真实 Windows 验收与真实模型结果；分别记录失败、未覆盖项和完成项。

## 实施记录

### 1. 授权文件读取失败

`runtime-directory-store.ts` 在 JSON 损坏、版本错误和实际读取错误时返回固定 `settings_unreadable`，不恢复任何可选自动运行时授权。设置页显示错误并停用增删；原文件保留。正常首次启动的 ENOENT 与损坏文件分开处理。

### 2. 清理可以重试

后台任务终态和清理完成分别管理。第一次终止失败后仍保留任务、租约和日志；再次停止时只操作核验过创建时间的进程。父进程 `exit` 但后代仍持有标准输出、尚未 `close` 时，也不能重新认领该 PID。

策略文件清理失败后保留精确 release 回调，下次执行、修改运行时目录或修复前重试；只有真正成功才减租约。首次 worktree 使用时检查专用策略目录：宿主已死、所有者标记和策略哈希一致、没有活跃 CLI 引用，才移除确切文件；不递归猜删陌生目录。

### 3. 依赖预检与本地副本

`worktree-dependencies.ts` 对仓库根到当前工作目录的 Node 项目核对清单、锁文件及包管理配置摘要。在相同版本且有本地依赖时物理复制，避免硬链接共享写入；pnpm 内部链接重定位到副本，`.bin` 文本启动器内的绝对 `NODE_PATH` 一并重定向。副本保存清单摘要，后续清单变化会报告阻塞，不覆盖原依赖或执行安装钩子。

明确边界：自动复制上限为 30000 项、256 MiB；外部 workspace 链接、清单变化、缺少依赖及不可移植的 Python 虚拟环境会报告待准备。当前 Cyrene 主目录依赖实际约 2091 MiB、164698 项，超过自动复制预算，**没有声称它已获得完整依赖副本**。较大项目应由主任务另行准备离线依赖；预检提示禁止反复安装、联网重试或把未运行的测试说成通过。

真实小项目走生产 `createTaskWorktreeManager` 和 MXC，完成修改 → 测试 → `.cmd` 启动器 → 变更保留，主目录源码与依赖内容不变。报告：`artifacts/verification/worktree-dependencies-real.json`，6 个检查通过，进程及临时夹具已清理。

### 4. 独立状态与发行资源验收

设置页分别查询 SRT 和 MXC。MXC 只执行 `--probe`，使用生产能力检查规则和固定诊断码，不安装账户、不触发 UAC。Web 不暴露本机探测 API。

`installer-artifacts.mjs` 已调用 `mxc-helper.mjs`：核验官方固定版本、manifest、exe 和 LICENSE 的独立 SHA-256，修改相邻 manifest 不能让篡改的 exe 通过。当前开发资源验证通过，签名为 Microsoft Corporation 且 Valid；本轮没有重打或发布完整安装器。

### 5–6. 对话证据与长对话

生产 `build-options` 和评测共用 `conversation-expression-core.ts`；评测再走真实 Harness 工作笔记及消息组装。保留完整模式人格、渠道规则、语感示例和当前关系，默认不增加第二次模型请求。

最近最多 64 条消息、12 个已完成可见轮次用于原话核对，排除内部消息及工具调用。长文保留带字符位置的节选并标明不完整，不能用“节选中没有”断言从未说过。连续对话看具体内容和回应顺序，不按昵称、音符或「人家」次数扣分。

### 7. 有来源的长期学习

当前偏好来源与最近 1000 条审计反馈分开；本会话和共享视图分别保留最多 256 个主题/场景组，每组最多 3 条结构化来源，不保存无限原话。显式恢复默认也保留证据；待确认状态单独标记，压缩不能把不连续的反馈变成已确认。删除记录、编辑/保留轮次、忘记会话、撤销偏好及清空历史同步处理来源；旧文件首次从现有历史迁移。

工作方法按同项目、方法、验证器、环境和产物类型计数。一次新的失败立即暂停该经验，之后两次新的验证成功才恢复；历史大量成功不能抵消近期失败。

## 可复现验证

```powershell
node node_modules/vitest/vitest.mjs run src/main/orchestrator/worktree-dependencies.test.ts src/main/orchestrator/task-worktree.test.ts src/main/orchestrator/task-runtime-worktree.test.ts --maxWorkers=4
node --test scripts/verify/companion-multiturn-evaluation.test.mjs scripts/verify/mxc-helper.test.mjs scripts/verify/windows-worktree-shell.test.mjs scripts/packaging/prepare-mxc.test.mjs
node scripts/verify/windows-worktree-shell.mjs --run --temp-parent D:\00linux
node scripts/verify/worktree-dependencies.mjs --run
node scripts/verify/mxc-helper.mjs resources/bin/mxc
node node_modules/typescript/bin/tsc -p tsconfig.main.json --noEmit
node node_modules/typescript/bin/tsc -p tsconfig.preload.json --noEmit
node node_modules/typescript/bin/tsc -p tsconfig.server.json --noEmit
node node_modules/typescript/bin/tsc -p tsconfig.renderer.json
```

真实 MXC 14/14 通过，策略清理和夹具清理均成功，报告为 `artifacts/verification/windows-worktree-shell-mxc.json`。Git Bash/MSYS 仍是明确不支持的组合，CMD 和原生程序已实测。崩溃恢复为故障模拟及精确文件恢复测试，未宣称做了真实杀死桌面应用的破坏性验收。

综合回归 **34 文件、771/771 项通过**，报告 `artifacts/verification/reliability-final-tests.json`。初次扩大并发运行时，真实 Git 集成测试触及原有 5 秒时限；为该测试组设置 20 秒上限、保留全部行为断言后，以 `--maxWorkers=4` 重跑通过。其他测试没有提高时限。

脚本回归 **38/38 通过**，输出 `artifacts/verification/reliability-script-tests.txt`。最终 main/preload/server/renderer 四端 TypeScript 检查均通过；按 Windows CRLF 规则的 `git diff --check` 通过。

真实模型 **7 场景、23 轮**完成（主评测 21 轮，微信补验 2 轮），调用失败 0、重试 0，结构检查全部通过；逐轮语义核对未发现本次目标场景失败。十轮日常聊天保留恋人关系、调情、昵称、音符、场景动作，并能在倾听、纠正和晚安时改变节奏。微信「记好了哦」实际回复为「记住啦，小橘♪」。评审见 [原话核对与多轮接话验收](2026-12-03-companion-correction-and-continuity-evaluation.md)。这是有限合成场景的实测，不替代长期真实相处或所有模型的效果验证。

本轮没有提交、推送 GitHub、升级版本号或生成新的完整 Windows 安装器；已有未提交内容和 Live2D 模型修改保留。
