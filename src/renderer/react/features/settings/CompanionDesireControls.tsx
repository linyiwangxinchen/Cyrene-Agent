import { useEffect, useRef, useState } from "react";
import { Alert, Button, InputNumber, Slider, Tag } from "antd";
import type { CompanionDesireState, CompanionSnapshot } from "../../../../shared/companion";
import type { CompanionSettingsCommand } from "./use-companion-settings";
import { reconcileSettingsDraft, resolveSettingsConflicts, settingsDraftPatch, type SettingsDraft } from "./companion-settings-drafts";

type ConfigDraft = { growthPerHour: number | null; ceiling: number | null };
const configuration = (state: CompanionDesireState): ConfigDraft => ({ growthPerHour: state.growthPerHour, ceiling: state.ceiling });
const pauseReasons = { disabled: "伴侣性欲状态已关闭", paused: "关系模拟已暂停", relationship: "当前不是亲密伴侣模式", affection: "亲昵表达已关闭" };

export function CompanionDesireControls({ state, busy, command }: {
  state: CompanionDesireState;
  busy: boolean;
  command(value: CompanionSettingsCommand, notice?: string): Promise<CompanionSnapshot | undefined>;
}) {
  const [valueDraft, setValueDraft] = useState<number | null>();
  const [config, setConfig] = useState<SettingsDraft<ConfigDraft>>(() => reconcileSettingsDraft(undefined, configuration(state)));
  const currentConfig = useRef(config);
  function updateConfig(next: SettingsDraft<ConfigDraft>) { currentConfig.current = next; setConfig(next); }
  useEffect(() => {
    updateConfig(reconcileSettingsDraft(currentConfig.current, configuration(state)));
  }, [state.growthPerHour, state.ceiling]);
  const value = valueDraft === undefined ? state.value : valueDraft;
  const valueValid = typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
  const configValid = typeof config.value.growthPerHour === "number" && Number.isFinite(config.value.growthPerHour)
    && config.value.growthPerHour >= 0 && config.value.growthPerHour <= 20
    && typeof config.value.ceiling === "number" && Number.isInteger(config.value.ceiling) && config.value.ceiling >= 0 && config.value.ceiling <= 100;
  async function setValue() {
    if (busy || !valueValid) return;
    if (await command({ type: "desire_set_value", value: value! }, "已设置并锁定，直到你明确解除锁定。")) setValueDraft(undefined);
  }
  async function unlock() {
    if (busy) return;
    if (await command({ type: "desire_unlock" }, "已解除锁定，恢复自然变化。")) setValueDraft(undefined);
  }
  async function saveConfig() {
    if (busy || !configValid || config.conflicts.length) return;
    const updated = await command({ type: "desire_configure", growthPerHour: config.value.growthPerHour!, ceiling: config.value.ceiling! }, "已保存自然变化设置，锁定状态保持不变。");
    if (updated?.desireState) updateConfig(reconcileSettingsDraft(undefined, configuration(updated.desireState)));
  }
  function editConfig(key: keyof ConfigDraft, value: number | null) {
    if (!busy) updateConfig({ ...currentConfig.current, value: { ...currentConfig.current.value, [key]: value } });
  }
  return <section className="cy-companion__wide cy-companion__desire" aria-label="性欲值设置">
    <div className="cy-companion__status"><strong>当前性欲值</strong><output aria-label="当前性欲值">{state.value}/100</output>
      <Tag color={state.mode === "locked" ? "purple" : "blue"}>{state.mode === "locked" ? "已锁定" : "自动"}</Tag>
      {state.frozen && <Tag>暂停 · {state.frozenReason ? pauseReasons[state.frozenReason] : "暂不自然变化"}</Tag>}
    </div>
    <p>这是昔涟在本人私聊中的统一状态。手动设置后会锁定；时间流逝和新互动都不会改动锁定值。</p>
    <label>手动性欲值<div className="cy-companion__desire-value">
      <Slider ariaLabelForHandle="手动性欲值滑块" min={0} max={100} step={1} value={value ?? state.value} disabled={busy} onChange={next => { if (!busy) setValueDraft(next); }} />
      <InputNumber aria-label="手动性欲值" min={0} max={100} precision={0} value={value} disabled={busy} onChange={next => { if (!busy) setValueDraft(next); }} />
    </div></label>
    <div className="cy-companion__actions">
      <Button type="primary" disabled={busy || !valueValid} onClick={() => void setValue()}>设置并锁定</Button>
      <Button disabled={busy || state.mode !== "locked"} onClick={() => void unlock()}>解除锁定，恢复自然变化</Button>
    </div>
    <p>自然增长：每小时 {state.growthPerHour} 点，自动模式上限 {state.ceiling}（也用于互动变化）。暂停时不增长；手动值高于上限时，解除锁定也不会立即降低。</p>
    <div className="cy-companion__desire-config">
      <label>自然增长速度（点/小时）<InputNumber aria-label="自然增长速度" min={0} max={20} step={0.5} value={config.value.growthPerHour} disabled={busy} onChange={next => editConfig("growthPerHour", next)} /></label>
      <label>自动模式上限<InputNumber aria-label="自动模式上限" min={0} max={100} precision={0} value={config.value.ceiling} disabled={busy} onChange={next => editConfig("ceiling", next)} /></label>
    </div>
    {config.conflicts.length > 0 && <Alert type="warning" title="自然变化设置也在其他窗口修改了，你的草稿已保留。" action={<div className="cy-companion__actions">
      <Button onClick={() => updateConfig(resolveSettingsConflicts(currentConfig.current, configuration(state), false))}>采用最新自然设置</Button>
      <Button onClick={() => updateConfig(resolveSettingsConflicts(currentConfig.current, configuration(state), true))}>保留我的自然设置</Button>
    </div>} />}
    <Button disabled={busy || !configValid || !!config.conflicts.length || !Object.keys(settingsDraftPatch(config)).length} onClick={() => void saveConfig()}>保存自然变化设置</Button>
  </section>;
}
