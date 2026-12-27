# 更新日志

Cyrene-Agent 的版本变更记录。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
提交信息遵循 `type(scope): 描述`，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

> 本文件由 `pnpm run release` 生成，请勿手工编辑；需要调整措辞请改写对应的提交信息。

## [2.0.8](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v2.0.7...v2.0.8) (2026-12-27)

### 新增

* **工作台:** 接入昔涟双模桌面操控与生活记忆管理 ([a88fd8a](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/a88fd8a9fb7c7811b2afb8881d4b5bbaf765afbb))

## [2.0.7](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v2.0.6...v2.0.7) (2026-12-26)

### 新增

* **表达学习:** 结合讨论语境改进阅读手记和主动分享 ([197e3fe](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/197e3fe99b46d043ef583bf785068462c912fa7a))
* **独处生活:** 让经历与遗憾影响昔涟的取舍和未来安排 ([cd961b5](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/cd961b57ec582ecdbed58a152d1695a89861361b))
* **对话与执行:** 跨轮次保留对话焦点和任务检查记录 ([4008526](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/400852609a5d5b9cc973b4336635c2734ef6dcc3))
* **工作区:** 统一深浅主题、网页登录和设置导航 ([c40006d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/c40006dc049ef6254e69f231352e2a643f54d1da))
* **执行记录:** 用时间线展示调用结果与审批进度 ([0fda346](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/0fda34642fce085614cb04f4b4c51a85da5bed14))

### 修复

* **局域网:** 依据实际连接结果恢复网页会话 ([46f0953](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/46f09532320ba6c45a00f1dccd52c52aeb4b2985))

### 性能

* **工作区:** 按需加载语言包、图表和文件预览 ([a7a9af4](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/a7a9af4d99f49303d1a824645df89ce66c0c6fe4))
* **静态资源:** 为网页提供协商压缩与轻量图片 ([b0f1b34](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/b0f1b34365d00fd37b665d29f9d4941beba7e6e2))
* **首次使用:** 为欢迎页加载轻量插画 ([2e15bda](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/2e15bdae375ab04e01a1763b4803356796b39d3e))

## [2.0.6](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v2.0.5...v2.0.6) (2026-12-24)

### 新增

* **视频:** 分开记录字幕依据和私聊分享时的感受 ([89275cf](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/89275cf3663f83e8fa4a08c4b69f21674dd5e500))
* **贴吧:** 对照语境和不同回应学习表达分寸 ([565185d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/565185d62795940f6aee9651c0e0c01a2dd1e4ad))
* **执行进度:** 保存任务结束时的检查状态并在重开会话后展示 ([3fbd985](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/3fbd9856610c3c19c3ab887f7096aa640d979309))

### 修复

* **记忆:** 按用户原话解析追问和话题更正 ([9ca7573](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/9ca7573a6cd14384bc398d15b296567e6b51ab7f))
* **聊天:** 保留用户消息中手动输入的换行 ([241f96b](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/241f96bd9879edff23ae0ea6425735bf64396b9b))
* **任务调度:** 在用户插话后拦住旧计划中尚未派发的操作 ([7e28d80](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/7e28d80a973eba7f498919a4f35fb91a8a39bb58))
* **任务协作:** 定位活动任务并按具体运行订阅跨端通知 ([5147c75](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/5147c75d4e779a3cfe5b3d3d24248fd266936d24))
* **私聊记忆:** 按说话人的更正和话题边界检索历史 ([e82e777](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/e82e7773a744e19352ae9525c1e636de7cd9b1ff))

## [2.0.5](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v2.0.4...v2.0.5) (2026-12-21)

### 修复

* **本地推理:** 修复 Linux 卸载模型后无法重新启用的问题 ([2ece53e](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/2ece53ecae7b67e7ddb7b9ccb958a98f5ab62af2))
* **改图:** 修复微信分条发图和各对话模式编辑时丢失原图的问题 ([aa678ed](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/aa678ed3341f6f1b6e5f8154a9488137a2559223))
* **请求头:** 更新 Codex 桌面端的离线稳定版本 ([5b9860f](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/5b9860fcddbe6a9c7d96ef86cac7f28b8e90551d))
* **渠道:** 避免空文本阻断微信纯图片回复 ([1c89964](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/1c899648de8094b7b0f4a5015c8e72cb4a17e2f8))
* **网络:** 修复桌面端切换系统代理后仍使用旧线路的问题 ([1f57835](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/1f57835f809b054d07cce68ae26bd2a1a352f239))

### 性能

* **本地推理:** 限制向量和重排模型的 CPU 占用并避免阻塞主线程 ([d3cf0da](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d3cf0da68d569186df5e8f27ccd3c4ad97deeb1f))

## [2.0.4](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v2.0.3...v2.0.4) (2026-12-21)

### 修复

* **请求头:** 让 Codex Desktop 请求标识跟随核心与桌面端最新稳定版 ([9f39ee6](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/9f39ee6baf27afae23b3c3165f9c81ec603f92f3))

## [2.0.3](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v2.0.2...v2.0.3) (2026-12-21)

### 新增

* **陪伴:** 让昔涟独处时留下作品并在私聊里分享选定版本 ([8af8db6](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/8af8db6169ad2fb59b28bd643865eb398efe9ef4))

### 修复

* **公式:** 防止多行公式中的等号被误读为标题 ([c5158a4](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/c5158a44ded02213b3bf1fa942319804b09b08e7))

## [2.0.2](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v2.0.1...v2.0.2) (2026-12-20)

### 新增

* **陪伴:** 让昔涟在共同经历与任务交付中延续相处状态 ([dba6d4a](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/dba6d4af6093281eabe558b8c339006dba542942))

### 修复

* **成图:** 兼容 Codex 请求格式和流式成图结果 ([4853938](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/48539381d80d859b01e6d4a99da55390ef8187bf))
* **对话:** 修复粘贴长代码时光标错位和消息内容被裁切的问题 ([d568433](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d56843366c4372b73e6bf51c7e7e913ea3b44973))
* **排版:** 让各级标题中的数学公式随行显示 ([741a710](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/741a710cfec2ec6c108dde5877615ac3e75102b5))

### 性能

* **工作区:** 减少长回答收尾和文件差异预览的重复计算 ([710eccd](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/710eccd8952be3b6bebd63ae070b4128150b2732))

## [2.0.1-1](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v2.0.1...v2.0.1-1) (2026-12-17)

### 修复

* **对话:** 修复粘贴长代码时光标错位和消息内容被裁切的问题 ([d568433](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d56843366c4372b73e6bf51c7e7e913ea3b44973))

## [2.0.1](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v2.0.0...v2.0.1) (2026-12-15)

### 修复

* **会话:** 保留历史刷新前当前轮次的服务商错误原文 ([a40a549](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/a40a549245b6d3e94ff689d8ab364cae38eb3f91))

## [2.0.0](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7...v2.0.0) (2026-12-15)

### 新增

* **表达学习:** 从贴吧与视频对话中归纳可迁移的接话习惯 ([817d98d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/817d98d883f73cb46aceaf69d98e81c1b8f8f225))
* **表达学习:** 支持从历史阅读记录补学表达 ([639e6b3](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/639e6b338e67df0fafe23b255c65a303c5a90332))
* **对话学习:** 根据个人反馈调整跨场景接话节奏 ([7da851d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/7da851db15d1e23f485867f763da6b2d8dca67fe))
* **工作区:** 保持后台任务运行并在重返会话时恢复状态 ([a50e626](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/a50e6263a3ffb5cd318bcf758ba4b241b045c4ae))
* **工作区:** 在侧栏预览图片、音视频和表格 ([a9cf7c9](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/a9cf7c997495f3e59e64581bccea5b143ce20223))
* **会话交互:** 完善聊天状态与工作插件协作 ([289df9e](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/289df9e12e91aeb0e07bc8ce9704a840ab490e03))
* **会话交互:** 完善自然聊天与跨模式协作 ([5b37de6](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/5b37de61aca1491a38211d854d6863150a7d8be7))
* **记忆:** 添加魔搭本地模型一键配置 ([5a62ede](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/5a62edea4b50aee3df171308ee35c559029a5aa3))
* **技能:** 支持任务自主检索和按权限安装经校验的技能 ([4164531](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/41645315d06c325fc7d1c6121ccfb9cccde669a9))
* **角色交互:** 完善昔涟的判断接话与经验学习 ([db9ccca](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/db9cccadfea73e9e98c2e33c7b9e46355034559e))
* **模型调用:** 拆分统一的主模型调用和独立的 GPT Image 成图服务 ([3e67188](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/3e671888d4c8a70cef4bb29fba6f2bfe15551faf))
* **模型调用:** 自动跟随 Codex 稳定版并在连接测试与回复中显示服务商错误原文 ([d59d202](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d59d20244c300f6111bcb3433346a2467397ed14))
* **模型兼容:** 引入上游 Astra 和 MiniMax 协议适配 ([e789ece](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/e789ececdb1e2898d38d37b63f7ff921ee2b6334))
* **模型设置:** 自动读取各接口的可用模型并保留手动配置 ([561b15a](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/561b15aaa4a0d8128ae0656dee1a7d6838222a9e))
* **陪伴:** 改善视频分享并增加贴吧随机巡游 ([f72cfef](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/f72cfefb4dc53349b2885eb43f3ec4743f942805))
* **陪伴交互:** 完善角色连续性与跨端互动 ([848bf8a](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/848bf8a6a4b45db84ce92d503f441cdb0323e47e))
* **陪伴:** 完善昔涟的对话连续性 ([d989ff6](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d989ff68e1d4270936514158db6142d8d65cd402))
* **任务表达:** 为工作与代码回复加入昔涟风格 ([3053550](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/3053550097701104e25d70e56eb7e86883d60492))
* **任务引导:** 支持在工作、编程与学习任务中直接插话 ([5360038](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/5360038400e783120ab40a489c22492d3683928a))
* **任务执行:** 根据工具回执跟踪进展并处理重复调用 ([65b8f1e](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/65b8f1e32f0962140216896d0a297f558c121548))
* **设置:** 按用途整理面板并支持搜索直达具体控件 ([aa1564b](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/aa1564b729d424610623da8a1e921da51e7a7b9d))
* **事件记忆:** 结合原话时间和证据强度区分改口与临时例外 ([045f7be](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/045f7be48280a778c5bb7b9bb4274b3a4a83ef04))
* **文件操作:** 支持从回复的文件变更列表右键打开和定位 ([d541d91](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d541d9116cac84c1aa4ad66511d5e48c33149d21))
* **昔涟:** 让原著经历与日常相处延续到后续对话 ([e7ef3bc](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/e7ef3bc24512be2fc77c56458c8526b3fae5398b))
* **相处记忆:** 沿原会话中的称呼和事件回想事情的来龙去脉 ([dbf3341](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/dbf33418f6347295026e58a236aa66a14e32253a))
* **语音合成:** 接入 AI Hobbyist 本地角色语音并支持情感切换 ([d4ddba2](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d4ddba2f1be97990fc215fa738867240009b904b))
* **长期记忆:** 完善可追溯的跨会话回忆 ([826c16d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/826c16da5ca953976bfcb91ffb50f2562558d76a))
* **主动聊天:** 从私聊接续兴趣并在发送前收住客套和催促 ([f581db3](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/f581db3ff223eb0ddde9aaf7b29c2f8622538a45))
* **主动聊天:** 增加聊天停顿后的主动追问 ([87bae14](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/87bae141c7b1f3b8daef883deff79d3255e7e93f))
* **主动陪伴:** 完善主动联系的频率与时间上下文 ([4912eba](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/4912ebaae96fb3a1cc7e575634ed2cf42bfd8f9d))

### 修复

* **办事经验:** 接通文件写入和测试复验的学习证据 ([6a37159](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/6a3715910a23aefbd9a73d030e5d823ddd7ff5a2))
* **飞书:** 修复连接重试状态并显示失败原因 ([24d310d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/24d310d00e53c84fa7b8f8e9848240264d64b3b3))
* **工作区权限:** 恢复受限程序执行档位 ([b13fd20](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/b13fd2055fd0ccf2a4ca37b6197e8e07ba3784cb))
* **工作区执行:** 修复子任务 Shell 与运行时目录授权 ([ac87fab](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/ac87fab389cd70b2e5d64a2e014b6cea5034f2ad))
* **会话运行:** 在断流和临时故障后安全恢复模型与工具调用 ([7ba58bc](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/7ba58bcd0c415ca700788be4ca37f38e78790da8))
* **记忆:** 读取脱敏后的模型错误摘要并限制日志输出 ([78f5acd](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/78f5acd7e54254d1a25c12ae71454cacb5a737a4))
* **记忆:** 恢复自动整理并接入渠道私聊 ([be09d4b](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/be09d4b257cb8ac9e26f917f4d561c9344b3204d))
* **记忆:** 修复向量索引同步与旧会话查阅 ([1329fe6](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/1329fe64c7d3f139e353926466f242f8956bcb7d))
* **技能:** 根据实时权限展示安装选项和执行结果 ([ea4cc5f](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/ea4cc5f932bf2d8559f76ba22501054aec66edeb))
* **跨会话通知:** 修复手机渠道投递与重连回执 ([85ca5fc](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/85ca5fce7c1a9b415ed03cbfab6350eadfbb7bfe))
* **聊天:** 修复主动消息与手机私聊表达 ([ae27e21](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/ae27e216ebec425505a6f338abeac90caafc902e))
* **模型调用:** 按设置重试中断或上游失败的模型响应 ([8811fef](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/8811fef0f21f5cc5f9b980d1dbf06177629f8faa))
* **模型调用:** 隔离异常中的请求和响应并保留流式重试信号 ([d84a4c4](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d84a4c48acf5207fb1193be4e830a8d2422ef8ab))
* **模型调用:** 修复流式中转与客户端兼容配置 ([4561717](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/45617175fda286b572af319098a8644b7c969a9f))
* **模型设置:** 在窄屏完整显示兼容版本并支持复制服务商错误原文 ([765571f](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/765571f7ace4b20d447a071ffb80ada34af01520))
* **模型:** 修复跨模式上下文超限及压缩后续答 ([ac9d34f](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/ac9d34fa9ff0cb650fc76d8287b47291b2d133d0))
* **上下文:** 修复 DeepSeek Messages 压缩响应解析 ([683c7a9](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/683c7a96f00ff9ed09a576f9e417797b9bd40a36))
* **上游同步:** 修复渠道竞态与任务恢复并更新模型兼容 ([76ab593](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/76ab5933a7845d30f0c535a21dec002b2b93fb5d))
* **设置:** 统一响应式标题与记忆图谱导航 ([27c968b](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/27c968b11dda04cdc4dc8898ed3ae74c1b90a495))
* **数据迁移:** 保护冲突备份失败时的原始数据 ([d17968b](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d17968be2d8b0c7ab082084bf1f09991a50ce62e))
* **网页连接:** 恢复断线期间的事件并核对丢失的请求回执 ([998467d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/998467d254dc89bdead834adf484509bffa00fbf))
* **网页聊天:** 让联想接话参考同一私聊的近期对话 ([f372544](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/f372544d3869c78512ac6a12866aadeebd6076fc))
* **文件预览:** 识别二进制变更并展示 Office 文档正文 ([73168b4](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/73168b45e08bde8ffa65be55e08c2440bb05e92d))
* **运行时:** 修复模型响应诊断与沙箱初始化恢复 ([457cf49](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/457cf499fd12417c912c2ffc6b65f91fed6ea9cb))
* **QQ机器人:** 修复凭证保存与官方网关测试 ([cb811c1](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/cb811c129c0a58a3d1c55139514a25408da61485))
* **QQ机器人:** 支持沙箱收发并提示白名单拦截 ([aa1c2a8](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/aa1c2a85b423da6b75efb726f40fb3aa424df4a2))

### 性能

* **聊天记录:** 按页读取持久化消息并校验后台恢复 ([b2b712d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/b2b712d557f2bf7d907e434cc33df040efd1f6bb))

### 构建

* **发行包:** 支持在 Ubuntu 上构建 CentOS 7 便携服务 ([ccf2e72](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/ccf2e72d0c4802d467ead1a65cc7611936237667))
* **模拟器:** 对齐会话核心的严格类型检查 ([109f32d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/109f32dccdd2b3c0429eb17ead52057f608b14df))

## [1.3.7-27](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-26...v1.3.7-27) (2026-12-15)

### 新增

* **工作区:** 保持后台任务运行并在重返会话时恢复状态 ([a50e626](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/a50e6263a3ffb5cd318bcf758ba4b241b045c4ae))
* **文件操作:** 支持从回复的文件变更列表右键打开和定位 ([d541d91](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d541d9116cac84c1aa4ad66511d5e48c33149d21))

### 修复

* **模型调用:** 按设置重试中断或上游失败的模型响应 ([8811fef](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/8811fef0f21f5cc5f9b980d1dbf06177629f8faa))
* **文件预览:** 识别二进制变更并展示 Office 文档正文 ([73168b4](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/73168b45e08bde8ffa65be55e08c2440bb05e92d))

## [1.3.7-26](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-25...v1.3.7-26) (2026-12-14)

### 修复

* **记忆:** 读取脱敏后的模型错误摘要并限制日志输出 ([78f5acd](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/78f5acd7e54254d1a25c12ae71454cacb5a737a4))
* **模型调用:** 隔离异常中的请求和响应并保留流式重试信号 ([d84a4c4](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d84a4c48acf5207fb1193be4e830a8d2422ef8ab))

## [1.3.7-25](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-24...v1.3.7-25) (2026-12-14)

### 修复

* **模型设置:** 在窄屏完整显示兼容版本并支持复制服务商错误原文 ([765571f](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/765571f7ace4b20d447a071ffb80ada34af01520))

## [1.3.7-24](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-23...v1.3.7-24) (2026-12-14)

### 新增

* **模型调用:** 自动跟随 Codex 稳定版并在连接测试与回复中显示服务商错误原文 ([d59d202](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d59d20244c300f6111bcb3433346a2467397ed14))

## [1.3.7-23](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-22...v1.3.7-23) (2026-12-14)

### 新增

* **语音合成:** 接入 AI Hobbyist 本地角色语音并支持情感切换 ([d4ddba2](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/d4ddba2f1be97990fc215fa738867240009b904b))

## [1.3.7-22](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-21...v1.3.7-22) (2026-12-14)

### 新增

* **工作区:** 在侧栏预览图片、音视频和表格 ([a9cf7c9](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/a9cf7c997495f3e59e64581bccea5b143ce20223))
* **任务引导:** 支持在工作、编程与学习任务中直接插话 ([5360038](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/5360038400e783120ab40a489c22492d3683928a))

### 修复

* **会话运行:** 在断流和临时故障后安全恢复模型与工具调用 ([7ba58bc](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/7ba58bcd0c415ca700788be4ca37f38e78790da8))
* **网页连接:** 恢复断线期间的事件并核对丢失的请求回执 ([998467d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/998467d254dc89bdead834adf484509bffa00fbf))

### 构建

* **模拟器:** 对齐会话核心的严格类型检查 ([109f32d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/109f32dccdd2b3c0429eb17ead52057f608b14df))

## [1.3.7-21](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-20...v1.3.7-21) (2026-12-13)

### 新增

* **模型调用:** 拆分统一的主模型调用和独立的 GPT Image 成图服务 ([3e67188](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/3e671888d4c8a70cef4bb29fba6f2bfe15551faf))
* **昔涟:** 让原著经历与日常相处延续到后续对话 ([e7ef3bc](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/e7ef3bc24512be2fc77c56458c8526b3fae5398b))

### 构建

* **发行包:** 支持在 Ubuntu 上构建 CentOS 7 便携服务 ([ccf2e72](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/ccf2e72d0c4802d467ead1a65cc7611936237667))

## [1.3.7-20](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-19...v1.3.7-20) (2026-12-12)

### 修复

* **模型调用:** 修复流式中转与客户端兼容配置 ([4561717](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/45617175fda286b572af319098a8644b7c969a9f))

## [1.3.7-19](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-18...v1.3.7-19) (2026-12-07)

### 新增

* **主动聊天:** 增加聊天停顿后的主动追问 ([87bae14](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/87bae141c7b1f3b8daef883deff79d3255e7e93f))

## [1.3.7-18](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-17...v1.3.7-18) (2026-12-06)

### 新增

* **主动陪伴:** 完善主动联系的频率与时间上下文 ([4912eba](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/4912ebaae96fb3a1cc7e575634ed2cf42bfd8f9d))

## [1.3.7-17](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-16...v1.3.7-17) (2026-12-06)

### 新增

* **表达学习:** 支持从历史阅读记录补学表达 ([639e6b3](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/639e6b338e67df0fafe23b255c65a303c5a90332))

### 修复

* **聊天:** 修复主动消息与手机私聊表达 ([ae27e21](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/ae27e216ebec425505a6f338abeac90caafc902e))

## [1.3.7-16](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-14...v1.3.7-16) (2026-12-05)

### 修复

* **QQ机器人:** 支持沙箱收发并提示白名单拦截 ([aa1c2a8](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/aa1c2a85b423da6b75efb726f40fb3aa424df4a2))

## [1.3.7-14](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-13...v1.3.7-14) (2026-12-04)

### 修复

* **跨会话通知:** 修复手机渠道投递与重连回执 ([85ca5fc](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/85ca5fce7c1a9b415ed03cbfab6350eadfbb7bfe))
* **QQ机器人:** 修复凭证保存与官方网关测试 ([cb811c1](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/cb811c129c0a58a3d1c55139514a25408da61485))

## [1.3.7-13](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-12...v1.3.7-13) (2026-12-04)

### 修复

* **上下文:** 修复 DeepSeek Messages 压缩响应解析 ([683c7a9](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/683c7a96f00ff9ed09a576f9e417797b9bd40a36))

## [1.3.7-12](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-11...v1.3.7-12) (2026-12-04)

### 新增

* **会话交互:** 完善聊天状态与工作插件协作 ([289df9e](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/289df9e12e91aeb0e07bc8ce9704a840ab490e03))

## [1.3.7-11](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-10...v1.3.7-11) (2026-12-04)

### 新增

* **会话交互:** 完善自然聊天与跨模式协作 ([5b37de6](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/5b37de61aca1491a38211d854d6863150a7d8be7))

## [1.3.7-10](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-9...v1.3.7-10) (2026-12-03)

### 新增

* **陪伴交互:** 完善角色连续性与跨端互动 ([848bf8a](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/848bf8a6a4b45db84ce92d503f441cdb0323e47e))
* **长期记忆:** 完善可追溯的跨会话回忆 ([826c16d](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/826c16da5ca953976bfcb91ffb50f2562558d76a))

### 修复

* **工作区执行:** 修复子任务 Shell 与运行时目录授权 ([ac87fab](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/ac87fab389cd70b2e5d64a2e014b6cea5034f2ad))

## [1.3.7-9](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.7-8...v1.3.7-9) (2026-12-02)

### 新增

* **角色交互:** 完善昔涟的判断接话与经验学习 ([db9ccca](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/db9cccadfea73e9e98c2e33c7b9e46355034559e))

### 修复

* **工作区权限:** 恢复受限程序执行档位 ([b13fd20](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/b13fd2055fd0ccf2a4ca37b6197e8e07ba3784cb))

## [1.3.5-3](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.5-2...v1.3.5-3) (2026-11-13)

### 修复

* **主动陪伴:** 修复投递终态与角色连续性 ([07ef8d3](https://github.com/linyiwangxinchen/Cyrene-Agent/commit/07ef8d303b29f62075cc6fe07f063f81b8b23bf2))

## [1.3.5-1](https://github.com/linyiwangxinchen/Cyrene-Agent/compare/v1.3.5...v1.3.5-1) (2026-11-08)

### 新增

* **关系陪伴:** 增加助手、朋友、陪伴者和亲密伴侣关系契约，加入可追踪的修复事项和助手承诺账本。
* **主动聊天:** 支持按用户时区设置静默时段和每日消息上限，重启后继续保持计数和待投递状态。
* **陪伴状态:** 共同目标、重要时刻、跟进完成和修复事件会桥接到模拟情绪与关系温度，并保持权限和亲密度由用户控制。

### 修复

* **Web 安全与性能:** 收紧 Web 核心 IPC、文件路径、媒体配额和频道附件边界，降低大消息和压缩带来的资源风险。
* **生图链路:** Linux Web 验收场景同时覆盖普通图片和昔涟自拍，均使用隔离数据目录和远端模型配置。

## [1.3.5](https://github.com/Playa-Cyrene/Cyrene-Agent/compare/v1.3.4...v1.3.5) (2026-11-01)

### 新增

* **模型:** 适配 GPT-6.1 Terra，修正 GPT-6.1 Sol 不可关闭思考 ([10fd8f9](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/10fd8f95e7b82ed25557d7d4b72e6316e666ed48))
* **模型:** 适配 Kimi K3.1 Pro 与 K3.1 Pro Highspeed ([c5e4b21](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/c5e4b21fc71dd640bd80329487fcf9fee408b113))
* **模型:** 适配 MiniMax M3.1 Flash 正式版 ([3581cb4](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/3581cb4970f6917d84f34d4822f13f1235fb5726))
* **浏览器:** 网页显示模式新增「自动」，面板较窄时以移动版访问 ([b07785c](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/b07785c58e6035b1e7a46a03d1a5996a95f0761f))
* **设置:** 通用设置显示数据目录并支持打开文件夹 ([827ef7e](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/827ef7e3b8d64ed4d4b006759fa354bb81aa265e)), closes [#209](https://github.com/Playa-Cyrene/Cyrene-Agent/issues/209)

### 修复

* **MCP恢复:** 计入复用连接的成功数量 ([c661607](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/c66160797434ece86d2950f386a767ac7d6d35b7)), references [Playa-Cyrene/Cyrene-Agent#278](https://github.com/Playa-Cyrene/Cyrene-Agent/issues/278)
* **MCP恢复:** 跳过内置同步已连接的服务 ([257d7df](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/257d7df1291d15688ee3666db92a8e2a83d9bb15))
* **上下文:** 为损坏历史参数提供预算估算回退 ([a94b1a7](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/a94b1a71003620cfbd5e5eeee4324f0b47802d24))
* **上下文:** 补全请求投影的历史消息预算计量 ([c6312ce](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/c6312ce4e76f3b66fc77ef39da0d1999a37e3102))
* **主动消息:** 复用 Chat 模型档案解析 ([cc2cdd6](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/cc2cdd64d4b57d5e13b7fd9721d219add898265f))
* **会话运行:** 清理前台失败运行已消费的 Shell 事件 ([e7128cb](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/e7128cba9f2f8106d8e844805e275ed4f765112f))
* **后台续轮:** 退休失败运行已确认的 Shell 事件 ([ab20f30](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/ab20f300927e7225f0aa0dfd06a163c801b6080b))
* **启动退出:** 取消退出后的启动推进并清理迟到资源 ([dd43465](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/dd43465a656219f41aaf99f4c5d49c8708dfa1b3))
* **字体:** 打包本地 JetBrains Mono 字体 ([cdbf24e](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/cdbf24e3fcec7ebcaa3b2dd7c466578de1baf826))
* **字体:** 清理远程字体 CSP 白名单 ([4206ced](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/4206ced0b9a7b0052bbfc6e32ca5fce8f772858f))
* **学习:** 串行化续跑并固定异步进度来源 Vault ([3c599ef](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/3c599ef4be9d90c2db748cf48eefb64252e13520))
* **学习:** 同步忙碌终态的会话统计 ([18019cb](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/18019cbff67154b7de4d47c9b02ce15d0c49bbf5))
* **学习:** 持久化忙碌拒绝的恢复轨迹 ([9aa0cee](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/9aa0cee87de73a50477ca87b9004b8c934faa577))
* **学习模式:** 隐藏后台续轮的出卷草稿工具 ([0ba1744](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/0ba1744ee78ed5cf35bf09dbf8d43a705aa6a2c2))
* **学习:** 隔离会话运行与进度写回工作区 ([7a97542](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/7a97542864609ae55ca7df1012c334044b14da51))
* **安装器:** 校验安装结束前的关键文件 ([cac8d0d](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/cac8d0d70df6044efe9c49ef2f1308500c04b7ac))
* **安装器测试:** 显式使用 UTF-8 编译夹具 ([e98481a](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/e98481a8ef274a077bb4216261c00c13d31bade5))
* **定时任务:** 保留重启前的用户任务模式 ([4bb7725](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/4bb772580d51172efedb4c44591d579b4cccdf99))
* **文档工具:** 修复 ExcelJS 导入并补充原生读写回归 ([b0bc234](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/b0bc2346706c8d7a8b476c690ee50e1250162931))
* **文档工具:** 修复 PDF 字体回退并保护生成失败输出 ([6687df5](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/6687df501cf958c91f3653fb59017c990de18689))
* **文档工具:** 避免 PDF 临时输出依赖目标目录写权限 ([f594a72](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/f594a72678f2c85e98756297be44685248c95029))
* **构建:** 更新 mpv 下载清单到 20261018 ([b36683b](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/b36683b01e48c6224d8cf011e153e8593a5d0e19))
* **检索:** 原生分词恢复后刷新缓存并对齐查询词元 ([53de43a](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/53de43aaf9463ae2f4d354d7ed90bf9e6e30df79))
* **检索:** 原生初始化失败后按调用重试并记录诊断 ([3b1fef0](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/3b1fef0388484997cd79f298585109c16a1dac4a))
* **检索:** 延迟加载原生分词器并保留降级诊断 ([425bbb3](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/425bbb38bd187d4163c59ba38a753e9086ca00d4))
* **检索:** 统一三处排名入口的分词恢复批次 ([69c96ff](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/69c96ffd655e9b4485f44b0f436cda48d05291a2))
* **模型:** 保留 MiniMax M3.1 Flash 预览版名称为非推荐历史型号 ([e7d57ed](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/e7d57ed01f528bd15348b37819b318c74665536c))
* **模型:** 官方核验只记在 MiniMax M3.1 Flash 正式型号上 ([5684f33](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/5684f339dccc590746acfccefd0b1b33485c0503))
* **模型检测:** 补齐分词器配置完整性校验 ([4fad2f0](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/4fad2f090d13c43bad122882b90314b2ae174833))
* **浏览器:** Agent 控制或元素选择结束后补做被延后的身份刷新 ([01415d2](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/01415d2f7adcfa08973a7ef9fd07b8c4b3cad3ea))
* **浏览器:** 修复视口身份切换时打断导航与最小化误切换 ([dddc60b](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/dddc60b6db051fcf7fd8bbb24f4a26d2e699cef3))
* **浏览器:** 停止或加载失败后不补刷新，探测后到达的输入也阻止刷新 ([f5aa4e2](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/f5aa4e2a441805d3c38132ce0ba64421fc82c2e8))
* **浏览器:** 刷新前的输入探测后重查导航状态，串行化显示模式保存 ([e78773d](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/e78773d83939ad9411fd30fb8603fb19fbc48634))
* **浏览器:** 所有导航入口统一按当前身份加载，iframe 内输入也受保护 ([073a442](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/073a442b46394239cacc893e77b364d3f2237309))
* **浏览器:** 护栏释放等待缩放防抖，修正中止与同文档历史的身份判断 ([59a0001](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/59a000199b440d7c04de38cc79633b1b5ddb853e))
* **浏览器:** 收紧视口身份切换的输入判定与缓存、时序边界 ([48eae1f](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/48eae1f2e96e15978b6e3113db040946421d0d9f))
* **浏览器:** 视口身份切换不打断页面上进行中的操作 ([0df115d](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/0df115d946266f6a7481fb2327a4c07258807a7f))
* **浏览器:** 视口身份切换在每次宽度变化后重新计时 ([c1da3dd](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/c1da3dd688b0538535d16d854d25e860be57ae67))
* **浏览器:** 表单 POST 的响应页不自动刷新切换身份 ([decd99c](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/decd99c0b2e0ad87f6c316c088692a903988c62c))
* **浏览器:** 设置页隐藏面板时切换显示模式也立即更新身份 ([0de28c4](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/0de28c4aed0e7b8351207a4807d3ba0b269a7803))
* **网络:** 主进程 Node 请求跟随代理设置 ([a733af8](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/a733af89311f95927613f9396ed1aa4d2376d169))
* **网络:** 保留 NO_PROXY=* 的全部直连语义，代理配置失败日志脱敏 ([7901d82](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/7901d82223d95fad8b16c28257d5837fb9990a9d))
* **网络:** 环境变量代理与 IPv6 回环也保证本机地址直连 ([1820155](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/18201552428c2b6c3f049151801ec2d0c47a2511))
* **聊天:** 保留后台重试延迟并等待退出结算 ([aedd363](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/aedd3631262569cd2957a656f5c42f9c489ae27c))
* **聊天:** 保留失败续轮结果并提示结算阻塞 ([04eac9c](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/04eac9ca74c13923ca13aad817a2c5f8f939ce51))
* **聊天:** 保留并重试重新注册时失败的后台队列 ([459e6a1](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/459e6a1421f7b714fc2a1b49c579895d101c7164))
* **聊天:** 修复后台续跑交互等待与事件丢失 ([ebd663a](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/ebd663a5ca5b73b1ea0ed350c8440f10373d8f93))
* **聊天:** 修正后台续轮的运行边界 ([f4c03f7](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/f4c03f7f5168e3ec3517a85075004a5682225017)), references [#214](https://github.com/Playa-Cyrene/Cyrene-Agent/issues/214)
* **聊天:** 删除前结算续轮并失效归档任务摘要 ([7bce3f6](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/7bce3f6f63d51baf4d54ea8a569814db2f640f13))
* **聊天:** 完善续轮暂停回滚与来源失效处理 ([952aecc](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/952aecc168b27d504cabf909877c241d8d5f9a15))
* **聊天:** 对齐后台结果投递顺序与取消状态 ([2225f0f](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/2225f0fab67d5b0e9a8a2b28b4c1b8577848c424))
* **聊天:** 恢复持久化待投递的后台任务结果 ([f57b92c](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/f57b92c089de2704d6d165998a1f75f0c68b48de))
* **聊天:** 按 Shell 调用锚点排除部分回退结果 ([58d10e3](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/58d10e39d52f664fa2a3dbe0123896753e695525))
* **聊天:** 按实际运行工作区标记后台完成结果 ([aa0bd3a](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/aa0bd3a6fc4cde99c696d324cec2693cd2e1e90e))
* **聊天:** 本地化学习忙碌提示并限制后台唤醒重试 ([56ab6aa](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/56ab6aa7a6264baf92900ed40a540608a7aeabdd))
* **聊天:** 绑定变更时终止续轮并等待退出结算 ([3e1ebc3](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/3e1ebc3ab634f00768038c460972c0b7c89ce5e2))
* **聊天:** 绑定后台任务来源工作区并保存退出队列 ([6cd229e](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/6cd229e8705b228b82a38f8465e351bc1ce3a033))
* **聊天:** 补齐后台 Shell 任务结束唤醒链路 ([ab1aaf8](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/ab1aaf81fb427a8ea75d3478711fcd8b28b58513))
* **聊天:** 补齐重注册任务投递和后台试卷交互边界 ([9377e26](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/9377e26bc7ee9bcc3e9a59041229b5369bfd85bd))
* **聊天:** 阻止后台生成无人接收的邮件草稿卡片 ([1e1d419](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/1e1d4190b16970f641d43306765fea44c7d98ea1))
* **聊天:** 阻止后台续跑等待旧版用户确认 ([b0eef1f](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/b0eef1f6c8536d9404c2fdbbd9ad019819bef827))
* **聊天:** 阻止后台附件下载弹出保存对话框 ([1e397a2](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/1e397a2f0ea604bae835e8b2c4261ecb0d8f3c05))
* **聊天:** 限制结算等待并精简完成事件读取 ([c1b86e6](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/c1b86e6d3b0d77b4f59d69818326a49a46097329))
* **聊天:** 隔离退休 Shell 事件与后台浏览器控制 ([f2bdc46](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/f2bdc46f1b6a4c41651a4b116c97c5466374b4aa))
* **设置:** 保留 MCP 模式切换时的参数边界 ([8866649](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/8866649b24ef963fc690f696a2d5cf3812600952))
* **设置:** 在添加 MCP 服务前统一校验参数 ([fa84bb2](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/fa84bb2362f838f2d9c0f22e8b0ba72369511f0a))
* **设置:** 恢复 MCP 数字和布尔参数兼容性 ([b562a33](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/b562a33b52748ec53fab16fda0e3644e43e91b39))
* **设置:** 打开数据目录失败时返回错误并提示 ([1b50d3a](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/1b50d3a5a49e47e9227e281b9890a7c2f2fb749d))
* **设置:** 打开数据目录重试成功后清除旧的失败提示 ([f80969f](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/f80969fb6b78b54e84aaaca50915bee0581cec69))

### 重构

* **自动续跑:** 统一事件结算与交互工具分类 ([056e9e1](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/056e9e1cc3595241ed1d6094c30ef3cbece0ecb5))
* **设置:** 统一打开数据目录的实现并清理同名空函数 ([49420b3](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/49420b39081857115fb152f98f2edc75a62b83e3))

## [1.3.4](https://github.com/Playa-Cyrene/Cyrene-Agent/compare/v1.3.3...v1.3.4) (2026-10-18)

### 新增

* **工具:** 移除模型控制 Live2D 的能力 ([5f95ec3](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/5f95ec357c71772ac98f696f47c59aa384b120ae))
* **模型:** 适配 Gemini 4 Argon ([3099bff](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/3099bff3e89b0a4ed1eceba0869b0e174dbed1b1))
* **chat:** 添加暂不回答入口与推荐选项提示 ([336eb59](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/336eb5983b3f71142247d177c6509a73d1c13cf2))

### 修复

* **插件面板:** 市场视图里点刷新重新拉取市场列表 ([7414786](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/7414786b9a742a5c77d2cb189a90b32c4edeb56b))
* **代码工作区:** 过滤 Windows refs 根目录元数据事件 ([a8b36fd](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/a8b36fdbd1939264fd6a26961254a8b177b92cfc))
* **动态:** 放行 CSP 中动态配图与贴图的本地协议加载 ([147909f](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/147909f937df9d063f764b9545ed6470bf1a436a))
* **对话轨迹:** 结束回退恢复失败的加载状态 ([52e7b88](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/52e7b88f2eb4262845197792c172741e731e7e53))
* **对话轨迹:** 拒绝过期末轮回退并刷新会话 ([cb17433](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/cb17433398bbd2be6d17ed93f49fdb94642d0da3))
* **对话轨迹:** 完善过期回退的并发恢复 ([6a81969](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/6a8196945f274a6eb4f1c81d0e6edef14e6aef6a))
* **工作区:** 修复 Git 监视防抖重复通知 ([07072f1](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/07072f1239df4a18609aa1fe4c9cfafa38677be9))
* **工作区预览:** 按打开代际拒绝旧关闭回调 ([0975969](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/09759690403aef6c9c8bedf211934a7a450bea2d))
* **工作区预览:** 在 SVG 关闭完成后恢复焦点 ([ce80d8e](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/ce80d8e605081adb7cfe8829fb9287d5cb222653))
* **会话存储:** 重试短暂占用导致的原子替换失败 ([f90396f](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/f90396f1fce631047432f698118b596e6cea1d52))
* **聊天:** 清理会话切换后的 Git 弹窗 ([4454531](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/4454531626d3c5ccba12d88bdd864d69f53a9ec9)), references [#190](https://github.com/Playa-Cyrene/Cyrene-Agent/issues/190)
* **聊天:** 修复图片和图表预览被网页遮挡 ([863c204](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/863c204b1b8709950fb8c447db7ed98816c35c78)), references [#190](https://github.com/Playa-Cyrene/Cyrene-Agent/issues/190)
* **聊天:** 支持问答输入框回车翻页和提交 ([0efadc6](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/0efadc68d19bcbdf065d8327b4fd2e4219395f52))
* **浏览器:** 避让工作区内的可见弹窗 ([bee8434](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/bee84348857f486133e37869a686bb5f4ce546d3)), references [#190](https://github.com/Playa-Cyrene/Cyrene-Agent/issues/190)
* **浏览器:** 单独的 home.arpa 与 .arpa 基础设施域不再补 https ([7aaca8f](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/7aaca8ff8bb58de31e4906ebec6f2d3952649111))
* **浏览器:** 单段主机名不再补全，保留后缀需前置名称 ([e7434fa](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/e7434faa1b9a28b2848dfc5097900e36721c153b))
* **浏览器:** 地址补全改为按解析器规范化后的主机分类 ([51e3808](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/51e380856d20a521d158a2b2ce55c2e19ca048bd))
* **浏览器:** 地址补全识别反斜杠路径与全角数字 ([7c39cc1](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/7c39cc12dc1a5cdebd3248d5ab157393b0cac495))
* **浏览器:** 地址补全只在主机部分拒绝空白 ([89562fe](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/89562fe15e1575a588f33a51fb36ed6a7ce11a68))
* **浏览器:** 地址栏输入省略协议时自动补全 ([3f8d530](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/3f8d530ffedf81bb6148f81fd17f84233d5a8d0d))
* **浏览器:** 地址栏提示文案不再要求输入完整 HTTP(S) 地址 ([9eb03ae](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/9eb03aeca6583b451c3663e68573d55d484bb2a0))
* **浏览器:** 内网保留域名与 CGNAT 补 http，单段主机名带端口可补全 ([bdf7b6f](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/bdf7b6ff809053c25e38eedf4fb168daa3bbc01d))
* **浏览器:** 排除非模态角色卡的网页避让 ([bf2960e](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/bf2960e9873e66a6ca0b642d70f7b19fd54eefc1))
* **浏览器:** 主机部分带 @ 时不补全，覆盖空用户信息 ([665066a](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/665066aa7b8f9b60cf4bc958994bbeac198f4e33))
* **朋友圈:** 保留落盘失败的队列任务以供重试 ([8a36444](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/8a36444334e669e14a7b979f4872677c961b567d))
* **朋友圈:** 保留删除失败任务的完成状态 ([63dcfdf](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/63dcfdf78e2430013d224396b70ea326f1218313))
* **数据迁移:** 迁移只执行一次，避免旧版重建的旧目录覆盖当前数据 ([0afb22d](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/0afb22d6047da0c048cb2c32fc1b22bc865d0328))
* **数据迁移:** 阻止迁移失败后使用不完整目录启动 ([e6289fb](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/e6289fb9d98e44daa0ec65b29f494885540f0d12))
* **贴纸:** 模型侧改用自然语言描述，避免表情包阻塞模型调用 ([a4bd441](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/a4bd4419bf298e412bd2479c5f7bfa1a3066de00))
* **文件预览:** 修复已打开 Markdown 的行号跳转 ([18ffdbb](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/18ffdbb4fe0fde1ab623c36fc984161555787314))
* **音乐:** 避免缺失歌曲标识时误判重复页 ([0c0fd55](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/0c0fd557743bf508e489420a628df2292e39154b))
* **音乐:** 补齐完整歌单的交互边界 ([eb9e292](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/eb9e2929d377e00a7192ee0d36fdf414ba8c3e98))
* **音乐:** 修复网易云歌单分页加载不完整 ([1dcde85](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/1dcde85fb4ed2325ee4284a5f78b8aa6a2766647))
* **音乐:** 修正歌单播放曲目与缓存标识错配 ([2b2b952](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/2b2b9521bfb3ea1525c9521ce35fe432516994c2))
* **音乐:** 优先显示主动播放操作的错误 ([037aa10](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/037aa10bb572be6ac0d54819e75cf50a9fb44a1e))
* **桌宠:** 修正 Live2D 动作资源解析 ([45ab1e9](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/45ab1e9e187891b1da0d1f01dd665db5d2b399fb)), references [#199](https://github.com/Playa-Cyrene/Cyrene-Agent/issues/199)
* **chat:** 本地化暂不回答的提交内容 ([9460cd2](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/9460cd2c689aca488364061409768322542a3d7c))
* **chat:** 完善推荐选项的提示说明 ([72ad53b](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/72ad53b846e9346b1c03fe205d64beb4a296f329))
* **memory:** preserve run ownership across user adjustments ([538a5b4](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/538a5b4005b46baa8e445830f311e297335cc9f7))
* **memory:** synchronize pending turns with canonical transcript sources ([7dd2958](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/7dd2958367e8bf9c8f3ee6133f5820046c04c49f))
* **music:** 未就绪界面可拖动，歌单多时保留拖拽区并可滚动 ([6f7125d](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/6f7125d839a7c581fa38d7755f20b3f12c197cc3))
* **qq:** 解除 loopback/custom 地址解析对网卡枚举的依赖 ([f28874b](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/f28874b5cbd3ba06ddaebeaac7678c839edb8bf3))
* **shell:** drain historical initialization before shutdown ([e9b9e73](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/e9b9e73e9f599e0c67df3abab68a5030c8efa092))
* **shell:** persist background job metadata in SQLite ([1292f02](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/1292f0245ced6c25e31a41692ee800e6cf2ccd79))

### 重构

* **chat:** 精简 ask_user 工具描述 ([a217141](https://github.com/Playa-Cyrene/Cyrene-Agent/commit/a2171418a8b26fa05bfd9a834632fb949f0b3433))
