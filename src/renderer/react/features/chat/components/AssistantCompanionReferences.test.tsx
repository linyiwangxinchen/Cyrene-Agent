// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AssistantCompanionReferences } from "./AssistantCompanionReferences";
import { setUiLocale } from "../../../i18n";
import { isCompanionReferenceList } from "../../../../../shared/companion-references";

it("never fetches an item just by opening a past chat or seeing another chat's link",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const getSharedLifePage=vi.fn();
  vi.stubGlobal("companion",{getSharedLifePage});
  const ref={kind:"life-page",conversationId:"same",pageId:crypto.randomUUID()} as const;
  const host=document.createElement("div");
  const root=createRoot(host);
  try{
    for(const other of [undefined,"other"]){
      await act(async()=>root.render(<AssistantCompanionReferences references={[ref]} lifeConversation={other}/>));
      expect(host.textContent).toBe("");
    }
    await act(async()=>root.render(<AssistantCompanionReferences references={[ref,{kind:"expression",quote:"小路",conversationId:"same"}]} lifeConversation="same"/>));
    expect(host.querySelector(".cy-page-open")?.textContent).toBe("看看这一版");
    expect(host.querySelectorAll("li")).toHaveLength(1);
    expect(host.textContent).not.toContain(ref.pageId);
    expect(getSharedLifePage).not.toHaveBeenCalled();
  }finally{await act(async()=>root.unmount());vi.unstubAllGlobals();}
});

it("keeps the card collapsed and navigates using the source saved with the reply", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const navigate = vi.fn().mockResolvedValue(true);
  const get = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "preference-source" }).mockResolvedValueOnce({ id: "history-source" });
  vi.stubGlobal("chatStore", { get, openInReactChatWindow: navigate });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AssistantCompanionReferences />));
    expect(host.querySelector("details")).toBeNull();
    await act(async () => root.render(<AssistantCompanionReferences references={[
      { kind: "preference", topic: "questions", conversationId: "preference-source" },
      { kind: "expression", quote: "抱抱", appeared: true, conversationId: "expression-source" },
      { kind: "chat-history", conversationId: "history-source", userTurnId: "u", userEntryId: "user-entry", assistantEntryId: "assistant-entry" },
    ]} />));
    const details = host.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("本轮参考了什么");
    details.open = true;
    const items = details.querySelectorAll("li");
    expect(items[0]?.textContent).toContain("少用问句收尾");
    expect(items[1]?.textContent).toContain("原句出现在回复中");
    await act(async () => items[1].querySelector("button")!.click());
    expect(get).toHaveBeenNthCalledWith(1, "expression-source");
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("无法打开来源会话");
    await act(async () => items[0].querySelector("button")!.click());
    expect(navigate).toHaveBeenCalledExactlyOnceWith("preference-source");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(items[2]?.textContent).toContain("查阅过的旧聊天");
    expect(items[2]?.textContent).not.toContain("assistant-entry");
    await act(async () => items[2].querySelector("button")!.click());
    expect(navigate).toHaveBeenNthCalledWith(2, "history-source");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["zh-CN", "回复详细一点", "工作时", "明确偏好", "平时回复短一点"],
  ["en", "More detailed replies", "While working", "Strong preference", "Shorter everyday replies"],
  ["ja-JP", "詳しく返す", "作業中", "明確な好み", "普段は短めに返す"],
])("shows positive and negative preferences with their actual context in %s", async (locale, more, scene, strong, less) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const reference = { kind: "preference" as const, topic: "length" as const, conversationId: "source", userTurnId: "turn",
    direction: "more" as const, intensity: "strong" as const, context: "work" as const, situation: "focused" as const, userEntryId: "entry", userRevision: 2,
    sources: [{ conversationId: "source", userTurnId: "turn", userEntryId: "entry", userRevision: 2 }] };
  try {
    expect(isCompanionReferenceList([reference])).toBe(true);
    expect(isCompanionReferenceList([{ ...reference, direction: "invented" }])).toBe(false);
    expect(isCompanionReferenceList([{ ...reference, context: "invented" }])).toBe(false);
    expect(isCompanionReferenceList([{ ...reference, situation: "invented" }])).toBe(false);
    await act(async () => { await setUiLocale(locale); root.render(<AssistantCompanionReferences references={[reference,
      { kind: "preference", topic: "length", conversationId: "legacy-source" },
    ]} />); });
    expect(host.querySelectorAll("li")[0].textContent).toContain(more);
    expect(host.querySelectorAll("li")[0].textContent).toContain(scene);
    expect(host.querySelectorAll("li")[0].textContent).toContain(strong);
    expect(host.querySelectorAll("li")[0].textContent).toContain(({ "zh-CN": "专心做事时", en: "While focused", "ja-JP": "集中している時" })[locale]);
    expect(host.querySelectorAll("li")[0].textContent).not.toContain(less);
    expect(host.querySelectorAll("li")[1].textContent).toContain(less);
  } finally { await act(async () => { root.unmount(); setUiLocale("zh-CN"); }); vi.unstubAllGlobals(); }
});
