import type { SettingsSearchItem } from "./settings-search-index";

// Keep fork-specific entries and platform gates apart from the upstream index.
export interface ForkSearchAvailability {
  isWeb?: boolean;
  proactiveEnabled?: boolean;
  asrEngine?: string;
}

const desktopOnly = new Set([
  "settingsPage.general.windows", "settingsPage.general.rememberWindowState",
  "settingsPage.general.launchAtLogin", "settingsPage.general.disableGpu",
  "settingsPage.general.softwareUpdate", "settingsPage.pet", "settingsPage.petAlwaysOnTop",
  "settingsPage.petVisible", "settingsPage.petZoom",
]);

export function isForkSettingsSearchAvailable(id: string, state: ForkSearchAvailability): boolean {
  if (state.isWeb && desktopOnly.has(id)) return false;
  if (["deliveryTarget", "proactiveDensity", "proactivePresencePreset", "proactiveScoreStatus", "proactiveTargetScore", "proactiveQuietHours", "proactiveDailyLimit"].some(key => id === `settingsPage.preferences.${key}`))
    return state.proactiveEnabled === true;
  if (id === "settingsPage.asr.localTitle") return state.asrEngine === "local";
  return true;
}

export function extendSettingsSearchIndex(items: SettingsSearchItem[]): SettingsSearchItem[] {
  const gsviKeywords = ["AI Hobbyist TTS", "gsvi.bat"];
  return [
    ...items.map(item => {
      if (item.id === "section:plugins") return { ...item, keywords: ["B站", "B 站", "bilibili", "小花园", "bili-garden", "魔搭", "modelscope"] };
      if (item.id === "settingsPage.tts.engineTitle") return { ...item, keywords: gsviKeywords };
      return item;
    }),
    { id: "settingsPage.tts.gsviConfig", titleKey: "settingsPage.tts.gsviConfig", keywords: gsviKeywords,
      section: "tts", category: "voice", sectionKey: "settingsPage.tts.title",
      source: "src/renderer/react/features/settings/TtsSettingsPanel.tsx" },
    ...["proactivePresencePreset", "proactiveScoreStatus", "proactiveTargetScore", "proactiveQuietHours", "proactiveDailyLimit"].map(key => ({
      id: `settingsPage.preferences.${key}`, titleKey: `settingsPage.preferences.${key}`,
      section: "preferences" as const, category: "basic" as const,
      sectionKey: "settingsPage.preferencesLabel",
      source: "src/renderer/react/features/settings/PreferencesSettingsPanel.tsx",
    })),
    ...[
      { key: "story", keywords: ["原著", "剧情", "经历", "canon", "物語"] },
      { key: "scope", keywords: ["共同记忆", "相处记忆", "跨对话", "同一人", "小事", "continuity", "思い出"] },
    ].map(({key, keywords}) => ({
      id: `companionContinuity.${key}`, titleKey: `companionContinuity.${key}`, keywords,
      section: "cyrene" as const, category: "agent" as const,
      sectionKey: "settingsPage.cyrene.title",
      source: "src/renderer/react/features/settings/CompanionSettingsPanel.tsx",
    })),
    { id: "settingsPage.asr.localTitle", titleKey: "settingsPage.asr.localTitle",
      section: "asr", category: "voice", sectionKey: "settingsPage.asr.title",
      source: "src/renderer/react/features/settings/AsrSettingsPanel.tsx" },
  ];
}
