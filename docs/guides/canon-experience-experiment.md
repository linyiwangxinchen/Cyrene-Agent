# 原著体验实验

本页介绍独立的原著回放。应用里的两个相处设置见[昔涟怎样接着聊](cyrene-continuity.md)，工程细节和合成对话对照见[设计与验证记录](../design/2026-12-13-cyrene-continuity.md)。回放先读取核准的本地原文，再分阶段形成经历与可修订理解。生成档案保持隔离，正式聊天使用经整理的往事、处事倾向和实际私聊线索。

运行环境沿用项目 Node 24 与 pnpm。实验没有外部行动工具，不会发 QQ、微信、帖子或其他消息。

## 输入与档案

- 清单契约见 `src/main/canon-experience/types.ts`。清单需要显式核准的来源、行号、阶段、记忆域、分支与可见性，不能用对白正则直接生成亲历。
- 真实回放需要在对应 seed 中设置 `selfNames`，明确当前当事人在原文里的署名，且名字需出现在该 seed 的可见原文。旧无绑定档案仍可读取，但不能直接冒充已正确代入的真实回放。
- 每份源文件全量核验 SHA-256。源变更、未知引用、未核准内容、跨阶段或未来知识都拒绝；不同编号引用同源重叠行同样检查结局泄漏。
- 实验档案位于指定 `--profile-root` 下的 `canon-experience/<profile>/state.json`。不指向真实用户数据或语料目录；不同试验使用不同 profile。
- 每场先生成开始时的短反应，再揭示原文结果并整理理解。整场成功后原子提交，取消、超时或坏 JSON 不保存半场；重启从完整场景继续。
- 生成理解始终标为 interpretation。倾向是待验证候选；不能从一次反思直接生成官方事实或永久性格。

## 先离线检查清单

在仓库根目录运行，替换本机输入位置。自定义实验使用 `--manifest`。

```powershell
pnpm canon:experience inspect --manifest "<试验清单.json>" --corpus-root "<语料根目录>" --profile-root "<独立试验目录>" --output "<独立报告目录>/inspection.json"
```

此命令核对原文和清单，不调用模型。输出仅能覆盖本实验自己的报告；指向配置、语料、清单、档案或其他既有文件时拒绝覆盖。

## 复现昔涟的旅程

对本次审读版本，可以把所有命令里的 `--manifest "<试验清单.json>"` 换成 `--journey`，并让 `--corpus-root` 只指向 83 页单任务原文所在的资料库。两种清单模式必须二选一。只使用与校验表逐字节一致的 Markdown 文件，缺页、同一内容有两份、单文件大于 8 MiB、累计超过 64 MiB、目录过深均会报错。不要把整个用户目录作为输入。

```powershell
pnpm canon:experience inspect --journey --corpus-root "<单任务资料库>" --profile-root "<独立试验目录>" --profile journey --output "<独立报告目录>/inspection.json"
```

核对报告里的 83 个文档、21 个阶段与 163 个场景。场景索引中的标题和保留标记仅供审读。正文中视角无法拆开的地方不会用混合对白充当第一人称记忆。分支、回忆与当时能知道的结果分开，12 场事先保留的反应另列复核。

## 小批次真实回放

```powershell
pnpm canon:experience replay --live --manifest "<试验清单.json>" --corpus-root "<语料根目录>" --profile-root "<独立试验目录>" --profile pilot --settings "<现有model-settings.json>" --model-profile "<现有模型配置ID>" --max-scenes 1 --max-calls 2 --timeout-ms 90000 --output "<独立报告目录>/replay.json"
```

复用现有配置和正式厂商请求层，包括 GPT Responses 兼容；不修改模型设置。`--model-profile` 不填时用现有默认模型。`--model` 可选择该保存档案清单中的另一型号，同时沿用其模型专属配置；`--responses-client` 可对本次实验显式选择 auto、standard 或 codex。密钥不进入回放档案或报告。每场最多两次模型调用，不自动无限重试，两次物理调用至少间隔三秒。

`--max-output-tokens` 默认 8192，范围 1–32768，两阶段使用同一显式预算；较小额度可能被推理消耗后截断 JSON。短回复和短记忆通过输出契约控制，不靠给推理模型极小额度实现。

临时测试新接口时可用 `--base-url "<HTTPS接口>" --api-key-env "<环境变量名>"`。凭证仅读取指定环境变量，不能直接放在命令参数中；地址不接受内嵌凭证、查询或片段，也不允许非本机明文 HTTP。这些覆盖只作用于本次进程，不写回原配置。不要把环境变量的值写进共享脚本、报告或提交。

`--timeout-ms` 限制单次请求，默认 60000，最大 180000。`replay` 独有的 `--batch-timeout-ms` 限制整批时间，默认继承单次时限，最大 3600000。扩大批次时同时调整 `--max-scenes`、`--max-calls` 和两个时限。返回 limited 表示预算用尽，可使用相同清单、分支与 profile 继续；失败后原有完整场景仍保留。清单、分支、模型、提示策略或输出预算变化时使用新 profile，不覆盖旧档案；旧完整档缺少策略指纹时也不静默补写。

有分支时使用 `--branches '{"choice":"A"}'` 明确选择。缺少必需选择时拒绝执行，不自动挑第一项。

## 离线复核已经完成的场景

```powershell
pnpm canon:experience review --journey --corpus-root "<单任务资料库>" --profile-root "<独立试验目录>" --profile journey --output "<独立报告目录>/review.json"
```

按同一份资料和 profile 生成审读报告。先看当时能看到的输入、最初反应和事后才公开的结果，再检查行为观察的直接依据、重复、例外与变化。保留场的首次反应单列，排除在普通行为汇总和下述对照的召回之外。该步骤不调用模型。

## 对照日常聊天

回放形成至少一场完整经历后，先离线准备全部测试：

```powershell
pnpm canon:experience evaluate --manifest "<试验清单.json>" --corpus-root "<语料根目录>" --profile-root "<独立试验目录>" --profile pilot --max-cases 24 --max-turns 5 --output "<独立报告目录>/prepared.json"
```

24 组、六类合成对话，每组四轮。离线准备不包含模型回答，也不能视为自然度验收。 `--through-scene S094` 可从已完成的档案中选定一个检查点，在该阶段和记忆域内截断，不指定时默认用最后一场。

真实评测加 `--live --settings "<配置文件>"`，可指定 `--model-profile`、`--case`、`--max-cases`、`--max-turns`、`--max-calls`。默认只比较第一组的一轮，四个版本共四次调用。预算不足会在任何调用前拒绝，不只跑完一部分再把结果当完整对照。

| 版本 | 输入差异 |
| --- | --- |
| A | 共同的表达层，关闭额外的生产往事与私聊联想 |
| B | 增加当时可见的相关原文和视角边界 |
| C | 再增加经历理解与保留的未知 |
| D | 再增加少量有依据的行为观察与倾向候选 |

四组均保留完整模式人格和相同的合成恋人关系，未连接真实聊天或工具。这里复用的是生产提示词组装，**不执行生成后的独立语气检查重写**，不能代表该开关开启时的完整运行链路。问题无相关命中时 B/C 可为空，D 也只附少量短候选；不为制造差异硬塞剧情。档案没有倾向候选时 C/D 可以完全相同，回复随机差异不能算人格形成效果。

真实输出会附带 `.blind.json` 盲评文件，版本对应表只在原报告中。先看有没有提前知道剧情、认错主体、把旧危机当现在待办，再比较角色感、自然接话、调情、分歧与正事切换。脚本只记录结构和用量，不自动宣告某组更像昔涟。

这组回放专门比较原著证据、生成解释和行为观察。系统会结合短期追问、换题信号和视角边界筛选材料，仍可能漏掉隐喻或新的说法。想比较应用当前版本开关相处提示的差异，使用 `pnpm study:cyrene --suite everyday --compare --judge` 先做离线预检。两种比较的基线和目标不同。

## 开发检查

```powershell
pnpm exec vitest run src/main/canon-experience
node --test scripts/verify/canon-experience.test.mjs
pnpm run check:canon-experience
pnpm run check:main
pnpm run check:server
```

本地原著、阅读记录与模型生成结果只保存在实验目录。请勿将这些资料提交到 Git 或放进安装包。运行实验不会自动安装生成结果，也不会改写正式的用户关系。
