# Work 项目注册与贴吧手记可靠性

本文保留开发阶段记录，文中的版本与发布状态均指当时。本轮累计改动的统一发布范围与验证进度见 [v1.3.7-12 发布说明](../releases/2026-12-04-v1.3.7-12.md)。

日期：2026-12-04。该开发阶段版本为 1.3.7-11，当时暂停发布。

## Work 新任务选择另一目录

此前项目目录仅在侧栏存储初始化时从会话目录注册。运行中新任务绑定目录 B 后，任务已经保存，但侧栏快照只整理已有项目，直到重启才发现 B。欢迎页选择目录也仅保存在待发送状态，因此首条消息前没有项目条目。

现在读取快照时会发现新的 Work/Code 目录，并保留原有项目、分类、顺序和隐藏标记。欢迎页明确选择目录后，由主进程验证目录并保存项目，立即显示 B；首条消息才创建任务并绑定 B，不修改项目 A。已存在的同目录项目复用，显式选择隐藏目录会恢复该项目。取消、目录无效及保存失败均不创建任务或虚假项目。

Windows 路径比较统一大小写、斜杠与尾分隔符；POSIX 路径保留大小写，嵌套目录独立。桌面 preload 与 shared-core Web 调用白名单同步接通。

同时防止较早启动的刷新或保存响应覆盖新项目：渲染端统一按组织快照 revision 接纳更新，旧请求迟到时不会把刚显示的 B 删回去。

## 贴吧自动手记

确认的代码缺口：选吧原先只有 350 输出 token/15 秒，手记为 850 token/30 秒；两者继承主模型推理设置。宿主只检查有没有文本，没有检查生成是否因输出上限而截断，因此半截 JSON 被当作成功结果交给插件。插件只处理纯 JSON 或完整围栏，对带说明的完整 JSON 直接报格式错误。

宿主增加可选 `responseFormat: "json"`。依据已确认的端点能力选择原生 JSON 或提示约定，保留所选模型的推理设置。空正文、输出截断和拒绝分别提供稳定错误码；完整结构化对象/数组可在没有文本时序列化，思考内容不作为正文。插件停止后，排队任务不会再发出请求，迟到结果不会返回给插件保存。

选吧失败沿用既有本地兴趣选择。手记遇空正文、截断或字段/证据校验失败时最多重做一次，修复始终使用同一份原始楼层，网络、限流和拒绝不会触发格式修复。请求重试统一由主聊天共用的执行器管理，队列不再额外重试限流。

### 请求设置与模型选择

按用户最新要求，贴吧选吧、手记、修复和拟回复不再设置独立的输出 token、请求超时或推理降档。插件文本服务缺省也不再注入 1024 token、8192 token 上限或 120 秒超时限制：输出预算交给主聊天共用的模型能力与上下文检查，请求超时读取主聊天共用的超时设置。JSON 约定只约束结果格式，不改模型推理强度。

巡游设置默认「跟随主模型」，每次调用读取当前全局默认模型设置；也可选择现有模型档案，保存后重启仍生效。档案只向插件暴露名称、模型、ID 和默认状态，凭据仍由宿主读取。选吧、手记和拟回复使用同一选择；档案删除后明确提示重新选择，不悄悄回退到其他模型。全局模型配置不被插件改写。旧宿主已有的 `listProfiles` 不代表 `generateText` 支持选档案，因此另以 `supportsModelProfileSelection` 明确声明能力，不支持时仅提供跟随主模型。

兼容其他插件显式传入 `maxTokens` 或 `timeoutMs`，但贴吧不传这些覆盖值。整体巡游没有另加 180 秒时钟；停止插件会取消排队和运行中的请求。手记字段与证据校验、最多一次格式修复及拟回复的正文长度约束保持原有用途，均不作为模型生成 token 额度。

宿主还沿用主聊天的 `modelRequestMaxRetries`、空闲超时和 Retry-After 处理；流式与非流式响应活动均传给共用执行器，持续接收内容时续期空闲时钟。SDK 请求硬超时仍取主聊天设置，不用空闲超时替代；队列与 SDK 不叠加第二套请求重试。截断及仅思考无正文等输出错误交回插件的有限格式修复，避免同一个完整但不可用的响应被当作网络错误重复请求。

解析允许说明文字或围栏包住一个完整 JSON 容器，不补全残缺 JSON，不在多个对象之间猜选。手记和学到的表达继续核对逐字原句及出处；失败保留已读原文供重试，自动巡游不发布回复。

## 验证

覆盖实际 React 新任务流程、主进程目录校验、项目重启恢复、隐藏/复用/排序、磁盘保存失败，以及插件宿主的三种协议、取消、输出耗尽和网络错误。跨模块测试实际运行 `backgroundTick → pluginGenerateText → LlmClient → SDK`，模拟 Responses 截断终态，验证一次修复后完整保存、连续失败有界停止、重启保留原文。

前轮结果：13 个 Vitest 文件共 168 项通过，贴吧插件 Node 测试 57 项通过；main / preload / renderer / server 四项类型检查及插件 SDK 构建、Schema 和包校验通过。迟到刷新和保存响应的两项组件用例已包含在汇总中。日志为 `.build-temp/work-tieba-final-regression.log`、`.build-temp/tieba-plugin-final.log`。

本轮模型设置统一：9 个 Vitest 文件 125 项、贴吧 Node 测试 68 项全部通过；main / preload / renderer / server 四项类型检查和 `check:plugin-sdk` 通过。覆盖默认模型变化、显式档案、删除档案、真实面板选择与重启恢复、旧宿主能力识别，以及本地 HTTP 三协议、重试次数、Retry-After、输出预算和推理参数。跨模块回归对比了插件与常规 LlmClient 的实际请求预算及推理字段。日志为 `.build-temp/tieba-model-settings-regression.log`、`.build-temp/tieba-model-settings-node.log` 及同名前缀的 renderer / preload / server 类型日志。

复查同时修复了保存的两个时序问题：停用插件后不再写入迟到的设置；模型列表刷新较慢时，点击保存立即锁定控件，旧保存回包不会覆盖用户在等待期间误改的选择。两种情况均有真实插件或面板 DOM 回归。现有 Live2D 资源哈希保持不变。

```powershell
corepack pnpm exec vitest run src/main/chats/sidebar-organization-store.test.ts src/main/chats/chats-ipc.test.ts src/shared/sidebar-organization.test.ts src/renderer/react/features/chat/pages/ChatPage.submission.test.tsx src/main/plugin-llm.test.ts src/main/plugin-llm.http.test.ts src/main/plugin-llm.tieba.test.ts
corepack pnpm exec vitest run src/main/plugin-llm.test.ts src/main/plugin-llm.http.test.ts src/main/plugin-llm.tieba.test.ts src/main/services/llm/llm-client.test.ts src/main/llm-queue.test.ts src/plugins/context.test.ts src/main/plugin-host/host-services.test.ts src/main/orchestrator/vendors/model-retry-runner.test.ts src/main/orchestrator/vendors/model-retry-policy.test.ts
node --test extensions/tieba-garden/test/*.test.mjs
corepack pnpm check:main
corepack pnpm check:preload
corepack pnpm check:renderer
corepack pnpm check:server
corepack pnpm check:plugin-sdk
```

该开发阶段未调用外部模型或真实贴吧进行在线验收，没有发帖，没有修改个人数据或安装目录。测试覆盖上述故障条件，不能保证第三方服务不再返回限流、拒绝或其他服务错误。当时修改仅在源码中，尚未提交、推送或打包。
