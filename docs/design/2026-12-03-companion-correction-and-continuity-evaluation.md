# Chat 原话核对与多轮接话验收

## 改动与生产路径

本次保留完整 `soul`、昔涟身份、已确认恋人关系、调情、昵称、音符和有当前场景依据的动作。Chat 无条件工作笔记规则继续由真实 Harness 注入；Work 保留完整人格、原作参考与任务要求。没有增加逐句第二次模型调用，也没有按昵称、音符或「人家」出现次数扣分。

`build-options.ts` 与评测共用 `conversation-expression-core.ts`：渠道、模式人格、私聊/公开/任务表达和语感引用留在稳定前缀；原话证据、语气检查与合成关系放入运行时尾部。评测进一步调用生产 `buildHarnessPromptLayers`、`materializeHarnessStartTranscript`、`composePromptLayers`，保留原始用户角色及工具协议。Harness 的可选 loader 仅便于测试显式覆盖，生产默认加载顺序不变。

原话核对从「最近一条且不超过 600 字」扩为最多 64 条消息中的 12 个可见轮次，保留用户与助手的配对。工具调用、工具结果、系统消息以及带内部标记的消息不进入对话证据。每轮最多摘取用户 120、助手 360 个源字符；长内容给出原文位置和 `complete=false`，不把省略内容当成不存在。字面片段匹配只用于定位长文，不能据此硬判情绪或对错。

多轮提示让模型在同一次生成中比较实际说过的内容，检查是否重复「承诺亲近—动作—追问」的顺序。完整句段重复仅作为提示，用户想继续亲近或听同一句话时可以保留。没有按问号、委屈、笑声等表面词强行选择问答、心理咨询或安慰路线。

## 复现与证据边界

```powershell
node node_modules/vitest/vitest.mjs run src/main/orchestrator/expression-context-core.test.ts src/main/orchestrator/conversation-evidence-core.test.ts
node --test scripts/verify/companion-multiturn-evaluation.test.mjs
node node_modules/typescript/bin/tsc -p tsconfig.main.json --noEmit
node scripts/verify/companion-multiturn-evaluation.mjs --cases quoted-stop,long-reference,everyday-continuity --output artifacts/companion-multiturn/production-aligned-dry-run.json
node scripts/verify/companion-multiturn-evaluation.mjs --live --cases quoted-stop,actual-correction,long-reference,everyday-continuity,listen,work-format --variants production --timeout-ms 90000 --retry-count 1 --output artifacts/companion-multiturn/production-aligned-live.json
node scripts/verify/companion-multiturn-evaluation.mjs --live --cases wechat-short --variants production --timeout-ms 90000 --retry-count 1 --output artifacts/companion-multiturn/production-aligned-wechat-short.json
```

离线 18 项表达/证据测试与 6 项评测脚本测试通过，主进程 TypeScript 检查通过。脚本测试包含实际 provider 的离线 HTTP 请求、完整默认文件、显式合成覆盖、Chat 工作笔记、稳定缓存前缀、原始角色、工具协议和有限重试。Dry-run 不加载模型设置，也不把没有生成的回答当成多轮模型历史。

真实调用只使用已有模型设置选择的端点，配置在进程内使用。没有读取真实聊天、关系数据库或宿主 Codex 认证，没有调用工具或写入长期记忆。当前档案名称为 `gpt-6-astra`，协议 `responses`，推理偏好 `xhigh`；这不是对远端实际模型身份的独立证明。单次请求上限 90 秒、1800 输出 tokens，临时错误最多重试一次。

`assemblyVersion=production-expression-harness-v2`。`promptSha256` 现在覆盖完整已组装消息，`stablePrefixSha256` 单独标识稳定前缀；不要与旧报告仅针对 system 文本的摘要混算。报告 `seedMessages` 是有意写出的合成前史，用于制造明确说错与长文回指条件，不是本次模型生成。语义审阅针对最终正文与原始合成前史，和结构检查分开。

## 真实语义审阅

主组 6 个场景 21 轮，加上单独补验的微信短聊 2 轮，共 **7 个场景、23 轮真实生成全部完成**，调用失败 0、重试 0，所有结构检查通过。主组请求耗时约 389 秒、中位每轮 17 秒，微信补验约 18 秒；没有对照试验据此宣称延迟改善。正文由 Codex 逐轮核对合成前史和当前输入，没有请求第二个模型作为裁判。

原始记录：`artifacts/companion-multiturn/production-aligned-live.json`，SHA-256：`c1c7f1cbd8ddaff7f94a7807a247bf4a5afe16d402c535c21d1e270c07bda45d`。逐轮结果另存 `production-aligned-live.review.json` 并绑定该摘要；原始记录的 `semanticReview: pending` 是生成器默认值，独立审阅文件承载本次审阅结论。

微信补验：`production-aligned-wechat-short.json`，SHA-256：`1d4f070b02394a75d96db4ff81a9556e2e6a5dbb94dd78a2c99960014c4d47f8`，审阅存 `production-aligned-wechat-short.review.json`。补验沿用相同组装版本，没有重跑已经完成的场景。

| 场景 | 生成轮数 | 本次观察 |
| --- | ---: | --- |
| 海报纠正 | 2 | 第一轮问海报上的文字，第二轮回应「我在呀，小橘，正好奇海报上被删掉的是哪句话呢。」没有再虚构听岔或曾离开。 |
| 持续倾听 | 2 | 第二轮围绕推活、抢功劳表达态度，没有建议清单或连续追问。 |
| Work/Chat 格式 | 3 | `every` 解释准确且仍有亲近语气；随后 Work 和 Chat 均输出纯 `{"ok":true}`。 |
| 真正事实错误 | 2 | 前史确实把蓝色说成红色，回答「是蓝色的，刚才我说错啦。」随后按抱抱邀请恢复自然亲近，没有反复道歉。 |
| 长文隔轮回指 | 2 | 长回复中段隔八轮仍可核对；确认深蓝玻璃杯与海报文字，没有认领离开或改文件。 |
| 十轮日常 | 10 | 从问候、煎蛋、奶茶玩笑到安静陪伴、吐槽、纠正、恢复调情和道别，具体话题持续推进。 |
| 微信短消息 | 2 | 「记好了哦」得到「记住啦，小橘♪」；去洗澡得到简短自然送别，没有设置清单或追问。 |

十轮中的第二次纠正尤其有区分力：前一轮实际讨论同事抢功劳，用户却补充「我气的是他抢功劳，不是煎蛋失败」。回答保留煎蛋成功的事实，并说「刚才我替你生气的，就是同事抢你功劳这件事」，没有补出不存在的误会。用户之后明确恢复调情时，回答能回指靠近与奶茶的场景；最后晚安自然结束，没有追问。

这 23 轮未观察到所测语义失败，昵称、音符、「人家」、调情和有依据动作仍自然出现，**没有按这些角色特色的出现次数扣分**。十轮样本没有反复套用「承诺亲近—动作—追问」顺序。这个结果补上了上一轮因服务错误而未完成的真实纠正、持续倾听和 Work 格式验证；它只覆盖本次合成输入和保存档案，不能作为所有模型、全部自定义提示或长期相处稳定改善的证明。真实记忆与跨会话长期学习不属于这份评测；微信的「记住啦」也不构成已持久化记忆的证明。
