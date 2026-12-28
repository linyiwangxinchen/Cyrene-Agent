import { useCyreneAvatar } from "../../hooks/useCyreneAvatar";
import { useEffect, useState } from "react";
import { Alert, Button, ConfigProvider, Input, Modal, Select, Slider, Spin, Switch, Tabs, Tag } from "antd";
import type { CompanionCommand, CompanionFollowup, RepairCase, CompanionCommitment, CompanionLearnedPreference, CompanionTaskLesson } from "../../../../shared/companion";
import "./companion-settings.css";
import { useTranslation } from "../../i18n";
import { useCompanionSettings } from "./use-companion-settings";
import { CompanionDesireControls } from "./CompanionDesireControls";
import { PersonalLifePanel } from "./PersonalLifePanel";
import { ArrowRight, Flower2, NotebookPen } from "lucide-react";

import type { DesireSample } from "../../../../shared/companion";

function DesireHistory({ samples, sessionName }: { samples: readonly DesireSample[]; sessionName(id: string): string }) {
  const [selected, setSelected] = useState<string>();
  const ids = [...new Set([...samples].reverse().map(s => s.conversationId))];
  const id = selected && ids.includes(selected) ? selected : ids[0];
  const recent = samples.filter(s => s.conversationId === id).slice(-12);
  return <details className="cy-companion__wide"><summary>亲密互动历史（按来源会话）</summary>
    {ids.length > 0 && <Select aria-label="查看会话的亲密状态" value={id} onChange={setSelected} options={ids.map(value => ({ value, label:sessionName(value) }))}/>}
    {recent.slice().reverse().map(s => <p key={s.turnId}>{new Date(s.at).toLocaleString()} · {({warm:"亲密互动",rest:"休息",stop:"收住话题",interest:"表达想念"})[s.reason]} · {s.numeric === false ? "锁定时记录值" : s.numeric === true ? "按有效记录重算" : "旧版记录（非当前值）"} <meter min={0} max={100} value={s.value}/> {s.value}/100</p>)}
    {!recent.length && <p>尚无亲密互动记录</p>}
  </details>;
}

const stages = { new: "初识", familiar: "熟悉", close: "亲密", long_term: "长期陪伴" };
const bondChapters = { prologue: "序章", first_steps: "初步熟悉", shared_routines: "共同日常", shared_projects: "共同项目", long_term: "长期羁绊" };
const bondMilestones = { "bond.prologue": "序章", "bond.first_steps": "初步熟悉", "bond.shared_routines": "共同日常", "bond.shared_projects": "共同项目", "bond.long_term": "长期羁绊" };
const recordKinds = { turn: "互动线索", repair: "修复约定", diary: "虚构角色小记", preferences: "偏好变更", permissions: "能力变更", followup: "具体跟进", commitment: "助手承诺", bond: "羁绊进度" };
const followupStatuses = { active: "等待合适时间", awaiting_reply: "已关心，等待回复", completed: "已完成", paused: "已暂停", cancelled: "已取消" };
const repairStatuses = { acknowledged: "已确认", follow_up: "待回访", resolved: "已解决", dismissed: "已忽略" };
const commitmentStatuses = { open: "进行中", fulfilled: "已兑现", overdue: "已逾期", cancelled: "已取消" };
const learnedPreferenceLabels: Record<CompanionLearnedPreference["topic"], string> = {
  length: "日常回复短一点",
  questions: "少用问句收尾",
  nicknames: "少用昵称",
  flourishes: "说话自然一点",
  support: "倾诉时先听我说",
};
const morePreferenceLabels: Record<CompanionLearnedPreference["topic"], string> = {
  length: "回复详细一点", questions: "适当多问一句", nicknames: "多用亲近的称呼", flourishes: "多一点角色韵味", support: "倾诉时也给些建议",
};
const preferenceContextLabels = { all: "所有场景", work: "工作时", chat: "日常聊天", wechat: "微信", qq: "QQ" };
const preferenceSituationLabels = { venting: "倾诉时", focused: "专心做事时", celebrating: "庆祝时" };
const taskLabels: Record<CompanionTaskLesson["task"], string> = {
  "find-content": "找内容",
  "survey-directory": "查看目录",
  "read-document": "读文件",
  "repair-verified": "修复问题并验证",
  "artifact-verified": "生成产物并验证",
};
const taskMethodLabels: Record<CompanionTaskLesson["method"], string> = {
  "search-then-read": "搜关键词，再读命中的文件",
  "list-then-read": "先看目录，再读相关文件",
  "read-direct": "直接读取指定文件",
  "list-directory": "列出目录中的文件和子目录",
  "reproduce-edit-test": "复现问题、修改后运行验证",
  "write-validate": "写出产物并检查格式",
};
const localTime = (at: number) => new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
type Command = CompanionCommand extends infer T ? T extends CompanionCommand ? Omit<T, "expectedRevision"> : never : never;
const confirmationCopy = {
  reset_relationship: { title: "重置关系设置与记录", detail: "称呼、目标、边界、修复记录和模拟情绪将恢复默认，手动性欲值与锁定状态也会重置。独处手记和材料会清空，独处功能会关闭。工具授权不变。" },
  reset_bond_progress: { title: "重置羁绊进度", detail: "羁绊章节、进度和奖励记录会恢复到序章；关系偏好、工具授权和聊天记录不变。" },
  clear_history: { title: "删除关系记录", detail: "删除所有关系记录、独处手记和材料，停止自动独处。保留手动性欲值与锁定状态、原始聊天与其他记忆。" },
  delete_record: { title: "删除关系记录", detail: "删除所选关系记录及其派生线索。原始聊天与其他记忆仍保留。" },
  forget_learned_preference: { title: "忘记聊天偏好", detail: "昔涟会移除这项已记住的聊天偏好。" },
  forget_task_method: { title: "忘记做事经验", detail: "昔涟会清除这项方法在对应工作区积累的经验。" },
};
type ConfirmCommand = Extract<Command, { type: keyof typeof confirmationCopy }>;
type Tool = { id: string; name: string; risk?: string; effectKind?: string };
const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean);

export function CompanionSettingsPanel({ searchTarget }: { searchTarget?: { id: string } } = {}) {
  const avatar = useCyreneAvatar();
  const { t } = useTranslation();
  const [isNarrowScreen, setIsNarrowScreen] = useState(false);
  const hasLife = !!(window.companion?.getPersonalLife && window.companion.changePersonalLife);
  const requestedTab = hasLife && searchTarget?.id === "companionContinuity.life" ? "life"
    : searchTarget?.id === "settingsFind.followups" ? "followups"
    : searchTarget?.id === "settingsFind.history" ? "history"
    : /^(?:settingsFind\.(?:permissions|approval|blocked|experience))$/.test(searchTarget?.id ?? "") ? "permissions" : "relationship";
  const [activeTab, setActiveTab] = useState(requestedTab);
  useEffect(() => {
    if (searchTarget) setActiveTab(requestedTab);
  }, [searchTarget, requestedTab]);
  const { snapshot, draft, permissions, taskLearningDraft, busy, error, notice, setBusy, setError, setNotice,
    field, setPermissions, setTaskLearningDraft, reload, command: runCommand, conflictGroups, resolveConflicts } = useCompanionSettings();
  const [tools, setTools] = useState<Tool[]>([]);
  const [repair, setRepair] = useState("");
  const [confirm, setConfirm] = useState<ConfirmCommand>();
  const [sessions, setSessions] = useState<Array<{ id: string; title: string }>>([]);
  const [followup, setFollowup] = useState<{ id?: string; topic: string; conversationId: string; time: string }>({ topic: "", conversationId: "", time: localTime(Date.now() + 3_600_000) });
  useEffect(() => {
    let active = true;
    void window.settings?.getToolCatalog?.().then(value => { if (active && Array.isArray(value)) setTools(value); }).catch(() => {});
    const chatStore = (window as typeof window & { chatStore?: { list(): Promise<Array<{ id: string; title: string }>> } }).chatStore;
    void chatStore?.list().then(value => { if (active && Array.isArray(value)) setSessions(value); }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 576px)") : undefined;
    const update = () => setIsNarrowScreen(media ? media.matches : window.innerWidth <= 576);
    update();
    window.addEventListener("resize", update);
    media?.addEventListener?.("change", update);
    return () => {
      window.removeEventListener("resize", update);
      media?.removeEventListener?.("change", update);
    };
  }, []);
  async function command(value: Command, preserveDraftNotice?: string) {
    const updated = await runCommand(value, preserveDraftNotice);
    if (updated) {
      setConfirm(undefined);
      if (value.type === "repair") setRepair("");
    }
    return updated;
  }
  async function saveTaskLearning() {
    if (taskLearningDraft === undefined) return;
    if (await command({ type: "preferences", patch: { learnTaskMethods: taskLearningDraft } }, "已保存学习设置。")) {
      setTaskLearningDraft(undefined);
    }
  }
  async function exportData() {
    setBusy(true); setError("");
    try {
      const value = await window.companion.export();
      const url = URL.createObjectURL(new Blob([value], { type: "application/json" }));
      const link = document.createElement("a"); link.href = url; link.download = "xilian-relationship.json"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }
  const taskLearningEnabled = snapshot?.relationship.learnTaskMethods ?? true;
  const sessionName = (conversationId: string) => sessions.find(session => session.id === conversationId)?.title || conversationId;
  const conversationNavigation = (window as typeof window & {
    chatStore?: { openInReactChatWindow?: (id: string) => Promise<unknown> };
  }).chatStore?.openInReactChatWindow;
  function editFollowup(item: CompanionFollowup) { setFollowup({ id: item.id, topic: item.topic, conversationId: item.conversationId, time: localTime(Math.max(item.nextEligibleAt, Date.now() + 3_600_000)) }); }
  async function saveFollowup() {
    if (await command({ type: "followup_save", ...(followup.id ? { id: followup.id } : {}), topic: followup.topic.trim(), conversationId: followup.conversationId, nextEligibleAt: new Date(followup.time).getTime() })) {
      setFollowup({ topic: "", conversationId: followup.conversationId, time: localTime(Date.now() + 3_600_000) });
    }
  }
  return <ConfigProvider componentDisabled={busy}><section className="cy-settings-section cy-companion"
    data-settings-search-loading={searchTarget ? !error && (!snapshot || !draft || !permissions || activeTab !== requestedTab) : undefined}
    aria-label="同一个昔涟">
    <div className="cy-settings-section__heading"><h2>同一个昔涟</h2><p>陪你聊天、一起工作、写代码或学习，都是昔涟。相处偏好跨模式共享，工具授权独立控制。</p></div>
    {error && <Alert type="error" showIcon title={error} action={<Button onClick={() => void reload()} disabled={busy}>重新加载</Button>} />}
    {notice && <Alert type="success" title={notice} closable onClose={() => setNotice("")} />}
    {conflictGroups.length > 0 && <Alert type="warning" showIcon title={`其他窗口也修改了${conflictGroups.join("、")}，你的草稿已保留。`}
      action={<div className="cy-companion__actions"><Button onClick={() => resolveConflicts(false)}>采用其他窗口的修改</Button><Button onClick={() => resolveConflicts(true)}>保留我的修改</Button></div>} />}
    {!snapshot || !draft || !permissions ? (!error && <Spin />) : <>
      <header className="cy-companion__status cy-life-hero">
        <img src={avatar} alt="" /><div><h2>昔涟 · Cyrene</h2>
          <Tag>{stages[snapshot.relationship.stage]}</Tag><Tag>模拟情绪 · {snapshot.affect.renderedFeeling}</Tag>{snapshot.relationship.paused && <Tag>关系模拟已暂停</Tag>}</div>
        {snapshot.bondProgress && <div className="cy-life-bond"><strong>羁绊 · {bondChapters[snapshot.bondProgress.chapter]}</strong>
          <span>{snapshot.bondProgress.score} / 600</span><progress aria-label="羁绊" value={Math.min(snapshot.bondProgress.score,600)} max={600}/></div>}
        <Button size="small" disabled={busy} onClick={() => void reload()}>刷新状态</Button>
      </header>
      <Tabs activeKey={activeTab} onChange={setActiveTab} renderTabBar={isNarrowScreen ? () => <label className="cy-companion__mobile-tabs">设置分组<Select aria-label="昔涟设置分组" value={activeTab} onChange={setActiveTab} options={[
        { value: "relationship", label: "相处与形象" },
        ...(hasLife ? [{value:"life", label:"独处时间"}] : []),
        { value: "followups", label: "具体跟进" },
        { value: "permissions", label: "能力与权限" }, { value: "history", label: "记录与修复" },
      ]} /></label> : undefined} items={[
        { key: "relationship", label: "相处与形象", children: <div className="cy-companion__stack">
          {hasLife && <button type="button" className="cy-companion__wide cy-life-entry" onClick={()=>setActiveTab("life")}>
            <Flower2 size={18}/>潮汐花圃<NotebookPen size={17}/>三日小刊
            <span>独处时间<ArrowRight size={15}/></span>
          </button>}
          <section className="cy-companion__block cy-companion__form">
            <h3 className="cy-companion__wide">{t("settingsFind.how")}</h3>
            <label data-settings-search-id="settingsFind.address">对你的称呼<Input aria-label="对你的称呼" maxLength={80} value={draft.userLabel} onChange={e => field("userLabel", e.target.value)} /></label>
            <label data-settings-search-id="settingsFind.tone">表达偏好<Select aria-label="表达偏好" value={draft.style} onChange={value => field("style", value)} options={[{ value: "natural", label: "原有昔涟风格" }, { value: "lively", label: "更活泼" }, { value: "gentle", label: "更温柔" }, { value: "concise", label: "更简洁" }]} /></label>
            <label data-settings-search-id="settingsFind.relation">关系契约<Select aria-label="关系契约" value={draft.relationshipMode} onChange={value => field("relationshipMode", value)} options={[{ value: "assistant", label: "事务助手：清晰、可执行" }, { value: "friend", label: "朋友：平等、自然" }, { value: "companion", label: "陪伴者：事务与日常兼顾" }, { value: "partner", label: "亲密伴侣：以边界和同意为前提" }]} /></label>
            <label className="cy-companion__switch" data-settings-search-id="settingsFind.affection">自然的亲昵表达<Switch aria-label="自然的亲昵表达" checked={draft.affection} onChange={value => field("affection", value)} /></label>
            <label className="cy-companion__wide" data-settings-search-id="settingsFind.closeness">相处程度 · {Math.round(draft.closeness * 100)} / 100<Slider aria-label="相处程度" min={0} max={100} value={Math.round(draft.closeness * 100)} onChange={value => field("closeness", value / 100)} /><span>由你选择，不因聊天次数或离开时间自动增减；不自动授予工具权限。</span></label>
            {snapshot.bondProgress && <div className="cy-companion__wide cy-companion__bond-progress"><strong>羁绊进度 · {bondChapters[snapshot.bondProgress.chapter]}</strong><span>{snapshot.bondProgress.score} 点；只会因明确的共同经历增加，不会因为沉默下降。</span><div role="progressbar" aria-label="羁绊进度" aria-valuemin={0} aria-valuemax={600} aria-valuenow={Math.min(600, snapshot.bondProgress.score)} style={{ height: 8, borderRadius: 999, background: "var(--rb-border-subtle, #ece8ec)", overflow: "hidden" }}><span style={{ display: "block", height: "100%", width: `${Math.min(100, snapshot.bondProgress.score / 6)}%`, background: "var(--rb-accent, #ff5b8a)" }} /></div><span>已解锁：{snapshot.bondProgress.unlockedMilestones.map(item => bondMilestones[item as keyof typeof bondMilestones] ?? item).join("、")}</span>{snapshot.bondProgress.recentAwards.length > 0 && <span>最近奖励：{snapshot.bondProgress.recentAwards.slice(-3).reverse().map(award => `+${award.delta} ${award.summary}`).join("；")}</span>}<Button size="small" danger disabled={busy} onClick={() => setConfirm({ type: "reset_bond_progress" })}>重置羁绊进度</Button></div>}
            <p className="cy-companion__wide">沿用昔涟现有的形象与语言习惯。情绪是表达线索，不代表真人感受，也不会改变办事能力。</p>
          </section>
          <section className="cy-companion__block cy-companion__form">
            <h3 className="cy-companion__wide">{t("settingsFind.continuity")}</h3>
            <label data-settings-search-id="settingsFind.recordClues" className="cy-companion__switch">记录本轮关系线索<Switch aria-label="记录本轮关系线索" checked={draft.recordHistory} onChange={value => field("recordHistory", value)} /></label>
            <label className="cy-companion__switch" data-settings-search-id="settingsFind.learnPreference">记住聊天偏好<Switch aria-label="记住聊天偏好" checked={draft.learnConversationStyle ?? true} onChange={value => field("learnConversationStyle", value)} /></label>
            <label className="cy-companion__switch" data-settings-search-id="settingsFind.learnStyle">跨对话学习说话习惯<Switch aria-label="跨对话学习说话习惯" checked={!!draft.learnPrivateExpressions} onChange={v=>field("learnPrivateExpressions",v)} /></label>
            <label data-settings-search-id="companionContinuity.story" className="cy-companion__switch">{t("companionContinuity.story")}
              <Switch aria-label={t("companionContinuity.story")} checked={draft.storyRecall ?? true} onChange={value => field("storyRecall", value)} />
            </label>
            <label data-settings-search-id="companionContinuity.scope" className="cy-companion__wide">{t("companionContinuity.scope")}
              <Select aria-label={t("companionContinuity.scope")} value={draft.conversationContinuity ?? "conversation"}
                onChange={value => field("conversationContinuity", value)}
                options={([ "off", "conversation", "recipient" ] as const).map(value => ({ value, label: t(`companionContinuity.${value}`) }))} />
              <span>{t("companionContinuity.help")}</span>
              {draft.conversationContinuity === "recipient" && <span>{t("companionContinuity.extra")}</span>}
              {draft.conversationContinuity !== "off" && (!draft.recordHistory || draft.paused) && <span>{t("companionContinuity.inactive")}</span>}
            </label>
            <p className="cy-companion__wide">关闭关系记录不影响原始聊天历史或已启用的长期记忆。长期记忆可以在“记忆”中设置。</p>
          </section>
          <section className="cy-companion__block cy-companion__form">
            <h3 className="cy-companion__wide">{t("settingsFind.shared")}</h3>
            <label className="cy-companion__switch" data-settings-search-id="settingsFind.care">主动关怀<Switch aria-label="主动关怀" checked={draft.proactiveLifeEnabled} onChange={value => field("proactiveLifeEnabled", value)} /></label>
            <label data-settings-search-id="settingsFind.pause" className="cy-companion__switch">暂停关系模拟及主动关怀<Switch aria-label="暂停关系模拟及主动关怀" checked={draft.paused} onChange={value => field("paused", value)} /></label>
            <p className="cy-companion__wide">在“聊天与主动消息”里启用主动聊天后，昔涟会在合适的时候偶尔发一句日常关心，也可以跟进共同目标和重要时刻。重要时刻可写“MM-DD 名称”（每年）或“YYYY-MM-DD 名称”（单次）。精确时间提醒请使用定时任务。</p>
            <label className="cy-companion__wide" data-settings-search-id="settingsFind.selfie">主动发自拍<Select aria-label="主动发自拍" value={draft.selfieFrequency ?? "normal"} onChange={value => field("selfieFrequency", value)} options={[{ value: "off", label: "关闭" }, { value: "low", label: "偶尔（每周一两次）" }, { value: "normal", label: "适中（每天最多一次主动）" }, { value: "high", label: "多一点（每天最多两次主动）" }]} /><span>微信私聊里，聊到想念、开心或需要打气时，昔涟会挑合适的时候发自拍。需要在模型设置里开启图片生成；仅限陪伴者和亲密伴侣，且开启亲昵表达。</span></label>
            <label className="cy-companion__wide" data-settings-search-id="settingsFind.goals">
              {t("settingsFind.goals")}
              <Input.TextArea aria-label={t("settingsFind.goals")} autoSize={{ minRows: 2, maxRows: 6 }}
                value={draft.sharedGoals.join("\n")} onChange={e => field("sharedGoals", e.target.value.split("\n"))}
                placeholder="每行一项，最多 30 项，每项 200 字" />
            </label>
            <label className="cy-companion__wide" data-settings-search-id="settingsFind.milestones">
              {t("settingsFind.milestones")}
              <Input.TextArea aria-label={t("settingsFind.milestones")} autoSize={{ minRows: 2, maxRows: 6 }}
                value={draft.milestones.join("\n")} onChange={e => field("milestones", e.target.value.split("\n"))}
                placeholder="每行一项，最多 30 项，每项 200 字" />
            </label>
            <label className="cy-companion__wide" data-settings-search-id="settingsFind.boundaries">
              {t("settingsFind.boundaries")}
              <Input.TextArea aria-label={t("settingsFind.boundaries")} autoSize={{ minRows: 2, maxRows: 6 }}
                value={draft.boundaries.join("\n")} onChange={e => field("boundaries", e.target.value.split("\n"))}
                placeholder="每行一项，最多 30 项，每项 200 字" />
            </label>
            <label className="cy-companion__wide" data-settings-search-id="settingsFind.interests">昔涟的兴趣与品味<Input.TextArea aria-label="昔涟的兴趣与品味" autoSize={{ minRows: 2, maxRows: 6 }} value={draft.tasteNotes.join("\n")} onChange={e => field("tasteNotes", e.target.value.split("\n"))} placeholder="每行一项，最多 30 项，每项 120 字；例如：喜欢雨天、蓝色和把复杂问题讲清楚" /></label>
            <label data-settings-search-id="settingsFind.journal" className="cy-companion__switch cy-companion__wide">虚构角色小记<Switch aria-label="虚构角色小记" checked={draft.innerLifeEnabled} onChange={value => field("innerLifeEnabled", value)} /></label>
            <p className="cy-companion__wide">保存后，可在「独处时间」里单独开启。开启独处后，原来每天最多一条的虚构小记会停写，旧记录保留。</p>
          </section>
          <details className="cy-companion__block">
            <summary data-settings-search-id="settingsFind.intimacy">{t("settingsFind.intimacy")}</summary>
            <div className="cy-companion__form">
              {draft.relationshipMode === "partner" && <div className="cy-companion__wide cy-companion__form">
                <label className="cy-companion__switch">伴侣性欲状态<Switch aria-label="伴侣性欲状态" disabled={busy || !draft.affection} checked={!!draft.desireEnabled} onChange={v=>field("desireEnabled",v)} /></label>
                {draft.affection && draft.desireEnabled && <><label className="cy-companion__switch">允许在私聊时主动调情<Switch aria-label="主动调情" checked={!!draft.desireInitiative} onChange={v=>field("desireInitiative",v)} /></label>
                </>}
              </div>}
              {snapshot.desireState ? <CompanionDesireControls state={snapshot.desireState} busy={busy} command={command} />
                : <p className="cy-companion__wide">当前服务尚未提供统一性欲状态，请更新并重启服务后使用数值设置。</p>}
              {snapshot.desireState?.frozen ? <p className="cy-companion__wide">暂停时隐藏亲密互动历史；恢复后可继续查看已有记录。</p>
                : <DesireHistory samples={snapshot.desireHistory ?? []} sessionName={sessionName} />}
            </div>
          </details>
          <div className="cy-companion__actions cy-companion__save-holder"><Button type="primary" loading={busy} onClick={() => void command({ type: "preferences", patch: { ...draft, sharedGoals: lines(draft.sharedGoals.join("\n")), milestones: lines(draft.milestones.join("\n")), boundaries: lines(draft.boundaries.join("\n")), tasteNotes: lines(draft.tasteNotes.join("\n")) } })}>保存相处偏好</Button><Button danger disabled={busy} onClick={() => setConfirm({ type: "reset_relationship" })}>重置关系</Button></div>
          <section className="cy-companion__block" aria-labelledby="cy-companion-learned-preferences">
            <h3 data-settings-search-id="settingsFind.learned" id="cy-companion-learned-preferences">已记住的聊天偏好</h3>
            <p>{t("companionLearning.scopeHelp")}</p>
            <p>情境偏好只在你明确说正在倾诉、专心做事或庆祝时应用；不会改变你们选择的相处关系。临时要求只影响当轮。</p>
            {snapshot.learningSourceStatus && <Alert type="warning" title={t("companionLearning.sourceUnavailable")} />}
            {(snapshot.preferenceStates ?? snapshot.learnedPreferences)?.length ? (snapshot.preferenceStates ?? snapshot.learnedPreferences)!.map(item => {
              const session = sessionName(item.conversationId);
              const label = "preference" in item && item.preference === "default" ? t("companionLearning.restoreDefault") : (item.direction === "more" ? morePreferenceLabels : learnedPreferenceLabels)[item.topic];
              return <article className="cy-companion__record" key={`${item.conversationId}:${item.topic}:${item.context ?? "all"}:${item.situation ?? "all"}:${"status" in item ? item.status : "active"}`}>
                <div><strong>{label}</strong>{"status" in item && <Tag>{t(`companionLearning.${item.status}`)}</Tag>}<p>{session} · {preferenceContextLabels[item.context ?? "all"]}{item.situation ? ` · ${preferenceSituationLabels[item.situation]}` : ""} · {item.intensity === "strong" ? "明确偏好" : "温和偏好"}</p><time>{new Date(item.updatedAt).toLocaleString()}</time></div>
                <div className="cy-companion__actions">
                {conversationNavigation && <Button size="small" onClick={() => {
                  setError("");
                  void conversationNavigation(item.conversationId).catch(reason => setError(String(reason)));
                }}>打开来源会话</Button>}
                <Button size="small" danger disabled={busy} aria-label={`忘记${session}中的“${label}”偏好${item.context && item.context !== "all" ? `（${preferenceContextLabels[item.context]}）` : ""}${item.situation ? `（${preferenceSituationLabels[item.situation]}）` : ""}`} onClick={() => setConfirm({
                  type: "forget_learned_preference",
                  conversationId: item.conversationId,
                  topic: item.topic,
                  context: item.context ?? "all",
                  ...(item.situation ? { situation: item.situation } : {}),
                })}>忘记</Button>
                </div>
              </article>;
            }) : <p>暂时还没有记住聊天偏好。</p>}
          </section>
        </div> },
        ...(hasLife ? [{key:"life", label:"独处时间", children:activeTab==="life" && <PersonalLifePanel revision={snapshot.revision}/>}] : []),
        { key: "followups", label: "具体跟进", children: <div className="cy-companion__form">
          <p className="cy-companion__wide">把希望昔涟之后关心的一件事记在这里。到达最早时间后，还会遵守主动聊天开关、评分、勿扰和渠道设置；不是精确定时提醒。微信或飞书只跟进当前绑定会话的事项。</p>
          {(!draft.proactiveLifeEnabled || draft.paused) && <Alert className="cy-companion__wide" type="info" title="当前未开启具体事项关怀。请在“相处与形象”开启主动关怀，并在“聊天与主动消息”中启用主动聊天。" />}
          <label className="cy-companion__wide" data-settings-search-id="settingsFind.followups">事项名称<Input aria-label="跟进事项名称" value={followup.topic} maxLength={200} placeholder="例如：论文答辩" onChange={e => setFollowup({ ...followup, topic: e.target.value })} /></label>
          <label>绑定会话<Select aria-label="跟进绑定会话" showSearch optionFilterProp="label" value={followup.conversationId || undefined} onChange={conversationId => setFollowup({ ...followup, conversationId })} options={[...sessions.map(item => ({ value: item.id, label: item.title || item.id })), ...(followup.conversationId && !sessions.some(item => item.id === followup.conversationId) ? [{ value: followup.conversationId, label: followup.conversationId }] : [])]} /></label>
          <label>最早跟进时间<Input aria-label="最早跟进时间" type="datetime-local" value={followup.time} onChange={e => setFollowup({ ...followup, time: e.target.value })} /></label>
          <div className="cy-companion__actions cy-companion__wide"><Button type="primary" disabled={busy || !followup.topic.trim() || !followup.conversationId || !followup.time} onClick={() => void saveFollowup()}>{followup.id ? "保存并重新约时间" : "添加跟进事项"}</Button>{followup.id && <Button disabled={busy} onClick={() => setFollowup({ topic: "", conversationId: "", time: localTime(Date.now() + 3_600_000) })}>取消编辑</Button>}</div>
          <p className="cy-companion__wide">发出一次后等待你回复，不会因为没有回复而反复催促。可在这里完成、暂停、取消或重新约时间。明确回复“事项名称已完成”或“事项名称不要再问了”也会关闭该事项；含糊表达不会自动猜测。</p>
          <div className="cy-companion__wide">{!(snapshot.followups?.length) ? <p>暂无具体跟进事项。</p> : snapshot.followups.map(item => <article className="cy-companion__record" key={item.id}>
            <div><strong>{item.topic}</strong> <Tag>{followupStatuses[item.status]}</Tag><p>会话：{sessionName(item.conversationId)}</p><small>最早：{new Date(item.nextEligibleAt).toLocaleString()}{item.lastAskedAt ? ` · 上次关心：${new Date(item.lastAskedAt).toLocaleString()}` : ""}</small>{item.resolutionReason && <p>{item.resolutionReason}</p>}</div>
            <div className="cy-companion__actions"><Button size="small" disabled={busy} onClick={() => editFollowup(item)}>编辑 / 再约时间</Button>{item.status !== "completed" && <Button size="small" disabled={busy} onClick={() => void command({ type: "followup_status", id: item.id, conversationId: item.conversationId, status: "completed" })}>完成</Button>}{item.status === "active" && <Button size="small" disabled={busy} onClick={() => void command({ type: "followup_status", id: item.id, conversationId: item.conversationId, status: "paused" })}>暂停</Button>}{item.status !== "cancelled" && <Button size="small" disabled={busy} onClick={() => void command({ type: "followup_status", id: item.id, conversationId: item.conversationId, status: "cancelled" })}>取消</Button>}</div>
          </article>)}</div>
        </div> },
        { key: "permissions", label: "能力与权限", children: <div className="cy-companion__form">
          <p className="cy-companion__wide">这些限制作用于 Windows、Web、渠道和子任务的工具调用。它们不会提高现有文件权限；目录授权仍在“工具配置”中设置。外部渠道选择“后台直接执行工具”时不会等待 Web 审批，但暂停和禁止调用仍会即时生效。暂停不能撤销已经执行的操作，也不能隔离同进程运行的可信插件。</p>
          <label data-settings-search-id="settingsFind.permissions">能力范围<Select aria-label="能力范围" value={permissions.preset} onChange={preset => setPermissions({ ...permissions, preset })} options={[{ value: "inherit", label: "沿用现有授权" }, { value: "companion", label: "仅无副作用的基础工具" }, { value: "basic", label: "基础查询（只读文件与网络）" }, { value: "shared_life", label: "日常协作（写文件按原权限，其余审批）" }, { value: "full", label: "完整能力（写入、外发及未知操作需确认）" }]} /></label>
          <label className="cy-companion__switch">暂停新工具调用<Switch aria-label="暂停新工具调用" checked={permissions.paused} onChange={paused => setPermissions({ ...permissions, paused })} /></label>
          <label className="cy-companion__wide" data-settings-search-id="settingsFind.blocked">禁止调用<Select aria-label="禁止调用" mode="multiple" showSearch optionFilterProp="label" value={permissions.deniedTools} onChange={deniedTools => setPermissions({ ...permissions, deniedTools })} options={tools.map(tool => ({ value: tool.id, label: `${tool.name} · ${tool.id} · ${tool.risk ?? "未知"} / ${tool.effectKind ?? "未知"}` }))} /></label>
          <label className="cy-companion__wide" data-settings-search-id="settingsFind.approval">每次确认<Select aria-label="每次确认" mode="multiple" showSearch optionFilterProp="label" value={permissions.confirmTools} onChange={confirmTools => setPermissions({ ...permissions, confirmTools })} options={tools.map(tool => ({ value: tool.id, label: `${tool.name} · ${tool.id}` }))} /></label>
          <p className="cy-companion__wide">桌面和 Web 普通运行会遵守“每次确认”；外部渠道选择后台执行时不会把确认卡投到 Web 等待。已有的工具轨迹与执行账本继续记录实际调用结果。</p>
          <div className="cy-companion__wide"><Button type="primary" loading={busy} onClick={() => void command({ type: "permissions", patch: permissions })}>保存能力限制</Button></div>
          <section className="cy-companion__wide" aria-labelledby="companion-task-learning-heading">
            <h3 id="companion-task-learning-heading">做事经验</h3>
            <p>昔涟会记住在工作区验证有效的查找、阅读、修复和产物检查方法，遇到符合条件的同类任务时用上。</p>
            <div className="cy-companion__actions">
              <label className="cy-companion__switch" data-settings-search-id="settingsFind.experience">从办事结果学习<Switch aria-label="从办事结果学习" checked={taskLearningDraft ?? taskLearningEnabled} disabled={busy} onChange={value => setTaskLearningDraft(value === taskLearningEnabled ? undefined : value)} /></label>
              <Button disabled={busy || taskLearningDraft === undefined} onClick={() => void saveTaskLearning()}>保存学习设置</Button>
            </div>
            {taskLearningEnabled && (snapshot.relationship.paused || !snapshot.relationship.recordHistory) && <p>相处与形象设置已暂停记录，做事经验暂时停用。</p>}
            {(snapshot.taskLearningStates ?? snapshot.taskLessons)?.length ? (snapshot.taskLearningStates ?? snapshot.taskLessons)!.map(item => {
              const workspace = `工作区 ${item.workspaceKey.slice(0, 8)}`;
              const task = taskLabels[item.task];
              const method = taskMethodLabels[item.method];
              return <article className="cy-companion__record" key={`${item.workspaceKey}:${item.task}:${item.method}:${JSON.stringify(item.conditions ?? null)}`}>
                <div><strong>{method}</strong>{"status" in item && <Tag>{t(`companionLearning.${item.status}`)}</Tag>}{"pauseReason" in item && item.pauseReason === "recent_failure" && <p>{t("companionLearning.reverification")}</p>}<p>{task} · {workspace} · 已验证 {item.confirmations} 次</p><time>{new Date(item.updatedAt).toLocaleString()}</time></div>
                <Button size="small" danger disabled={busy} aria-label={`忘记${workspace}中${task}的方法“${method}”`} onClick={() => setConfirm({
                  type: "forget_task_method",
                  workspaceKey: item.workspaceKey,
                  task: item.task,
                  method: item.method,
                })}>忘记</Button>
              </article>;
            }) : <p>暂时还没有做事经验。</p>}
          </section>
        </div> },
        { key: "history", label: "记录与修复", children: <div className="cy-companion__form">
          <p className="cy-companion__wide">自动线索可能误判，可删除。这里管理关系派生记录；聊天原文、向量记忆、Wiki、摘要及你自行保存的导出文件仍分别在原有入口管理。</p>
          <label className="cy-companion__wide" data-settings-search-id="settingsFind.history">新的修复约定<Input.TextArea aria-label="新的修复约定" value={repair} maxLength={500} onChange={e => setRepair(e.target.value)} placeholder="例如：先回应我的问题，不要替我推测情绪。" /></label>
          <div className="cy-companion__actions cy-companion__wide"><Button disabled={busy || !repair.trim()} onClick={() => void command({ type: "repair", note: repair })}>记录约定</Button><Button disabled={busy} onClick={() => void exportData()}>导出关系数据</Button><Button danger disabled={busy} onClick={() => setConfirm({ type: "clear_history" })}>清空关系记录</Button></div>
          <div className="cy-companion__wide">
            {(snapshot.repairCases?.length ?? 0) > 0 && <><h3>修复事项</h3>{snapshot.repairCases!.map((item: RepairCase) => <article className="cy-companion__record" key={item.id}><div><Tag>{repairStatuses[item.status]}</Tag><time>{new Date(item.updatedAt).toLocaleString()}</time><p>{item.note}</p>{item.resolutionNote && <small>{item.resolutionNote}</small>}</div><div className="cy-companion__actions"><Button size="small" disabled={busy || item.status === "resolved"} onClick={() => void command({ type: "repair_status", id: item.id, status: "resolved", resolutionNote: "用户确认已解决" })}>标记已解决</Button><Button size="small" disabled={busy || item.status === "dismissed"} onClick={() => void command({ type: "repair_status", id: item.id, status: "dismissed" })}>忽略</Button></div></article>)}</>}
            {(snapshot.commitments?.length ?? 0) > 0 && <><h3>助手承诺</h3>{snapshot.commitments!.map((item: CompanionCommitment) => <article className="cy-companion__record" key={item.id}><div><Tag>{commitmentStatuses[item.status]}</Tag><time>{new Date(item.updatedAt).toLocaleString()}</time><p>{item.promise}</p>{item.evidence && <small>凭据：{item.evidence}</small>}</div><div className="cy-companion__actions"><Button size="small" disabled={busy || item.status === "fulfilled"} onClick={() => void command({ type: "commitment_status", id: item.id, status: "fulfilled", evidence: "用户在设置中确认" })}>标记已兑现</Button><Button size="small" disabled={busy} onClick={() => void command({ type: "commitment_status", id: item.id, status: "cancelled" })}>取消</Button><Button size="small" danger disabled={busy} onClick={() => void command({ type: "commitment_delete", id: item.id })}>删除</Button></div></article>)}</>}
            {snapshot.records.length === 0 && (snapshot.repairCases?.length ?? 0) === 0 && (snapshot.commitments?.length ?? 0) === 0 ? <p>暂无关系记录。</p> : snapshot.records.map(record => <article className="cy-companion__record" key={record.id}><div><Tag>{recordKinds[record.kind as keyof typeof recordKinds] ?? record.kind}</Tag><time>{new Date(record.at).toLocaleString()}</time><p>{record.text}</p>{record.conversationId && <small>来源会话：{record.conversationId}{record.sourceEventId ? ` · 事件：${record.sourceEventId}` : ""}</small>}</div><Button size="small" danger disabled={busy} onClick={() => setConfirm({ type: "delete_record", id: record.id })}>删除</Button></article>)}
          </div>
        </div> },
      ]} />
    </>}
    <Modal open={Boolean(confirm)} title={confirm && confirmationCopy[confirm.type].title} onCancel={() => setConfirm(undefined)} onOk={() => confirm && void command(confirm)} okText="确认" cancelText="取消" confirmLoading={busy} okButtonProps={{ danger: true }}><p>{confirm && confirmationCopy[confirm.type].detail}</p></Modal>
  </section></ConfigProvider>;
}
