import type { SettingsSection } from "./AppearanceSettingsPage";
import { extendSettingsSearchIndex } from "./settings-search-fork";

import { sectionGroup, sectionOrder, type SettingsGroup } from "./settings-groups";
import { settingsAliases } from "./settings-search-aliases";
export type SettingsSearchCategory = SettingsGroup;
export interface SettingsSearchItem {
  id: string;
  section: SettingsSection;
  category: SettingsSearchCategory;
  titleKey: string;
  sectionKey: string;
  source: string;
  keywords?: string[];
}

// 新增可搜索设置时，索引条目必须有对应的 data-settings-search-id，保证跳转按身份定位。
// 标题在查询时翻译，避免语言切换后仍匹配旧语言文案。
const sections: {
  section: SettingsSection;
  titleKey: string;
  source: string;
  items: string[];
}[] = [
  {
    section: "general",
    titleKey: "settingsPage.general.title",
    source: "src/renderer/react/features/settings/GeneralSettingsPanel.tsx",
    items: [
      "settingsPage.general.windows",
      "settingsPage.general.rememberWindowState",
      "settingsPage.general.system",
      "settingsPage.general.toastSound",
      "settingsPage.general.launchAtLogin",
      "settingsPage.general.language",
      "settingsPage.general.dataDir",
      "settingsPage.general.disableGpu",
      "settingsPage.general.about",
      "settingsPage.general.softwareUpdate",
    ],
  },
  {
    section: "appearance",
    titleKey: "settingsPage.appearance",
    source: "src/renderer/react/features/settings/AppearanceSettingsPage.tsx",
    items: [
      "settingsPage.interface",
      "settingsPage.theme",
      "settingsPage.uiFont",
      "settingsPage.cyreneAvatar",
      "settingsPage.messageTypography",
      "settingsPage.messageFontSize",
      "settingsPage.messageLineHeight",
      "settingsPage.messageLetterSpacing",
      "settingsPage.messageFontWeight",
      "settingsPage.pet",
      "settingsPage.petAlwaysOnTop",
      "settingsPage.petVisible",
      "settingsPage.petZoom",
    ],
  },
  {
    section: "preferences",
    titleKey: "settingsPage.preferencesLabel",
    source: "src/renderer/react/features/settings/PreferencesSettingsPanel.tsx",
    items: [
      "settingsPage.preferences.messaging",
      "settingsPage.preferences.chatToneReview",
      "settingsPage.preferences.mobileSegmentation",
      "settingsPage.preferences.customStyle",
      "settingsPage.preferences.proactiveChat",
      "settingsPage.preferences.proactiveDensity",
      "settingsPage.preferences.deliveryTarget",
      "settingsPage.preferences.companionPluginSharing",
      "settingsPage.preferences.moments",
      "settingsPage.preferences.momentsEnabled",
      "settingsPage.preferences.momentsPosting",
      "settingsPage.preferences.momentsReactions",
      "settingsPage.preferences.characterReactions",
      "settingsPage.preferences.liveliness",
      "settingsPage.preferences.context",
      "settingsPage.preferences.chatSocialContext",
      "settingsPage.preferences.cita",
    ],
  },
  {
    section: "models",
    titleKey: "settingsPage.modelSettings.title",
    source: "src/renderer/react/features/settings/ModelSettingsPanel.tsx",
    items: [
      "settingsPage.modelSettings.profiles",
      "settingsPage.modelSettings.newProfile",
      "settingsPage.modelSettings.imageGenerationEnable",
      "settingsPage.modelSettings.disableMaxToken",
      "settingsPage.modelSettings.requestTimeout",
      "settingsPage.modelSettings.retryCount",
      "settingsPage.modelSettings.userWait",
      "settingsPage.modelSettings.parallel",
      "settingsPage.modelSettings.testTimeout",
      "settingsPage.modelSettings.provider",
      "settingsPage.modelSettings.profileName",
      "settingsPage.modelSettings.customEndpointType",
      "settingsPage.modelSettings.apiKey",
      "settingsPage.modelSettings.baseUrl",
      "settingsPage.modelSettings.transport",
      "settingsPage.modelSettings.responsesNative",
      "settingsPage.modelSettings.responsesClient",
      "settingsFind.modelFinish",
      "settingsPage.modelSettings.modelList",
      "settingsPage.modelSettings.imageGenerationUrl",
      "settingsPage.modelSettings.imageGenerationKey",
      "settingsPage.modelSettings.imageGenerationModel",
      "settingsPage.modelSettings.visionModel",
      "settingsPage.modelSettings.visionTestLabel",
      "settingsPage.modelSettings.visionContextWindow",
      "settingsPage.modelSettings.thinkingOverride",
    ],
  },
  {
    section: "usage",
    titleKey: "settingsPage.usage.title",
    source: "src/renderer/react/features/settings/UsageStatsPanel.tsx",
    items: ["settingsPage.usage.heatmapTitle", "settingsPage.usage.trendsTitle", "settingsPage.usage.modelsTitle"],
  },
  {
    section: "browser",
    titleKey: "settingsPage.browserControl.navLabel",
    source: "src/renderer/react/features/settings/BrowserControlSettingsPanel.tsx",
    items: [
      "settingsPage.browserControl.sectionTitle",
      "settingsPage.browserControl.viewportMode",
      "settingsPage.browserControl.clearCookies",
    ],
  },
  {
    section: "email",
    titleKey: "settingsPage.emailSettings.title",
    source: "src/renderer/react/features/settings/EmailSettingsPanel.tsx",
    items: [
      "settingsPage.emailSettings.gmailTitle",
      "settingsPage.emailSettings.clientId",
      "settingsPage.emailSettings.clientSecret",
      "settingsPage.emailSettings.smtpTitle",
      "settingsPage.tools.emailEnabled",
      "settingsPage.emailSettings.smtpIdentity",
      "settingsPage.tools.smtpHost",
      "settingsPage.tools.smtpPort",
      "settingsPage.tools.smtpSecure",
      "settingsPage.tools.smtpUser",
      "settingsPage.tools.smtpPass",
      "settingsPage.tools.fromName",
    ],
  },
  {
    section: "toolToggle",
    titleKey: "settingsPage.toolToggle.title",
    source: "src/renderer/react/features/settings/ToolToggleSettingsPanel.tsx",
    items: ["toolPanel.chatEnhanceTitle"],
  },
  {
    section: "tools",
    titleKey: "settingsPage.tools.title",
    source: "src/renderer/react/features/settings/ToolSettingsPanel.tsx",
    items: [
      "settingsPage.tools.extensionPanels",
      "settingsPage.tools.information",
      "settingsPage.tools.weather",
      "settingsPage.tools.weatherSource",
      "settingsPage.tools.travel",
      "settingsPage.tools.amapKey",
      "settingsPage.tools.search",
      "settingsPage.tools.searchEnabled",
      "settingsPage.tools.searchSource",
      "settingsPage.tools.files",
      "settingsPage.tools.permission",
      "settingsPage.tools.music",
      "settingsPage.tools.netease",
      "settingsPage.tools.localMusic",
    ],
  },
  {
    section: "subagents",
    titleKey: "settingsPage.subagents.title",
    source: "src/renderer/react/features/settings/SubagentSettingsPanel.tsx",
    items: [
      "settingsPage.subagents.personaTitle",
      "settingsPage.subagents.personaToggle",
      "settingsPage.subagents.modelTitle",
      "settingsPage.subagents.modelLabel",
    ],
  },
  {
    section: "plugins",
    titleKey: "pluginPanel.title",
    source: "src/renderer/react/features/settings/PluginSettingsPanel.tsx",
    items: [],
  },
  {
    section: "mcp",
    titleKey: "settingsPage.mcp.menuLabel",
    source: "src/renderer/react/features/settings/McpSettingsPanel.tsx",
    items: [
      "settingsPage.mcp.serversTitle",
      "settingsPage.mcp.builtinTitle",
      "settingsPage.mcp.fsLabel",
      "settingsPage.mcp.recommendedTitle",
      "settingsPage.mcp.mcdName",
    ],
  },
  {
    section: "memory",
    titleKey: "settingsPage.memory.title",
    source: "src/renderer/react/features/settings/MemorySettingsPanel.tsx",
    items: [
      "settingsPage.memory.modeTitle",
      "settingsPage.memory.modeLabel",
      "settingsPage.memory.openGraph",
      "settingsPage.memory.summaryTitle",
      "settingsPage.memory.workspaceSummary",
      "settingsPage.memory.sessionSummary",
      "settingsPage.memory.l0Title",
      "settingsPage.memory.l1Title",
      "settingsPage.memory.l2Title",
      "settingsPage.memory.vectorIndex.title",
      "settingsPage.memory.localReranker.title",
      "settingsPage.memory.reflectionsTitle",
      "settingsPage.memory.vault.title",
      "settingsPage.memory.vault.autoSync",
    ],
  },
  {
    section: "knowledge",
    titleKey: "settingsPage.knowledgeBase.title",
    source: "src/renderer/react/features/settings/KnowledgeBaseSettingsPanel.tsx",
    items: [],
  },
  {
    section: "amphoreus",
    titleKey: "settingsPage.amphoreus.title",
    source: "src/renderer/react/features/settings/AmphoreusStoryReader.tsx",
    items: [
      "settingsPage.amphoreus.story.contents",
      "settingsPage.amphoreus.story.search",
      "settingsPage.amphoreus.story.source",
      "settingsPage.amphoreus.story.share",
    ],
  },
  {
    section: "cyrene",
    titleKey: "settingsPage.cyrene.title",
    source: "src/renderer/react/features/settings/CyreneSettingsPanel.tsx",
    items: [
      "settingsPage.cyrene.runtimeTitle",
      "settingsPage.cyrene.runtimeMode",
      "settingsPage.cyrene.stickerTitle",
      "settingsPage.cyrene.stickerEnabled",
      "settingsPage.cyrene.stickerSize",
      "settingsPage.cyrene.threshold",
      "settingsPage.cyrene.retrievalTitle",
      "settingsPage.cyrene.embeddingModel",
      "settingsPage.cyrene.embeddingDimensions",
      "settingsPage.cyrene.reranker",
    ],
  },
  {
    section: "skill",
    titleKey: "settingsPage.skill.title",
    source: "src/renderer/react/features/settings/SkillSettingsPanel.tsx",
    items: [],
  },
  {
    section: "channels",
    titleKey: "settingsPage.channels.title",
    source: "src/renderer/react/features/settings/ChannelsSettingsPanel.tsx",
    items: [
      "settingsPage.channels.contextTitle",
      "settingsPage.channels.providersTitle",
      "settingsPage.channels.globalTitle",
      "settingsPage.channels.rateUser",
      "settingsPage.channels.rateChannel",
      "settingsPage.channels.sendTts",
      "settingsPage.channels.sendSticker",
      "settingsPage.channels.mirrorDesktop",
      "settingsPage.channels.toolPermission",
      "settingsPage.channels.logsTitle",
    ],
  },
  {
    section: "tts",
    titleKey: "settingsPage.tts.title",
    source: "src/renderer/react/features/settings/TtsSettingsPanel.tsx",
    items: [
      "settingsPage.tts.playbackTitle",
      "settingsPage.tts.autoReadTitle",
      "settingsPage.tts.splitEnabledTitle",
      "settingsPage.tts.splitModeTitle",
      "settingsPage.tts.speedTitle",
      "settingsPage.tts.volumeTitle",
      "settingsPage.tts.engineTitle",
      "settingsPage.tts.minimaxConfig",
      "settingsPage.tts.streamingTitle",
      "settingsPage.tts.vocalEnhanceTitle",
      "settingsPage.tts.gptConfig",
      "settingsPage.tts.customCloudConfig",
      "settingsPage.tts.mimoConfig",
      "settingsPage.tts.mosslandConfig",
    ],
  },
  {
    section: "asr",
    titleKey: "settingsPage.asr.title",
    source: "src/renderer/react/features/settings/AsrSettingsPanel.tsx",
    items: [
      "settingsPage.asr.engineTitle",
      "settingsPage.asr.aliyunTitle",
      "settingsPage.asr.mosslandTitle",
      "settingsPage.asr.minimaxTitle",
      "settingsPage.asr.callTitle",
      "settingsPage.asr.vadSilence",
      "settingsPage.asr.vadThreshold",
      "settingsPage.asr.showTranscript",
    ],
  },
  {
    section: "disclaimer",
    titleKey: "settingsPage.disclaimer.navLabel",
    source: "src/renderer/react/features/settings/DisclaimerSettingsPanel.tsx",
    items: [
      "settingsPage.disclaimer.sections.0.title",
      "settingsPage.disclaimer.sections.1.title",
      "settingsPage.disclaimer.sections.2.title",
      "settingsPage.disclaimer.sections.3.title",
      "settingsPage.disclaimer.sections.4.title",
      "settingsPage.disclaimer.sections.5.title",
      "settingsPage.disclaimer.sections.6.title",
      "settingsPage.disclaimer.sections.7.title",
      "settingsPage.disclaimer.sections.8.title",
      "settingsPage.disclaimer.sections.9.title",
      "settingsPage.disclaimer.sections.10.title",
      "settingsPage.disclaimer.sections.11.title",
      "settingsPage.disclaimer.sections.12.title",
      "settingsPage.disclaimer.sections.13.title",
    ],
  },
];

export const settingsSearchIndex: SettingsSearchItem[] = extendSettingsSearchIndex(
  sections.flatMap((section) => {
    const category = sectionGroup.get(section.section)!;
    const info = { section: section.section, category, sectionKey: section.titleKey, source: section.source };
    return [
      { ...info, id: "section:" + section.section, titleKey: section.titleKey },
      ...section.items.map((titleKey) => ({ ...info, id: titleKey, titleKey })),
    ];
  })
)
  .map((item) => ({
    ...item,
    category: sectionGroup.get(item.section)!,
    keywords: [...(item.keywords ?? []), ...(settingsAliases[item.id] ?? [])],
  }))
  .sort((a, b) => sectionOrder.indexOf(a.section) - sectionOrder.indexOf(b.section));

function compact(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_\-./·:：]+/gu, "");
}

export function searchSettings(query: string, translate: (key: string) => string, category?: SettingsSearchCategory) {
  const pool = settingsSearchIndex.filter((item) => !category || item.category === category);
  if (!query.trim()) return pool;
  const text =
    query
      .trim()
      .slice(0, 160)
      .replace(/^(?:我想|我要|请问|怎么|如何|在哪(?:里|儿)?|哪里(?:能|可以)?|帮我找(?:一下)?)/u, "")
      .replace(/(?:怎么(?:设置|修改|打开)|在哪里|在哪儿?|设置在哪)[？? ]*$/u, "")
      .trim() || query.trim().slice(0, 160);
  const phrase = compact(text);
  if (!phrase) return [];
  const terms = text.split(/\s+/u).map(compact).filter(Boolean);
  return pool
    .map((item) => {
      const title = compact(translate(item.titleKey));
      const section = compact(translate(item.sectionKey));
      const tags = (item.keywords ?? []).map(compact);
      const all = [title, section, ...tags];
      let score =
        title === phrase
          ? 110
          : tags.includes(phrase)
            ? 104
            : title.startsWith(phrase)
              ? 90
              : title.includes(phrase)
                ? 82
                : tags.some((tag) => tag.includes(phrase))
                  ? 74
                  : section === phrase
                    ? 66
                    : section.includes(phrase)
                      ? 60
                      : terms.every((word) => all.some((field) => field.includes(word)))
                        ? 54
                        : (section + title).includes(phrase)
                          ? 46
                          : 0;
      if (score && item.id.startsWith("section:")) score += 2;
      return { item, score };
    })
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((result) => result.item);
}
