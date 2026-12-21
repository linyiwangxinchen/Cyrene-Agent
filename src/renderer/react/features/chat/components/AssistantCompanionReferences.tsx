import { lazy, Suspense, useState } from "react";
import type { CompanionReference } from "../../../../../shared/companion-references";
import { useTranslation } from "../../../i18n";

const copy = {
  "zh-CN": {
    title: "本轮参考了什么",
    provided: "本轮提供给模型的资料",
    appeared: "原句出现在回复中",
    history: "查阅过的旧聊天",
    open: "打开来源会话",
    unavailable: "无法打开来源会话。",
    topics: { length: "平时回复短一点", questions: "少用问句收尾", nicknames: "少用昵称", flourishes: "说话自然一点", support: "倾诉时先听我说" },
    moreTopics: { length: "回复详细一点", questions: "适当多问一句", nicknames: "多用亲近的称呼", flourishes: "多一点角色韵味", support: "倾诉时也给些建议" },
    contexts: { all: "所有场景", chat: "日常聊天", work: "工作时", wechat: "微信", qq: "QQ" },
    situations: { venting: "倾诉时", focused: "专心做事时", celebrating: "庆祝时" },
    strong: "明确偏好",
  },
  en: {
    title: "References for this reply",
    provided: "Context provided to the model for this reply",
    appeared: "The wording appears in the reply",
    history: "Earlier chat consulted",
    open: "Open source chat",
    unavailable: "The source chat could not be opened.",
    topics: { length: "Shorter everyday replies", questions: "Fewer questions at the end", nicknames: "Fewer nicknames", flourishes: "More natural wording", support: "Listen first when I vent" },
    moreTopics: { length: "More detailed replies", questions: "More relevant follow-up questions", nicknames: "More affectionate names", flourishes: "More playful character expression", support: "Offer advice when I vent" },
    contexts: { all: "All contexts", chat: "Everyday chat", work: "While working", wechat: "WeChat", qq: "QQ" },
    situations: { venting: "While venting", focused: "While focused", celebrating: "While celebrating" },
    strong: "Strong preference",
  },
  "ja-JP": {
    title: "この返答の参考情報",
    provided: "この返答でモデルに渡した情報",
    appeared: "返答に同じ言い回しがあります",
    history: "参照した過去の会話",
    open: "元の会話を開く",
    unavailable: "元の会話を開けませんでした。",
    topics: { length: "普段は短めに返す", questions: "質問で終える回数を減らす", nicknames: "愛称を控える", flourishes: "自然な言い方をする", support: "まず話を聞く" },
    moreTopics: { length: "詳しく返す", questions: "話題に合う質問を増やす", nicknames: "親しい呼び方を増やす", flourishes: "キャラクターらしい表現を増やす", support: "悩みには助言もする" },
    contexts: { all: "すべての場面", chat: "日常会話", work: "作業中", wechat: "WeChat", qq: "QQ" },
    situations: { venting: "話を聞いてほしい時", focused: "集中している時", celebrating: "お祝いしている時" },
    strong: "明確な好み",
  },
};

const SharedLifePageDialog=lazy(()=>import("./SharedLifePageDialog"));
export function AssistantCompanionReferences({ references,lifeConversation }: {
  references?: readonly CompanionReference[];lifeConversation?:string;
}) {
  const { locale } = useTranslation();
  const [error, setError] = useState(false);
  const [showing,setShowing]=useState<string>();
  if (!references?.length) return null;
  const page=references.find(ref=>ref.kind==="life-page" && ref.conversationId===lifeConversation);
  const rest=references.filter(ref=>ref.kind!=="life-page");
  const preview=page?.kind==="life-page" && typeof window.companion?.getSharedLifePage==="function" && <>
    <button type="button" className="cy-page-open" onClick={()=>setShowing(page.pageId)}>
      {locale==="en"?"See this version":locale==="ja-JP"?"この版を見る":"看看这一版"}
    </button>
    {showing===page.pageId && <Suspense fallback={null}>
      <SharedLifePageDialog key={page.pageId} reference={page} close={()=>setShowing(undefined)} />
    </Suspense>}
  </>;
  if(!rest.length)return preview || null;
  const labels = copy[locale === "en" || locale === "ja-JP" ? locale : "zh-CN"];
  const store = (window as typeof window & {
    chatStore?: {
      get?: (conversationId: string) => Promise<unknown>;
      openInReactChatWindow?: (conversationId: string) => Promise<unknown>;
    };
  }).chatStore;
  const openSource = async (conversationId: string) => {
    setError(false);
    try {
      if (store?.get && !await store.get(conversationId)) { setError(true); return; }
      if (await store?.openInReactChatWindow?.(conversationId) === false) setError(true);
    } catch { setError(true); }
  };
  return <>{preview}<details className="cy-companion-references">
    <summary>{labels.title}</summary>
    <p>{labels.provided}</p>
    <ul>{rest.map(item => {
      const label = item.kind === "preference" ? (item.direction === "more" ? labels.moreTopics : labels.topics)[item.topic]
        : item.kind === "conversation" ? item.title : item.kind === "chat-history" ? labels.history : item.quote;
      return <li key={JSON.stringify([item.kind, item.conversationId, item.userTurnId, label, item.kind === "preference" ? [item.context, item.situation] : null])}>
        <span>{label}</span>
        {item.kind === "preference" && <small> · {labels.contexts[item.context ?? "all"]}{item.situation ? ` · ${labels.situations[item.situation]}` : ""}{item.intensity === "strong" ? ` · ${labels.strong}` : ""}</small>}
        {item.kind === "expression" && item.appeared && <small> · {labels.appeared}</small>}
        {store?.openInReactChatWindow && <button type="button" onClick={() => void openSource(item.conversationId)}>{labels.open}</button>}
      </li>;
    })}</ul>
    {error && <p role="alert">{labels.unavailable}</p>}
  </details></>;
}
