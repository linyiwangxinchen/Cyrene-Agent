import { useEffect, useState } from "react";
import {
  findSelectedModel, profileModels, type ModelChoiceProfile, type ProfileSelection,
} from "../../../../shared/profile-selection";
import "./profile-model-picker.css";

interface Props {
  value: ProfileSelection;
  disabled: boolean;
  onChange: (selection: Required<ProfileSelection>, field: keyof ProfileSelection) => void;
  incompatibility?: (profile: ModelChoiceProfile, model?: string) => string | undefined;
}

export function ProfileModelPicker({ value, disabled, onChange, incompatibility }: Props) {
  const [profiles, setProfiles] = useState<ModelChoiceProfile[] | null>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let request = 0;
    const load = async () => {
      const current = ++request;
      try {
        const result = await window.settings?.listModelProfiles("selection");
        if (current === request) setProfiles(result?.profiles ?? null);
      } catch {
        if (current === request) setProfiles(null);
      }
    };
    void load();
    window.addEventListener("focus", load);
    return () => { ++request; window.removeEventListener("focus", load); };
  }, [retry]);

  const openSettings = <button type="button" disabled={disabled}
    onClick={() => void window.settings?.openSection?.("models")}>模型设置</button>;
  if (!profiles?.length) {
    return <div className="cy-profile-picker__notice" role="status">
      {profiles === undefined ? "正在读取模型档案…" : profiles === null
        ? <>暂时无法读取模型档案<button type="button" onClick={() => setRetry(n => n + 1)}>重试</button></>
        : <>{value.profileId ? "所选模型档案已不存在，请重新添加。" : "还没有模型档案，请先添加。"}{openSettings}</>}
    </div>;
  }
  const profile = profiles.find(p => p.id === value.profileId);
  const models = profile ? profileModels(profile).models : [];
  const match = findSelectedModel(profiles, value);
  const options = profiles.map(p => {
    const choices = profileModels(p).models;
    const hint = !choices.length ? "没有可用模型" : incompatibility?.(p) ||
      (choices.every(id => incompatibility?.(p, id)) ? incompatibility?.(p, choices[0]) : undefined);
    return { p, hint };
  });
  const issue = value.profileId
    ? match.error ?? (profile && (incompatibility?.(profile, match.model) ||
        (profile.configured === false ? "档案的地址或密钥未配置。" : undefined)))
    : options.every(option => option.hint) ? "没有可用的档案，请先检查模型设置。" : undefined;

  return <div className="cy-profile-picker">
    <label>
      模型档案
      <select aria-label="模型档案" disabled={disabled} value={profile?.id ?? ""}
        onChange={e => {
          const selected = findSelectedModel(profiles, { profileId: e.currentTarget.value });
          if (!selected.error) onChange({ profileId: selected.profile.id, modelId: selected.model }, "profileId");
        }}>
        <option value="" disabled>请选择档案</option>
        {options.map(({ p, hint }) => (
          <option key={p.id} value={p.id} disabled={!!hint}>
            {p.displayName || p.model || p.id} · {p.provider}{hint && " · " + hint}
          </option>
        ))}
      </select>
    </label>
    <label>
      具体模型
      <select aria-label="具体模型" disabled={disabled || !profile || !models.length || !!incompatibility?.(profile)}
        value={match.model ?? ""} onChange={e => {
          if (profile) onChange({ profileId: profile.id, modelId: e.currentTarget.value }, "modelId");
        }}>
        <option value="" disabled>请选择模型</option>
        {profile && models.map(model => {
          const hint = incompatibility?.(profile, model);
          return <option key={model} value={model} disabled={!!hint}>
            {model}{hint && " · " + hint}
          </option>;
        })}
      </select>
    </label>
    {issue && <div className="cy-profile-picker__notice" role="status">
      {issue}{openSettings}
    </div>}
  </div>;
}
