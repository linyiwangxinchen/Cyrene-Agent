# Vector 巩固与短会话恢复验证

日期：2026-12-03。对应长对话规划 T3、T4 和 T8 的 Vector 部分。

## 已实现行为

- L2 的 `sourceLocators` 保存精确的 conversationId/messageId 对。存在该字段时不退回旧单会话数组；格式不完整时不能把剩余部分当成完整依据。
- 压缩开始前、模型返回后、向量返回后和原子发布前，重新验证 owner 来源、当前 CTA 原文、父记忆内容/状态及模式代次。来源失效后不归档原记录。
- 摘要先以 `consolidationPending` 草稿保存。同步返回明确成功后，在一次 memory.json 原子替换内发布摘要并归档父记录。召回和 Obsidian 导出都忽略草稿。重启后的下次巩固清理中断草稿及其可定位向量；已发布结果不会重复压缩。
- Reflection 仅看有效画像与有界的用户原话。每项改写选择宿主给定的证据编号并提交逐字引文；原值不变时不写回，手工管理字段不自动覆盖。更新前再次核对来源及原字段快照。
- Resolver 保留各会话独立来源及父记录关系，使既有遗忘级联能覆盖派生结果。旧摘要/Resolver 只在完整父图仍在时恢复来源；无法核对的历史不伪造来源。
- 跨日期归纳不能凭其中一个匹配日期整体冒充当天内容。非日期检索仍可召回完整归纳。
- Vector 的 1–5 轮在两分钟空闲或启动恢复时处理。每次恢复最多四个会话，每个队列任务最多六个新轮次及两个已处理上下文；保留现有后台串行队列及限流的一次重试。
- 最终失败后冷却五分钟，最多再自动补偿一次。持续失败保留持久 pending，等待新完成轮次、重启或重新启用；新消息不绕过当前冷却。关闭/退出清除定时器并让旧代次失效，不在退出时额外调用模型。

## 验证证据

执行命令：

```powershell
node node_modules/vitest/vitest.mjs run src/main/memory src/main/storage/conversation-memory-repository.test.ts src/main/storage/conversation-companion-sources.test.ts --reporter=dot
node node_modules/typescript/bin/tsc -p tsconfig.main.json --noEmit
node node_modules/vitest/vitest.mjs run src/main/memory/obsidian-exporter.test.ts --reporter=dot
```

前两项在本包收尾时分别为 38 文件、290 项通过，以及主进程类型检查通过。随后补充 Obsidian 草稿导出回归，该文件 10 项通过。最终集成总数以主任务的汇总运行结果为准。

`memory-consolidation.integration.test.ts` 使用真实临时 CTA SQLite 和 memory.json，覆盖跨会话压缩、实际 `readMemoryEpisodes` 召回、删除/编辑/撤回、重启、模型和 embedding 迟到、模式切换、原子落盘失败、草稿恢复、Reflection 画像来源及 owner 改写、Resolver 来源和级联，以及跨日期边界。

`memory-scheduler.test.ts` 使用真实临时 SQLite 与假时钟，覆盖单轮空闲、1/5 轮重启、11 个会话分三次恢复、连续短消息合并、失败冷却与停止自动重试、关闭/删除/退出及迟到写入。

`obsidian-exporter.test.ts` 验证未同步草稿和已同步但未发布草稿均不产生 Markdown/manifest 项，正式发布后才可见。

## 验证范围

这些检查使用合成来源和可控模型/向量返回，验证持久化、来源权限、调用边界、失败补偿和实际召回内容。没有读取真实聊天数据库或凭据，没有调用真实模型。引文匹配证明来源确实存在，不能单独证明模型归纳在语义上完全正确；长程真实模型抽查由主任务 T7 单独记录。

CTA 与 JSON 存储不共享单个数据库事务。提交前校验与召回时重新核验共同阻止撤回内容进入后续请求；外部向量删除失败时仍依靠本地来源/状态过滤，不声称外部索引已被物理清空。旧历史缺少完整父图时继续保持不可确认。
