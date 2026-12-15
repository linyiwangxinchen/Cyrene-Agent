import { useEffect, useState } from "react";
import { Alert, Button, InputNumber, Modal, Radio, Spin } from "antd";
import { FileText, SlidersHorizontal } from "lucide-react";
import {
  normalizeChatSocialContextEnabled,
  normalizeChatToneReviewEnabled,
  normalizeMobileMessageSegmentationMode,
  normalizeProactiveChatMode,
  normalizeProactiveDensity,
  normalizeProactiveDeliveryTarget,
  normalizeExpressionSourceIds,
  normalizeProactiveTargetScore,
  normalizeProactiveQuietStartMinute,
  normalizeProactiveQuietEndMinute,
  normalizeProactiveDailyLimit,
  DEFAULT_PROACTIVE_QUIET_START_MINUTE,
  DEFAULT_PROACTIVE_QUIET_END_MINUTE,
  DEFAULT_PROACTIVE_DAILY_LIMIT,
  DEFAULT_PROACTIVE_TARGET_SCORE,
  DEFAULT_PROACTIVE_DENSITY,
  type MobileMessageSegmentationMode,
  type ProactiveChatMode,
  type ProactiveDensity,
  type ProactiveDeliveryTarget,
} from "../../../../shared/preferences";
import {
  DEFAULT_CUSTOM_STYLE,
  normalizeCustomStyleConfig,
  type CustomStyleConfig,
  type DiversityPreference,
  type RepetitionLevel,
} from "../../../../shared/style-sampling";
import { isProactiveDeliveryTargetSelectable } from "../../../../shared/proactive-delivery";
import { useTranslation } from "../../i18n";
import { SettingsInput, SettingsSegmented, SettingsSlider, SettingsSwitch } from "../../components/ui/SettingsControls";
import { Card } from "../../components/ui/Card";
import type { PluginListEntry } from "../../../../shared/plugin-management";

type Liveliness = "quiet" | "natural" | "lively";

interface PreferencesValues {
  mobileMessageSegmentation: MobileMessageSegmentationMode;
  customStyle: CustomStyleConfig;
  proactiveChatMode: ProactiveChatMode;
  proactiveDensity: ProactiveDensity;
  proactiveDeliveryTarget: ProactiveDeliveryTarget;
  proactiveTargetScore: number;
  proactiveQuietStartMinute: number;
  proactiveQuietEndMinute: number;
  proactiveDailyLimit: number;
  companionPluginSharingEnabled: boolean;
  proactiveExpressionSources: string[];
  conversationExpressionSources?: string[];
  momentsEnabled: boolean;
  cyreneMomentsPostingEnabled: boolean;
  cyreneMomentsReactionsEnabled: boolean;
  momentsCharacterReactionsEnabled: boolean;
  momentsLiveliness: Liveliness;
  chatSocialContextEnabled: boolean;
  chatToneReviewEnabled: boolean;
  citaEnabled: boolean;
}

type ChannelStatus = Record<string, { phase?: string }>;

type ProactiveEvaluationStatus = {
  retryAt?: number;
  failureReason?: string;
  candidateScore: number | null;
  targetScore: number;
  sceneId: string | null;
  evaluatedAt: number | null;
  state: "candidate" | "no_candidate" | "suppressed" | "backoff";
  reason?: string;
  explanation?: string;
  lastOutcome?: { state: "blocked" | "silent" | "failed" | "sent"; reason?: string; at: number };
  delivery?: { target: string; ready: boolean; reason?: string };
  unansweredCount?: number;
  lastProactiveAt?: number | null;
};

const defaults: PreferencesValues = {
  mobileMessageSegmentation: "off",
  customStyle: DEFAULT_CUSTOM_STYLE,
  proactiveChatMode: "off",
  proactiveDensity: DEFAULT_PROACTIVE_DENSITY,
  proactiveDeliveryTarget: "local",
  proactiveTargetScore: DEFAULT_PROACTIVE_TARGET_SCORE,
  proactiveQuietStartMinute: DEFAULT_PROACTIVE_QUIET_START_MINUTE,
  proactiveQuietEndMinute: DEFAULT_PROACTIVE_QUIET_END_MINUTE,
  proactiveDailyLimit: DEFAULT_PROACTIVE_DAILY_LIMIT,
  companionPluginSharingEnabled: false,
  proactiveExpressionSources: [],
  momentsEnabled: true,
  cyreneMomentsPostingEnabled: false,
  cyreneMomentsReactionsEnabled: true,
  momentsCharacterReactionsEnabled: true,
  momentsLiveliness: "quiet",
  chatSocialContextEnabled: false,
  chatToneReviewEnabled: true,
  citaEnabled: false,
};

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function readPreferences(value: unknown): PreferencesValues {
  const input = objectValue(value);
  const liveliness = input.momentsLiveliness;
  return {
    mobileMessageSegmentation: normalizeMobileMessageSegmentationMode(input.mobileMessageSegmentation),
    customStyle: normalizeCustomStyleConfig(input.customStyle),
    proactiveChatMode: normalizeProactiveChatMode(input.proactiveChatMode),
    proactiveDensity: normalizeProactiveDensity(input.proactiveDensity),
    proactiveDeliveryTarget: normalizeProactiveDeliveryTarget(input.proactiveDeliveryTarget),
    proactiveTargetScore: normalizeProactiveTargetScore(input.proactiveTargetScore),
    proactiveQuietStartMinute: normalizeProactiveQuietStartMinute(input.proactiveQuietStartMinute),
    proactiveQuietEndMinute: normalizeProactiveQuietEndMinute(input.proactiveQuietEndMinute),
    proactiveDailyLimit: normalizeProactiveDailyLimit(input.proactiveDailyLimit),
    companionPluginSharingEnabled: input.companionPluginSharingEnabled === true,
    proactiveExpressionSources: normalizeExpressionSourceIds(input.proactiveExpressionSources),
    conversationExpressionSources: input.conversationExpressionSources === undefined ? undefined : normalizeExpressionSourceIds(input.conversationExpressionSources),
    momentsEnabled: typeof input.momentsEnabled === "boolean" ? input.momentsEnabled : defaults.momentsEnabled,
    cyreneMomentsPostingEnabled: typeof input.cyreneMomentsPostingEnabled === "boolean" ? input.cyreneMomentsPostingEnabled : defaults.cyreneMomentsPostingEnabled,
    cyreneMomentsReactionsEnabled: typeof input.cyreneMomentsReactionsEnabled === "boolean" ? input.cyreneMomentsReactionsEnabled : defaults.cyreneMomentsReactionsEnabled,
    momentsCharacterReactionsEnabled: typeof input.momentsCharacterReactionsEnabled === "boolean" ? input.momentsCharacterReactionsEnabled : defaults.momentsCharacterReactionsEnabled,
    momentsLiveliness: liveliness === "natural" || liveliness === "lively" ? liveliness : "quiet",
    chatSocialContextEnabled: normalizeChatSocialContextEnabled(input.chatSocialContextEnabled),
    chatToneReviewEnabled: normalizeChatToneReviewEnabled(input.chatToneReviewEnabled),
    citaEnabled: input.citaEnabled === true,
  };
}

function readChannelStatus(value: unknown): ChannelStatus {
  const input = objectValue(value);
  const output: ChannelStatus = {};
  for (const key of ["wechat", "feishu"]) {
    const item = objectValue(input[key]);
    output[key] = { phase: typeof item.phase === "string" ? item.phase : undefined };
  }
  return output;
}

export function PreferencesSettingsPanel() {
  const { t } = useTranslation();
  const proactiveReason = (reason: string) => t(`settingsPage.preferences.proactiveReasons.${reason}`, { defaultValue: reason.slice(0, 120) });
  const [values, setValues] = useState(defaults);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [channels, setChannels] = useState<ChannelStatus>({});
  const [expressionPlugins, setExpressionPlugins] = useState<PluginListEntry[]>([]);
  const [proactiveStatus, setProactiveStatus] = useState<ProactiveEvaluationStatus>({
    candidateScore: null,
    targetScore: DEFAULT_PROACTIVE_TARGET_SCORE,
    sceneId: null,
    evaluatedAt: null,
    state: "no_candidate",
  });
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [styleOpen, setStyleOpen] = useState(false);
  const [styleDraft, setStyleDraft] = useState<CustomStyleConfig>(DEFAULT_CUSTOM_STYLE);
  const [styleSaving, setStyleSaving] = useState(false);
  const conversationSources = values.conversationExpressionSources ?? expressionPlugins
    .filter(plugin => plugin.source === "builtin" && ["bili-garden", "tieba-garden"].includes(plugin.id)).map(plugin => plugin.id);
  const shownExpressionPlugins = expressionPlugins.filter(plugin => plugin.expressionEvidenceAvailable
    || conversationSources.includes(plugin.id) || values.proactiveExpressionSources.includes(plugin.id));

  function toggleExpressionSource(key: "conversationExpressionSources" | "proactiveExpressionSources", id: string, checked: boolean) {
    const current = key === "conversationExpressionSources" ? conversationSources : values.proactiveExpressionSources;
    setValues(previous => ({ ...previous, [key]: checked ? [...current, id] : current.filter(source => source !== id) }));
  }

  useEffect(() => {
    let disposed = false;
    const api = window.settings;
    if (!api) {
      setLoadError(true);
      setLoading(false);
      return;
    }
    void Promise.all([api.getGeneral(), api.channelsGetStatus().catch(() => ({}))])
      .then(([config, channelStatus]) => {
        if (disposed) return;
        setValues(readPreferences(config));
        setChannels(readChannelStatus(channelStatus));
        setLoading(false);
      })
      .catch(() => {
        if (disposed) return;
        setLoadError(true);
        setLoading(false);
      });
    void window.plugins?.list().then(result => {
      if (!disposed) setExpressionPlugins(Array.isArray(result) ? result : result.plugins);
    }).catch(() => {});
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    const api = window.settings;
    if (!api?.getProactiveStatus) return;
    let disposed = false;
    const refresh = () => {
      void Promise.all([api.getProactiveStatus!(), api.channelsGetStatus().catch(() => null)]).then(([next, channelStatus]) => {
        if (!disposed && next && typeof next === "object") {
          setProactiveStatus(next as ProactiveEvaluationStatus);
          if (channelStatus) setChannels(readChannelStatus(channelStatus));
        }
      }).catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, []);

  function update<K extends keyof PreferencesValues>(key: K, value: PreferencesValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
    setStatus(t("settingsPage.preferences.unsaved"));
  }

  async function savePreferences() {
    setSaving(true);
    setStatus(t("settingsPage.preferences.saving"));
    try {
      if (!window.settings) throw new Error("Settings API unavailable");
      const {
        citaEnabled,
        chatSocialContextEnabled,
        chatToneReviewEnabled,
        momentsEnabled,
        cyreneMomentsPostingEnabled,
        cyreneMomentsReactionsEnabled,
        momentsCharacterReactionsEnabled,
        momentsLiveliness,
        mobileMessageSegmentation,
        proactiveChatMode,
        proactiveDensity,
        proactiveDeliveryTarget,
        proactiveTargetScore,
        proactiveQuietStartMinute,
        proactiveQuietEndMinute,
        proactiveDailyLimit,
        companionPluginSharingEnabled,
        proactiveExpressionSources,
        conversationExpressionSources,
      } = values;
      await window.settings.saveGeneral({
        citaEnabled,
        chatSocialContextEnabled,
        chatToneReviewEnabled,
        momentsEnabled,
        cyreneMomentsPostingEnabled,
        cyreneMomentsReactionsEnabled,
        momentsCharacterReactionsEnabled,
        momentsLiveliness,
        mobileMessageSegmentation,
        proactiveChatMode,
        proactiveDensity,
        proactiveDeliveryTarget,
        proactiveTargetScore,
        proactiveQuietStartMinute,
        proactiveQuietEndMinute,
        proactiveDailyLimit,
        companionPluginSharingEnabled,
        proactiveExpressionSources,
        ...(conversationExpressionSources === undefined ? {} : { conversationExpressionSources }),
      });
      setStatus(t("settingsPage.preferences.saved"));
    } catch {
      setStatus(t("settingsPage.preferences.saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function saveCustomStyle() {
    setStyleSaving(true);
    try {
      if (!window.settings) throw new Error("Settings API unavailable");
      const customStyle = normalizeCustomStyleConfig(styleDraft);
      await window.settings.saveGeneral({ customStyle });
      setValues((current) => ({ ...current, customStyle }));
      setStyleOpen(false);
      setStatus(t("settingsPage.preferences.customStyleSaved"));
    } catch {
      setStatus(t("settingsPage.preferences.saveFailed"));
    } finally {
      setStyleSaving(false);
    }
  }

  async function openCustomPrompt() {
    try {
      const result = objectValue(await window.settings?.openCustomStylePrompt());
      setStatus(result.ok === true
        ? t("settingsPage.preferences.promptOpened")
        : t("settingsPage.preferences.promptFailed"));
    } catch {
      setStatus(t("settingsPage.preferences.promptFailed"));
    }
  }

  function updateDiversity(driver: DiversityPreference["driver"]) {
    setStyleDraft((current) => ({
      ...current,
      diversity: driver === "model-default"
        ? { driver }
        : { driver, value: current.diversity.driver === driver ? current.diversity.value : driver === "temperature" ? 0.65 : 0.9 },
    }));
  }

  const diversity = styleDraft.diversity;
  const selectableTarget = (target: ProactiveDeliveryTarget) => isProactiveDeliveryTargetSelectable(target, channels[target]);
  const minuteToTime = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  const timeToMinute = (value: string, fallback: number, normalize: (value: unknown) => number) => {
    const match = /^(\d{2}):(\d{2})$/.exec(value);
    if (!match) return fallback;
    return normalize(Number(match[1]) * 60 + Number(match[2]));
  };

  return (
    <>
      <h1>{t("settingsPage.preferences.title")}</h1>
      <p className="cy-settings-intro">{t("settingsPage.preferences.description")}</p>
      {loadError && <Alert className="cy-settings-alert" type="error" showIcon message={t("settingsPage.preferences.loadFailed")} />}
      {loading ? <div className="cy-settings-loading"><Spin /></div> : (
        <>
          <section className="cy-settings-section">
            <div className="cy-settings-section__heading"><h2 data-settings-search-id="settingsPage.preferences.messaging"><SlidersHorizontal size={18} />{t("settingsPage.preferences.messaging")}</h2><p>{t("settingsPage.preferences.messagingDescription")}</p></div>
            <Card>
              <div className="cy-settings-row">
                <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.chatToneReview">{t("settingsPage.preferences.chatToneReview")}</strong><span>{t("settingsPage.preferences.chatToneReviewDescription")}</span></div>
                <SettingsSwitch ariaLabel={t("settingsPage.preferences.chatToneReview")} checked={values.chatToneReviewEnabled} disabled={saving} onChange={(checked) => update("chatToneReviewEnabled", checked)} />
              </div>
              <div className="cy-settings-row">
                <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.mobileSegmentation">{t("settingsPage.preferences.mobileSegmentation")}</strong><span>{t("settingsPage.preferences.mobileSegmentationDescription")}</span></div>
                <SettingsSegmented value={values.mobileMessageSegmentation} options={[{ label: t("settingsPage.preferences.off"), value: "off" }, { label: t("settingsPage.preferences.on"), value: "on" }, { label: t("settingsPage.preferences.natural"), value: "natural" }]} onChange={(value) => update("mobileMessageSegmentation", value as MobileMessageSegmentationMode)} />
              </div>
              <div className="cy-settings-row">
                <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.customStyle">{t("settingsPage.preferences.customStyle")}</strong><span>{t("settingsPage.preferences.customStyleDescription")}</span></div>
                <div className="cy-settings-row__control cy-settings-button-group">
                  <Button onClick={() => { setStyleDraft(values.customStyle); setStyleOpen(true); }} icon={<SlidersHorizontal size={15} />}>{t("settingsPage.preferences.customStyleButton")}</Button>
                  <Button onClick={() => void openCustomPrompt()} icon={<FileText size={15} />}>{t("settingsPage.preferences.openPrompt")}</Button>
                </div>
              </div>
              <div className="cy-settings-row">
                <details className="cy-settings-row__copy cy-expression-sources">
                  <summary data-settings-search-id="settingsPage.preferences.expressionSources">{t("settingsPage.preferences.expressionSources")}</summary>
                  {!shownExpressionPlugins.length && <span>{t("settingsFind.noSources")}</span>}
                  <span>{t("settingsPage.preferences.expressionSourcesDescription")}</span>
                  {shownExpressionPlugins.map(plugin => (
                    <div className="cy-settings-row" key={plugin.id}>
                      <strong>{plugin.name}</strong>
                      <div className="cy-settings-button-group">
                        <label><input type="checkbox" checked={conversationSources.includes(plugin.id)} disabled={!plugin.expressionEvidenceAvailable && !conversationSources.includes(plugin.id)} onChange={event => toggleExpressionSource("conversationExpressionSources", plugin.id, event.target.checked)} /> {t("settingsPage.preferences.expressionChat")}</label>
                        <label><input type="checkbox" checked={values.proactiveExpressionSources.includes(plugin.id)} disabled={!plugin.expressionEvidenceAvailable && !values.proactiveExpressionSources.includes(plugin.id)} onChange={event => toggleExpressionSource("proactiveExpressionSources", plugin.id, event.target.checked)} /> {t("settingsPage.preferences.expressionProactive")}</label>
                      </div>
                    </div>
                  ))}
                </details>
              </div>
            </Card>
          </section>

          <section className="cy-settings-section">
            <div className="cy-settings-section__heading">
              <h2>{t("settingsFind.reach")}</h2>
              <p>{t("settingsFind.reachHint")}</p>
            </div>
            <Card>
              <div className="cy-settings-row">
                <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.proactiveChat">{t("settingsPage.preferences.proactiveChat")}</strong><span>{t("settingsPage.preferences.proactiveChatDescription")}</span></div>
                <SettingsSegmented value={values.proactiveChatMode} options={[{ label: t("settingsPage.preferences.off"), value: "off" }, { label: t("settingsPage.preferences.on"), value: "on" }]} onChange={(value) => update("proactiveChatMode", value as ProactiveChatMode)} />
              </div>
              {values.proactiveChatMode === "on" && <div className="cy-settings-row">
                <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.deliveryTarget">{t("settingsPage.preferences.deliveryTarget")}</strong><span>{t("settingsPage.preferences.deliveryTargetDescription")}</span></div>
                <SettingsSegmented
                  value={values.proactiveDeliveryTarget}
                  options={([
                    { label: t("settingsPage.preferences.local"), value: "local" },
                    { label: t("settingsPage.preferences.wechat"), value: "wechat", disabled: !selectableTarget("wechat") },
                    { label: t("settingsPage.preferences.feishu"), value: "feishu", disabled: !selectableTarget("feishu") },
                  ])}
                  onChange={(value) => update("proactiveDeliveryTarget", value as ProactiveDeliveryTarget)}
                />
              </div>}
              {values.proactiveChatMode === "on" && <>
                <div className="cy-settings-row">
                  <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.proactivePresencePreset">{t("settingsPage.preferences.proactivePresencePreset")}</strong><span>{t("settingsPage.preferences.proactivePresencePresetDescription")}</span></div>
                  <Button onClick={() => {
                    setValues(current => ({ ...current, proactiveDensity: "active", proactiveDailyLimit: DEFAULT_PROACTIVE_DAILY_LIMIT, proactiveTargetScore: DEFAULT_PROACTIVE_TARGET_SCORE }));
                    setStatus(t("settingsPage.preferences.unsaved"));
                  }}>{t("settingsPage.preferences.proactivePresencePresetApply")}</Button>
                </div>
                <div className="cy-settings-row">
                  <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.proactiveDensity">{t("settingsPage.preferences.proactiveDensity")}</strong><span>{t("settingsPage.preferences.proactiveDensityDescription")}</span></div>
                  <SettingsSegmented aria-label={t("settingsPage.preferences.proactiveDensity")} value={values.proactiveDensity} options={[
                    { label: t("settingsPage.preferences.quiet"), value: "quiet" },
                    { label: t("settingsPage.preferences.natural"), value: "natural" },
                    { label: t("settingsPage.preferences.proactiveActive"), value: "active" },
                  ]} onChange={(value) => update("proactiveDensity", value as ProactiveDensity)} />
                </div>
                <div className="cy-settings-row">
                  <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.companionPluginSharing">{t("settingsPage.preferences.companionPluginSharing")}</strong><span>{t("settingsPage.preferences.companionPluginSharingDescription")}</span></div>
                  <SettingsSwitch ariaLabel={t("settingsPage.preferences.companionPluginSharing")} checked={values.companionPluginSharingEnabled} onChange={(checked) => update("companionPluginSharingEnabled", checked)} />
                </div>
                <div className="cy-settings-row">
                  <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.proactiveQuietHours">{t("settingsPage.preferences.proactiveQuietHours")}</strong><span>{t("settingsPage.preferences.proactiveQuietHoursDescription")}</span></div>
                  <div className="cy-settings-button-group">
                    <SettingsInput type="time" aria-label={t("settingsPage.preferences.proactiveQuietStart")} value={minuteToTime(values.proactiveQuietStartMinute)} onChange={(event) => update("proactiveQuietStartMinute", timeToMinute(event.target.value, values.proactiveQuietStartMinute, normalizeProactiveQuietStartMinute))} />
                    <span aria-hidden="true">–</span>
                    <SettingsInput type="time" aria-label={t("settingsPage.preferences.proactiveQuietEnd")} value={minuteToTime(values.proactiveQuietEndMinute)} onChange={(event) => update("proactiveQuietEndMinute", timeToMinute(event.target.value, values.proactiveQuietEndMinute, normalizeProactiveQuietEndMinute))} />
                  </div>
                </div>
                <div className="cy-settings-row">
                  <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.proactiveDailyLimit">{t("settingsPage.preferences.proactiveDailyLimit")}</strong><span>{t("settingsPage.preferences.proactiveDailyLimitDescription")}</span></div>
                  <InputNumber aria-label={t("settingsPage.preferences.proactiveDailyLimit")} min={0} max={24} step={1} value={values.proactiveDailyLimit} addonAfter={t("settingsPage.preferences.messageUnit")} onChange={(value) => update("proactiveDailyLimit", normalizeProactiveDailyLimit(value ?? DEFAULT_PROACTIVE_DAILY_LIMIT))} />
                </div>
                <details className="cy-settings-proactive-diagnostics">
                  <summary>{t("settingsPage.preferences.proactiveDiagnostics")}</summary>
                  <div className="cy-settings-row">
                    <div className="cy-settings-row__copy">
                      <strong data-settings-search-id="settingsPage.preferences.proactiveScoreStatus">{t("settingsPage.preferences.proactiveScoreStatus")}</strong>
                      <span>{proactiveStatus.candidateScore === null
                        ? t("settingsPage.preferences.proactiveScoreNoCandidate")
                        : `${proactiveStatus.candidateScore} / ${proactiveStatus.targetScore}`}
                        {proactiveStatus.sceneId ? ` · ${proactiveStatus.sceneId}` : ""}
                        {proactiveStatus.evaluatedAt ? ` · ${new Date(proactiveStatus.evaluatedAt).toLocaleString()}` : ""}</span>
                      {proactiveStatus.explanation && <span>{proactiveStatus.explanation}</span>}
                      <span>{proactiveReason(proactiveStatus.reason ?? proactiveStatus.state)}</span>
                      {proactiveStatus.delivery && <span>{t("settingsPage.preferences.proactiveDeliveryStatus")}: {proactiveReason(proactiveStatus.delivery.ready ? "ready" : proactiveStatus.delivery.reason ?? "delivery_unavailable")}</span>}
                      {proactiveStatus.lastOutcome && <span>{t("settingsPage.preferences.proactiveLastOutcome")}: {proactiveReason(proactiveStatus.lastOutcome.state)}{proactiveStatus.lastOutcome.reason ? ` · ${proactiveReason(proactiveStatus.lastOutcome.reason)}` : ""} · {new Date(proactiveStatus.lastOutcome.at).toLocaleString()}</span>}
                      {proactiveStatus.retryAt && <span>{t("settingsPage.preferences.proactiveRetryAt")}: {new Date(proactiveStatus.retryAt).toLocaleString()}</span>}
                      {proactiveStatus.failureReason && <span>{t("settingsPage.preferences.proactiveFailureReason")}: {proactiveReason(proactiveStatus.failureReason)}</span>}
                      {typeof proactiveStatus.unansweredCount === "number" && <span>{t("settingsPage.preferences.proactiveUnanswered", { count: proactiveStatus.unansweredCount })}</span>}
                      {proactiveStatus.lastProactiveAt && <span>{t("settingsPage.preferences.proactiveLastSent")}: {new Date(proactiveStatus.lastProactiveAt).toLocaleString()}</span>}
                    </div>
                  </div>
                  <div className="cy-settings-row">
                    <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.proactiveTargetScore">{t("settingsPage.preferences.proactiveTargetScore")}</strong><span>{t("settingsPage.preferences.proactiveTargetScoreDescription")}</span></div>
                    <InputNumber aria-label={t("settingsPage.preferences.proactiveTargetScore")} min={0} max={100} step={1} value={values.proactiveTargetScore} addonAfter={t("settingsPage.preferences.scoreUnit")} onChange={(value) => update("proactiveTargetScore", normalizeProactiveTargetScore(value ?? DEFAULT_PROACTIVE_TARGET_SCORE))} />
                  </div>
                </details>
              </>}
            </Card>
          </section>

          <section className="cy-settings-section">
            <div className="cy-settings-section__heading"><h2 data-settings-search-id="settingsPage.preferences.moments">{t("settingsPage.preferences.moments")}</h2><p>{t("settingsPage.preferences.momentsDescription")}</p></div>
            <Card>
              <div className="cy-settings-row"><div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.momentsEnabled">{t("settingsPage.preferences.momentsEnabled")}</strong><span>{t("settingsPage.preferences.momentsEnabledDescription")}</span></div><SettingsSwitch ariaLabel={t("settingsPage.preferences.momentsEnabled")} checked={values.momentsEnabled} onChange={(checked) => update("momentsEnabled", checked)} /></div>
              {values.momentsEnabled && <>
                <div className="cy-settings-row"><div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.momentsPosting">{t("settingsPage.preferences.momentsPosting")}</strong><span>{t("settingsPage.preferences.momentsPostingDescription")}</span></div><SettingsSwitch ariaLabel={t("settingsPage.preferences.momentsPosting")} checked={values.cyreneMomentsPostingEnabled} onChange={(checked) => update("cyreneMomentsPostingEnabled", checked)} /></div>
                <div className="cy-settings-row"><div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.momentsReactions">{t("settingsPage.preferences.momentsReactions")}</strong><span>{t("settingsPage.preferences.momentsReactionsDescription")}</span></div><SettingsSwitch ariaLabel={t("settingsPage.preferences.momentsReactions")} checked={values.cyreneMomentsReactionsEnabled} onChange={(checked) => update("cyreneMomentsReactionsEnabled", checked)} /></div>
                <div className="cy-settings-row"><div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.characterReactions">{t("settingsPage.preferences.characterReactions")}</strong><span>{t("settingsPage.preferences.characterReactionsDescription")}</span></div><SettingsSwitch ariaLabel={t("settingsPage.preferences.characterReactions")} checked={values.momentsCharacterReactionsEnabled} onChange={(checked) => update("momentsCharacterReactionsEnabled", checked)} /></div>
                <div className="cy-settings-row"><div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.liveliness">{t("settingsPage.preferences.liveliness")}</strong><span>{t("settingsPage.preferences.livelinessDescription")}</span></div><SettingsSegmented value={values.momentsLiveliness} options={[{ label: t("settingsPage.preferences.quiet"), value: "quiet" }, { label: t("settingsPage.preferences.natural"), value: "natural" }, { label: t("settingsPage.preferences.lively"), value: "lively" }]} onChange={(value) => update("momentsLiveliness", value as Liveliness)} /></div>
              </>}
            </Card>
          </section>

          <section className="cy-settings-section">
            <div className="cy-settings-section__heading"><h2 data-settings-search-id="settingsPage.preferences.context">{t("settingsPage.preferences.context")}</h2><p>{t("settingsPage.preferences.contextDescription")}</p></div>
            <Card>
              <div className="cy-settings-row"><div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.chatSocialContext">{t("settingsPage.preferences.chatSocialContext")}</strong><span>{t("settingsPage.preferences.chatSocialContextDescription")}</span></div><SettingsSwitch ariaLabel={t("settingsPage.preferences.chatSocialContext")} checked={values.chatSocialContextEnabled} onChange={(checked) => update("chatSocialContextEnabled", checked)} /></div>
              <div className="cy-settings-row"><div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.preferences.cita">{t("settingsPage.preferences.cita")}</strong><span>{t("settingsPage.preferences.citaDescription")}</span></div><SettingsSwitch ariaLabel={t("settingsPage.preferences.cita")} checked={values.citaEnabled} onChange={(checked) => update("citaEnabled", checked)} /></div>
            </Card>
          </section>

          <div className="cy-settings-preferences-actions">
            <div className="cy-settings-status" role="status" aria-live="polite">{status}</div>
            <Button type="primary" loading={saving} onClick={() => void savePreferences()}>{t("settingsPage.preferences.save")}</Button>
          </div>
        </>
      )}

      <Modal
        rootClassName="cy-settings-theme-modal"
        title={t("settingsPage.preferences.customStyleModalTitle")}
        open={styleOpen}
        onCancel={() => setStyleOpen(false)}
        footer={[
          <Button key="reset" onClick={() => setStyleDraft(DEFAULT_CUSTOM_STYLE)}>{t("settingsPage.preferences.reset")}</Button>,
          <Button key="cancel" onClick={() => setStyleOpen(false)}>{t("settingsPage.preferences.cancel")}</Button>,
          <Button key="save" type="primary" loading={styleSaving} onClick={() => void saveCustomStyle()}>{t("settingsPage.preferences.save")}</Button>,
        ]}
      >
        <div className="cy-settings-style-section">
          <strong>{t("settingsPage.preferences.diversity")}</strong>
          <Radio.Group value={diversity.driver} onChange={(event) => updateDiversity(event.target.value)} optionType="button" buttonStyle="solid">
            <Radio.Button value="model-default">{t("settingsPage.preferences.followModel")}</Radio.Button>
            <Radio.Button value="temperature">Temperature</Radio.Button>
            <Radio.Button value="top-p">Top-P</Radio.Button>
          </Radio.Group>
          {diversity.driver !== "model-default" && <div className="cy-settings-style-value">
            <SettingsSlider min={0} max={diversity.driver === "top-p" ? 1 : 2} step={0.01} value={diversity.value} ariaLabel={t("settingsPage.preferences.diversity")} onChange={(value) => setStyleDraft((current) => ({ ...current, diversity: { ...current.diversity, value } }))} />
            <SettingsInput type="number" min={0} max={diversity.driver === "top-p" ? 1 : 2} step={0.01} value={diversity.value} aria-label={t("settingsPage.preferences.diversity")} onChange={(event) => setStyleDraft((current) => ({ ...current, diversity: { ...current.diversity, value: Number(event.target.value || 0) } }))} />
          </div>}
        </div>
        <div className="cy-settings-style-section">
          <strong>{t("settingsPage.preferences.repetition")}</strong>
          <Radio.Group value={styleDraft.repetition} onChange={(event) => setStyleDraft((current) => ({ ...current, repetition: event.target.value as RepetitionLevel }))} optionType="button" buttonStyle="solid">
            <Radio.Button value="model-default">{t("settingsPage.preferences.followModel")}</Radio.Button>
            <Radio.Button value="light">{t("settingsPage.preferences.light")}</Radio.Button>
            <Radio.Button value="medium">{t("settingsPage.preferences.medium")}</Radio.Button>
            <Radio.Button value="strong">{t("settingsPage.preferences.strong")}</Radio.Button>
          </Radio.Group>
        </div>
      </Modal>
    </>
  );
}
