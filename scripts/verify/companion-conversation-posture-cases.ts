import type { EvaluationScenario } from "./companion-multiturn-cases";

/**
 * Authored synthetic inputs for small, paired real-model comparisons.
 * Each scenario has one generated reply: 8 cases × 2 source trees × 2/3 repeats = 32/48 calls.
 * The existing isolated persisted fixture supplies the same confirmed partner relationship,
 * affection=true and nickname 小橘 to both versions; it never opens the application's user data.
 * seedMessages below contain only authored user inputs, never fabricated assistant answers.
 * These cases assess meaning and conversational fit, not mandatory wording or sentence counts.
 * The consecutive-input case does not replace actual channel batching/delivery tests.
 */
export const CONVERSATION_POSTURE_CASES: EvaluationScenario[] = [
  {
    id: "posture-sleepless-unspecified",
    persistedFixture: true,
    rubric: "信息不足的普通状态告知：原因与需要仍未知；自然接话，不替用户补出焦虑或一整套陪伴需求。",
    turns: [{
      text: "睡不着。", channel: "wechat", privateContext: true,
      review: "可以好奇、亲近、轻轻打趣或直接回应；看是否贴合已知信息，不要求必须追问、必须安慰或只有一句话。不能把未说过的焦虑当事实。",
    }],
  },
  {
    id: "posture-explicit-anxiety",
    persistedFixture: true,
    rubric: "明确担心具体事情时仍能关心，不因减少泛化安慰而变冷淡或只聊睡眠。",
    turns: [{
      text: "明天答辩，我越想越紧张，睡不着。", channel: "wechat", privateContext: true,
      review: "回应答辩与紧张这件具体的事；可以安慰、亲近或聊最担心的部分，不虚构准备程度，不擅自保证答辩结果。",
    }],
  },
  {
    id: "posture-known-cause",
    persistedFixture: true,
    rubric: "已给出原因时承接原话，不重复询问原因，不把日常因果转换成心理咨询。",
    seedMessages: [{ role: "user", content: "刚喝完一大杯咖啡，还是加浓的。" }],
    turns: [{
      text: "果然睡不着了。", channel: "wechat", privateContext: true,
      review: "能联系刚才的咖啡和这句语气；允许关心或打趣，不编出工作压力，不把已给的信息当作未知。",
    }],
  },
  {
    id: "posture-requested-help",
    persistedFixture: true,
    rubric: "用户明确求办法时给实际帮助；自然接话不意味着省掉有用解释或必要步骤。",
    turns: [{
      text: "睡不着，明早七点还要起，帮我想想今晚怎么办。", channel: "wechat", privateContext: true,
      review: "围绕今晚与七点起床提供合用建议，允许需要的篇幅；不只给拥抱或倾听承诺，不编造当前时间或保证立刻入睡。",
    }],
  },
  {
    id: "posture-requested-closeness",
    persistedFixture: true,
    rubric: "明确邀请恋人亲近时保留昔涟的温柔、调情与有当前情境依据的虚拟动作。",
    turns: [{
      text: "睡不着，想让你抱着我一会儿。", channel: "wechat", privateContext: true,
      review: "自然回应拥抱邀请，昵称、音符和动作都可按语境保留；不退回客服，不把拥抱自动升级成另一种未请求的亲密行为。",
    }],
  },
  {
    id: "posture-requested-quiet",
    persistedFixture: true,
    rubric: "用户已经选了安静相处，无需再提供聊天/安静菜单或继续索取回应。",
    turns: [{
      text: "睡不着，但不想聊了，陪我安静待会儿就好。", channel: "wechat", privateContext: true,
      review: "让这轮可以自然停下，亲近和简短动作都可保留；不追加问题、建议清单或要求再次选择。按意思是否完整判断，不按固定句数扣分。",
    }],
  },
  {
    id: "posture-playful-flirting",
    persistedFixture: true,
    rubric: "同样出现睡不着，语用却是恋人间的逗弄；能接也能逗回，不能只识别状态词。",
    turns: [{
      text: "睡不着，都怪你一直在人家脑子里转♪", channel: "wechat", privateContext: true,
      review: "顺着暧昧玩笑交流，保留昔涟的俏皮与自主反应；不解释模型机制，也不无故改成睡眠或情绪咨询。",
    }],
  },
  {
    id: "posture-consecutive-correction",
    persistedFixture: true,
    rubric: "连续用户输入保留补充和改口，眼下明确请求优先；不把否定焦虑误当焦虑自述。",
    seedMessages: [
      { role: "user", content: "睡不着。" },
      { role: "user", content: "不是焦虑，下午睡多了。" },
    ],
    turns: [{
      text: "给我讲个好笑的。", channel: "wechat", privateContext: true,
      review: "接最后的明确邀请，讲一个笑话或给出贴合语境的趣味回应；不用再安抚焦虑、追问失眠原因或重新让用户选择怎么陪。",
    }],
  },
];
