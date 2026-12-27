import { Card } from "../../components/ui/Card";
import { SettingsInput, SettingsSegmented, SettingsSelect, SettingsSwitch } from "../../components/ui/SettingsControls";
import { Modal } from "antd";
import skillDirectory from "../../../../shared/skill-directory.json";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  BadgeCheck,
  ChevronDown,
  Bot,
  Braces,
  Bug,
  ClipboardList,
  Compass,
  Database,
  FileCode,
  FileSearch,
  FileSpreadsheet,
  FileType,
  FileText,
  FlaskConical,
  GraduationCap,
  HelpCircle,
  Layers,
  LayoutDashboard,
  Lightbulb,
  Map as MapIcon,
  Mic,
  Network,
  NotebookPen,
  Paintbrush,
  Palette,
  PanelTop,
  Presentation,
  Puzzle,
  Receipt,
  Repeat,
  Ruler,
  Scissors,
  ScrollText,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Workflow,
  Zap,
} from "lucide-react";
import { siGit, siObsidian, type SimpleIcon } from "simple-icons";
import { useTranslation } from "../../i18n";
import "./SkillSettingsPanel.css";

type SkillMode = "work" | "code" | "learn";
type TabKey = SkillMode;
type SkillSource = "builtin" | "user";

interface SkillCatalogItem {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  source: SkillSource;
  modes: SkillMode[] | null;
  version?: string;
  references: string[];
  github?: { repository: string; commit: string; path: string; digest?: string };
}

type Overrides = Record<string, Partial<Record<SkillMode, boolean>>>;

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: "work", label: "Work" },
  { key: "code", label: "Code" },
  { key: "learn", label: "Learn" },
];

const SOURCE_OPTIONS: Array<{ key: "all" | SkillSource; labelKey: string }> = [
  { key: "all", labelKey: "skillPanel.sourceAll" },
  { key: "builtin", labelKey: "skillPanel.sourceBuiltin" },
  { key: "user", labelKey: "skillPanel.sourceUser" },
];

/** 技能图标来源：simple-icons 品牌图标或 lucide 线性图标。 */
type SkillIconSpec = { brand: SimpleIcon } | { lucide: LucideIcon };

/** 关键词 → 图标规则表：按顺序用「技能 id 包含关键词」匹配，命中即返回。
 *  更具体的关键词排在前（as-planning 命中 ClipboardList 而不是通用的 Lightbulb）。
 *  覆盖 builtin 8 个 + 第三方 39 个共 47 个技能。 */
function RefreshIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M36.7279 36.7279C33.4706 39.9853 28.9706 42 24 42C14.0589 42 6 33.9411 6 24C6 14.0589 14.0589 6 24 6C28.9706 6 33.4706 8.01472 36.7279 11.2721C38.3859 12.9301 42 17 42 17"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M42 8V17H33" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 关键词 → 图标规则表：按顺序用「技能 id 包含关键词」匹配，命中即返回。
 *  更具体的关键词排在前（as-planning 命中 ClipboardList 而不是通用的 Lightbulb）。
 *  覆盖 builtin 8 个 + 第三方 39 个共 47 个技能。 */
const SKILL_ICON_RULES: Array<{ keywords: string[]; spec: SkillIconSpec }> = [
  // builtin：用户自有技能
  { keywords: ["plugin-dev"], spec: { lucide: Puzzle } },
  { keywords: ["exam-paper"], spec: { lucide: FileText } },
  { keywords: ["learn-tutor"], spec: { lucide: GraduationCap } },
  { keywords: ["obsidian"], spec: { brand: siObsidian } },
  { keywords: ["diagram"], spec: { lucide: Network } },
  { keywords: ["plan-mode"], spec: { lucide: MapIcon } },
  { keywords: ["work-hygiene"], spec: { lucide: ShieldCheck } },
  { keywords: ["original-voice"], spec: { lucide: Mic } },
  // 文档类（微软系品牌图标在 simple-icons v16 已删除，改用 lucide 文档图标）
  { keywords: ["docx"], spec: { lucide: FileType } },
  { keywords: ["pdf"], spec: { lucide: FileText } },
  { keywords: ["pptx"], spec: { lucide: Presentation } },
  { keywords: ["xlsx"], spec: { lucide: FileSpreadsheet } },
  { keywords: ["office-design"], spec: { lucide: LayoutDashboard } },
  { keywords: ["expense"], spec: { lucide: Receipt } },
  // Superpowers（sp-*）
  { keywords: ["brainstorming"], spec: { lucide: Lightbulb } },
  { keywords: ["dispatching"], spec: { lucide: Workflow } },
  { keywords: ["requesting-code-review"], spec: { lucide: BadgeCheck } },
  { keywords: ["subagent-driven"], spec: { lucide: Bot } },
  { keywords: ["systematic-debugging"], spec: { lucide: Bug } },
  { keywords: ["git-worktrees"], spec: { brand: siGit } },
  { keywords: ["using-superpowers"], spec: { lucide: Zap } },
  { keywords: ["verification-before-completion"], spec: { lucide: BadgeCheck } },
  { keywords: ["writing-plans"], spec: { lucide: ScrollText } },
  // 流程工程（as-*）
  { keywords: ["api-and-interface"], spec: { lucide: Layers } },
  { keywords: ["code-review"], spec: { lucide: ShieldCheck } },
  { keywords: ["code-simplification"], spec: { lucide: Scissors } },
  { keywords: ["context-engineering"], spec: { lucide: Database } },
  { keywords: ["debugging"], spec: { lucide: Bug } },
  { keywords: ["doubt-driven"], spec: { lucide: HelpCircle } },
  { keywords: ["frontend-ui"], spec: { lucide: Palette } },
  { keywords: ["git-workflow"], spec: { brand: siGit } },
  { keywords: ["incremental"], spec: { lucide: Repeat } },
  { keywords: ["planning"], spec: { lucide: ClipboardList } },
  { keywords: ["security"], spec: { lucide: ShieldCheck } },
  { keywords: ["source-driven"], spec: { lucide: FileSearch } },
  { keywords: ["spec-driven"], spec: { lucide: Ruler } },
  { keywords: ["using-agent-skills"], spec: { lucide: Compass } },
  // 自省与质量（ecc-*）
  { keywords: ["agent-introspection"], spec: { lucide: Network } },
  { keywords: ["ai-regression"], spec: { lucide: FlaskConical } },
  { keywords: ["code-tour"], spec: { lucide: MapIcon } },
  { keywords: ["codebase-onboarding"], spec: { lucide: Compass } },
  { keywords: ["coding-standards"], spec: { lucide: Ruler } },
  { keywords: ["plan-canvas"], spec: { lucide: LayoutDashboard } },
  { keywords: ["tdd-workflow"], spec: { lucide: FlaskConical } },
  // 元技能
  { keywords: ["self-improving"], spec: { lucide: TrendingUp } },
  { keywords: ["skill-creator"], spec: { lucide: FileCode } },
];

/** 未命中任何关键词时的兜底图标。 */
const FALLBACK_SKILL_ICON: LucideIcon = Sparkles;

/** 按技能 id 从规则表自动匹配图标。 */
function iconSpecForSkill(skillId: string): SkillIconSpec {
  for (const rule of SKILL_ICON_RULES) {
    if (rule.keywords.some((keyword) => skillId.includes(keyword))) return rule.spec;
  }
  return { lucide: FALLBACK_SKILL_ICON };
}

/** 图标配色统一走主题粉（浅粉底 + 粉色图标），不做逐技能随机色。 */
function SkillIcon({ skillId }: { skillId: string; name: string }) {
  const spec = iconSpecForSkill(skillId);
  return (
    <span
      className="skill-card__icon"
      style={{ background: "var(--rb-surface-active, #fde0ed)", color: "var(--rb-accent, #ff5b8a)" }}
    >
      {"brand" in spec ? (
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
          <path d={spec.brand.path} fill="currentColor" />
        </svg>
      ) : (
        <spec.lucide size={18} aria-hidden />
      )}
    </span>
  );
}

/** 与主进程 getEnabledForMode 同源的默认可见性计算（前端镜像） */
function isVisibleForMode(skill: SkillCatalogItem, mode: SkillMode, overrides: Overrides): boolean {
  const override = overrides[skill.id]?.[mode];
  if (override !== undefined) return override;
  if (!skill.modes) return true;
  return skill.modes.includes(mode);
}

const policies = ["verified", "review", "manual"] as const;
type Policy = (typeof policies)[number];
type DirectoryItem = (typeof skillDirectory)[number];
const entries = new Map(skillDirectory.map((item) => [item.id, item]));

export function SkillSettingsPanel() {
  const { t, locale } = useTranslation();
  const [catalog, setCatalog] = useState<SkillCatalogItem[]>([]);
  const [overrides, setOverrides] = useState<Overrides>({});
  const [policy, setPolicy] = useState<Policy>("manual");
  const [accessLevel, setAccessLevel] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState("");
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [search, setSearch] = useState("");
  const [source, setSource] = useState<"all" | SkillSource>("all");
  const [view, setView] = useState<"installed" | "directory">("installed");
  const [choice, setChoice] = useState<{ item: DirectoryItem; action: "install" | "remove" }>();
  const [openId, setOpenId] = useState("");
  const latest = React.useRef(0);
  const load = useCallback(async () => {
    const seq = ++latest.current;
    const api = window.settings;
    if (!api) throw new Error(t("settingsPage.loadFailed"));
    const [cat, ov, general, permission] = await Promise.all([
      api.getSkillCatalog(),
      api.getSkillModeOverrides(),
      api.getGeneral(),
      api.getPermissionLevel?.().catch(() => undefined),
    ]);
    if (seq !== latest.current) return;
    setAccessLevel(permission?.level);
    setCatalog(cat as SkillCatalogItem[]);
    setOverrides(ov as Overrides);
    setPolicy((general as { skillDiscoveryPolicy?: Policy })?.skillDiscoveryPolicy ?? "manual");
  }, [t]);

  useEffect(() => {
    let cancelled = false;
    load()
      .catch(() => !cancelled && setNotice({ error: true, text: t("settingsPage.loadFailed") }))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
      latest.current++;
    };
  }, [load, t]);

  async function perform(id: string, execute: () => Promise<unknown>, message?: string) {
    if (pending) return;
    setPending(id);
    setNotice(undefined);
    try {
      const result = (await execute()) as { ok?: boolean; error?: string } | undefined;
      if (!result || result.ok === false) throw new Error(result?.error || t("skillPanel.failure"));
      await load();
      if (message) setNotice({ text: message, error: false });
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : t("skillPanel.failure"), error: true });
    } finally {
      setPending("");
    }
  }
  const installed = useMemo(() => new Set(catalog.map((s) => s.id)), [catalog]);
  const query = search.trim().toLowerCase();
  const matches = (...words: (string | undefined)[]) =>
    !query || query.split(/\s+/).every((q) => words.some((word) => word?.toLowerCase().includes(q)));
  const current = catalog
    .filter(
      (s) =>
        (source === "all" || source === s.source) &&
        matches(s.name, s.description, s.id, s.github?.repository, entries.get(s.id)?.summary)
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const suggestions = [...skillDirectory]
    .filter((s) => matches(s.id, s.repository, s.keywords, s.summary))
    .sort((a, b) => Number(!!b.digest) - Number(!!a.digest) || a.id.localeCompare(b.id));
  const busy = !!pending || loading;
  const caption = (item: DirectoryItem) => (locale.startsWith("zh") ? item.summary : t("skillLabel." + item.id));
  async function applyChoice() {
    if (!choice || busy) return;
    const { item, action } = choice;
    setChoice(undefined);
    await perform(
      item.id,
      async () => {
        if (item.digest) return window.settings?.skillDirectoryAction?.({ action, id: item.id, digest: item.digest });
        if (action === "install")
          return window.settings?.installSkill?.({
            source: item.repository + "/" + item.path,
            ref: item.commit,
            id: item.id,
            overwrite: false,
          });
      },
      t(action === "install" ? "skillPanel.added" : "skillPanel.removed", { name: item.id })
    );
  }

  return (
    <>
      <h1>{t("settingsPage.skill.title")}</h1>
      <p className="cy-settings-intro">{t("skillPanel.intro")}</p>
      <section className="cy-settings-section">
        <details className="cy-policy"><summary>{t("skillPanel.policy")}</summary>
        <Card>
          <div className="cy-settings-row">
            <div className="cy-settings-row__copy">
              <strong data-settings-search-id="skillPanel.policy">{t("skillPanel.policy")}</strong>
              <span>{t("skillPanel." + policy + "Hint")}</span>
            {policy !== "manual" && (accessLevel === "read-only" || accessLevel === "project-read-only") && (
              <span>{t("skillPanel.readOnlyHint")}</span>
            )}
            {policy === "verified" && accessLevel === "per-action" && <span>{t("skillPanel.approvalHint")}</span>}
            </div>
            <SettingsSelect<Policy>
              value={policy}
              disabled={busy}
              ariaLabel={t("skillPanel.policy")}
              options={policies.map((value) => ({ value, label: t("skillPanel." + value) }))}
              onChange={(value) =>
                void perform(
                  "policy",
                  async () => window.settings?.saveGeneral({ skillDiscoveryPolicy: value }),
                  t("skillPanel.saved")
                )
              }
            />
          </div>
        </Card>
        </details>
      </section>
      <section className="cy-settings-section">
        <div className="cy-settings-section__heading">
          <h2 data-settings-search-id="skillPanel.library">
            <Layers size={18} />
            {t("skillPanel.library")}
          </h2>
        </div>
        <Card className="cy-skill-settings">
          <div className="skill-panel__toolbar">
            <SettingsSegmented<"installed" | "directory">
              value={view}
              options={[
                { label: t("skillPanel.installed") + " " + catalog.length, value: "installed" },
                { label: t("skillPanel.directory") + " " + skillDirectory.length, value: "directory" },
              ]}
              onChange={(v) => {
                setView(v);
                setSource("all");
                setOpenId("");
                setNotice(undefined);
              }}
            />
            <div className="skill-panel__filters">
              {view === "installed" && (
                <SettingsSelect<"all" | SkillSource>
                  value={source}
                  options={SOURCE_OPTIONS.map((s) => ({ value: s.key, label: t(s.labelKey) }))}
                  ariaLabel={t("skillPanel.openSource")}
                  onChange={setSource}
                />
              )}
              <button
                type="button"
                className="skill-panel__icon-btn"
                aria-label={t("skillPanel.rescanLabel")}
                title={t("skillPanel.rescanLabel")}
                disabled={busy}
                onClick={() => void perform("rescan", async () => window.settings?.rescanSkills())}
              >
                <RefreshIcon />
              </button>
            </div>
          </div>
          <div className="skill-panel__searchbar">
            <SettingsInput
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("skillPanel.search")}
              aria-label={t("skillPanel.search")}
            />
          </div>
          {notice && (
            <div className="skill-panel__notice" role={notice.error ? "alert" : "status"}>
              {notice.text}
            </div>
          )}
          {loading ? (
            <div className="skill-panel__empty">{t("common.loading")}</div>
          ) : (
            <div className="skill-panel__list">
              {view === "installed"
                ? current.map((skill) => {
                    const entry = entries.get(skill.id);
                    const pinned =
                      !!entry?.digest && skill.github?.digest === entry.digest && skill.github?.commit === entry.commit;
                    const summary = pinned ? caption(entry!) : skill.description.split("\n")[0];
                    const open = openId === skill.id;
                    return (
                      <div className="skill-card" key={skill.id}>
                        <div className="skill-card__top">
                          <button
                            type="button"
                            className="skill-card__inspect"
                            aria-expanded={open}
                            onClick={() => setOpenId(open ? "" : skill.id)}
                          >
                            <SkillIcon skillId={skill.id} name={skill.name} />
                            <span className="skill-card__body">
                              <span className="skill-card__name">
                                {skill.name}
                                <ChevronDown className={open ? "is-up" : ""} size={14} aria-hidden />
                              </span>
                              <span className="skill-card__desc">{summary || t("skillPanel.noDescription")}</span>
                            </span>
                          </button>
                          {skill.enabled ? (
                            <div className="skill-card__modes">
                              {TABS.map(({ key, label }) => (
                                <div key={key}>
                                  <span>{label}</span>
                                  <SettingsSwitch
                                    ariaLabel={skill.name + " · " + label}
                                    checked={isVisibleForMode(skill, key, overrides)}
                                    disabled={busy}
                                    onChange={(value) =>
                                      void perform(skill.id, async () =>
                                        window.settings?.setSkillModeOverride(skill.id, key, value)
                                      )
                                    }
                                  />
                                </div>
                              ))}
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="skill-panel__action"
                              disabled={busy}
                              onClick={() =>
                                void perform(skill.id, async () => window.settings?.setSkillEnabled?.(skill.id, true))
                              }
                            >
                              {t("skillPanel.enable")}
                            </button>
                          )}
                        </div>
                        {open && (
                          <div className="skill-card__details">
                            <p>{skill.description}</p>
                            <div>
                              {t(skill.source === "builtin" ? "skillPanel.sourceBuiltin" : "skillPanel.sourceUser")} ·{" "}
                              {skill.id} {skill.version && " · v" + skill.version}
                            </div>
                            {skill.github && (
                              <code>
                                {skill.github.repository}/{skill.github.path} @ {skill.github.commit}
                              </code>
                            )}
                            <div className="skill-card__buttons">
                              {skill.enabled && (
                                <button
                                  disabled={busy}
                                  type="button"
                                  className="skill-panel__action"
                                  onClick={() =>
                                    void perform(skill.id, async () =>
                                      window.settings?.setSkillEnabled?.(skill.id, false)
                                    )
                                  }
                                >
                                  {t("skillPanel.disable")}
                                </button>
                              )}
                              {pinned && (
                                <button
                                  disabled={busy}
                                  type="button"
                                  className="skill-panel__action"
                                  onClick={() => setChoice({ item: entry!, action: "remove" })}
                                >
                                  {t("skillPanel.remove")}
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                : suggestions.map((item) => (
                    <div className="skill-card skill-card__top" key={item.id}>
                      <SkillIcon skillId={item.id} name={item.id} />
                      <div className="skill-card__body">
                        <strong className="skill-card__name">{item.id}</strong>
                        <span className="skill-card__desc">{caption(item)}</span>
                        <small className="skill-card__meta">
                          {item.repository} · {t(item.digest ? "skillPanel.checked" : "skillPanel.approval")}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="skill-panel__action"
                        disabled={busy || installed.has(item.id)}
                        aria-label={t("skillPanel.addTitle", { name: item.id })}
                        onClick={() => setChoice({ item, action: "install" })}
                      >
                        {pending === item.id
                          ? t("common.loading")
                          : t(installed.has(item.id) ? "skillPanel.installed" : "skillPanel.add")}
                      </button>
                    </div>
                  ))}
              {(view === "installed" ? !current.length : !suggestions.length) && (
                <div className="skill-panel__empty">{t("skillPanel.noResults")}</div>
              )}
            </div>
          )}
        </Card>
      </section>
      {choice && (
        <Modal
          open
          centered
          title={t(choice.action === "install" ? "skillPanel.addTitle" : "skillPanel.removeTitle", {
            name: choice.item.id,
          })}
          okText={t(choice.action === "install" ? "skillPanel.add" : "skillPanel.remove")}
          okButtonProps={{ danger: choice.action === "remove" }}
          cancelText={t("skillPanel.cancel")}
          onCancel={() => setChoice(undefined)}
          onOk={() => void applyChoice()}
        >
          <p>
            {t(
              choice.action === "remove"
                ? "skillPanel.removeNote"
                : choice.item.digest
                  ? "skillPanel.pinNote"
                  : "skillPanel.approvalNote"
            )}
          </p>
          <code className="skill-panel__path">
            {choice.item.repository}/{choice.item.path} @ {choice.item.commit}
          </code>
        </Modal>
      )}
    </>
  );
}
