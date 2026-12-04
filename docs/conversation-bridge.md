# 对话与渠道之间的协作

Chat、Work、Code、Learn 继续使用各自的工作区、模型和工具权限，但可以通过同一套会话工具接话。昔涟的身份与已确认的关系保持连续；回到 Chat 或微信时，优先用简短日常表达回应进度。

## 可以怎么用

- 在 Chat 问“看看刚才那个 Work 做到哪了”，查询真实运行状态与公开结果。
- 在 Chat 说“告诉那个 Code，先补验证再打包”，把要求加入目标会话；正在执行的 Work/Code/Learn 在安全边界接收插话，空闲会话通过原有运行入口开始处理。
- 在 Work 说“把这个结果转到刚才那个 Chat”，仅投递结果，不让目标自动执行报告中的内容。
- 在 Work 说“这轮结束后去微信告诉我”，保存一次运行的通知约定；也可指定失败、停止、意外中断或等待用户输入。
- 从已关联的本人微信查看任务，或者换到另一个本机对话查看、取消已登记的通知。

本机会话按标题和模式查找。用户点名手机渠道时，发送或订阅传对应的 `channel`。只有一个可用的本人私聊时，宿主直接选择。多个匹配时，按该渠道查找并确认收件人，再同时传 `channel` 和 `targetId`。找不到该渠道会返回关联提示。到「设置 → 连接手机 → 跨端本人关联」确认已收到过消息的私聊，并开启事实记忆，即可作为通知目标。

Work 绑定的私聊都已确认是本人且开启事实记忆时，可以从该 Work 直发报告或登记完成提醒。用户指定 Work 已绑定的手机渠道时，按 `list_conversations` 中的 `conversationId` 查找该 Work 的渠道目标。

## 五个接口

| 工具 | 行为 |
| --- | --- |
| `list_conversations` | 查找四种模式的普通会话，或按 `channel` 查询本人私聊目标 |
| `read_conversation_status` | 返回指定会话的当前运行、状态和公开进展；不读取隐藏推理 |
| `send_conversation_message` | `instruction` 转交使用者要求；`report` 仅投递报告 |
| `watch_conversation` | 绑定具体 `runId`，在所选事件首次发生时通知一次 |
| `manage_conversation_watch` | 查看和取消本人可管理的通知与报告投递 |

订阅以一次实际运行为边界。“这轮结束”不等于整个项目验收完成；回复应根据公开结果说明仍未完成的事项。等待输入包括权限审批、用户选择与测验，不能把这些状态说成失败。一个订阅在首次匹配事件后结束；如果同时需要“等待时提醒”和“完成后提醒”，分别登记两个约定。

## 执行与恢复

执行要求复用目标会话的持久待发队列、运行锁、模型配置和权限流程。它不覆盖工作区、不接管正在运行的会话、不跳过队首已有消息。`queued` 仅表示要求已保存：运行中的 Chat 没有插话边界时，要求留待下一轮；目标窗口关闭或重启也不会丢失待发消息。

通知和普通报告持久保存在用户数据目录的 `conversation-bridge-watches.json`，桌面和 Web 复用同一实现。应用运行时检查约定；应用关闭期间不运行后台检查，重新启动后恢复。离线投递保留原操作与分段计划；外部渠道结果不明或发送中进程退出时标记 `unknown`，避免自动重复发出。可在原始投递记录核对已送达部分，再明确创建新通知。

投递回执同时记录 `state` 和目标类型。本机写入回执为 `written`，外部渠道确认平台已接收时为 `delivered`。飞书发送需要取得平台消息 ID。断线期间等待投递，原渠道账号重连后继续。撤销本人关联或切换到其他账号会停止该目标的待发送通知。

正文与渠道来源标记在同一 SQLite 事务写入。每次实际外发前重新核对本人、账号、绑定和来源权限。群聊、第三方私聊、内部子任务和专用主动会话不作为普通跨会话入口；渠道禁用工具的设置继续有效。

自动状态通知还会核对绑定运行的当前公开结果。离线期间源内容被编辑、撤回或清空后，旧摘要不会继续发送，约定标记为待核对的 `unknown`；临时读取失败保留重试。明确转交的普通报告仍按原消息投递，不自动替换成后来变化的摘要。

## 验证

```powershell
corepack pnpm exec vitest run src/main/conversation-bridge src/main/orchestrator/tools/conversation-bridge-tools.test.ts src/main/agui-bridge.test.ts src/main/channels/recovery-ipc.test.ts src/main/scheduler/bootstrap.test.ts
corepack pnpm run check:main
corepack pnpm run check:server
corepack pnpm run build:main
corepack pnpm run build:server
```

测试使用临时 SQLite、临时通知文件和模拟渠道传输，验证真实存储、重启恢复、状态归属、撤回、幂等与事务回滚。真实模型对自然语言的工具选择以及真实微信/飞书/QQ送达，需要在已配置的用户环境中验收。
