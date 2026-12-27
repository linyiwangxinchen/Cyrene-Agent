import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Spin } from "antd";
import { ArrowLeft, AudioLines, Check, MessageCircle, X, BarChart3, BookOpen, Bot, Boxes, Brain, FileText, Globe, Headphones, Heart, Mail, Monitor, Palette, Search, Power, Puzzle, Settings2, Smartphone, Sparkles, Type, Wrench } from "lucide-react";
import { MCP } from "@lobehub/icons";
import packageJson from "../../../../../package.json";
import { normalizeUiThemeChoice, type UiThemeChoice } from "../../../../shared/ui-theme";
import {
  DEFAULT_MESSAGE_TYPOGRAPHY,
  MESSAGE_TYPOGRAPHY_RANGES,
  normalizeMessageTypography,
  type MessageTypography,
} from "../../../../shared/message-typography";
import { useTranslation } from "../../i18n";
import { useCyreneAvatar } from "../../hooks/useCyreneAvatar";
import { applyMessageTypography } from "../../../ui/message-typography";
import { applyUiThemeChoice } from "../../../ui/theme";
import { WindowControls } from "../../components/ui/WindowControls";
import { Card } from "../../components/ui/Card";
import { SettingsSlider, SettingsSwitch } from "../../components/ui/SettingsControls";
import "../../components/ui/NewTaskButton.css";
import { desktopApi, DesktopPanel } from "./desktop-control";
import { PreferencesSettingsPanel } from "./PreferencesSettingsPanel";
import { GeneralSettingsPanel } from "./GeneralSettingsPanel";
import { resolveVersionTitleKey } from "./app-update-view";
import { ModelSettingsPanel } from "./ModelSettingsPanel";
import { ToolSettingsPanel } from "./ToolSettingsPanel";
import { MemorySettingsPanel } from "./MemorySettingsPanel";
import { KnowledgeBaseSettingsPanel } from "./KnowledgeBaseSettingsPanel";
import { CyreneSettingsPanel } from "./CyreneSettingsPanel";
import { AsrSettingsPanel } from "./AsrSettingsPanel";
import { TtsSettingsPanel } from "./TtsSettingsPanel";
import { PluginSettingsPanel } from "./PluginSettingsPanel";
import { McpSettingsPanel } from "./McpSettingsPanel";
import { UsageStatsPanel } from "./UsageStatsPanel";
import { DisclaimerSettingsPanel } from "./DisclaimerSettingsPanel";
import { SkillSettingsPanel } from "./SkillSettingsPanel";
import { ToolToggleSettingsPanel } from "./ToolToggleSettingsPanel";
import { ChannelsSettingsPanel } from "./ChannelsSettingsPanel";
import { SubagentSettingsPanel } from "./SubagentSettingsPanel";
import { BrowserControlSettingsPanel } from "./BrowserControlSettingsPanel";
import { EmailSettingsPanel } from "./EmailSettingsPanel";
import { useSettingsSearchSelection } from "./settings-search-selection";
import { locateSettingsSearchTarget } from "./settings-search-navigation";
import { settingsGroups } from "./settings-groups";
import { SettingsSearchDialog } from "./SettingsSearchDialog";
import type { SettingsSearchItem } from "./settings-search-index";
import { WorkspaceAccount } from "../../app/WorkspaceAccount";
import "../../components/ui/WindowControls.css";
import "./AppearanceSettingsPage.css";
import "./settings-layout.css";

const AmphoreusWorldPanel = lazy(() => import("./AmphoreusWorldPanel").then((module) => ({ default: module.AmphoreusWorldPanel })));

interface AppearanceValues {
  uiTheme: UiThemeChoice;
  messageTypography: MessageTypography;
  petAlwaysOnTop: boolean;
  petVisible: boolean;
  petZoom: number;
}

const defaults: AppearanceValues = {
  uiTheme: "pearl-white",
  messageTypography: DEFAULT_MESSAGE_TYPOGRAPHY,
  petAlwaysOnTop: false,
  petVisible: true,
  petZoom: 1,
};

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function readAppearance(value: unknown): AppearanceValues {
  const input = objectValue(value);
  return {
    uiTheme: normalizeUiThemeChoice(input.uiTheme),
    messageTypography: normalizeMessageTypography(input.messageTypography),
    petAlwaysOnTop: typeof input.petAlwaysOnTop === "boolean" ? input.petAlwaysOnTop : defaults.petAlwaysOnTop,
    petVisible: typeof input.petVisible === "boolean" ? input.petVisible : defaults.petVisible,
    petZoom: finiteNumber(input.petZoom, defaults.petZoom),
  };
}

export type SettingsSection =
  | "amphoreus" | "desktopControl"
  | "appearance" | "preferences" | "models" | "usage" | "general" | "toolToggle" | "tools" | "plugins" | "memory" | "knowledge" | "cyrene" | "skill" | "subagents" | "asr" | "tts" | "mcp" | "channels" | "disclaimer" | "browser" | "email";

export interface AppearanceSettingsPageProps {
  section: SettingsSection;
  onSelectSection: (section: SettingsSection) => void;
  onBackToWorkspace: () => void;
  musicSettingsNavigation?: number;
}

const navigation: Record<Exclude<SettingsSection, "desktopControl">, {icon: ReactNode; label: string}> = {
  general: { icon: <Settings2 size={18} strokeWidth={1.8} />, label: "settingsPage.general.title" },
  appearance: { icon: <Palette size={18} strokeWidth={1.8} />, label: "settingsPage.appearance" },
  preferences: { icon: <Monitor size={18} strokeWidth={1.8} />, label: "settingsPage.preferencesLabel" },
  models: { icon: <Boxes size={18} strokeWidth={1.8} />, label: "settingsPage.modelSettings.title" },
  usage: { icon: <BarChart3 size={18} strokeWidth={1.8} />, label: "settingsPage.usage.title" },
  browser: { icon: <Globe size={18} strokeWidth={1.8} />, label: "settingsPage.browserControl.navLabel" },
  email: { icon: <Mail size={18} strokeWidth={1.8} />, label: "settingsPage.emailSettings.title" },
  toolToggle: { icon: <Power size={18} strokeWidth={1.8} />, label: "settingsPage.toolToggle.title" },
  tools: { icon: <Wrench size={18} strokeWidth={1.8} />, label: "settingsPage.tools.title" },
  subagents: { icon: <Bot size={18} strokeWidth={1.8} />, label: "settingsPage.subagents.title" },
  plugins: { icon: <Puzzle size={18} strokeWidth={1.8} />, label: "pluginPanel.title" },
  mcp: { icon: <MCP size={18} />, label: "settingsPage.mcp.menuLabel" },
  memory: { icon: <Brain size={18} strokeWidth={1.8} />, label: "settingsPage.memory.title" },
  knowledge: { icon: <BookOpen size={18} strokeWidth={1.8} />, label: "settingsPage.knowledgeBase.title" },
  cyrene: { icon: <Heart size={18} strokeWidth={1.8} />, label: "settingsPage.cyrene.title" },
  amphoreus: { icon: <Globe size={18} strokeWidth={1.8} />, label: "settingsPage.amphoreus.title" },
  skill: { icon: <Sparkles size={18} strokeWidth={1.8} />, label: "settingsPage.skill.title" },
  channels: { icon: <Smartphone size={18} strokeWidth={1.8} />, label: "settingsPage.channels.title" },
  tts: { icon: <AudioLines size={18} strokeWidth={1.8} />, label: "settingsPage.tts.title" },
  asr: { icon: <Headphones size={18} strokeWidth={1.8} />, label: "settingsPage.asr.title" },
  disclaimer: { icon: <FileText size={18} strokeWidth={1.8} />, label: "settingsPage.disclaimer.navLabel" },
};

interface SettingsNavItemProps {
  section: SettingsSection;
  currentSection: SettingsSection;
  icon: ReactNode;
  label: string;
  onSelect: (section: SettingsSection) => void;
}

function SettingsNavItem({ section, currentSection, icon, label, onSelect }: SettingsNavItemProps) {
  const active = section === currentSection;
  return (
    <button
      className={`cy-side-action cy-settings-nav-item ${active ? "is-active" : ""}`}
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={() => onSelect(section)}
    >
      <span className="cy-side-action-icon" aria-hidden="true">{icon}</span>
      <span className="cy-side-action-label">{label}</span>
      {active && <Sparkles size={14} aria-hidden="true" />}
    </button>
  );
}

const THEMES = [
  ["system", "settingsPage.themeSystem"],
  ["pearl-white", "settingsPage.themePearlWhite"],
  ["charcoal-pink", "settingsPage.themeCharcoalPink"],
] as const;

function ThemeChoices({ value, onChange }: { value: UiThemeChoice; onChange: (choice: UiThemeChoice) => void }) {
  const { t } = useTranslation();
  return (
    <div className="cy-theme-choices" role="radiogroup" aria-label={t("settingsPage.theme")}>
      {THEMES.map(([choice, label]) => (
        <label className="cy-theme-choice" key={choice}>
          <input type="radio" name="ui-theme" checked={choice === value} onChange={() => onChange(choice)} />
          <span className="cy-theme-choice__sample" aria-hidden="true">
            {(choice === "system" ? ["pearl-white", "charcoal-pink"] : [choice]).map(theme => (
              <span className="cy-theme-sample" data-ui-theme={theme} key={theme}>
                <span className="cy-theme-sample__window"><i /><i /><i /></span>
              </span>
            ))}
          </span>
          <span>{t(label)}</span>
          {choice === value && <Check aria-hidden="true" className="cy-theme-choice__check" size={18} strokeWidth={3} />}
        </label>
      ))}
    </div>
  );
}

interface TypographyScaleProps {
  "data-settings-search-id": string;
  setting: keyof MessageTypography;
  step: number;
  unit?: string;
  values: MessageTypography;
  onChange: (setting: keyof MessageTypography, value: number) => void;
  onCommit: (key: keyof MessageTypography, value: number) => void;
}

function TypographyScale({ "data-settings-search-id": id, setting, step, unit, values, onChange, onCommit }: TypographyScaleProps) {
  const { t } = useTranslation();
  return (
    <Card className="cy-settings-row cy-appearance__scale">
      <div className="cy-settings-row__copy">
        <strong data-settings-search-id={id}>{t(id)}</strong>
        <span>{t(`${id}Description`)}</span>
      </div>
      <div className="cy-settings-slider">
        <SettingsSlider {...MESSAGE_TYPOGRAPHY_RANGES[setting]} step={step} ariaLabel={t(id)}
          value={values[setting]} onChange={value => onChange(setting, value)} onChangeComplete={value => onCommit(setting, value)} />
        <output>{values[setting]}{unit}</output>
      </div>
    </Card>
  );
}

export function AppearanceSettingsPage({ section, onSelectSection, onBackToWorkspace, musicSettingsNavigation = 0 }: AppearanceSettingsPageProps) {
  const { t } = useTranslation();
  const [searchOpen, setSearchOpen] = useState(false);
  const { searchTarget, setSearchTarget, searchNotice, setSearchNotice } = useSettingsSearchSelection(section);
  const contentRef = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState(defaults);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [status, setStatus] = useState("");
  const cyreneAvatarUrl = useCyreneAvatar();
  // 版本称号（如 1.3.0 的"正式版"）随版本走，普通版本查不到就不显示
  const versionTitleKey = resolveVersionTitleKey(packageJson.version);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  function closeMenu() {
    setMobileNavOpen(false);
    menuRef.current?.focus();
  }
  useEffect(() => {
    if (!mobileNavOpen) return;
    const media = window.matchMedia("(max-width: 760px)");
    const resize = () => { if (!media.matches) setMobileNavOpen(false); };
    media.addEventListener("change", resize);
    document.querySelector<HTMLElement>('.cy-settings-nav-item[aria-current="page"]')?.focus();
    return () => media.removeEventListener("change", resize);
  }, [mobileNavOpen]);
  // 昔涟消息字体：ref 记住最新值，松手保存时不依赖可能过期的渲染闭包
  const typographyRef = useRef<MessageTypography>(DEFAULT_MESSAGE_TYPOGRAPHY);
  const typographyWrites = useRef(Promise.resolve());

  useEffect(() => {
    let disposed = false;
    const settingsApi = window.settings;
    if (!settingsApi) {
      setLoadError(true);
      setLoading(false);
      return;
    }

    void settingsApi.getGeneral()
      .then((config) => {
        if (disposed) return;
        const next = readAppearance(config);
        setValues(next);
        typographyRef.current = next.messageTypography;
        setLoading(false);
      })
      .catch(() => {
        if (disposed) return;
        setLoadError(true);
        setLoading(false);
      });

    const unsubscribeTheme = window.cyreneTheme?.onChanged(() => {
      void settingsApi.getGeneral().then((config) => {
        if (!disposed) setValues((current) => ({ ...current, uiTheme: readAppearance(config).uiTheme }));
      }).catch(() => {});
    });

    return () => { disposed = true; unsubscribeTheme?.(); };
  }, []);

  useEffect(() => {
    if (!searchTarget || section !== searchTarget.section) return;
    const container = contentRef.current;
    if (!container) return;
    return locateSettingsSearchTarget(container, searchTarget.id, () => setSearchNotice(true));
  }, [section, searchTarget]);

  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || event.shiftKey || event.altKey) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (!searchOpen && document.querySelector('[role="dialog"]:not([aria-hidden="true"])')) return;
        event.preventDefault();
        event.stopPropagation();
        setSearchOpen(true);
      } else if (event.key === "Escape" && mobileNavOpen && !searchOpen) closeMenu();
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [mobileNavOpen, searchOpen]);

  useEffect(() => {
    const current = document.querySelector<HTMLElement>('.cy-settings-nav-item[aria-current="page"]');
    current?.scrollIntoView?.({block:"nearest"});
    if (!searchTarget && contentRef.current?.parentElement) contentRef.current.parentElement.scrollTop = 0;
  }, [section, searchTarget]);

  function selectSection(next: SettingsSection) {
    setSearchTarget(undefined);
    setSearchNotice(false);
    if (mobileNavOpen) closeMenu();
    onSelectSection(next);
  }

  function selectSearchResult(item: SettingsSearchItem) {
    setSearchNotice(false);
    setSearchTarget({ ...item });
    setMobileNavOpen(false);
    onSelectSection(item.section);
  }

  async function savePatch(patch: Record<string, unknown>, successMessage = t("settingsPage.saved")) {
    try {
      if (!window.settings) throw new Error("Settings API unavailable");
      await window.settings.saveGeneral(patch);
      setStatus(successMessage);
      return true;
    } catch {
      setStatus(t("settingsPage.saveFailed"));
      return false;
    }
  }

  async function uploadCyreneAvatar() {
    if (!window.cyreneAvatar || avatarBusy) return;
    setAvatarBusy(true);
    try {
      const uploaded = await window.cyreneAvatar.upload();
      if (uploaded) setStatus(t("settingsPage.cyreneAvatarUploaded"));
    } catch {
      setStatus(t("settingsPage.cyreneAvatarFailed"));
    } finally {
      setAvatarBusy(false);
    }
  }

  async function resetCyreneAvatar() {
    if (!window.cyreneAvatar || avatarBusy) return;
    setAvatarBusy(true);
    try {
      await window.cyreneAvatar.reset();
      setStatus(t("settingsPage.cyreneAvatarReset"));
    } catch {
      setStatus(t("settingsPage.cyreneAvatarFailed"));
    } finally {
      setAvatarBusy(false);
    }
  }

  function updateNumber<K extends "petZoom">(
    key: K,
    value: number,
  ) {
    setValues((current) => ({ ...current, [key]: value }));
    setStatus(t("settingsPage.applyOnRelease"));
  }

  async function selectTheme(uiTheme: UiThemeChoice) {
    const previous = values.uiTheme;
    setValues((current) => ({ ...current, uiTheme }));
    applyUiThemeChoice(uiTheme);
    if (!await savePatch({ uiTheme })) {
      setValues((current) => ({ ...current, uiTheme: previous }));
      applyUiThemeChoice(previous);
    }
  }

  // 昔涟消息字体：拖动时实时写入 CSS 变量预览，松手由 saveTypography 落盘
  function updateTypography(key: keyof MessageTypography, value: number) {
    const next = { ...typographyRef.current, [key]: value };
    typographyRef.current = next;
    setValues((current) => ({ ...current, messageTypography: next }));
    applyMessageTypography(next);
    setStatus(t("settingsPage.applyOnRelease"));
  }

  function persistTypography(next: MessageTypography, message?: string) {
    // Serialize quick key repeats so a slow acknowledgement cannot win
    // over a newer value. Keep a drag in progress visible after broadcasts.
    typographyWrites.current = typographyWrites.current.then(async () => {
      await savePatch({ messageTypography: next }, message);
      if (typographyRef.current !== next) applyMessageTypography(typographyRef.current);
    });
  }

  function saveTypography(key: keyof MessageTypography, value: number) {
    // Radix can commit keyboard changes before firing onValueChange.
    const next = { ...typographyRef.current, [key]: value };
    typographyRef.current = next;
    persistTypography(next);
  }

  const scaleProps = { values: values.messageTypography, onChange: updateTypography, onCommit: saveTypography };

  function resetTypography() {
    typographyRef.current = DEFAULT_MESSAGE_TYPOGRAPHY;
    setValues((current) => ({ ...current, messageTypography: DEFAULT_MESSAGE_TYPOGRAPHY }));
    applyMessageTypography(DEFAULT_MESSAGE_TYPOGRAPHY);
    persistTypography(DEFAULT_MESSAGE_TYPOGRAPHY, t("settingsPage.messageTypographyReset"));
  }

  function updatePetBoolean(key: "petAlwaysOnTop" | "petVisible", checked: boolean) {
    setValues((current) => ({ ...current, [key]: checked }));
    if (key === "petAlwaysOnTop") window.settings?.setPetAlwaysOnTop(checked);
    else window.settings?.setPetVisible(checked);
    setStatus(t("settingsPage.applied"));
  }

  return (
    <div className={`cy-page cy-settings-page${mobileNavOpen ? " is-mobile-nav-open" : ""}`}>
      {window.__cyreneWeb ? <>
        <button ref={menuRef} type="button" className="cy-web-settings-toggle" aria-controls="cy-settings-nav"
          aria-label={t("settingsPage.navigation")} aria-expanded={mobileNavOpen} onClick={() => setMobileNavOpen(value => !value)}>
          {mobileNavOpen ? <X size={18} /> : <Settings2 size={18} />}<span>{t("settingsPage.navigation")}</span>
        </button>
        <button type="button" className="cy-web-settings-backdrop" aria-hidden="true" tabIndex={-1} onClick={closeMenu} />
      </> : (
        <header className="cy-page-windows cy-settings-titlebar">
          <WindowControls
            onMinimize={() => window.chat?.minimize()}
            onMaximize={() => window.chat?.toggleMaximize()}
            onClose={() => window.chat?.close()}
          />
        </header>
      )}

      <SettingsSearchDialog open={searchOpen} onClose={() => setSearchOpen(false)} onSelect={selectSearchResult} />

      <aside id="cy-settings-nav" className="cy-page-sidebar cy-settings-sidebar">
        <div className="cy-settings-brand">
          <img className="cy-settings-brand__logo" src={cyreneAvatarUrl} alt="" />
          <div>
            <strong>昔涟</strong><small>Cyrene Agent</small>
            <span className="cy-settings-sidebar__footer">v{packageJson.version}{versionTitleKey && ` · ${t(versionTitleKey)}`}</span>
          </div>
        </div>
        <Button className="cy-settings-back" type="text" icon={<ArrowLeft size={16} />} onClick={onBackToWorkspace}>
          {t("settingsPage.backToWorkspace")}
        </Button>
        <button className="cy-settings-search-trigger cy-settings-search-trigger--sidebar" type="button"
          aria-keyshortcuts="Control+k Meta+k" onClick={() => setSearchOpen(true)}>
          <Search size={15} /><span>{t("settingsSearch.title")}</span><kbd aria-hidden="true">Ctrl+K</kbd>
        </button>
        <nav className="cy-settings-sidebar__nav" aria-label={t("settingsPage.navigation")}>
          {settingsGroups.map((group, index) => <div key={group.id} role="group" aria-label={t(group.key)}>
            <div className={"cy-settings-sidebar__group-title" + (index ? " cy-settings-sidebar__group-title--spaced" : "")}>{t(group.key)}</div>
            {group.sections.map(key => <SettingsNavItem key={key} section={key} currentSection={section}
              icon={navigation[key].icon} label={t(navigation[key].label)} onSelect={selectSection} />)}
            {(typeof __CYRENE_WEB_ONLY__ === "undefined" || !__CYRENE_WEB_ONLY__) && group.id==="voice"&&desktopApi()&&<SettingsNavItem section="desktopControl" currentSection={section}
              icon={<Monitor size={18} strokeWidth={1.8} />} label="桌面操控" onSelect={selectSection}/>}
          </div>)}
        </nav>
      </aside>

      <main className="cy-workspace is-empty cy-settings-content" inert={mobileNavOpen}>
        <div ref={contentRef} data-section={section} className={`cy-settings-content__inner${section === "knowledge" ? " is-knowledge-settings" : ""}`}>
          <WorkspaceAccount />
          {searchNotice && <Alert className="cy-settings-alert" type="info" showIcon message={t("settingsSearch.unavailable")} />}
          {section === "desktopControl" && DesktopPanel && desktopApi() ? <Suspense fallback={<Spin />}><DesktopPanel/></Suspense> : section === "amphoreus" ? <Suspense fallback={<Spin />}><AmphoreusWorldPanel searchTarget={searchTarget?.section === section ? searchTarget : undefined} /></Suspense> : section === "email" ? <EmailSettingsPanel /> : section === "browser" ? <BrowserControlSettingsPanel /> : section === "preferences" ? <PreferencesSettingsPanel /> : section === "models" ? <ModelSettingsPanel searchTarget={searchTarget?.section === section ? searchTarget : undefined} /> : section === "usage" ? <UsageStatsPanel /> : section === "general" ? <GeneralSettingsPanel /> : section === "toolToggle" ? <ToolToggleSettingsPanel /> : section === "tools" ? <ToolSettingsPanel musicSettingsNavigation={musicSettingsNavigation} /> : section === "subagents" ? <SubagentSettingsPanel /> : section === "plugins" ? <PluginSettingsPanel /> : section === "memory" ? <MemorySettingsPanel /> : section === "knowledge" ? <KnowledgeBaseSettingsPanel /> : section === "cyrene" ? <CyreneSettingsPanel searchTarget={searchTarget} /> : section === "skill" ? <SkillSettingsPanel /> : section === "asr" ? <AsrSettingsPanel /> : section === "tts" ? <TtsSettingsPanel /> : section === "mcp" ? <McpSettingsPanel /> : section === "channels" ? <ChannelsSettingsPanel /> : section === "disclaimer" ? <DisclaimerSettingsPanel /> : <>
            <h1>{t("settingsPage.appearance")}</h1>
            <p className="cy-settings-intro">{t("settingsPage.description")}</p>

            {loadError && <Alert className="cy-settings-alert" type="error" showIcon message={t("settingsPage.loadFailed")} />}
            {loading ? <div className="cy-settings-loading"><Spin /></div> : (
              <>
              <section className="cy-settings-section cy-appearance">
                <div className="cy-settings-section__heading">
                  <h2 data-settings-search-id="settingsPage.interface"><Type size={18} />{t("settingsPage.interface")}</h2>
                  <p>{t("settingsPage.interfaceDescription")}</p>
                </div>
                <Card className="cy-settings-row cy-appearance__themes">
                  <div className="cy-settings-row__copy">
                    <strong data-settings-search-id="settingsPage.theme">{t("settingsPage.theme")}</strong>
                    <span>{t("settingsPage.themeDescription")}</span>
                  </div>
                  <ThemeChoices value={values.uiTheme} onChange={value => void selectTheme(value)} />
                </Card>
                <div className="cy-appearance__heading">
                  <div className="cy-settings-row__copy">
                    <strong data-settings-search-id="settingsPage.messageTypography">{t("settingsPage.messageTypography")}</strong>
                    <span>{t("settingsPage.messageTypographyDescription")}</span>
                  </div>
                  <Button onClick={resetTypography}>{t("settingsPage.messageTypographyResetButton")}</Button>
                </div>
                <div className="cy-appearance__grid">
                  <TypographyScale {...scaleProps} data-settings-search-id="settingsPage.messageFontSize" setting="fontSize" step={0.5} unit="px" />
                  <TypographyScale {...scaleProps} data-settings-search-id="settingsPage.messageLineHeight" setting="lineHeight" step={0.05} />
                  <TypographyScale {...scaleProps} data-settings-search-id="settingsPage.messageLetterSpacing" setting="letterSpacing" step={0.1} unit="px" />
                  <TypographyScale {...scaleProps} data-settings-search-id="settingsPage.messageFontWeight" setting="fontWeight" step={50} />
                </div>
                <Card className="cy-appearance__preview">
                  <strong><MessageCircle size={16} />{t("settingsPage.typographyPreview")}</strong>
                  <div>
                    <img className="cy-settings-avatar-preview" src={cyreneAvatarUrl} alt="" />
                    <p className="cy-message-typography-preview">{t("settingsPage.messageTypographyPreviewText")}</p>
                  </div>
                </Card>
                <Card className="cy-appearance__identity">
                  <div className="cy-settings-row">
                    <div className="cy-settings-row__copy">
                      <strong data-settings-search-id="settingsPage.cyreneAvatar">{t("settingsPage.cyreneAvatar")}</strong>
                      <span>{t("settingsPage.cyreneAvatarDescription")}</span>
                    </div>
                    <div className="cy-settings-row__control cy-settings-avatar-control">
                      <img className="cy-settings-avatar-preview" src={cyreneAvatarUrl} alt={t("settingsPage.cyreneAvatar")} />
                      <Button disabled={avatarBusy} onClick={() => void uploadCyreneAvatar()}>{t("settingsPage.cyreneAvatarUpload")}</Button>
                      <Button disabled={avatarBusy} onClick={() => void resetCyreneAvatar()}>{t("settingsPage.cyreneAvatarResetButton")}</Button>
                    </div>
                  </div>
                  <div className="cy-settings-row">
                    <strong data-settings-search-id="settingsPage.uiFont">{t("settingsPage.uiFont")}</strong>
                    <span className="cy-appearance__font"><Type size={14} />{t("settingsPage.defaultFont")}</span>
                  </div>
                </Card>
              </section>

              {!window.__cyreneWeb && <section className="cy-settings-section">
                <div className="cy-settings-section__heading">
                  <h2 data-settings-search-id="settingsPage.pet"><Monitor size={18} />{t("settingsPage.pet")}</h2>
                  <p>{t("settingsPage.petDescription")}</p>
                </div>
                <Card>
                  <div className="cy-settings-row">
                    <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.petAlwaysOnTop">{t("settingsPage.petAlwaysOnTop")}</strong><span>{t("settingsPage.petAlwaysOnTopDescription")}</span></div>
                    <SettingsSwitch ariaLabel={t("settingsPage.petAlwaysOnTop")} checked={values.petAlwaysOnTop} onChange={(checked) => updatePetBoolean("petAlwaysOnTop", checked)} />
                  </div>
                  <div className="cy-settings-row">
                    <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.petVisible">{t("settingsPage.petVisible")}</strong><span>{t("settingsPage.petVisibleDescription")}</span></div>
                    <SettingsSwitch ariaLabel={t("settingsPage.petVisible")} checked={values.petVisible} onChange={(checked) => updatePetBoolean("petVisible", checked)} />
                  </div>
                  <div className="cy-settings-row">
                    <div className="cy-settings-row__copy"><strong data-settings-search-id="settingsPage.petZoom">{t("settingsPage.petZoom")}</strong><span>{t("settingsPage.petZoomDescription")}</span></div>
                    <div className="cy-settings-row__control cy-settings-slider">
                      <SettingsSlider min={0.5} max={2} step={0.1} value={values.petZoom} ariaLabel={t("settingsPage.petZoom")} onChange={(value) => updateNumber("petZoom", value)} onChangeComplete={(zoom) => { window.settings?.setPetZoom(zoom); setStatus(t("settingsPage.applied")); }} />
                      <span>{Math.round(values.petZoom * 100)}%</span>
                    </div>
                  </div>
                </Card>
              </section>}

                <div className="cy-settings-status" role="status" aria-live="polite">{status || t("settingsPage.autoApply")}</div>
              </>
            )}
          </>}
        </div>
      </main>
    </div>
  );
}
