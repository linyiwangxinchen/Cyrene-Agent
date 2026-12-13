import { useEffect, useRef, useState } from "react";
import type { CompanionCommand, CompanionPermissions, CompanionSnapshot, RelationshipPreferences } from "../../../../shared/companion";
import { reconcileSettingsDraft, resolveSettingsConflicts, settingsDraftPatch, type SettingsDraft } from "./companion-settings-drafts";

export type CompanionSettingsCommand = CompanionCommand extends infer T ? T extends CompanionCommand ? Omit<T, "expectedRevision"> : never : never;
export const COMPANION_SETTINGS_REFRESH_MS = 15_000;
type LearningPreferences = { learnTaskMethods: boolean };
interface ViewState {
  snapshot?: CompanionSnapshot;
  relationship?: SettingsDraft<RelationshipPreferences>;
  permissions?: SettingsDraft<CompanionPermissions>;
  learning?: SettingsDraft<LearningPreferences>;
  busy: boolean;
  error: string;
  notice: string;
}
function preferences(snapshot: CompanionSnapshot): RelationshipPreferences {
  const r = snapshot.relationship;
  return { userLabel: r.userLabel ?? "", closeness: r.closeness, sharedGoals: [...r.sharedGoals], milestones: [...r.milestones],
    boundaries: [...r.boundaries], tasteNotes: [...r.tasteNotes], paused: r.paused, recordHistory: r.recordHistory,
    style: r.style, affection: r.affection, desireEnabled: r.desireEnabled ?? false, desireInitiative: r.desireInitiative ?? false,
    innerLifeEnabled: r.innerLifeEnabled, proactiveLifeEnabled: r.proactiveLifeEnabled, relationshipMode: r.relationshipMode ?? "companion",
    learnConversationStyle: r.learnConversationStyle ?? true, learnPrivateExpressions: !!r.learnPrivateExpressions,
    storyRecall: r.storyRecall ?? true, conversationContinuity: r.conversationContinuity ?? "conversation",
    selfieFrequency: r.selfieFrequency ?? "normal" };
}

export function useCompanionSettings() {
  const [state, render] = useState<ViewState>({ busy: false, error: "", notice: "" });
  const current = useRef(state);
  const alive = useRef(false);
  const sequence = useRef(0);
  const reading = useRef(false);
  const readError = useRef<string | undefined>(undefined);
  function update(next: ViewState) {
    if (!alive.current) return;
    current.current = next;
    render(next);
  }
  function accept(snapshot: CompanionSnapshot, acknowledged?: CompanionSettingsCommand) {
    const before = current.current;
    if (before.snapshot && snapshot.revision < before.snapshot.revision) return;
    const relationship = preferences(snapshot);
    const relationshipKeys = acknowledged?.type === "reset_relationship" ? Object.keys(relationship)
      : acknowledged?.type === "preferences" ? Object.keys(acknowledged.patch) : [];
    const permissionKeys = acknowledged?.type === "permissions" ? Object.keys(acknowledged.patch) : [];
    update({ ...before, snapshot,
      relationship: reconcileSettingsDraft(before.relationship, relationship, relationshipKeys),
      permissions: reconcileSettingsDraft(before.permissions, { ...snapshot.permissions }, permissionKeys),
      learning: reconcileSettingsDraft(before.learning, { learnTaskMethods: snapshot.relationship.learnTaskMethods ?? true },
        acknowledged?.type === "reset_relationship" ? ["learnTaskMethods"] : relationshipKeys),
    });
  }
  async function reload(manual = true) {
    if (!alive.current || current.current.busy || reading.current) return;
    const request = ++sequence.current;
    reading.current = true;
    if (manual) update({ ...current.current, busy: true, error: "", notice: "" });
    try {
      const snapshot = await window.companion.get();
      if (alive.current && request === sequence.current) {
        accept(snapshot);
        if (readError.current && current.current.error === readError.current) update({ ...current.current, error: "" });
        readError.current = undefined;
      }
    } catch (reason) {
      if (alive.current && request === sequence.current) {
        readError.current = String(reason instanceof Error ? reason.message : reason);
        update({ ...current.current, error: readError.current });
      }
    } finally {
      if (request === sequence.current) {
        reading.current = false;
        if (alive.current && manual) update({ ...current.current, busy: false });
      }
    }
  }
  useEffect(() => {
    alive.current = true;
    if (!window.companion) update({ ...current.current, error: "关系管理接口不可用，请更新并重启服务。" });
    else void reload(false);
    const timer = setInterval(() => { if (window.companion) void reload(false); }, COMPANION_SETTINGS_REFRESH_MS);
    return () => { alive.current = false; ++sequence.current; reading.current = false; clearInterval(timer); };
  }, []);

  function setBusy(busy: boolean) {
    if (busy) { ++sequence.current; reading.current = false; }
    update({ ...current.current, busy });
  }
  async function command(input: CompanionSettingsCommand, preserveDraftNotice?: string): Promise<CompanionSnapshot | undefined> {
    const before = current.current;
    if (!alive.current || before.busy || !before.snapshot) return;
    let value = input;
    if (value.type === "preferences" || value.type === "permissions") {
      const draft = value.type === "permissions" ? before.permissions : before.relationship;
      const learning = value.type === "preferences" && Object.hasOwn(value.patch, "learnTaskMethods") ? before.learning : undefined;
      const dirty = value.type === "permissions" ? settingsDraftPatch(before.permissions)
        : { ...settingsDraftPatch(before.relationship), ...settingsDraftPatch(learning) };
      const patch = Object.fromEntries(Object.entries(value.patch).filter(([key]) => Object.hasOwn(dirty, key)));
      if ([...(draft?.conflicts ?? []), ...(learning?.conflicts ?? [])].some(key => Object.hasOwn(patch, key))) {
        update({ ...before, error: "同一设置也在其他窗口修改了，请先选择保留哪一份修改。" });
        return;
      }
      if (!Object.keys(patch).length) { update({ ...before, notice: "没有未保存的修改。" }); return before.snapshot; }
      value = { ...value, patch } as CompanionSettingsCommand;
    }
    const request = ++sequence.current;
    reading.current = false;
    update({ ...before, busy: true, error: "", notice: "" });
    try {
      const updated = await window.companion.update({ ...value, expectedRevision: before.snapshot.revision } as CompanionCommand);
      if (!alive.current || request !== sequence.current) return;
      accept(updated, value);
      const notice = value.type === "forget_learned_preference" ? "已忘记这项聊天偏好。"
        : value.type === "forget_task_method" ? "已忘记这项做事经验。"
          : preserveDraftNotice ?? (value.type === "preferences" || value.type === "reset_relationship"
            ? "已保存，下次回应会使用当前设置。" : "已保存。");
      update({ ...current.current, notice });
      return updated;
    } catch (reason) {
      if (!alive.current || request !== sequence.current) return;
      update({ ...current.current, error: String(reason instanceof Error ? reason.message : reason) });
      // Read the authoritative revision after a conflict/failure. Dirty fields are
      // still compared to their original values, rather than blessed by a new revision.
      try {
        const latest = await window.companion.get();
        if (alive.current && request === sequence.current) accept(latest);
      } catch { /* Keep the draft and the original save error available for retry. */ }
      return;
    } finally {
      if (alive.current && request === sequence.current) update({ ...current.current, busy: false });
    }
  }
  function field<K extends keyof RelationshipPreferences>(key: K, value: RelationshipPreferences[K]) {
    const before = current.current;
    if (before.busy || !before.relationship) return;
    update({ ...before, relationship: { ...before.relationship, value: { ...before.relationship.value, [key]: value } }, notice: "" });
  }
  function setPermissions(value: CompanionPermissions) {
    const before = current.current;
    if (before.busy || !before.permissions) return;
    update({ ...before, permissions: { ...before.permissions, value }, notice: "" });
  }
  function setTaskLearningDraft(value: boolean | undefined) {
    const before = current.current;
    if (before.busy || !before.learning) return;
    update({ ...before, learning: { ...before.learning, value: { learnTaskMethods: value ?? before.learning.base.learnTaskMethods } }, notice: "" });
  }
  function resolveConflicts(keepMine: boolean) {
    const before = current.current;
    if (before.busy || !before.snapshot) return;
    update({ ...before, error: "", notice: keepMine ? "已保留你的修改，确认后可再保存。" : "已采用其他窗口修改的字段。",
      relationship: before.relationship && resolveSettingsConflicts(before.relationship, preferences(before.snapshot), keepMine),
      permissions: before.permissions && resolveSettingsConflicts(before.permissions, before.snapshot.permissions, keepMine),
      learning: before.learning && resolveSettingsConflicts(before.learning, { learnTaskMethods: before.snapshot.relationship.learnTaskMethods ?? true }, keepMine),
    });
  }
  return { snapshot: state.snapshot, draft: state.relationship?.value, permissions: state.permissions?.value,
    taskLearningDraft: settingsDraftPatch(state.learning).learnTaskMethods,
    conflictGroups: [state.relationship?.conflicts.length ? "相处偏好" : "", state.permissions?.conflicts.length ? "能力限制" : "", state.learning?.conflicts.length ? "学习设置" : ""].filter(Boolean),
    busy: state.busy, error: state.error, notice: state.notice,
    setError: (error: string) => update({ ...current.current, error }),
    setNotice: (notice: string) => update({ ...current.current, notice }),
    field, setPermissions, setTaskLearningDraft, setBusy, reload, command, resolveConflicts,
  };
}
