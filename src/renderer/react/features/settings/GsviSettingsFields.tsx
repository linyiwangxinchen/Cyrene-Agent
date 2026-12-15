import { isModelAddress } from "../../../../shared/model-discovery";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "antd";
import { RefreshCw } from "lucide-react";
import {
  DEFAULT_GSVI_SETTINGS, GSVI_LANGUAGES, GSVI_SPLIT_METHODS,
  type GsviCatalog, type GsviSettings,
} from "../../../../shared/tts-types";
import { SettingsInput, SettingsSelect } from "../../components/ui/SettingsControls";
import { useTranslation } from "../../i18n";

interface GsviSettingsFieldsProps {
  values: GsviSettings;
  onChange: (patch: Partial<GsviSettings>) => void;
  testText: string;
  onTestTextChange: (value: string) => void;
  listModels?: (payload: { baseUrl: string; version: string }) => Promise<GsviCatalog>;
  busy: boolean;
  children: ReactNode;
}

function choose(options: string[], current: string, fallback: string) {
  if (options.includes(current)) return current;
  return options.includes(fallback) ? fallback : options[0];
}

// 切换版本或角色后，优先保留仍然可用的参考语言和情感。
function voiceSelection(catalog: GsviCatalog, current: GsviSettings) {
  const model = choose(Object.keys(catalog.models), current.ttsGsviModelName, DEFAULT_GSVI_SETTINGS.ttsGsviModelName);
  const languages = catalog.models[model];
  if (!languages) return;
  const language = choose(Object.keys(languages), current.ttsGsviPromptLang, DEFAULT_GSVI_SETTINGS.ttsGsviPromptLang);
  const emotion = choose(languages[language] ?? [], current.ttsGsviEmotion, DEFAULT_GSVI_SETTINGS.ttsGsviEmotion);
  if (!emotion) return;
  return { ttsGsviVersion: catalog.version, ttsGsviModelName: model, ttsGsviPromptLang: language, ttsGsviEmotion: emotion };
}

export function GsviSettingsFields({ values, onChange, testText, onTestTextChange, listModels, busy, children }: GsviSettingsFieldsProps) {
  const { t } = useTranslation();
  const [catalog, setCatalog] = useState<GsviCatalog>();
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState("");
  const request = useRef(0);
  const disabled = busy || loading;

  useEffect(() => () => { request.current++; }, []);

  useEffect(() => {
    if (!listModels || !isModelAddress(values.ttsGsviBaseUrl)) return;
    const initial = request.current;
    const timer = window.setTimeout(() => {
      if (initial === request.current) void loadCatalog(values.ttsGsviVersion, true);
    }, 1100);
    return () => window.clearTimeout(timer);
  }, [values.ttsGsviBaseUrl]);

  function resetCatalog() {
    request.current++;
    setCatalog(undefined);
    setLoading(false);
    setStatus("");
  }

  async function loadCatalog(version: string, automatic = false) {
    if (!listModels) return setStatus(t("settingsPage.tts.unavailable"));
    const id = ++request.current;
    setLoading(!automatic);
    setStatus(t("settingsPage.tts.loadingVoices"));
    try {
      const result = await listModels({ baseUrl: values.ttsGsviBaseUrl.trim(), version: version.trim() });
      if (id !== request.current) return;
      const selection = voiceSelection(result, values);
      if (!selection) {
        // 当前版本没有角色时，仍可在下拉框中选择其他版本。
        if (!catalog) setCatalog(result);
        setStatus(t("settingsPage.tts.gsviEmpty", { version: result.version }));
        return;
      }
      setCatalog(result);
      if (!automatic && Object.entries(selection).some(([key, value]) => values[key as keyof GsviSettings] !== value)) onChange(selection);
      setStatus(t("settingsPage.tts.voicesLoaded", { count: Object.keys(result.models).length }));
    } catch (error) {
      if (id === request.current) setStatus(t("settingsPage.tts.gsviListFailed", { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }

  function changeVoice(patch: Partial<GsviSettings>) {
    const selection = catalog && voiceSelection(catalog, { ...values, ...patch });
    onChange(selection ?? patch);
  }

  function field(label: string, value: string, choices: string[], change: (next: string) => void) {
    return <label>
      <span>{label}</span>
      {choices.length
        ? <SettingsSelect ariaLabel={label} value={value} options={choices.map((item) => ({ value: item, label: item }))} onChange={change} disabled={disabled} />
        : <SettingsInput aria-label={label} value={value} onChange={(event) => { request.current++; setStatus(""); change(event.target.value); }} disabled={disabled} />}
    </label>;
  }

  const versions = catalog ? Array.from(new Set([values.ttsGsviVersion, ...catalog.versions].filter(Boolean))) : [];
  const models = catalog?.models ?? {};
  const languages = Object.hasOwn(models, values.ttsGsviModelName) ? models[values.ttsGsviModelName] : undefined;
  const emotions = languages?.[values.ttsGsviPromptLang] ?? [];
  const languageOptions = GSVI_LANGUAGES.map((value, i) => ({ value, label: t(`settingsPage.tts.gsviLanguages.${i}`) }));

  return <>
    <div className="cy-tts-field-wide cy-tts-gsvi-source">
      <label>
        <span>{t("settingsPage.tts.gptUrl")}</span>
        <SettingsInput type="url" value={values.ttsGsviBaseUrl} disabled={busy} placeholder={DEFAULT_GSVI_SETTINGS.ttsGsviBaseUrl}
          onChange={(event) => { resetCatalog(); onChange({ ttsGsviBaseUrl: event.target.value }); }} />
      </label>
      <Button icon={<RefreshCw size={15} />} loading={loading} disabled={busy || !values.ttsGsviBaseUrl.trim()}
        onClick={() => void loadCatalog(values.ttsGsviVersion)}>{t("settingsPage.tts.gsviLoad")}</Button>
      {catalog && <Button disabled={disabled} onClick={resetCatalog}>{t("settingsPage.tts.gsviManual")}</Button>}
      {status && <span role="status">{status}</span>}
    </div>
    {field(t("settingsPage.tts.gsviVersion"), values.ttsGsviVersion, versions,
      (version) => catalog ? void loadCatalog(version) : onChange({ ttsGsviVersion: version }))}
    {field(t("settingsPage.tts.gsviModel"), values.ttsGsviModelName, Object.keys(models),
      (ttsGsviModelName) => changeVoice({ ttsGsviModelName }))}
    <label>
      <span>{t("settingsPage.tts.gsviPromptLang")}</span>
      <SettingsSelect ariaLabel={t("settingsPage.tts.gsviPromptLang")} value={values.ttsGsviPromptLang} disabled={disabled}
        options={languageOptions.filter(({ value }) => !languages || Object.hasOwn(languages, value))}
        onChange={(ttsGsviPromptLang) => changeVoice({ ttsGsviPromptLang })} />
    </label>
    {field(t("settingsPage.tts.gsviEmotion"), values.ttsGsviEmotion, emotions,
      (ttsGsviEmotion) => onChange({ ttsGsviEmotion }))}
    <label>
      <span>{t("settingsPage.tts.gsviTextLang")}</span>
      <SettingsSelect ariaLabel={t("settingsPage.tts.gsviTextLang")} value={values.ttsGsviTextLang} disabled={busy}
        options={languageOptions}
        onChange={(ttsGsviTextLang) => onChange({ ttsGsviTextLang })} />
    </label>
    <label>
      <span>{t("settingsPage.tts.gsviSplitMethod")}</span>
      <SettingsSelect ariaLabel={t("settingsPage.tts.gsviSplitMethod")} value={values.ttsGsviSplitMethod} disabled={busy}
        options={GSVI_SPLIT_METHODS.map((value, i) => ({ value, label: t(`settingsPage.tts.gsviSplits.${i}`) }))}
        onChange={(ttsGsviSplitMethod) => onChange({ ttsGsviSplitMethod })} />
    </label>
    <label>
      <span>{t("settingsPage.tts.timeoutMs")}</span>
      <SettingsInput type="number" min={10000} max={3600000} value={values.ttsGsviTimeoutMs} disabled={busy}
        onChange={(event) => onChange({ ttsGsviTimeoutMs: Number(event.target.value) })} />
    </label>
    <label>
      <span>{t("settingsPage.tts.testText")}</span>
      <SettingsInput value={testText} disabled={busy} onChange={(event) => onTestTextChange(event.target.value)} />
    </label>
    <fieldset className="cy-tts-form-actions" disabled={disabled}>{children}</fieldset>
  </>;
}
